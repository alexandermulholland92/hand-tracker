/**
 * plant-namer.js — the plant and fungus namer, a beta (the user, 2026-11-29: "put it into the app for
 * testing purposes", then "make it public but with the testing note / Call it beta"; 2026-12-23: a page
 * and an app of its own, Plant & Fungus Namer, plant-namer.html and plant-namer-page.js, its card out of
 * Hand Tracker, which keeps the 🌿 on its cameras behind More settings' "Plant namer on cameras (beta)",
 * off unless turned on; in the apps and on the website): it names the
 * plant or fungus in a picture, or at a spot in it, as iNaturalist does. Its model (plant run 4's third session,
 * 2027-01-01: YOLO11s-cls trained for this app, on from the second's, on iNaturalist's open photos of
 * 25,682 plants and fungi of North America) is downloaded the first time it's wanted and checked
 * (sentry-models.js's "plants", 55.3 MB, and "plantNames", its names), and runs in a worker of its own
 * (plant-namer-worker.js).
 *
 * It looks at a square: the middle (as tall as the picture's shorter side), or around a spot
 * clicked or tapped (half that). Bay Area sightings count for more (the user's choice of species,
 * 2026-11-25): each kind's share is weighed by (its sightings / its training photos) ^ 0.5, a Bay
 * Area sighting counting ten times one elsewhere in California (plantNames' weights; chosen on the
 * validation photos: tools/plants_answer.py). It answers with the species when its share is 0.25 or
 * more, else the genus (0.65), else the family (0.81), else it isn't sure: each right 9 times in 10
 * on validation, as common as each kind is in the Bay Area. On the test photos, counted that way:
 * its first guess right 84% of the time, its five 94%, a species it names 88% (93% of photos). It
 * shows its five likeliest species beside. It never says whether anything is safe to eat.
 *
 * Where you are (the user, 2026-12-23: "Choose where you are"): California or all of North America instead, picked on
 * Plant & Fungus Namer's page, never looked up; remembered on this device, for Hand Tracker's cameras too. Their weights
 * and limits: plant-places.js. On the test photos, as common as in California, its first guess right 82% of the time and
 * its five 94%; as in North America 78% and 93% (with the Bay Area's weights: 64% and 86%).
 * Several photos of one plant (the user, the same day), named together: plant-namer-worker.js's together().
 *
 *   PlantNamer.prepare(now)             // downloaded (once) and loaded, if it isn't; tried again a minute after it fails
 *   PlantNamer.state()                  // { state: "off" | "loading" | "ready" | "failed", error }
 *   await PlantNamer.name(image, { spot, side, mirrored, tap, keep, together })   // -> a result (plant-namer-ui.js says its shape);
 *     image: a video, canvas, img or ImageBitmap (what it shows as this is called); spot: [x, y] 0-1 of the picture as shown (null: the
 *     middle); side: the square's side as a share of its shorter side; mirrored: it's shown mirrored; tap: asked for
 *     by hand (after a failure it's tried again at once, not a minute later); keep: a name to keep this look under;
 *     together: the names of looks kept before at the same plant, named with this one
 *   PlantNamer.forget([name, ...])                          // looks kept, let go
 *   PlantNamer.cut(image, { spot, mirrored })               // what it would look at there, a small canvas: named again as it is
 *   PlantNamer.place() / await PlantNamer.setPlace(id) / PlantNamer.onPlace(cb)   // where you are: an id of PLACES
 *   PlantNamer.enabled() / PlantNamer.onEnabled(cb)          // Hand Tracker's switch for its cameras' 🌿
 *   PlantNamer.initSwitch({ toggle, prefs, setPref })        // (initSwitch keeps it: multi-camera.js's tiles
 *     have the 🌿 while it's on); on the website too, its model from the website's own copy (sentry-models.js's site)
 */

