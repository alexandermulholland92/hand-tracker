/**
 * plant-namer.js — the plant and fungus namer, a beta (the user, 2026-11-29: "put it into the app for
 * testing purposes", then "make it public but with the testing note / Call it beta": behind More
 * settings' "Plant namer (beta)", off unless turned on, in the apps and on the website): it names the
 * plant or fungus in a picture, or at a spot in it, as iNaturalist does. Its model (plant run 4,
 * 2026-12-23: YOLO11s-cls trained for this app, on from plant run 3's, on iNaturalist's open photos of
 * 25,682 plants and fungi of North America) is downloaded the first time it's wanted and checked
 * (sentry-models.js's "plants", 55.3 MB, and "plantNames", its names), and runs in a worker of its own
 * (plant-namer-worker.js).
 *
 * It looks at a square: the middle (as tall as the picture's shorter side), or around a spot
 * clicked or tapped (half that). Bay Area sightings count for more (the user's choice of species,
 * 2026-11-25): each kind's share is weighed by (its sightings / its training photos) ^ 0.5, a Bay
 * Area sighting counting ten times one elsewhere in California (plantNames' weights; chosen on the
 * validation photos: tools/plants_answer.py). It answers with the species when its share is 0.22 or
 * more, else the genus (0.46), else the family (0.74), else it isn't sure: each right 9 times in 10
 * on validation, as common as each kind is in the Bay Area. On the test photos, counted that way:
 * its first guess right 83% of the time, its five 94%, a species it names 87% (93% of photos). It
 * shows its five likeliest species beside. It never says whether anything is safe to eat.
 *
 *   PlantNamer.prepare(now)             // downloaded (once) and loaded, if it isn't; tried again a minute after it fails
 *   PlantNamer.state()                  // { state: "off" | "loading" | "ready" | "failed", error }
 *   await PlantNamer.name(image, { spot, side, mirrored, tap })   // -> a result (plant-namer-ui.js says its shape);
 *     image: a video, canvas, img or ImageBitmap; spot: [x, y] 0-1 of the picture as shown (null: the
 *     middle); side: the square's side as a share of its shorter side; mirrored: it's shown mirrored; tap: asked for
 *     by hand (after a failure it's tried again at once, not a minute later)
 *   PlantNamer.enabled() / PlantNamer.onEnabled(cb)          // the switch (initPage keeps it)
 *   PlantNamer.initPage({ toggle, card, wrap, stage, frame, mirrored, prefs, setPref, phone, cameras })
 *     the main page's: the switch, its card (Name it over the picture; Open Photo…) and, on a phone,
 *     Name it full screen with the back camera (cameras: { list, current, use } from app.js); on the
 *     website too, its model from the website's own copy (sentry-models.js's site)
 */

