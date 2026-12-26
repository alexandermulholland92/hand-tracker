/**
 * sign-translator-worker.js — the networks of Sign Reader's full translation (sign-translator.js), run by ONNX Runtime's
 * WebAssembly build (MIT) in workers of their own. The translator is SHuBERT's (MIT: "SHuBERT: Self-Supervised Sign
 * Language Representation Learning via Multi-Stream Cluster Prediction"), made smaller and taught further for this app; it
 * comes in pieces, one after the other, so that a phone needn't hold all of it at once:
 *   eyes:   what the crops of the face and the hands show (384 numbers each)
 *   signs:  a sentence's pictures in a row, face, hands and body -> 1,536 numbers for each picture
 *   read1, read2: those, read as language; what the writing looks at
 *   write:  the English, a letter at a time
 *
 * A piece's file: how long its list is (4 bytes), the list (JSON: { parts: [{ name, graph: [at, size, whole], data: [at,
 * size, whole] }], … }), then each part's ONNX graph and its numbers (whole steps of a byte), both zipped ("deflate").
 *
 * Messages in ({ id, … }):
 *   { load: "eyes" | "signs" | "read1" | "read2" | "write", file }   its file's bytes, given over -> { info }
 *   { look: "face" | "hand", pixels, n }        n crops of 112 x 112 x 3 bytes -> { out: Float32Array(n x 384) }
 *   { run: "signs" | "read1" | "read2", x, n }  n pictures -> { out } (read2: { kept: { k0, v0, … } })
 *   { write: [{ n, kept }, …], beams, most }    a sentence's readings -> { text, sure }
 * Out: { id, ok, … } or { id, ok: false, error }.
 */

/* global ort */
self.ORT_MB = Number(new URLSearchParams(self.location.search).get("mb")) || 512; // (wasm-memory.js: what its pieces take)
importScripts("wasm-memory.js", "node_modules/onnxruntime-web/dist/ort.wasm.min.js");

let ready = null; // (ONNX Runtime's own files, found once)
const sessions = {}, infos = {};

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

async function unzip(bytes, size) {
  const out = new Uint8Array(size), reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error("the translator's file isn't whole");
  return out;
}

async function load(name, buffer) {
  const file = new Uint8Array(buffer), n = new DataView(buffer).getUint32(0, true), info = JSON.parse(new TextDecoder().decode(file.subarray(4, 4 + n))), base = 4 + n;
  await runtime();
  for (const part of info.parts) {
    const cut = ([at, size]) => file.subarray(base + at, base + at + size);
    const graph = await unzip(cut(part.graph), part.graph[2]), data = await unzip(cut(part.data), part.data[2]);
    sessions[part.name] = await ort.InferenceSession.create(graph, { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3, externalData: [{ path: `${part.name}.bin`, data }] });
  }
  infos[name] = info;
  return info;
}
const need = (name) => {
  if (!sessions[name]) throw new Error(`the translator's ${name} isn't loaded`);
  return sessions[name];
};
const floats = (data, dims) => new ort.Tensor("float32", data, dims);

async function look(kind, pixels, n) {
  const size = Math.round(Math.sqrt(pixels.length / n / 3));
  return (await need(kind).run({ x: new ort.Tensor("uint8", pixels, [n, size, size, 3]) })).y.data;
}

// ---------- the writing ----------
const HEADS = 12, WIDE = 64, ONE = HEADS * WIDE; // (each layer's memory of a letter or a picture)
const END = 1;

// What the readings of a sentence saw, side by side (each as long as the longest; what isn't there is masked).
function side(readings, layers) {
  const R = readings.length, L = Math.max(...readings.map((r) => r.n)), mask = new Float32Array(R * L), feed = { mask: floats(mask, [1, R, 1, 1, L]) };
  readings.forEach((r, i) => mask.fill(-1e9, i * L + r.n, (i + 1) * L));
  for (let i = 0; i < layers; i++) {
    const k = new Float32Array(R * ONE * L), v = new Float32Array(R * ONE * L);
    readings.forEach(({ n, kept }, r) => {
      for (let row = 0; row < ONE; row++) k.set(kept[`k${i}`].subarray(row * n, (row + 1) * n), (r * ONE + row) * L);
      for (let h = 0; h < HEADS; h++) v.set(kept[`v${i}`].subarray(h * n * WIDE, (h + 1) * n * WIDE), (r * HEADS + h) * L * WIDE);
    });
    feed[`ck${i}`] = floats(k, [1, R, HEADS, WIDE, L]);
    feed[`cv${i}`] = floats(v, [1, R, HEADS, L, WIDE]);
  }
  return feed;
}

// A sentence that has lost its way goes round in circles ("the bottom of the bottom of the bottom…"): the letters after
// `ids` that would write the same LOOP letters a second time, which it may not go on with.
const LOOP = 24;
function circles(ids) {
  const after = new Set(), last = ids.length - LOOP + 1;
  for (let s = 0; s < last; s++) {
    let i = 0;
    while (i < LOOP - 1 && ids[s + i] === ids[last + i]) i++;
    if (i === LOOP - 1) after.add(ids[s + i]);
  }
  return after;
}