(function (global) {
  const RETRY_MS = 60000;
  const SIZE = 224; // (plant-namer-worker.js's)
  const SPOT_SIDE = 0.5; // (a spot's square: half the picture's shorter side)
  const PLACES = ["bay-area", "california", "north-america"]; // (the first: unless another's picked; plant-namer-ui.js has their names)
  const PLACE_KEY = "plants.place";

  let worker = null, names = null;
  let state = "off", error = "", failedAt = 0, preparing = null;
  let nextId = 1;
  const waiting = new Map(); // id -> { resolve, reject }

  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  function failed(err) {
    state = "failed";
    error = errText(err);
    failedAt = Date.now();
    if (worker) worker.terminate();
    worker = null; // (a fresh one next time)
    for (const w of waiting.values()) w.reject(err); // (what else it was asked: no answer comes now)
    waiting.clear();
  }

  function start() {
    if (worker) return worker;
    worker = new Worker("plant-namer-worker.js");
    worker.onmessage = (e) => {
      const { id, ok, error: why, ...rest } = e.data || {};
      const w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (ok) w.resolve(rest);
      else w.reject(new Error(why || "The plant namer failed."));
    };
    worker.onerror = (e) => {
      failed(new Error((e && e.message) || "The plant namer didn't load."));
    };
    return worker;
  }
  function ask(msg, transfer = []) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      start().postMessage({ id, ...msg }, transfer);
    });
  }
  const own = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);

  function prepare(now = false) {
    if (state === "ready" || preparing) return preparing || Promise.resolve();
    if (state === "failed" && !now && Date.now() - failedAt < RETRY_MS) return Promise.resolve();
    state = "loading";
    error = "";
    preparing = (async () => {
      if (!global.SentryModels) throw new Error("its model isn't in this Hand Tracker");
      const list = JSON.parse(new TextDecoder().decode(await SentryModels.bytes("plantNames")));
      const model = own(await SentryModels.bytes("plants"));
      const kinds = list.kinds;
      const weights = new Float32Array(kinds.map((k) => k[6]));
      const genus = new Int32Array(kinds.map((k) => k[4])), family = new Int32Array(kinds.map((k) => k[5]));
      await ask({ model, weights: weights.buffer, limits: list.answer, genus: genus.buffer, family: family.buffer, genera: list.genera.length, families: list.families.length }, [model, weights.buffer, genus.buffer, family.buffer]);
      for (let told = PLACES[0]; told !== place; ) await tell((told = place)); // (picked again meanwhile: that one)
      names = list;
      state = "ready";
    })()
      .catch(failed)
      .finally(() => (preparing = null));
    return preparing;
  }

  // ---------- where you are ----------
  const storedPlace = () => {
    try {
      const id = localStorage.getItem(PLACE_KEY);
      return PLACES.includes(id) ? id : PLACES[0];
    } catch {
      return PLACES[0];
    }
  };
  let place = storedPlace();
  const placed = [];
  const tell = (id) => ask({ place: id === PLACES[0] ? null : id });
  async function setPlace(id, save = true) {
    if (!PLACES.includes(id) || id === place) return;
    place = id;
    if (save) {
      try {
        localStorage.setItem(PLACE_KEY, id);
      } catch {}
    }
    if (state === "ready") await tell(id).catch(failed); // (else as it gets ready)
    for (const cb of placed) cb(place);
  }
  if (global.addEventListener) global.addEventListener("storage", (e) => e.key === PLACE_KEY && setPlace(storedPlace(), false)); // (picked in another window)

  const forget = (looks) => void (worker && looks.length && ask({ forget: looks }).catch(() => {}));

  // The square looked at, in the picture's pixels (w x h) -> { x, y, s }, and as shown (0-1).
  function square(w, h, spot, side = spot ? SPOT_SIDE : 1, mirrored = false) {
    const s = Math.max(1, Math.min(w, h) * Math.max(0.05, Math.min(1, side)));
    const [ux, uy] = spot || [0.5, 0.5];
    const cx = (mirrored ? 1 - ux : ux) * w, cy = uy * h;
    const x = Math.max(0, Math.min(w - s, cx - s / 2)), y = Math.max(0, Math.min(h - s, cy - s / 2));
    const shown = mirrored ? [1 - (x + s) / w, y / h, 1 - x / w, (y + s) / h] : [x / w, y / h, (x + s) / w, (y + s) / h];
    return { x, y, s, shown };
  }

  const sizeOf = (image) => [image.videoWidth || image.naturalWidth || image.width || 0, image.videoHeight || image.naturalHeight || image.height || 0];
  const small = () => Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
  function draw(on, image, sq) {
    const g = on.getContext("2d", { willReadFrequently: true });
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.clearRect(0, 0, SIZE, SIZE);
    g.drawImage(image, sq.x, sq.y, sq.s, sq.s, 0, 0, SIZE, SIZE);
    return on;
  }
  let canvas = null;
  function pixels(image, sq) {
    if (!canvas) canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(SIZE, SIZE) : small();
    return draw(canvas, image, sq).getContext("2d").getImageData(0, 0, SIZE, SIZE).data.buffer;
  }
  function cut(image, { spot = null, mirrored = false } = {}) {
    const [w, h] = sizeOf(image);
    return w && h ? draw(small(), image, square(w, h, spot, undefined, mirrored)) : null;
  }

  // The worker's answer as words: the species when it's sure enough, else the genus or family.
  function result(r, sq) {
    const kinds = names.kinds, genera = names.genera, families = names.families, t = r.limits || {};
    const kind = (i) => kinds[i] || [0, "?", "", 0, 0, 0, 1];
    const guesses = r.top.map(([i, share]) => ({ name: kind(i)[1], common: kind(i)[2], share, fungus: kind(i)[3] === 1 }));
    const [top, topShare] = r.top[0];
    let answer = { level: null, name: "", common: "", share: topShare };
    if (topShare >= t.species) answer = { level: "species", name: kind(top)[1], common: kind(top)[2], share: topShare };
    else if (r.genus[1] >= t.genus) answer = { level: "genus", name: genera[r.genus[0]][0], common: genera[r.genus[0]][1], share: r.genus[1] };
    else if (r.family[1] >= t.family) answer = { level: "family", name: families[r.family[0]][0], common: families[r.family[0]][1], share: r.family[1] };
    // (a fungus: its answer is, or its likeliest guess when it isn't sure; a genus or family is all one kingdom)
    const group = answer.level === "genus" ? kinds.find((k) => k[4] === r.genus[0]) : answer.level === "family" ? kinds.find((k) => k[5] === r.family[0]) : null;
    return { answer, guesses, fungus: (group || kind(top))[3] === 1, region: sq.shown, model: names.model, place: r.place || PLACES[0], photos: r.photos };
  }

  async function name(image, { spot = null, side = spot ? SPOT_SIDE : 1, mirrored = false, tap = false, keep = "", together = [] } = {}) {
    if (state !== "ready") {
      // (a failure is said for a minute, then it's tried again; at once when it's asked for by hand)
      if (state === "failed" && !tap && Date.now() - failedAt < RETRY_MS) throw Object.assign(new Error(`The plant namer couldn't get ready: ${error}`), { again: true }); // (again: asked again by itself, plant-namer-ui.js)
      prepare(true);
      const mb = Math.round(((global.SentryModels && SentryModels.MODELS.plants.size) || 0) / 1e6);
      return { busy: `Getting the plant namer ready: its model (${mb} MB) is downloaded once, then it's named here…` };
    }
    if (!image) return { error: "There's no picture to name." };
    const [w, h] = sizeOf(image);
    if (!w || !h) return { error: "There's no picture yet." };
    const sq = square(w, h, spot, side, mirrored);
    const px = pixels(image, sq), asked = worker;
    try {
      return result(await ask({ pixels: px, keep, together }, [px]), sq);
    } catch (err) {
      if (worker === asked) failed(err); // (else it's failed already, and there may be a fresh one)
      throw err;
    }
  }

  // ---------- Hand Tracker's switch: the 🌿 on each of its cameras ----------
  let on = false;
  const listeners = [];
  const enabled = () => on;
  const onEnabled = (cb) => listeners.push(cb);

  function initSwitch({ toggle, prefs = {}, setPref = () => {} }) {
    function show() {
      toggle.classList.toggle("active", on);
      toggle.setAttribute("aria-pressed", String(on));
      toggle.firstChild.textContent = `Plant namer on cameras (beta): ${on ? "ON" : "OFF"}`;
    }
    on = prefs.plantNamer === true;
    show();
    toggle.addEventListener("click", () => {
      on = !on;
      setPref("plantNamer", on);
      show();
      if (on) prepare(); // (its model, downloaded the first time: ready by the time it's wanted)
      for (const cb of listeners) cb(on);
    });
    if (on) prepare();
  }

  const api = { prepare, name, forget, cut, state: () => ({ state, error }), PLACES, place: () => place, setPlace, onPlace: (cb) => placed.push(cb), enabled, onEnabled, initSwitch, square };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.PlantNamer = api;
})(typeof window !== "undefined" ? window : globalThis);
