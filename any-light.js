/**
 * any-light.js — the hand mouse in any light, on an Android phone or tablet (the user, 2026-12-26: "I'm in low
 * lighting", "Make it work in all light"): phone-control.html's camera, and hand-mouse.html's there.
 *
 * In dim light a phone's camera takes longer over each picture: 30 a second become 15 or 8, and a moving hand is a
 * smear in each. (Android's web view asks it to: it picks the camera's range of speeds with the lowest end.) And with
 * a window or a lamp behind it, a hand is a dark shape. So, a few times a second, it looks at how many pictures come
 * and how bright they are, the hand above all, and
 *  - once a hand is in view and they come slowly, asks the camera for darker ones, which take less time (its exposure
 *    stays automatic); where that isn't enough, sets the time itself (one picture's), its sensitivity by the light;
 *  - while the hand is too dark or too bright at full speed, asks for brighter or darker ones;
 *  - brightens what's still dark in the picture the hands are found in (HandTracker's picture filter), and smooths the
 *    grain that comes with little light: that, not the darkness, is what a hand gets lost in.
 * With no hand in view the pictures stay as bright as the camera makes them: a hand is found best in those, and speed
 * doesn't matter yet. What doesn't help is taken back: a camera that's no quicker for it, or that loses the hand by
 * it. A camera without these controls just has its picture brightened and smoothed.
 *
 *   AnyLight.start({ tracker: HandTracker, video });  // from when the tracker has started; follows its camera
 *   AnyLight.state();                                 // { ev, iso, gain, soft, fps } (null before it's started)
 *   AnyLight.create({ frames, usual, controls, set, measure, exposure, treat, now })   // the rules alone
 */

