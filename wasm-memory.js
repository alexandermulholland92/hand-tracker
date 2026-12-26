/**
 * wasm-memory.js — memory for the models on a 32-bit page. VITURE's Pro Neckband's pages are 32-bit though its apps are
 * 64-bit (2026-12-24), as they are on many an Android phone and tablet: they have 4 GB of addresses, and Android and the
 * browser take two of them. A browser sets WebAssembly's memory aside in one piece as big as it may ever grow, or as near to
 * that as there's room for:
 *   - ONNX Runtime asks for 16 MB that may grow to 4 GB. It got 16 MB that could never grow (memory of its kind, one that
 *     threads may share, can't move): no model would load ("std::bad_alloc").
 *   - MediaPipe's parts ask for 16 MB that may grow to 2 GB. The hand tracker's got 772 MB and uses 48, and with Sentry's two
 *     models and the plant namer's on as well the page ran out of addresses, and the app went down with it.
 *   - Tesseract (readable text) asks for as much, and uses 34 to 176 MB.
 * There each gets what it takes, with some to spare. On any other page nothing changes, but where the browser refuses ONNX
 * Runtime its 4 GB: Safari's engine sets that much aside for a few memories at a time only, and with the hand tracker's and
 * the face and body finder's open an iPhone had none left for Sign Reader's ("Out of memory", 2026-12-25).
 *
 * Loaded before them: by the pages with MediaPipe's hand tracker, by body-finder-worker.js and sound-classifier-worker.js,
 * by ONNX Runtime's workers (hands-cpu-worker.js, object-finder-worker.js, plant-namer-worker.js, second-look-worker.js,
 * sign-reader-worker.js), which say how much their models take (self.ORT_MB), and by readable-text-worker.js (self.WASM_MB).
 */
(function (global) {
  "use strict";
  const wasm = global.WebAssembly;
  if (!wasm) return;

  // A 32-bit page: no text there may be 2^28 long. (It's made of halves of itself, so nothing that long is ever written.)
  const small = (() => {
    try {
      for (let i = 0, text = "0"; i < 28; i++) text += text;
      return false;
    } catch {
      return true;
    }
  })();

  // ---------- ONNX Runtime ----------
  if (global.ORT_MB) {
    const Memory = wasm.Memory;
    wasm.Memory = function (wanted) {
      const grows = wanted.shared && wanted.maximum > wanted.initial;
      if (!grows) return new Memory(wanted);
      let memory = null;
      try {
        if (!small) memory = new Memory(wanted);
      } catch {
        // (refused: what its models take, below)
      }
      if (memory) {
        try {
          memory.grow(1);
          return memory;
        } catch {
          // (what it has is all it can ever have)
        }
      }
      for (const share of [1, 0.85, 0.7, 0.5]) {
        const pages = Math.round(global.ORT_MB * share * 16);
        try {
          return new Memory({ initial: pages, maximum: pages, shared: true });
        } catch {
          // (no room for that much in one piece)
        }
      }
      return memory || new Memory(wanted);
    };
    wasm.Memory.prototype = Memory.prototype;
  }

  // ---------- MediaPipe, Tesseract ----------
  if (!small) return;
  // The most each part may grow to, in MB, by its file's name: the hands and far hands' body (they come to 48 and 33, however
  // large the picture), and in workers of their own bodies and faces (120 with 4K pictures) and sounds.
  const MOST = [
    [/_solution_(simd_)?wasm_bin\.wasm/, 128],
    [/_wasm_(module_|nosimd_)?internal\.wasm/, 256],
  ];

  // A number as WebAssembly's files have them (seven bits a byte, the lowest first) -> [it, where it ends].
  function number(bytes, at) {
    let n = 0, i = at;
    do n += (bytes[i] & 127) * 128 ** (i - at);
    while (bytes[i++] & 128);
    return [n, i];
  }

  // What a file says its memory may grow to, written over with fewer pages (64 KB each) in as many bytes.
  function limit(bytes, pages) {
    let i = 8;
    while (i < bytes.length) {
      const kind = bytes[i];
      const [size, start] = number(bytes, i + 1);
      i = start + size;
      if (kind !== 5) continue; // (the part about its own memory: how many, whether one has a most, its first size, its most)
      const [count, flags] = number(bytes, start);
      if (count !== 1 || !(bytes[flags] & 1)) return;
      const at = number(bytes, flags + 1)[1];
      const [most, end] = number(bytes, at);
      for (let j = at; most > pages && j < end; j++) bytes[j] = (Math.floor(pages / 128 ** (j - at)) & 127) | (j < end - 1 ? 128 : 0);
      return;
    }
  }

  const { instantiate, instantiateStreaming } = wasm;
  if (global.WASM_MB) {
    // (one whose file is in its own script)
    wasm.instantiate = function (source, imports) {
      if (source instanceof Uint8Array) limit(source, global.WASM_MB * 16);
      return instantiate.call(wasm, source, imports);
    };
  }
  if (!instantiateStreaming) return;
  wasm.instantiateStreaming = async function (source, imports) {
    const response = await source;
    const part = MOST.find(([name]) => name.test(response.url));
    if (!part) return instantiateStreaming.call(wasm, response, imports);
    const bytes = new Uint8Array(await response.arrayBuffer());
    limit(bytes, part[1] * 16);
    return wasm.instantiate(bytes, imports);
  };
})(self);
