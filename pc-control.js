/**
 * pc-control.js — controlling this computer with your hands (Windows, Mac and Linux app):
 * or, instead of it, an iPhone or iPad this computer (or the Android app's phone) is a
 * Bluetooth mouse and keyboard for (hid-core.js), or on a Mac the iPhone in iPhone
 * Mirroring's window:
 *
 *  - Hand mouse: the pointer follows your palm; a quick curl of the index finger is a left
 *    click, curled and moved straight away it swipes (scrolls what's under the pointer, as a
 *    finger does on a touchscreen), curled and held still a moment it drags; a quick curl of
 *    the middle finger is a right click. Curl both (or make a fist) to hold the pointer still
 *    while you move your hand back to the middle. On a touchscreen (a phone), a flick of the
 *    open hand up or down swipes the page that way. Keeps working with the app minimized;
 *    Ctrl+Alt+M turns it on and off anywhere.
 *  - Floating keyboard: an always-on-top keyboard to type into any app (keyboard.html),
 *    Ctrl+Alt+K.
 *  - Gesture actions: a gesture (with a given hand) presses keys, types text, clicks,
 *    scrolls or calls a web address; when it starts, when it starts and ends, repeatedly
 *    while held, or on every frame, after it's been held a moment. Adapted from the
 *    HandController in geaxgx/depthai_hand_tracker (MIT licence, see THIRD_PARTY_NOTICES.md).
 *
 *   PcControl.init({ desktop, prefs, setPref, gestureLabels, touch });   // touch: working a touchscreen
 *   PcControl.update(hands, gestureOf, mirrored);   // every frame
 *   PcControl.gesturesChanged();   // gestures recorded or deleted (custom-gestures.js)
 *
 * Gestures you've recorded (custom-gestures.js) are gestures for gesture actions too, and a
 * recorded hand shape can be the hand mouse's click (tap), right click (long press) or
 * hold-still instead of its finger curls (prefs.handMouse.gestures: { left, right, hold }).
 * Nothing happens while one's being recorded.
 */