(function (global) {
  const RETRY_MS = 60000;
  const SIZE = 224; // (plant-namer-worker.js's)
  const SPOT_SIDE = 0.5; // (a spot's square: half the picture's shorter side)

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
      const err = new Error((e && e.message) || "The plant namer didn't load.");
      for (const w of waiting.values()) w.reject(err);
      waiting.clear();
      failed(err);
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
      await ask({ model, weights: weights.buffer, genus: genus.buffer, family: family.buffer, genera: list.genera.length, families: list.families.length }, [model, weights.buffer, genus.buffer, family.buffer]);
      names = list;
      state = "ready";
    })()
      .catch(failed)
      .finally(() => (preparing = null));
    return preparing;
  }

  // The square looked at, in the picture's pixels (w x h) -> { x, y, s }, and as shown (0-1).
  function square(w, h, spot, side, mirrored) {
    const s = Math.max(1, Math.min(w, h) * Math.max(0.05, Math.min(1, side)));
    const [ux, uy] = spot || [0.5, 0.5];
    const cx = (mirrored ? 1 - ux : ux) * w, cy = uy * h;
    const x = Math.max(0, Math.min(w - s, cx - s / 2)), y = Math.max(0, Math.min(h - s, cy - s / 2));
    const shown = mirrored ? [1 - (x + s) / w, y / h, 1 - x / w, (y + s) / h] : [x / w, y / h, (x + s) / w, (y + s) / h];
    return { x, y, s, shown };
  }

  let canvas = null;
  function pixels(image, sq) {
    if (!canvas) {
      canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(SIZE, SIZE) : Object.assign(document.createElement("canvas"), { width: SIZE, height: SIZE });
    }
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.clearRect(0, 0, SIZE, SIZE);
    g.drawImage(image, sq.x, sq.y, sq.s, sq.s, 0, 0, SIZE, SIZE);
    return g.getImageData(0, 0, SIZE, SIZE).data.buffer;
  }

  // The worker's answer as words: the species when it's sure enough, else the genus or family.
  function result(r, sq) {
    const kinds = names.kinds, genera = names.genera, families = names.families, t = names.answer || {};
    const kind = (i) => kinds[i] || [0, "?", "", 0, 0, 0, 1];
    const guesses = r.top.map(([i, share]) => ({ name: kind(i)[1], common: kind(i)[2], share, fungus: kind(i)[3] === 1 }));
    const [top, topShare] = r.top[0];
    let answer = { level: null, name: "", common: "", share: topShare };
    if (topShare >= t.species) answer = { level: "species", name: kind(top)[1], common: kind(top)[2], share: topShare };
    else if (r.genus[1] >= t.genus) answer = { level: "genus", name: genera[r.genus[0]][0], common: genera[r.genus[0]][1], share: r.genus[1] };
    else if (r.family[1] >= t.family) answer = { level: "family", name: families[r.family[0]][0], common: families[r.family[0]][1], share: r.family[1] };
    // (a fungus: its answer is, or its likeliest guess when it isn't sure; a genus or family is all one kingdom)
    const group = answer.level === "genus" ? kinds.find((k) => k[4] === r.genus[0]) : answer.level === "family" ? kinds.find((k) => k[5] === r.family[0]) : null;
    return { answer, guesses, fungus: (group || kind(top))[3] === 1, region: sq.shown, model: names.model };
  }

  async function name(image, { spot = null, side = spot ? SPOT_SIDE : 1, mirrored = false, tap = false } = {}) {
    if (state !== "ready") {
      // (a failure is said for a minute, then it's tried again; at once when it's asked for by hand)
      if (state === "failed" && !tap && Date.now() - failedAt < RETRY_MS) throw new Error(`The plant namer couldn't get ready: ${error}`);
      prepare(true);
      const mb = Math.round(((global.SentryModels && SentryModels.MODELS.plants.size) || 0) / 1e6);
      return { busy: `Getting the plant namer ready: its model (${mb} MB) is downloaded once, then it's named here…` };
    }
    if (!image) return { error: "There's no picture to name." };
    const w = image.videoWidth || image.naturalWidth || image.width || 0, h = image.videoHeight || image.naturalHeight || image.height || 0;
    if (!w || !h) return { error: "There's no picture yet." };
    const sq = square(w, h, spot, side, mirrored);
    const px = pixels(image, sq);
    try {
      return result(await ask({ pixels: px }, [px]), sq);
    } catch (err) {
      failed(err);
      throw err;
    }
  }

  // ---------- the switch, and the main page's card ----------
  let on = false;
  const listeners = [];
  const enabled = () => on;
  const onEnabled = (cb) => listeners.push(cb);

  function initPage({ toggle, card, wrap, stage, frame, mirrored = () => false, prefs = {}, setPref = () => {}, phone = false, cameras = null }) {
    const $ = (id) => document.getElementById(id);
    const nameBtn = $("plantNameIt"), photoBtn = $("plantPhotoBtn"), photoInput = $("plantPhotoInput");
    const photoBox = $("plantPhotoBox"), photoImg = $("plantPhoto"), note = $("plantMsg"); // (what happened: the card's own note stays)
    let view = null, photoView = null, photoUrl = null, cameraBefore = null;

    function show() {
      toggle.classList.toggle("active", on);
      toggle.setAttribute("aria-pressed", String(on));
      toggle.firstChild.textContent = `Plant namer (beta): ${on ? "ON" : "OFF"}`;
      card.hidden = !on;
    }
    function setOn(value) {
      on = !!value;
      setPref("plantNamer", on);
      if (!on) {
        if (view) view.close();
        if (photoView) photoView.close();
        photoBox.hidden = true;
      }
      show();
      for (const cb of listeners) cb(on);
    }
    on = prefs.plantNamer === true;
    show();
    toggle.addEventListener("click", () => setOn(!on));

    // Over the main picture (the camera or a video): live, the middle named every second or so. On a
    // phone, full screen, with the back camera while it's open (the one before, back after).
    async function backCamera(btn) {
      if (!cameras) return;
      const cams = await cameras.list().catch(() => []);
      const now = cameras.current() || {};
      const back = cams.find((c) => /\b(back|rear|environment|world)\b/i.test(c.label || ""));
      const front = cams.find((c) => /\b(front|user|selfie|face)\b/i.test(c.label || ""));
      const toBack = now.facing !== "environment";
      const to = toBack ? back : front || (cameraBefore && cams.find((c) => c.deviceId === cameraBefore));
      if (!to) return (note.textContent = toBack ? "This phone's back camera wasn't found." : "");
      if (cameraBefore === null) cameraBefore = now.deviceId || "";
      await cameras.use(to.deviceId);
      if (btn) btn.textContent = toBack ? "Front camera" : "Back camera";
    }
    function openView() {
      if (view && view.isOpen()) return;
      if (photoView) photoView.close();
      note.textContent = "";
      if (phone) document.documentElement.classList.add("plant-full");
      view = PlantNamerUI.open(wrap, {
        target: () => stage,
        name: (spot, tap) => name(frame(), { spot, mirrored: mirrored(), tap }),
        live: true,
        buttons: phone && cameras ? [{ label: "Back camera", title: "Name things with the phone's back camera (the camera you had comes back when this closes)", onClick: (b) => backCamera(b).catch((err) => (note.textContent = errText(err))) }] : [],
        onClose: () => {
          document.documentElement.classList.remove("plant-full");
          view = null;
          if (cameras && cameraBefore !== null) {
            const was = cameraBefore;
            cameraBefore = null;
            cameras.use(was || null).catch(() => {});
          }
        },
      });
      // (on a phone, straight to the back camera: what plants are looked at with)
      if (phone && cameras && (cameras.current() || {}).facing !== "environment") backCamera(view.element.querySelector(".pn-bar button:not(.pn-middle):not(.pn-live):not(.pn-close)")).catch(() => {});
    }
    nameBtn.addEventListener("click", openView);

    // A photo opened here: shown in the card, its middle named, then anywhere clicked.
    photoBtn.addEventListener("click", () => photoInput.click());
    photoInput.addEventListener("change", () => {
      const file = photoInput.files && photoInput.files[0];
      photoInput.value = "";
      if (!file) return;
      note.textContent = "";
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = URL.createObjectURL(file);
      if (photoView) photoView.close();
      photoImg.onload = () => {
        photoBox.hidden = false;
        photoView = PlantNamerUI.open(photoBox, {
          target: () => photoImg,
          name: (spot, tap) => name(photoImg, { spot, tap }),
          onClose: () => {
            photoBox.hidden = true;
            photoView = null;
          },
        });
      };
      photoImg.onerror = () => (note.textContent = "That photo couldn't be opened here.");
      photoImg.src = photoUrl;
    });
    if (on) prepare(); // (turned on before: ready by the time it's wanted)
    onEnabled((value) => value && prepare());
  }

  const api = { prepare, name, state: () => ({ state, error }), enabled, onEnabled, initPage, square };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.PlantNamer = api;
})(typeof window !== "undefined" ? window : globalThis);
