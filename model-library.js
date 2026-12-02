/**
 * model-library.js — the 3D models kept on this device (the user, 2026-12-01: "can you update the app to take
 * photogrammetry data to use as a 3d render?"): each one a GLB, with its name, where it came from, a picture of it,
 * its size in the real world when that's known, and where it sits for each camera (the live hands drawn inside it).
 * Kept in IndexedDB, which every platform the app runs on has (the computer apps, the website, the phones' apps):
 * a small entry per model in "models", its GLB in "glb" (so listing them doesn't read every GLB).
 *
 *   await ModelLibrary.list()                -> entries, newest first (no GLB): { id, name, created, updated, source,
 *                                               bytes, thumb (a PNG data URL), info, metresPerUnit, placements, marks }
 *   await ModelLibrary.get(id)               -> its entry, or null
 *   await ModelLibrary.glb(id)               -> its GLB (an ArrayBuffer), or null
 *   await ModelLibrary.add({ name, glb, source, thumb, info, metresPerUnit })   -> its id
 *   await ModelLibrary.update(id, changes)   -> the entry as it is now (the GLB too, if changes.glb)
 *   await ModelLibrary.remove(id)
 *   ModelLibrary.onChange(fn)                -> a function that stops it; fn() when this page or another of this
 *                                               app's pages (or windows) changes the library
 *
 *   info          { vertices, triangles, points, textured, size: [x, y, z] } (in the model's own units)
 *   source        "file" (opened from a file), "mat" (built on this device from a marker mat), "colmap" (COLMAP +
 *                 OpenMVS), "colmap-web" (COLMAP in the browser), "object-capture" (Apple's)
 *   metresPerUnit how big one of the model's units is in the real world, or null when that isn't known
 *   placements    { [camera]: { position: [x, y, z], quaternion: [x, y, z, w], scale } } (model-place.js)
 *   marks         [[x, y, z], ...] points marked on the model, in its own units, for lining it up by touch
 */

(function (global) {
  const DB = "hand-tracker-models";
  const channel = typeof global.BroadcastChannel === "function" ? new global.BroadcastChannel(DB) : null;
  const listeners = new Set();

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("models")) db.createObjectStore("models", { keyPath: "id" });
        if (!db.objectStoreNames.contains("glb")) db.createObjectStore("glb");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // fn(stores) inside one transaction over both stores; resolves with what fn's last request gave.
  async function within(mode, fn) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(["models", "glb"], mode);
        let last = null;
        const req = fn({ models: tx.objectStore("models"), glb: tx.objectStore("glb") });
        if (req) req.onsuccess = () => (last = req.result);
        tx.oncomplete = () => resolve(last);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("The model library couldn't be written (out of space?)."));
      });
    } finally {
      db.close();
    }
  }

  function changed(id) {
    for (const fn of listeners) {
      try {
        fn(id);
      } catch (e) {
        console.warn(e);
      }
    }
    if (channel) channel.postMessage({ id });
  }
  if (channel) channel.onmessage = (e) => listeners.forEach((fn) => fn(e.data && e.data.id));

  function newId() {
    const r = new Uint8Array(6);
    crypto.getRandomValues(r);
    return "m" + Date.now().toString(36) + Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function list() {
    const all = (await within("readonly", (s) => s.models.getAll())) || [];
    return all.sort((a, b) => (b.created || 0) - (a.created || 0));
  }

  const get = (id) => within("readonly", (s) => s.models.get(id)).then((e) => e || null);
  const glb = (id) => within("readonly", (s) => s.glb.get(id)).then((b) => b || null);

  async function add({ name, glb: bytes, source = "file", thumb = "", info = {}, metresPerUnit = null }) {
    if (!(bytes instanceof ArrayBuffer)) throw new Error("A model's GLB is an ArrayBuffer.");
    const now = Date.now();
    const entry = {
      id: newId(), name: String(name || "Model").slice(0, 120), created: now, updated: now, source,
      bytes: bytes.byteLength, thumb, info, metresPerUnit, placements: {}, marks: [],
    };
    await within("readwrite", (s) => {
      s.glb.put(bytes, entry.id);
      return s.models.put(entry);
    });
    changed(entry.id);
    return entry.id;
  }

  async function update(id, changes = {}) {
    const entry = await get(id);
    if (!entry) throw new Error("That model isn't in the library any more.");
    const { glb: bytes, id: _ignored, ...rest } = changes;
    const next = { ...entry, ...rest, updated: Date.now() };
    if (bytes) next.bytes = bytes.byteLength;
    await within("readwrite", (s) => {
      if (bytes) s.glb.put(bytes, id);
      return s.models.put(next);
    });
    changed(id);
    return next;
  }

  async function remove(id) {
    await within("readwrite", (s) => {
      s.glb.delete(id);
      return s.models.delete(id);
    });
    changed(id);
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  global.ModelLibrary = { list, get, glb, add, update, remove, onChange };
})(typeof window !== "undefined" ? window : self);
