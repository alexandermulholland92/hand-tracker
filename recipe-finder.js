/**
 * recipe-finder.js — finds a recipe's steps in the video of it being cooked, on this device (the user, 2026-12-28: "Can you
 * find a model that's free", "Make it run on any of the devices"): nothing is sent anywhere and there's no key. The video's
 * pictures, one every couple of seconds, and the recipe's steps are each made into numbers that are alike where they mean
 * the same (recipe-worker.js), and each step gets the stretch that's most like it, in the recipe's order (recipe-core.js).
 * It knows what things look like, not what's right: on a real cooking video it found five steps of six, so the clips are
 * there to be looked over (recipe-ui.js).
 *
 *   RecipeFinder.size()                     // its files' size (sentry-models.js's), in bytes
 *   await RecipeFinder.has()                // on this device already?
 *   await RecipeFinder.find(video, steps, { tell })   // -> [{ start, end }] (seconds), one for each step. video: a File or an
 *                                           //   address; tell({ stage: "get" | "read" | "look", at: 0-1, left: seconds | null })
 *   RecipeFinder.stop()                     // that promise fails then with { stopped: true }
 *   await RecipeFinder.poster(video, times) // [a picture (a data: address) | ""]: the video at those times, 640 across
 */
(function (global) {
  const EYES = "recipeEyes", WORDS = "recipeWords", PIECES = "recipePieces";
  const SIDE = 224;
  const EVERY = 2; // seconds between the pictures it looks at (measured: one a second finds no more)
  const MOST = { computer: 900, handheld: 450 }; // pictures looked at, at most: a longer video's are further apart
  const models = () => (global.SentryModels && global.SentryModels.MODELS) || {};
  const handheld = () => !!global.matchMedia && global.matchMedia("(pointer: coarse)").matches;
  const stopped = () => Object.assign(new Error("Stopped."), { stopped: true });

  const size = () => [EYES, WORDS, PIECES].reduce((n, k) => n + ((models()[k] && models()[k].size) || 0), 0);
  const has = async () => !!models()[EYES] && (await Promise.all([EYES, WORDS, PIECES].map((k) => global.SentryModels.has(k)))).every(Boolean);

  // ---------- a worker ----------
  class Worked {
    constructor() {
      this.waiting = new Map();
      this.next = 1;
      this.busy = 0;
      this.worker = new Worker("recipe-worker.js");
      this.worker.onmessage = (e) => {
        const { id, ok, error, out } = e.data || {}, w = this.waiting.get(id);
        this.waiting.delete(id);
        if (w) ok ? w.resolve(out) : w.reject(new Error(error || "its worker failed"));
      };
      this.worker.onerror = (e) => this.fail(new Error((e && e.message) || "its worker didn't load"));
    }
    ask(msg, transfer = []) {
      if (!this.worker) return Promise.reject(stopped());
      const id = this.next++;
      this.busy++;
      return new Promise((resolve, reject) => {
        this.waiting.set(id, { resolve, reject });
        this.worker.postMessage({ id, ...msg }, transfer);
      }).finally(() => this.busy--);
    }
    // (last: the bytes themselves are given over, not a copy: on a phone there's room for them once)
    async load(which, bytes, last = false) {
      const file = last && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      await this.ask({ load: which, file }, [file]);
      return this;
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

  // ---------- the video's pictures ----------
  const once = (el, good, ms, why) => new Promise((resolve, reject) => {
    const end = (fn, v) => (clearTimeout(late), el.removeEventListener(good, yes), el.removeEventListener("error", no), fn(v));
    const yes = () => end(resolve, true), no = () => end(reject, new Error("this device can't show that video"));
    const late = setTimeout(() => (why ? end(reject, new Error(why)) : end(resolve, false)), ms);
    el.addEventListener(good, yes);
    el.addEventListener("error", no);
  });
  // (on the page as one pixel, all but transparent: a video nobody can see hands over its pictures slowly on Android)
  const ONE_PIXEL = "display:block;opacity:0.01;position:fixed;left:0;top:0;width:1px;height:1px;z-index:2147483647;pointer-events:none";
  // The video in a player of its own (the page's stays where it is) -> { video, close() }.
  async function open(source) {
    const video = document.createElement("video"), own = typeof source !== "string", url = own ? URL.createObjectURL(source) : source;
    const close = () => {
      video.removeAttribute("src");
      video.load();
      video.remove();
      if (own) URL.revokeObjectURL(url);
    };
    Object.assign(video, { muted: true, playsInline: true, preload: "auto" });
    video.style.cssText = ONE_PIXEL;
    document.body.append(video);
    try {
      // (a minute: the page has shown this video already, so it opens; a phone busy with its first start took over 20 s)
      const ready = once(video, "loadeddata", 60000, "the video took too long to open");
      video.src = url;
      video.load(); // (an iPhone reads only a video's length, and never its pictures, until it's told to load or play)
      await ready;
      if (!video.videoWidth) throw new Error("there's no picture in that video that this device can show");
      if (!Number.isFinite(video.duration)) {
        // (a recording of a browser's own says how long it is only once it's been to its end)
        const known = once(video, "durationchange", 5000);
        video.currentTime = 1e7;
        await known;
      }
      if (!(video.duration > 0) || !Number.isFinite(video.duration)) throw new Error("how long that video is couldn't be told");
      return { video, close };
    } catch (err) {
      close();
      throw err;
    }
  }
  async function to(video, t) {
    const at = Math.min(Math.max(0, t) + 0.001, Math.max(0, video.duration - 0.05));
    if (Math.abs(video.currentTime - at) < 0.0005 && !video.seeking) return;
    const there = once(video, "seeked", 10000, "the video stopped answering");
    video.currentTime = at;
    await there;
  }

  // ---------- finding ----------
  let job = 0, ending = null;
  function stop() {
    job++;
    if (ending) ending();
    ending = null;
  }
  // The steps in numbers: each one's phrases' together.
  async function meanings(worker, pieces, steps) {
    const out = [];
    for (const step of steps) {
      let sum = null;
      for (const phrase of RecipeCore.phrases(step)) {
        const v = await worker.ask({ read: pieces.cut(phrase) });
        sum = sum ? sum.map((x, i) => x + v[i]) : v;
      }
      const size = Math.hypot(...sum) || 1;
      out.push(sum.map((x) => x / size));
    }
    return out;
  }

  async function find(source, steps, { tell = () => {} } = {}) {
    stop();
    const mine = job, workers = [];
    let film = null;
    const check = () => {
      if (mine !== job) throw stopped();
    };
    // (a stop is answered at once, a download still coming too: that ends by itself, and is there the next time)
    let halt = null;
    const halted = new Promise((_, reject) => (halt = () => reject(stopped())));
    halted.catch(() => {});
    ending = () => {
      halt();
      workers.forEach((w) => w.end());
    };
    try {
      // Its files, downloaded the first time (kept by sentry-models.js).
      const all = size();
      let before = 0;
      const got = async (key) => {
        const bytes = await Promise.race([halted, global.SentryModels.bytes(key, (n) => mine === job && tell({ stage: "get", at: Math.min(1, (before + n) / all), left: null }))]);
        check();
        before += models()[key].size;
        return bytes;
      };
      const pieces = new RecipeCore.Pieces(new TextDecoder().decode(await got(PIECES)));
      // The words first, then the eyes in their place: never both in memory at once.
      const first = new Worked();
      workers.push(first);
      await first.load("words", await got(WORDS), true);
      tell({ stage: "read", at: 0, left: null });
      const wanted = await meanings(first, pieces, steps);
      check();
      const eyes = await got(EYES);
      const cores = (global.navigator && global.navigator.hardwareConcurrency) || 4, low = handheld(), many = low ? 1 : Math.max(1, Math.min(3, Math.floor(cores / 2)));
      for (let i = 0; i < many; i++) {
        check();
        if (i) workers.push(new Worked());
        await workers[i].load("eyes", eyes, i === many - 1);
      }
      check();
      film = await open(source);
      check();
      const { video } = film, every = Math.max(EVERY, video.duration / (low ? MOST.handheld : MOST.computer)), n = Math.max(1, Math.floor(video.duration / every));
      // Each picture's middle square, 224 pixels across.
      const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE }), g = canvas.getContext("2d", { willReadFrequently: true });
      g.imageSmoothingQuality = "high";
      const side = Math.min(video.videoWidth, video.videoHeight), x = (video.videoWidth - side) / 2, y = (video.videoHeight - side) / 2;
      const pictures = new Array(n), t0 = performance.now();
      let done = 0, failed = null;
      const going = new Set();
      for (let k = 0; k < n; k++) {
        await to(video, k * every);
        check();
        if (failed) throw failed;
        g.drawImage(video, x, y, side, side, 0, 0, SIDE, SIDE);
        const px = g.getImageData(0, 0, SIDE, SIDE).data, w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
        const one = w.ask({ look: px }, [px.buffer]).then((v) => {
          pictures[k] = v;
          done++;
          if (mine === job) tell({ stage: "look", at: done / n, left: done > 5 ? ((performance.now() - t0) / 1000 / done) * (n - done) : null });
        }).catch((err) => (failed = failed || err)).finally(() => going.delete(one));
        going.add(one);
        while (workers.every((v) => v.busy > 1)) await Promise.race(going);
      }
      await Promise.all(going);
      check();
      if (failed) throw failed;
      const end = video.duration;
      return RecipeCore.match(pictures, wanted, { every }).map((c) => ({ start: c.start, end: Math.min(c.end, Math.floor(end * 10) / 10) }));
    } catch (err) {
      throw mine !== job ? stopped() : err;
    } finally {
      workers.forEach((w) => w.end());
      if (film) film.close();
      if (mine === job) ending = null;
    }
  }

  async function poster(source, times) {
    const film = await open(source);
    try {
      const { video } = film, by = Math.min(1, 640 / video.videoWidth), out = [];
      const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(video.videoWidth * by), height: Math.round(video.videoHeight * by) }), g = canvas.getContext("2d");
      for (const t of times) {
        if (t === null) {
          out.push("");
          continue;
        }
        await to(video, t);
        g.drawImage(video, 0, 0, canvas.width, canvas.height);
        out.push(canvas.toDataURL("image/jpeg", 0.8));
      }
      return out;
    } finally {
      film.close();
    }
  }

  global.RecipeFinder = { size, has, find, stop, poster };
})(window);
