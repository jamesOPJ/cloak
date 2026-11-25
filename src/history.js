// Chats: saved only on this computer (the extension's own IndexedDB; never sent anywhere), so a conversation can be
// opened again later, with its answers restored and its AI use record. One chat, all chats, or saving itself can be
// turned off from the Chats panel.
const DB = "cloak", STORE = "chats";
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { dbp = null; reject(r.error); };
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("aborted"));
  });
}
// A conversation holds Maps (placeholder -> value) and Sets: kept as plain data.
export const pack = (v) => JSON.stringify(v, (k, x) => (x instanceof Map ? { __map: [...x] } : x instanceof Set ? { __set: [...x] } : x));
export const unpack = (s) => JSON.parse(s, (k, x) => {
  if (x && typeof x === "object" && !Array.isArray(x)) {
    if (Array.isArray(x.__map) && Object.keys(x).length === 1) return new Map(x.__map);
    if (Array.isArray(x.__set) && Object.keys(x).length === 1) return new Set(x.__set);
  }
  return x;
});
export const saveChat = (rec) => tx("readwrite", (s) => s.put({ id: rec.id, title: rec.title, updated: rec.updated, data: pack(rec.data) }));
export async function listChats() {
  const all = (await tx("readonly", (s) => s.getAll())) || [];
  return all.map(({ id, title, updated }) => ({ id, title, updated })).sort((a, b) => b.updated - a.updated);
}
export async function loadChat(id) {
  const r = await tx("readonly", (s) => s.get(id));
  return r ? { ...r, data: unpack(r.data) } : null;
}
/** Is this chat still saved? (it may have been deleted in another tab) */
export async function hasChat(id) { return (await tx("readonly", (s) => s.getKey(id))) !== undefined; }
export const deleteChat = (id) => tx("readwrite", (s) => s.delete(id));
export const deleteAll = () => tx("readwrite", (s) => s.clear());
