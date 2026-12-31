// The book lives in this browser: entries and photos in IndexedDB, settings in localStorage.
// If the browser blocks storage, everything still works until the page is closed.

const NAME = "nota-jadi-buku";
let db = null;
const memory = { entries: new Map(), photos: new Map() };

export async function open() {
  try {
    db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("entries", { keyPath: "id" });
        request.result.createObjectStore("photos");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    db = null;
  }
}

const run = (store, mode, action) =>
  new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
  });

export const allEntries = () => (db ? run("entries", "readonly", (s) => s.getAll()) : Promise.resolve([...memory.entries.values()]));
export const putEntries = (entries) =>
  db
    ? run("entries", "readwrite", (s) => entries.map((e) => s.put(e)).at(-1))
    : Promise.resolve(entries.forEach((e) => memory.entries.set(e.id, e)));
export const removeEntry = (id) => (db ? run("entries", "readwrite", (s) => s.delete(id)) : Promise.resolve(memory.entries.delete(id)));
export const putPhoto = (key, photo) => (db ? run("photos", "readwrite", (s) => s.put(photo, key)) : Promise.resolve(memory.photos.set(key, photo)));
export const getPhoto = (key) => (db ? run("photos", "readonly", (s) => s.get(key)) : Promise.resolve(memory.photos.get(key)));
export async function clear() {
  memory.entries.clear();
  memory.photos.clear();
  if (db) {
    await run("entries", "readwrite", (s) => s.clear());
    await run("photos", "readwrite", (s) => s.clear());
  }
}

export function setting(key, value) {
  try {
    if (value === undefined) return JSON.parse(localStorage.getItem(`${NAME}.${key}`));
    localStorage.setItem(`${NAME}.${key}`, JSON.stringify(value));
  } catch {
    // Private windows may refuse storage. The setting then lasts until the page is closed.
  }
  return value ?? null;
}
