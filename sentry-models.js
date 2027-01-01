/**
 * sentry-models.js — Sentry mode's two models for finding animals, downloaded the first time
 * they're wanted from this project's sentry-models releases, each checked against its size and
 * SHA-256, then kept: by the Windows, Mac and Linux app itself (electron/sentry-models.js, in
 * its data folder), on a phone by the app's own web request (mobile.fetchBytes: a page can't
 * fetch GitHub's release files) in the app's storage (IndexedDB). Trained for this app: see
 * THIRD_PARTY_NOTICES.md.
 *   finder: the object finder (object-finder.js) for cameras that don't find objects themselves:
 *     YOLOv8 nano trained further on animals (animals10-11, the OAK cameras' model too: run 10's weights and
 *     run 11's, half each, 2026-12-22), its kinds in models/kinds.js.
 *   second: the second look (second-look.js): a model of another kind (SSDLite, MobileNetV3) that
 *     finds people and animals in a black-and-white close-up (nightlook9, run 11's, 2026-12-25).
 * And the plant namer's (a beta, plant-namer.js), the same way, from the plant-models-5 release, or on the
 * website from its own copy beside the page (site):
 *   plants: the model (plants5, YOLO11s-cls), plantNames: its names (JSON).
 * And Sign Reader's (sign-reader.js), as the plant namer's, from the sign-models-1 release:
 *   signs: which of 250 signs a movement is, spelling: fingerspelled letters, sentences: the words read as an English
 *   sentence, sentencePieces: its word pieces (JSON).
 *
 *   signEyes, signRow, signRead1, signRead2, signWrite: its full translation (an add-on: sign-translator.js), in pieces.
 *
 *   await SentryModels.bytes("finder" | "second" | "plants" | "plantNames" | …, onBytes)   // its bytes (a Uint8Array),
 *                                                   // downloaded once; onBytes(n): so many of them are here so far
 *   await SentryModels.has(which)                   // here already? (by its name and size: it's checked as it's used)
 *   await SentryModels.remove(which)                // let go of again
 *   SentryModels.MODELS                             // { finder, second, plants, plantNames: { name, url, size, sha256 } }
 *   SentryModels.OLD                                // the ones before, deleted where they're kept
 *   await SentryModels.patiently(get)               // get() again by itself over a gap in the connection (PATIENCE)
 */

