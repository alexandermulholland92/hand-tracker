/**
 * sign-crops.js — what Sign Reader's full translation (sign-translator.js) looks at in a video: of each picture only the
 * face (its eyes and mouth, on grey), the two hands, and seven points of the body, cut out just as the translator learnt
 * them (SHuBERT's authors' way: features/crop_face.py, crop_hands.py and body_features.py of ShesterG/SHuBERT, MIT). And
 * where a sentence ends: a long video is translated a sentence at a time, cut where the hands are calmest.
 *
 *   const cutter = new SignCrops.Cutter();
 *   cutter.add(rgba, w, h, { hands, face, pose }) -> { face, left, right, body, still, seen }
 *        rgba: the picture's pixels (ImageData's); hands: [21 x { x, y }], face: Float32Array(468 x 3) or null, pose: 33 x
 *        [x, y, …] or null, all 0-1 of the picture. face, left, right: SIZE x SIZE x 3 bytes each (what isn't seen in this
 *        picture stays as it was last: the very same array); body: 14 numbers; still: how much the hands moved since the
 *        last picture, in shoulder widths; seen: whether there's a hand.
 *   SignCrops.sentences(pictures, rate) -> [[from, to], …]   // (pictures: [{ still, seen }], so many a second)
 */
(function (global) {
  const SIZE = 112;
  const GREY = 128, MARGIN = 10, ROOM = 1.5; // (the face's ground, its margin; a hand's square is this much bigger than the hand)
  const EYES_AND_MOUTH = [[69, 168, 156, 118, 54], [168, 299, 347, 336, 301], [164, 212, 432, 18]]; // (the face mesh's points round each)
  const BODY = [0, 11, 12, 13, 14, 15, 16]; // (nose, shoulders, elbows, wrists)
  const NEAR = 0.1; // (a hand is a wrist's if it's this near it, of the picture)
  const BLACK = new Uint8Array(SIZE * SIZE * 3);

  // How much of each of `from` pixels goes into each of SIZE: every new pixel is the mean of what it covers.
  const shares = new Map();
  function sharesOf(from) {
    let s = shares.get(from);
    if (!s) {
      s = [];
      const step = from / SIZE;
      for (let i = 0; i < SIZE; i++) {
        const a = i * step, b = Math.min(from, a + step), first = Math.floor(a), list = [];
        for (let k = first; k < b && k < from; k++) list.push((Math.min(b, k + 1) - Math.max(a, k)) / step);
        s.push({ first, list });
      }
      if (shares.size > 600) shares.clear();
      shares.set(from, s);
    }
    return s;
  }
  // The rectangle x, y, w, h of a picture (n bytes a pixel, `row` pixels wide), shrunk or stretched to SIZE x SIZE x 3.
  function shrink(px, n, row, x, y, w, h) {
    const across = sharesOf(w), down = sharesOf(h), lines = new Float32Array(h * SIZE * 3), out = new Uint8Array(SIZE * SIZE * 3);
    for (let r = 0, o = 0; r < h; r++) {
      const start = ((y + r) * row + x) * n;
      for (let i = 0; i < SIZE; i++, o += 3) {
        const { first, list } = across[i];
        let a = 0, b = 0, c = 0;
        for (let k = 0, p = start + first * n; k < list.length; k++, p += n) (a += px[p] * list[k]), (b += px[p + 1] * list[k]), (c += px[p + 2] * list[k]);
        (lines[o] = a), (lines[o + 1] = b), (lines[o + 2] = c);
      }
    }
    for (let j = 0, o = 0; j < SIZE; j++) {
      const { first, list } = down[j];
      for (let i = 0; i < SIZE * 3; i++, o++) {
        let a = 0;
        for (let k = 0, p = first * SIZE * 3 + i; k < list.length; k++, p += SIZE * 3) a += lines[p] * list[k];
        out[o] = a + 0.5;
      }
    }
    return out;
  }

  // A hand: a square round the middle of its points, half as big again.
  function handOf(px, w, h, points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sx = 0, sy = 0;
    for (const p of points) {
      const x = Math.trunc(p.x * w), y = Math.trunc(p.y * h);
      (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y)), (sx += x), (sy += y);
    }
    const s = Math.max(x1 - x0, y1 - y0) + 1, more = Math.trunc(((ROOM - 1) * s) / 2), side = s + 2 * more;
    let x = Math.trunc(sx / points.length) - Math.floor(s / 2) - more, y = Math.trunc(sy / points.length) - Math.floor(s / 2) - more;
    if (x + side > w) x = w - side;
    if (y + side > h) y = h - side;
    (x = Math.max(x, 0)), (y = Math.max(y, 0));
    const cw = Math.min(side, w - x), ch = Math.min(side, h - y);
    return cw > 0 && ch > 0 ? shrink(px, 4, w, x, y, cw, ch) : null;
  }

  // The face: its eyes and its mouth as they lie in it, the rest grey.
  function faceOf(px, w, h, mesh) {
    const boxes = EYES_AND_MOUTH.map((ids) => {
      const xs = ids.map((i) => mesh[3 * i]), ys = ids.map((i) => mesh[3 * i + 1]);
      return [Math.trunc(Math.min(...xs) * w), Math.trunc(Math.min(...ys) * h), Math.trunc(Math.max(...xs) * w), Math.trunc(Math.max(...ys) * h)];
    });
    let x0 = Math.max(0, Math.min(...boxes.map((b) => b[0])) - MARGIN), y0 = Math.max(0, Math.min(...boxes.map((b) => b[1])) - MARGIN);
    const x1 = Math.min(w, Math.max(...boxes.map((b) => b[2])) + MARGIN), y1 = Math.min(h, Math.max(...boxes.map((b) => b[3])) + MARGIN);
    const wide = x1 - x0, high = y1 - y0, s = Math.max(wide, high, 1);
    if (s > 4096) return null;
    if (wide < s) x0 = Math.max(0, x0 - Math.floor((s - wide) / 2));
    if (high < s) y0 = Math.max(0, y0 - Math.floor((s - high) / 2));
    const ground = new Uint8Array(s * s * 3).fill(GREY);
    for (const [a, b, c, d] of boxes) {
      const fx = Math.max(0, a), fy = Math.max(0, b), dx = fx - x0, dy = fy - y0;
      const cw = Math.min(Math.min(w, c) - fx, s - dx), ch = Math.min(Math.min(h, d) - fy, s - dy);
      for (let r = 0; r < ch; r++) {
        for (let i = 0, p = ((fy + r) * w + fx) * 4, o = ((dy + r) * s + dx) * 3; i < cw; i++, p += 4, o += 3) (ground[o] = px[p]), (ground[o + 1] = px[p + 1]), (ground[o + 2] = px[p + 2]);
      }
    }
    return shrink(ground, 3, s, 0, 0, s, s);
  }

  // Seven points of the body, by the signer's own size and place.
  function bodyOf(pose) {
    const at = (i) => pose[i], half = Math.max(Math.hypot(at(12)[0] - at(11)[0], at(12)[1] - at(11)[1]) / 2, 1e-3);
    const w = 6 * half, h = 7 * half, top = at(2)[1] - 0.5 * half, left = at(0)[0] - w / 2;
    return Float32Array.from(BODY.flatMap((i) => [(at(i)[0] - left) / w - 0.5, (at(i)[1] - top) / h - 0.5]));
  }

  class Cutter {
    constructor() {
      this.face = this.left = this.right = BLACK;
      this.body = new Float32Array(14).fill(-9999); // (nobody seen yet, as the translator learnt it)
      this.at = { left: null, right: null };
    }
    add(px, w, h, { hands = [], face = null, pose = null }) {
      let still = 0;
      const seen = hands.length > 0;
      if (pose) {
        this.body = bodyOf(pose);
        if (face) this.face = faceOf(px, w, h, face) || this.face;
        const wide = Math.max(0.02, Math.hypot(pose[12][0] - pose[11][0], ((pose[12][1] - pose[11][1]) * h) / w));
        for (const [side, wrist] of [["left", 15], ["right", 16]]) {
          const [x, y] = pose[wrist], away = (hand) => Math.hypot(x - hand[0].x, y - hand[0].y);
          const best = hands.reduce((a, b) => (a && away(a) <= away(b) ? a : b), null);
          const mine = best && away(best) < NEAR ? best : null;
          if (mine) this[side] = handOf(px, w, h, mine) || this[side];
          // (its movement: the whole hand's where it's seen, else the wrist's)
          const now = mine ? [(mine[0].x + mine[9].x + mine[12].x) / 3, (mine[0].y + mine[9].y + mine[12].y) / 3, 1] : [x, y, 0], was = this.at[side];
          if (was && was[2] === now[2]) still += Math.hypot(now[0] - was[0], ((now[1] - was[1]) * h) / w) / wide;
          this.at[side] = now;
        }
      }
      return { face: this.face, left: this.left, right: this.right, body: this.body, still, seen };
    }
  }

  // ---------- a video in sentences ----------
  // The likeliest places: where the hands are calm, some 4 to 14 seconds apart (what the translator learnt from: a sentence
  // at a time, some 15 seconds at most). The parts in which nobody signs are left out.
  const SHORT = 4, LONG = 14, MOST = 22, LEAST = 1.2, CALM_S = 0.35;
  function sentences(pictures, rate) {
    const n = pictures.length;
    if (!n) return [];
    const near = Math.max(1, Math.round((CALM_S * rate) / 2)), total = new Float64Array(n + 1), hand = new Float64Array(n + 1);
    pictures.forEach((p, i) => ((total[i + 1] = total[i] + Math.min(1, p.still * rate * 0.5)), (hand[i + 1] = hand[i] + (p.seen ? 1 : 0))));
    const mean = (sum, a, b) => ((a = Math.max(0, a)), (b = Math.min(n, b)), b > a ? (sum[b] - sum[a]) / (b - a) : 0);
    const calm = Array.from({ length: n + 1 }, (_, i) => mean(total, i - near, i + near)); // (0: quite still, 1: a shoulder's width in half a second)
    const typical = [...calm].sort((a, b) => a - b)[Math.floor(n / 2)] || 1e-3;
    const tooLong = (s) => (s < SHORT ? ((SHORT - s) / SHORT) * 1.5 : s > LONG ? (s - LONG) * 0.4 : 0);
    const best = new Float64Array(n + 1).fill(Infinity), from = new Int32Array(n + 1);
    best[0] = 0;
    const most = Math.round(MOST * rate), step = Math.max(1, Math.round(rate / 6)), ends = [];
    for (let i = step; i < n; i += step) ends.push(i);
    ends.push(n);
    const starts = [0];
    for (const i of ends) {
      const here = i === n ? 0 : 0.25 + Math.min(2, calm[i] / typical);
      for (let k = starts.length - 1; k >= 0 && (i - starts[k] <= most || k === starts.length - 1); k--) {
        const c = best[starts[k]] + tooLong((i - starts[k]) / rate) + here;
        if (c < best[i]) (best[i] = c), (from[i] = starts[k]);
      }
      starts.push(i);
    }
    const cuts = [];
    for (let i = n; i > 0; i = from[i]) cuts.unshift([from[i], i]);
    // (each without the rest before and after it: no hand in the picture)
    const out = [];
    for (let [a, b] of cuts) {
      const spare = Math.round(rate * 0.3);
      let x = a, y = b;
      while (x < y && !pictures[x].seen) x++;
      while (y > x && !pictures[y - 1].seen) y--;
      (a = Math.max(a, x - spare)), (b = Math.min(b, y + spare));
      if ((b - a) / rate >= LEAST && hand[b] - hand[a] >= LEAST * rate * 0.7) out.push([a, b]);
    }
    return out;
  }

  const api = { SIZE, BLACK, Cutter, sentences, shrink };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SignCrops = api;
})(typeof window !== "undefined" ? window : globalThis);
