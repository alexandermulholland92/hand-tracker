/**
 * plant-namer-worker.js — plant-namer.js's worker: the plant and fungus namer's model (YOLO11n-cls
 * trained for this app on iNaturalist's open photos: plants1, sentry-models.js's "plants") by ONNX
 * Runtime's WebAssembly build (MIT), in a worker of its own: off the page's thread, and away from the
 * hand tracker's MediaPipe (each expects its WebAssembly runtime to be the only one).
 *
 * Messages in: { id, model, weights, genus, family, genera, families } (get ready: the model's bytes,
 * given over; each kind's weight (how much likelier it is to be seen here than among the photos the
 * model learnt from: Bay Area sightings count for more, plant-namer.js); each kind's genus and family,
 * numbered, and how many there are) or { id, pixels } (a SIZE x SIZE picture's RGBA bytes, given over).
 * Out: { id, ok, top: [[kind, share], ...TOP], genus: [its number, share], family: [its number, share] }
 * (shares of 1, weighed; genus and family: the likeliest, every kind in it added up) or
 * { id, ok: false, error }.
 */

/* global ort */
importScripts("node_modules/onnxruntime-web/dist/ort.wasm.min.js");

const SIZE = 224; // (the model's square: Ultralytics' classify_transforms at 224, RGB 0-1)
const TOP = 5;
let session = null;
let loading = null;
let weights = null, genusOf = null, familyOf = null, genera = 0, families = 0;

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
      weights = msg.weights ? new Float32Array(msg.weights) : null;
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

// The likeliest group (genus or family): every kind's share in it added up.
function likeliest(q, of, n) {
  const sums = new Float64Array(n);
  for (let i = 0; i < q.length; i++) sums[of[i]] += q[i];
  let best = 0;
  for (let g = 1; g < n; g++) if (sums[g] > sums[best]) best = g;
  return [best, sums[best]];
}

self.onmessage = async (e) => {
  const { id, model, pixels } = e.data || {};
  try {
    if (model) {
      await load(e.data);
      return self.postMessage({ id, ok: true });
    }
    const s = await load(null);
    const px = new Uint8ClampedArray(pixels);
    const n = SIZE * SIZE, data = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      data[i] = px[i * 4] / 255;
      data[n + i] = px[i * 4 + 1] / 255;
      data[2 * n + i] = px[i * 4 + 2] / 255;
    }
    const res = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, SIZE, SIZE]) });
    const p = res[s.outputNames[0]].data; // (its kinds' shares: the model ends in a softmax)
    const q = new Float32Array(p.length);
    let sum = 0;
    for (let i = 0; i < p.length; i++) sum += q[i] = p[i] * (weights ? weights[i] : 1);
    for (let i = 0; i < q.length; i++) q[i] /= sum || 1;
    const top = [];
    for (let i = 0; i < q.length; i++) {
      if (top.length < TOP || q[i] > top[top.length - 1][1]) {
        top.push([i, q[i]]);
        top.sort((a, b) => b[1] - a[1]);
        if (top.length > TOP) top.pop();
      }
    }
    self.postMessage({ id, ok: true, top, genus: likeliest(q, genusOf, genera), family: likeliest(q, familyOf, families) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
