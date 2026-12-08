import { emitFirestoreWriteError } from '../firebase';

const TOKEN_KEY = 'sgn_committee_auth_token';

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export interface ApiMutationEvent {
  method: string;
  path: string;
  body: unknown;
  response: any;
}

type ApiMutationListener = (event: ApiMutationEvent) => void;
const mutationListeners = new Set<ApiMutationListener>();

type CloudCommitHook = (event: ApiMutationEvent) => Promise<void>;
let activeCloudCommitHook: CloudCommitHook | null = null;

export interface PreFlightCloudSaveResult {
  savedDirectly: boolean;
  clientRecordId?: string;
  enrichedBody?: Record<string, any>;
  syntheticResponse?: Record<string, unknown>;
}

type PreFlightCloudSaveHook = (event: {
  method: string;
  path: string;
  body: Record<string, any> | undefined;
}) => Promise<PreFlightCloudSaveResult | null>;
let activePreFlightCloudSaveHook: PreFlightCloudSaveHook | null = null;

type ServerRestartListener = (prevBootId: string, nextBootId: string) => void;
const serverRestartListeners = new Set<ServerRestartListener>();
let lastKnownServerBootId: string | null = null;

export function subscribeToApiMutations(listener: ApiMutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

/**
 * Registers an AWAITED Cloud-First persistence hook invoked before apiRequest()
 * resolves on every successful data mutation. If this hook throws, apiRequest()
 * rejects so the UI NEVER displays a false "Saved Successfully" message.
 */
export function registerCloudCommitHook(hook: CloudCommitHook | null): () => void {
  activeCloudCommitHook = hook;
  return () => {
    if (activeCloudCommitHook === hook) {
      activeCloudCommitHook = null;
    }
  };
}

/**
 * Registers a Firestore-First pre-flight save hook executed BEFORE calling the backend API
 * for critical mutations (Members, Admins, Contributions, Donations/Expenses) so data is
 * permanently saved to Firebase Cloud Firestore even if the backend is waking up or errors out.
 */
export function registerPreFlightCloudSaveHook(hook: PreFlightCloudSaveHook | null): () => void {
  activePreFlightCloudSaveHook = hook;
  return () => {
    if (activePreFlightCloudSaveHook === hook) {
      activePreFlightCloudSaveHook = null;
    }
  };
}

/**
 * Subscribes to mid-session server restarts detected via the X-Server-Boot-Id header
 * (e.g. Render container recycle/redeploy while the app tab stays open).
 */
export function subscribeToServerRestart(listener: ServerRestartListener): () => void {
  serverRestartListeners.add(listener);
  return () => {
    serverRestartListeners.delete(listener);
  };
}

export function getLastKnownServerBootId(): string | null {
  return lastKnownServerBootId;
}

/**
 * Deeply sanitizes any outgoing JSON payload before JSON.stringify:
 * - Unwraps accidentally pre-stringified JSON object/array strings (prevents double-encoding)
 * - Strips undefined properties, functions, symbols, DOM Nodes, Events, Window, and React SyntheticEvents
 * - Safely breaks circular references
 */
export function sanitizeJsonPayload(input: unknown): unknown {
  // Prevent double-JSON-stringification if a caller accidentally passed JSON.stringify({...})
  let root: unknown = input;
  if (typeof root === 'string') {
    const trimmed = root.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        root = JSON.parse(trimmed);
      } catch {
        // Not a JSON string — keep as-is
      }
    }
  }

  const seen = new WeakSet<object>();

  function clean(val: unknown, depth: number): unknown {
    if (depth > 25) return undefined;
    if (val === null || val === undefined) return val === null ? null : undefined;

    const t = typeof val;
    if (t === 'string' || t === 'boolean') return val;
    if (t === 'number') return Number.isFinite(val as number) ? val : null;
    if (t === 'bigint') return String(val);
    if (t === 'function' || t === 'symbol') return undefined;

    if (val instanceof Date) {
      return Number.isNaN(val.getTime()) ? null : val.toISOString();
    }

    // Strip DOM nodes, browser Events, Window, and React SyntheticEvent objects
    if (typeof window !== 'undefined' && val === window) return undefined;
    if (typeof Node !== 'undefined' && val instanceof Node) return undefined;
    if (typeof Event !== 'undefined' && val instanceof Event) return undefined;

    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      // Detect React SyntheticEvent / Fiber objects
      if ('nativeEvent' in obj && ('_reactName' in obj || 'isDefaultPrevented' in obj)) {
        return undefined;
      }
      // Support Firestore Timestamp-like objects cleanly
      if (typeof obj.toDate === 'function') {
        try {
          const d = (obj.toDate as () => Date)();
          return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
        } catch {
          return null;
        }
      }

      if (seen.has(obj)) return undefined;
      seen.add(obj);

      if (Array.isArray(obj)) {
        const arr: unknown[] = [];
        for (const item of obj) {
          const cleaned = clean(item, depth + 1);
          if (cleaned !== undefined) arr.push(cleaned);
        }
        return arr;
      }

      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k.startsWith('__react') || k === 'nativeEvent') continue;
        const cleaned = clean(v, depth + 1);
        if (cleaned !== undefined) {
          out[k] = cleaned;
        }
      }
      return out;
    }

    return undefined;
  }

  return clean(root, 0);
}

