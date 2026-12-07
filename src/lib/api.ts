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

export async function apiRequest<T = any>(
  path: string,
  options: { method?: string; body?: unknown; skipAuth?: boolean; skipCloudCommit?: boolean } = {}
): Promise<T> {
  const method = String(options.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (!options.skipAuth) {
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (networkErr: any) {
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
  if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
    const evt: ApiMutationEvent = { method, path, body: options.body, response: data };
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
  const headers: Record<string, string> = {};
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

