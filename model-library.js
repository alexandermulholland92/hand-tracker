/**
 * model-library.js — the 3D models kept on this device (the user, 2026-12-01: "can you update the app to take
 * photogrammetry data to use as a 3d render?"): each one a GLB, with its name, where it came from, a picture of it,
 * its size in the real world when that's known, and where it sits for each camera (the live hands drawn inside it).
 * Kept in IndexedDB, which every platform the app runs on has (the computer apps, the website, the phones' apps):
 * a small entry per model in "models", its GLB in "glb" (so listing them doesn't read every GLB). In the computer apps
 * (2026-12-02: 3D Models an app of its own, its library "shared on computers"), Hand Tracker's and the 3D Models app's
 * pages keep one library as files in a folder both use instead (electron/model-store.js, through desktop.models), what
 * a page kept in its own database before moved there once.
 *
 *   await ModelLibrary.list()                -> entries, newest first (no GLB): { id, name, created, updated, source,
 *                                               bytes, thumb (a PNG data URL), info, metresPerUnit, placements, marks }
 *   await ModelLibrary.get(id)               -> its entry, or null
 *   await ModelLibrary.glb(id)               -> its GLB (an ArrayBuffer), or null
 *   await ModelLibrary.add({ name, glb, source, thumb, info, metresPerUnit })   -> its id
 *   await ModelLibrary.update(id, changes)   -> the entry as it is now (the GLB too, if changes.glb)
 *   await ModelLibrary.remove(id)
 *   ModelLibrary.onChange(fn)                -> a function that stops it; fn() when this page or another of this
 *                                               app's pages (or windows) changes the library (on a computer, the
 *                                               other app's too)
 *
 *   info          { vertices, triangles, points, textured, size: [x, y, z] } (in the model's own units)
 *   source        "file" (opened from a file), "mat" (built on this device from a marker mat), "colmap" (COLMAP +
 *                 OpenMVS), "colmap-web" (COLMAP in the browser), "object-capture" (Apple's)
 *   metresPerUnit how big one of the model's units is in the real world, or null when that isn't known
 *   placements    { [camera]: { position: [x, y, z], quaternion: [x, y, z, w], scale } } (model-place.js)
 *   marks         [[x, y, z], ...] points marked on the model, in its own units, for lining it up by touch
 */

