/**
 * model-store.js — the 3D models' library as files in a folder, for the computer apps (the user, 2026-12-02: 3D Models
 * an app of its own, its library "shared on computers": Hand Tracker's 3D Models page and the 3D Models app see the same
 * models). A browser keeps a page's data per app (each app has its own IndexedDB), so the apps' pages keep it here
 * instead (model-library.js, through preload.js's desktop.models): in the folder both apps use,
 *   <id>.json   the model's entry (its name, picture, size, placements...: model-library.js's entry, as it is)
 *   <id>.glb    its GLB
 * each written whole to a file of its own first and then put in place (a reader never sees half of one). A change made
 * by either app, in any of its windows, is told to every window of both (the folder watched), a moment later.
 *
 *   const store = ModelStore.open(dir)
 *   await store.list()            -> entries (no GLB)
 *   await store.get(id)           -> its entry, or null
 *   await store.glb(id)           -> its GLB (a Buffer), or null
 *   await store.put(entry, glb?)  -> the entry (glb: its GLB's bytes, when it's new or changed)
 *   await store.remove(id)
 *   store.onChange(fn)            -> a function that stops it; fn(ids) a moment after models change
 *   store.close()
 */

const fs = require("fs");
const fsp = fs.promises;
const path = require("path");

// A model's id is its files' name: only these (model-library.js makes "m" + letters and digits).
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_ENTRY = 16 * 1024 * 1024; // (an entry is small: its name, a picture, placements)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkId(id) {
  if (typeof id !== "string" || !ID.test(id)) throw new Error("That isn't a model's id.");
  return id;
}

// Windows can refuse a file for a moment while the other app has it open: tried again a few times.
async function retried(fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 8 || !["EPERM", "EBUSY", "EACCES"].includes(e && e.code)) throw e;
      await sleep(40 * (i + 1));
    }
  }
}

async function writeWhole(file, data) {
  const tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 10)}.tmp`;
  await fsp.writeFile(tmp, data);
  try {
    await retried(() => fsp.rename(tmp, file));
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    throw e;
  }
}

const missing = (e) => e && e.code === "ENOENT";

function open(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (id, ext) => path.join(dir, `${checkId(id)}.${ext}`);
  const listeners = new Set();
  let pending = new Set();
  let timer = null;
  function told(id) {
    pending.add(id);
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        const ids = [...pending];
        pending = new Set();
        for (const fn of listeners) {
          try {
            fn(ids);
          } catch (e) {
            console.warn(e);
          }
        }
      }, 120);
    }
  }
  // (the other app's changes, and this one's: told once each, a moment after)
  let watcher = null;
  try {
    watcher = fs.watch(dir, (_event, name) => {
      const m = /^([A-Za-z0-9_-]{1,80})\.(json|glb)$/.exec(String(name || ""));
      if (m) told(m[1]);
      else if (!name) told("");
    });
    watcher.on("error", () => {});
  } catch {}

  async function readEntry(id) {
    let text;
    try {
      text = await retried(() => fsp.readFile(file(id, "json"), "utf8"));
    } catch (e) {
      if (missing(e)) return null;
      throw e;
    }
    try {
      const entry = JSON.parse(text);
      return entry && typeof entry === "object" ? { ...entry, id } : null;
    } catch {
      return null; // (not a whole entry: left out)
    }
  }

  return {
    dir,
    async list() {
      let names;
      try {
        names = await fsp.readdir(dir);
      } catch (e) {
        if (missing(e)) return [];
        throw e;
      }
      const out = [];
      for (const name of names) {
        const m = /^([A-Za-z0-9_-]{1,80})\.json$/.exec(name);
        if (!m) continue;
        const entry = await readEntry(m[1]);
        if (entry) out.push(entry);
      }
      return out;
    },
    get: async (id) => readEntry(checkId(id)),
    async glb(id) {
      try {
        return await retried(() => fsp.readFile(file(id, "glb")));
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
    },
    async put(entry, glb) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("A model's entry is an object.");
      const id = checkId(entry.id);
      const text = JSON.stringify(entry);
      if (text.length > MAX_ENTRY) throw new Error("That model's entry is too big.");
      if (glb != null) {
        const bytes = Buffer.isBuffer(glb) ? glb : glb instanceof ArrayBuffer ? Buffer.from(glb) : ArrayBuffer.isView(glb) ? Buffer.from(glb.buffer, glb.byteOffset, glb.byteLength) : null;
        if (!bytes) throw new Error("A model's GLB is bytes.");
        await writeWhole(file(id, "glb"), bytes); // (its GLB first: an entry is never there without it)
      }
      await writeWhole(file(id, "json"), text);
      told(id);
      return entry;
    },
    async remove(id) {
      checkId(id);
      for (const ext of ["json", "glb"]) {
        try {
          await retried(() => fsp.unlink(file(id, ext)));
        } catch (e) {
          if (!missing(e)) throw e;
        }
      }
      told(id);
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      listeners.clear();
      if (timer) clearTimeout(timer);
      if (watcher) watcher.close();
    },
  };
}

module.exports = { open, ID };