// The likeliest sentence: several ways of going on kept at a time (beams), each reading's chances for the next letter
// averaged; of those that ended, the one whose letters were the likeliest on average.
async function write(readings, beams, most) {
  const session = need("write"), layers = infos.write.layers, R = readings.length, feed = side(readings, layers), names = [];
  for (let i = 0; i < layers; i++) names.push(`k${i}`, `v${i}`);
  let live = [{ ids: [], sum: 0 }], room = 64;
  let old = names.map(() => new Float32Array(room * R * ONE)); // [letters so far, ways, readings, ONE]
  const done = [];
  for (let t = 0; t < most; t++) {
    const b = live.length, inputs = { ...feed, last: new ort.Tensor("int64", BigInt64Array.from(live, (w) => BigInt(w.ids.length ? w.ids[w.ids.length - 1] : 0)), [b]) };
    names.forEach((name, i) => (inputs[`o${name}`] = floats(old[i].subarray(0, t * b * R * ONE), [t, b, R, HEADS, WIDE])));
    const got = await session.run(inputs), next = got.next.data, letters = next.length / b / R;
    // (the best few of what could come next, over all ways)
    const could = [];
    live.forEach((w, j) => {
      const p = new Float32Array(letters), circle = circles(w.ids);
      for (let k = 0; k < letters; k++) {
        let sum = 0;
        for (let r = 0; r < R; r++) sum += Math.exp(next[(j * R + r) * letters + k]);
        p[k] = Math.log(sum / R + 1e-30);
      }
      const top = [];
      for (let k = 0; k < letters; k++) {
        if (circle.has(k) || (top.length === 2 * beams && p[k] <= p[top[top.length - 1]])) continue;
        let at = top.length;
        while (at > 0 && p[top[at - 1]] < p[k]) at--;
        top.splice(at, 0, k);
        if (top.length > 2 * beams) top.pop();
      }
      for (const k of top) could.push({ from: j, id: k, sum: w.sum + p[k] });
    });
    could.sort((x, y) => y.sum - x.sum);
    const on = [];
    for (const c of could.slice(0, 2 * beams)) {
      const { ids } = live[c.from];
      if (c.id === END) done.push({ ids, score: c.sum / (ids.length + 1) });
      else if (on.length < beams) on.push(c);
    }
    if (done.length >= beams || !on.length) break;
    // (what was written so far, kept for the ways that go on: moved only where they changed places)
    const m = on.length, same = m === b && on.every((c, j) => c.from === j), grow = (t + 1) * m > (old[0].length / (R * ONE)) || t + 1 >= room;
    if (grow) room = Math.max(room * 2, t + 2);
    old = old.map((was, i) => {
      const to = same && !grow ? was : new Float32Array(room * m * R * ONE), fresh = got[`n${names[i]}`].data, piece = R * ONE;
      if (to !== was) {
        if (same) to.set(was.subarray(0, t * b * piece));
        else for (let s = 0; s < t; s++) for (let j = 0; j < m; j++) to.set(was.subarray((s * b + on[j].from) * piece, (s * b + on[j].from + 1) * piece), (s * m + j) * piece);
      }
      for (let j = 0; j < m; j++) to.set(fresh.subarray(on[j].from * piece, (on[j].from + 1) * piece), (t * m + j) * piece);
      return to;
    });
    live = on.map((c) => ({ ids: [...live[c.from].ids, c.id], sum: c.sum }));
    if (t === most - 1) live.forEach((w) => done.push({ ids: w.ids, score: w.sum / (w.ids.length + 1) }));
  }
  if (!done.length) live.forEach((w) => done.push({ ids: w.ids, score: w.sum / (w.ids.length + 1) }));
  const best = done.reduce((a, b) => (a.score >= b.score ? a : b));
  return { text: new TextDecoder().decode(Uint8Array.from(best.ids.filter((x) => x >= 3 && x < 259), (x) => x - 3)).replace(/\uFFFD/g, "").trim(), sure: Math.exp(best.score) };
}

self.onmessage = async (e) => {
  const { id, ...msg } = e.data || {};
  try {
    if (msg.load) return self.postMessage({ id, ok: true, info: await load(msg.load, msg.file) });
    if (msg.look) {
      const out = await look(msg.look, msg.pixels, msg.n);
      return self.postMessage({ id, ok: true, out }, [out.buffer]);
    }
    if (msg.run) {
      const got = await need(msg.run).run({ x: floats(msg.x, [1, msg.n, msg.x.length / msg.n]) });
      if (got.y) return self.postMessage({ id, ok: true, out: got.y.data }, [got.y.data.buffer]);
      const kept = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.data]));
      return self.postMessage({ id, ok: true, kept }, Object.values(kept).map((v) => v.buffer));
    }
    if (msg.write) return self.postMessage({ id, ok: true, ...(await write(msg.write, msg.beams || 1, msg.most || 384)) });
    throw new Error("what?");
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
