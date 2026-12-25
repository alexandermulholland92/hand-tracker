/**
 * readable-text-worker.js — readable-text.js's reader: Tesseract's own worker, its memory on a 32-bit page no more than it
 * takes (wasm-memory.js).
 */
self.WASM_MB = 256; // (176 with a 4K picture full of words, 34 with one of 1280 × 720)
importScripts("wasm-memory.js", "node_modules/tesseract.js/dist/worker.min.js");