(function (global) {
  const RELEASES = "https://github.com/alexandermulholland92/hand-tracker/releases/download/";
  const MODELS = {
    finder: { name: "animals10-11.onnx", url: RELEASES + "sentry-models-5/animals10-11.onnx", size: 13338269, sha256: "5e39f3eaab681d9633464f741b60a2c59bb91ba105d2802bf6f1d84d3682f136" },
    second: { name: "nightlook9.onnx", url: RELEASES + "sentry-models-6/nightlook9.onnx", size: 8982877, sha256: "a07b869aee7c594c22c6709c68571214c8e8ea3450c5a0c2bb8ea303d998101b" },
  };
  // The plant namer's (a beta: plant-namer.js), from the plant-models-5 release: plant run 4's third session (YOLO11s-cls trained for
  // this app on iNaturalist's open photos of 25,682 plants and fungi of North America, 2027-01-01; its last layer in 8 bits) and its names (each
  // kind's, its genus's and family's, how much Bay Area sightings count, and when it answers with each).
  const PLANT_BASE = "https://github.com/alexandermulholland92/hand-tracker/releases/download/plant-models-5/";
  // site: the website's own copy, beside its page (scripts/build-web.js --website puts it there). parts: the big one in
  // pieces of partBytes, beside it on the release and the website, which a phone and the website download (a phone's
  // app hands a download to the page as text: 30 MB at once crashed the page; the whole is checked once joined).
  const PLANT_PARTS = [1, 2, 3, 4, 5, 6, 7].map((i) => "plants5.onnx.part" + i);
  MODELS.plants = { name: "plants5.onnx", url: PLANT_BASE + "plants5.onnx", size: 55312631, sha256: "fac80c413a638d99be82eff0623643d5fce94f2fe5ac2ac7c2c200c8a45d2299", site: "plant-models/plants5.onnx", parts: PLANT_PARTS, partBytes: 8388608 };
  MODELS.plantNames = { name: "plants5-names.json", url: PLANT_BASE + "plants5-names.json", size: 1793135, sha256: "554dabc6024458e7ae369fc4a5fb242b8c2859309c02225cda4a578e583bb802", site: "plant-models/plants5-names.json" };
  // Sign Reader's (a beta: sign-reader.js), from the sign-models-1 release: Hoyeol Sohn's networks from Google's two sign
  // language contests (2023; whose data and licences: THIRD_PARTY_NOTICES.md), put into ONNX files for this app.
  const SIGN_BASE = RELEASES + "sign-models-1/";
  MODELS.signs = { name: "signs1.onnx", url: SIGN_BASE + "signs1.onnx", size: 11011245, sha256: "f40b5da60c019a2e5118c4b11108bdbdedd4038940ecc6167093369e973cac65", site: "sign-models/signs1.onnx" };
  MODELS.spelling = { name: "spelling1.onnx", url: SIGN_BASE + "spelling1.onnx", size: 11738119, sha256: "998cbccf60f4b5be2d519c66be9938db2a1157cbfb093127203b81846f99655f", site: "sign-models/spelling1.onnx" };
  // Its sentences: a small T5 trained for this app on Tatoeba's sentences (2026-12-25; in 8 bits), and its word pieces.
  MODELS.sentences = { name: "sentences1.onnx", url: SIGN_BASE + "sentences1.onnx", size: 30250752, sha256: "34dd2ed517cf367fbb648a09364f0a02ab09b74413524984d5de3f46831be29f", site: "sign-models/sentences1.onnx", parts: ["sentences1.onnx.part1", "sentences1.onnx.part2", "sentences1.onnx.part3", "sentences1.onnx.part4"], partBytes: 8388608 };
  MODELS.sentencePieces = { name: "sentences1.json", url: SIGN_BASE + "sentences1.json", size: 370878, sha256: "c8c75e6266d9584b93135df30db40b770a4410c3be75c3d5fd20ff4995032006", site: "sign-models/sentences1.json" };
  // Its full translation, an add-on (sign-translator.js), from the sign-translator-1 release: SHuBERT's translator (MIT) made
  // smaller and taught further for this app on FLEURS-ASL (CC BY-SA 4.0, and so are these files), in five pieces.
  for (const [key, [name, size, sha256]] of Object.entries({
    signEyes: ["translator1-eyes.bin", 13982355, "b4d18f938ed5b5342de3ca6b51130af3c3832cc6cbf8bbfdf12e8a5792db4062"],
    signRow: ["translator1-signs.bin", 25301018, "dc0df54cdc2d1440ed5da10bb33b7d8ddbfbc4e001e41a1a64a3bd207aa29d68"],
    signRead1: ["translator1-read1.bin", 17655917, "dde433f1d7191a784aee5cdd26080846b9b47641b63c4769c2e2996e7eeac85f"],
    signRead2: ["translator1-read2.bin", 52473306, "19829043e5db8b06bfecaabd8d492c61940d2ae530cbbe4184a3085ab3087d39"],
    signWrite: ["translator1-write.bin", 41943321, "89d7dc0d7a65a3593afa1aeb4d0e6342eaa16cefd292e75ad75908888d5b885c"],
  })) {
    const parts = Array.from({ length: Math.ceil(size / 8388608) }, (_, i) => `${name}.part${i + 1}`);
    MODELS[key] = { name, url: RELEASES + "sign-translator-1/" + name, size, sha256, site: "sign-models/" + name, parts, partBytes: 8388608 };
  }
  // Recipe Builder's (recipe-finder.js), from the recipe-models-1 release: OpenCLIP's ViT-B/32 taught on LAION-2B (MIT) made
  // smaller for this app (its eyes in 8 bits, its words in 4), and its word pieces.
  for (const [key, [name, size, sha256]] of Object.entries({
    recipeEyes: ["recipe1-eyes.onnx", 95668572, "181fcf35072073696b7d708e4517692a5d978f622c0d2dc222b23325f9b8e79f"],
    recipeWords: ["recipe1-words.onnx", 49985919, "3d3baada5cddea82e1c82e60af4b96250a254a65acd2bda28f3d8c070a15b90f"],
  })) {
    const parts = Array.from({ length: Math.ceil(size / 8388608) }, (_, i) => `${name}.part${i + 1}`);
    MODELS[key] = { name, url: RELEASES + "recipe-models-1/" + name, size, sha256, site: "recipe-models/" + name, parts, partBytes: 8388608 };
  }
  MODELS.recipePieces = { name: "recipe1-pieces.txt", url: RELEASES + "recipe-models-1/recipe1-pieces.txt", size: 524605, sha256: "d308b7377a8ceaa9707a21614fe8c831b9196e197b7aeb69833359362907af02", site: "recipe-models/recipe1-pieces.txt" };
  const OLD = ["yolov8n_coco.onnx", "animals7.onnx", "nightlook5.onnx", "animals8.onnx", "nightlook6.onnx", "animals10.onnx", "nightlook8.onnx", "plants1.onnx", "plants1-names.json", "plants2.onnx", "plants2-names.json", "plants3.onnx", "plants3-names.json", "plants4.onnx", "plants4-names.json"]; // (sentry-models-1's second look, run 7's: sentry-models-2, run 8's: sentry-models-3, run 10's two: sentry-models-4, plant run 1's: plant-models-1, plant run 2's: plant-models-2, plant run 3's: plant-models-3, plant run 4's second session's: plant-models-4)
  const DB = "hand-tracker-models"; // (a phone's IndexedDB: each model, by its name)

  // A download over a gap in the connection: tried again by itself every few seconds, for up to a minute after it
  // first failed, unless it's for good (final, or the server's own no: its status). A phone that changes its Wi-Fi
  // can't look up an address for some seconds: the user's gave up at the first try as it joined pi's own network
  // ("Unable to resolve host "github.com"", 2026-12-23).
  const PATIENCE = { ms: 60000, step: 1000 };
  const forGood = (err) => !!err && (err.final === true || (err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429));
  async function patiently(get) {
    let since = 0;
    for (let n = 1; ; n++) {
      try {
        return await get();
      } catch (err) {
        since = since || Date.now();
        if (forGood(err) || Date.now() - since >= PATIENCE.ms) throw err;
        await new Promise((r) => setTimeout(r, Math.min(n, 5) * PATIENCE.step));
      }
    }
  }

  // The model whole: its size and SHA-256 as published.
  async function whole(bytes, model) {
    if (!bytes || bytes.length !== model.size) return false;
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") === model.sha256;
  }

  // A phone's copies, kept in IndexedDB. (3D Models' library kept its models under this same name in its first days,
  // 2026-12-02: where it came first the database has no "files", which is then added; whatever version it's at.)
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains("files")) req.result.createObjectStore("files");
      };
      req.onsuccess = () => {
        const db = req.result;
        if (db.objectStoreNames.contains("files")) return resolve(db);
        const version = db.version + 1;
        db.close();
        const up = indexedDB.open(DB, version);
        up.onupgradeneeded = () => {
          if (!up.result.objectStoreNames.contains("files")) up.result.createObjectStore("files");
        };
        up.onsuccess = () => resolve(up.result);
        up.onerror = () => reject(up.error);
      };
      req.onerror = () => reject(req.error);
    });
  }
  async function stored(fn, mode = "readonly") {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("files", mode);
        const req = fn(tx.objectStore("files"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }
  const kept = (name) => stored((s) => s.get(name)).then((b) => (b ? new Uint8Array(b) : null));
  const keep = (name, bytes) => stored((s) => s.put(bytes.slice().buffer, name), "readwrite");
  let tidied = false;
  const tidy = () => (tidied ? Promise.resolve() : stored((s) => OLD.forEach((n) => s.delete(n)), "readwrite").then(() => (tidied = true)));

  // A model in pieces (its parts, beside where it is), each got by get(address), joined. (A piece that fails is got
  // again: the ones before it are kept.)
  async function joined(model, base, get, onBytes = () => {}) {
    const out = new Uint8Array(model.size);
    let n = 0;
    for (const part of model.parts) {
      const b = await patiently(() => get(new URL(part, base).href));
      if (n + b.length > out.length) throw new Error("its model didn't download whole (its parts are too long)");
      out.set(b, n);
      n += b.length;
      onBytes(n);
    }
    return out.subarray(0, n);
  }
  // The website's own copy (a model with a site: a page can't fetch GitHub's release files), in its parts where it
  // has them (Cloudflare Pages takes files up to 25 MiB).
  async function fromSite(model, onBytes) {
    const at = new URL(model.site, global.location.href);
    const get = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw Object.assign(new Error(`its download failed (${res.status})`), { status: res.status });
      return new Uint8Array(await res.arrayBuffer());
    };
    return model.parts ? joined(model, at, get, onBytes) : patiently(() => get(at.href));
  }

  const fetching = {}; // (one download of each at a time)
  const onDesktop = () => (global.desktop && desktop.sentry && desktop.sentry.model ? desktop.sentry : null);
  async function bytes(which, onBytes = null) {
    const model = MODELS[which];
    if (!model) throw new Error(`no such model (${which})`);
    const desk = onDesktop();
    if (desk) {
      const undo = onBytes && desk.onModelBytes ? desk.onModelBytes((name, n) => name === which && onBytes(n)) : null;
      return desk.model(which).finally(() => undo && undo());
    }
    const app = !!(global.mobile && mobile.fetchBytes);
    if (!app && !model.site) throw new Error("it needs the Hand Tracker app");
    if (!fetching[which]) {
      fetching[which] = (async () => {
        tidy().catch(() => {});
        const here = await kept(model.name).catch(() => null);
        if (await whole(here, model)) return here;
        const got = !app ? await fromSite(model, onBytes || undefined) : model.parts ? await joined(model, model.url, (u) => mobile.fetchBytes(u), onBytes || undefined) : await patiently(() => mobile.fetchBytes(model.url));
        if (!(await whole(got, model))) throw new Error("its model didn't download whole (it didn't match its checksum)");
        await keep(model.name, got).catch(() => {}); // (used this time either way)
        return got;
      })().finally(() => delete fetching[which]);
    }
    return fetching[which];
  }

  async function has(which) {
    const model = MODELS[which], desk = onDesktop();
    if (!model) return false;
    if (desk) return !!desk.hasModel && desk.hasModel(which);
    return stored((s) => s.count(model.name)).then((n) => n > 0, () => false);
  }
  async function remove(which) {
    const desk = onDesktop();
    if (!MODELS[which]) return;
    if (desk) await (desk.removeModel && desk.removeModel(which));
    else await stored((s) => s.delete(MODELS[which].name), "readwrite");
  }

  const api = { bytes, has, remove, MODELS, OLD, patiently, PATIENCE };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SentryModels = api;
})(typeof window !== "undefined" ? window : globalThis);
