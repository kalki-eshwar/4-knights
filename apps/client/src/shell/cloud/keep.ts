// A small store for what syncing remembers on this device (IndexedDB, as it
// can be more than local storage holds), and for the account's key.

export interface Keep {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

export const CLOUD_STORE = 'sq-cloud';
let opened: Promise<IDBDatabase> | null = null;

function database(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(CLOUD_STORE, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keep');
    r.onsuccess = () => {
      // Another window with a newer version of the app must not wait for this one.
      r.result.onversionchange = () => {
        r.result.close();
        opened = null;
      };
      resolve(r.result);
    };
    r.onerror = () => {
      opened = null;
      reject(new Error('This device’s storage for the cloud could not be opened.'));
    };
  });
  return opened;
}

async function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keep', mode);
    const r = f(tx.objectStore('keep'));
    tx.oncomplete = () => resolve(r.result as T);
    tx.onerror = tx.onabort = () => reject(new Error('There is no room on this device for what syncing has to remember.'));
  });
}

export const browserKeep: Keep = {
  get: (key) => run('readonly', (s) => s.get(key)),
  set: (key, value) => run('readwrite', (s) => s.put(value, key)),
  remove: (key) => run('readwrite', (s) => s.delete(key)),
};
