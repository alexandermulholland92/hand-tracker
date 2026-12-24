/**
 * glasses.js — VITURE's XR glasses, for every app (the user, 2026-12-24: "make the apps compatible with a viture pro
 * headband", "As well as viture headsets"): which way your head is turned, read from the glasses over USB, and their
 * camera, known by its name in every list of cameras. What's shown in them is glasses-view.js's.
 *
 * Head tracking, where this page can reach the glasses' USB:
 *   - the computers' apps, and the website in Chrome or Edge on a computer: WebHID;
 *   - the Android apps: GlassesPlugin.java, which passes the glasses' USB reports on as they are;
 *   - nowhere else (an iPhone has no way to read them; the Pro Neckband keeps the glasses to itself and turns its own
 *     windows with your head): their view then turns with a finger, the mouse or the arrow keys.
 *
 * What the glasses say (worked out from the open drivers by bfvogel, wheaney and mgschwan; read here with our own code;
 * tried by them on a VITURE Pro): two USB HID interfaces, one for readings, one for commands. A packet: FF, its kind (FC a
 * reading, FD an answer, FE a command), a checksum (CRC-16, high byte first), its length, a time (4 bytes), 4 bytes unused,
 * its id, a count, its data, 03. A reading's data: three angles in degrees (big-endian floats): roll, pitch and yaw
 * about the axes north (ahead), west (left) and up; then, in longer ones, the same as a quaternion (at its byte 20).
 *
 *   Glasses.modelOf(productId)      { name, fov (across the corners, degrees), lines, camera } (a guess for an unknown one)
 *   Glasses.isCamera(label)         a camera's name is the glasses' camera's
 *   Glasses.cameraName(label)       its name for people, or "" if it isn't theirs
 *   Glasses.canTrack()              this page can read the glasses (else Glasses.why() says why not)
 *   await Glasses.connect({ ask })  -> { ok, error?, none?, needsClick? }   ask: the browser's own box to choose them (from a
 *                                   click; the website only: the apps don't need it)
 *   await Glasses.disconnect()
 *   Glasses.state()                 { connected, live, rate, model, productId, neckband, error, fixed }
 *   Glasses.pose(now)               { q: [x, y, z, w], live }   how your head is turned since the last recentre, as WebXR and
 *                                   three.js have it (x right, y up, z backwards; turning left, looking up and tilting to
 *                                   the left are +)
 *   Glasses.recentre()              this way is straight ahead (so does shaking your head, once it's still again)
 *   await Glasses.learn(say)        which way is which, learnt from you turning, looking up and tilting your head (for a
 *                                   model that has them another way round); say(text) is told what to do; kept for that model
 *   Glasses.forget()                as they came again
 *   Glasses.vfov()                  the glasses' picture from top to bottom, in degrees
 *   Glasses.onChange(cb)            -> stop()
 *   Glasses.math, Glasses.packets   (for glasses-view.js and the checks)
 */