(function (global) {
  const DB = "hand-tracker-3d-models";
  // (In its first days, 2026-12-02, it was "hand-tracker-models", the name Sentry's models are kept under on a phone
  // (sentry-models.js): whichever came first made it without the other's stores, so the other's failed ("One of the
  // specified object stores was not found"). Models kept there are moved here once.)
  const OLD_DB = "hand-tracker-models";
  const channel = typeof global.BroadcastChannel === "function" ? new global.BroadcastChannel(DB) : null;
  const listeners = new Set();

  function openNew() {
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

  // A database only if it's there (opening one that isn't would make it: that's undone, so the old one is Sentry's to
  // make as its own when it's needed)
  function openIfThere(name) {
    return new Promise((resolve) => {
      const req = indexedDB.open(name);
      req.onupgradeneeded = () => req.transaction.abort();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  // Every model in a database, with its GLB.
  function readAll(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["models", "glb"], "readonly");
      const out = [];
      tx.objectStore("models").getAll().onsuccess = (e) => {
        for (const entry of e.target.result || []) tx.objectStore("glb").get(entry.id).onsuccess = (g) => out.push({ entry, glb: g.target.result });
      };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error);
    });
  }

  function emptied(db) {
    return new Promise((resolve) => {
      const tx = db.transaction(["models", "glb"], "readwrite");
      tx.objectStore("models").clear();
      tx.objectStore("glb").clear();
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    });
  }

  const hasStores = (db) => db.objectStoreNames.contains("models") && db.objectStoreNames.contains("glb");

  async function moveOld() {
    const old = await openIfThere(OLD_DB);
    if (!old) return;
    try {
      if (!hasStores(old)) return;
      const kept = await readAll(old);
      if (!kept.length) return;
      const db = await openNew();
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction(["models", "glb"], "readwrite");
          for (const { entry, glb: bytes } of kept) {
            tx.objectStore("models").put(entry);
            if (bytes) tx.objectStore("glb").put(bytes, entry.id);
          }
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error("The model library couldn't be written (out of space?)."));
        });
      } finally {
        db.close();
      }
      await emptied(old); // (then emptied there, so they're moved once)
    } finally {
      old.close();
    }
  }

  let moving = null;
  function movedOld() {
    if (!moving) moving = moveOld().catch((e) => console.warn("3D models: the models kept under the old name couldn't be moved", e));
    return moving;
  }
  async function open() {
    await movedOld();
    return openNew();
  }

  // ----- The computer apps' library: files in a folder Hand Tracker and the 3D Models app share -----
  // (desktop.models, electron/model-store.js; shared() says whether this app is one of the two: the others keep theirs
  // here, in the page's database, as before)
  const files = global.desktop && global.desktop.models ? global.desktop.models : null;
  let folder = null;
  function inFolder() {
    if (!folder) {
      folder = !files ? Promise.resolve(null) : Promise.resolve(files.shared()).then(async (shared) => {
        if (!shared) return null;
        await moveToFolder().catch((e) => console.warn("3D models: the models kept in this app couldn't be moved to the library it shares", e));
        return files;
      }, () => null);
    }
    return folder;
  }
  // What this app's page kept in its own database (before the library was shared) moved into the folder, once: each
  // one not there yet, then the database emptied (only when all of them are there).
  async function moveToFolder() {
    await movedOld();
    const db = await openIfThere(DB);
    if (!db) return;
    try {
      if (!hasStores(db)) return;
      const kept = await readAll(db);
      if (!kept.length) return;
      for (const { entry, glb: bytes } of kept) {
        if (!entry || !entry.id || !bytes || (await files.get(entry.id))) continue; // (no GLB: nothing to show; there already: moved before)
        await files.put(entry, bytes);
      }
      await emptied(db);
    } finally {
      db.close();
    }
  }
  const arrayBuffer = (b) => (!b ? null : b instanceof ArrayBuffer ? b : ArrayBuffer.isView(b) ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null);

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
  // (the folder's: any window of either app changing it, told to every window of both by the app)
  if (files && files.onChange) files.onChange((ids) => listeners.forEach((fn) => fn(ids && ids.length === 1 ? ids[0] : undefined)));

  function newId() {
    const r = new Uint8Array(6);
    crypto.getRandomValues(r);
    return "m" + Date.now().toString(36) + Array.from(r, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function list() {
    const f = await inFolder();
    const all = (f ? await f.list() : await within("readonly", (s) => s.models.getAll())) || [];
    return all.sort((a, b) => (b.created || 0) - (a.created || 0));
  }

  async function get(id) {
    const f = await inFolder();
    return (f ? await f.get(id) : await within("readonly", (s) => s.models.get(id))) || null;
  }
  async function glb(id) {
    const f = await inFolder();
    const bytes = f ? arrayBuffer(await f.glb(id)) : (await within("readonly", (s) => s.glb.get(id))) || null;
    const fixed = bytes && solid(bytes);
    if (fixed) mended.add(id);
    return fixed || bytes;
  }

  // A model saved drawn as nothing, every material in it wholly see-through (COLMAP + OpenMVS's, saved before
  // model-import.js made OpenMVS's "Tr 1.000000" solid, 2026-12-05: "the 3d image on wing was blank") -> its GLB with
  // them solid, or null when it's fine as it is. (mended(id): whether the GLB read last was one, once; the page that
  // shows it keeps it so, with a picture of it as it is now)
  const mended = new Set();
  function solid(bytes) {
    try {
      const dv = new DataView(bytes);
      if (bytes.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(16, true) !== 0x4e4f534a) return null;
      const jlen = dv.getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, jlen)));
      const mats = json.materials || [];
      const clear = (m) => m.alphaMode === "BLEND" && Array.isArray(m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor) && !(m.pbrMetallicRoughness.baseColorFactor[3] > 0.01);
      if (!mats.length || !mats.every(clear)) return null;
      for (const m of mats) {
        m.pbrMetallicRoughness.baseColorFactor[3] = 1;
        delete m.alphaMode;
      }
      const enc = new TextEncoder().encode(JSON.stringify(json));
      const pad = Math.ceil(enc.length / 4) * 4;
      const rest = new Uint8Array(bytes, 20 + jlen); // (its other chunk, the binary one, as it was)
      const out = new Uint8Array(20 + pad + rest.length);
      const o = new DataView(out.buffer);
      o.setUint32(0, 0x46546c67, true);
      o.setUint32(4, 2, true);
      o.setUint32(8, out.length, true);
      o.setUint32(12, pad, true);
      o.setUint32(16, 0x4e4f534a, true);
      out.fill(0x20, 20, 20 + pad);
      out.set(enc, 20);
      out.set(rest, 20 + pad);
      return out.buffer;
    } catch {
      return null;
    }
  }

  async function add({ name, glb: bytes, source = "file", thumb = "", info = {}, metresPerUnit = null }) {
    if (!(bytes instanceof ArrayBuffer)) throw new Error("A model's GLB is an ArrayBuffer.");
    const now = Date.now();
    const entry = {
      id: newId(), name: String(name || "Model").slice(0, 120), created: now, updated: now, source,
      bytes: bytes.byteLength, thumb, info, metresPerUnit, placements: {}, marks: [],
    };
    const f = await inFolder();
    if (f) await f.put(entry, bytes); // (the app tells every window, this one too)
    else {
      await within("readwrite", (s) => {
        s.glb.put(bytes, entry.id);
        return s.models.put(entry);
      });
      changed(entry.id);
    }
    return entry.id;
  }

  async function update(id, changes = {}) {
    const entry = await get(id);
    if (!entry) throw new Error("That model isn't in the library any more.");
    const { glb: bytes, id: _ignored, ...rest } = changes;
    const next = { ...entry, ...rest, updated: Date.now() };
    if (bytes) next.bytes = bytes.byteLength;
    const f = await inFolder();
    if (f) await f.put(next, bytes || null);
    else {
      await within("readwrite", (s) => {
        if (bytes) s.glb.put(bytes, id);
        return s.models.put(next);
      });
      changed(id);
    }
    return next;
  }

  async function remove(id) {
    const f = await inFolder();
    if (f) await f.remove(id);
    else {
      await within("readwrite", (s) => {
        s.glb.delete(id);
        return s.models.delete(id);
      });
      changed(id);
    }
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  global.ModelLibrary = { list, get, glb, add, update, remove, onChange, mended: (id) => mended.delete(id) };
})(typeof window !== "undefined" ? window : self);
