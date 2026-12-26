/**
 * sign-points.js — Sign Reader: what its two networks take, made from a signer's points over time, exactly as
 * the networks' own programs make it (Hoyeol Sohn's, from Google's two sign language contests; sign-reader-worker.js
 * runs them). Used by the worker and by the checks.
 *
 * A moment is MediaPipe Holistic's 543 points, x, y, z each (0-1 of the picture; NaN: not seen): the face's 468,
 * the left hand's 21, the body's 33, the right hand's 21, left and right the signer's own. RATE moments a second.
 *
 *   SignPoints.forSigns(moments, n)     // n moments in one Float32Array -> { data, n }: 708 numbers a moment (118 of the
 *                                       //   points, and how they move to the next moment and the one after)
 *   SignPoints.forSpelling(moments, n)  // -> { data, n, at }: 1,629 a moment, the moments with nothing seen left out (at: which
 *                                       //   ones are in), a left-handed speller mirrored
 *   const line = new SignPoints.Timeline()              // what was seen, when: hands at the camera's own rate, the face and body
 *   line.hands(t, left, right) / line.face(t, points) / line.body(t, points)  // less often (Float32Arrays, or null: not seen; t in ms)
 *   line.moments(from, to)              // -> { data, n, seen }: RATE moments a second from one to the other, what's between two
 *                                       //   pictures drawn straight from one to the next; seen: 1 where a hand is
 */

