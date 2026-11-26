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
// A name the user gave a chat, and its pin, are theirs: saving the next answer keeps them (the automatic title, the
// first line as sent, is kept beside it so an emptied name can go back to it).
export function merged(old, rec, data) {
  const named = !!old?.named;
  return { id: rec.id, auto: rec.title, title: named ? old.title : rec.title, named, pinned: !!old?.pinned, updated: rec.updated, data };
}
export function renamed(old, name) {
  const t = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 90);
  return t ? { ...old, title: t, named: true } : { ...old, title: old.auto || old.title, named: false };
}
// read and write in one transaction, so another tab's change in between is not lost
const change = (id, fn) => tx("readwrite", (s) => { const g = s.get(id); g.onsuccess = () => { const v = fn(g.result); if (v) s.put(v); }; return g; });
export function saveChat(rec) {
  const data = pack(rec.data);
  return change(rec.id, (old) => merged(old, rec, data));
}
export const renameChat = (id, name) => change(id, (old) => old && renamed(old, name));
export const pinChat = (id, on) => change(id, (old) => old && { ...old, pinned: !!on });
export const sortChats = (list) => [...list].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated - a.updated);
export async function listChats() {
  const all = (await tx("readonly", (s) => s.getAll())) || [];
  return sortChats(all.map(({ id, title, updated, pinned, named }) => ({ id, title, updated, pinned: !!pinned, named: !!named })));
}
export async function loadChat(id) {
  const r = await tx("readonly", (s) => s.get(id));
  return r ? { ...r, data: unpack(r.data) } : null;
}
/** Is this chat still saved? (it may have been deleted in another tab) */
export async function hasChat(id) { return (await tx("readonly", (s) => s.getKey(id))) !== undefined; }
export const deleteChat = (id) => tx("readwrite", (s) => s.delete(id));
export const deleteAll = () => tx("readwrite", (s) => s.clear());
