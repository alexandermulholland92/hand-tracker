/**
 * sentry.js — Sentry mode: watching a camera rig's cameras for movement while nobody's there.
 * It's set up, turned on and off, and its alerts seen on remote recording's page
 * (remote-client.js), where it's hidden: tapping the page's title five times (or Ctrl+Alt+S
 * there) shows it, on every page this computer serves, and hides it again (Sentry keeps
 * watching meanwhile, if it's on). It watches remote recording's cameras (Several cameras).
 *
 * Each camera's picture is split into boxes, rows by columns (the same grid for every
 * camera), drawn over that camera's preview on the page. Every box is watched except the ones
 * tapped there (tap again to watch it again): a window with trees outside, a screen, a fan.
 * Remembered for each camera and grid. Movement in a watched box for a moment is an alert:
 *   - a photo, and a video of that camera until it's been still for a while, into the remote
 *     recording folder (so the page's Takes list has them);
 *   - an alert on the page, with its photo;
 *   - a push notification on a phone: by the Hand Tracker app (it keeps an eye on the
 *     computers it's told to: SentryWatchService.java), by the ntfy app (through ntfy.sh or
 *     your own server), or both.
 * One alert a camera at most every ALERT_GAP_S; the video goes on while there's movement.
 * Ignore pets and animals: movement where a cat, dog, bird or other animal is found (and no
 * person) doesn't count. An OAK camera finds them itself (its object finder is turned on for
 * this); other cameras with an object finder in the app (object-finder.js), run only when
 * something moves.
 * Track animals (instead): only an animal found in a watched box is an alert, and its video goes
 * on for as long as one is found there (then STILL_S more), with no length limit. It's made sure
 * of first: found steadily for ANIMAL_CONFIRM_MS (so a stray find or two isn't), not where a
 * person is found too, not one measured as tall as a person (a depth camera's), and found again by
 * another model, Sentry's second look (second-look.js: a model of another kind than the first
 * look's YOLOv8, so the two don't make the same mistakes, looking at a close-up around the animal):
 * an OAK camera's always, another camera's where its ⚙ asks for it (without it, the app's object
 * finder's find alone is an alert). The first look's animals count from TRACK_SCORE. Movement too: movement is an alert as well, as without it. The app's
 * object finder looks every ANIMAL_LOOK_MS meanwhile (an animal lying still is still found).
 *
 * Hand tracking is off while it's on (the cameras' pictures carry on, with no hands): nobody's
 * there to track, the processor is left for watching, and no skeletons are drawn on its photos
 * and videos. Movement is watched for as ever. An OAK camera is started again without the
 * hands' models (multi-camera.js). A switch on the page tracks them anyway. With them off, the
 * page hides the take details and a take can't be started (one already recording keeps its
 * hands until it stops).
 *
 * How movement is measured: about eight times a second each camera's picture is shrunk to a
 * small grey picture (64 pixels across; an OAK camera makes it itself). After a light blur, a
 * pixel whose brightness changed by more than CHANGE since the last look moved. A box moves
 * when enough of its pixels did (the sensitivity). When most of the whole picture changes at
 * once, that's the light (a lamp, the camera adjusting), not movement.
 * A Kinect has a switch for each in its ⚙, its picture and its depth (both on at first): Sentry
 * watches whichever are on, both at once when both are (movement in either is movement), and
 * neither when both are off. Its depth: the middle reading of each of the small picture's
 * pixels, moved where it's changed by more than DEPTH_MOVE_MM since the last look (more far off,
 * where its depth is coarser). Light doesn't change it, so by night it sees what the infrared
 * picture, lit only by its dots, can't (a Kinect 360's, hands moving at 2.4 m, 2026-11-01: its
 * picture moved enough in none of 447 looks, its depth often).
 *
 *   Sentry.init({ prefs, setPref, views, host, onWantsChange, onTrackingChange, hostName, link, looking })
 *     views() -> the cameras now: [{ key, index (its place in remote recording's list), name,
 *       canvas() (the canvas its picture is drawn on: what's recorded), frame() (the picture
 *       tracked), mirrored() (its preview is), rotation() (an OAK camera: the turn its own grey
 *       pictures need), grey() (OAK: its last { w, h, data } grey picture, or null), objects()
 *       (OAK: its last objects), oak, want(on) (draw its pictures often, for a video), secondLook()
 *       (not OAK: its second look is on; an OAK camera's always is), depth() (a Kinect: its last
 *       { w, h, data } depth, mm, 0 = none, lined up with its picture, or null), watch() (a
 *       Kinect: { picture, depth }, which its ⚙ has watched) }]
 *     host: desktop or mobile (saving into the remote recording folder and deleting Sentry's
 *       files there: host.remote.deleteSentry({ names } or { all }), ntfy)
 *     onWantsChange(): the OAK cameras' options changed (wantsMotion / wantsObjects)
 *     onTrackingChange(): whether the cameras should track hands changed (wantsTracking)
 *     hostName() -> this computer's name, link() -> its remote recording page (for ntfy's alerts)
 *     looking() -> a page is showing the previews now (while it's off, it measures only then)
 *   Sentry.wantsMotion()   // the OAK cameras should send their grey pictures
 *   Sentry.wantsObjects()  // ... and find objects (ignore pets and animals)
 *   Sentry.wantsTracking() // the cameras should track hands (not while it's on, unless it's asked to)
 *   Sentry.remoteState()   // for the page: its settings, each camera's boxes, the alerts
 *   await Sentry.command(c) // from the page: { shown, armed, rows, cols, sensitivity,
 *                          //   ignoreAnimals, trackAnimals, animalsMotion, handTracking, photo, video, sound, ntfy: { on, server, photo,
 *                          //   newTopic, test }, box: { camera, cell, off }, watchAll,
 *                          //   deleteAlerts: [alert ids] (their photos and videos too),
 *                          //   deleteAll (every Sentry photo and video in the folder) }
 *   Sentry.isArmed()
 *   await Sentry.tell(title, message) // told of as its alerts are, by ntfy while it's on (false if it's not)
 *   Sentry.videoFps(cameraFps) // its videos' frame rate for a camera running at that: 30, or 60 (Frame rate 60)
 *   Sentry._test            // for the checks
 */

