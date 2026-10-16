import { isThemeSelection, migrateLegacyThemeSelection } from "../extensions/manager/selection.ts";
const DATABASE_NAME = "nanomusic";
const STORE_NAME = "preferences";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readPreference<T>(key: string): Promise<T | undefined> {
  const database = await openDatabase();
  return new Promise<T | undefined>((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
    request.onsuccess = () => { resolve(request.result as T | undefined); database.close(); };
    request.onerror = () => { reject(request.error); database.close(); };
  });
}

export async function writePreference<T>(key: string, value: T): Promise<void> {
  const database = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(value, key);
    transaction.oncomplete = () => { resolve(); database.close(); };
    transaction.onerror = transaction.onabort = () => { reject(transaction.error); database.close(); };
  });
}

// Selection and migration marker commit together. Old keys remain readable by old builds.
export async function migrateThemeSelection(): Promise<import("../extensions/manager/selection").ThemeSelectionV1> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, "readwrite"), store = tx.objectStore(STORE_NAME);
    const selected = store.get("themeSelection.v1"), theme = store.get("theme"), mode = store.get("visualMode");
    let result: import("../extensions/manager/selection").ThemeSelectionV1;
    mode.onsuccess = () => {
      if (selected.result !== undefined && !isThemeSelection(selected.result)) { tx.abort(); return; }
      result = selected.result ?? migrateLegacyThemeSelection(theme.result, mode.result);
      store.put(result, "themeSelection.v1"); store.put({version:1}, "themeSelection.migration");
    };
    tx.oncomplete = () => { database.close(); resolve(result); };
    tx.onabort = tx.onerror = () => { database.close(); reject(tx.error ?? new Error("Unsupported saved theme selection; retained without overwrite")); };
  });
}
