/**
 * sign-host.js — the full translation (sign-translator.js) done on this computer for another of the user's devices
 * (sign-remote.js there): the page of the hidden window that electron/sign-host.js opens for it. One translation, asked for
 * a step at a time (desktop.signs.onAsk):
 *   start                              -> {}: its networks are got ready (their files downloaded, the first time)
 *   add { bytes }                      -> { got }: the next pictures' crops: how long the head is (4 bytes), the head
 *        ({ from, first, crops, pictures: [[face, left, right, the body's 14 numbers], …] }: crops by number, -1 black),
 *        and those not sent before as one JPEG, one under the other
 *   read { first, parts: [[from, to]] } -> { ok }: these sentences are written, in turn (first: how many were asked before)
 *   state                              -> { ready, getting (0-1), got, sentences: [{ text, sure }], error }
 */
(function () {
  const T = window.SignTranslator, { SIZE, BLACK } = window.SignCrops, ONE = SIZE * SIZE * 3;
  const engine = new T.Here({ low: false });
  const crops = new Map(); // number -> its bytes
  const sentences = [];
  let ready = false, getting = 0, got = 0, asked = 0, error = "", opened = null, reading = Promise.resolve();
  const failed = (err) => (error = error || String((err && err.message) || err));

  async function unpacked(jpeg, n) {
    const picture = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }), { colorSpaceConversion: "none" });
    if (picture.width !== SIZE || picture.height !== SIZE * n) throw new Error("Those pictures aren't whole.");
    const canvas = new OffscreenCanvas(SIZE, SIZE * n), g = canvas.getContext("2d", { willReadFrequently: true });
    g.drawImage(picture, 0, 0);
    picture.close();
    const { data } = g.getImageData(0, 0, SIZE, SIZE * n);
    return Array.from({ length: n }, (_, k) => {
      const out = new Uint8Array(ONE);
      for (let i = 0, at = k * SIZE * SIZE * 4; i < ONE; i += 3, at += 4) (out[i] = data[at]), (out[i + 1] = data[at + 1]), (out[i + 2] = data[at + 2]);
      return out;
    });
  }

  const steps = {
    async start() {
      opened = opened || (async () => {
        if (!(await T.has())) await T.get((share) => (getting = Math.max(0.001, share)));
        getting = 0;
        await engine.open();
        ready = true;
      })();
      opened.catch(failed);
      return {};
    },
    async add({ bytes }) {
      await opened;
      const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
      const { from, first, crops: many, pictures } = head;
      if (from + pictures.length <= got) return { got }; // (sent again, its answer lost on the way)
      if (from !== got) throw new Error("Some pictures are missing.");
      got += pictures.length;
      if (many) (await unpacked(bytes.subarray(4 + n), many)).forEach((c, i) => crops.set(first + i, c));
      const crop = (k) => {
        const c = k < 0 ? BLACK : crops.get(k);
        if (!c) throw new Error("A picture is missing.");
        return c;
      };
      for (const [face, left, right, ...body] of pictures) await engine.add({ face: crop(face), left: crop(left), right: crop(right), body: Float32Array.from(body) });
      while (crops.size > 600) crops.delete(crops.keys().next().value);
      return { got };
    },
    async read({ first, parts }) {
      if (first + parts.length <= asked) return { ok: true }; // (asked again)
      asked = first + parts.length;
      reading = reading.then(() => engine.read(parts, (i, s) => sentences.push(s))).then(() => engine.forget(parts[0][0])).catch(failed);
      return { ok: true };
    },
    async state() {
      return { ready, getting, got, sentences, error };
    },
  };
  let before = Promise.resolve();
  desktop.signs.onAsk(({ id, what, data }) => {
    // (the pictures in the order they came)
    const work = what === "add" ? (before = before.catch(() => {}).then(() => steps.add(data))) : steps[what](data || {});
    work.then((answer) => desktop.signs.answer(id, answer), (err) => desktop.signs.answer(id, { error: failed(err) }));
  });
})();
