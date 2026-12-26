/**
 * sign-reader.js — Sign Reader (the user, 2026-12-25: "a mode to understand ASL and that prints out the translation in
 * real-time, make it it's own page like the other apps"): American Sign Language read as it's signed, on the device.
 *
 * What it reads (the user's choices): 250 everyday signs (sign-words.js), fingerspelling, and signs you teach it. The
 * words it read are then written as an English sentence ("Can you have it do sentences a free way?") by a small language
 * model (sign-sentences.js), once your hands go down. Yes, that's a word-by-word reading: ASL has a grammar of its own,
 * in the face and in space as well, which it doesn't follow.
 *
 * How: the hand tracker's hands (hand-tracker.js: a camera's, or a video file's), and the face's and body's points about
 * five times a second (body-tracker.js), go into one line of what was seen when (sign-points.js). A few times a second
 * the newest of it goes through two networks (sign-reader-worker.js), and sign-stream.js makes words of their answers.
 * The networks are Hoyeol Sohn's, from Google's two sign language contests (the README has whose data and licences);
 * they're downloaded the first time and checked (sentry-models.js's "signs" and "spelling").
 *
 *   SignReader.prepare(now)            // its models downloaded (once) and loaded, if they aren't; a minute after it failed, again
 *   SignReader.state()                 // { state: "off" | "loading" | "ready" | "failed", error, sentences: "off" | "loading" | ... }
 *   SignReader.onState(cb)
 *   SignReader.start() / stop()        // reads what HandTracker sees, or doesn't (stop: what was being signed is finished first)
 *   SignReader.onRead(cb)              // cb({ items, maybe, over, words, sentence }): the words so far, settled and not yet;
 *                                      //   over: that's the whole of it: cb comes again with its sentence, once it's written
 *   SignReader.setMode("auto" | "signs" | "spelling") / mode()
 *   SignReader.clear()                 // what was being signed is forgotten
 *   SignReader.teach(word, tell)       // -> Promise of the sign taught: TAKES recordings, one after the other; tell({ take, now:
 *                                      //   "down" | "wait" | "signing" | "again", why }) as it goes; stopTeaching() ends it
 *   SignReader.taught() / forget(id) / onTaught(cb)   // [{ id, word }]: kept on this device, as points, never pictures
 *   SignReader.check()                 // for the app's own check: a movement made by a formula, read: the same on every device
 */

