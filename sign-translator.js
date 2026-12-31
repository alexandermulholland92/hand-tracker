/**
 * sign-translator.js — Sign Reader's full translation, an add-on for whole videos (the user, 2026-12-25: "Add it as an add
 * on", "Make a version for other devices"): somebody signing in a video, as English sentences. Where the captions read
 * word by word (sign-reader.js), this looks at the hands, the face and the body of a whole sentence together, with a
 * translator that learnt from thousands of hours of interpreters (sign-translator-worker.js says whose it is).
 *
 * How: the video is gone through at RATE pictures a second; in each the hands, the face and the body are found (the
 * page's finders, given to it), and only they are cut out (sign-crops.js). Those small pictures become numbers (the eyes,
 * in a few workers side by side); the video is cut into sentences where the hands are calm; and each sentence is read,
 * and written. On this device, or by one of the user's own computers (sign-remote.js), which gets the small pictures only.
 *
 *   SignTranslator.PIECES, SignTranslator.size()      // its files (sentry-models.js's), and how big they are together
 *   await SignTranslator.has()                        // on this device already?
 *   await SignTranslator.get(tell)                    // downloaded, once; tell(0-1) as it comes
 *   await SignTranslator.remove()
 *   await SignTranslator.translate(video, { find, mirrored, engine, tell, onSentence, show })
 *        // -> { sentences: [{ from, to, text, sure }], seconds }; from, to: seconds of the video. video: a File or an
 *        // address; find(canvas, ms, whole) -> { hands: a promise of them, body: one of { face, pose }, or null where it
 *        // isn't asked for (whole false: every second picture) } (sign-crops.js's); tell({ at, of, left, writing }): how
 *        // far it is, in seconds of the video, about how long it still takes, and whether it stands still there to write
 *        // (a phone); onSentence: each as it's written; show(canvas)
 *   SignTranslator.stop()                             // that promise fails then with { stopped: true }
 *   new SignTranslator.Here({ low })                  // the networks on this device: open(), add(cut), read(parts, onText), close()
 *   await SignTranslator.check(engine)                // { text, sure, seconds }: pictures made by a formula, read: the same everywhere
 */