(function (global) {
  const VENDOR = 0x35ca;
  const MODELS = [
    { name: "VITURE One", ids: [0x1011, 0x1013, 0x1017], fov: 40, lines: 1080 },
    { name: "VITURE One Lite", ids: [0x1015, 0x101b], fov: 40, lines: 1080 },
    { name: "VITURE Pro", ids: [0x1019, 0x101d], fov: 43, lines: 1080 },
    { name: "VITURE Pro 2", ids: [0x1301], fov: 44.5, lines: 1080 },
    { name: "VITURE Luma", ids: [0x1131], fov: 48.5, lines: 1200 },
    { name: "VITURE Luma Pro", ids: [0x1121, 0x1141], fov: 50, lines: 1200, camera: true },
    { name: "VITURE Luma Cyber", ids: [0x1151], fov: 52, lines: 1200, camera: true },
    { name: "VITURE Luma Ultra", ids: [0x1101, 0x1104], fov: 52, lines: 1200, camera: true },
    { name: "VITURE Beast", ids: [0x1201, 0x1211], fov: 53, lines: 1200, camera: true },
    { name: "VITURE Phantom Beast", ids: [0x1221], fov: 53, lines: 1200 },
  ];
  const UNKNOWN = { name: "VITURE glasses", ids: [], fov: 45, lines: 1080 };
  const modelOf = (id) => MODELS.find((m) => m.ids.includes(id)) || UNKNOWN;

  // ---------- their camera ----------
  // A standard USB webcam of its own (Luma Pro, Luma Cyber and Luma Ultra: 0C45:636B; Beast: 0C45:6368), which browsers
  // name with its USB ids ("USB Camera (0c45:636b)").
  const isCamera = (label) => /\b0c45:(636b|6368)\b/i.test(label || "") || /\bviture\b/i.test(label || "");
  const cameraName = (label) => (isCamera(label) ? "VITURE glasses' camera" : "");

  // ---------- turns (quaternions, [x, y, z, w]) ----------
  const DEG = Math.PI / 180;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const conj = (a) => [-a[0], -a[1], -a[2], a[3]];
  const mul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const unit = (a) => {
    const n = Math.hypot(...a) || 1;
    return a.map((v) => v / n);
  };
  // Turned to the left (about y), then up (about x), then tilted to the left (about z): radians; three.js's "YXZ".
  function fromAngles(yaw, pitch, roll = 0) {
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
    return [sp * cy * cr + cp * sy * sr, cp * sy * cr - sp * cy * sr, cp * cy * sr - sp * sy * cr, cp * cy * cr + sp * sy * sr];
  }
  // ... and those three angles of a turn.
  function toAngles([x, y, z, w]) {
    const pitch = Math.asin(clamp(2 * (x * w - y * z), -1, 1));
    return { yaw: Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)), pitch, roll: Math.atan2(2 * (x * y + z * w), 1 - 2 * (x * x + z * z)) };
  }
  // The angle between two turns, and the turn from one to the other as an axis times its angle (radians).
  const between = (a, b) => 2 * Math.acos(clamp(Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]), 0, 1));
  function vectorOf(q) {
    const s = q[3] < 0 ? -1 : 1, n = Math.hypot(q[0], q[1], q[2]);
    if (n < 1e-9) return [0, 0, 0];
    const k = (s * 2 * Math.atan2(n, Math.abs(q[3]))) / n;
    return [q[0] * k, q[1] * k, q[2] * k];
  }
  function turnOf([x, y, z]) {
    const a = Math.hypot(x, y, z);
    if (a < 1e-9) return [0, 0, 0, 1];
    const k = Math.sin(a / 2) / a;
    return [x * k, y * k, z * k, Math.cos(a / 2)];
  }
  const part = (a, b, t) => unit(mul(a, turnOf(vectorOf(mul(conj(a), b)).map((v) => v * t))));

  // ---------- packets ----------
  const READING = 0xfc, ANSWER = 0xfd, COMMAND = 0xfe, TRACKING = 0x15;
  function crc(b, from, to, start) {
    let c = start;
    for (let i = from; i < to; i++) {
      c ^= b[i] << 8;
      for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    return c;
  }
  // A command, in one of the two ways the open drivers write them: with an ending (03), the checksum begun at FFFF; or
  // without one, begun at 0, its low byte first, and filled up with zeros to 64 bytes. Both work on a Pro; which one another
  // model takes isn't known, so each is tried in turn (start()).
  function command(id, data, { end = true, count = 0, size = 0 } = {}) {
    const n = 18 + data.length + (end ? 1 : 0);
    const b = new Uint8Array(Math.max(n, size));
    b.set([0xff, COMMAND, 0, 0, (n - 6) & 255, (n - 6) >> 8]);
    b.set([id & 255, id >> 8, count & 255, (count >> 8) & 255, ...data, ...(end ? [0x03] : [])], 14);
    const sum = crc(b, 4, n, end ? 0xffff : 0);
    b.set(end ? [sum >> 8, sum & 255] : [sum & 255, sum >> 8], 2);
    return b;
  }
  const WAYS = [{ end: true }, { end: false, size: 64 }, { end: true, size: 64 }];

  // What a report says: { kind: "reading", angles, q } (q: the quaternion as sent, x y z w, or null), { kind: "answer", id,
  // ok }, or null for anything else.
  function parse(data) {
    const b = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data, data.byteOffset || 0, data.byteLength);
    if (b.length < 19 || b[0] !== 0xff) return null;
    if (b[1] === ANSWER) return { kind: "answer", id: b[14] | (b[15] << 8), ok: b[18] === 0 };
    if (b[1] !== READING || b.length < 30) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const angles = [18, 22, 26].map((at) => v.getFloat32(at));
    if (!angles.every((a) => Number.isFinite(a) && Math.abs(a) <= 360)) return null;
    let q = null;
    if (b.length >= 54) {
      const [w, x, y, z] = [38, 42, 46, 50].map((at) => v.getFloat32(at));
      if (Math.abs(Math.hypot(w, x, y, z) - 1) < 0.02) q = unit([x, y, z, w]);
    }
    return { kind: "reading", angles, q };
  }

  // The three angles as our turn: which of them is which, and its sign. As sent: roll about ahead, pitch about left (down is
  // +), yaw about up; ours: tilting to the left, looking up and turning left are +.
  const SENT = { yaw: [2, 1], pitch: [1, -1], roll: [0, -1] };
  const headOf = (angles, axes) => fromAngles(...["yaw", "pitch", "roll"].map((k) => angles[axes[k][0]] * axes[k][1] * DEG));
  const fromSent = ([x, y, z, w]) => [-y, z, -x, w]; // (north, west, up to right, up, backwards)

  // ---------- readings ----------
  const KEEP_MS = 700;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
  let axes = SENT, fixed = false;
  let readings = []; // the last ones: { t, q, angles }
  let agree = 0, seen = 0; // (the quaternion sent, against the angles: used once they've been seen to say the same)
  let reference = [0, 0, 0, 1], wantCentre = true, shown = null;
  const listeners = new Set();
  const me = { connected: false, live: false, rate: 0, model: null, productId: 0, neckband: false, error: "" };
  const tell = () => {
    for (const cb of [...listeners]) {
      try {
        cb(state());
      } catch (e) {
        console.error(e);
      }
    }
  };
  const state = () => ({ ...me, fixed });

  const keptKey = () => `glasses.axes.${me.productId.toString(16)}`;
  function loadAxes() {
    axes = SENT;
    fixed = false;
    try {
      const got = JSON.parse(localStorage.getItem(keptKey()) || "null");
      if (got && ["yaw", "pitch", "roll"].every((k) => Array.isArray(got[k]) && [0, 1, 2].includes(got[k][0]) && Math.abs(got[k][1]) === 1)) {
        axes = got;
        fixed = true;
      }
    } catch {}
  }

  function onReport(data, now = performance.now()) {
    const r = parse(data);
    if (!r || r.kind !== "reading") return;
    let q = headOf(r.angles, axes);
    if (r.q && !fixed) {
      const own = fromSent(r.q);
      if (seen < 12) {
        seen++;
        if (between(own, q) < 8 * DEG) agree++;
      } else if (agree >= 10) q = own;
    }
    readings.push({ t: now, q, angles: r.angles });
    while (readings.length > 1000 || now - readings[0].t > KEEP_MS) readings.shift();
    if (shaken(toAngles(q).yaw / DEG, now)) wantCentre = true;
    if (wantCentre && still(350, 3)) recentre();
    if (!me.live) {
      me.live = true;
      me.error = "";
      tell();
    }
  }

  // Held still this long: every reading since then within so many degrees of the last.
  function still(ms, degrees) {
    const last = readings[readings.length - 1];
    let from = last;
    for (let i = readings.length - 1; i >= 0 && last.t - readings[i].t <= ms; i--) {
      from = readings[i];
      if (between(from.q, last.q) > degrees * DEG) return false;
    }
    return last.t - from.t > ms * 0.8;
  }

  // The head shaken (quickly left, right, left, right): once it's still again, that way is straight ahead. For someone
  // wearing the glasses with nothing in their hands.
  const SHAKE_DEG = 4, SHAKE_TURNS = 4, SHAKE_MS = 1600;
  let shake = { way: 0, at: null, turns: [] };
  function shaken(yaw, now) {
    if (shake.at === null) shake.at = yaw;
    const d = wrap(yaw - shake.at);
    if (shake.way && Math.sign(d) === shake.way) shake.at = yaw; // (further the same way)
    else if (Math.abs(d) > SHAKE_DEG) {
      if (shake.way) shake.turns.push(now);
      shake.way = Math.sign(d);
      shake.at = yaw;
    }
    shake.turns = shake.turns.filter((t) => now - t < SHAKE_MS);
    if (shake.turns.length < SHAKE_TURNS) return false;
    shake.turns = [];
    return true;
  }

  // How fast the head turns, on its own axes: over the last 30 ms or so (a report's own time of arrival isn't exact).
  function speed() {
    const b = readings[readings.length - 1];
    let a = null;
    for (let i = readings.length - 2; i >= 0 && !a; i--) if (b.t - readings[i].t >= 25) a = readings[i];
    if (!a || b.t - a.t > 200) return { v: [0, 0, 0], fast: 0 };
    const v = vectorOf(mul(conj(a.q), b.q)).map((x) => x / (b.t - a.t));
    return { v, fast: (Math.hypot(...v) * 1000) / DEG };
  }

  // How the head is turned by the time this picture is seen: carried on for a moment as it's turning (a picture takes a
  // while to reach the glasses); held steady while it's still (the sensor trembles).
  const AHEAD_MS = 14;
  function pose(now = performance.now()) {
    const last = readings[readings.length - 1];
    if (!last) return { q: [0, 0, 0, 1], live: false };
    const live = me.live && now - last.t < 1000;
    const { v, fast } = speed();
    const moving = clamp((fast - 3) / 12, 0, 1);
    const ahead = live ? clamp(now + AHEAD_MS - last.t, 0, 40) * moving : 0;
    let q = ahead ? mul(last.q, turnOf(v.map((x) => x * ahead))) : last.q;
    if (shown) q = part(shown.q, q, 1 - Math.exp(-Math.max(0, now - shown.t) / (45 * (1 - moving) + 2)));
    shown = { q, t: Math.max(now, shown ? shown.t : now) };
    return { q: mul(conj(reference), q), live };
  }

  function recentre() {
    const last = readings[readings.length - 1];
    wantCentre = !last;
    if (!last) return;
    reference = last.q;
    shown = null;
  }

  // ---------- which way is which, learnt ----------
  async function learn(say = () => {}) {
    if (!me.live) throw new Error("The glasses aren't sending their readings.");
    // The angles once the head's been held still a moment, moved at least so far from where it was.
    const held = async (from, least) => {
      for (let waited = 0; waited < 30000; waited += 60) {
        await sleep(60);
        if (!me.live) throw new Error("The glasses stopped sending their readings.");
        const now = performance.now(), recent = readings.filter((r) => now - r.t < 450);
        if (recent.length < 8 || now - recent[0].t < 300) continue;
        const angles = recent[recent.length - 1].angles;
        if (recent.some((r) => r.angles.some((a, i) => Math.abs(wrap(a - angles[i])) > 1.5))) continue;
        const moved = from ? angles.map((a, i) => wrap(a - from[i])) : [0, 0, 0];
        if (Math.max(...moved.map(Math.abs)) >= least) return { angles, moved };
      }
      throw new Error("Your head wasn't seen to move. Try again.");
    };
    const most = (moved, not) => moved.reduce((best, m, i) => (not.includes(i) || (best >= 0 && Math.abs(m) <= Math.abs(moved[best])) ? best : i), -1);
    say("Look straight ahead and hold still.");
    await sleep(900);
    const { angles: ahead } = await held(null, 0);
    const got = {};
    const taken = [];
    for (const [key, text] of [["yaw", "Turn your head to the left and hold it there."], ["pitch", "Now from the middle: look up and hold it there."], ["roll", "Now from the middle: tilt your head to your left shoulder and hold it there."]]) {
      say(text);
      if (taken.length) await sleep(1200); // (time to come back to the middle)
      let i = -1, moved = null;
      while (i < 0) {
        ({ moved } = await held(ahead, 12));
        const m = most(moved, taken);
        if (Math.abs(moved[m]) >= 10) i = m; // (else still turned the last way: not that one again)
        else await sleep(200);
      }
      got[key] = [i, Math.sign(moved[i])];
      taken.push(i);
    }
    axes = got;
    fixed = JSON.stringify(axes) !== JSON.stringify(SENT);
    try {
      if (fixed) localStorage.setItem(keptKey(), JSON.stringify(axes));
      else localStorage.removeItem(keptKey());
    } catch {}
    readings = [];
    shown = null;
    wantCentre = true;
    say("Look straight ahead.");
    tell();
    return { fixed };
  }
  function forget() {
    try {
      localStorage.removeItem(keptKey());
    } catch {}
    loadAxes();
    readings = [];
    wantCentre = true;
    tell();
  }

  // ---------- reaching them ----------
  const cap = global.Capacitor;
  const plugin = cap && cap.isNativePlatform && cap.isNativePlatform() && cap.getPlatform && cap.getPlatform() === "android" && cap.isPluginAvailable && cap.isPluginAvailable("Glasses") && cap.Plugins ? cap.Plugins.Glasses : null;
  const hid = !plugin && global.navigator && navigator.hid ? navigator.hid : null;
  const canTrack = () => !!(plugin || hid) && !me.neckband;
  function why() {
    if (canTrack()) return "";
    if (me.neckband) return "The neckband turns its windows with your head itself. Here, drag to look around.";
    if (cap && cap.getPlatform && cap.getPlatform() === "ios") return "An iPhone can't read the glasses' head tracking. Drag to look around.";
    if (!global.isSecureContext) return "Head tracking needs the app, or the website in Chrome or Edge on a computer. Here, drag to look around.";
    return "This browser can't read the glasses' head tracking (Chrome and Edge on a computer can, and the apps). Drag to look around.";
  }

  // WebHID: each of the glasses' interfaces is a device of its own here; commands go to all of them.
  const usb = {
    devices: [],
    async find(ask) {
      const theirs = (list) => list.filter((d) => d.vendorId === VENDOR);
      let list = theirs(await hid.getDevices());
      if (!list.length && ask) list = theirs(await hid.requestDevice({ filters: [{ vendorId: VENDOR }] }));
      const own = list.filter((d) => (d.collections || []).some((c) => c.usagePage >= 0xff00));
      return own.length ? own : list;
    },
    async open(ask) {
      const list = await this.find(ask);
      if (!list.length) return null;
      let failed = null;
      for (const d of list) {
        try {
          if (!d.opened) await d.open();
          d.addEventListener("inputreport", this.report);
          this.devices.push(d);
        } catch (e) {
          failed = e;
        }
      }
      if (!this.devices.length) throw new Error(`The glasses couldn't be opened (${(failed && failed.message) || "no answer"}). Another program may be using them, such as SpaceWalker: close it and try again.`);
      return { productId: list[0].productId };
    },
    report: (e) => onReport(e.data),
    async send(bytes) {
      let sent = 0;
      for (const d of this.devices) {
        try {
          await d.sendReport(0, bytes);
          sent++;
        } catch {} // (an interface that takes no commands)
      }
      return sent;
    },
    async close() {
      const list = this.devices;
      this.devices = [];
      for (const d of list) {
        d.removeEventListener("inputreport", this.report);
        await d.close().catch(() => {});
      }
    },
  };

  const from64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const phone = {
    listening: false,
    async open() {
      if (!this.listening) {
        this.listening = true;
        plugin.addListener("report", (e) => {
          // (several at a time: each with how long ago it came)
          const now = performance.now();
          for (const r of e.list || []) onReport(from64(r.d), now - (r.ago || 0));
        });
        plugin.addListener("gone", () => dropped());
        plugin.addListener("here", () => wanted && !me.connected && connect());
      }
      const r = await plugin.open(); // (Android asks whether this app may, once each time they're plugged in)
      if (r && r.neckband) {
        me.neckband = true;
        return null;
      }
      if (!r || !r.found) return null;
      if (!r.ok) throw new Error(r.error || "The glasses couldn't be opened.");
      return { productId: r.productId };
    },
    async send(bytes) {
      const r = await plugin.send({ data: btoa(String.fromCharCode(...bytes)) });
      return r && r.ok ? 1 : 0;
    },
    close: () => plugin.close(),
  };
  const link = plugin ? phone : hid ? usb : null;

  let timer = null, connecting = null, wanted = false, count = 0, turnedOn = false, way = null;
  // One thing at a time: a view closed and another opened at once lets them go first, then connects anew.
  let queue = Promise.resolve();
  const inTurn = (fn) => (queue = queue.then(fn, fn));
  function connect({ ask = false } = {}) {
    if (!link || me.neckband) return Promise.resolve({ ok: false, error: why() });
    if (connecting) return connecting; // (under way, and not let go since)
    wanted = true;
    const mine = inTurn(() => begin(ask)).finally(() => {
      if (connecting === mine) connecting = null;
    });
    return (connecting = mine);
  }
  async function begin(ask) {
    if (me.connected) return { ok: true };
    let got;
    try {
      got = await link.open(ask);
    } catch (e) {
      if (e && (e.name === "SecurityError" || e.name === "NotAllowedError")) return { ok: false, needsClick: true, error: "Press Head tracking to connect the glasses." };
      me.error = e.message;
      tell();
      return { ok: false, error: e.message };
    }
    if (me.neckband) return { ok: false, error: why() };
    if (!got) return { ok: false, none: true, error: "No VITURE glasses were found on this device's USB. Plug them in, then try again." };
    Object.assign(me, { connected: true, live: false, productId: got.productId, model: modelOf(got.productId), error: "" });
    readings = [];
    agree = seen = 0;
    shown = null;
    wantCentre = true;
    loadAxes();
    clearInterval(timer);
    timer = setInterval(look, 500);
    tell();
    await start();
    return { ok: true };
  }

  // Their readings turned on (unless they're coming already: another program's doing, left on afterwards).
  async function start() {
    turnedOn = false;
    way = null;
    await sleep(150);
    for (const w of WAYS) {
      if (!me.connected || !wanted || me.live) return;
      turnedOn = true;
      way = w;
      await link.send(command(TRACKING, [1], { ...w, count: w.end ? ++count : 0 }));
      for (let i = 0; i < 10 && me.connected && wanted && !me.live; i++) await sleep(50);
    }
    if (me.connected && wanted && !me.live) {
      me.error = "The glasses are connected, but send no head tracking.";
      tell();
    }
  }

  function look() {
    const now = performance.now(), last = readings[readings.length - 1];
    me.rate = readings.length > 1 ? Math.round(((readings.length - 1) * 1000) / Math.max(1, last.t - readings[0].t)) : 0;
    if (me.live && (!last || now - last.t > 1500)) {
      me.live = false;
      tell();
      inTurn(start); // (they've slept, say)
    }
  }

  function dropped() {
    if (!me.connected) return;
    clearInterval(timer);
    Object.assign(me, { connected: false, live: false, rate: 0 });
    if (link === usb) inTurn(() => usb.close());
    tell();
  }

  function disconnect() {
    wanted = false;
    connecting = null;
    return inTurn(end);
  }
  async function end() {
    if (wanted || !me.connected) return; // (asked for again meanwhile: left as they are)
    clearInterval(timer);
    Object.assign(me, { connected: false, live: false, rate: 0 });
    if (turnedOn && way) await Promise.resolve(link.send(command(TRACKING, [0], { ...way, count: way.end ? ++count : 0 }))).catch(() => {});
    await Promise.resolve(link.close()).catch(() => {});
    tell();
  }

  // Unplugged and plugged in again: carried on with.
  if (hid && hid.addEventListener) {
    hid.addEventListener("disconnect", (e) => {
      if (e.device && e.device.vendorId === VENDOR && usb.devices.includes(e.device)) dropped();
    });
    hid.addEventListener("connect", (e) => {
      if (wanted && !me.connected && e.device && e.device.vendorId === VENDOR) setTimeout(() => wanted && connect(), 800); // (its other interface too)
    });
  }

  // The picture's height as seen, from its size across the corners.
  function vfov(m = me.model || UNKNOWN) {
    const wide = 1920, across = Math.hypot(wide, m.lines);
    return (2 * Math.atan((Math.tan((m.fov * DEG) / 2) * m.lines) / across)) / DEG;
  }

  global.Glasses = {
    VENDOR, MODELS, modelOf, isCamera, cameraName, canTrack, why, connect, disconnect, state, pose, recentre, learn, forget, vfov,
    onChange: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    math: { mul, conj, fromAngles, toAngles, between, part, vectorOf, turnOf },
    packets: { parse, command, crc, WAYS },
    native: plugin,
  };
})(typeof window !== "undefined" ? window : globalThis);
