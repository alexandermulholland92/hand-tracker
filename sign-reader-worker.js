/**
 * sign-reader-worker.js — Sign Reader's networks (sign-reader.js), run by ONNX Runtime's WebAssembly build (MIT) in a
 * worker of their own: off the page's thread, and away from the hand tracker's MediaPipe (each expects its WebAssembly
 * runtime to be the only one).
 *   signs:     which of 250 signs a stretch of movement is (three small networks in one)
 *   spelling:  the letters somebody spells with their fingers
 *   sentences: the words read, as an English sentence (sign-sentences.js cuts them in pieces and writes it)
 *
 * Messages in:
 *   { id, load: "signs" | "spelling" | "sentences", model, pieces }   get one ready: its bytes, given over (pieces: the
 *                                       sentence model's word pieces: its JSON file's bytes)
 *   { id, signs: [{ data, n }, ...] }   stretches as sign-points.js's forSigns makes them
 *   { id, spelling: { data, n } }       as forSpelling makes it
 *   { id, words: "mom store go tomorrow" }
 * Out: { id, ok, answers: [{ scores (250), features (1,152) }, ...] }, { id, ok, letters: { data, n } } (62 scores for every
 * other moment), { id, ok, sentence }, { id, ok } or { id, ok: false, error }.
 */

/* global ort, SignSentences */
self.ORT_MB = 192; // (wasm-memory.js: what its three models take)
importScripts("wasm-memory.js", "node_modules/onnxruntime-web/dist/ort.wasm.min.js", "sign-sentences.js");

let ready = null; // (ONNX Runtime's own files, found once)
const sessions = {}; // by name: a promise of its session
let writer = null;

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
async function load(name, model, pieces) {
  if (!sessions[name]) {
    sessions[name] = runtime().then(() => ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" }));
    sessions[name].catch(() => delete sessions[name]);
  }
  const s = await sessions[name];
  if (name === "sentences") {
    const run = async (words, written, n) => {
      const out = await s.run({ words: new ort.Tensor("int64", BigInt64Array.from(words, BigInt), [1, words.length]), written: new ort.Tensor("int64", BigInt64Array.from(written, BigInt), [n, written.length / n]) });
      return out.next.data; // (n times every piece: how likely each is next, as logarithms)
    };
    writer = new SignSentences.Writer(JSON.parse(new TextDecoder().decode(pieces)), run);
  }
}
const session = (name) => sessions[name] || Promise.reject(new Error("Sign Reader isn't ready."));

async function answer(msg) {
  if (msg.load) return load(msg.load, msg.model, msg.pieces).then(() => ({}));
  if (msg.signs) {
    const s = await session("signs"), answers = [];
    for (const { data, n } of msg.signs) {
      const r = await s.run({ points: new ort.Tensor("float32", data, [1, n, data.length / n]) });
      answers.push({ scores: r.scores.data.slice(), features: r.features.data.slice() });
    }
    return { answers };
  }
  if (msg.spelling) {
    const { data, n } = msg.spelling, r = await (await session("spelling")).run({ points: new ort.Tensor("float32", data, [1, n, data.length / n]) });
    return { letters: { data: r.letters.data.slice(), n: r.letters.dims[1] } };
  }
  if (typeof msg.words === "string") {
    if (!writer) throw new Error("Sign Reader's sentences aren't ready.");
    return { sentence: await writer.write(msg.words) };
  }
  return {};
}

// One message after the other, as they came.
let last = Promise.resolve();
self.onmessage = (e) => {
  const msg = e.data || {};
  last = last.then(async () => {
    try {
      self.postMessage({ id: msg.id, ok: true, ...(await answer(msg)) });
    } catch (err) {
      self.postMessage({ id: msg.id, ok: false, error: String((err && err.message) || err) });
    }
  });
};