export async function apiRequest<T = any>(
  path: string,
  options: { method?: string; body?: unknown; skipAuth?: boolean; skipCloudCommit?: boolean } = {}
): Promise<T> {
  const method = String(options.method || 'GET').toUpperCase();
  const isMutation = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (!options.skipAuth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  // Sanitize request body cleanly (never attach body to GET/HEAD)
  let cleanBody: unknown = undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (options.body !== undefined) {
      cleanBody = sanitizeJsonPayload(options.body);
    } else if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      cleanBody = {};
    }
  }

  // Step 3 (Firestore-First Direct Save): Write critical mutations directly to Firebase Cloud Firestore
  // FIRST so data is permanently saved even if the Render backend is waking up or returns an error.
  let preFlightResult: PreFlightCloudSaveResult | null = null;
  if (isMutation && !options.skipCloudCommit && activePreFlightCloudSaveHook) {
    try {
      const bodyObj =
        cleanBody && typeof cleanBody === 'object' && !Array.isArray(cleanBody)
          ? (cleanBody as Record<string, any>)
          : undefined;
      preFlightResult = await activePreFlightCloudSaveHook({ method, path, body: bodyObj });
      if (preFlightResult?.enrichedBody && typeof preFlightResult.enrichedBody === 'object') {
        cleanBody = sanitizeJsonPayload({
          ...(bodyObj || {}),
          ...preFlightResult.enrichedBody,
        });
      }
      const nextBodyObj =
        cleanBody && typeof cleanBody === 'object' && !Array.isArray(cleanBody)
          ? (cleanBody as Record<string, any>)
          : undefined;
      if (preFlightResult?.clientRecordId && nextBodyObj && !nextBodyObj.clientRecordId) {
        cleanBody = { ...nextBodyObj, clientRecordId: preFlightResult.clientRecordId };
      }
    } catch (preErr) {
      // Surface the exact Firebase error immediately on screen so no Firestore write fails silently,
      // then allow the request to proceed to backend + post-flight Firestore commit enforcement.
      emitFirestoreWriteError(preErr, `PREFLIGHT_${method}`, path);
      preFlightResult = null;
    }
  }

  const serializedBody =
    method === 'GET' || method === 'HEAD'
      ? undefined
      : cleanBody !== undefined
      ? JSON.stringify(cleanBody)
      : undefined;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: serializedBody,
    });
  } catch (networkErr: any) {
    // If direct Firestore save ALREADY succeeded, bypass the waking/offline backend seamlessly!
    if (preFlightResult?.savedDirectly && preFlightResult.syntheticResponse) {
      const fallbackResp = {
        ok: true,
        savedDirectlyToFirestore: true,
        ...preFlightResult.syntheticResponse,
      };
      const evt: ApiMutationEvent = { method, path, body: cleanBody, response: fallbackResp };
      mutationListeners.forEach((fn) => {
        try {
          fn(evt);
        } catch {
          // Non-fatal
        }
      });
      return fallbackResp as T;
    }
    const err = new Error(
      networkErr?.message && !/failed to fetch/i.test(String(networkErr.message))
        ? String(networkErr.message)
        : 'Network connection unavailable or server restarting. Please retry.'
    ) as Error & { status?: number; isNetworkError?: boolean };
    err.status = 0;
    err.isNetworkError = true;
    throw err;
  }

  // Detect server restart / Render redeploy mid-session immediately
  const bootId = res.headers.get('x-server-boot-id');
  if (bootId) {
    if (lastKnownServerBootId && lastKnownServerBootId !== bootId) {
      const prev = lastKnownServerBootId;
      lastKnownServerBootId = bootId;
      serverRestartListeners.forEach((fn) => {
        try {
          fn(prev, bootId);
        } catch {
          // Listener errors must never break request handling
        }
      });
    } else if (!lastKnownServerBootId) {
      lastKnownServerBootId = bootId;
    }
  }

  const contentType = res.headers.get('content-type') || '';
  let data: any = null;
  try {
    data = contentType.includes('application/json') ? await res.json() : await res.text();
  } catch {
    data = null;
  }

  if (!res.ok) {
    // If backend is waking up / restarting (5xx) OR its ephemeral SQLite cache reset (404 Member/Account not found)
    // AND direct Firestore write ALREADY succeeded, return the permanently saved Firestore record cleanly
    // so the user is NEVER blocked or shown a false "Member not found." error!
    const isCacheReset404 =
      res.status === 404 &&
      typeof data === 'object' &&
      data &&
      /member not found|account not found|not found/i.test(String((data as any).error || ''));
    if ((res.status >= 500 || isCacheReset404) && preFlightResult?.savedDirectly && preFlightResult.syntheticResponse) {
      const fallbackResp = {
        ok: true,
        savedDirectlyToFirestore: true,
        ...preFlightResult.syntheticResponse,
      };
      const evt: ApiMutationEvent = { method, path, body: cleanBody, response: fallbackResp };
      mutationListeners.forEach((fn) => {
        try {
          fn(evt);
        } catch {
          // Non-fatal
        }
      });
      return fallbackResp as T;
    }

    const message =
      typeof data === 'object' && data && 'error' in data
        ? String((data as any).error)
        : res.status === 502 || res.status === 503 || res.status === 504
        ? `Server temporarily restarting (${res.status}). Please retry in a moment.`
        : `Request failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number; retryable?: boolean };
    err.status = res.status;
    if (typeof data === 'object' && data && 'retryable' in data) {
      err.retryable = Boolean((data as any).retryable);
    } else if (res.status === 502 || res.status === 503 || res.status === 504) {
      err.retryable = true;
    }
    throw err;
  }

  // Await Cloud-First Firestore commit BEFORE resolving data mutations so UI only confirms
  // success after persistent cloud database storage succeeds!
  if (isMutation) {
    const evt: ApiMutationEvent = { method, path, body: cleanBody, response: data };
    if (!options.skipCloudCommit && activeCloudCommitHook) {
      await activeCloudCommitHook(evt);
    }
    mutationListeners.forEach((fn) => {
      try {
        fn(evt);
      } catch {
        // Listener errors must never break the primary UI flow
      }
    });
  }

  return data as T;
}

export function subscribeToLiveUpdates(onEvent: (eventType: string) => void): () => void {
  const token = getAuthToken();
  if (!token) return () => {};
  const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
  es.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed.eventType && parsed.eventType !== 'connected') {
        onEvent(parsed.eventType);
      }
    } catch {
      // Ignore heartbeat parse errors
    }
  };
  return () => es.close();
}

export async function downloadAppSourceZip(): Promise<{ filename: string; fileCount: number }> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/admin/export-source-zip', {
    method: 'GET',
    headers,
  });

  if (!res.ok) {
    let message = `Download failed (${res.status})`;
    try {
      const data = await res.json();
      if (data && typeof data.error === 'string') message = data.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }

  const blob = await res.blob();
  const fileCount = Number(res.headers.get('X-Export-File-Count') || '0');
  const filename = 'SGN-Committee-Hisaab-Source.zip';

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { filename, fileCount };
}

