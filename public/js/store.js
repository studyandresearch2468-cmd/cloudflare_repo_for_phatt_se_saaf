// Temporary storage on this device. A saved file lives in this browser's own IndexedDB until its
// expiry time and is then deleted. Nothing in here ever leaves the device. If the browser refuses
// storage (some private windows do), every function fails quietly and the app keeps working in memory.

const DB_NAME = 'phatt-se-saaf';
const STORE = 'files';
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

async function run(mode, work) {
  const db = await openDb();
  if (!db) return { ok: false };
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const holder = {};
      work(tx.objectStore(STORE), holder);
      tx.oncomplete = () => resolve({ ok: true, value: holder.req?.result });
      tx.onerror = () => resolve({ ok: false });
      tx.onabort = () => resolve({ ok: false });
    } catch {
      resolve({ ok: false });
    }
  });
}

/** True when this browser lets us keep files for the retention time. */
export async function available() {
  return Boolean(await openDb());
}

/** item: { id, createdAt, expiresAt, filename, doc, pdf (Blob), burn } */
export async function save(item) {
  return (await run('readwrite', (s) => s.put(item))).ok;
}

export async function get(id) {
  const r = await run('readonly', (s, h) => {
    h.req = s.get(id);
  });
  return r.ok ? r.value ?? null : null;
}

export async function list() {
  const r = await run('readonly', (s, h) => {
    h.req = s.getAll();
  });
  return r.ok ? r.value ?? [] : [];
}

export async function remove(id) {
  return (await run('readwrite', (s) => s.delete(id))).ok;
}

export async function removeAll() {
  return (await run('readwrite', (s) => s.clear())).ok;
}

/** Deletes every record whose time is up (or that has no valid expiry). Returns how many were deleted. */
export async function purgeExpired(now = Date.now()) {
  const db = await openDb();
  if (!db) return 0;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      let removed = 0;
      const cursor = tx.objectStore(STORE).openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) return;
        if (!(c.value?.expiresAt > now)) {
          c.delete();
          removed++;
        }
        c.continue();
      };
      tx.oncomplete = () => resolve(removed);
      tx.onerror = () => resolve(0);
      tx.onabort = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}