(function (global) {
  const RATE = 12; // (pictures a second it looks at: measured, more says no more)
  const PIECES = ["signEyes", "signRow", "signRead1", "signRead2", "signWrite"];
  const LOADS = { signEyes: "eyes", signRow: "signs", signRead1: "read1", signRead2: "read2", signWrite: "write" };
  const WIDE = 384, ACROSS = 3 * WIDE + 14; // (what's known of a picture: face, left hand, right hand, body)
  const BATCH = 8;
  const MOST = 1280; // (the picture's longer side, at most: a hand's still bigger than it's looked at)
  const crops = () => global.SignCrops;
  const models = () => (global.SentryModels && global.SentryModels.MODELS) || {};
  const handheld = () => !!global.matchMedia && global.matchMedia("(pointer: coarse)").matches;
  const stopped = () => Object.assign(new Error("Stopped."), { stopped: true });

  // ---------- its files ----------
  const size = () => PIECES.reduce((n, k) => n + ((models()[k] && models()[k].size) || 0), 0);
  const there = () => PIECES.every((k) => models()[k]);
  const has = async () => there() && (await Promise.all(PIECES.map((k) => global.SentryModels.has(k)))).every(Boolean);
  async function get(tell = () => {}) {
    const all = size();
    let before = 0;
    for (const k of PIECES) {
      await global.SentryModels.bytes(k, (n) => tell(Math.min(1, (before + n) / all)));
      before += models()[k].size;
      tell(before / all);
    }
  }
  const remove = () => Promise.all(PIECES.map((k) => global.SentryModels.remove(k)));

  // ---------- a worker ----------
  class Worked {
    constructor(mb) {
      this.waiting = new Map();
      this.next = 1;
      this.worker = new Worker(`sign-translator-worker.js?mb=${mb}`);
      this.worker.onmessage = (e) => {
        const { id, ok, error, ...rest } = e.data || {}, w = this.waiting.get(id);
        this.waiting.delete(id);
        if (w) ok ? w.resolve(rest) : w.reject(new Error(error || "the translator's worker failed"));
      };
      this.worker.onerror = (e) => this.fail(new Error((e && e.message) || "the translator's worker didn't load"));
    }
    ask(msg, transfer = []) {
      if (!this.worker) return Promise.reject(stopped());
      const id = this.next++;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        this.worker.postMessage({ id, ...msg }, transfer);
      });
    }
    fail(err) {
      for (const w of this.waiting.values()) w.reject(err);
      this.waiting.clear();
      if (this.worker) this.worker.terminate();
      this.worker = null;
    }
    end() {
      this.fail(stopped());
    }
  }

  // ---------- the networks, on this device ----------
  // low: one piece in memory at a time (phones and tablets).
  class Here {
    constructor({ low = handheld() } = {}) {
      this.low = low;
      const cores = (global.navigator && global.navigator.hardwareConcurrency) || 4;
      this.many = low ? Math.max(1, Math.min(3, Math.floor(cores / 2) - 1)) : Math.max(1, Math.min(4, Math.floor(cores / 2)));
      this.rows = []; // each picture's { face, left, right: promises of WIDE numbers, body }
      this.known = new Map(); // a crop -> a promise of its numbers (one that didn't change is looked at once)
      this.open_ = { face: null, hand: null }; // the batch being filled, of each kind
      this.eyes = [];
      this.loaded = {}; // the other pieces' workers, by name
      this.closed = false;
    }
    async piece(key, mb) {
      const bytes = await global.SentryModels.bytes(key);
      if (this.closed) throw stopped();
      const w = new Worked(mb), file = bytes.slice().buffer;
      w.info = (await w.ask({ load: LOADS[key], file }, [file])).info;
      return w;
    }
    async open() {
      await this.wake();
      if (!this.low) await Promise.all(PIECES.slice(1).map((k) => this.get(k)));
    }
    // (the eyes: on a phone they make room for each reading, and are back with the next picture)
    async wake() {
      const eyes = await Promise.all(Array.from({ length: this.many }, () => this.piece("signEyes", 160).then((w) => Object.assign(w, { busy: 0 }))));
      if (!this.closed) return void (this.eyes = eyes);
      eyes.forEach((w) => w.end());
      throw stopped();
    }
    get(key) {
      if (!this.loaded[key]) this.loaded[key] = this.piece(key, 640);
      return this.loaded[key];
    }
    async letGo(key) {
      const w = this.loaded[key];
      delete this.loaded[key];
      if (w) (await w).end();
    }
    look(kind, crop) {
      let it = this.known.get(crop);
      if (it) return it;
      let batch = this.open_[kind];
      if (!batch) {
        batch = this.open_[kind] = { kind, crops: [] };
        batch.done = new Promise((resolve, reject) => Object.assign(batch, { resolve, reject }));
        batch.done.catch(() => {});
      }
      const at = batch.crops.push(crop) - 1;
      it = batch.done.then((out) => out.subarray(at * WIDE, (at + 1) * WIDE));
      it.catch(() => {});
      this.known.set(crop, it);
      if (this.known.size > 400) this.known.delete(this.known.keys().next().value);
      if (batch.crops.length === BATCH) this.send(kind);
      return it;
    }
    send(kind) {
      const batch = this.open_[kind];
      if (!batch) return;
      this.open_[kind] = null;
      const one = batch.crops[0].length, pixels = new Uint8Array(batch.crops.length * one), w = this.eyes.reduce((a, b) => (b.busy < a.busy ? b : a));
      batch.crops.forEach((c, i) => pixels.set(c, i * one));
      w.busy++;
      w.last = w.ask({ look: kind, pixels, n: batch.crops.length }, [pixels.buffer]).then((r) => batch.resolve(r.out), batch.reject).finally(() => w.busy--);
    }
    // A picture's crops (sign-crops.js's). Answers once there's room for more: the eyes are never far behind.
    async add({ face, left, right, body }) {
      if (this.closed) throw stopped();
      if (!this.eyes.length) await this.wake();
      this.rows.push({ face: this.look("face", face), left: this.look("hand", left), right: this.look("hand", right), body });
      while (this.eyes.length && this.eyes.every((w) => w.busy > 1)) await Promise.race(this.eyes.map((w) => w.last));
    }
    // What the pictures from..to showed, in a row (paced: as many pictures as `n`, those between two their mix).
    async row(from, to) {
      const n = to - from, x = new Float32Array(n * ACROSS);
      for (let i = 0; i < n; i++) {
        const r = this.rows[from + i], [face, left, right] = await Promise.all([r.face, r.left, r.right]);
        x.set(face, i * ACROSS);
        x.set(left, i * ACROSS + WIDE);
        x.set(right, i * ACROSS + 2 * WIDE);
        x.set(r.body, i * ACROSS + 3 * WIDE);
      }
      return { x, n };
    }
    // The sentences between these pictures ([[from, to], …]), each told as it's written.
    async read(parts, onText = () => {}) {
      this.send("face");
      this.send("hand");
      const work = [];
      for (const [a, b] of parts) work.push({ one: await this.row(a, b), readings: [] });
      if (this.low) {
        // (what they've been given is looked at first: a sentence that still goes on is read later)
        await Promise.all(this.eyes.map((w) => w.last));
        this.eyes.splice(0).forEach((w) => w.end());
      }
      const first = await this.get("signRow"), paces = (this.low && first.info.pacesLow) || first.info.paces || [1];
      const all = work.flatMap((w) => paces.map((p) => (w.readings.push(paced(w.one, p)), w.readings[w.readings.length - 1])));
      const step = async (key, name, over) => {
        const w = await this.get(key);
        for (const r of over) {
          const got = await w.ask({ run: name, x: r.x, n: r.n }, [r.x.buffer]);
          if (got.kept) (r.kept = got.kept), (r.x = null);
          else r.x = got.out;
        }
        if (this.low) await this.letGo(key);
      };
      const finish = async (w, i) => {
        const { text, sure } = await (await this.get("signWrite")).ask({ write: w.readings, beams: this.low ? 2 : 3 }, w.readings.flatMap((r) => Object.values(r.kept).map((v) => v.buffer)));
        onText(i, { text, sure });
        return { text, sure };
      };
      const out = [];
      if (this.low) {
        await step("signRow", "signs", all);
        await step("signRead1", "read1", all);
        await step("signRead2", "read2", all);
        for (const [i, w] of work.entries()) out.push(await finish(w, i));
        await this.letGo("signWrite");
      } else {
        for (const [i, w] of work.entries()) {
          await step("signRow", "signs", w.readings);
          await step("signRead1", "read1", w.readings);
          await step("signRead2", "read2", w.readings);
          out.push(await finish(w, i));
        }
      }
      return out;
    }
    // (what the pictures before this one showed isn't wanted any more)
    forget(before) {
      for (let i = before - 1; i >= 0 && this.rows[i]; i--) this.rows[i] = null;
    }
    close() {
      this.closed = true;
      this.eyes.splice(0).forEach((w) => w.end());
      for (const w of Object.values(this.loaded)) w.then((x) => x.end()).catch(() => {});
      this.loaded = {};
    }
  }
  // The same pictures at another pace: p times as many, each the mix of the two it lies between.
  function paced({ x, n }, p) {
    const m = Math.max(1, Math.round(n * p));
    if (m === n) return { x: x.slice(), n };
    const out = new Float32Array(m * ACROSS);
    for (let i = 0; i < m; i++) {
      const at = m > 1 ? (i * (n - 1)) / (m - 1) : 0, a = Math.floor(at), b = Math.min(n - 1, a + 1), k = at - a;
      for (let j = 0; j < ACROSS; j++) out[i * ACROSS + j] = x[a * ACROSS + j] * (1 - k) + x[b * ACROSS + j] * k;
    }
    return { x: out, n: m };
  }

  // Whether the networks work, here or on another computer: pictures made by a formula, read as a sentence. What it says of
  // them means nothing, but it's the same on every device. (KNOWN: what the computer this was written on said: all pieces
  // kept in memory; one at a time, a phone's way, which also weighs fewer ways to go on; and sent to another computer.)
  const KNOWN = { kept: { text: "The first one was through the first one when the first one was in the Deaf community and the second was in the 1970s.", sure: 0.6377 }, low: { text: "We have three parts of the body that are found in the first place of the Deaf Community in California.", sure: 0.6259 }, there: { text: "We have three protections for the first time and the first time in the first time in the second place, we have three protests for the first time.", sure: 0.6601 } };
  async function check(engine = new Here()) {
    const t0 = performance.now(), side = crops().SIZE, many = 36;
    const made = (kind, k) => {
      const out = new Uint8Array(side * side * 3);
      for (let y = 0, o = 0; y < side; y++) for (let x = 0; x < side; x++) for (let c = 0; c < 3; c++) out[o++] = 128.5 + 90 * Math.sin((x * (kind + 1) + k * 7) / 40 + c) * Math.cos((y * (3 - kind) + k * 5) / 40);
      return out;
    };
    try {
      await engine.open();
      for (let k = 0, face = null; k < many; k++) {
        if (k % 3 === 0) face = made(0, k); // (a face that's held: the same picture three times)
        await engine.add({ face, left: made(1, k), right: made(2, k), body: Float32Array.from({ length: 14 }, (_, i) => 0.3 * Math.sin(k / 5 + i)) });
      }
      const [{ text, sure }] = await engine.read([[0, many]]), known = engine instanceof Here ? (engine.low ? KNOWN.low : KNOWN.kept) : KNOWN.there;
      return { text, sure, right: text === known.text && Math.abs(sure - known.sure) < 0.01, seconds: (performance.now() - t0) / 1000 };
    } finally {
      engine.close();
    }
  }

  // ---------- a video's pictures ----------
  const once = (el, good, ms, why) => new Promise((resolve, reject) => {
    const end = (fn, v) => (clearTimeout(late), el.removeEventListener(good, yes), el.removeEventListener("error", no), fn(v));
    const yes = () => end(resolve, true), no = () => end(reject, new Error("this device can't show that video"));
    const late = setTimeout(() => (why ? end(reject, new Error(why)) : end(resolve, false)), ms);
    el.addEventListener(good, yes);
    el.addEventListener("error", no);
  });
  // (on the page as one pixel, all but transparent: a video nobody can see hands over its pictures slowly on Android)
  const ONE_PIXEL = "display:block;opacity:0.01;position:fixed;left:0;top:0;width:1px;height:1px;z-index:2147483647;pointer-events:none";
  const CANVASES = 6; // pictures held at a time: being drawn, looked at, and waiting to be

  // The video's pictures, RATE a second, one after the other: take(k) draws the k-th as it's shown, and says when there's
  // room for more (a promise) or that there is already (null). Played, as fast as they're taken; stepped through where a
  // browser shows none as it plays (a page out of sight), or only one a second (a computer app's window that's minimised or
  // covered; played again after a while, to see); and back to one that was left out on the way.
  async function walk(video, n, over, take, waiting) {
    const every = 1 / RATE, can = !!video.requestVideoFrameCallback;
    let k = 0, speed = 0.5, away = document.hidden, playing = can && !away, slow = 0, rest = 60, again = Infinity;
    const jump = async () => {
      const there = once(video, "seeked", 8000);
      video.currentTime = Math.min(k * every + 0.001, Math.max(0, video.duration - 0.001));
      await there;
    };
    const next = async () => {
      const room = take(k++);
      if (!room) return;
      video.pause();
      await room;
    };
    if (video.currentTime > 0.001) await jump();
    await next();
    while (!over() && k < n) {
      if (!playing && can && (away ? !document.hidden : k >= again)) (away = false), (slow = 0), (again = Infinity), (playing = true);
      if (!playing) {
        await jump();
        if (!over()) await next();
        continue;
      }
      // (as fast as it's kept up with: a little faster while nothing's waiting to be looked at, slower as more is)
      const behind = waiting();
      speed = Math.max(0.1, Math.min(4, speed * (behind > 2 ? 0.8 : behind ? 1 : 1.12)));
      if (Math.abs(video.playbackRate - speed) > 0.08 * speed) video.playbackRate = speed;
      const shown = new Promise((r) => video.requestVideoFrameCallback((now, meta) => r(meta.mediaTime)));
      if (video.paused && !video.ended) await video.play().catch(() => {});
      const asked = performance.now();
      let late = 0;
      const t = await Promise.race([shown, new Promise((r) => (late = setTimeout(() => r(null), 1500 + (2000 * every) / speed)))]);
      clearTimeout(late);
      if (over()) break;
      slow = !behind && performance.now() - asked > 600 ? slow + 1 : 0;
      if (slow > 1) (again = k + rest), (rest *= 2);
      if (t === null || slow > 1) {
        playing = false; // (nothing shown for a while; or it's at its end, and the last ones are fetched)
        away = document.hidden;
        video.pause();
      } else if (t > (k + 0.75) * every) {
        video.pause();
        speed *= 0.75;
        await jump();
        if (!over()) await next();
      } else if (t > (k - 0.3) * every) await next();
      if (video.ended) playing = false;
    }
    video.pause();
  }

  // Two poses' middle (the body's looked at in every second picture; it moves little in between).
  const middle = (a, b) => (!a || !b ? a || b : a.map((p, i) => p.map((v, j) => (v + b[i][j]) / 2)));

  // ---------- a whole video ----------
  let job = 0, ending = null;
  function stop() {
    job++;
    if (ending) ending();
  }
  async function translate(source, { find, mirrored = false, engine = null, tell = () => {}, onSentence = () => {}, show = null, low = !engine && handheld() } = {}) {
    stop();
    const mine = job, over = () => mine !== job, t0 = performance.now();
    engine = engine || new Here({ low });
    ending = () => engine.close();
    const video = document.createElement("video"), url = typeof source === "string" ? source : URL.createObjectURL(source);
    Object.assign(video, { muted: true, playsInline: true, preload: "auto" });
    video.style.cssText = ONE_PIXEL;
    document.body.append(video);
    try {
      const open = once(video, "loadeddata", 20000, "the video took too long to open");
      video.src = url;
      video.load(); // (an iPhone reads only a video's length, and never its pictures, until it's told to load or play)
      await Promise.all([open, engine.open((text) => tell({ waiting: text }))]); // (another computer: what it's doing first)
      if (!video.videoWidth) throw new Error("there's no picture in that video that this device can show");
      if (!Number.isFinite(video.duration)) {
        // (a recording of a browser's own says how long it is only once it's been to its end)
        const known = once(video, "durationchange", 5000);
        video.currentTime = 1e7;
        await known;
        video.currentTime = 0;
        await once(video, "seeked", 5000);
      }
      const by = Math.min(1, MOST / Math.max(video.videoWidth, video.videoHeight)), w = Math.round(video.videoWidth * by), h = Math.round(video.videoHeight * by);
      const of = video.duration, n = Math.max(1, Math.round(of * RATE));
      const cutter = new (crops().Cutter)(), pictures = [], sentences = [], stretch = (low ? 90 : 30) * RATE;
      let base = 0, chain = Promise.resolve(), failed = null;
      const gone = () => over() || !!failed;

      // Its sentences so far, read and written (the last one may still go on, unless it's the video's end).
      const settle = (last) => {
        const parts = crops().sentences(pictures.slice(base), RATE).map(([a, b]) => [a + base, b + base]), from = base;
        if (last) base = pictures.length;
        else {
          const on = parts.length > 1 ? parts.pop()[0] : pictures.length;
          base = parts.length ? Math.max(parts[parts.length - 1][1], on) : on;
        }
        if (!parts.length) return;
        chain = chain.then(async () => {
          if (gone()) return;
          await engine.read(parts, (i, { text, sure }) => {
            if (over() || !text) return;
            const s = { from: parts[i][0] / RATE, to: parts[i][1] / RATE, text, sure };
            sentences.push(s);
            onSentence(s);
          });
          if (engine.forget) engine.forget(from);
        }).catch((err) => (failed = failed || err));
      };

      // The pictures, a few at a time: drawn as the video shows them, the hands and the body found, and only those cut out.
      const free = Array.from({ length: CANVASES }, () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h }), g = canvas.getContext("2d", { willReadFrequently: true });
        if (mirrored) g.setTransform(-1, 0, 0, 1, w, 0);
        return { canvas, g };
      });
      const drawn = [], found = []; // (waiting to be looked at; looked at, waiting for the body)
      let ended = false, wake = () => {}, roomFor = null;
      const bell = () => wake();
      const rung = () => new Promise((r) => (wake = r));
      const giveBack = (c) => {
        free.push(c);
        if (roomFor && free.length > 1) roomFor();
      };
      const take = (k) => {
        const c = free.pop();
        c.g.drawImage(video, 0, 0, w, h);
        c.k = k;
        drawn.push(c);
        bell();
        return free.length ? null : new Promise((r) => (roomFor = r)).then(() => (roomFor = null));
      };
      const cut = async (c, face, pose) => {
        const got = cutter.add(c.g.getImageData(0, 0, w, h).data, w, h, { hands: c.hands, face, pose });
        pictures.push({ still: got.still, seen: got.seen });
        if (show) show(c.canvas);
        giveBack(c);
        await engine.add(got);
        const at = pictures.length / RATE, took = (performance.now() - t0) / 1000, unread = low && !sentences.length ? 0.5 * took : 0;
        tell({ at: Math.min(at, of), of, left: at > 8 ? Math.max(0, ((took + unread) / at) * (of - at) + unread) : null });
        if (pictures.length - base >= stretch) {
          settle(false);
          if (low) {
            tell({ at: Math.min(at, of), of, left: null, writing: true });
            await chain;
          }
        }
      };
      const looking = async () => {
        while (!gone()) {
          const c = drawn.shift();
          if (!c) {
            if (ended) break;
            await rung();
            continue;
          }
          const asked = find(c.canvas, (c.k * 1000) / RATE, c.k % 2 === 0);
          c.body = asked.body;
          c.hands = await asked.hands;
          found.push(c);
          cutting = cutting.then(cutNext).catch((err) => ((failed = failed || err), roomFor && roomFor()));
        }
      };
      let cutting = Promise.resolve(), before = null, held = null;
      const cutNext = async () => {
        const c = found.shift();
        if (gone()) return;
        if (!c.body) return void (held = c);
        const { face, pose } = await c.body;
        if (gone()) return;
        if (held) await cut(held, null, middle(before, pose));
        held = null;
        await cut(c, face, pose);
        before = pose;
      };
      const looked = looking().catch((err) => ((failed = failed || err), roomFor && roomFor()));
      ending = () => {
        engine.close();
        if (roomFor) roomFor();
        bell();
      };
      await walk(video, n, gone, take, () => drawn.length);
      ended = true;
      bell();
      await looked;
      await cutting;
      if (!gone() && held) await cut(held, null, before);
      if (!gone()) settle(true);
      if (!gone()) tell({ at: of, of, left: null });
      await chain;
      if (over()) throw stopped();
      if (failed) throw failed;
      return { sentences, seconds: (performance.now() - t0) / 1000, pictures: pictures.length };
    } catch (err) {
      throw over() ? stopped() : err;
    } finally {
      engine.close();
      if (!over()) ending = null;
      video.removeAttribute("src");
      video.load();
      video.remove();
      if (url !== source) URL.revokeObjectURL(url);
    }
  }

  global.SignTranslator = { RATE, PIECES, size, there, has, get, remove, translate, stop, check, Here, paced };
})(window);