(function (global) {
  const STEP_MS = 400; // how often it looks
  const SETTLE_MS = 500, FOLLOW_MS = 300; // a changed camera needs this long (just its brightness: this); its speed is measured from then on,
  const MEASURE_MS = 800; // for this long at least
  const LOST_MS = 900; // a hand not seen for this long: gone (what's shorter happens in a quick move)
  const QUICK = 0.8; // slower than this share of its usual pictures a second: slow
  const REST_MS = { lost: 10000, slow: 60000, most: 480000 }; // what didn't help isn't tried again for this long, then twice it…
  const KEEP_MS = 15000, DIMMER_MS = 2000; // with the hand gone this long, the camera's own exposure again (sooner if it's got darker)
  const DARKEST = -3, BRIGHTEST = 2; // stops
  const HAND = { dark: 55, bright: 215 }; // a hand's brightness (0-255) at which the camera is asked to change
  const SHADE = 50; // something bright, and a quarter of the picture darker than this: the light's behind the hand
  const OWN = { dark: 45, aim: 80, bright: 130 }; // set by hand: its sensitivity's changed outside dark to bright
  const LOOK = { dark: 60, clear: 85, aim: 105, most: 4 }; // brightened from under dark until clear, to aim, most times

  // The rules, apart from the page (check-android.js runs them on made-up cameras):
  //   frames()    how many pictures the camera has given so far (null: not running)
  //   usual()     how many a second it gives in good light
  //   controls()  { ev: { min, max } or null, iso: { min, max } or null (its time and sensitivity can be set) }
  //   set({ ev, iso })   automatic, ev stops brighter or darker (iso null), or one picture's time at that iso: resolves
  //               false when it can't
  //   exposure()  how long a picture took just before the last change, ms (null: not known)
  //   measure()   { mid, low, bright, seen, hand }: the picture's middle and darker brightness, whether part of it is
  //               very bright, whether a hand is in view, and its own brightness (null: not known)
  //   treat({ times, soft })   the picture the hands are found in made so many times brighter (1: as it is), its grain smoothed
  function create({ frames, usual = () => 30, controls, set, measure, exposure = () => null, treat = () => {}, now = () => performance.now() }) {
    let at, changedAt, samples, trial, works, doubt, restUntil, restFor, notLight, before, slowEv, slowAt, refused, handAt, handY, handMid, gain, shown, soft, fps, round = 0, busy = false;
    function reset() {
      at = { ev: 0, iso: null }; // the camera's exposure now
      changedAt = handAt = restUntil = doubt = slowAt = -Infinity;
      samples = [];
      trial = null; // a change being judged: { from, fps }
      works = null; // the exposure that was quick and kept the hand, used at once next time, and how bright its picture was
      restFor = 0;
      notLight = false; // (it's slow for another reason: the phone has a lot to do)
      before = 0; // how many a second before it was asked for brighter ones,
      slowEv = Infinity; // and the exposure that turned out too slow, at slowAt
      refused = 0; // changes the camera refused, one after the other: after three, only the picture's brightened
      handY = null; // the hand's brightness when it was last seen, and the picture's then
      handMid = 1;
      gain = shown = 1;
      soft = false;
      fps = 0;
      round++; // (a change still on its way was for the camera before)
    }
    reset();

    async function apply(next) {
      const mine = round;
      let ok = false;
      try {
        ok = (await set(next)) !== false;
      } catch {
        // (it can't)
      }
      if (mine !== round) return false;
      if (ok) at = next;
      refused = ok ? 0 : refused + 1;
      changedAt = now();
      samples = [];
      return ok;
    }
    function rest(least) {
      restFor = Math.min(REST_MS.most, Math.max(least, restFor * 2));
      restUntil = now() + restFor;
    }
    // The change didn't help: as it was before.
    async function undo() {
      const from = trial && trial.from;
      trial = works = null;
      if (from) await apply(from);
    }
    function notTheLight() {
      notLight = true;
      rest(REST_MS.slow);
      return undo();
    }
    // Shorter pictures than now: by as many stops as it's too slow, then by hand (at once where it's so dark that the
    // camera's at its limits: its picture is darker than it's meant to be). null: no way, or its pictures were short ones
    // before the trial's change, so it isn't the light that makes it slow.
    function darker(c, full, m) {
      if (at.iso !== null) return null;
      const least = c.ev ? Math.max(c.ev.min, DARKEST) : 0, y = m.backlit ? 255 : Math.max(m.mid, handY || 0);
      if (at.ev > least + 0.1 && !(c.iso && at.ev > -1 && y < 70)) return { ev: Math.max(least, at.ev - Math.max(1, Math.ceil(Math.log2(full / fps) + 0.5))), iso: null };
      const took = trial ? exposure() : null;
      if (!c.iso || (took > 0 && took < 700 / full)) return null;
      return { ev: at.ev, iso: y < 70 && (at.ev > -1 || y < OWN.dark) ? c.iso.max : Math.sqrt(c.iso.min * c.iso.max) };
    }
    // Set by hand, its sensitivity follows the light; with a good deal of light, it's automatic again.
    function followed(c, m, seen) {
      const y = Math.max(5, seen && handY !== null ? handY : m.mid), want = at.iso * Math.pow(OWN.aim / y, 2.2);
      if (!c.iso || (y > OWN.bright && want < 2 * c.iso.min)) return { ev: c.ev ? Math.max(c.ev.min, DARKEST) : 0, iso: null };
      const iso = Math.min(c.iso.max, Math.max(c.iso.min, want));
      return y > OWN.bright || (y < OWN.dark && iso > at.iso * 1.1) ? { ev: at.ev, iso } : null;
    }

    async function step() {
      const t = now(), n = frames(), m = measure();
      // (Asked for brighter ones, that quarter is brighter by as much.)
      if (m) m.backlit = m.bright && m.low < SHADE * Math.pow(2, Math.max(0, at.ev) / 2.2) * (at.ev > 0 ? 1.15 : 1);
      if (m && m.seen) [handAt, handY, handMid] = [t, m.hand, Math.max(1, m.mid)];
      if (m) look(m, t);
      const c = controls() || {}, gone = t - handAt, seen = gone < STEP_MS + 100;
      if (at.iso !== null && m && refused < 3 && t - changedAt >= FOLLOW_MS) {
        const next = followed(c, m, seen);
        if (next && next.iso === null && trial) return notTheLight(); // (there's plenty)
        if (next) return void (await apply(next));
      }
      if (n === null || t - changedAt < SETTLE_MS) return;
      samples.push([t, n]);
      while (samples.length > 2 && t - samples[1][0] >= MEASURE_MS) samples.shift();
      const ms = t - samples[0][0];
      if (ms < MEASURE_MS) return;
      fps = ((n - samples[0][1]) * 1000) / ms;
      if (fps < 2 || !m || refused > 2) return; // (it isn't running, or can't be changed)
      const full = usual(), slow = fps < QUICK * full;
      if (trial) {
        if (gone > LOST_MS) {
          // The hand's gone: taken away, or lost by the change? (Back at once with the pictures as before: lost by it.)
          doubt = t;
          return undo();
        }
        if (!seen) return; // (a moment may be nothing: the next look tells)
        if (slow && fps < trial.fps * 1.2) {
          const next = darker(c, full, m);
          if (next && (await apply(next))) return;
          return notTheLight();
        }
        trial = null;
        notLight = false;
        works = { ...at, mid: m.mid };
        if (!slow) restFor = 0;
      }
      if (seen && t - doubt < 3500) {
        doubt = -Infinity;
        notLight = false;
        rest(REST_MS.lost);
      }
      if (gone > (works && m.mid < 0.7 * works.mid ? DIMMER_MS : KEEP_MS) && (at.iso !== null || at.ev < 0)) {
        return void (await apply({ ev: 0, iso: null }));
      }
      if (at.iso !== null) return;
      if (at.ev > 0 && fps < QUICK * before) {
        // Asked for brighter pictures, and slower for it.
        [slowEv, slowAt] = [at.ev, t];
        return void (await apply({ ev: at.ev - 1, iso: null }));
      }
      if (slow && seen && t >= restUntil) {
        const next = works && (works.iso !== null || works.ev < at.ev) ? { ev: works.ev, iso: works.iso } : darker(c, full, m);
        if (!next) return;
        trial = { from: at, fps };
        if (await apply(next)) return;
        rest(REST_MS.slow);
        return undo();
      }
      if (!c.ev || (slow && !notLight)) return;
      const most = Math.min(c.ev.max, BRIGHTEST), least = Math.max(c.ev.min, DARKEST);
      const to = (ev) => {
        if (at.ev === 0) before = Math.min(fps, full);
        return apply({ ev: Math.max(least, Math.min(most, ev)), iso: null });
      };
      const room = at.ev >= 0 && at.ev + 1 <= most + 0.1 && (at.ev + 1 < slowEv || t - slowAt > REST_MS.slow);
      if (seen && handY !== null && handY < HAND.dark && room) await to(at.ev + 1); // against a window, say
      else if (seen && handY > HAND.bright && at.ev > least + 0.1) await to(at.ev - 1);
      else if (gone > 2000 && m.backlit && at.ev < 1 && room) await to(at.ev + 1);
      else if (gone > 10000 && at.ev > 0 && !m.backlit) await to(at.ev - 1);
    }

    // Brightened by the hand's own brightness (a while after it's gone too, as the picture has changed since: it'll come
    // back as dark), or while there's none by the picture's: its darker part's with something bright behind.
    function look(m, t) {
      const y = t - handAt < 10000 && handY !== null ? (handY * m.mid) / handMid : m.backlit ? m.low : m.mid;
      const want = y < (gain > 1 ? LOOK.clear : LOOK.dark) ? Math.min(LOOK.most, LOOK.aim / Math.max(y, 8)) : 1;
      gain += (want - gain) * 0.5;
      if (want === 1 && gain < 1.1) gain = 1;
      // Grain: in the brightened dark, and wherever little light makes the camera slow or has had it changed for that.
      const grainy = gain > 1 || !!trial || at.iso !== null || (at.ev < 0 && !!works) || (fps > 0 && fps < QUICK * usual() && !notLight);
      if (grainy !== soft || (gain !== shown && (gain === 1 || Math.abs(gain - shown) > 0.08 * shown))) treat({ times: (shown = gain), soft: (soft = grainy) });
    }

    return {
      reset,
      look: async () => {
        if (busy) return;
        busy = true;
        try {
          await step();
        } finally {
          busy = false;
        }
      },
      state: () => ({ ev: at.ev, iso: at.iso, gain: shown, soft, fps }),
    };
  }

  // ---------- on a page: HandTracker's camera ----------
  const W = 40, H = 30;
  const SMOOTH_PX = 2; // in a picture of 640 x 480
  const range = (r) => (r && typeof r.min === "number" && typeof r.max === "number" && r.max > r.min ? r : null);
  let rules = null, timer = 0;

  function start({ tracker, video }) {
    stop();
    const small = Object.assign(document.createElement("canvas"), { width: W, height: H });
    let track = null, looks = 0, hand = null; // the hand seen last: { t, at: [[x, y]…] }
    let count = 0, lastTotal = 0, lastLooks = 0, automatic = {}, times = null; // (times: how long a picture may take)
    const settings = () => {
      try {
        return (track && track.getSettings && track.getSettings()) || {};
      } catch {
        return {};
      }
    };
    const usual = () => {
      const f = settings().frameRate;
      return f >= 10 && f <= 60 ? f : 30;
    };
    if (start.tracker !== tracker) {
      start.tracker = tracker;
      tracker.onHandLandmarks((r) => start.tracker === tracker && start.seen && start.seen(r));
    }
    start.seen = ({ hands }) => {
      looks++;
      const h = hands.find((o) => !o.held);
      if (h) hand = { t: performance.now(), at: [0, 5, 9, 13, 17].map((i) => [h.imageLandmarks[i].x, h.imageLandmarks[i].y]) };
    };

    rules = create({
      usual,
      // Every picture the camera gave, also those not looked at (or the looks, where the video doesn't count them).
      frames: () => {
        if (!track) return null;
        const q = video.getVideoPlaybackQuality ? video.getVideoPlaybackQuality().totalVideoFrames || 0 : 0;
        count += Math.max(0, q - lastTotal, looks - lastLooks);
        [lastTotal, lastLooks] = [q, looks];
        return count;
      },
      controls: () => {
        const caps = (track && track.getCapabilities && track.getCapabilities()) || {};
        const modes = Array.isArray(caps.exposureMode) ? caps.exposureMode : [];
        automatic = modes.includes("continuous") ? { exposureMode: "continuous" } : {};
        times = range(caps.exposureTime);
        return { ev: range(caps.exposureCompensation), iso: modes.includes("manual") && modes.includes("continuous") && times ? range(caps.iso) : null };
      },
      set: async ({ ev, iso }) => {
        if (!track || !track.applyConstraints) return false;
        const zoom = settings().zoom; // (its own zoom, asked for again with it)
        // (By hand: four fifths of the time between two pictures, in tenths of a millisecond.)
        const want = iso === null ? { ...automatic, exposureCompensation: ev } : { exposureMode: "manual", exposureTime: Math.max(times.min, Math.min(times.max, Math.floor(8000 / usual()))), iso: Math.round(iso) };
        const done = track.applyConstraints({ advanced: [zoom > 1 ? { ...want, zoom } : want] }).then(() => true);
        return Promise.race([done, new Promise((r) => setTimeout(r, 3000, false))]);
      },
      exposure: () => {
        const e = settings().exposureTime; // (in tenths of a millisecond)
        return typeof e === "number" && e > 0 ? e / 10 : null;
      },
      measure: () => {
        if (!track || video.readyState < 2) return null;
        const c = small.getContext("2d", { willReadFrequently: true });
        c.drawImage(video, 0, 0, W, H);
        const d = c.getImageData(0, 0, W, H).data, y = new Uint8Array(W * H);
        for (let i = 0; i < y.length; i++) y[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
        const sorted = y.slice().sort(), part = (f) => sorted[Math.floor(f * (y.length - 1))];
        // (The hand's own: at its wrist and knuckles, where the picture isn't turned or cut for the tracker.)
        const seen = !!hand && performance.now() - hand.t < STEP_MS;
        let own = null;
        if (seen && !tracker.getRotation() && !tracker.isSquareCrop() && !(tracker.getZoom() > 1 && !(settings().zoom > 1))) {
          const [wrist, ...knuckles] = hand.at, spots = knuckles.flatMap((k) => [k, [(k[0] + wrist[0]) / 2, (k[1] + wrist[1]) / 2]]);
          const inside = spots.filter(([u, v]) => u >= 0 && u < 1 && v >= 0 && v < 1);
          if (inside.length >= 4) own = inside.reduce((s, [u, v]) => s + y[Math.floor(v * H) * W + Math.floor(u * W)], 0) / inside.length;
        }
        return { mid: part(0.5), low: part(0.25), bright: part(0.9) > 215, seen, hand: own };
      },
      treat: ({ times, soft }) => {
        const blur = SMOOTH_PX * Math.sqrt((video.videoWidth * video.videoHeight) / (640 * 480) || 1);
        tracker.setPictureFilter([soft && `blur(${blur.toFixed(1)}px)`, times > 1 && `brightness(${times.toFixed(2)})`].filter(Boolean).join(" "));
      },
    });
    timer = setInterval(() => {
      const now = tracker.getTrack();
      if (now !== track) {
        // Another camera, or the same one opened again: its own automatic exposure.
        track = now;
        rules.reset();
        tracker.setPictureFilter("");
      }
      rules.look().catch(() => {}); // (a picture that can't be read: the next one)
    }, STEP_MS);
  }

  function stop() {
    clearInterval(timer);
    timer = 0;
    rules = start.seen = null;
  }

  global.AnyLight = { start, stop, create, state: () => (rules ? rules.state() : null), STEP_MS };
})(typeof window !== "undefined" ? window : globalThis);
