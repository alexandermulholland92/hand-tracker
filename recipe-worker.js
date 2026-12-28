/**
 * recipe-worker.js — recipe-finder.js's worker: what a picture shows and what a step says, each as 512 numbers that are
 * alike where they mean the same, by OpenCLIP's ViT-B/32 (MIT; taught on LAION-2B) made smaller for this app: its eyes in 8
 * bits, its words in 4 (their table in 8). Run by ONNX Runtime's WebAssembly build (MIT) in a worker of its own, as the
 * app's other models are.
 *
 * Messages in ({ id, … }):
 *   { load: "eyes" | "words", file }   its file's bytes, given over (one of the two at a time: the other makes room)
 *   { look: Uint8ClampedArray }        a picture of 224 x 224, as a canvas has it (RGBA) -> { out: Float32Array(512) }
 *   { read: BigInt64Array(77) }        a phrase's word pieces (recipe-core.js) -> { out }
 * Out: { id, ok, … } or { id, ok: false, error }.
 */

/* global ort */
self.ORT_MB = 288; // (wasm-memory.js: its eyes take 237)
importScripts("wasm-memory.js", "node_modules/onnxruntime-web/dist/ort.wasm.min.js");

const SIDE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073], SPREAD = [0.26862954, 0.26130258, 0.27577711]; // (what it was taught with)
let ready = null; // (ONNX Runtime's own files, found once)
let session = null;

function runtime() {
  if (!ready) {
    ready = (async () => {
      const dist = new URL("node_modules/onnxruntime-web/dist/", self.location.href).href;
      // (its module run as JavaScript whatever the server calls it: see plant-namer-worker.js)
      let mjs = dist + "ort-wasm-simd-threaded.mjs";
      try {
        const res = await fetch(mjs);
        if (res.ok && !/javascript|ecmascript/i.test(res.headers.get("content-type") || "")) mjs = URL.createObjectURL(new Blob([await res.text()], { type: "text/javascript" }));
      } catch {
        // (a page from the computer's own files can't be fetched from: loaded as it is)
      }
      ort.env.wasm.wasmPaths = { mjs, wasm: dist + "ort-wasm-simd-threaded.wasm" };
      ort.env.wasm.numThreads = 1; // (no threads: none of these pages may share memory between them)
    })();
  }
  return ready;
}

async function load(file) {
  await runtime();
  if (session) await session.release();
  session = null;
  session = await ort.InferenceSession.create(new Uint8Array(file), { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 });
}

async function run(tensor) {
  if (!session) throw new Error("its model isn't loaded");
  const res = await session.run({ [session.inputNames[0]]: tensor });
  return Float32Array.from(res[session.outputNames[0]].data);
}

function look(px) {
  const n = SIDE * SIDE, data = new Float32Array(3 * n);
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) data[c * n + i] = (px[i * 4 + c] / 255 - MEAN[c]) / SPREAD[c];
  return run(new ort.Tensor("float32", data, [1, 3, SIDE, SIDE]));
}

self.onmessage = async (e) => {
  const { id, load: which, file, look: picture, read } = e.data || {};
  try {
    if (which) {
      await load(file);
      return self.postMessage({ id, ok: true });
    }
    const out = picture ? await look(picture) : await run(new ort.Tensor("int64", read, [1, read.length]));
    self.postMessage({ id, ok: true, out }, [out.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