(function (global) {
  const SAMPLE_MS = 125;
  const SMALL = 64; // the grey picture's longer side
  const CHANGE = 18; // out of 255: brightness change that counts as movement
  const LIGHT_SHARE = 0.6; // more of the whole picture than this at once: the light changed
  // A Kinect's depth: a change this big moved (mm), or three of its depth's steps where they're
  // bigger (a Kinect 360's: about 2.85e-6 x the distance squared, 26 mm at 3 m).
  const DEPTH_MOVE_MM = 50;
  const depthMove = (mm) => Math.max(DEPTH_MOVE_MM, 3 * 2.85e-6 * mm * mm);
  const SENSITIVITY = { low: 0.2, medium: 0.08, high: 0.03 }; // share of a box's pixels
  const STREAK = 2; // looks in a row with movement before it counts
  const ALERT_GAP_S = 60;
  const STILL_S = 10; // a video stops once it's been still this long
  const MAX_VIDEO_S = 300;
  const VIDEO_FPS = 30;
  const FAST_FPS = 45; // a camera running faster than this (its Frame rate 60): its videos at 60
  const MAX_EVENTS = 50;
  const MAX_ROWS = 9, MAX_COLS = 16;
  // The animals among the object finder's kinds (models/kinds.js: COCO's ten, and those it's been
  // taught: owls, coyotes, raccoons…), and those of them as tall as a person (not checked by size).
  const KINDS = global.Kinds || { animals: ["bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe"], tall: ["horse", "cow", "elephant", "bear", "zebra", "giraffe"] };
  const ANIMALS = new Set(KINDS.animals);
  const TALL_ANIMALS = new Set(KINDS.tall);
  // Tracking animals: the first look's animals this sure or more (run 7's models were measured so,
  // 2026-11-07, run 8's, 2026-11-12, run 10's, 2026-11-21, and the blend of run 10's and run 11's,
  // 2026-12-22: fewer toys taken for animals than at 0.4, nearly as many animals found).
  const TRACK_SCORE = 0.45;
  const ANIMAL_MARGIN = 0.25; // an animal's box grown by this much each way (its movement blurs past it)
  const ANIMAL_HOLD_MS = 3000; // an animal found this recently still counts where it was (a finder misses it now and then)
  const LOOSE_STREAK = 2; // ignoring animals: looks in a row with movement no animal explains before it counts
  const ANIMAL_CONFIRM_MS = 1000; // tracking animals: found steadily this long before it's an alert...
  const ANIMAL_GAP_MS = 600; // ...missed for no longer than this (an OAK camera looks 3 times a second)
  const ANIMAL_LOOK_MS = 1000; // tracking animals: the app's object finder looks this often (an OAK camera, 3 times a second)...
  const ANIMAL_CHECK_MS = 350; // ...and this often while it's making sure of one it found
  const PERSON_COVER = 0.5; // an animal's box covered this much by a person's (found within ANIMAL_HOLD_MS) is the person
  const SMALL_MAX_MM = 1300; // an animal not as tall as a person (not TALL_ANIMALS) a depth camera measures taller than this is one
  const SECOND_GAP_MS = 1000; // an animal looked at again by the second look at most this often
  // ...where an OAK camera finds the objects: it looks 3 times a second (oak_bridge.py's
  // DETECT_GAP_S), so an animal walking in may not be found until up to ~0.45 s later.
  const OAK_LOOSE_STREAK = 4;
  const HEAT_FADE = 0.6; // a box shown moving on the page fades over a few looks
  const FLAGS = ["shown", "armed", "ignoreAnimals", "trackAnimals", "animalsMotion", "handTracking", "photo", "video", "sound"];

  let prefs = {}, setPref = () => {}, viewsOf = () => [], host = null, onWantsChange = () => {}, onTrackingChange = () => {}, hostName = () => "", linkOf = () => "", lookingOf = () => true;
  let cfg = null;
  let timer = null;
  const per = new Map(); // view key -> { prev, streak, levels, heat, session, lastAlertAt, finding }
  const events = [];
  let finderNote = "";

  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);

  function defaults() {
    return {
      shown: false, armed: false, rows: 3, cols: 4, sensitivity: "medium", ignoreAnimals: false,
      trackAnimals: false, animalsMotion: false, // only animals are alerts (and movement too, if asked)
      handTracking: false, // the hands tracked while it's on
      photo: true, video: true, sound: true,
      ntfy: { on: false, server: "https://ntfy.sh", topic: "", photo: false },
      ha: { on: false, url: "" }, // Home Assistant's webhook (homeAssistant)
      excluded: {}, // camera key -> { "3x4": [box numbers, in the camera's own picture] }
    };
  }
  function load() {
    const s = prefs.sentry && typeof prefs.sentry === "object" ? prefs.sentry : {};
    const d = defaults();
    cfg = {
      ...d,
      ...Object.fromEntries(FLAGS.filter((k) => typeof s[k] === "boolean").map((k) => [k, s[k]])),
      rows: clamp(s.rows, 1, MAX_ROWS, d.rows), cols: clamp(s.cols, 1, MAX_COLS, d.cols),
      sensitivity: SENSITIVITY[s.sensitivity] ? s.sensitivity : d.sensitivity,
      ntfy: { ...d.ntfy, ...(s.ntfy || {}) },
      ha: { on: !!(s.ha && s.ha.on), url: s.ha && typeof s.ha.url === "string" ? s.ha.url.slice(0, 400) : "" },
      excluded: s.excluded && typeof s.excluded === "object" ? s.excluded : {},
    };
    if (!cfg.ntfy.topic) cfg.ntfy.topic = newTopic();
    cfg.ntfy.server = serverOnly(cfg.ntfy.server, cfg.ntfy.topic);
  }
  // ntfy's server without the topic: its link (https://ntfy.sh/<topic>, as the page shows it)
  // saved as the server would send to <topic>/<topic>.
  function serverOnly(server, topic) {
    let s = String(server || "https://ntfy.sh").replace(/\/+$/, "");
    if (topic && s.toLowerCase().endsWith(`/${topic.toLowerCase()}`)) s = s.slice(0, -topic.length - 1);
    return /^https?:\/\/[^\s/]+/i.test(s) ? s : "https://ntfy.sh";
  }
  function save() {
    setPref("sentry", cfg);
  }
  function newTopic() {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    return "handtracker-" + Array.from(a, (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
  }

  const gridKey = () => `${cfg.rows}x${cfg.cols}`;
  const excludedOf = (key) => new Set(((cfg.excluded[key] || {})[gridKey()] || []).filter((n) => Number.isInteger(n)));
  function setExcluded(key, set) {
    cfg.excluded = { ...cfg.excluded, [key]: { ...(cfg.excluded[key] || {}), [gridKey()]: [...set].sort((a, b) => a - b) } };
    save();
  }

  // ---------- measuring movement ----------
  let shrinkCanvas = null;
  // The picture as a small grey one: { w, h, data } (64 across its longer side).
  function shrink(image) {
    const iw = image.videoWidth || image.width, ih = image.videoHeight || image.height;
    if (!iw || !ih) return null;
    const w = iw >= ih ? SMALL : Math.max(1, Math.round((SMALL * iw) / ih));
    const h = iw >= ih ? Math.max(1, Math.round((SMALL * ih) / iw)) : SMALL;
    if (!shrinkCanvas) shrinkCanvas = document.createElement("canvas");
    if (shrinkCanvas.width !== w || shrinkCanvas.height !== h) Object.assign(shrinkCanvas, { width: w, height: h });
    const ctx = shrinkCanvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const data = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
    return { w, h, data };
  }

  // An OAK camera's grey picture turned as its picture is (its tracking turns it too).
  function turn(g, rotation) {
    const r = ((rotation % 360) + 360) % 360;
    if (!g || !r) return g;
    const { w, h, data } = g;
    const out = new data.constructor(w * h); // (a Kinect's depth too)
    const W = r === 180 ? w : h, H = r === 180 ? h : w;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let X, Y;
        if (r === 90) { X = h - 1 - y; Y = x; }
        else if (r === 180) { X = w - 1 - x; Y = h - 1 - y; }
        else { X = y; Y = w - 1 - x; }
        out[Y * W + X] = data[y * w + x];
      }
    }
    return { w: W, h: H, data: out };
  }

  function blur(g) {
    const { w, h, data } = g;
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
          for (let dx = -1; dx <= 1; dx++) s += data[yy + Math.min(w - 1, Math.max(0, x + dx))];
        }
        out[y * w + x] = (s / 9) | 0;
      }
    }
    return { w, h, data: out };
  }

  // Which pixels moved since prev (1 each): { w, h, data, share } or null (no earlier look, or
  // the light changed).
  function moved(prev, now) {
    if (!prev || prev.w !== now.w || prev.h !== now.h) return null;
    const mask = new Uint8Array(now.w * now.h);
    let n = 0;
    for (let i = 0; i < mask.length; i++) if (Math.abs(now.data[i] - prev.data[i]) > CHANGE) (mask[i] = 1), n++;
    const share = n / mask.length;
    if (share > LIGHT_SHARE) return null;
    return { w: now.w, h: now.h, data: mask, share };
  }

  // A Kinect's depth as w x h (the small picture's size): each pixel the middle of the readings
  // under it (mm), 0 where fewer than half of them have one.
  function depthGrid(d, w, h) {
    if (!d || !d.w || !d.h) return null;
    const out = new Float32Array(w * h);
    const got = new Uint16Array((Math.ceil(d.w / w) + 1) * (Math.ceil(d.h / h) + 1));
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor((y * d.h) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * d.h) / h));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor((x * d.w) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * d.w) / w));
        let n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) if (d.data[yy * d.w + xx]) got[n++] = d.data[yy * d.w + xx];
        if (n * 2 < (y1 - y0) * (x1 - x0)) continue;
        // (the middle one: its place found by insertion, as there are only a few)
        for (let i = 1; i < n; i++) {
          const v = got[i];
          let j = i - 1;
          for (; j >= 0 && got[j] > v; j--) got[j + 1] = got[j];
          got[j + 1] = v;
        }
        out[y * w + x] = got[n >> 1];
      }
    }
    return { w, h, data: out };
  }

  // Which of a Kinect's depth pixels moved since prev: { w, h, data, share }, or null (no
  // earlier look). Only where both looks have a reading (one coming or going is its shadows).
  function depthMoved(prev, now) {
    if (!prev || prev.w !== now.w || prev.h !== now.h) return null;
    const mask = new Uint8Array(now.w * now.h);
    let n = 0;
    for (let i = 0; i < mask.length; i++) {
      const a = prev.data[i], b = now.data[i];
      if (a && b && Math.abs(a - b) > depthMove(Math.min(a, b))) (mask[i] = 1), n++;
    }
    return { w: now.w, h: now.h, data: mask, share: n / mask.length };
  }

  // Movement in either (a Kinect's picture and depth, the same size), or whichever there is.
  function either(a, b) {
    if (!a || !b || a.w !== b.w || a.h !== b.h) return a || b;
    const data = new Uint8Array(a.data.length);
    let n = 0;
    for (let i = 0; i < data.length; i++) if ((data[i] = a.data[i] | b.data[i])) n++;
    return { w: a.w, h: a.h, data, share: n / data.length };
  }

  // The share of each box's pixels that moved, box by box (row by row, in the
  // camera's own picture).
  function levels(mask, rows, cols) {
    const out = new Array(rows * cols).fill(0);
    if (!mask) return out;
    const { w, h, data } = mask;
    for (let r = 0; r < rows; r++) {
      const y0 = Math.floor((r * h) / rows), y1 = Math.max(y0 + 1, Math.floor(((r + 1) * h) / rows));
      for (let c = 0; c < cols; c++) {
        const x0 = Math.floor((c * w) / cols), x1 = Math.max(x0 + 1, Math.floor(((c + 1) * w) / cols));
        let n = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += data[y * w + x];
        out[r * cols + c] = n / ((y1 - y0) * (x1 - x0));
      }
    }
    return out;
  }

  // Movement where an animal is (and no person) left out of the mask. boxes: [x0, y0, x1, y1],
  // 0-1 of the picture.
  function withoutAnimals(mask, objects) {
    const animals = objects.filter((o) => ANIMALS.has(String(o.label).toLowerCase()));
    if (!animals.length) return { mask, animals: 0 };
    const people = objects.filter((o) => String(o.label).toLowerCase() === "person");
    const inside = (b, x, y, grow) => {
      const gw = (b[2] - b[0]) * grow, gh = (b[3] - b[1]) * grow;
      return x >= b[0] - gw && x <= b[2] + gw && y >= b[1] - gh && y <= b[3] + gh;
    };
    const data = mask.data.slice();
    for (let y = 0; y < mask.h; y++) {
      for (let x = 0; x < mask.w; x++) {
        const i = y * mask.w + x;
        if (!data[i]) continue;
        const fx = (x + 0.5) / mask.w, fy = (y + 0.5) / mask.h;
        if (animals.some((a) => inside(a.box, fx, fy, ANIMAL_MARGIN)) && !people.some((p) => inside(p.box, fx, fy, 0))) data[i] = 0;
      }
    }
    return { mask: { ...mask, data }, animals: animals.length };
  }

  // A box [x0, y0, x1, y1] (0-1 of the picture) turned as an OAK camera's grey picture is (turn).
  function turnBox(b, rotation) {
    const r = ((rotation % 360) + 360) % 360;
    if (!r) return b;
    const pt = (x, y) => (r === 90 ? [1 - y, x] : r === 180 ? [1 - x, 1 - y] : [y, 1 - x]);
    const [ax, ay] = pt(b[0], b[1]), [bx, by] = pt(b[2], b[3]);
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  }

  // A depth camera's object measured as tall as a person (size: [w, h] mm, in the camera's own
  // picture, before it's turned) can't be a cat, dog, raccoon… (an animal not in TALL_ANIMALS).
  function tooTall(o, rotation) {
    const label = String(o.label).toLowerCase();
    if (!ANIMALS.has(label) || TALL_ANIMALS.has(label) || !Array.isArray(o.size)) return false;
    return Number(o.size[(((rotation % 180) + 180) % 180) === 90 ? 0 : 1]) > SMALL_MAX_MM;
  }

  // The animals among objects found, remembered (for ANIMAL_HOLD_MS), and the people (for twice
  // that: an animal is the person's if a person's found there before or after) -> the objects
  // with boxes. minScore: the animals as sure as this or more (tracking them: TRACK_SCORE).
  function remember(st, objects, rotation, now = Date.now(), minScore = 0) {
    const found = (objects || []).filter((o) => o && Array.isArray(o.box) && o.box.length === 4);
    st.animals = (st.animals || []).filter((a) => now - a.at < ANIMAL_HOLD_MS);
    st.people = (st.people || []).filter((p) => now - p.at < 2 * ANIMAL_HOLD_MS);
    for (const o of found) {
      const label = String(o.label).toLowerCase();
      if (ANIMALS.has(label) && !(Number(o.score) < minScore) && !tooTall(o, rotation)) st.animals.push({ label, box: turnBox(o.box, rotation), at: now });
      else if (label === "person") st.people.push({ box: turnBox(o.box, rotation), at: now });
    }
    for (const list of [st.animals, st.people]) if (list.length > 200) list.splice(0, list.length - 200);
    return found;
  }

  // How much of box a [x0, y0, x1, y1] box b covers (0-1).
  function covered(a, b) {
    const w = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])), h = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
    const area = (a[2] - a[0]) * (a[3] - a[1]);
    return area > 0 ? (w * h) / area : 0;
  }

  // Ignoring animals: is the movement in st.mask all where an animal is, or was in the last few
  // seconds (where it walked from; a finder misses one now and then), and no person is? Animals
  // found are remembered in st.animals. rotation: the turn the objects' boxes need.
  function animalsOnly(st, objects, rotation, off, need, rows, cols, now = Date.now()) {
    const found = remember(st, objects, rotation, now);
    if (!st.animals.length || !st.mask) return false;
    const people = found.filter((o) => String(o.label).toLowerCase() === "person").map((o) => ({ label: "person", box: turnBox(o.box, rotation) }));
    const left = withoutAnimals(st.mask, [...st.animals, ...people]);
    return !levels(left.mask, rows, cols).some((l, i) => !off.has(i) && l >= need);
  }

  // Tracking animals: the animals found in a watched box (by its middle), now or in the last few
  // seconds (a finder misses one now and then), and not where a person's found too -> { label and
  // box (the latest's), span (ms it's been found steadily up to now: none missed for longer than
  // ANIMAL_GAP_MS; 0 if the latest isn't that recent) }, or null. Animals and people found are
  // remembered in st.animals and st.people.
  function animalSeen(st, off, rows, cols, now = Date.now()) {
    const watched = (b) => {
      const x = Math.min(cols - 1, Math.max(0, Math.floor(((b[0] + b[2]) / 2) * cols)));
      const y = Math.min(rows - 1, Math.max(0, Math.floor(((b[1] + b[3]) / 2) * rows)));
      return !off.has(y * cols + x);
    };
    const people = st.people || [];
    const persons = (a) => people.some((p) => Math.abs(p.at - a.at) < ANIMAL_HOLD_MS && covered(a.box, p.box) >= PERSON_COVER);
    const held = (st.animals || []).filter((a) => now - a.at < ANIMAL_HOLD_MS && watched(a.box) && !persons(a));
    if (!held.length) return null;
    const last = held[held.length - 1];
    let first = last;
    for (let i = held.length - 2; i >= 0 && first.at - held[i].at <= ANIMAL_GAP_MS; i--) first = held[i];
    return { label: last.label, box: last.box, span: now - last.at <= ANIMAL_GAP_MS ? last.at - first.at : 0 };
  }

  // The second look's finds around the animal the first look found (box, as shown) -> "person" (a
  // person's there), "animal" (an animal of any kind is there: it says just "animal"), or "".
  function opinion(objects, box) {
    const there = (o) => Array.isArray(o.box) && o.box.length === 4 && Math.max(covered(box, o.box), covered(o.box, box)) >= 0.5;
    const kinds = objects.filter(there).map((o) => String(o.label).toLowerCase());
    if (objects.some((o) => String(o.label).toLowerCase() === "person" && Array.isArray(o.box) && covered(box, o.box) >= PERSON_COVER)) return "person";
    return kinds.some((k) => k === "animal" || ANIMALS.has(k)) ? "animal" : "";
  }

  // ---------- each camera, eight times a second ----------
  function stateOf(key) {
    if (!per.has(key)) per.set(key, { prev: null, streak: 0, levels: [], heat: [], session: null, lastAlertAt: 0, finding: false });
    return per.get(key);
  }

  function sample() {
    // Off, with nobody looking at the boxes on the page: nothing to measure.
    if (!cfg.armed && !lookingOf()) {
      for (const st of per.values()) Object.assign(st, { prev: null, heat: [], streak: 0 });
      return;
    }
    const views = safeViews();
    const keys = new Set(views.map((v) => v.key));
    for (const [key, st] of per) {
      if (keys.has(key)) continue;
      if (st.session) endSession(key, st);
      per.delete(key);
    }
    for (const v of views) {
      const st = stateOf(v.key);
      let now = null, from = "", deep = null;
      // (a Kinect: its picture, its depth, both or neither, as its ⚙ says)
      const watch = v.watch ? v.watch() : { picture: true, depth: false };
      try {
        // An OAK camera's own grey picture, else the picture shrunk here (an OAK camera
        // starting, or starting again). The two aren't alike enough to compare: a switch from
        // one to the other starts afresh.
        const g = v.grey && v.grey();
        from = g ? "camera" : "here";
        const turnBy = v.rotation ? v.rotation() : 0;
        if (watch.picture) now = g ? turn(g, turnBy) : shrink(v.frame());
        // A Kinect's depth, the small picture's size (64 across, without it), turned as the picture is.
        const d = watch.depth && v.depth ? v.depth() : null;
        if (d) {
          const across = d.w >= d.h ? [SMALL, Math.max(1, Math.round((SMALL * d.h) / d.w))] : [Math.max(1, Math.round((SMALL * d.w) / d.h)), SMALL];
          const [w, h] = now ? (turnBy % 180 ? [now.h, now.w] : [now.w, now.h]) : across;
          deep = turn(depthGrid(d, w, h), turnBy);
        }
      } catch {
        now = deep = null;
      }
      if (from !== st.from) Object.assign(st, { prev: null, dprev: null, streak: 0, from });
      if (!now && !deep) {
        // No picture now (nor depth): nothing moves, and the next is a fresh start.
        Object.assign(st, { prev: null, dprev: null, streak: 0, mask: null, levels: [], heat: [] });
        endIfStill(v, st);
        continue;
      }
      if (now) now = blur(now);
      let mask = now ? moved(st.prev, now) : null;
      if (deep) mask = either(mask, depthMoved(st.dprev, deep));
      st.prev = now;
      st.dprev = deep;
      st.mask = mask;
      st.levels = levels(mask, cfg.rows, cfg.cols);
      // What the page shows as moving: each box's movement, fading over a few looks (the page
      // sees this twice a second).
      st.heat = st.levels.map((l, i) => Math.max(l, (st.heat.length === st.levels.length ? st.heat[i] : 0) * HEAT_FADE));
      const off = excludedOf(v.key);
      const need = SENSITIVITY[cfg.sensitivity];
      const hot = st.levels.some((l, i) => !off.has(i) && l >= need);
      st.streak = hot ? st.streak + 1 : 0;
      if (!hot) st.loose = 0;
      // An OAK camera's objects come with every picture: its animals remembered even before they move.
      if (cfg.armed && cfg.ignoreAnimals && v.objects && st.streak < STREAK) {
        const objects = v.objects();
        if (objects) remember(st, objects, v.rotation ? v.rotation() : 0);
      }
      if (cfg.armed && cfg.trackAnimals) watchAnimals(v, st, off);
      if (cfg.armed && st.streak >= STREAK && (!cfg.trackAnimals || cfg.animalsMotion)) consider(v, st, off, need);
      endIfStill(v, st);
    }
  }

  // An alert's video ends once its camera's been still a while (no animal found, tracking
  // animals), or it's long enough (not one with an animal: that goes on while it's there).
  function endIfStill(v, st) {
    if (st.session && performance.now() - st.session.lastMovedAt > STILL_S * 1000) endSession(v.key, st);
    else if (st.session && st.session.rec && !st.session.animal && st.session.rec.elapsed() > MAX_VIDEO_S) endSession(v.key, st);
  }

  // Tracking animals: an OAK camera's objects come with every picture; other cameras' are looked
  // for every ANIMAL_LOOK_MS. An animal found long enough is an alert, and keeps its video going.
  function watchAnimals(v, st, off) {
    const now = Date.now();
    if (wantsSecond(v) && global.SecondLook) global.SecondLook.prepare(); // (made ready once; tried again a while after it fails)
    const sure = !st.session && (st.animals || []).some((a) => now - a.at <= ANIMAL_GAP_MS); // (making sure of one)
    if (v.objects) {
      const objects = v.objects();
      if (objects) remember(st, objects, v.rotation ? v.rotation() : 0, now, TRACK_SCORE);
    } else if (!st.finding && now - (st.lookedAt || 0) >= (sure ? ANIMAL_CHECK_MS : ANIMAL_LOOK_MS)) {
      st.finding = true;
      st.lookedAt = now;
      let image = null;
      try {
        image = v.frame();
      } catch {
        image = null;
      }
      if (image) {
        findObjects(image)
          .then((objects) => objects && remember(st, objects, 0, Date.now(), TRACK_SCORE))
          .finally(() => (st.finding = false));
      } else st.finding = false;
    }
    const seen = animalSeen(st, off, cfg.rows, cfg.cols, now);
    if (!seen || (!st.session && seen.span < ANIMAL_CONFIRM_MS)) return;
    if (!st.session && wantsSecond(v) && !(now - (st.agreedAt || 0) < ANIMAL_HOLD_MS)) return secondLook(v, st, seen, now);
    moving(v, st, seen.label);
  }

  // (An OAK camera's animals always have a second look; another camera's when its ⚙ turns it on.)
  const wantsSecond = (v) => !!v.objects || !!(v.secondLook && v.secondLook());

  // An animal found (not yet an alert), looked at again by the second look, close up, in the
  // picture as shown. It agrees (st.agreedAt: then it's an alert), finds a person there (the
  // animal's theirs), or neither (looked at again in a moment). Without that model, or a picture,
  // it isn't one: one model alone can take a person for an animal.
  function secondLook(v, st, seen, now) {
    if (st.second || now - (st.secondAt || 0) < SECOND_GAP_MS) return;
    st.secondAt = now;
    let image = null;
    try {
      image = v.frame();
    } catch {
      image = null;
    }
    if (!image) return;
    st.second = true;
    secondObjects(image, seen.box)
      .then((objects) => {
        const verdict = objects ? opinion(objects, seen.box) : "";
        if (verdict === "animal") st.agreedAt = Date.now();
        else if (verdict === "person") (st.people = st.people || []).push({ box: seen.box, at: Date.now() });
      })
      .finally(() => (st.second = false));
  }

  // The second look's objects close up around box in a picture (second-look.js), or null while it
  // can't look (not ready yet, or not working: secondText says so).
  async function secondObjects(image, box) {
    try {
      return global.SecondLook ? await global.SecondLook.find(image, box) : null;
    } catch {
      return null;
    }
  }

  // While a camera has its second look on (tracking animals): what's keeping it from looking, if
  // anything (no animal is told of on those cameras meanwhile).
  function secondText(views) {
    if (!cfg.trackAnimals || !views.some(wantsSecond)) return "";
    const look = global.SecondLook;
    if (!look) return "The second look isn't in this Hand Tracker: no animal is told of on the cameras it checks.";
    const s = look.state();
    if (s.state === "ready") return "";
    if (s.state === "failed") return `The second look didn't work (${errText(s.error)}): no animal is told of on the cameras it checks until it does.`;
    return "Getting the second look ready (its model is downloaded the first time, 9 MB): no animal is told of on the cameras it checks until then.";
  }

  // Movement in a watched box: an alert (or more of one going on), unless it's an animal's.
  // An OAK camera finds objects itself (in its own picture, before it's turned); if it isn't
  // (its object finder couldn't run alongside the hands), the app's object finder looks at the
  // picture as shown, as for any other camera.
  async function consider(v, st, off, need) {
    if (cfg.ignoreAnimals) {
      if (st.finding) return;
      let objects = v.objects ? v.objects() : null;
      let rotation = objects && v.rotation ? v.rotation() : 0;
      const loose = objects ? OAK_LOOSE_STREAK : LOOSE_STREAK; // (the app's finder looks at this very picture)
      if (!objects) {
        st.finding = true;
        try {
          objects = await findObjects(v.frame());
        } finally {
          st.finding = false;
        }
        rotation = 0;
      }
      if (objects === undefined) return; // the object finder isn't ready: not yet
      if (objects) {
        if (animalsOnly(st, objects, rotation, off, need, cfg.rows, cfg.cols)) {
          st.loose = 0;
          st.ignoredAt = Date.now();
          return;
        }
        // Not (all) an animal's: it counts once it's so a moment longer.
        st.loose = (st.loose || 0) + 1;
        if (st.loose < loose && !st.session) return;
      }
    }
    moving(v, st);
  }

  // The object finder for cameras that don't find objects themselves: undefined while it loads.
  async function findObjects(image) {
    const finder = global.ObjectFinder;
    if (!finder) {
      finderNote = "Finding animals needs the object finder, which isn't here.";
      return null;
    }
    try {
      const objects = await finder.find(image);
      finderNote = "";
      return objects;
    } catch (err) {
      if (finder.loading && finder.loading()) {
        finderNote = "Getting the object finder ready (its model is downloaded the first time, 13 MB)…";
        return undefined;
      }
      finderNote = `The object finder didn't work (${errText(err)}): ${cfg.trackAnimals ? "no animal is told of until it does" : "animals aren't left out"}.`;
      return null;
    }
  }

  // animal: the kind of animal found (tracking animals), else "".
  function moving(v, st, animal = "") {
    const now = performance.now();
    if (st.session) {
      st.session.lastMovedAt = now;
      if (animal && !st.session.animal) st.session.animal = animal;
      return;
    }
    const at = new Date();
    const name = baseName(v, at);
    st.session = { lastMovedAt: now, name, at, rec: null, animal, layer: null };
    if (cfg.video) {
      try {
        const canvas = v.canvas();
        if (v.want) v.want(true);
        // (its labels a layer of their own where this app can, 2026-11-26: the picture recorded clean, the labels
        // beside it; once saved, <clip>.mkv with them as tracks and "<clip> (labels).mp4" with them drawn in)
        st.session.layer = labelsSink() && canvas ? global.LabelLayers.record(canvas, labelsSink()) : null;
        // (in the desktop app written to disk as it's recorded, not held in memory: clips run to hundreds of MB)
        st.session.rec = global.CameraVideo.start({ canvas: st.session.layer ? st.session.layer.canvas : canvas, fps: videoFps(v.fps ? v.fps() : 0), audio: !!cfg.sound, preferMp4: true, file: clipFile() });
      } catch (err) {
        if (st.session.layer) st.session.layer.discard().catch(() => {});
        st.session.layer = null;
        st.session.videoError = errText(err);
      }
    }
    if (Date.now() - st.lastAlertAt < ALERT_GAP_S * 1000) return; // a video, but no new alert yet
    st.lastAlertAt = Date.now();
    raiseAlert(v, st.session).catch((err) => console.warn("Sentry alert:", err));
  }

  // A video's frame rate, from its camera's: 30 or 60.
  const videoFps = (cameraFps) => (cameraFps > FAST_FPS ? 60 : VIDEO_FPS);

  function baseName(v, at) {
    const p = (n) => String(n).padStart(2, "0");
    const when = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}_${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}`;
    const cam = String(v.name || "Camera").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "Camera";
    return `Sentry_${cam}_${when}`;
  }

  // ---------- an alert: the photo, the page, the phone ----------
  async function raiseAlert(v, session) {
    const ev = { id: `${session.at.getTime()}-${Math.random().toString(36).slice(2, 7)}`, at: session.at.getTime(), camera: v.name, key: v.key, take: session.name, animal: session.animal || "", photo: null, video: null, sent: [] };
    events.unshift(ev);
    events.length = Math.min(events.length, MAX_EVENTS);
    session.event = ev;
    if (session.videoError) ev.videoError = session.videoError;
    let jpeg = null;
    if (cfg.photo) {
      try {
        jpeg = await photoOf(v.frame());
        const saved = await saveFile(session.name, "", "jpg", jpeg);
        ev.photo = saved;
      } catch (err) {
        ev.photoError = errText(err);
      }
    }
    if (cfg.ntfy.on) {
      sendNtfy(ev, jpeg)
        .then(() => ev.sent.push("ntfy"))
        .catch((err) => (ev.ntfyError = errText(err)));
    }
    homeAssistant({ kind: "sentry", event: "alert", id: ev.id, at: ev.at, camera: ev.camera, animal: ev.animal }, { photo: ev.photo && !ev.photo.download ? ev.photo.name : "" })
      .catch((err) => (ev.haError = errText(err)));
    // (The remote page and the Hand Tracker app read it from remoteState.)
  }

  function photoOf(image) {
    const iw = image.videoWidth || image.width, ih = image.videoHeight || image.height;
    const c = document.createElement("canvas");
    Object.assign(c, { width: iw, height: ih });
    c.getContext("2d").drawImage(image, 0, 0, iw, ih);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("The photo couldn't be made."))), "image/jpeg", 0.85));
  }

  async function endSession(key, st) {
    const s = st.session;
    st.session = null;
    const v = safeViews().find((x) => x.key === key);
    if (v && v.want) v.want(false);
    if (!s.rec) {
      if (s.event && s.videoError) s.event.videoError = s.videoError;
      return;
    }
    let labels = null;
    try {
      const clip = await s.rec.stop();
      labels = s.layer ? await s.layer.stop().catch(() => null) : null;
      if (!clip.size) {
        if (clip.fileId !== null && clipFile()) await clipFile().discard(clip.fileId).catch(() => {});
        throw new Error("nothing was recorded");
      }
      const saved = await saveFile(s.name, "-video", clip.ext, clip.blob, clip.mimeType, clip.fileId, labels);
      labels = null; // (saved with it)
      s.layer = null;
      // (its clip to Home Assistant too: its link stays good once its labelled copy takes its place)
      if (!saved.download) {
        homeAssistant({ kind: "sentry", event: "clip", id: s.event ? s.event.id : `${s.at.getTime()}-v`, at: s.at.getTime(), camera: v ? v.name : key, animal: s.animal || "", seconds: Math.round(clip.duration) },
          { photo: s.event && s.event.photo && !s.event.photo.download ? s.event.photo.name : "", video: saved.name }).catch(() => {});
      }
      if (s.event) {
        s.event.video = saved;
        s.event.seconds = Math.round(clip.duration);
      } else {
        events.unshift({ id: `${s.at.getTime()}-v`, at: s.at.getTime(), camera: v ? v.name : key, key, photo: null, video: saved, seconds: Math.round(clip.duration), sent: [] });
        events.length = Math.min(events.length, MAX_EVENTS);
      }
    } catch (err) {
      if (s.event) s.event.videoError = errText(err);
      if (s.layer && labels === null) await s.layer.discard().catch(() => {});
      else if (labels && host && host.remote && host.remote.labels) await host.remote.labels.discard(labels).catch(() => {});
    }
  }

  // A clip's .mkv and labelled copy made (label-layers.js, electron/label-layers.js): its alert shows the labelled
  // copy (it plays everywhere, an iPhone too), the .mkv kept with it (its clean picture, the labels as tracks).
  const labelsSink = () => (host && host.remote && host.remote.labels && global.LabelLayers && global.LabelLayers.ready(host.remote.labels) ? host.remote.labels : null);
  let labelsHeard = false;
  function hearLabels() {
    if (labelsHeard || !host || !host.remote || !host.remote.labels || !host.remote.labels.onDone) return;
    labelsHeard = true;
    if (global.LabelLayers) global.LabelLayers.ready(host.remote.labels); // (asked now, so it's known by the first clip)
    host.remote.labels.onDone((d) => {
      if (!d || !d.ok || !d.from || !d.labelled) return;
      const base = (p) => String(p).split(/[\\/]/).pop();
      for (const e of events) {
        if (e.video && !e.video.download && e.video.name === base(d.from)) {
          e.video.name = base(d.labelled);
          e.video.clean = base(d.mkv);
        }
      }
    });
  }

  // Alerts deleted, with their photos and videos in the remote recording folder (ids: those
  // alerts; null: every alert, and every Sentry photo and video there, older ones too).
  async function deleteSaved(ids) {
    const gone = ids ? events.filter((e) => ids.includes(e.id)) : events.slice();
    if (ids && !gone.length) return { ok: false, message: "That alert isn't there any more." };
    const names = [];
    for (const e of gone) for (const f of [e.photo, e.video]) if (f && !f.download && f.name) names.push(f.name, ...(f.clean ? [f.clean] : []));
    const del = host && host.remote && host.remote.deleteSentry;
    let n = 0;
    if (!ids || names.length) {
      if (!del) return { ok: false, message: "This Hand Tracker can't delete its files: update it." };
      let res;
      try {
        res = await del(ids ? { names } : { all: true });
      } catch (err) {
        return { ok: false, message: `Couldn't delete them: ${errText(err)}` };
      }
      n = res.deleted || 0;
      if (res.failed && res.failed.length) return { ok: false, message: `Deleted ${n}; ${res.failed.length} couldn't be: ${res.failed[0]}` };
    }
    for (const e of gone) {
      const i = events.indexOf(e);
      if (i >= 0) events.splice(i, 1);
      for (const s of per.values()) if (s.session && s.session.event === e) s.session.event = null; // its video: not an alert's any more
    }
    const what = ids ? (gone.length === 1 ? "The alert" : `${gone.length} alerts`) : "Every Sentry photo and video";
    return { ok: true, message: `${what} deleted${n ? ` (${n} file${n === 1 ? "" : "s"})` : ""}.` };
  }

  // Saved into the remote recording folder (the desktop app, the phone app), else downloaded.
  // (mimeType: a video's, as recorded; the desktop app makes it a plain MP4 with AAC sound.)
  // -> { name }
  // Where a clip is written as it's recorded (the desktop app's), or null (kept in memory, then saved).
  const clipFile = () => (host && host.remote && host.remote.clip && host.remote.saveTake ? host.remote.clip : null);
  // (labels: a clip's labels' id, label-layers.js: made into its .mkv and labelled copy once it's saved)
  async function saveFile(baseName, suffix, ext, blob, mimeType, clipId = null, labels = null) {
    if (host && host.remote && host.remote.saveTake) {
      const data = clipId === null ? new Uint8Array(await blob.arrayBuffer()) : undefined;
      const res = await host.remote.saveTake({ baseName, files: [{ format: ext, suffix, ext, ...(clipId === null ? { data } : { clipId }), ...(mimeType ? { mimeType } : {}), ...(labels ? { labels } : {}) }] });
      const r = (res.results || [])[0];
      if (!r || !r.ok) throw new Error((r && r.error) || "It couldn't be saved.");
      if (labels && host.remote.labels) host.remote.labels.finish({ paths: [r.path] }).catch(() => {});
      return { name: r.path.split(/[\\/]/).pop(), dir: res.dir };
    }
    const name = `${baseName}${suffix}.${ext}`;
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return { name, download: true };
  }

  // ntfy: a notification through ntfy.sh (or your own server) to the ntfy app.
  function ntfyMessage(ev) {
    const t = new Date(ev.at);
    const p = (n) => String(n).padStart(2, "0");
    const what = ev.animal ? `A${/^[aeiou]/i.test(ev.animal) ? "n" : ""} ${ev.animal}` : "Movement";
    return { title: `Sentry: ${ev.camera}`, message: `${what} at ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}${hostName() ? ` on ${hostName()}` : ""}.` };
  }
  async function sendNtfy(ev, jpeg) {
    const { server, topic, photo } = cfg.ntfy;
    if (!topic) throw new Error("No ntfy topic.");
    const m = ntfyMessage(ev);
    // Tapped, it opens the computer's page with this alert's video (remote-client.js); a test,
    // just the page.
    const link = linkOf() || "";
    const click = link && ev.id ? `${link.replace(/#.*$/, "")}#alert=${ev.id}&take=${encodeURIComponent(ev.take || "")}` : link;
    const req = { server: String(server || "https://ntfy.sh").replace(/\/+$/, ""), topic, title: m.title, message: m.message, tags: "rotating_light", priority: 4, click };
    if (photo && jpeg) Object.assign(req, { photo: new Uint8Array(await jpeg.arrayBuffer()), filename: `${(ev.photo && ev.photo.name) || "sentry.jpg"}` });
    return postNtfy(req);
  }
  // Something else told of as its alerts are, while its ntfy is on (whether Sentry is on or not):
  // remote-record-ui.js's "too hot". The phones watching this computer read that in its state.
  async function tell(title, message) {
    if (!cfg || !cfg.ntfy.on || !cfg.ntfy.topic) return false;
    const server = String(cfg.ntfy.server || "https://ntfy.sh").replace(/\/+$/, "");
    await postNtfy({ server, topic: cfg.ntfy.topic, title, message: `${message}${hostName() ? ` on ${hostName()}` : ""}.`, tags: "fire", priority: 4, click: linkOf() || "" });
    return true;
  }
  // The baby monitor's alerts (baby-monitor.js), through Sentry's ntfy settings while its ntfy is on (whether
  // Sentry is on or not). -> whether it was sent
  async function notify({ title, message, tags = "baby", click = "" } = {}) {
    if (!cfg || !cfg.ntfy.on || !cfg.ntfy.topic) return false;
    const server = String(cfg.ntfy.server || "https://ntfy.sh").replace(/\/+$/, "");
    await postNtfy({ server, topic: cfg.ntfy.topic, title: String(title || "Hand Tracker"), message: String(message || ""), tags, priority: 4, click: click || linkOf() || "" });
    return true;
  }
  // An alert to Home Assistant's webhook, while it's on (the user, 2026-11-26: Sentry's and the baby monitor's alert
  // clips "Webhook"): { kind: "sentry" | "baby", event: "alert" | "clip", id, at, camera, animal, sound, seconds } and
  // its files' names (photo, video, sound: the desktop app adds each one's signed link, remote-record.js's haLink).
  // -> whether it was sent
  async function homeAssistant(words, files = {}, force = false) {
    if (!cfg || (!cfg.ha.on && !force) || !cfg.ha.url) return false;
    const send = host && host.sentry && host.sentry.homeAssistant;
    if (!send) throw new Error("this Hand Tracker can't reach Home Assistant: update it");
    const payload = { ...words, at: words.at ? new Date(words.at).toISOString() : new Date().toISOString(), host: hostName() || "" };
    const res = await send({ url: cfg.ha.url, payload, files });
    if (!res || !res.ok) throw new Error(`Home Assistant answered ${res ? res.status : "nothing"}`);
    return true;
  }
  async function postNtfy(req) {
    if (host && host.sentry && host.sentry.ntfy) return host.sentry.ntfy(req);
    // The website: straight to ntfy.sh (the page may only reach that one). As electron/ntfy.js
    // does: all but the photo in the address, so any language's letters arrive as they are.
    const q = new URLSearchParams({ title: req.title, tags: req.tags, priority: String(req.priority) });
    if (req.click) q.set("click", req.click);
    if (req.photo) {
      q.set("message", req.message);
      q.set("filename", req.filename);
    }
    const url = `${req.server}/${encodeURIComponent(req.topic)}?${q}`;
    const res = await fetch(url, req.photo ? { method: "PUT", body: req.photo } : { method: "POST", body: req.message });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}.`);
  }

  // A box as shown (mirrored or not) -> the same box in the camera's own picture.
  function toCamera(shown, mirrored, cols = cfg.cols) {
    if (!mirrored) return shown;
    const r = Math.floor(shown / cols), c = shown % cols;
    return r * cols + (cols - 1 - c);
  }

  // ---------- on and off, and what the page sees ----------
  // Watching runs while Sentry is on, or shown on the page (its boxes show what moves).
  function running() {
    const want = cfg.armed || cfg.shown;
    if (want && !timer) timer = setInterval(sample, SAMPLE_MS);
    if (!want && timer) {
      clearInterval(timer);
      timer = null;
      for (const [key, st] of per) if (st.session) endSession(key, st);
      per.clear();
    }
  }

  const safeViews = () => {
    try {
      return (viewsOf() || []).filter((v) => v && v.key);
    } catch {
      return [];
    }
  };

  function setArmed(on) {
    cfg.armed = !!on;
    if (!cfg.armed) for (const [key, st] of per) if (st.session) endSession(key, st);
    if (cfg.armed && (cfg.ignoreAnimals || cfg.trackAnimals) && global.ObjectFinder && global.ObjectFinder.load) global.ObjectFinder.load().catch(() => {});
  }

  const wantsMotion = () => !!cfg && (cfg.armed || cfg.shown);
  const wantsObjects = () => !!cfg && cfg.armed && (cfg.ignoreAnimals || cfg.trackAnimals);
  const wantsTracking = () => !cfg || !cfg.armed || cfg.handTracking;
  function notifyWants() {
    const key = `${wantsMotion()}${wantsObjects()}`;
    if (key !== notifyWants.last) {
      notifyWants.last = key;
      onWantsChange();
    }
    if (wantsTracking() !== notifyWants.tracking) {
      notifyWants.tracking = wantsTracking();
      onTrackingChange();
    }
  }

  function statusText(views) {
    const n = views.length;
    const recording = [...per.values()].filter((s) => s.session && s.session.rec).length;
    if (!cfg.armed) return n ? "Off. Tap a box to leave it out: the rest are watched once Sentry is on." : "Off. Start the cameras to see their boxes.";
    if (!n) return "On, but no camera is running.";
    const second = secondText(views);
    return `Watching ${n} camera${n === 1 ? "" : "s"}${cfg.trackAnimals ? ` for animals${cfg.animalsMotion ? " and movement" : ""}` : ""}${recording ? ` · recording ${recording}` : ""}.${finderNote ? ` ${finderNote}` : ""}${second ? ` ${second}` : ""}`;
  }

  // For remote recording's page (and the Hand Tracker app watching for alerts). While Sentry is
  // hidden and off, only that.
  function remoteState() {
    if (!cfg) return null;
    if (!cfg.shown && !cfg.armed) return { shown: false, armed: false };
    const views = safeViews();
    const need = SENSITIVITY[cfg.sensitivity];
    const boxes = cfg.rows * cfg.cols;
    return {
      shown: cfg.shown, armed: cfg.armed, rows: cfg.rows, cols: cfg.cols, sensitivity: cfg.sensitivity,
      ignoreAnimals: cfg.ignoreAnimals, trackAnimals: cfg.trackAnimals, animalsMotion: cfg.animalsMotion, handTracking: cfg.handTracking, photo: cfg.photo, video: cfg.video, sound: cfg.sound,
      ntfy: { on: cfg.ntfy.on, server: cfg.ntfy.server, topic: cfg.ntfy.topic, photo: cfg.ntfy.photo },
      ha: { on: cfg.ha.on, url: cfg.ha.url, can: !!(host && host.sentry && host.sentry.homeAssistant) },
      note: statusText(views),
      canDelete: !!(host && host.remote && host.remote.deleteSentry), // its photos and videos, from the page
      // Each camera's boxes as its preview shows them (mirrored or not): left out, and moving.
      cameras: views.map((v) => {
        const off = excludedOf(v.key), st = per.get(v.key), mirrored = !!(v.mirrored && v.mirrored());
        const shownOff = [], hot = [];
        for (let shown = 0; shown < boxes; shown++) {
          const cell = toCamera(shown, mirrored);
          if (off.has(cell)) shownOff.push(shown);
          else if (st && (st.heat[cell] || 0) >= need) hot.push(shown);
        }
        return { index: v.index, name: v.name, off: shownOff, hot, recording: !!(st && st.session && st.session.rec) };
      }),
      events: events.slice(0, 20).map((e) => ({
        id: e.id, at: e.at, camera: e.camera, animal: e.animal || "",
        photo: e.photo && !e.photo.download ? e.photo.name : null, video: e.video && !e.video.download ? e.video.name : null, seconds: e.seconds || 0,
        problem: [e.photoError && `no photo (${e.photoError})`, e.videoError && `no video (${e.videoError})`, e.ntfyError && `ntfy: ${e.ntfyError}`].filter(Boolean).join(" · "),
      })),
    };
  }

  // From the page (the server has checked each part already; checked again here).
  async function command(c = {}) {
    let message = "";
    if (typeof c.shown === "boolean") cfg.shown = c.shown;
    if (c.rows !== undefined) cfg.rows = clamp(c.rows, 1, MAX_ROWS, cfg.rows);
    if (c.cols !== undefined) cfg.cols = clamp(c.cols, 1, MAX_COLS, cfg.cols);
    if (SENSITIVITY[c.sensitivity]) cfg.sensitivity = c.sensitivity;
    for (const k of ["ignoreAnimals", "trackAnimals", "animalsMotion", "handTracking", "photo", "video", "sound"]) if (typeof c[k] === "boolean") cfg[k] = c[k];
    // Ignoring animals and tracking them: one or the other.
    if (c.trackAnimals === true) cfg.ignoreAnimals = false;
    else if (c.ignoreAnimals === true) cfg.trackAnimals = false;
    if (typeof c.trackAnimals === "boolean") message = cfg.trackAnimals ? "Only animals are alerts now." : "Movement is an alert again.";
    if (typeof c.handTracking === "boolean") message = cfg.handTracking ? "Hands are tracked while Sentry is on." : "Hands aren't tracked while Sentry is on.";
    if (c.ntfy && typeof c.ntfy === "object") {
      const n = { ...cfg.ntfy };
      if (typeof c.ntfy.on === "boolean") n.on = c.ntfy.on;
      if (typeof c.ntfy.photo === "boolean") n.photo = c.ntfy.photo;
      if (typeof c.ntfy.server === "string") n.server = /^https?:\/\/[^\s/]+/i.test(c.ntfy.server.trim()) ? c.ntfy.server.trim().replace(/\/+$/, "") : "https://ntfy.sh";
      if (c.ntfy.newTopic === true) n.topic = newTopic();
      n.server = serverOnly(n.server, n.topic);
      cfg.ntfy = n;
    }
    if (c.ha && typeof c.ha === "object") {
      if (typeof c.ha.on === "boolean") cfg.ha.on = c.ha.on;
      if (typeof c.ha.url === "string") cfg.ha.url = c.ha.url.trim().slice(0, 400);
    }
    if (c.box && typeof c.box === "object") {
      const v = safeViews().find((x) => x.index === c.box.camera);
      if (!v) return { ok: false, message: "That camera isn't running." };
      const shown = Number(c.box.cell);
      if (!Number.isInteger(shown) || shown < 0 || shown >= cfg.rows * cfg.cols) return { ok: false, message: "No such box." };
      const set = excludedOf(v.key), cell = toCamera(shown, !!(v.mirrored && v.mirrored()));
      if (c.box.off) set.add(cell);
      else set.delete(cell);
      setExcluded(v.key, set);
    }
    if (c.watchAll === true) {
      for (const v of safeViews()) setExcluded(v.key, new Set());
      message = "Every box is watched.";
    }
    if (Array.isArray(c.deleteAlerts) || c.deleteAll === true) {
      const r = await deleteSaved(c.deleteAll === true ? null : c.deleteAlerts.filter((id) => typeof id === "string"));
      if (!r.ok) return r;
      message = r.message;
    }
    if (typeof c.armed === "boolean" && c.armed !== cfg.armed) {
      setArmed(c.armed);
      message = cfg.armed ? "Sentry is on." : "Sentry is off.";
    } else if ((c.ignoreAnimals === true || c.trackAnimals === true) && cfg.armed) {
      setArmed(true); // the object finder, made ready
    }
    save();
    running();
    notifyWants();
    if (c.ha && c.ha.test === true) {
      try {
        if (!cfg.ha.url) return { ok: false, message: "Paste Home Assistant's webhook address first." };
        await homeAssistant({ kind: "test", event: "test", id: "", at: Date.now(), camera: "Test" }, {}, true);
        message = "Sent: Home Assistant got it (its automation runs if one uses this webhook).";
      } catch (err) {
        return { ok: false, message: `Couldn't send it: ${errText(err)}` };
      }
    }
    if (c.ntfy && c.ntfy.test === true) {
      try {
        await sendNtfy({ at: Date.now(), camera: "Test", photo: null, sent: [] }, null);
        message = "Sent: it should be on your phone in a moment.";
      } catch (err) {
        return { ok: false, message: `Couldn't send it: ${errText(err)}` };
      }
    }
    return { ok: true, message };
  }

  function init(opts) {
    prefs = opts.prefs || {};
    setPref = opts.setPref || setPref;
    viewsOf = opts.views || viewsOf;
    host = opts.host || null;
    hearLabels();
    onWantsChange = opts.onWantsChange || onWantsChange;
    onTrackingChange = opts.onTrackingChange || onTrackingChange;
    hostName = opts.hostName || hostName;
    linkOf = opts.link || linkOf;
    lookingOf = opts.looking || lookingOf;
    load();
    notifyWants.last = `${wantsMotion()}${wantsObjects()}`;
    notifyWants.tracking = wantsTracking();
    if (cfg.armed) setArmed(true);
    running();
  }

  global.Sentry = {
    init, wantsMotion, wantsObjects, wantsTracking, remoteState, command, tell, notify, homeAssistant,
    isArmed: () => !!cfg && cfg.armed,
    isShown: () => !!cfg && cfg.shown, // (the baby monitor is shown and hidden with it)
    videoFps,
    _test: { shrink, blur, moved, levels, turn, turnBox, depthGrid, depthMoved, either, withoutAnimals, animalsOnly, animalSeen, remember, opinion, ntfyMessage, serverOnly, sample, events, per, toCamera, secondText, config: () => cfg },
  };
})(typeof window !== "undefined" ? window : globalThis);
