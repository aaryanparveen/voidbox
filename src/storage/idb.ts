import type { ImageDef } from '../vm/images';

const DB_NAME = 'voidbox';
const DB_VERSION = 1;

export interface SnapshotMeta {
  id: string;
  name: string;
  image: ImageDef;
  memoryMB: number;
  network: boolean;
  createdAt: number;
  size: number;
}

export interface WorkspaceRecord {
  data: Blob;
  bytes: number;
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const name of ['snapshotMeta', 'snapshotData', 'workspace', 'prefs']) {
        if (!d.objectStoreNames.contains(name)) d.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  indexedDB.deleteDatabase('vmrunner');
  return dbPromise;
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage aborted'));
  });
}

export const storage = {
  async listSnapshots(): Promise<SnapshotMeta[]> {
    const all = await tx<SnapshotMeta[]>(['snapshotMeta'], 'readonly', (t) => t.objectStore('snapshotMeta').getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  },

  async saveSnapshot(meta: SnapshotMeta, state: ArrayBuffer | Blob): Promise<void> {
    const blob = state instanceof Blob ? state : new Blob([state]);
    await tx(['snapshotMeta', 'snapshotData'], 'readwrite', (t) => {
      t.objectStore('snapshotMeta').put(meta, meta.id);
      t.objectStore('snapshotData').put(blob, meta.id);
    });
  },

  async loadSnapshot(id: string): Promise<ArrayBuffer | null> {
    const blob = await tx<Blob | undefined>(['snapshotData'], 'readonly', (t) => t.objectStore('snapshotData').get(id));
    return blob ? blob.arrayBuffer() : null;
  },

  async snapshotBlob(id: string): Promise<Blob | null> {
    return (await tx<Blob | undefined>(['snapshotData'], 'readonly', (t) => t.objectStore('snapshotData').get(id))) || null;
  },

  async renameSnapshot(id: string, name: string): Promise<void> {
    const meta = await tx<SnapshotMeta | undefined>(['snapshotMeta'], 'readonly', (t) => t.objectStore('snapshotMeta').get(id));
    if (!meta) return;
    meta.name = name;
    await tx(['snapshotMeta'], 'readwrite', (t) => {
      t.objectStore('snapshotMeta').put(meta, id);
    });
  },

  async deleteSnapshot(id: string): Promise<void> {
    await tx(['snapshotMeta', 'snapshotData'], 'readwrite', (t) => {
      t.objectStore('snapshotMeta').delete(id);
      t.objectStore('snapshotData').delete(id);
    });
  },

  async saveWorkspace(data: Uint8Array): Promise<WorkspaceRecord> {
    const rec: WorkspaceRecord = { data: new Blob([data as BlobPart]), bytes: data.length, savedAt: Date.now() };
    await tx(['workspace'], 'readwrite', (t) => {
      t.objectStore('workspace').put(rec, 'current');
    });
    return rec;
  },

  async loadWorkspace(): Promise<WorkspaceRecord | null> {
    return (await tx<WorkspaceRecord | undefined>(['workspace'], 'readonly', (t) => t.objectStore('workspace').get('current'))) || null;
  },

  async clearWorkspace(): Promise<void> {
    await tx(['workspace'], 'readwrite', (t) => {
      t.objectStore('workspace').delete('current');
    });
  },

  async getPref<T>(key: string, fallback: T): Promise<T> {
    const v = await tx<T | undefined>(['prefs'], 'readonly', (t) => t.objectStore('prefs').get(key)).catch(() => undefined);
    return v === undefined ? fallback : v;
  },

  async setPref<T>(key: string, value: T): Promise<void> {
    await tx(['prefs'], 'readwrite', (t) => {
      t.objectStore('prefs').put(value, key);
    }).catch(() => {});
  },

  async usage(): Promise<{ used: number; quota: number }> {
    if (!navigator.storage?.estimate) return { used: 0, quota: 0 };
    const e = await navigator.storage.estimate();
    return { used: e.usage || 0, quota: e.quota || 0 };
  },

  async clearAll(): Promise<void> {
    await tx(['snapshotMeta', 'snapshotData', 'workspace', 'prefs'], 'readwrite', (t) => {
      for (const s of ['snapshotMeta', 'snapshotData', 'workspace', 'prefs']) t.objectStore(s).clear();
    });
  },
};