(function (global) {
  const POINTS = 543, LEFT = 468, BODY = 489, RIGHT = 522, HAND = 21, BODY_POINTS = 33, RATE = 30;
  const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
  const LIPS = [0, 61, 185, 40, 39, 37, 267, 269, 270, 409, 291, 146, 91, 181, 84, 17, 314, 405, 321, 375, 78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308];
  const NOSE = [1, 2, 98, 327];
  const EYES = [33, 7, 163, 144, 145, 153, 154, 155, 133, 246, 161, 160, 159, 158, 157, 173, 263, 249, 390, 373, 374, 380, 381, 382, 362, 466, 388, 387, 386, 385, 384, 398];
  const SIGN_POINTS = Int32Array.from([...LIPS, ...range(LEFT, HAND), ...range(RIGHT, HAND), ...NOSE, ...EYES]);
  const SIGN_MOST = 384, SPELLING_MOST = 768; // (the moments each network looks at, at most)

  // Every point's place on the other side of the body, for a left-handed speller: the face's in runs
  // (first, last, how much further the other one's number is), the body's, the hands.
  const OTHER = Int32Array.from(range(0, POINTS));
  const swap = (a, b) => ((OTHER[a] = b), (OTHER[b] = a));
  for (const [first, last, by] of [[3, 3, 245], [7, 7, 242], [20, 93, 230], [95, 150, 229], [153, 163, 227], [165, 167, 226], [169, 174, 225], [176, 194, 224], [196, 196, 223], [198, 198, 222], [201, 247, 220]]) {
    for (let i = first; i <= last; i++) swap(i, i + by);
  }
  for (const [a, b] of [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]]) swap(BODY + a, BODY + b);
  for (let i = 0; i < HAND; i++) swap(LEFT + i, RIGHT + i);

  function forSigns(x, count) {
    const mean = [0.5, 0.5, 0.5];
    for (let a = 0; a < 3; a++) {
      let sum = 0, k = 0;
      for (let t = 0; t < count; t++) {
        const v = x[(t * POINTS + 17) * 3 + a];
        if (v === v) (sum += v), k++;
      }
      if (k) mean[a] = sum / k;
    }
    const m = SIGN_POINTS.length, n = Math.min(count, SIGN_MOST), scale = [0, 0];
    for (let a = 0; a < 2; a++) {
      let sum = 0, k = 0;
      for (let t = 0; t < count; t++) {
        for (let i = 0; i < m; i++) {
          const v = x[(t * POINTS + SIGN_POINTS[i]) * 3 + a] - mean[a];
          if (v === v) (sum += v * v), k++;
        }
      }
      scale[a] = k && sum ? 1 / Math.sqrt(sum / k) : 0;
    }
    const W = m * 2, p = new Float32Array(n * W), data = new Float32Array(n * W * 3);
    for (let t = 0; t < n; t++) for (let i = 0; i < m; i++) for (let a = 0; a < 2; a++) p[t * W + i * 2 + a] = (x[(t * POINTS + SIGN_POINTS[i]) * 3 + a] - mean[a]) * scale[a];
    for (let t = 0; t < n; t++) {
      for (let i = 0; i < W; i++) {
        const v = p[t * W + i], v1 = t + 1 < n ? p[(t + 1) * W + i] - v : 0, v2 = t + 2 < n ? p[(t + 2) * W + i] - v : 0, o = t * W * 3 + i;
        data[o] = v === v ? v : 0;
        data[o + W] = v1 === v1 ? v1 : 0;
        data[o + 2 * W] = v2 === v2 ? v2 : 0;
      }
    }
    return { data, n };
  }

  function forSpelling(x, count) {
    const at = [];
    let left = 0, right = 0;
    for (let t = 0; t < count; t++) {
      let any = false;
      for (let i = 0, o = t * POINTS * 3; i < POINTS * 3 && !any; i++) any = x[o + i] === x[o + i];
      if (!any) continue;
      at.push(t);
      for (let i = 0; i < HAND; i++) {
        if (x[(t * POINTS + LEFT + i) * 3] === x[(t * POINTS + LEFT + i) * 3]) left++;
        if (x[(t * POINTS + RIGHT + i) * 3] === x[(t * POINTS + RIGHT + i) * 3]) right++;
      }
    }
    if (at.length > SPELLING_MOST) at.length = SPELLING_MOST;
    const n = at.length, W = POINTS * 3, data = new Float32Array(n * W), other = left > right;
    const none = [0.5, 0.5, 0], mean = [0, 0, 0], scale = [0, 0, 0];
    for (let t = 0; t < n; t++) {
      for (let i = 0; i < POINTS; i++) {
        const from = (at[t] * POINTS + (other ? OTHER[i] : i)) * 3, o = t * W + i * 3;
        data[o] = other ? 1 - x[from] : x[from];
        data[o + 1] = x[from + 1];
        data[o + 2] = x[from + 2];
      }
    }
    for (let a = 0; a < 3; a++) {
      let sum = 0, k = 0;
      for (let o = a; o < data.length; o += 3) if (data[o] === data[o]) (sum += data[o]), k++;
      mean[a] = k ? sum / k : none[a];
      sum = 0;
      for (let o = a; o < data.length; o += 3) if (data[o] === data[o]) sum += (data[o] - mean[a]) ** 2;
      scale[a] = k && sum ? 1 / Math.sqrt(sum / k) : 0;
      for (let o = a; o < data.length; o += 3) data[o] = data[o] === data[o] ? (data[o] - mean[a]) * scale[a] : 0;
    }
    return { data, n, at };
  }

  // ---------- what was seen, when ----------
  const STEP = 1000 / RATE;
  const KEEP_MS = 27000; // (the spelling network's 768 moments, and a little)
  const HAND_GAP = 220; // (a hand seen in two pictures up to this far apart was there between them: 5 pictures a second at the least)
  const STILL_GAP = 1500; // (the face and the body hardly move: between two looks, and after the last)

  class Timeline {
    constructor() {
      this.clear();
    }
    clear() {
      this.handLooks = []; // { t, left, right }
      this.faceLooks = []; // { t, points }
      this.bodyLooks = [];
    }
    static add(list, look) {
      const last = list[list.length - 1];
      if (last && look.t <= last.t) return; // (a picture seen twice, or a video gone back: the page clears it then)
      list.push(look);
      while (list.length && list[0].t < look.t - KEEP_MS) list.shift();
    }
    hands(t, left, right) {
      Timeline.add(this.handLooks, { t, left, right });
    }
    face(t, points) {
      if (points) Timeline.add(this.faceLooks, { t, points });
    }
    body(t, points) {
      if (points) Timeline.add(this.bodyLooks, { t, points });
    }
    get last() {
      return this.handLooks.length ? this.handLooks[this.handLooks.length - 1].t : 0;
    }

    moments(from, to) {
      const n = Math.max(0, Math.round((to - from) / STEP)), W = POINTS * 3;
      const data = new Float32Array(n * W).fill(NaN), seen = new Uint8Array(n);
      const put = (looks, key, at, size, gap, after, mark) => {
        let i = 0;
        for (let k = 0; k < n; k++) {
          const t = to - (n - 1 - k) * STEP;
          while (i + 1 < looks.length && looks[i + 1].t <= t) i++;
          const a = looks[i], b = looks[i + 1];
          if (!a) return;
          const pa = a[key], pb = b && b[key], o = (k * POINTS + at) * 3;
          if (a.t > t) {
            if (after && a.t - t <= gap && pa) data.set(pa.subarray(0, size * 3), o); // (before the first look: as it was then)
            continue;
          }
          if (pa && pb && b.t - a.t <= gap) {
            const f = (t - a.t) / (b.t - a.t);
            for (let j = 0; j < size * 3; j++) data[o + j] = pa[j] + (pb[j] - pa[j]) * f;
          } else {
            const near = b && b.t - t < t - a.t ? b : a, p = near[key];
            if (!p || Math.abs(near.t - t) > (after ? gap : STEP * 0.75)) continue;
            data.set(p.subarray(0, size * 3), o);
          }
          if (mark) seen[k] = 1;
        }
      };
      put(this.faceLooks, "points", 0, 468, STILL_GAP, true, false);
      put(this.bodyLooks, "points", BODY, BODY_POINTS, STILL_GAP, true, false);
      put(this.handLooks, "left", LEFT, HAND, HAND_GAP, false, true);
      put(this.handLooks, "right", RIGHT, HAND, HAND_GAP, false, true);
      return { data, n, seen };
    }
  }

  const api = { POINTS, LEFT, RIGHT, BODY, BODY_POINTS, RATE, SIGN_POINTS, OTHER, forSigns, forSpelling, Timeline };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SignPoints = api;
})(typeof self !== "undefined" ? self : globalThis);
