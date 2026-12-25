/**
 * plant-namer-worker.js — plant-namer.js's worker: the plant and fungus namer's model (YOLO11s-cls
 * trained for this app on iNaturalist's open photos: plants4, sentry-models.js's "plants") by ONNX
 * Runtime's WebAssembly build (MIT), in a worker of its own: off the page's thread, and away from the
 * hand tracker's MediaPipe (each expects its WebAssembly runtime to be the only one).
 *
 * Messages in:
 *   { id, model, weights, limits, genus, family, genera, families }   get ready: the model's bytes, given over; each
 *       kind's weight (how much likelier it is to be seen here than among the photos the model learnt from: the Bay
 *       Area's, plant-namer.js) and the shares from which a species, genus or family is said with them; each kind's
 *       genus and family, numbered, and how many there are
 *   { id, place }     weighed for another place of the menu "Where you are" (plant-places.js); null: the Bay Area again
 *   { id, pixels, keep, together }   a SIZE x SIZE picture's RGBA bytes, given over, named. keep: its shares kept under
 *       that name; together: the names of the ones kept before that are photos of the same plant, named with it
 *   { id, forget }    the ones kept under these names let go
 * Out: { id, ok } or, of a picture, { id, ok, top: [[kind, share], ...TOP], genus: [its number, share], family: [its
 * number, share], limits, place, photos } (shares of 1, weighed; genus and family: the likeliest, every kind in it added
 * up; photos: how many it's of) or { id, ok: false, error }.
 */

/* global ort, PlantPlaces */
self.ORT_MB = 192; // (wasm-memory.js: its model takes 160)
importScripts("wasm-memory.js", "node_modules/onnxruntime-web/dist/ort.wasm.min.js");

const SIZE = 224; // (the model's square: Ultralytics' classify_transforms at 224, RGB 0-1)
const TOP = 5;
const FLOOR = 1e-4; // (photos named together: a kind that has less than this in one of them counts as having this there)
let session = null;
let loading = null;
let bay = null, here = null; // (the Bay Area's weights, and those in use: { place, weights, limits })
let genusOf = null, familyOf = null, genera = 0, families = 0;
const kept = new Map(); // (photos kept to be named together with others: their names -> each kind's share, the model's own)

function load(msg) {
  if (session) return Promise.resolve(session);
  if (!loading) {
    if (!msg || !msg.model) return Promise.reject(new Error("The plant namer isn't ready."));
    loading = (async () => {
      const dist = new URL("node_modules/onnxruntime-web/dist/", self.location.href).href;
      // Its runtime's module (.mjs) run as JavaScript whatever the server calls it: an iPhone's app may not know .mjs,
      // and a module that isn't said to be JavaScript isn't run (seen in the phone checks' stand-in). Where it's said
      // to be (the computers' apps, Android's, the website) it's loaded as it is.
      let mjs = dist + "ort-wasm-simd-threaded.mjs";
      try {
        const res = await fetch(mjs);
        if (res.ok && !/javascript|ecmascript/i.test(res.headers.get("content-type") || "")) mjs = URL.createObjectURL(new Blob([await res.text()], { type: "text/javascript" }));
      } catch {
        // (a page from the computer's own files can't be fetched from: loaded as it is)
      }
      ort.env.wasm.wasmPaths = { mjs, wasm: dist + "ort-wasm-simd-threaded.wasm" };
      ort.env.wasm.numThreads = 1; // (no threads: none of these pages may share memory between them)
      const s = await ort.InferenceSession.create(msg.model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
      bay = here = { place: null, weights: new Float32Array(msg.weights), limits: msg.limits };
      genusOf = new Int32Array(msg.genus);
      familyOf = new Int32Array(msg.family);
      genera = msg.genera;
      families = msg.families;
      session = s;
      return s;
    })().catch((err) => {
      loading = null;
      throw err;
    });
  }
  return loading;
}

// The weights of a place of the menu (plant-places.js, loaded the first time one's picked); none: the Bay Area's.
function goTo(place) {
  if (!place) return (here = bay);
  if (!self.PlantPlaces) importScripts("plant-places.js");
  const p = PlantPlaces.places[place], bytes = p ? atob(p.weights) : "";
  if (!bytes || bytes.length !== bay.weights.length) throw new Error("The plant namer doesn't know that place.");
  here = { place, weights: Float32Array.from(bytes, (c) => Math.exp(p.low + p.step * c.charCodeAt(0))), limits: p.answer };
  return here;
}

// Several photos of one plant as one: each kind's shares multiplied and their root taken (its geometric mean), less FLOOR,
// what a kind none of them sees would have. Measured on 860 plants with two held-back photos each (tools/plants_pairs.py):
// the first guess right 61% of the time instead of 49%, each plant counted the same, and their plain mean 57%; the same
// limits hold (a species said was right more often than with one photo).
function together(list) {
  if (list.length === 1) return list[0];
  const s = new Float32Array(list[0].length);
  for (let i = 0; i < s.length; i++) {
    let sum = 0;
    for (const p of list) sum += Math.log(Math.max(p[i], FLOOR));
    s[i] = Math.max(0, Math.exp(sum / list.length) - FLOOR);
  }
  return s;
}

// The likeliest group (genus or family): every kind's share in it added up.
function likeliest(q, of, n) {
  const sums = new Float64Array(n);
  for (let i = 0; i < q.length; i++) sums[of[i]] += q[i];
  let best = 0;
  for (let g = 1; g < n; g++) if (sums[g] > sums[best]) best = g;
  return [best, sums[best]];
}

// One message after the other, as they came: a photo kept is there before what's named together with it.
let last = Promise.resolve();
self.onmessage = (e) => void (last = last.then(() => answer(e.data || {})));

async function answer(msg) {
  const { id, model, place, pixels, keep, forget } = msg;
  try {
    if (model) {
      await load(msg);
      return self.postMessage({ id, ok: true });
    }
    if (forget) {
      for (const name of forget) kept.delete(name);
      return self.postMessage({ id, ok: true });
    }
    const s = await load(null);
    if (!pixels) {
      goTo(place);
      return self.postMessage({ id, ok: true });
    }
    const px = new Uint8ClampedArray(pixels);
    const n = SIZE * SIZE, data = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      data[i] = px[i * 4] / 255;
      data[n + i] = px[i * 4 + 1] / 255;
      data[2 * n + i] = px[i * 4 + 2] / 255;
    }
    const res = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, SIZE, SIZE]) });
    const own = res[s.outputNames[0]].data; // (its kinds' shares: the model ends in a softmax)
    if (keep) kept.set(keep, own.slice());
    const photos = [...(msg.together || []).filter((name) => name !== keep && kept.has(name)).map((name) => kept.get(name)), own];
    const p = together(photos), { weights, limits } = here;
    const q = new Float32Array(p.length);
    let sum = 0;
    for (let i = 0; i < p.length; i++) sum += q[i] = p[i] * weights[i];
    for (let i = 0; i < q.length; i++) q[i] /= sum || 1;
    const top = [];
    for (let i = 0; i < q.length; i++) {
      if (top.length < TOP || q[i] > top[top.length - 1][1]) {
        top.push([i, q[i]]);
        top.sort((a, b) => b[1] - a[1]);
        if (top.length > TOP) top.pop();
      }
    }
    self.postMessage({ id, ok: true, top, genus: likeliest(q, genusOf, genera), family: likeliest(q, familyOf, families), limits, place: here.place, photos: photos.length });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
}
