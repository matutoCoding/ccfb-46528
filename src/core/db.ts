// IndexedDB 持久层：浪型程序 + 配置(KV)。无第三方依赖。
import { DB_NAME, DB_VERSION, STORE_KV, STORE_PROGRAMS } from '../core/defaults';
import type { MachineConfig, PoolConfig, SafetyConfig, WaveProgram } from '../core/types';

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROGRAMS)) {
        const s = db.createObjectStore(STORE_PROGRAMS, { keyPath: 'id' });
        s.createIndex('level', 'level', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        const req = run(s);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const rec = await tx<{ key: string; value: T } | undefined>(STORE_KV, 'readonly', (s) => s.get(key) as IDBRequest<{ key: string; value: T } | undefined>);
  return rec?.value;
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  await tx(STORE_KV, 'readwrite', (s) => s.put({ key, value }));
}

export async function getAllPrograms(): Promise<WaveProgram[]> {
  const all = await tx<WaveProgram[]>(STORE_PROGRAMS, 'readonly', (s) => s.getAll() as IDBRequest<WaveProgram[]>);
  return all.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

export async function putProgram(program: WaveProgram): Promise<void> {
  await tx(STORE_PROGRAMS, 'readwrite', (s) => s.put(program));
}

export async function deleteProgram(id: string): Promise<void> {
  await tx(STORE_PROGRAMS, 'readwrite', (s) => s.delete(id));
}

export async function clearAll(): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction([STORE_PROGRAMS, STORE_KV], 'readwrite');
    t.objectStore(STORE_PROGRAMS).clear();
    t.objectStore(STORE_KV).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export interface PersistedConfig {
  pool: PoolConfig;
  machine: MachineConfig;
  safety: SafetyConfig;
}
