/**
 * Durable IndexedDB Outbox for Cloud-First Persistence
 *
 * When an Admin/Owner saves committee records while offline or while signed in
 * via local ID + Password without an active Firebase Cloud session yet, every
 * mutation is safely queued in browser IndexedDB (surviving page reloads,
 * browser restarts, and Render server restarts) and flushed to Firebase
 * Firestore as soon as the Firebase Cloud session is active/reconnected.
 */

export interface PendingCloudMutation {
  id: string;
  committeeId: string;
  method: string;
  path: string;
  body: unknown;
  response: unknown;
  createdAt: string;
  attempts: number;
  lastError?: string;
}

const DB_NAME = 'amanat_cloud_persistence_v1';
const DB_VERSION = 1;
const STORE_NAME = 'pending_mutations';
const FALLBACK_LS_KEY = 'amanat_cloud_outbox_fallback_v1';

function openOutboxDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('committeeId', 'committeeId', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readFallbackList(): PendingCloudMutation[] {
  try {
    const raw = localStorage.getItem(FALLBACK_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFallbackList(list: PendingCloudMutation[]): void {
  try {
    localStorage.setItem(FALLBACK_LS_KEY, JSON.stringify(list.slice(-300)));
  } catch {
    // Ignore quota errors in restricted WebViews
  }
}

export async function enqueuePendingCloudMutation(
  committeeId: string,
  mutation: { method: string; path: string; body: unknown; response: unknown },
  lastError?: string
): Promise<PendingCloudMutation> {
  const cleanCid = String(committeeId || 'CMT-SGN-0001').trim().toUpperCase();
  const item: PendingCloudMutation = {
    id: `mut_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    committeeId: cleanCid,
    method: mutation.method,
    path: mutation.path,
    body: mutation.body ?? null,
    response: mutation.response ?? null,
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastError,
  };

  const idb = await openOutboxDb();
  if (!idb) {
    const list = readFallbackList();
    list.push(item);
    writeFallbackList(list);
    return item;
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(item);
      tx.oncomplete = () => {
        idb.close();
        resolve(item);
      };
      tx.onerror = () => {
        idb.close();
        const list = readFallbackList();
        list.push(item);
        writeFallbackList(list);
        resolve(item);
      };
    } catch {
      idb.close();
      const list = readFallbackList();
      list.push(item);
      writeFallbackList(list);
      resolve(item);
    }
  });
}

export async function listPendingCloudMutations(committeeId?: string): Promise<PendingCloudMutation[]> {
  const cleanCid = committeeId ? String(committeeId).trim().toUpperCase() : null;
  const idb = await openOutboxDb();
  if (!idb) {
    const list = readFallbackList();
    return (cleanCid ? list.filter((i) => i.committeeId === cleanCid) : list).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const all = Array.isArray(req.result) ? (req.result as PendingCloudMutation[]) : [];
        idb.close();
        const filtered = cleanCid ? all.filter((i) => i.committeeId === cleanCid) : all;
        resolve(filtered.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      };
      req.onerror = () => {
        idb.close();
        resolve([]);
      };
    } catch {
      idb.close();
      resolve([]);
    }
  });
}

export async function removePendingCloudMutation(id: string): Promise<void> {
  const idb = await openOutboxDb();
  if (!idb) {
    writeFallbackList(readFallbackList().filter((i) => i.id !== id));
    return;
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => {
        idb.close();
        resolve();
      };
    } catch {
      idb.close();
      resolve();
    }
  });
}

export async function markPendingCloudMutationError(id: string, errMsg: string): Promise<void> {
  const idb = await openOutboxDb();
  if (!idb) {
    const list = readFallbackList().map((i) =>
      i.id === id ? { ...i, attempts: (i.attempts || 0) + 1, lastError: errMsg } : i
    );
    writeFallbackList(list);
    return;
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as PendingCloudMutation | undefined;
        if (existing) {
          existing.attempts = (existing.attempts || 0) + 1;
          existing.lastError = errMsg.slice(0, 300);
          store.put(existing);
        }
      };
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => {
        idb.close();
        resolve();
      };
    } catch {
      idb.close();
      resolve();
    }
  });
}

export async function countPendingCloudMutations(committeeId?: string): Promise<number> {
  const list = await listPendingCloudMutations(committeeId);
  return list.length;
}
