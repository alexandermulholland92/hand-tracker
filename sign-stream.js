/**
 * sign-stream.js — Sign Reader: signs and spelled words read one after another out of what a camera sees, as it goes.
 *
 * The signs network was taught one sign at a time, so it's shown stretches of several lengths that end now, a few
 * times a second. The words said are the set of stretches that don't overlap and are surest together, the longer ones
 * counting for more; a word is settled once it ended a moment ago, and the newest one may still change. The spelling
 * network reads everything since the last settled word: it's sure of its letters when somebody spells and hardly ever
 * when they sign, so letters it's sure of are a spelled word, and nothing in them is taken for a sign. Hands out of
 * sight for a while, or in sight but at rest: that was the sentence. The numbers in SET were chosen on public clips
 * (see the README).
 *
 *   const s = new SignStream({ signs, spelling })   // signs(batch of { data, n }) -> [{ scores, features }],
 *                                                   // spelling({ data, n }) -> { data, n } (62 scores every other moment)
 *   s.taught = [{ word, examples: [unit(features)] }]   // the signs somebody taught it
 *   s.line                                          // the Timeline the looks go into (sign-points.js)
 *   s.only = "" | "signs" | "spelling"              // both (its own choice), or only the one or the other
 *   const now = await s.step(end)                   // -> { items, maybe, over } or null (nothing's new): items: the sentence's
 *                                                   //   words so far, settled; maybe: the ones that may still change;
 *                                                   //   over: it's whole (end: it is, whatever the hands do: a video's end)
 *     an item: { kind: "sign" | "taught" | "spelled", word (a sign's number, the taught word or the letters), sure, from, to,
 *       guess: true where nothing was sure enough and this was the likeliest }
 */

