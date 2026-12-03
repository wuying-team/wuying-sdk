import { join, sep } from 'node:path';
import { privateDirectory } from './profile.mjs';

let installedPath;
/** The SDK remains the only writer of business facts and message checkpoints. */
export async function installStorage(directory) {
  if (installedPath && installedPath !== directory) throw new Error('Only one CLI storage profile is supported per process.');
  if (installedPath) return;
  await privateDirectory(directory);
  const { default: setGlobalVars } = await import('indexeddbshim');
  const namespace = { shimNS: true };
  setGlobalVars(namespace, {
    checkOrigin: false, databaseBasePath: directory + sep, sysDatabaseBasePath: directory + sep,
    addNonIDBGlobals: false, sqlBusyTimeout: 5000,
  });
  namespace.shimIndexedDB.__useShim();
  for (const name of ['indexedDB', 'IDBFactory', 'IDBKeyRange', 'IDBRequest', 'IDBOpenDBRequest', 'IDBDatabase', 'IDBObjectStore', 'IDBIndex', 'IDBTransaction', 'IDBCursor', 'IDBCursorWithValue', 'IDBVersionChangeEvent']) {
    if (namespace[name]) Object.defineProperty(globalThis, name, { value: namespace[name], configurable: true });
  }
  // Do not define window/location: that would switch the SDK into browser mode.
  installedPath = directory;
}

export async function storageProbe(profile) {
  await installStorage(join(profile.path, 'database'));
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wuying-cli-health', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('health');
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  try {
    const previous = await new Promise((resolve, reject) => {
      const tx = db.transaction('health', 'readonly'), req = tx.objectStore('health').get('created');
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('health', 'readwrite');
      tx.objectStore('health').put(previous || new Date().toISOString(), 'created');
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    return { durable: true, reopened: Boolean(previous), browserGlobals: typeof globalThis.window !== 'undefined' };
  } finally { db.close(); }
}