(function (global) {
  const TRIGGERS = {
    enter: "when it starts",
    enter_leave: "when it starts and ends",
    periodic: "repeatedly while held",
    continuous: "on every frame",
  };
  // Action types: [label, category ("keyboard" | "mouse" | "web"), what the value field is]
  const ACTIONS = {
    keys: ["Press keys", "keyboard", "keys, e.g. ctrl+c, volumeup, space"],
    text: ["Type text", "keyboard", "text to type"],
    click: ["Left click", "mouse", null],
    right: ["Right click", "mouse", null],
    double: ["Double click", "mouse", null],
    middle: ["Middle click", "mouse", null],
    hold: ["Hold left button (drag)", "mouse", null],
    scrollUp: ["Scroll up", "mouse", null],
    scrollDown: ["Scroll down", "mouse", null],
    web: ["Web request", "web", "http(s):// address"],
  };
  const EXAMPLES = [
    { enabled: false, gesture: "Thumbs Up", hand: "any", action: "keys", value: "volumeup", method: "GET", trigger: "periodic", hold: 0.3, every: 0.25 },
    { enabled: false, gesture: "Thumbs Down", hand: "any", action: "keys", value: "volumedown", method: "GET", trigger: "periodic", hold: 0.3, every: 0.25 },
    { enabled: false, gesture: "Fist", hand: "any", action: "keys", value: "playpause", method: "GET", trigger: "enter", hold: 0.6, every: 1 },
  ];
  const MAX_MISSING_FRAMES = 3; // brief misreadings don't end a held gesture

  let desktop = null, prefs = {}, setPref = () => {}, gestureLabels = [];
  let touch = false; // the pointer works a touchscreen (the phone itself, phone-control.js)
  let els = {};
  let started = null; // pc.start() promise
  const log = [];

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  function note(text) {
    log.unshift(`${new Date().toLocaleTimeString()} ${text}`);
    log.length = Math.min(log.length, 4);
    if (els.log) els.log.textContent = log.join("\n");
  }
  function ensureStarted() {
    if (!started) {
      started = desktop.pc.start().catch((err) => {
        started = null;
        throw err;
      });
    }
    return started;
  }
  function setToggle(btn, on, label) {
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
    btn.firstChild.textContent = `${label}: ${on ? "ON" : "OFF"}`;
  }

  // Hand geometry in the picture's real proportions, in palm lengths (as in app.js).
  function geometry(hand, aspect) {
    const p = hand.imageLandmarks.map((q) => ({ x: q.x * aspect, y: q.y }));
    const d = (i, j) => Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y);
    const palm = d(0, 9) || 1e-6;
    return { reach: (i) => d(0, i) / palm };
  }

  // ---------- Hand mouse ----------
  // Double exponential smoothing with a jitter radius (after the DoubleExpFilter in
  // geaxgx/depthai_hand_tracker's mouse example): moves smaller than the radius are damped
  // hard, so a still hand keeps the pointer still; bigger ones pass through.
  function pointerFilter({ smoothing = 0.35, correction = 0.3, prediction = 0.1, jitter = 0.012, maxDeviation = 0.05 } = {}) {
    let count = 0, filtered = null, trend = null, raw = null;
    return {
      reset() {
        count = 0;
      },
      update(pos) {
        let f, t;
        if (count === 0) {
          f = pos;
          t = [0, 0];
        } else if (count === 1) {
          f = [(pos[0] + raw[0]) / 2, (pos[1] + raw[1]) / 2];
          t = [(f[0] - filtered[0]) * correction + trend[0] * (1 - correction), (f[1] - filtered[1]) * correction + trend[1] * (1 - correction)];
        } else {
          const dx = pos[0] - filtered[0], dy = pos[1] - filtered[1];
          const len = Math.hypot(dx, dy);
          const a = len <= jitter ? Math.pow(len / jitter, 1.5) : 1;
          f = [pos[0] * a + filtered[0] * (1 - a), pos[1] * a + filtered[1] * (1 - a)];
          f = [f[0] * (1 - smoothing) + smoothing * (filtered[0] + trend[0]), f[1] * (1 - smoothing) + smoothing * (filtered[1] + trend[1])];
          t = [correction * (f[0] - filtered[0]) + (1 - correction) * trend[0], correction * (f[1] - filtered[1]) + (1 - correction) * trend[1]];
        }
        count = Math.min(count + 1, 2);
        let out = [f[0] + prediction * t[0], f[1] + prediction * t[1]];
        const dev = Math.hypot(out[0] - pos[0], out[1] - pos[1]);
        if (dev > maxDeviation) {
          const k = maxDeviation / dev;
          out = [out[0] * k + pos[0] * (1 - k), out[1] * k + pos[1] * (1 - k)];
        }
        raw = pos;
        filtered = f;
        trend = t;
        return out;
      },
    };
  }

  const TAP_MS = 450; // a curl shorter than this is a click; an index curl held longer drags
  const TOUCH_DRAG = 0.04; // moving this far (of the hand's box) with the index curled swipes (a computer)
  const SWIPE_NOTCHES = 10; // a swipe's wheel notches for a hand movement across the whole box (about a screen)
  // On a touchscreen, sizes are in hand lengths (wrist to middle knuckle): the same close to the
  // camera as further from it. The index curled drags once the hand has moved `far`, or `near`
  // when it's been curled dragMs (curling it for a tap moves the hand a little too). A curl needs
  // more in a hand `tilted` to the camera, and none starts in a `quick` hand or just before or
  // after (calmMs): its fingers blur.
  const TOUCH = { curled: 0.89, tilted: 0.74, straight: 0.945, quick: 4.5, calmMs: 120, near: 0.2, far: 0.45, dragMs: 250 };
  // A flick there swipes the page: the open hand goes up or down, from a standstill or from turning
  // back, by `min` or more (a flick of the wrist turns the hand as well, which counts too). Up,
  // at `fast` hand lengths a second it swipes at once; otherwise when the hand slows again, if
  // that's within wholeMs: to move the pointer it takes longer, and a hand going down may be on
  // its way out of the picture. The same way again counts as soon as the hand has come back; one
  // the other way within oppositeMs is the hand coming back, unless it's much quicker. A pointer's
  // small moves are short too, but slower than `speed` on average and `top` at most. A hand
  // coming into the picture has to stand still once first, also one that left it for a moment in
  // the middle of a flick.
  // Many lift their hand before they flick it down, or drop it before a flick up: that swiped the
  // wrong way first. So a flick slower than `sure` waits, upMs or downMs at most, for one the other
  // way: `turned` times as quick, that's the one meant and this one only led up to it (`led`), or
  // else it's the hand coming back.
  const FLICK = { min: 0.5, speed: 3.8, top: 3.2, fast: 10.5, wholeMs: 195, moving: 1.8, jump: 26, oppositeMs: 700, strokeMs: 120, sure: 8, upMs: 300, downMs: 200, turned: 1.3 };
  const mouse = {
    on: false,
    side: null, // the hand being followed
    lastSeen: 0,
    filter: pointerFilter(),
    // While dragging (a swipe, on a touchscreen): small moves aren't held back (a slow swipe
    // moves the page all the way), and when the hand stops the pointer runs on past it only a
    // little (otherwise up to 5% of the screen: the swipe went on after the hand stopped).
    dragFilter: pointerFilter({ jitter: 0.004, maxDeviation: 0.02 }),
    last: null, // last pointer sent [nx, ny]
    freezeUntil: 0,
    dragging: false,
    swipe: null, // a swipe under way: { y, acc, trail }
    flick: { prev: null, run: null, before: null, wait: null, gap: 33, pointers: [], last: null }, // flicks (touchscreens)
    touch: { length: 0, at: null, since: 0, rested: false, same: false, base: {} }, // the hand, on a touchscreen (touchHand)
    glide: 0, // the swipe's glide once let go (its timer)
    fingers: { index: null, middle: null }, // { base, curled, since, cancelled }
  };

  // A finger's curl, from how far its tip reaches compared with its usual straight reach
  // (learned while it's straight), so it adapts to each hand and camera angle. A quick
  // "click" only bends the finger a little: in recorded clicks the tip came back to 74-84%
  // of its straight reach, so that's what counts as curled.
  function fingerState(f, reach, now) {
    const st = mouse.fingers[f] || (mouse.fingers[f] = { base: reach, curled: false, since: 0, cancelled: false });
    // Follows the straight finger: quickly when it reaches further, slowly when less, so the
    // start of a bend doesn't pull it down with it.
    if (!st.curled) st.base += (reach - st.base) * (reach > st.base ? 0.1 : 0.03);
    st.base = Math.max(st.base, 1.0);
    const wasCurled = st.curled;
    if (!st.curled && reach < 0.84 * st.base) {
      st.curled = true;
      st.since = now;
      st.cancelled = false;
    } else if (st.curled && reach > 0.92 * st.base) {
      st.curled = false;
    }
    return { st, started: !wasCurled && st.curled, ended: wasCurled && !st.curled };
  }

  // A button worked by a recorded hand shape instead of a finger: "curled" while the hand is
  // that shape (as fingerState gives it).
  function shapeState(f, on, now) {
    const st = mouse.fingers[f] || (mouse.fingers[f] = { curled: false, since: 0, cancelled: false });
    const wasCurled = st.curled;
    if (on && !st.curled) {
      st.curled = true;
      st.since = now;
      st.cancelled = false;
    } else if (!on && st.curled) st.curled = false;
    return { st, started: !wasCurled && st.curled, ended: wasCurled && !st.curled };
  }
  // The hand on a touchscreen: a phone's camera sees it close by, often tilted and half open.
  // Its length and speed, where it is (knuckles and fingertips; the index's own tip left out, as
  // that taps), each finger's reach of its usual one, and which fingers are folded in.
  const TIPS = { index: 8, middle: 12, ring: 16, pinky: 20 };
  function touchHand(hand, aspect, now) {
    const t = mouse.touch;
    t.still = hand.held === true && !!t.at; // (lost for a moment: that's where it was, not where it is)
    if (t.still) return t;
    const lm = hand.rawImageLandmarks || hand.imageLandmarks; // (smoothed, it trails a quick hand)
    const d = (i, j) => Math.hypot((lm[i].x - lm[j].x) * aspect, lm[i].y - lm[j].y);
    const mean = (ids, k) => ids.reduce((sum, i) => sum + lm[i][k], 0) / ids.length;
    const palm = d(0, 9) || 1e-6;
    const length = Math.max(palm, 1.3 * d(5, 17), 1e-3); // (tilted, its width still shows its size)
    // MediaPipe's own estimate of the hand in space: how far its front is up (0: at the camera),
    // and, the more it's tilted, its fingers' reach (in the picture they hardly show then).
    const w = hand.worldLandmarks || null;
    const space = w ? (i, j) => Math.hypot(w[i].x - w[j].x, w[i].y - w[j].y, w[i].z - w[j].z) : d;
    const front = (k) => [5, 9, 13, 17, 12, 16, 20].reduce((sum, i) => sum + w[i][k], 0) / 7;
    const facing = Math.min(1, Math.max(0, (palm / length - 0.6) / 0.25));
    t.length = t.length ? t.length + (length - t.length) * (length > t.length ? 0.3 : 0.05) : length;
    const knuckles = [mean([5, 9, 13, 17], "x") * aspect, mean([5, 9, 13, 17], "y")];
    const tips = [mean([12, 16, 20], "x") * aspect, mean([12, 16, 20], "y")];
    if (t.knuckles && now > t.seen) t.speed = Math.hypot(knuckles[0] - t.knuckles[0], knuckles[1] - t.knuckles[1]) / t.length / ((now - t.seen) / 1000);
    Object.assign(t, { at: [lm[9].x, lm[9].y], aspect, knuckles, tips, seen: now, reach: {}, folded: {}, facing, lift: w ? Math.atan2(w[0].y - front("y"), w[0].z - front("z")) : 0 });
    for (const [f, tip] of Object.entries(TIPS)) {
      const shown = [d(0, tip) / palm, space(0, tip) / (space(0, 9) || 1e-6)], st = mouse.fingers[f];
      const base = t.base[f] || shown;
      t.base[f] = base.map((b, k) => Math.max(1, st && st.curled ? b : b + (shown[k] - b) * (shown[k] > b ? 0.1 : 0.03)));
      const [flat, deep] = shown.map((r, k) => r / t.base[f][k]);
      t.reach[f] = facing * flat + (1 - facing) * (w ? 1 - 1.3 * (1 - deep) : flat); // (in space a curl shortens it less)
      t.folded[f] = space(0, tip) < space(0, tip - 2);
    }
    return t;
  }

  // A finger's curl there: shorter than its usual reach by more than the other fingers are. (A
  // hand tilted to the camera, or half open, shortens them all: judged on its own, a finger
  // stayed "curled" then, and with two the pointer stood still until the hand was taken away.)
  // Folded in, it's curled whatever the others do. A quick hand's fingers blur: no curl starts then.
  function touchFinger(f, t, now) {
    const st = mouse.fingers[f] || (mouse.fingers[f] = { curled: false, since: 0, cancelled: false });
    const others = Object.keys(TIPS).filter((o) => o !== f).map((o) => t.reach[o]).sort((a, b) => a - b)[1];
    const reach = t.reach[f] / Math.min(1, Math.max(0.5, others));
    const wasCurled = st.curled;
    const quick = t.speed > TOUCH.quick;
    if (quick) t.quickAt = now;
    const calm = !quick && !(now - t.quickAt < TOUCH.calmMs);
    if (st.curled && quick && !t.folded[f] && now - st.since <= TOUCH.calmMs) {
      st.cancelled = true; // the start of a quick movement, not a curl
      st.curled = false;
    } else if (!st.curled && (t.folded[f] || (calm && reach < TOUCH.tilted + (TOUCH.curled - TOUCH.tilted) * t.facing ** 4))) {
      st.curled = true;
      st.since = now;
      st.cancelled = false;
      st.looks = 0;
    } else if (st.curled && !t.folded[f] && reach > TOUCH.straight) {
      st.curled = false;
      if (st.looks < 2 && mouse.flick.gap < 80) st.cancelled = true; // (seen once: a misreading, no tap)
    }
    if (st.curled) st.looks++;
    return { st, started: !wasCurled && st.curled, ended: wasCurled && !st.curled };
  }

  // Which recorded shapes work the hand mouse (those still recorded): { left, right, hold }.
  let mouseGestures = {};
  function mouseMap() {
    const own = global.CustomGestures ? global.CustomGestures.shapeNames() : [];
    const m = {};
    for (const k of ["left", "right", "hold"]) if (mouseGestures[k] && own.includes(mouseGestures[k])) m[k] = mouseGestures[k];
    return m;
  }

  function mouseStatus(noteText) {
    const s = { mouseOn: mouse.on, hand: mouse.on ? mouse.side : null, dragging: mouse.dragging, note: noteText };
    desktop.pc.status(s);
    if (els.mouseStatus) els.mouseStatus.textContent = noteText;
  }

  function pickHand(hands, now) {
    const want = els.mouseHand.value;
    // On a touchscreen the hand being followed is the one where it was a moment ago, also while
    // it's taken for the other hand (the pointer stood still for as long as it was).
    const t = mouse.touch;
    t.same = false;
    if (touch && mouse.side && t.at && now - mouse.lastSeen < 600) {
      const off = (h) => Math.hypot((h.imageLandmarks[9].x - t.at[0]) * t.aspect, h.imageLandmarks[9].y - t.at[1]) / t.length;
      const reach = Math.min(3, 1.2 + (12 * (now - mouse.lastSeen)) / 1000);
      const known = (h) => want === "either" || h.handedness === want || now - t.since > 1000;
      const near = hands.filter((h) => off(h) < reach && known(h)).sort((a, b) => !!a.held - !!b.held || off(a) - off(b))[0];
      if (near) {
        t.same = true;
        return near;
      }
    }
    const candidates = hands.filter((h) => want === "either" || h.handedness === want);
    if (!candidates.length) return null;
    if (want === "either") {
      const same = candidates.find((h) => h.handedness === mouse.side);
      if (same) return same;
      if (mouse.side && now - mouse.lastSeen < 500) return null; // the followed hand blinked out
    }
    return candidates[0];
  }

  function updateMouse(hands, gestureOf, mirrored, aspect, now) {
    if (touch) flickWait(now);
    const hand = pickHand(hands, now);
    if (!hand) {
      if (mouse.side && now - mouse.lastSeen > 600) {
        if (mouse.dragging) release();
        stopSwipe();
        mouse.flick.run = mouse.flick.prev = null;
        mouse.side = null;
        mouse.filter.reset();
        mouse.fingers = {};
        mouseStatus(`Hand mouse on: show your ${els.mouseHand.value === "either" ? "" : els.mouseHand.value.toLowerCase() + " "}hand to the camera`);
      }
      return;
    }
    if (mouse.side !== hand.handedness && !mouse.touch.same) {
      mouse.side = hand.handedness;
      mouse.filter.reset();
      mouse.fingers = {};
      mouse.touch = { length: 0, at: null, since: now, rested: false, same: false, base: {} };
      mouse.flick.run = mouse.flick.prev = null;
    }
    mouse.lastSeen = now;
    const g = geometry(hand, aspect);
    const own = touch ? touchHand(hand, aspect, now) : null;
    const fingerIndex = touch ? touchFinger("index", own, now) : fingerState("index", g.reach(8), now);
    const fingerMiddle = touch ? touchFinger("middle", own, now) : fingerState("middle", g.reach(12), now);
    // The left button (click, tap), the right (right click, long press) and holding still: the
    // index and middle fingers, or recorded hand shapes instead.
    const map = mouseMap();
    const shapeNow = map.left || map.right || map.hold ? gestureOf(hand).label : null;
    const index = map.left ? shapeState("ownLeft", shapeNow === map.left, now) : fingerIndex;
    const middle = map.right ? shapeState("ownRight", shapeNow === map.right, now) : fingerMiddle;
    // Both fingers curled (or a fist): hold the pointer still, no clicks.
    const bothCurled = fingerIndex.st.curled && fingerMiddle.st.curled;
    // (a recorded shape that works a button isn't holding still, whatever its fingers do)
    const clutch = map.hold ? shapeNow === map.hold : bothCurled && !(shapeNow && (shapeNow === map.left || shapeNow === map.right));
    if (clutch) {
      index.st.cancelled = true;
      middle.st.cancelled = true;
      stopSwipe();
    } else if (bothCurled) {
      // (a fist, while a recorded shape holds still: the fingers' own clicks don't count)
      if (!map.left) fingerIndex.st.cancelled = true;
      if (!map.right) fingerMiddle.st.cancelled = true;
    }

    // The pointer follows the palm's centre (it hardly moves when a finger curls), within a
    // box in the middle of the picture, mapped to the whole screen. On a touchscreen the box
    // goes with your hand: pushed past an edge it slides along, and with a fist it moves
    // with the hand (the pointer stays), so every part of the screen is in reach from
    // wherever your hand is in the picture.
    const lm = hand.imageLandmarks;
    const cx = [0, 5, 9, 13, 17].reduce((s, i) => s + lm[i].x, 0) / 5;
    const cy = [0, 5, 9, 13, 17].reduce((s, i) => s + lm[i].y, 0) / 5;
    const x = mirrored ? 1 - cx : cx; // move your hand right, the pointer goes right
    const span = Number(els.mouseReach.value) || 0.55;
    const clamp = (v) => Math.min(1, Math.max(0, v));
    if (!mouse.box || mouse.box.span !== span) mouse.box = { x: 0.5 - span / 2, y: 0.45 - span / 2, span };
    if (touch && clutch && mouse.last) {
      mouse.box.x = x - mouse.last[0] * span;
      mouse.box.y = cy - mouse.last[1] * span;
    } else if (touch) {
      mouse.box.x = Math.min(Math.max(mouse.box.x, x - span), x);
      mouse.box.y = Math.min(Math.max(mouse.box.y, cy - span), cy);
    }
    const nx = clamp((x - mouse.box.x) / span);
    const ny = clamp((cy - mouse.box.y) / span);

    if (index.started || middle.started) mouse.freezeUntil = Infinity; // clicks land where the pointer was
    if (index.started) {
      index.st.at = [x, cy];
      stopGlide();
    }
    // Left: a quick curl clicks. Moved straight away with the finger curled, it swipes: on a
    // touchscreen a drag (the finger's own swipe); on a computer the wheel scrolls what's under
    // the pointer as the hand moves, and glides on when let go while moving. Held still a
    // moment first (a computer), it drags: the button down until the finger straightens. (On a
    // touchscreen a press held still is a long press, so there a curl is a tap however long.)
    const far = !index.st.at ? 0 : touch ? Math.hypot((x - index.st.at[0]) * aspect, cy - index.st.at[1]) / own.length : Math.hypot(x - index.st.at[0], cy - index.st.at[1]) / span;
    const moved = touch ? far > TOUCH.far || (far > TOUCH.near && now - index.st.since > TOUCH.dragMs) : far > TOUCH_DRAG;
    if (index.st.curled && !index.st.cancelled && !mouse.dragging && !mouse.swipe) {
      if (!touch && moved) {
        mouse.swipe = { y: cy, acc: 0, trail: [[now, cy]] };
        mouse.freezeUntil = 0;
      } else if (touch ? moved : now - index.st.since > TAP_MS) {
        mouse.dragging = true;
        mouse.freezeUntil = 0;
        mouse.dragFilter.reset();
        desktop.pc.button("left", "down").catch((err) => note(errText(err)));
      }
    }
    if (mouse.swipe) swipeMove(cy, span, now);
    if (touch) flickCheck(own, now, ![index, middle].some((b) => b.st.curled && now - b.st.since > TOUCH.calmMs) && !mouse.dragging);
    if (index.ended) {
      if (mouse.dragging) release();
      else if (mouse.swipe) swipeEnd(span, now);
      else if (!index.st.cancelled && (touch || now - index.st.since <= TAP_MS)) desktop.pc.button("left", "click").catch((err) => note(errText(err)));
      mouse.freezeUntil = now + 150;
    }
    if (middle.ended) {
      if (!middle.st.cancelled && now - middle.st.since <= TAP_MS * 1.4) desktop.pc.button("right", "click").catch((err) => note(errText(err)));
      mouse.freezeUntil = now + 150;
    }
    if (!index.st.curled && !middle.st.curled && mouse.freezeUntil === Infinity) mouse.freezeUntil = now + 150;

    if (clutch || now < mouse.freezeUntil) {
      mouse.filter.reset(); // pick up from wherever the hand is when it moves again
    } else {
      const [fx, fy] = (mouse.dragging ? mouse.dragFilter : mouse.filter).update([nx, ny]);
      const p = [clamp(fx), clamp(fy)];
      if (!mouse.last || Math.hypot(p[0] - mouse.last[0], p[1] - mouse.last[1]) > 0.0005) {
        mouse.last = p;
        desktop.pc.pointer(p[0], p[1], els.mouseScreen.value);
        if (touch) {
          const ps = mouse.flick.pointers;
          ps.push([now, p[0], p[1]]);
          while (ps.length > 2 && now - ps[0][0] > 600) ps.shift();
        }
      }
    }
    const flicked = mouse.flick.last && now - mouse.flick.last.at < 700 ? `flicked ${mouse.flick.last.dir} with` : "";
    const state = clutch ? "holding still" : mouse.dragging ? "dragging" : mouse.swipe ? "scrolling with" : flicked || "following";
    mouseStatus(`Hand mouse on: ${state} your ${mouse.side.toLowerCase()} hand`);
  }

  function release() {
    mouse.dragging = false;
    desktop.pc.button("left", "up").catch((err) => note(errText(err)));
  }

  // A swipe on a computer: the hand's movement up and down, as wheel notches (whole ones, the
  // rest kept for the next), the page moving with the hand (up scrolls down, as on a phone).
  const wheel = (n) => desktop.pc.wheel(n).catch((err) => note(errText(err)));
  function swipeMove(cy, span, now) {
    const s = mouse.swipe;
    s.acc += ((cy - s.y) / span) * SWIPE_NOTCHES;
    s.y = cy;
    s.trail.push([now, cy]);
    while (s.trail.length > 2 && now - s.trail[0][0] > 150) s.trail.shift();
    const n = Math.trunc(s.acc);
    if (n) {
      s.acc -= n;
      wheel(n);
    }
  }
  // Let go while moving, it glides on and slows down (the hand's speed over its last moment).
  function swipeEnd(span, now) {
    const s = mouse.swipe;
    mouse.swipe = null;
    const [t0, y0] = s.trail[0];
    let v = now > t0 ? (((s.y - y0) / span) * SWIPE_NOTCHES) / (now - t0) : 0; // notches a millisecond
    if (Math.abs(v) < 0.012) return;
    let acc = s.acc, last = performance.now();
    stopGlide();
    mouse.glide = setInterval(() => {
      const t = performance.now(), ms = t - last;
      last = t;
      acc += v * ms;
      v *= Math.pow(0.996, ms);
      const n = Math.trunc(acc);
      if (n) {
        acc -= n;
        wheel(n);
      }
      if (Math.abs(v) < 0.004) stopGlide();
    }, 30);
  }
  // Flicks (a touchscreen's): the hand's runs up and down, each from where it stood or turned.
  function flickCheck(h, now, open) {
    const f = mouse.flick;
    if (!open || !desktop.pc.swipe) {
      f.run = f.prev = null;
      return;
    }
    if (h.still) return;
    const s = { t: now, x: (h.knuckles[0] + h.tips[0]) / 2, y: (h.knuckles[1] + h.tips[1]) / 2, knuckles: h.knuckles[1], tips: h.tips[1], lift: h.lift };
    const prev = f.prev;
    f.prev = s;
    if (!prev) return;
    const ms = now - prev.t;
    f.gap += (Math.min(ms, 200) - f.gap) * 0.1; // (the usual time between two looks)
    const v = (s.v = (s.y - prev.y) / h.length / (ms / 1000));
    if (!(ms > 0) || ms > Math.max(120, 2.2 * f.gap) || Math.abs(v) > FLICK.jump) {
      if (f.run) h.rested = false; // (lost in the middle of a movement, out of the picture say: it'll be coming back)
      f.run = null; // (seen again after a while, or somewhere else at once: not a movement)
      return;
    }
    let run = f.run;
    if (run && (Math.sign(v) !== run.dir || Math.abs(v) < Math.max(FLICK.moving, 0.2 * run.top))) {
      if (!run.done) flickEnd(run, run.last, h, now);
      if (Math.abs(run.last.y - run.from.y) > 0.25 * h.length) f.before = { dir: run.dir, top: run.top, t: run.last.t };
      run = f.run = null;
    }
    if (!run) {
      if (Math.abs(v) >= FLICK.moving) run = f.run = { from: prev, dir: Math.sign(v), top: 0, last: s, done: !h.rested };
      else {
        h.rested = true;
        return;
      }
    }
    if (Math.abs(v) < 0.4 * run.top && !run.done) flickEnd(run, s, h, now);
    run.top = Math.max(run.top, Math.abs(v));
    run.last = s;
    // (quicker than the hand came the other way just before)
    const b = f.before;
    run.led = !!b && b.dir !== run.dir && run.from.t - b.t < FLICK.upMs && run.top >= FLICK.turned * b.top;
    if (!run.done && (run.dir < 0 || run.led) && Math.abs(v) >= FLICK.fast) flick(run, s, h, now);
  }
  // At each look, also those without the hand. A flick that was led up to counts when the hand left
  // the picture in the middle of it; one that waits is swiped when nothing quicker has come after it.
  function flickWait(now) {
    const f = mouse.flick, w = f.wait, run = f.run && !f.run.done ? f.run : null;
    if (run && run.led && now - run.last.t > Math.max(120, 2.2 * f.gap)) {
      flick(run, run.last, mouse.touch, now);
      run.done = true;
      f.wait = null;
    } else if (w) {
      const back = run && run.dir !== w.sign;
      if (back ? (run.led || Math.abs(run.last.v) >= 0.8 * run.top) && now < w.until + FLICK.wholeMs : now < w.until) return;
      f.wait = null;
      if (now < w.until + 1000) flickGo(w); // (not after a pause)
    }
  }
  function flickGo({ dir, at, top, stroke }) {
    mouse.flick.last = { dir, at, top };
    desktop.pc.swipe(...stroke, FLICK.strokeMs).catch((err) => note(errText(err)));
  }
  // A run that slowed or turned: a flick if it was short.
  function flickEnd(run, to, h, now) {
    if (to.t - run.from.t <= FLICK.wholeMs + mouse.flick.gap) flick(run, to, h, now);
    run.done = true;
  }
  function flick(run, to, h, now) {
    const f = mouse.flick;
    const dy = to.y - run.from.y, dx = to.x - run.from.x;
    const knuckles = to.knuckles - run.from.knuckles, tips = to.tips - run.from.tips;
    const turned = Math.atan2(Math.sin(to.lift - run.from.lift), Math.cos(to.lift - run.from.lift)) * -run.dir;
    const went = Math.abs(dy) / h.length + Math.min(0.5, Math.max(0, turned));
    const speed = went / (Math.max(f.gap, to.t - run.from.t - f.gap) / 1000);
    const top = Math.max(run.top, Math.abs(to.v));
    if (went < FLICK.min || Math.abs(dy) / h.length < 0.3 || speed < FLICK.speed || top < FLICK.top) return;
    if (Math.abs(dx) > 0.75 * Math.abs(dy)) return; // (sideways)
    if (knuckles / tips < 0.25) return; // only the fingers moved: a hand closing or opening
    const dir = dy < 0 ? "up" : "down";
    run.done = true;
    const last = f.wait || f.last;
    if (last && last.dir !== dir && run.from.t - last.at < FLICK.oppositeMs && top < FLICK.turned * last.top) return; // the hand coming back
    for (const st of Object.values(mouse.fingers)) if (st) st.cancelled = true; // (no tap from it)
    // From where the pointer was before it: most of the screen, further the quicker it was, and
    // away from the screen's edges (Android's own swipes start there).
    const before = f.pointers.filter((p) => p[0] <= run.from.t).pop() || f.pointers[0] || [now, ...(mouse.last || [0.5, 0.5])];
    const len = Math.min(0.65, Math.max(0.45, 0.45 + 0.025 * (speed - 4)));
    let a = dir === "up" ? before[2] + len / 2 : before[2] - len / 2;
    let b = dir === "up" ? a - len : a + len;
    const shift = Math.max(0.15 - Math.min(a, b), 0) - Math.max(Math.max(a, b) - 0.85, 0);
    a += shift;
    b += shift;
    const sx = Math.min(0.9, Math.max(0.1, before[1]));
    const swipe = { dir, sign: run.dir, at: now, top, stroke: [sx, a, sx, b] };
    if (f.wait && !run.led) flickGo(f.wait);
    f.wait = null; // (or it only led up to this one)
    if (run.led || top >= FLICK.sure) flickGo(swipe);
    else f.wait = { ...swipe, until: now + (dir === "up" ? FLICK.upMs : FLICK.downMs) };
  }
  function stopGlide() {
    clearInterval(mouse.glide);
    mouse.glide = 0;
  }
  function stopSwipe() {
    mouse.swipe = null;
    stopGlide();
  }

  function setMouse(on) {
    if (on === mouse.on) return;
    if (on) {
      ensureStarted()
        .then(() => {
          mouse.on = true;
          mouse.side = null;
          mouse.filter.reset();
          setToggle(els.mouseToggle, true, "Hand mouse");
          mouseStatus("Hand mouse on: show your hand to the camera");
          note("Hand mouse on");
        })
        .catch((err) => {
          note(`Hand mouse: ${errText(err)}`);
          mouseStatus(errText(err));
        });
      return;
    }
    if (mouse.dragging) release();
    stopSwipe();
    mouse.on = false;
    mouse.side = null;
    setToggle(els.mouseToggle, false, "Hand mouse");
    mouseStatus("Hand mouse off");
    note("Hand mouse off");
  }

  // ---------- Gesture actions ----------
  let rules = [];
  let actionsOn = false;
  const allow = { keyboard: true, mouse: true, web: true };
  const ruleState = new WeakMap(); // rule -> { present, since, missing, triggered, lastFire, hand }

  function saveRules() {
    setPref("gestureActions", { on: actionsOn, allow, rules });
  }

  async function run(rule, phase, hand) {
    const [label, category] = ACTIONS[rule.action] || [];
    if (!label || !allow[category]) return;
    const who = `${rule.gesture}${hand ? ` (${hand.handedness.toLowerCase()})` : ""}`;
    // A mouse action's "with keys" (shift, ctrl+shift...): held down around the click or scroll,
    // and for "Hold left button" while it's held.
    const mods = category === "mouse" && rule.mods ? String(rule.mods).trim() : "";
    try {
      await ensureStarted();
      if (mods && rule.action !== "hold" && phase !== "leave") {
        await desktop.pc.key(mods, "down");
        try {
          if (rule.action === "scrollUp" || rule.action === "scrollDown") await desktop.pc.wheel(rule.action === "scrollUp" ? 1 : -1);
          else await desktop.pc.button(rule.action === "right" ? "right" : rule.action === "middle" ? "middle" : "left", rule.action === "double" ? "double" : "click");
        } finally {
          await desktop.pc.key(mods, "up");
        }
        if (rule.trigger !== "continuous") note(`${who} → ${mods} + ${label}`);
        return;
      }
      switch (rule.action) {
        case "keys":
          // Start and end: keys held down while the gesture lasts.
          await desktop.pc.key(rule.value, rule.trigger === "enter_leave" ? (phase === "leave" ? "up" : "down") : "tap");
          break;
        case "text":
          if (phase !== "leave") await desktop.pc.text(rule.value);
          break;
        case "hold":
          if (phase === "leave") {
            try {
              await desktop.pc.button("left", "up");
            } finally {
              if (mods) await desktop.pc.key(mods, "up");
            }
          } else {
            if (mods) await desktop.pc.key(mods, "down");
            await desktop.pc.button("left", "down");
          }
          break;
        case "scrollUp":
        case "scrollDown":
          if (phase !== "leave") await desktop.pc.wheel(rule.action === "scrollUp" ? 1 : -1);
          break;
        case "web": {
          const body = { gesture: rule.gesture, hand: hand ? hand.handedness : null, phase, time: new Date().toISOString() };
          const res = await desktop.pc.web({ url: rule.value, method: rule.method || "GET", body });
          if (rule.trigger !== "continuous") note(`${who} → ${rule.method || "GET"} ${rule.value}: ${res.status}`);
          return;
        }
        default:
          if (phase !== "leave") await desktop.pc.button(rule.action === "right" ? "right" : rule.action === "middle" ? "middle" : "left", rule.action === "double" ? "double" : "click");
      }
      if (rule.trigger !== "continuous") note(`${who} → ${label}${rule.value && category === "keyboard" ? ` ${rule.value}` : ""}${phase === "leave" ? " (end)" : ""}`);
    } catch (err) {
      note(`${who}: ${errText(err)}`);
    }
  }

  function updateActions(hands, gestureOf, now) {
    for (const rule of rules) {
      if (!rule.enabled) continue;
      let st = ruleState.get(rule);
      if (!st) ruleState.set(rule, (st = { present: false, since: 0, missing: 0, triggered: false, lastFire: 0, hand: null }));
      const hand = hands.find((h) => gestureOf(h).label === rule.gesture && (rule.hand === "any" || h.handedness === rule.hand));
      if (hand) {
        st.missing = 0;
        st.hand = hand;
        if (!st.present) {
          st.present = true;
          st.since = now;
        }
        const moved = global.CustomGestures && global.CustomGestures.isMovement(rule.gesture);
        const holdMs = moved ? 0 : Math.max(0, Number(rule.hold) || 0) * 1000;
        if (!st.triggered && now - st.since >= holdMs) {
          st.triggered = true;
          st.lastFire = now;
          run(rule, "enter", hand);
        } else if (st.triggered && rule.trigger === "continuous") {
          run(rule, "repeat", hand);
        } else if (st.triggered && rule.trigger === "periodic" && now - st.lastFire >= Math.max(0.05, Number(rule.every) || 0.5) * 1000) {
          st.lastFire = now;
          run(rule, "repeat", hand);
        }
      } else if (st.present && ++st.missing > MAX_MISSING_FRAMES) {
        const needsEnd = st.triggered && (rule.trigger === "enter_leave" || rule.action === "hold");
        st.present = false;
        st.triggered = false;
        if (needsEnd) run(rule, "leave", st.hand);
      }
    }
  }

  // Ends every held gesture (keys and buttons held down are let go).
  function endAll() {
    for (const rule of rules) {
      const st = ruleState.get(rule);
      if (st && st.present && st.triggered && (rule.trigger === "enter_leave" || rule.action === "hold")) run(rule, "leave", st.hand);
      ruleState.delete(rule);
    }
  }

  // The built-in gestures and the recorded ones; and a rule's own, if it's no longer recorded.
  const allGestures = () => [...gestureLabels, ...(global.CustomGestures ? global.CustomGestures.names() : [])];
  const gestureChoices = (current) => {
    const all = allGestures();
    return current && !all.includes(current) ? [...all, current] : all;
  };

  function renderRules() {
    const list = els.list;
    list.innerHTML = "";
    if (!rules.length) {
      list.innerHTML = '<div class="note">No actions yet. Add one, pick a gesture and what it does.</div>';
      return;
    }
    rules.forEach((rule, i) => {
      const row = document.createElement("div");
      row.className = "action-row";
      const opt = (values, current) => values.map(([v, l]) => `<option value="${v}"${v === current ? " selected" : ""}>${l}</option>`).join("");
      const [, , valueHint] = ACTIONS[rule.action] || [];
      const esc = (v) => String(v === undefined || v === null ? "" : v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
      row.innerHTML = `
        <label title="On or off"><input type="checkbox" data-f="enabled"${rule.enabled ? " checked" : ""} /></label>
        <select data-f="gesture" title="Gesture">${opt(gestureChoices(rule.gesture).map((g) => [esc(g), esc(g === rule.gesture && !allGestures().includes(g) ? `${g} (not recorded)` : g)]), esc(rule.gesture))}</select>
        <select data-f="hand" title="Which hand">${opt([["any", "either hand"], ["Right", "right hand"], ["Left", "left hand"]], rule.hand)}</select>
        <select data-f="action" title="What it does">${opt(Object.entries(ACTIONS).map(([k, [l]]) => [k, l]), rule.action)}</select>
        ${rule.action === "web" ? `<select data-f="method" title="Request method">${opt([["GET", "GET"], ["POST", "POST"], ["PUT", "PUT"]], rule.method || "GET")}</select>` : ""}
        ${valueHint ? `<input type="text" data-f="value" placeholder="${valueHint}" value="${esc(rule.value)}" spellcheck="false" autocomplete="off" />` : ""}
        ${(ACTIONS[rule.action] || [])[1] === "mouse" ? `<input type="text" data-f="mods" class="mods" placeholder="with keys, e.g. shift" title="Keys held down with it, e.g. shift, ctrl or ctrl+shift (leave empty for none)" value="${esc(rule.mods)}" spellcheck="false" autocomplete="off" />` : ""}
        <select data-f="trigger" title="When">${opt(Object.entries(TRIGGERS), rule.trigger)}</select>
        <label title="How long the gesture must be held first (seconds)">after <input type="number" data-f="hold" min="0" max="10" step="0.1" value="${esc(rule.hold)}" /> s</label>
        ${rule.trigger === "periodic" ? `<label title="How often while held (seconds)">every <input type="number" data-f="every" min="0.05" max="60" step="0.05" value="${esc(rule.every)}" /> s</label>` : ""}
        <button data-remove title="Remove this action">✕</button>`;
      row.addEventListener("change", (e) => {
        const f = e.target.dataset.f;
        if (!f) return;
        const before = ruleState.get(rule);
        if (before && before.present && before.triggered && (rule.trigger === "enter_leave" || rule.action === "hold")) run(rule, "leave", before.hand);
        ruleState.delete(rule);
        rule[f] = e.target.type === "checkbox" ? e.target.checked : e.target.type === "number" ? Number(e.target.value) : e.target.value;
        saveRules();
        if (f === "action" || f === "trigger") renderRules();
      });
      row.querySelector("[data-remove]").addEventListener("click", () => {
        const st = ruleState.get(rule);
        if (st && st.present && st.triggered && (rule.trigger === "enter_leave" || rule.action === "hold")) run(rule, "leave", st.hand);
        rules.splice(i, 1);
        saveRules();
        renderRules();
      });
      list.appendChild(row);
    });
  }

  function applyActionsToggle() {
    setToggle(els.actionsToggle, actionsOn, "Gesture actions");
    for (const k of Object.keys(allow)) els[`allow_${k}`].checked = allow[k];
  }

  // ---------- setup ----------
  function init(opts) {
    desktop = opts.desktop;
    prefs = opts.prefs;
    setPref = opts.setPref;
    gestureLabels = opts.gestureLabels;
    touch = opts.touch === true;
    const card = $("pcCard");
    if (!desktop || !desktop.pc || !card) return false;
    card.hidden = false;
    els = {
      mouseToggle: $("mouseToggle"), mouseHand: $("mouseHand"), mouseScreen: $("mouseScreen"), mouseReach: $("mouseReach"),
      mouseStatus: $("mouseStatus"), keyboardToggle: $("keyboardToggle"), actionsToggle: $("actionsToggle"),
      allow_keyboard: $("allowKeys"), allow_mouse: $("allowMouse"), allow_web: $("allowWeb"),
      list: $("actionList"), log: $("actionLog"), add: $("addAction"),
    };
    const saved = prefs.handMouse || {};
    // A Mac: iPhone Mirroring's window can be the screen (its iPhone, worked from the Mac).
    if (desktop.pc.platform === "darwin" && !els.mouseScreen.querySelector('option[value="mirroring"]')) {
      els.mouseScreen.insertAdjacentHTML("beforeend", '<option value="mirroring">iPhone Mirroring window</option>');
    }
    if (saved.hand) els.mouseHand.value = saved.hand;
    if (saved.screen && els.mouseScreen.querySelector(`option[value="${saved.screen}"]`)) els.mouseScreen.value = saved.screen;
    if (saved.reach) els.mouseReach.value = saved.reach;
    mouseGestures = saved.gestures && typeof saved.gestures === "object" ? { ...saved.gestures } : {};
    const saveMouse = () => setPref("handMouse", { ...(prefs.handMouse || {}), hand: els.mouseHand.value, screen: els.mouseScreen.value, reach: els.mouseReach.value, gestures: { ...mouseGestures }, ...deviceChoice() });
    for (const el of [els.mouseHand, els.mouseScreen, els.mouseReach]) el.addEventListener("change", saveMouse);
    for (const [k, id] of [["left", "mouseLeftWith"], ["right", "mouseRightWith"], ["hold", "mouseHoldWith"]]) {
      const sel = $(id);
      if (!sel) continue;
      els[`with_${k}`] = sel;
      sel.addEventListener("change", () => {
        if (sel.value) mouseGestures[k] = sel.value;
        else delete mouseGestures[k];
        if (mouse.dragging) release();
        mouse.fingers = {};
        saveMouse();
      });
    }
    showMouseGestures();
    setupDevice(saved, saveMouse);
    els.mouseToggle.addEventListener("click", () => setMouse(!mouse.on));
    desktop.pc.onToggleMouse(() => setMouse(!mouse.on));

    let keyboardShown = false;
    const showKeyboard = (shown) => {
      keyboardShown = shown;
      setToggle(els.keyboardToggle, shown, "Floating keyboard");
    };
    els.keyboardToggle.addEventListener("click", () => {
      desktop.pc.setKeyboard(!keyboardShown).catch((err) => note(errText(err)));
      if (!keyboardShown) ensureStarted().catch((err) => note(`Keyboard: ${errText(err)}`));
    });
    desktop.pc.onKeyboard((shown) => {
      showKeyboard(shown);
      if (shown) setTimeout(() => mouseStatus(mouse.on ? (els.mouseStatus.textContent || "Hand mouse on") : "Hand mouse off"), 500);
    });

    const saved2 = prefs.gestureActions || {};
    rules = Array.isArray(saved2.rules) ? saved2.rules.filter((r) => r && ACTIONS[r.action]) : EXAMPLES.map((r) => ({ ...r }));
    actionsOn = saved2.on === true;
    Object.assign(allow, saved2.allow || {});
    els.actionsToggle.addEventListener("click", () => {
      actionsOn = !actionsOn;
      if (!actionsOn) endAll();
      else ensureStarted().catch((err) => note(`Gesture actions: ${errText(err)}`));
      saveRules();
      applyActionsToggle();
    });
    for (const k of Object.keys(allow)) {
      els[`allow_${k}`].addEventListener("change", (e) => {
        if (!e.target.checked) endAll();
        allow[k] = e.target.checked;
        saveRules();
      });
    }
    els.add.addEventListener("click", () => {
      rules.push({ enabled: true, gesture: gestureLabels[0], hand: "any", action: "keys", value: "", method: "GET", trigger: "enter", hold: 0.3, every: 0.5 });
      saveRules();
      renderRules();
    });
    applyActionsToggle();
    renderRules();
    setToggle(els.mouseToggle, false, "Hand mouse");
    showKeyboard(false);
    return true;
  }

  // ---------- an iPhone or iPad instead of this computer ----------
  // The computer apps and the Android app can be a Bluetooth mouse and keyboard for one (its
  // pointer needs AssistiveTouch on); a Mac can't, but its iPhone Mirroring window can be the
  // hand mouse's screen.
  const deviceEls = {};
  function deviceChoice() {
    if (!deviceEls.target) return {};
    return { target: deviceEls.target.value, deviceScreen: deviceEls.screen.value, deviceSpeed: deviceEls.speed.value };
  }
  function setupDevice(saved, saveMouse) {
    const pc = desktop.pc;
    const row = $("deviceRow");
    if (!row) return;
    Object.assign(deviceEls, { target: $("pcTarget"), screen: $("deviceScreen"), speed: $("deviceSpeed"), options: $("deviceOptions"), note: $("deviceNote"), visible: $("deviceVisible") });
    if (pc.platform === "darwin") {
      row.hidden = false;
      $("pcTargetLabel").hidden = true;
      const open = $("openMirroring");
      open.hidden = false;
      open.addEventListener("click", () => pc.openMirroring().catch((err) => note(errText(err))));
      deviceEls.note.hidden = false;
      deviceEls.note.textContent = "Your iPhone, worked from this Mac: open iPhone Mirroring (macOS 15 or later, with iOS 18), then choose Screen → iPhone Mirroring window. Your hand then moves the pointer over the iPhone in its window; a click is a tap.";
      return;
    }
    if (!pc.setTarget) return;
    row.hidden = false;
    if (pc.platform === "android") deviceEls.target.querySelector('option[value="computer"]').textContent = "the paired PC";
    deviceEls.target.value = saved.target === "device" ? "device" : "computer";
    if (saved.deviceScreen) deviceEls.screen.value = saved.deviceScreen;
    deviceEls.speed.value = saved.deviceSpeed || "1";
    if (!deviceEls.speed.value) deviceEls.speed.value = "1";
    const apply = () => {
      if (mouse.dragging) release();
      stopSwipe();
      endAll();
      started = null; // the next action starts what it now works
      const device = deviceEls.target.value === "device";
      deviceEls.options.hidden = !device;
      els.mouseScreen.parentElement.hidden = device;
      saveMouse();
      pc.setTarget({ target: deviceEls.target.value, screen: deviceEls.screen.value, speed: Number(deviceEls.speed.value) || 1 })
        .then(showDevice)
        .catch((err) => showDevice({ target: deviceEls.target.value, state: "error", message: errText(err) }));
    };
    for (const el of [deviceEls.target, deviceEls.screen, deviceEls.speed]) el.addEventListener("change", apply);
    if (pc.platform === "android" && pc.deviceVisible) {
      deviceEls.visible.hidden = false;
      deviceEls.visible.addEventListener("click", () => pc.deviceVisible().catch((err) => note(errText(err))));
    }
    pc.onTargetStatus(showDevice);
    apply();
  }
  function showDevice(s) {
    const n = deviceEls.note;
    if (!n) return;
    const device = s && s.target === "device";
    n.hidden = !device;
    if (!device) return;
    const where = desktop.pc.platform === "android" ? "this phone" : "this computer";
    const name = desktop.pc.platform === "android" ? "this phone's name" : "\u201cHand Tracker\u201d (or this computer's name)";
    n.textContent = {
      starting: "Starting Bluetooth…",
      waiting: `Waiting for your iPhone or iPad. On it: Settings → Bluetooth, tap ${name} under Other Devices (the first time; after that it connects by itself), and turn on Settings → Accessibility → Touch → AssistiveTouch for the pointer.`,
      connected: `Connected to ${s.device || "your device"}: the hand mouse, gesture actions${desktop.pc.platform === "android" ? "" : " and the floating keyboard"} work it now (a click is a tap; the right button opens AssistiveTouch's menu). Its keys for gesture actions include homescreen, search, onscreenkeyboard, cmd+space.`,
      error: `Can't be its Bluetooth mouse: ${s.message || "Bluetooth didn't start."}`,
      off: `Bluetooth is off on ${where}.`,
    }[s.state] || "";
  }

  // The hand mouse's choices of recorded shapes (shown once there's one recorded).
  function showMouseGestures() {
    const row = $("mouseGestureRow");
    const shapes = global.CustomGestures ? global.CustomGestures.shapeNames() : [];
    if (row) row.hidden = !shapes.length;
    const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const builtIn = { left: "index finger curl", right: "middle finger curl", hold: "both curled (fist)" };
    for (const k of ["left", "right", "hold"]) {
      const sel = els[`with_${k}`];
      if (!sel) continue;
      const current = shapes.includes(mouseGestures[k]) ? mouseGestures[k] : "";
      sel.innerHTML = [`<option value="">${builtIn[k]}</option>`, ...shapes.map((n) => `<option value="${esc(n)}"${n === current ? " selected" : ""}>${esc(n)}</option>`)].join("");
    }
  }
  function gesturesChanged() {
    if (!els.list) return; // (no hand mouse here: Remote Recording's Android app, say)
    renderRules();
    showMouseGestures();
  }

  let wasRecording = false;
  function update(hands, gestureOf, mirrored, aspect) {
    if (!desktop || !desktop.pc) return;
    // Recording a gesture: nothing happens meanwhile (a button held down is let go).
    const recordingNow = !!(global.CustomGestures && global.CustomGestures.isRecording());
    if (recordingNow) {
      if (!wasRecording) {
        if (mouse.dragging) release();
        stopSwipe();
        endAll();
        mouse.fingers = {};
      }
      wasRecording = true;
      return;
    }
    wasRecording = false;
    const now = performance.now();
    if (mouse.on) updateMouse(hands, gestureOf, mirrored, aspect, now);
    if (actionsOn) updateActions(hands, gestureOf, now);
  }

  global.PcControl = {
    init,
    update,
    setMouse,
    isMouseOn: () => mouse.on,
    actionsAreOn: () => actionsOn,
    gesturesChanged,
    // For the checks.
    _state: () => ({ mouse: { on: mouse.on, side: mouse.side, dragging: mouse.dragging, last: mouse.last }, actionsOn, rules, allow }),
    // The checks swap in a stand-in for desktop.pc, so nothing reaches the real mouse or keyboard.
    _setDesktop: (d) => {
      desktop = d;
      started = null;
    },
    _setRules: (list, on = true) => {
      endAll();
      rules = list;
      actionsOn = on;
      renderRules();
    },
  };
})(window);