(function (global) {
  const P = global.SignPoints || require("./sign-points.js");
  const STEP = 1000 / P.RATE;
  const LETTERS = " !#$%&'()*+,-./0123456789:;=?@[_abcdefghijklmnopqrstuvwxyz~";
  const SET = {
    lengths: [12, 16, 22, 30, 40, 52, 66], // (moments: 0.4 to 2.2 seconds)
    least: 0.35, // a stretch counts for how much surer it is than this,
    power: 0.5, // times its length to this power,
    cost: 0.14, // less this (a word more has to be worth it)
    mates: 0.5, // how sure it is: this much of it from the stretches that cover about the same time
    again: 800, // the same sign again this soon after, the hands not gone in between: one sign, held or repeated
    settle: 700, // a word is settled when it ended this long ago
    gone: 250, // hands out of sight for this long: what they did is over
    pause: 1500, // and for this long: the sentence is
    still: [1500, 3000], // so it is where they're in sight and don't move for this long: hands that are down, and others,
    stir: 0.25, // their points no further than this much of the hand's own size from where they were
    idle: 400, // (hands down and still: nothing is looked for in them any more after this long)
    spell: 400, // (spelling is looked for this often: it's the longer look)
    letters: 3, letterSure: 0.85, letterGap: 900, // a spelled word: this many letters at least, this sure, no further apart than this
    stay: 1100, // a spelled word isn't settled as soon as a sign: its next letter may still come
    back: 2, near: 900, // its first letters may have been taken for signs: up to this many, ended this shortly before, are read again as letters
    alike: [0.45, 0.8], // a taught sign: how alike its nearest recording is, as nothing and as surely it
    clear: 0.6, // no letters where a stretch that covers this much of them is a sign, more surely than they're letters
    slower: 2.2, // and further, up to this many times their own pace, for who spells slowly
    apart: 550, // letters further from the others than this are another word, or, one or two of them at an end, none at all;
    stray: [0.7, 400], // nor is one at an end that's less sure than this, and this far from the next
    space: 0.95, // a space this sure leads to a word, however short
    change: 0.95, // a digit stuck to a word, or a letter to a number, has to be this sure
    brief: 0.93, // and so has a word of three or four letters
    guess: 0.25, // nothing read at all once the hands are down: its likeliest sign all the same, this sure at least, told as a guess
  };
  // Only spelling: nothing else it could be, so "ok" is a word, and so is what comes after a pause.
  const ALONE = { letters: 2, apart: Infinity, stray: [0, Infinity], change: 0, brief: 0 };
  const FEWER = [18, 32, 54]; // (lengths for a slow device: about as good, for less than half the work)

  function softmax(s, from = 0, n = s.length) {
    let top = -Infinity, sum = 0;
    for (let i = 0; i < n; i++) top = Math.max(top, s[from + i]);
    const p = new Float32Array(n);
    for (let i = 0; i < n; i++) sum += p[i] = Math.exp(s[from + i] - top);
    for (let i = 0; i < n; i++) p[i] /= sum;
    return p;
  }

  // How far apart two looks of a hand are: its points' mean distance, by the hand's own size (wrist to middle knuckle).
  function apart(a, b) {
    const far = (p, i, q, j) => Math.hypot(p[i * 3] - q[j * 3], p[i * 3 + 1] - q[j * 3 + 1]), n = a.length / 3;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += far(a, i, b, i);
    return sum / n / Math.max(far(a, 0, a, 9), far(b, 0, b, 9), 1e-6);
  }

  // The signs network is three in one: each one's numbers for a stretch, made one long.
  const PARTS = 3;
  function unit(features) {
    const out = Float32Array.from(features), n = out.length / PARTS;
    for (let k = 0; k < PARTS; k++) {
      let sum = 0;
      for (let i = k * n; i < (k + 1) * n; i++) sum += out[i] * out[i];
      const by = sum ? 1 / Math.sqrt(sum) : 0;
      for (let i = k * n; i < (k + 1) * n; i++) out[i] *= by;
    }
    return out;
  }

  // How fast somebody spells: the time from one letter to the next that at least half of theirs keep to.
  const pace = (at) => at.slice(1).map((t, i) => t - at[i]).sort((a, b) => a - b)[Math.floor((at.length - 2) / 2)] || 0;

  // The spelling network's answer as letters: { text, sure, at: [ms from its start] } of each stretch of letters.
  function spelled(out, at, set = SET) {
    const N = 62, letters = [], runs = [];
    let before = 0;
    for (let i = 0; i < out.n; i++) {
      const p = softmax(out.data, i * N, N);
      let k = 0;
      for (let j = 1; j < N; j++) if (p[j] > p[k]) k = j;
      if (k && k !== before && k <= LETTERS.length) {
        letters.push({ c: LETTERS[k - 1], p: p[k], t: at[Math.min(at.length - 1, i * 2)] * STEP });
      }
      before = k;
    }
    const gap = Math.min(set.stay + 150, Math.max(set.letterGap, set.slower * pace(letters.map((l) => l.t))));
    for (const { c, p, t } of letters) {
      const run = runs[runs.length - 1];
      if (run && t - run.at[run.at.length - 1] <= gap) (run.text += c), run.each.push(p), run.at.push(t);
      else runs.push({ text: c, each: [p], at: [t] });
    }
    for (const r of runs) r.sure = r.each.reduce((a, b) => a + b, 0) / r.each.length;
    return runs;
  }

  // A run of letters as words: without what the signs before and after it were taken for ("crew" was "1crew_k"), that is,
  // letters by themselves at its ends, unsure ones there, a digit stuck to a word, and marks. Its end stays as it is until
  // it's over: the next letter may still come. -> { text, sure, at } or null (no word)
  function word({ text, each, at }, over, set = SET) {
    const real = (c) => /[a-z0-9]/.test(c.c), digit = (c) => /[0-9]/.test(c.c), sureOf = (l) => l.reduce((a, c) => a + c.p, 0) / l.length;
    const all = [...text].map((c, i) => ({ c, p: each[i], t: at[i] })), space = (c) => c.c === " " && c.p >= set.space, unsure = set.stray[0];
    const slow = pace(at), apart = Math.max(set.apart, set.slower * slow), far = Math.max(set.stray[1], 1.5 * slow), near = Math.max(300, 1.5 * slow);
    let words = [];
    all.forEach((c, i) => {
      const b = all[i - 1], number = b && /[-+0-9]/.test(c.c) && /[-+0-9]/.test(b.c); // (numbers are signed slower)
      if (!b || (!number && c.t - b.t > apart)) words.push([]);
      words[words.length - 1].push(c);
    });
    // (a word that a space for certain leads to, or away from, may be short: "room 12")
    const joined = words.map((l, i) => i > 0 && (space(l[0]) || space(words[i - 1][words[i - 1].length - 1])));
    const loose = (a, b) => {
      if (!real(a)) return !(a.c === "+" && b && b.t > a.t && digit(b));
      const gap = b ? Math.abs(a.t - b.t) : 0;
      return b && ((a.p < unsure && gap >= far) || (real(b) && digit(a) !== digit(b) && a.p < set.change && gap >= near));
    };
    words.forEach((l, i) => {
      while (l.length && loose(l[0], l[1])) l.shift();
      while (l.length && (over || i < words.length - 1) && loose(l[l.length - 1], l[l.length - 2])) l.pop();
    });
    const whole = words.map((l, i) => {
      const n = l.filter(real).length, sure = n && sureOf(l) >= 0.95;
      return (!over && i === words.length - 1 && n > 0) || n >= 5 || (sure && (n >= set.letters || joined[i] || !!joined[i + 1]));
    });
    if (whole.includes(true)) words = words.slice(whole.indexOf(true), whole.lastIndexOf(true) + 1).filter((l) => l.length);
    else words = [words.reduce((a, l) => (l.length > a.length ? l : a), [])];
    const out = words.flatMap((l, i) => (i ? [{ c: " ", p: 1, t: l[0].t }, ...l] : l)), n = out.filter(real), digits = n.filter(digit).length;
    if (n.length < set.letters) return null;
    if (over && set.brief && n.length <= 4 && (sureOf(out) < set.brief || (n.length === 3 && digits % 3))) return null; // (two numbers and a letter aren't one either)
    const kept = out.map((c, i) => (real(c) || (c.p >= unsure && (c.c !== "+" || !i)) ? c.c : " ")).join("");
    return { text: kept.replace(/ +/g, " ").trim(), sure: sureOf(out), at: out.map((c) => c.t) };
  }

  // The set of stretches that don't overlap and count for the most together (each { from, to, gain }), in order.
  function best(list, from) {
    const ends = list.filter((w) => w.from >= from - 1 && w.gain > 0).sort((a, b) => a.to - b.to);
    const sums = []; // of the best set that ends by the end of ends[i]: { gain, last (its last stretch), before (index or -1) }
    const upTo = (t) => {
      let i = -1;
      for (let lo = 0, hi = sums.length - 1; lo <= hi; ) {
        const mid = (lo + hi) >> 1;
        if (ends[mid].to <= t + 1) (i = mid), (lo = mid + 1);
        else hi = mid - 1;
      }
      return i;
    };
    for (const w of ends) {
      const b = upTo(w.from), gain = w.gain + (b >= 0 ? sums[b].gain : 0), prev = sums[sums.length - 1];
      sums.push(prev && prev.gain >= gain ? prev : { gain, last: w, before: b >= 0 ? sums[b] : null });
    }
    const out = [];
    for (let s = sums[sums.length - 1]; s; s = s.before) out.unshift(s.last);
    return out;
  }

  class SignStream {
    constructor({ signs, spelling, set = {} }) {
      this.runSigns = signs;
      this.runSpelling = spelling;
      this.set = { ...SET, ...set };
      this.line = new P.Timeline();
      this.taught = [];
      this.only = "";
      this.clear();
    }
    clear() {
      this.line.clear();
      this.places = []; // where the hands were when they moved last,
      this.movedAt = 0; // when that was,
      this.wokeAt = 0; // and when they began to, after being still or away
      this.resting = false; // they're at rest
      this.start();
    }
    start(after = 0) {
      this.items = []; // the sentence's words so far, settled
      this.windows = []; // stretches looked at since the last settled one
      this.letters = null; // the word being spelled
      this.run = null; // its letters as they came
      this.had = null; // { items, from } before letters took the place of the last signs
      this.from = after; // nothing before this is looked at again
      this.first = 0; // when this sentence's hands first came
      this.seenAt = 0; // when a hand was seen last
      this.lookedAt = 0; // the newest picture looked at
      this.cameAt = 0; // when the hands came back last
      this.ended = false; // they're away
      this.raised = false; // they were up
      this.spelledAt = 0; // when it was looked at for spelling last
    }

    // A stretch's answer: a sign, or one somebody taught it.
    judge(from, to, { scores, features }) {
      const p = softmax(scores);
      let k = 0;
      for (let i = 1; i < p.length; i++) if (p[i] > p[k]) k = i;
      const item = { kind: "sign", word: k, sure: p[k], from, to, p };
      const t = this.taught.length ? this.likeTaught(features) : null;
      return t && t.sure > item.sure ? { ...item, kind: "taught", word: t.word, sure: t.sure } : item;
    }
    // What each stretch counts for. A sign that's there is found by most of the stretches that cover about its time; one
    // that's only movement, by one of them.
    weigh() {
      const S = this.set, list = this.windows;
      for (const w of list) {
        let sure = w.sure;
        if (S.mates) {
          let sum = 0, all = 0;
          for (const o of list) {
            const both = Math.min(w.to, o.to) - Math.max(w.from, o.from), share = both / (Math.max(w.to, o.to) - Math.min(w.from, o.from));
            if (share < 0.4) continue;
            all += share;
            sum += share * (w.kind === "sign" ? o.p[w.word] * (o.kind === "sign" ? 1 : 0) : o.kind === w.kind && o.word === w.word ? o.sure : 0);
          }
          sure = (1 - S.mates) * sure + (S.mates * sum) / all;
        }
        w.worth = sure;
        w.gain = ((w.to - w.from) / 1000) ** S.power * (sure - S.least) - S.cost;
      }
      return list;
    }
    // How alike a stretch and the taught signs' recordings are: the three networks' own numbers for each, compared by
    // direction (their cosine); the nearest recording counts.
    likeTaught(features) {
      const f = unit(features), [none, sure] = this.set.alike;
      let top = null;
      for (const t of this.taught) {
        for (const e of t.examples) {
          let c = 0;
          for (let i = 0; i < f.length; i++) c += e[i] * f[i];
          if (!top || c / PARTS > top.alike) top = { word: t.word, alike: c / PARTS };
        }
      }
      return top && { ...top, sure: Math.max(0, Math.min(1, (top.alike - none) / (sure - none))) };
    }

    // When the hands moved last: a still hand's points wander a little, and it's lost now and then, or taken for the other one.
    follow({ t, left, right }) {
      const hands = [left, right].filter(Boolean);
      if (hands.every((h) => this.places.some((p) => apart(h, p) < this.set.stir))) return;
      if (t - this.movedAt >= this.set.still[0]) this.wokeAt = t;
      this.places = hands;
      this.movedAt = t;
      this.resting = false;
    }
    // Are the hands down? (the body's wrists below its elbows)
    get low() {
      const look = this.line.bodyLooks[this.line.bodyLooks.length - 1], y = (i) => look.points[i * 3 + 1];
      return !!look && y(15) > y(13) && y(16) > y(14);
    }

    async step(end = false) {
      const S = this.set, looks = this.line.handLooks, now = this.line.last;
      if (!looks.length || (now === this.lookedAt && !end)) return null;
      let next = looks.length;
      while (next > 0 && looks[next - 1].t > this.lookedAt) next--;
      for (; next < looks.length; next++) this.follow(looks[next]);
      for (let i = looks.length - 1; i >= 0 && looks[i].t > this.seenAt; i--) {
        if (looks[i].left || looks[i].right) {
          this.seenAt = looks[i].t;
          break;
        }
      }
      this.lookedAt = now;
      if (!this.seenAt || (this.seenAt <= this.from && !this.items.length)) return null; // (nobody's signing)
      const still = this.seenAt - this.movedAt, low = this.low;
      if (still >= this.set.still[low ? 0 : 1]) this.resting = true;
      const rest = !end && this.resting;
      if (rest && !this.first) return null; // (since the last sentence)
      if (!low) this.raised = true;
      if (!this.first) {
        let i = looks.length - 1;
        while (i > 0 && looks[i - 1].t > this.from) i--;
        while (!looks[i].left && !looks[i].right) i++;
        this.first = looks[i].t;
        this.from = Math.max(this.from, this.first - 200, this.wokeAt - 200);
      }
      const away = now - this.seenAt, gone = end || rest || away >= S.gone, over = end || rest || away >= S.pause;
      if (!gone && this.ended) this.cameAt = this.seenAt; // (they were away, and came back)
      if (rest || ((!gone || !this.ended) && !(low && still > S.idle))) await this.look(Math.min(now, (rest && low ? this.movedAt : this.seenAt) + 100), gone);
      this.ended = gone;
      // What's settled: what ended a while ago, and everything once the hands are gone.
      if (this.letters && (gone || this.letters.to < now - S.stay)) this.place(this.asWord(true), true);
      const signs = this.weigh(), L = this.letters;
      if (L && S.clear && signs.some((w) => w.sure > L.sure && Math.min(w.to, L.to) - Math.max(w.from, L.from) >= S.clear * (L.to - L.from))) this.place(null, true);
      const path = best([...signs, ...(this.letters ? [this.letters] : [])], this.from);
      // (nothing sure enough: the likeliest of the 250, as a guess, there while the hands are down and the sentence's word once
      // it's over. Not a taught one: that's alike enough or it isn't)
      const top = gone && S.guess && (this.raised || !rest) && !path.length && !this.items.length ? signs.reduce((a, w) => (w.kind === "sign" && (!a || w.worth > a.worth) ? w : a), null) : null;
      const guess = top && top.worth >= S.guess ? { ...top, guess: true } : null;
      while (path.length && (gone || path[0].to < now - (path[0].kind === "spelled" ? S.stay : S.settle))) this.settle(path.shift());
      if (guess && over) this.items.push(guess);
      const state = { items: this.items.slice(), maybe: guess && !over ? [guess] : path, over };
      if (over) this.start(this.seenAt);
      return state;
    }
    settle(item) {
      const last = this.items[this.items.length - 1];
      if (item.kind !== "spelled" && last && last.kind === item.kind && last.word === item.word && item.from - last.to < this.set.again && this.cameAt <= last.to) {
        last.to = item.to;
        last.sure = Math.max(last.sure, item.sure);
      } else this.items.push(item);
      this.from = item.to;
      this.windows = this.windows.filter((w) => w.from >= item.to - 1);
      if (this.letters === item) this.had = null;
      if (this.letters && (this.letters === item || this.letters.from < item.to)) this.letters = null;
    }

    // Letters, or none after all: then the signs they had taken the place of are signs again.
    place(word, over) {
      this.letters = word;
      if (!this.had || (word && word.first < this.had.from - 200)) return;
      this.items = this.had.items;
      this.from = this.had.from;
      this.had = null;
      if (word) this.letters = this.asWord(over);
    }

    // The letters being spelled, as an item; over: no more will come. Null: they're no word.
    asWord(over) {
      const S = this.only === "spelling" ? { ...this.set, ...ALONE } : this.set, w = word(this.run, over, S);
      if (!w || w.sure < S.letterSure) return null;
      const first = w.at[0] - 250;
      return { kind: "spelled", word: w.text, sure: w.sure, first, from: Math.max(this.from, first), to: w.at[w.at.length - 1] + 150, gain: 100 };
    }

    // The stretches that end now, through the networks.
    async look(to, gone) {
      const S = this.set, had = this.from, stretches = [];
      const lengths = this.only === "spelling" ? [] : S.lengths.map((n) => n * STEP);
      if (gone && lengths.length) lengths.push(to - had); // (all of it since the last word: one sign with the hands coming and going)
      for (const ms of new Set(lengths)) {
        const from = Math.max(had, to - ms);
        if (to - from < 250 || to - from > 3200) continue;
        if (from === had && stretches.some((s) => s.from === had)) continue;
        const m = this.line.moments(from, to);
        let seen = 0;
        for (const v of m.seen) seen += v;
        if (m.n < 6 || seen < 0.3 * m.n) continue;
        stretches.push({ from, to, input: P.forSigns(m.data, m.n) });
      }
      if (stretches.length) {
        const answers = await this.runSigns(stretches.map((s) => s.input));
        stretches.forEach((s, i) => this.windows.push(this.judge(s.from, s.to, answers[i])));
      }
      if (this.only !== "signs" && (gone || this.only || to - this.spelledAt >= S.spell) && to - this.from > 500) {
        this.spelledAt = to;
        // Its first letters may have been taken for a sign already (a J held still is "jeans"): so it's read from the last
        // ones on, and what turns out to be letters isn't a sign.
        let k = this.items.length;
        while (this.items.length - k < S.back && k && this.items[k - 1].kind !== "spelled" && this.from - this.items[k - 1].to < S.near && this.cameAt <= this.items[k - 1].from) k--;
        const since = k < this.items.length ? Math.max(this.items[k].from - 100, k ? this.items[k - 1].to : 0) : this.from;
        const m = this.line.moments(Math.max(since, to - 25000), to), input = P.forSpelling(m.data, m.n);
        if (input.n >= 12) {
          const start = to - m.n * STEP, runs = spelled(await this.runSpelling(input), input.at, S);
          let found = null;
          for (const r of runs) {
            this.run = { ...r, at: r.at.map((t) => start + t) };
            const w = this.asWord(false);
            if (!w || w.to <= this.from) continue;
            if (!this.had && this.items.length > k && w.first < this.items[this.items.length - 1].to - 200) this.had = { items: this.items.slice(), from: this.from };
            while (this.items.length > k && w.first < this.items[this.items.length - 1].to - 200) this.from = Math.max(since, this.items.pop().from);
            found = this.asWord(false);
            break;
          }
          this.place(found, false);
        }
      }
    }
  }

  const api = { SET, FEWER, LETTERS, apart, softmax, unit, spelled, word, best, SignStream };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SignStreams = api;
})(typeof self !== "undefined" ? self : globalThis);