(function (global) {
  const RETRY_MS = 60000;
  const LOOK_MS = 200; // (the face and the body hardly move: looked for this often)
  const ROUND_MS = 267; // (what's signed is read this often, at most)
  const GAP_MS = 3000; // (no picture for this long: what comes after is something else)
  const S = global.SignStreams, P = global.SignPoints;

  let worker = null, nextId = 1;
  let state = "off", error = "", failedAt = 0, preparing = null, writing = "off";
  const waiting = new Map(); // id -> { resolve, reject }
  const cbs = { state: [], read: [], taught: [] };
  const tell = (what, ...args) => cbs[what].forEach((cb) => cb(...args));
  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

  // ---------- its worker, and the models ----------
  function failed(err) {
    state = "failed";
    error = errText(err);
    failedAt = Date.now();
    if (writing !== "off") writing = "off";
    if (worker) worker.terminate();
    if (bodies) bodies.close();
    worker = bodies = null; // (fresh ones next time)
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
    tell("state");
  }
  function startWorker() {
    if (worker) return worker;
    worker = new Worker("sign-reader-worker.js");
    worker.onmessage = (e) => {
      const { id, ok, error: why, ...rest } = e.data || {}, w = waiting.get(id);
      if (!w) return;
      waiting.delete(id);
      if (ok) w.resolve(rest);
      else w.reject(new Error(why || "Sign Reader's worker failed."));
    };
    worker.onerror = (e) => failed(new Error((e && e.message) || "Sign Reader's worker didn't load."));
    return worker;
  }
  function ask(msg, transfer = []) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      startWorker().postMessage({ id, ...msg }, transfer);
    });
  }
  const own = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);
  const has = (which) => !!(global.SentryModels && SentryModels.MODELS[which]);

  function prepare(now = false) {
    if (state === "ready" || preparing) return preparing || Promise.resolve();
    if (state === "failed" && !now && Date.now() - failedAt < RETRY_MS) return Promise.resolve();
    state = "loading";
    error = "";
    tell("state");
    preparing = (async () => {
      if (!has("signs")) throw new Error("its models aren't in this app");
      if (!bodies) bodies = global.BodyTracker.create({ people: 1, faces: 1 });
      const [signs, spelling] = await Promise.all([SentryModels.bytes("signs"), SentryModels.bytes("spelling"), bodies.ready]);
      for (const [load, bytes] of [["signs", signs], ["spelling", spelling]]) {
        const model = own(bytes);
        await ask({ load, model }, [model]);
      }
      await loadTaught();
      state = "ready";
      tell("state");
      prepareSentences();
    })()
      .catch(failed)
      .finally(() => (preparing = null));
    return preparing;
  }
  // The sentences' model after the rest: words are read without it.
  async function prepareSentences() {
    if (!has("sentences") || writing === "loading" || writing === "ready") return;
    writing = "loading";
    tell("state");
    try {
      const [bytes, list] = await Promise.all([SentryModels.bytes("sentences"), SentryModels.bytes("sentencePieces")]);
      const model = own(bytes), pieces = own(list);
      await ask({ load: "sentences", model, pieces }, [model, pieces]);
      writing = "ready";
    } catch (err) {
      writing = "failed";
      console.warn("Sign Reader's sentences:", errText(err));
    }
    tell("state");
  }

  // ---------- reading ----------
  let on = false, listening = false, mode = "auto";
  let stream = null, turn = 0; // (a new stream for each source: what an older one still answers isn't read)
  let round = null, readAt = 0; // (the round going on, and when the last one began)
  let pace = 0, rounds = 0, slow = false; // (how long they take: a slow device looks at fewer lengths, so it isn't behind)
  let bodies = null, lookedAt = 0, lookClock = 0;

  const flat = (points) => {
    const out = new Float32Array(points.length * 3);
    points.forEach((p, i) => ((out[3 * i] = p.x), (out[3 * i + 1] = p.y), (out[3 * i + 2] = p.z)));
    return out;
  };

  function fresh() {
    turn++;
    readAt = lookedAt = 0;
    stream = new S.SignStream({
      signs: (batch) => ask({ signs: batch }, batch.map((b) => b.data.buffer)).then((r) => r.answers),
      spelling: ({ data, n }) => ask({ spelling: { data, n } }, [data.buffer]).then((r) => r.letters),
    });
    stream.taught = known;
    stream.only = mode === "auto" ? "" : mode;
    if (slow) stream.set.lengths = S.FEWER;
  }

  function onHands({ hands, timestamp: t }) {
    if (!on && !lesson) return;
    if (!stream) fresh();
    const last = stream.line.last;
    if (last && (t < last || t - last > GAP_MS)) {
      finish(); // (a video gone back or forward, or a camera that stood still: something else starts)
      fresh();
    }
    const of = (side) => {
      const h = hands.find((x) => x.handedness === side && !x.held);
      return h ? flat(h.rawImageLandmarks) : null;
    };
    const left = of("Left"), right = of("Right");
    stream.line.hands(t, left, right);
    look(t);
    if (lesson) return void lesson.see(t, !!(left || right));
    if (state === "ready" && !round && (!readAt || t - readAt >= Math.max(ROUND_MS, pace * 1.15))) read(t);
  }

  // The face's and the body's points in the picture now.
  function look(t) {
    if (lookedAt && t - lookedAt < LOOK_MS) return;
    if (!bodies) return;
    lookClock += lookedAt ? Math.min(2000, Math.max(1, t - lookedAt)) : 1000; // (its time only ever goes forward, whatever the source's does)
    lookedAt = t;
    const mine = turn, line = stream.line;
    bodies.detect(global.HandTracker.getFrameImage(), lookClock, { people: 1, faces: 1, poses: true, mesh: true }).then((found) => {
      if (!found || mine !== turn) return;
      const face = found.faces[0], body = found.poses[0];
      if (face && face.mesh) line.face(t, face.mesh);
      if (body && body.landmarks.length === P.BODY_POINTS) line.body(t, Float32Array.from(body.landmarks.flatMap((p) => p.slice(0, 3))));
    }, () => {});
  }

  async function readOnce(from, end) {
    const mine = turn, began = performance.now();
    try {
      const now = await from.step(end);
      if (now && (mine === turn || end)) said(now);
      if (!now || end) return;
      const took = performance.now() - began;
      pace = rounds++ ? pace * 0.8 + took * 0.2 : took;
      if (rounds > 5 && pace > 330) slow = true;
      if (slow) from.set.lengths = S.FEWER;
    } catch (err) {
      if (state === "ready") console.warn("Sign Reader:", errText(err));
    }
  }
  function read(t, end = false, from = stream) {
    readAt = t;
    const mine = readOnce(from, end).then(() => {
      if (round === mine) round = null;
    });
    round = mine;
    return mine;
  }

  // What's there, told; and once it's whole, its sentence.
  function said(now) {
    const { items, maybe, over } = now;
    if (over && !items.length) return tell("read", { items: [], maybe: [], over: true, words: "", sentence: null });
    const words = global.SignWords.plain(items), whole = { items, maybe, over, words, sentence: null };
    tell("read", whole);
    if (!over || writing !== "ready" || items.length < 2) return;
    ask({ words: global.SignWords.fed(items) }).then(({ sentence }) => sentence && tell("read", { ...whole, sentence }), () => {});
  }

  // What was being signed as the picture ended: read to its end.
  async function finish() {
    const from = stream;
    if (!from || state !== "ready" || !from.line.last) return;
    if (round) await round;
    await read(from.line.last, true, from);
  }

  function start() {
    if (!listening) {
      listening = true;
      global.HandTracker.onHandLandmarks(onHands);
      global.HandTracker.onVideoEnded(() => on && finish());
      global.HandTracker.onSourceChange(() => (on || lesson) && fresh());
    }
    on = true;
    fresh();
  }
  function stop() {
    if (!on) return;
    finish();
    on = false;
  }
  function clear() {
    fresh();
    tell("read", { items: [], maybe: [], over: false, words: "", sentence: null });
  }
  function setMode(next) {
    mode = ["signs", "spelling"].includes(next) ? next : "auto";
    if (stream) stream.only = mode === "auto" ? "" : mode;
  }

  // ---------- signs you teach it ----------
  // Each: { id, word, takes: [{ n, points (n moments of 236 numbers: the signs network's own points, two each) }], features,
  // model (whose features they are) }. Kept in this device's IndexedDB.
  const TAKES = 3, WIDE = P.SIGN_POINTS.length * 2;
  let known = []; // [{ id, word, examples: [unit(features)] }]
  let lesson = null;

  function db() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("hand-tracker-signs", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("taught", { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function stored(fn, how = "readonly") {
    const d = await db();
    try {
      return await new Promise((resolve, reject) => {
        const tx = d.transaction("taught", how), req = fn(tx.objectStore("taught"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      d.close();
    }
  }
  // A recording's points -> what the network takes (they and how they move on from each moment to the next two).
  function input({ n, points }) {
    const data = new Float32Array(n * WIDE * 3);
    for (let t = 0; t < n; t++) {
      for (let i = 0; i < WIDE; i++) {
        const v = points[t * WIDE + i], o = t * WIDE * 3 + i;
        data[o] = v;
        // (0 is a point that wasn't seen: nothing moves to or from there)
        for (const step of [1, 2]) data[o + step * WIDE] = t + step < n && v && points[(t + step) * WIDE + i] ? points[(t + step) * WIDE + i] - v : 0;
      }
    }
    return { data, n };
  }
  async function features(takes) {
    const batch = takes.map(input);
    const { answers } = await ask({ signs: batch }, batch.map((b) => b.data.buffer));
    return answers.map((a) => a.features);
  }
  const modelName = () => (has("signs") ? SentryModels.MODELS.signs.name : "");
  async function loadTaught() {
    const list = (await stored((s) => s.getAll()).catch(() => [])) || [], out = [];
    for (const t of list) {
      try {
        if (t.model !== modelName()) { // (another model by now: its own numbers for the same recordings)
          t.features = await features(t.takes);
          t.model = modelName();
          await stored((s) => s.put(t), "readwrite").catch(() => {});
        }
        out.push({ id: t.id, word: t.word, examples: t.features.map(S.unit) });
      } catch (err) {
        console.warn(`Sign Reader: "${t.word}":`, errText(err));
      }
    }
    known.splice(0, known.length, ...out.sort((a, b) => a.word.localeCompare(b.word)));
    tell("taught");
  }

  // One recording: the hands down first (one pressed the button; after another recording they are), then up: from there
  // until they're down again.
  function take(tellNow, down) {
    return new Promise((resolve, reject) => {
      const DOWN = 350, MOST = 4500, WAIT = 25000;
      let began = 0, now = "", up = 0, seen = 0, ready = down;
      const say = (next) => next !== now && tellNow((now = next));
      const end = (fn, arg) => ((lesson.see = () => {}), fn(arg));
      lesson.stop = () => end(reject, Object.assign(new Error("stopped"), { stopped: true }));
      lesson.see = (t, hands) => {
        if (!began) began = t;
        if (hands) seen = t;
        if (!ready) {
          say(hands ? "down" : "wait");
          if (!hands && t - Math.max(seen, began) >= DOWN) (ready = true), say("wait");
        } else if (!up) {
          say("wait");
          if (hands) (up = t), say("signing");
        } else if (!hands && t - seen >= DOWN) {
          if (seen - up < 250) return void ((up = 0), say("wait")); // (only a glimpse)
          return end(resolve, { from: up - 50, to: seen + 50 });
        } else if (t - up > MOST) return end(reject, new Error("That took longer than 4 seconds. Make just the one sign, then put your hands down."));
        if (t - began > WAIT && !up) end(reject, new Error(ready ? "No hands were seen. Is all of you from the waist up in the picture?" : "Your hands stayed in the picture: put them down, out of sight, then try again."));
      };
    });
  }

  async function teach(word, tellNow = () => {}) {
    const name = String(word || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (!name) throw new Error("Type what the sign means first.");
    if (state !== "ready") throw new Error("Sign Reader isn't ready yet.");
    if (lesson) stopTeaching();
    const mine = (lesson = { see: () => {}, stop: () => {} });
    fresh();
    const takes = [];
    try {
      while (takes.length < TAKES) {
        const n = takes.length + 1;
        const { from, to } = await take((now) => tellNow({ take: n, of: TAKES, now }), n > 1);
        const m = stream.line.moments(from, to), made = P.forSigns(m.data, m.n), points = new Float32Array(made.n * WIDE);
        for (let t = 0; t < made.n; t++) points.set(made.data.subarray(t * WIDE * 3, t * WIDE * 3 + WIDE), t * WIDE);
        takes.push({ n: made.n, points });
      }
      const f = await features(takes), units = f.map(S.unit);
      const kept = { id: `${Date.now()}`, word: name, takes, features: f, model: modelName(), made: Date.now() };
      await stored((s) => s.put(kept), "readwrite");
      known.push({ id: kept.id, word: name, examples: units });
      known.sort((a, b) => a.word.localeCompare(b.word));
      tell("taught");
      return { id: kept.id, word: name, alike: leastAlike(units) };
    } finally {
      if (lesson === mine) lesson = null;
      if (on) fresh();
    }
  }
  function stopTeaching() {
    if (lesson) lesson.stop();
  }
  // How alike the two recordings that differ most are (1: the same).
  function leastAlike(units) {
    let least = 1;
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        let c = 0;
        for (let k = 0; k < units[i].length; k++) c += units[i][k] * units[j][k];
        least = Math.min(least, c / 3);
      }
    }
    return least;
  }
  async function forget(id) {
    await stored((s) => s.delete(id), "readwrite");
    known.splice(0, known.length, ...known.filter((t) => t.id !== id));
    tell("taught");
  }

  // The app's own check (SignsPage.selfTest): a movement made by a formula, nobody's, through both networks, and three words
  // through the sentences' model. -> { sign (the surest), sure, letters (how sure of the best for each moment, their mean), sentence }
  async function check() {
    const n = 48, m = new Float32Array(n * P.POINTS * 3);
    for (let t = 0; t < n; t++) {
      for (let i = 0; i < P.POINTS; i++) {
        const a = i * 2.4, r = 0.3 * Math.sqrt(i / P.POINTS), o = (t * P.POINTS + i) * 3;
        m[o] = 0.5 + r * Math.cos(a) + 0.12 * Math.sin(t / 4 + i / 30);
        m[o + 1] = 0.5 + r * Math.sin(a) + 0.12 * Math.cos(t / 5 + i / 30);
        m[o + 2] = 0.1 * Math.sin(a + t / 6);
      }
    }
    const { answers } = await ask({ signs: [P.forSigns(m, n)] }), { letters } = await ask({ spelling: P.forSpelling(m, n) });
    const p = S.softmax(answers[0].scores), sign = p.indexOf(Math.max(...p));
    let sum = 0;
    for (let i = 0; i < letters.n; i++) sum += Math.max(...S.softmax(letters.data, i * 62, 62));
    const out = { sign, sure: Number(p[sign].toFixed(4)), letters: Number((sum / letters.n).toFixed(4)) };
    if (writing === "ready") out.sentence = (await ask({ words: "mom store go tomorrow" })).sentence;
    return out;
  }

  global.SignReader = {
    prepare, start, stop, clear, finish, setMode, teach, stopTeaching, forget, check,
    mode: () => mode,
    state: () => ({ state, error, sentences: writing, pace: Math.round(pace), slow }),
    reading: () => on,
    teaching: () => !!lesson,
    taught: () => known.map(({ id, word }) => ({ id, word })),
    onState: (cb) => cbs.state.push(cb),
    onRead: (cb) => cbs.read.push(cb),
    onTaught: (cb) => cbs.taught.push(cb),
    TAKES,
  };
})(typeof window !== "undefined" ? window : globalThis);
