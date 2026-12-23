/**
 * remote-record-ui.js — the Record card's "Remote recording" (Windows, Mac and Linux app): a
 * phone's browser starts and stops motion capture here, with a live preview of each camera
 * (made for a camera rig, a Raspberry Pi say, with nobody at its screen). The web server is
 * electron/remote-record.js, the phone's page remote-client.html (and .js); this turns it on,
 * shows its addresses and QR code, and carries out what the phone asks:
 *   scan    — look for the cameras it can start (OAK cameras and webcams): the page lists them
 *             before the cameras start, with any picked one that isn't plugged in;
 *   pick    — one of those: use it or not, and its role (the same picks and roles as Several
 *             cameras; none picked yet, every one found is used);
 *   mode    — Ego (all four roles: head, chest, left and right wrist), Stereo (a head camera;
 *             any others picked run too) or Freeform (any): Start cameras and Start recording
 *             need the cameras the mode does;
 *   settings — whether the take details are needed before recording (a hidden switch on the
 *             page), and whether each camera's video (and sound) is recorded with the take, and
 *             at what quality (videoQuality: low, standard, high or best);
 *   cameras — start Several cameras with the cameras picked that are plugged in;
 *   record  — start motion capture (starting the cameras first, if need be); not while Sentry
 *             mode watches with hand tracking off (the page hides the take details then);
 *   stop    — stop it, and save the take into the remote recording folder by itself, in the
 *             export card's formats (a previous take not yet exported is saved the same way
 *             before a new one starts, rather than asking here);
 *   close   — stop the cameras;
 *   details — only the take details (contributor, location, task), which any request can
 *             bring along: kept here (so every phone sees them, and they last), and when a
 *             take is stopped, its name ("Sam_Lab-2_Pick-up-cup_2026-10-01_16-30-00") and
 *             its metadata;
 *   camera  — one running camera's role (which moves it to that block of the grid), its turn
 *             (0, 90, 180 or 270 degrees) or its flip;
 *   restartCamera — one running camera stopped and started again, the others carrying on (its
 *             USB off and on if that didn't bring it back: MultiCamera.restartCamera);
 *   sentry  — Sentry mode (sentry.js, hidden on the page until its title is tapped five times):
 *             its settings, each camera's boxes, on and off (on, it starts the cameras if
 *             they're off: it watches them, with hand tracking off unless it's asked to track);
 *   plantName — the plant namer (a beta, plant-namer.js): a running camera's picture named, at a
 *             spot (0-1 of it as shown) or its middle (the page's 🌿, behind its own switch).
 * With each take, each camera's video is recorded too (with sound from this computer's
 * microphone), saved beside the take's motion capture as <take>-video-<role>.mp4 (.webm where
 * the browser can't make MP4): the phone's Takes list has them too.
 * Only cameras that are plugged in get a tile. Nothing starts by itself: the cameras only run once the phone (or someone here) asks.
 * Here and on the page: the space left where takes are saved, about how many hours of takes (and
 * of Sentry's videos) it holds at these settings, the battery's charge and time left, and how hot
 * it is (and each OAK camera's chip): too hot is told of as Sentry's alerts are.
 * While the phone's page is open, each camera's picture with its hands drawn goes to it, up to
 * about 15 times a second, or 30 for the one looked at full screen (fewer if making them would
 * take much of this computer's time).
 *
 *   RemoteRecordUI.init({ desktop, mobile, prefs, setPref, app: HandTrackerApp });
 * (On the website it only shows the header's link to remote.html, which opens a rig's page.)
 */

(function (global) {
  const $ = (id) => document.getElementById(id);
  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  // Remote Recording's rig (index.html?rig=1, app.js): remote recording always on.
  const rigApp = /[?&]rig=1(&|$)/.test(location.search);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MAX_CAMERAS = 4;
  const STATE_MS = 500;
  const PREVIEW_MS = 66; // at most; less often if making them takes long (PREVIEW_SHARE)
  const PREVIEW_SHARE = 0.5; // of the time, at most, spent making previews
  const PREVIEW_WIDTH = 400;
  // A camera looked at full screen on the page: that one only, bigger and more often (up to
  // about 30 a second, as the camera's own frames).
  const FOCUS_MS = 33;
  // Its width and JPEG quality, lighter while they're fetched far slower than they're made (a
  // slow link: the computer says, light 0, 1 or 2).
  const FOCUS_LOOKS = [[960, 0.72], [800, 0.6], [640, 0.5]];
  let light = 0;

  let remote = null, prefs = {}, setPref = () => {}, app = null;
  // The cameras remote recording uses: Several cameras, on a computer and on a phone alike (a
  // phone's own cameras, front and back, and any plugged into it).
  let onPhone = false;
  const cams = () => global.MultiCamera;
  let on = false, pending = "", lastTake = null, settings = {}, lastStatus = null;
  let saving = false; // a take being saved (its details can't be changed meanwhile: electron/remote-record.js)
  let videos = []; // each camera's video while a take records: { role, rec, view }
  let photos = []; // each camera's photo from the take's start, until it's saved: { role, blob }
  let host = null; // desktop or mobile: saving the videos
  const remoteVideo = () => prefs.remoteVideo !== false;
  const remotePhoto = () => prefs.remotePhoto !== false;
  // Separate motion sensors (electron/imu-in.js: the network, USB, a phone): listened for only when this is on
  // (off unless turned on). Only where this computer can (the desktop apps).
  const remoteSensors = () => prefs.remoteSensors === true;
  // A notification when the CPU, GPU or memory has been high for a minute (each its own switch on the
  // device settings page, off until turned on; 2026-11-15). Memory's switch covers its "nearly full" one too.
  // The network's (2026-11-16): any adapter's traffic, either way, over NET_HIGH for a minute.
  const ALERT_KINDS = ["cpu", "gpu", "memory", "net"];
  const ALERT_PREF = { cpu: "remoteAlertCpu", gpu: "remoteAlertGpu", memory: "remoteAlertMemory", net: "remoteAlertNet" };
  const alertOn = (k) => prefs[ALERT_PREF[k]] === true;
  const canSensors = () => !!(global.desktop && desktop.imu && desktop.imu.enable);
  const applySensors = () => canSensors() && desktop.imu.enable(remoteSensors()).catch(() => {});
  const remoteSound = () => prefs.remoteSound !== false;
  const QUALITIES = ["low", "standard", "high", "best"]; // (CameraVideo's)
  const QUALITY_NAMES = { low: "small files", standard: "standard", high: "high", best: "best" };
  const remoteQuality = () => (QUALITIES.includes(prefs.remoteVideoQuality) ? prefs.remoteVideoQuality : "standard");
  let stateTimer = null, previewTimer = null, shownQr = "";

  // ---------- the card ----------
  function show(s) {
    on = s.on;
    lastStatus = s;
    const toggle = $("remoteToggle");
    toggle.classList.toggle("active", s.on);
    toggle.setAttribute("aria-pressed", String(s.on));
    toggle.textContent = `Remote recording: ${s.on ? "ON" : "OFF"}`;
    $("remoteNewKey").hidden = !s.on;
    $("remotePair").hidden = !s.on;
    const keyed = (s.urls || []).find((u) => u.keyed);
    const open = (s.urls || []).filter((u) => !u.keyed && u.kind === "Tailscale");
    const hotspot = (s.urls || []).filter((u) => u.kind === "Hotspot");
    $("remoteQr").hidden = !keyed;
    if (keyed && keyed.url !== shownQr) {
      global.QRCode.draw($("remoteQr"), keyed.url, { scale: 5, margin: 3 });
      shownQr = keyed.url;
    }
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    $("remoteUrls").innerHTML = [
      keyed ? `On this ${esc(keyed.kind === "Wi-Fi" ? "Wi-Fi" : "network")}: scan the QR code with a phone's camera, or paste this address into Remote recording (at the top) in Hand Tracker on the other device: <code>${esc(keyed.url)}</code>` : "",
      hotspot.length ? `On this computer's own hotspot, no code needed: ${hotspot.map((u) => `<code>${esc(u.url)}</code>`).join(" or ")}` : "",
      open.length ? `Over Tailscale, no code needed (from your own devices on it): ${open.map((u) => `<code>${esc(u.url)}</code>`).join(" or ")}` : "",
      !(s.urls || []).length ? `This ${onPhone ? "phone" : "computer"} isn't connected to a network.` : "",
    ].filter(Boolean).map((t) => `<div class="remote-row">${t}</div>`).join("");
    $("remoteStatus").textContent = !s.on ? "" : s.viewer ? `${onPhone ? "Connected" : "Phone connected"} (${s.viewer.address})` : onPhone ? "Waiting for the other device…" : "Waiting for the phone…";
    if (s.on) startState();
    else stopState();
  }

  function showSettings() {
    $("remoteFolder").textContent = settings.folder || "";
    const auto = settings.autostart || {};
    $("remoteAutostartRow").hidden = !auto.available;
    $("remoteAutostart").checked = !!auto.on;
    if ($("remoteVideo")) {
      $("remoteVideo").checked = remoteVideo();
      $("remoteSound").checked = remoteSound();
      $("remoteSound").disabled = !remoteVideo();
    }
    if ($("remoteQuality")) {
      $("remoteQuality").value = remoteQuality();
      $("remoteQuality").disabled = !remoteVideo();
    }
    if ($("remotePhoto")) $("remotePhoto").checked = remotePhoto();
    if ($("remoteSensorsRow")) {
      $("remoteSensorsRow").hidden = !canSensors();
      $("remoteSensors").checked = remoteSensors();
    }
    if ($("remoteBatteryReminder")) {
      $("remoteBatteryReminder").checked = batteryReminder();
      showReminderTime($("remoteBatteryH"), $("remoteBatteryM"), reminderHours());
    }
  }

  // ---------- the take details ----------
  const DETAILS = ["contributor", "location", "task"];
  const DETAIL_LABELS = { contributor: "Contributor", location: "Location", task: "Task" };
  const details = () => Object.fromEntries(DETAILS.map((k) => [k, String((prefs.remoteDetails || {})[k] || "")]));
  // Optional (a take without them is named after its time and length), unless the page's hidden switch
  // makes all three needed before a take can start.
  const detailsRequired = () => prefs.remoteDetailsRequired === true;
  const missingDetails = () => (detailsRequired() ? DETAILS.filter((k) => !details()[k].trim()) : []);
  const listOf = (words) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0] || "");
  // The details a take started with: locked from when recording is asked for until the take is
  // saved (the next take can have others). Recording started at the computer locks them too.
  let takeDetails = null;
  let recordStarting = false; // starting the cameras, then recording
  function detailsLocked() {
    if (takeDetails && !recordStarting && !cams().isRecording()) takeDetails = null; // stopped at the computer
    return !!takeDetails || recordStarting || cams().isRecording();
  }
  function setDetails(d) {
    const next = Object.fromEntries(DETAILS.map((k) => [k, String((d && d[k]) || "").slice(0, 200)]));
    if (DETAILS.some((k) => next[k] !== details()[k])) setPref("remoteDetails", next);
  }

  // A recording's length: "1:05" (or "1:02:03") for the metadata; "1m05s" (or "1h02m03s", "42s")
  // for names. A take's name: its details, when it started, then its length
  // ("Sam_Lab-2_Pick-up-cup_2026-10-01_16-30-00_1m05s"), or "<when>_<length>" without any
  // details (take-names.js: the computer renames takes the same way).
  const { lengthText, takeName } = global.TakeNames;

  // ---------- what the phone's page shows ----------
  function state() {
    const st = cams().remoteState();
    st.cameras = st.cameras.map((c) => (c.oak && typeof c.chipC === "number" ? { ...c, chipHot: hot.has(`chip:${c.name}`) } : c));
    const locked = detailsLocked();
    const common = { ...st, pending, saving, lastTake, notice, details: takeDetails || details(), detailsLocked: locked, detailsRequired: detailsRequired() };
    return {
      ...common, kind: "rig", video: remoteVideo(), sound: remoteSound(), videoQuality: remoteQuality(), photo: remotePhoto(), ...(canSensors() ? { sensorsOn: remoteSensors() } : {}),
      // (a computer's only: a phone doesn't read its CPU, GPU or memory)
      ...(onPhone ? {} : { alerts: Object.fromEntries(ALERT_KINDS.map((k) => [k, alertOn(k)])) }),
      sentry: global.Sentry ? global.Sentry.remoteState() : null,
      baby: global.BabyMonitor ? global.BabyMonitor.remoteState() : null, // (the baby monitor: baby-monitor.js)
      timing: cams().timingState ? cams().timingState() : undefined,
      // (it can name plants and fungi in its cameras' pictures, when asked: the page's 🌿, with its own switch)
      plantNamer: !!(global.PlantNamer && cams().plantName),
      // (Pictures on its own screen: OAK cameras only, which a phone doesn't have.)
      mode: modeNow(), requirement: requirement(), screenPictures: onPhone ? undefined : cams().screenPictures(),
      available: { at: scanned.at, scanning: scanned.scanning, note: scanned.note, cameras: available() },
      system,
      ...roomState(),
    };
  }

  // This computer restarted, and its cameras' USB turned off and on (the device settings page):
  // what it can do ({ reboot, cameraReset }, electron/system-control.js), looked at now and then.
  let system = null;
  // Restart the app: a phone's page saves a take being recorded first, as Stop would (waited for
  // SAVE_WAIT_MS at most, so a page stuck recording restarts all the same); a computer's app
  // does that itself (electron/main.js).
  const SAVE_WAIT_MS = 120000;
  async function restartThisApp() {
    if (settings.phone && cams() && cams().isRecording()) await Promise.race([stopAndSave().catch(() => null), new Promise((r) => setTimeout(r, SAVE_WAIT_MS))]);
    return remote.restartApp();
  }
  function lookAtSystem() {
    if (remote && remote.system) remote.system().then((c) => (system = c || null), () => (system = null));
  }
  // ---------- room left: the space where takes are saved, the hours of takes it holds, the battery ----------
  // A take's bytes a second, each camera: its video (CameraVideo's rate at the quality picked,
  // with its sound), its hands in each motion format picked (two hands at 30 a second, measured:
  // JSON keeps every number in full), and on a computer its video again in the MCAP file, as
  // JPEG pictures (electron/mcap-video.js). Takes with fewer hands, or a stiller picture, come
  // out smaller: the takes saved here teach it by how much (remoteRoomRatio).
  const MOTION_BYTES = { json: 517000, csv: 38000, bvh: 12700, glb: 34000, c3d: 10100, trc: 15600, npz: 16300, mcap: 320000 }; // a hand's, a second
  const HANDS = 2;
  const MCAP_WIDTH = 960, MCAP_PIXEL_BYTES = 0.2;
  const GUESS_SIZE = [1280, 720]; // a camera that isn't running yet
  const ROOM_MS = 15000;
  const BUSY_MS = 5000; // CPU, GPU and memory: more often than the rest (2026-11-15)
  const LEARN_S = 20; // a take shorter than this is mostly its start (photos, the files' headers): not learnt from
  const LOW_HOURS = 1, LOW_BATTERY = 0.15; // less than this: said in red
  let space = null; // { free, total } where takes are saved
  let battery = null; // { level, charging, hoursLeft, hoursToFull }: null without one (or a power bank's)
  let takeRate = 0; // the take being recorded: its bytes a second, as guessed when it started
  const roomRatio = () => (Number(prefs.remoteRoomRatio) > 0 ? Number(prefs.remoteRoomRatio) : 1);

  // The cameras a take would record (running, else those picked and plugged in; all those picked
  // before they've first been looked for, and on a phone when a look found none: its own can't be
  // listed until its camera's been opened): each one's picture size, frame rate and whether its
  // hands are tracked.
  function takeCameras() {
    const unlisted = !scanned.at || (onPhone && !scanned.found.length);
    if (!cams().isActive()) return available().filter((c) => c.use && (c.present || unlisted)).map((c) => ({ width: GUESS_SIZE[0], height: GUESS_SIZE[1], fps: 0, tracking: c.tracking !== false }));
    const canvases = new Map(cams().previewSources().map((s) => [s.i, s.canvas]));
    return cams().remoteState().cameras.filter((c) => !c.error).map((c) => {
      const cv = canvases.get(c.index);
      return { width: (cv && cv.width) || GUESS_SIZE[0], height: (cv && cv.height) || GUESS_SIZE[1], fps: c.fps, tracking: c.tracking !== false };
    });
  }
  function rateOf(list) {
    const formats = (Array.isArray(prefs.motionFormats) ? prefs.motionFormats : ["json"]).filter((f) => MOTION_BYTES[f]);
    const hands = HANDS * formats.reduce((n, f) => n + MOTION_BYTES[f], 0);
    const video = remoteVideo() && global.CameraVideo && global.CameraVideo.bitsPerSecond;
    const mcap = video && !onPhone && formats.includes("mcap");
    return list.reduce((n, c) => {
      let b = c.tracking ? hands : 0;
      if (video) b += global.CameraVideo.bitsPerSecond({ width: c.width, height: c.height, fps: VIDEO_FPS, quality: remoteQuality(), sound: remoteSound() }) / 8;
      if (mcap) {
        const w = Math.min(MCAP_WIDTH, c.width);
        b += w * ((c.height * w) / c.width) * MCAP_PIXEL_BYTES * VIDEO_FPS;
      }
      return n + b;
    }, 0);
  }
  // Sentry's videos while it's on: each camera's at standard quality, at its frame rate (30 or
  // 60: sentry.js), with its sound or not.
  function sentryRate(list) {
    const s = prefs.sentry || {};
    if (!global.Sentry || !global.Sentry.isArmed || !global.Sentry.isArmed() || s.video === false || !global.CameraVideo || !global.CameraVideo.bitsPerSecond) return 0;
    const fps = (c) => (global.Sentry.videoFps ? global.Sentry.videoFps(c.fps) : VIDEO_FPS);
    return list.reduce((n, c) => n + global.CameraVideo.bitsPerSecond({ width: c.width, height: c.height, fps: fps(c), sound: s.sound !== false }) / 8, 0);
  }

  // The battery's time left: what the device says, else worked out from how far its level has
  // fallen since it was unplugged (DRAIN_LEVEL at least, over DRAIN_MS at least, the last
  // DRAIN_SPAN_MS of it), else (Android) what's left over how fast it's draining now, averaged,
  // if that's believable (some phones give milliamps for microamps).
  const DRAIN_LEVEL = 0.02, DRAIN_MS = 3 * 60000, DRAIN_SPAN_MS = 60 * 60000;
  let drain = [], current = 0;
  function batteryNow(b, now = Date.now()) {
    if (!b || !(b.level >= 0 && b.level <= 1)) {
      drain = [];
      return null;
    }
    const charging = !!b.charging;
    let hoursLeft = null;
    if (charging) {
      drain = [];
      current = 0;
    } else {
      drain.push({ at: now, level: b.level });
      while (drain.length > 2 && now - drain[1].at >= DRAIN_SPAN_MS) drain.shift();
      if (b.currentUa && b.chargeUah) current = current ? current * 0.7 + Math.abs(b.currentUa) * 0.3 : Math.abs(b.currentUa);
      const fell = drain[0].level - b.level, ms = now - drain[0].at;
      if (b.hoursLeft > 0) hoursLeft = b.hoursLeft;
      else if (fell >= DRAIN_LEVEL && ms >= DRAIN_MS) hoursLeft = (b.level / fell) * (ms / 3600000);
      else if (current && b.chargeUah / current >= 0.2 && b.chargeUah / current <= 100) hoursLeft = b.chargeUah / current;
    }
    return { level: b.level, charging, hoursLeft, hoursToFull: charging && b.hoursToFull > 0 ? b.hoursToFull : null };
  }
  // A computer's battery, from the browser (which says one without a battery is full and
  // plugged in: electron/storage.js says whether there is one).
  async function browserBattery() {
    try {
      const b = await navigator.getBattery();
      const hours = (s) => (Number.isFinite(s) && s > 0 ? s / 3600 : null);
      return { level: b.level, charging: b.charging, hoursLeft: hours(b.dischargingTime), hoursToFull: hours(b.chargingTime) };
    } catch {
      return null;
    }
  }
  // CPU, GPU and memory only (the computer reads them every second: electron/room-history.js).
  async function lookAtBusy() {
    if (!remote || !remote.storage) return;
    const r = await remote.storage().catch(() => null);
    if (!r) return;
    memory = cleanMemory(r.memory);
    busy = cleanBusy(r.busy);
    watchBusy();
    watchMemory();
    showRoom();
  }
  async function lookAtRoom() {
    if (!remote || !remote.storage) return;
    const r = await remote.storage().catch(() => null);
    space = r && r.free >= 0 && r.total > 0 ? { free: r.free, total: r.total } : null;
    battery = batteryNow(r && r.battery === true ? await browserBattery() : r && typeof r.battery === "object" ? r.battery : null);
    temp = cleanTemp(r && r.temperature);
    reserve = r && r.reserve && typeof r.reserve.on === "boolean" ? r.reserve : null;
    memory = cleanMemory(r && r.memory);
    busy = cleanBusy(r && r.busy);
    watchBusy();
    uptime = r && r.uptime > 0 ? { s: r.uptime, at: Date.now() } : null;
    countOnTime();
    watchHeat();
    watchMemory();
    watchBatteryReminder();
    showRoom();
  }

  const GB = 1e9;
  const bytesText = (n) => (n >= 100 * GB ? `${Math.round(n / GB)} GB` : n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
  // "about 5 h 20 min", "about 41 h", "about 6 days"
  function about(h) {
    const min = h * 60;
    if (min < 5) return "under 5 min";
    if (min < 60) return `about ${Math.round(min / 5) * 5} min`;
    if (h >= 48) return `about ${Math.round(h / 24)} days`;
    if (h >= 10) return `about ${Math.round(h)} h`;
    const m = Math.round(min / 10) * 10;
    return `about ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  }
  function spaceText(s) {
    const q = remoteQuality();
    const what = `${s.cameras} camera${s.cameras === 1 ? "" : "s"}, ${remoteVideo() ? `${q === "low" ? "small" : QUALITY_NAMES[q]} video` : "no video"}`;
    return [`${bytesText(s.free)} free of ${bytesText(s.total)}`, s.hours !== null && `${about(s.hours)} of takes (${what})`, s.sentryHours !== null && `${about(s.sentryHours)} of Sentry videos`].filter(Boolean).join(" · ");
  }
  // The device's temperature: its processor's (a computer that tells it: electron/storage.js), its
  // battery's (an Android phone: the only one it tells an app), or how warm it says it is (an
  // iPhone: no degrees). Too hot (HOT_C or more, until it's back under COOL_C; an Android phone
  // when it says its battery's overheating; an OAK camera's chip at HOT_C too) is said in red and
  // told of as Sentry's alerts are: the phones watching this computer read it in its state
  // (SentryWatchService.java), and Sentry's ntfy, while it's on, is sent it once each time.
  const HOT_C = 85, COOL_C = 80;
  const WARM_WORDS = { nominal: "normal", fair: "warm", serious: "hot", critical: "critical" };
  let temp = null; // { c, of: "processor" | "battery", overheat? } or { state } (an iPhone)
  // A Raspberry Pi on its PiSugar's own cell, the power on the PiSugar's socket gone
  // (electron/storage.js): { on, level?, volts? }; null where there's none.
  let reserve = null;
  const reserveText = (v) => `On its reserve battery${v.level >= 0 ? ` (${v.level}%)` : ""}: its power has run out or is unplugged`;
  // Memory: this computer's ({ total, available } bytes, where it can be told) and this app's own
  // ({ app, page }: all of it, and its biggest page). Too full (in red here and on the page, with
  // "restart the app"; told of as too hot is) once the computer has under FULL_LEFT of its
  // memory left for a program to have, or a page of this app holds over PAGE_FULL of it, and
  // until it's back past FULL_OVER / PAGE_OVER (so it isn't told again and again at the edge).
  // A computer that runs out stops whatever holds most: this app's page, on pi (2026-11-13: its
  // page was at 1 GB of pi's 4 after 20 hours, and every camera said "not started yet").
  const FULL_LEFT = 0.1, FULL_OVER = 0.15, PAGE_FULL = 0.3, PAGE_OVER = 0.25;
  let memory = null, memoryFull = false;
  function cleanMemory(v) {
    if (!v || typeof v !== "object") return null;
    const n = (x) => (Number.isFinite(x) && x >= 0 ? x : null);
    const out = { total: n(v.total), available: n(v.available), app: n(v.app), page: n(v.page) };
    if (!out.total || out.available === null) out.total = out.available = null;
    return out.total || out.app ? out : null;
  }
  const gb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
  function memoryText(v, full) {
    const used = v.total ? `${Math.round((1 - v.available / v.total) * 100)}% used` : "";
    const own = v.app ? `${rigApp ? "Remote Recording" : "Hand Tracker"} ${gb(v.app)}` : "";
    if (full) return `Memory nearly full (${[used, own].filter(Boolean).join(", ")}): restart the app`;
    return `Memory ${used}${used && own ? ` (${own})` : own}`;
  }
  // How busy the CPU and GPU are, with this app's share (electron/busy.js: percentages, each null
  // where it can't be told): "CPU 45% (Hand Tracker 20%) · GPU 30% (Hand Tracker 12%)". Numbers
  // only (2026-11-15: no red, no notification; Sentry and the cameras keep them busy).
  let busy = null;
  function cleanBusy(v) {
    if (!v || typeof v !== "object") return null;
    const n = (x) => (Number.isFinite(x) && x >= 0 && x <= 100 ? Math.round(x) : null);
    const out = { cpu: n(v.cpu), appCpu: n(v.appCpu), gpu: n(v.gpu), appGpu: n(v.appGpu), net: null };
    // (each network adapter's traffic, bytes a second: [{ name, down, up }])
    const rate = (x) => (Number.isFinite(x) && x >= 0 ? Math.round(x) : null);
    if (Array.isArray(v.net)) {
      const net = v.net
        .slice(0, 8)
        .filter((a) => a && typeof a.name === "string" && a.name && rate(a.down) !== null && rate(a.up) !== null)
        .map((a) => ({ name: a.name.slice(0, 40), down: rate(a.down), up: rate(a.up) }));
      if (net.length) out.net = net;
    }
    return Object.values(out).some((x) => x !== null) ? out : null;
  }
  // Each in red once the whole CPU (or GPU) has stayed over BUSY_HIGH % for BUSY_HIGH_MS (2026-11-15:
  // red only, no notification).
  const BUSY_HIGH = 90, BUSY_HIGH_MS = 60000;
  // (memory: the share of the computer's memory used, for the notification; told once until it's back under BUSY_CALM)
  const BUSY_CALM = 80;
  // The network: busy over NET_HIGH bytes a second (any adapter, received or sent; 2026-11-16: 5 MB/s), calm under 80% of it.
  const NET_HIGH = 5e6;
  const HIGH = { cpu: BUSY_HIGH, gpu: BUSY_HIGH, memory: BUSY_HIGH, net: NET_HIGH };
  const CALM = { cpu: BUSY_CALM, gpu: BUSY_CALM, memory: BUSY_CALM, net: NET_HIGH * 0.8 };
  const busySince = { cpu: null, gpu: null, memory: null, net: null }, busyTold = { cpu: false, gpu: false, memory: false, net: false };
  // The busiest adapter now: { name, v (bytes a second), way ("down" or "up") }, or null.
  function busiestAdapter() {
    let top = null;
    for (const a of (busy && busy.net) || []) for (const way of ["down", "up"]) if (!top || a[way] > top.v) top = { name: a.name, v: a[way], way };
    return top;
  }
  function watchBusy() {
    const now = Date.now();
    const used = memory && memory.total ? Math.round((1 - memory.available / memory.total) * 100) : null;
    const top = busiestAdapter();
    const value = { cpu: busy ? busy.cpu : null, gpu: busy ? busy.gpu : null, memory: used, net: top ? top.v : null };
    for (const k of ALERT_KINDS) {
      const v = value[k];
      busySince[k] = v !== null && v > HIGH[k] ? busySince[k] || now : null;
      if (v === null || v <= CALM[k]) busyTold[k] = false;
      if (busyHigh(k) && !busyTold[k]) {
        busyTold[k] = true;
        if (!alertOn(k) || !global.Sentry || !global.Sentry.tell) continue;
        if (k === "net") global.Sentry.tell("Network busy", `${top.name} at ${rateText(top.v)} ${top.way === "down" ? "received" : "sent"}, over ${rateText(NET_HIGH)} for a minute`).catch(() => {});
        else {
          const name = { cpu: "CPU", gpu: "GPU", memory: "Memory" }[k];
          global.Sentry.tell(`${name} busy`, `${name} at ${v}%, over ${BUSY_HIGH}% for a minute`).catch(() => {});
        }
      }
    }
  }
  // Bytes a second as people read them: "350 KB/s", "1.2 MB/s".
  const rateText = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(b >= 1e7 ? 0 : 1)} MB/s` : `${Math.round(b / 1e3)} KB/s`);
  const busyHigh = (k) => busySince[k] !== null && Date.now() - busySince[k] >= BUSY_HIGH_MS;
  // [[text, high], …]: the CPU's, then the GPU's (each only where it's known).
  function busyParts(v) {
    const name = rigApp ? "Remote Recording" : "Hand Tracker";
    const one = (label, all, own) =>
      all !== null ? `${label} ${all}%${own !== null ? ` (${name} ${own}%)` : ""}` : own !== null ? `${label}: ${name} ${own}%` : "";
    // Then each network adapter with traffic (at least 1 KB/s either way): "Wi-Fi ↓1.2 MB/s ↑35 KB/s", in red
    // (the busy one) once one has stayed over NET_HIGH for a minute.
    const net = (v.net || [])
      .filter((a) => a.down + a.up >= 1000)
      .map((a) => [`${a.name} ↓${rateText(a.down)} ↑${rateText(a.up)}`, busyHigh("net") && Math.max(a.down, a.up) > NET_HIGH]);
    return [[one("CPU", v.cpu, v.appCpu), busyHigh("cpu")], [one("GPU", v.gpu, v.appGpu), busyHigh("gpu")], ...net].filter(([t]) => t);
  }
  const busyText = (v) => busyParts(v).map(([t]) => t).join(" · ");
  function watchMemory() {
    if (!memory) return (memoryFull = false);
    const left = memory.total ? memory.available / memory.total : 1, page = memory.total && memory.page ? memory.page / memory.total : 0;
    const was = memoryFull;
    memoryFull = was ? left < FULL_OVER || page > PAGE_OVER : left < FULL_LEFT || page > PAGE_FULL;
    if (memoryFull && !was && alertOn("memory") && global.Sentry && global.Sentry.tell) global.Sentry.tell("Memory nearly full", memoryText(memory, true)).catch(() => {});
    return memoryFull;
  }
  const hot = new Set(); // too hot now: "device", or "chip:" and an OAK camera's name
  function cleanTemp(t) {
    if (t && Number.isFinite(t.c)) return t.of === "battery" ? { c: t.c, of: "battery", overheat: !!t.overheat } : { c: t.c, of: "processor" };
    return t && WARM_WORDS[t.state] ? { state: t.state } : null;
  }
  // Whether key is too hot now at c °C (or by its own say: overheat), newly so.
  function heat(key, c, overheat) {
    const was = hot.has(key);
    const now = typeof overheat === "boolean" ? overheat : c >= HOT_C || (was && c >= COOL_C);
    if (now) hot.add(key);
    else hot.delete(key);
    return now && !was;
  }
  function tempText(t, isHot) {
    if (t.state) return `Temperature: ${WARM_WORDS[t.state]}`;
    const c = `${Math.round(t.c)} °C`;
    return t.of === "battery" ? `Battery temperature: ${c}${isHot ? ", overheating" : ""}` : `Processor: ${c}${isHot ? ", too hot" : ""}`;
  }
  // How long it has been on since its battery was changed (its Reset), kept through restarts:
  // prefs.remoteOnTime = { base: the seconds from its starts before this one, boot: when this
  // start was (s), from: this start's seconds on when its count began (0, or when it was Reset),
  // last: this start's seconds on as last written, at: when that was (s) }, written each minute.
  // A start it didn't see the end of counts to its last minute. A new start: its seconds on went
  // back, or more time went by on the clock since the last write than it has been on (a clock put
  // right after it started moves its start time, but not that).
  let uptime = null; // { s, at }: the seconds it had been on since it started, and when that was read
  const sinceStart = () => (uptime ? uptime.s + (Date.now() - uptime.at) / 1000 : null);
  // The battery reminder keeps a count of its own the same way (prefs.remoteReminderTime), with
  // its own Reset (the time on's Reset resets it too: a new battery).
  const counted = (key) => (prefs[key] && typeof prefs[key] === "object" && Number.isFinite(prefs[key].base) ? prefs[key] : null);
  const onTime = () => counted("remoteOnTime");
  function countTime(key, reset = false) {
    const up = sinceStart();
    if (up === null) return;
    const now = Date.now() / 1000, boot = Math.round(now - up);
    let t = counted(key);
    if (reset || !t) t = { base: 0, boot, from: reset ? up : 0 };
    else if (up + 5 < t.last || (Math.abs(boot - t.boot) > 300 && up + 5 < now - t.at)) t = { base: t.base + Math.max(0, t.last - t.from), boot, from: 0 };
    else if (up - t.last < 60) return;
    setPref(key, { ...t, last: Math.round(up), at: Math.round(now) });
  }
  function countOnTime() {
    // (The reminder's own count, first time: it goes on from where it was, the counter's.)
    if (!counted("remoteReminderTime") && onTime()) setPref("remoteReminderTime", { ...onTime() });
    countTime("remoteOnTime");
    countTime("remoteReminderTime");
  }
  const countedFor = (key) => {
    const t = counted(key), up = sinceStart();
    return t && up !== null ? t.base + Math.max(0, up - t.from) : null;
  };
  const onFor = () => countedFor("remoteOnTime");
  const reminderFor = () => countedFor("remoteReminderTime");
  function onForText(s) {
    const min = Math.floor(s / 60), h = Math.floor(min / 60);
    return h >= 48 ? `${Math.floor(h / 24)} days ${h % 24} h` : h ? `${h} h ${min % 60} min` : `${min} min`;
  }
  // (A new or charged battery: the battery reminder counts from now too.)
  function resetOnTime() {
    countTime("remoteOnTime", true);
    resetReminder();
  }
  function resetReminder() {
    countTime("remoteReminderTime", true);
    setPref("remoteBatteryToldBoot", 0); // (the reminder can be told again)
    showSettings();
    showRoom();
  }

  // The battery reminder (a switch, off at first, for a rig on a battery): once it has been on
  // for its hours (its own count, from its own Reset: reminderFor), said in red and told once each
  // time it starts, through Sentry's ntfy and to the phones watching it.
  const batteryReminder = () => prefs.remoteBatteryReminder === true;
  // Its time: from 1 min to 99 h 59 min (an hours menu and a minutes menu), kept in hours.
  const REMINDER_MIN = 1 / 60, REMINDER_MAX = 99 + 59 / 60;
  const reminderClamp = (h) => Math.min(REMINDER_MAX, Math.max(REMINDER_MIN, h));
  const reminderHours = () => (Number(prefs.remoteBatteryHours) >= REMINDER_MIN ? Math.min(REMINDER_MAX, Number(prefs.remoteBatteryHours)) : 4);
  const reminderText = (h) => {
    const m = Math.round(h * 60);
    return m % 60 ? (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`) : `${m / 60} h`;
  };
  // The two menus (filled once), set to a time unless one is being picked from; -> the hours picked.
  function showReminderTime(hSel, mSel, hours) {
    if (!hSel || !mSel) return;
    for (const [sel, n] of [[hSel, 100], [mSel, 60]]) if (!sel.options.length) for (let i = 0; i < n; i++) sel.add(new Option(String(i), String(i)));
    if (document.activeElement === hSel || document.activeElement === mSel) return;
    const m = Math.round(hours * 60);
    hSel.value = String(Math.floor(m / 60));
    mSel.value = String(m % 60);
  }
  const reminderDue = () => batteryReminder() && reminderFor() >= reminderHours() * 3600;
  function watchBatteryReminder() {
    if (!reminderDue()) return;
    const boot = Date.now() / 1000 - sinceStart(); // (when it started)
    if (Math.abs(boot - (Number(prefs.remoteBatteryToldBoot) || 0)) < 300) return;
    setPref("remoteBatteryToldBoot", Math.round(boot));
    if (global.Sentry && global.Sentry.tell) global.Sentry.tell("Change the battery", `It has been on for ${about(reminderFor() / 3600)}: change or charge its battery`).catch(() => {});
  }

  // With each look at the room left: the device and its OAK cameras' chips; what's newly too hot
  // is told of (-> what was told).
  function watchHeat() {
    const told = [];
    if (temp && !temp.state) {
      if (heat("device", temp.c, temp.overheat)) told.push(temp.of === "battery" ? `The battery is overheating (${Math.round(temp.c)} °C)` : `The processor is at ${Math.round(temp.c)} °C`);
    } else hot.delete("device");
    const chips = cams() && cams().isActive() ? cams().remoteState().cameras.filter((c) => c.oak && typeof c.chipC === "number") : [];
    for (const c of chips) if (heat(`chip:${c.name}`, c.chipC)) told.push(`${c.name}'s OAK camera chip is at ${Math.round(c.chipC)} °C`);
    for (const k of hot) if (k.startsWith("chip:") && !chips.some((c) => `chip:${c.name}` === k)) hot.delete(k);
    for (const what of told) if (global.Sentry && global.Sentry.tell) global.Sentry.tell("Too hot", what).catch(() => {});
    return told;
  }
  function batteryText(b) {
    if (b.charging) return b.level >= 0.995 ? "Battery full, plugged in" : `Battery ${Math.round(b.level * 100)}%, charging${b.hoursToFull ? `: full in ${about(b.hoursToFull)}` : ""}`;
    return `Battery ${Math.round(b.level * 100)}%${b.hoursLeft ? `: ${about(b.hoursLeft)} left` : ", working out its time left…"}`;
  }
  // { storage: { free, total, hours, sentryHours, cameras, text, low }, battery: { level,
  // charging, hoursLeft, hoursToFull, text, low }, temperature: { c, of, overheat? | state, hot,
  // text } }, each only if it's known. While a take
  // records, its share is taken off (it's kept in memory until it's saved).
  function roomState(list = space ? takeCameras() : []) {
    const out = {};
    if (space) {
      const rate = rateOf(list) * roomRatio(), sentry = sentryRate(list);
      const free = Math.max(0, space.free - (cams().isRecording() ? takeRate * roomRatio() * cams().remoteState().elapsed_s : 0));
      const s = { free, total: space.total, hours: list.length && rate > 0 ? free / rate / 3600 : null, sentryHours: sentry > 0 ? free / sentry / 3600 : null, cameras: list.length };
      out.storage = { ...s, text: spaceText(s), low: s.hours !== null && s.hours < LOW_HOURS };
    }
    if (battery) out.battery = { ...battery, text: batteryText(battery), low: !battery.charging && battery.level < LOW_BATTERY };
    if (temp) out.temperature = { ...temp, hot: hot.has("device"), text: tempText(temp, hot.has("device")) };
    if (reserve) out.reserve = { ...reserve, text: reserve.on ? reserveText(reserve) : "" };
    if (memory) out.memory = { ...memory, full: memoryFull, text: memoryText(memory, memoryFull) };
    if (busy) out.busy = { ...busy, text: busyText(busy), parts: busyParts(busy) };
    if (uptime && onTime()) out.onTime = { s: Math.round(onFor()), text: `On for ${onForText(onFor())} since the battery was changed` };
    if (uptime && counted("remoteReminderTime")) {
      const s = reminderFor();
      out.batteryReminder = { on: batteryReminder(), hours: reminderHours(), s: Math.round(s), counted: `${onForText(s)} so far`, due: reminderDue(),
        text: reminderDue() ? `On for ${about(s / 3600)}: change or charge the battery` : "" };
    }
    return out;
  }
  let shownRoom = "";
  function showRoom(r = roomState()) {
    if ($("remoteOnTimeRow")) {
      $("remoteOnTimeRow").hidden = !r.onTime;
      if (r.onTime) $("remoteOnTime").textContent = r.onTime.text;
    }
    if ($("remoteReminderCount")) $("remoteReminderCount").textContent = r.batteryReminder ? `(${r.batteryReminder.counted})` : "";
    const parts = [r.storage && ["Space: " + r.storage.text, r.storage.low], r.battery && [r.battery.text, r.battery.low], r.temperature && [r.temperature.text, r.temperature.hot],
      r.reserve && r.reserve.on && [r.reserve.text, true], r.memory && [r.memory.text, r.memory.full], ...(r.busy ? r.busy.parts : []), r.batteryReminder && r.batteryReminder.due && [r.batteryReminder.text, true]].filter(Boolean);
    if (!$("remoteRoom") || JSON.stringify(parts) === shownRoom) return;
    shownRoom = JSON.stringify(parts);
    $("remoteRoomRow").hidden = !parts.length;
    $("remoteRoom").replaceChildren(...parts.flatMap(([text, low], i) => {
      const span = Object.assign(document.createElement("span"), { textContent: text, className: low ? "err" : "" });
      return i ? [" · ", span] : [span];
    }));
  }
  // A take saved here: how big it came out against the guess (the computer lists its takes'
  // sizes; a phone doesn't), to guess better next time.
  async function learnRoom(name, seconds, rate) {
    if (remote.takes && seconds >= LEARN_S && rate > 0) {
      const t = (((await remote.takes().catch(() => null)) || {}).takes || []).find((x) => x.id === name);
      if (t && t.size > 0) {
        const ratio = Math.min(4, Math.max(0.05, t.size / (rate * seconds)));
        setPref("remoteRoomRatio", Math.round((Number(prefs.remoteRoomRatio) > 0 ? (Number(prefs.remoteRoomRatio) + ratio) / 2 : ratio) * 1000) / 1000);
      }
    }
    await lookAtRoom();
  }

  function push() {
    if (!on) return;
    const st = state();
    showRoom(st);
    remote.setState(st);
  }
  function startState() {
    if (stateTimer) return;
    push();
    stateTimer = setInterval(push, STATE_MS);
  }
  function stopState() {
    clearInterval(stateTimer);
    stateTimer = null;
    setPreviews(false);
  }

  // Each camera's picture (its tracker's canvas, so the hands are drawn), small, while asked
  // for, each about 15 times a second; or only the one looked at full screen, bigger, about 30.
  // want: { on, focus } (or just on/off).
  const small = document.createElement("canvas");
  let focus = null;
  let previewsOn = false, previewMs = PREVIEW_MS, previewRun = 0;
  // How often the cameras' pictures are made (the tiles draw them only as often as needed).
  const wantPictures = () => cams() && cams().setPreviewWant(focus !== null ? { on: previewsOn, focus, ms: PREVIEW_MS, focusMs: previewMs } : { on: previewsOn, focus: null, ms: previewMs, focusMs: FOCUS_MS });
  function setPreviews(want) {
    const w = want && typeof want === "object" ? want : { on: !!want, focus: null };
    focus = w.on && Number.isInteger(w.focus) ? w.focus : null;
    light = Number.isInteger(w.light) ? Math.min(FOCUS_LOOKS.length - 1, Math.max(0, w.light)) : 0;
    previewsOn = !!w.on;
    previewMs = focus !== null ? FOCUS_MS : PREVIEW_MS;
    wantPictures();
    clearTimeout(previewTimer);
    const run = ++previewRun;
    previewTimer = previewsOn ? setTimeout(() => previewRound(run), 0) : null;
  }
  // A round of previews, then the next as soon as allowed: each camera's about 15 times a
  // second (full screen 30), unless a round takes long (four cameras on a Raspberry Pi): then as often as keeps
  // making them under PREVIEW_SHARE of the time.
  async function previewRound(run) {
    const t0 = performance.now();
    await sendPreviews();
    if (run !== previewRun || !previewsOn) return;
    const took = performance.now() - t0;
    // (With the JPEGs made in the worker, waiting for them hardly holds up the page: so the next
    // round as soon as they're made, up to 15 a second each (full screen: the camera's 30), not
    // twice as long after. Four cameras on a Raspberry Pi 5 got 8 a second each with the rest
    // between rounds, measured 2026-11-10.)
    const share = encoder && !encoderOff ? 1 : PREVIEW_SHARE;
    const ms = Math.min(1000, Math.max(focus !== null ? FOCUS_MS : PREVIEW_MS, took / share));
    const changed = Math.abs(ms - previewMs) > 10;
    previewMs = ms;
    if (changed) wantPictures();
    previewTimer = setTimeout(() => previewRound(run), Math.max(0, ms - took));
  }
  // Each preview's JPEG made in a worker (an OffscreenCanvas) where it can be: made here, it
  // holds up the page for as long (about 20 ms full screen on a Raspberry Pi 5), and the
  // cameras' frames that come meanwhile are dropped. Else here, on a canvas.
  let encoder = null, encoderOff = false, encodeId = 0;
  const encoding = new Map(); // id -> resolve
  function workerEncoder() {
    if (encoder || encoderOff) return encoder;
    if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap !== "function" || typeof Worker === "undefined") {
      encoderOff = true;
      return null;
    }
    try {
      const src = `onmessage = async (e) => {
        const { id, bmp, w, h, q } = e.data;
        try {
          const c = new OffscreenCanvas(w, h);
          c.getContext("2d").drawImage(bmp, 0, 0, w, h);
          bmp.close();
          const b = await c.convertToBlob({ type: "image/jpeg", quality: q });
          const buf = await b.arrayBuffer();
          postMessage({ id, buf }, [buf]);
        } catch (err) {
          postMessage({ id, error: String(err) });
        }
      };`;
      encoder = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      encoder.onmessage = (e) => {
        const done = encoding.get(e.data.id);
        encoding.delete(e.data.id);
        if (done) done(e.data);
      };
      encoder.onerror = () => {
        encoderOff = true;
        for (const done of encoding.values()) done({ error: "the worker stopped" });
        encoding.clear();
      };
    } catch {
      encoderOff = true;
      encoder = null;
    }
    return encoder;
  }
  async function jpegOf(canvas, w, h, quality) {
    const worker = workerEncoder();
    if (worker) {
      try {
        const bmp = await createImageBitmap(canvas);
        const id = ++encodeId;
        const r = await new Promise((resolve) => {
          encoding.set(id, resolve);
          worker.postMessage({ id, bmp, w, h, q: quality }, [bmp]);
        });
        if (r.buf) return new Uint8Array(r.buf);
      } catch {
        // (here instead, this once)
      }
    }
    small.width = w;
    small.height = h;
    small.getContext("2d").drawImage(canvas, 0, 0, w, h);
    const blob = await new Promise((r) => small.toBlob(r, "image/jpeg", quality));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }
  let sending = false;
  async function sendPreviews() {
    if (sending) return;
    sending = true;
    try {
      const [focusWidth, focusQuality] = FOCUS_LOOKS[light];
      const make = async ({ i, canvas }) => {
        if (!canvas || !canvas.width || !canvas.height || (focus !== null && i !== focus)) return null;
        const w = Math.min(focus !== null ? focusWidth : PREVIEW_WIDTH, canvas.width);
        const jpeg = await jpegOf(canvas, w, Math.round((w * canvas.height) / canvas.width), focus !== null ? focusQuality : 0.6);
        return jpeg ? { i, jpeg } : null;
      };
      // In the worker the cameras' JPEGs are made at the same time; on this page's own canvas
      // (no worker), one after another.
      let out = [];
      if (workerEncoder()) out = await Promise.all(cams().previewSources().map((c) => make(c).catch(() => null)));
      else for (const c of cams().previewSources()) out.push(await make(c));
      out = out.filter(Boolean);
      if (out.length) remote.sendPreviews(out);
    } catch {
      // a tile going away meanwhile: the next round has the rest
    } finally {
      sending = false;
    }
  }

  // ---------- the cameras it can start, and the mode ----------
  const MODES = { ego: ["head", "chest", "wrist_left", "wrist_right"], stereo: ["head"], freeform: [] };
  const MODE_NAMES = { ego: "Ego", stereo: "Stereo", freeform: "Freeform" };
  const modeNow = () => (MODES[prefs.remoteMode] ? prefs.remoteMode : "freeform");

  // The last look for cameras: { at, scanning, note, found: [{ id, label }] }.
  let scanned = { at: 0, scanning: false, note: "", found: [] };
  let scanning = null;
  let notice = null; // { at, message }: what went wrong in the background, for the page to say
  const labels = {}; // camera id -> its label when last found (for one picked that's gone)

  const oakLabel = (id, port) => `Luxonis ${(prefs.oakNames || {})[id] || "OAK camera"}${port ? ` (USB ${port})` : ""} …${id.slice(-6)}`;
  const labelOf = (id) => labels[id] || (id.startsWith("oak:") ? oakLabel(id.slice(4)) : id.startsWith("kinect:") ? `Kinect for Xbox ${id.startsWith("kinect:360-") ? "360" : "One"} (${id.slice(-4)})` : id.startsWith("ps4:") ? `PlayStation 4 camera (USB ${id.slice(4)})` : id.startsWith("cam:") ? id.slice(4) : "Webcam");
  // Picked: every camera found, up to four (those picked before first, then OAK cameras), except
  // one unticked here or in Several cameras; one picked that isn't plugged in is still listed
  // (if there's room). Only the picked ones start.
  function pickedIds() {
    // (On a phone, cameras picked by a device id from before are gone: it changes every start.)
    const saved = (Array.isArray(prefs.multiCameras) ? prefs.multiCameras : []).filter((id) => !onPhone || /^(cam|oak):/.test(id));
    const off = Array.isArray(prefs.multiCamerasOff) ? prefs.multiCamerasOff : [];
    const found = scanned.found.map((c) => c.id);
    const present = [...saved.filter((id) => found.includes(id)), ...found.filter((id) => !saved.includes(id) && !off.includes(id))];
    return [...present.slice(0, MAX_CAMERAS), ...saved.filter((id) => !found.includes(id))].slice(0, MAX_CAMERAS);
  }

  // The cameras plugged in now: OAK cameras ("oak:<id>", once OAK support is set up), then
  // webcams. What stops OAK cameras being listed is said (it isn't the same as none).
  async function findCameras(wanted) {
    const found = [];
    let note = "";
    if (global.OakSource && OakSource.available() && global.desktop && desktop.oak) {
      let status = null;
      try {
        status = await desktop.oak.status();
      } catch (err) {
        note = `OAK cameras: ${errText(err)}`;
      }
      if (status && !status.ready) note = "OAK cameras need a one-time setup on the computer first (Several cameras… → Set up OAK support).";
      if (status && status.ready) {
        // One in use here isn't listed: the main window's and the small picture's are told from their ids, and carry on.
        // (The main window's was let go for this look until 2026-12-23, and never taken back: its picture stood still
        // once the Cameras card came into sight. One that hasn't said which it is yet is let go, and taken back after.)
        const mainOak = OakSource.isActive() ? OakSource.info().id : "";
        const inUse = [mainOak ? `oak:${mainOak}` : "", (cams().previewing && cams().previewing()) || ""].filter((id) => id.startsWith("oak:"));
        const aside = OakSource.isActive() && !mainOak;
        if (aside) {
          cams().borrowOak();
          await sleep(2500);
        }
        // A camera just let go restarts for a few seconds and isn't listed meanwhile, so a
        // picked one that's missing is looked for again before it counts as unplugged.
        const wantOak = wanted.filter((id) => id.startsWith("oak:") && !inUse.includes(id));
        let devices = [], silent = [];
        for (let tries = 0; tries < 3; tries++) {
          try {
            ({ devices, silent } = await desktop.oak.list({ detail: true }));
            note = "";
          } catch (err) {
            devices = [];
            silent = [];
            note = `OAK cameras: ${errText(err)}`;
          }
          if (wantOak.every((id) => devices.some((d) => `oak:${d.id}` === id))) break;
          await sleep(1500);
        }
        for (const d of devices) found.push({ id: `oak:${d.id}`, label: oakLabel(d.id, d.name) });
        for (const id of inUse) if (!found.some((c) => c.id === id)) found.push({ id, label: labelOf(id) });
        if (aside) cams().giveBack();
        // One plugged in that didn't answer is said, rather than just missing.
        if (silent.length) note = OakSource.silentNote(silent);
      }
    }
    // Kinects (the Linux and Windows app: electron/kinect.js).
    if (cams().kinectAvailable && (await cams().kinectAvailable().catch(() => false))) {
      for (const k of await desktop.kinect.list().catch(() => [])) found.push({ id: `kinect:${k.id}`, label: `Kinect for Xbox ${k.model === "360" ? "360" : "One"} (${k.id.slice(-4)})` });
    }
    // PS4 cameras (the Linux and Windows app: electron/ps4cam.js); one needing the one-time setup or
    // its firmware file is said.
    if (global.desktop && desktop.ps4cam && (await desktop.ps4cam.available().catch(() => ({ ok: false }))).ok) {
      const ps4 = await desktop.ps4cam.list().catch(() => ({ devices: [] }));
      for (const d of ps4.devices || []) found.push({ id: `ps4:${d.id}`, label: `PlayStation 4 camera (USB ${d.id})` });
      if (ps4.setup) note = [note, "A PlayStation 4 camera needs a one-time setup on the computer first (Several cameras… → Set up PS4 camera support)."].filter(Boolean).join(" ");
      else if ((ps4.devices || []).some((d) => !d.ready) && !ps4.firmware) note = [note, "The PlayStation 4 camera needs its firmware file, chosen once on the computer (its ⚙ → Choose…)."].filter(Boolean).join(" ");
    }
    for (const c of await HandTracker.listCameras().catch(() => [])) if (c.deviceId) found.push({ id: cams().keyOf(c), label: c.label });
    for (const c of found) labels[c.id] = c.label;
    return { found, note };
  }

  // A fresh look (not while the cameras run: those are what there is).
  function scan() {
    if (scanning) return scanning;
    if (cams().isActive()) return Promise.resolve();
    scanned = { ...scanned, scanning: true };
    push();
    scanning = findCameras(pickedIds())
      .then(({ found, note }) => (scanned = { at: Date.now(), scanning: false, note, found }))
      .catch((err) => (scanned = { ...scanned, at: Date.now(), scanning: false, note: errText(err) }))
      .finally(() => {
        scanning = null;
        push();
      });
    return scanning;
  }

  // The list the page shows: each camera found and each picked one that isn't, whether it's
  // picked and its role (the picked ones that are plugged in get theirs as Several cameras
  // gives them: saved, else from the name, else the next free one).
  function available() {
    const picked = pickedIds();
    const list = scanned.found.map((c) => ({ ...c, present: true }));
    // (One running in a tile is plugged in, whatever the last look found: a Kinect still starting then, say.)
    const running = cams().runningIds ? cams().runningIds() : [];
    for (const id of [...picked, ...running]) if (!list.some((c) => c.id === id)) list.push({ id, label: labelOf(id), present: running.includes(id) });
    const saved = prefs.multiCameraRoles || {};
    const starting = picked.filter((id) => list.some((c) => c.id === id && c.present));
    const roles = CameraRoles.assign(starting.map((id) => ({ name: labelOf(id), saved: saved[id] })));
    const used = new Set(roles.filter(Boolean));
    return list.map((c) => {
      const i = starting.indexOf(c.id);
      const role = i >= 0 ? roles[i] : saved[c.id] && !used.has(saved[c.id]) ? saved[c.id] : "";
      // An OAK camera's own settings (and what it has, once it's run), for the page to show and change.
      const oak = c.id.startsWith("oak:") && cams().oakSettings ? { oak: cams().oakSettings(c.id) } : c.id.startsWith("kinect:") && cams().kinectSettings ? { kinect: cams().kinectSettings(c.id) }
        : c.id.startsWith("ps4:") && cams().ps4Settings ? { ps4: cams().ps4Settings(c.id) } : {};
      const tracking = cams().tracking ? cams().tracking(c.id) : true; // (its own Hand tracking switch)
      // Sentry's second look: its own switch, for a camera that doesn't find objects itself.
      const second = !c.id.startsWith("oak:") && cams().secondLook ? { secondLook: cams().secondLook(c.id) } : {};
      // A webcam's full screen as video (H.264 made here while a page plays it): its own switch.
      const video = !/^(oak|kinect|ps4):/.test(c.id) && cams().cameraVideo ? { video: cams().cameraVideo(c.id) } : {};
      // A webcam's own settings (every USB camera's, 2026-11-30): its hand model, picture, night vision, objects and controls.
      const webcam = !/^(oak|kinect|ps4):/.test(c.id) && cams().webcamSettings ? { webcam: cams().webcamSettings(c.id) } : {};
      return { id: c.id, label: c.label, present: c.present, use: picked.includes(c.id), role, tracking, ...oak, ...second, ...video, ...webcam };
    });
  }

  // One camera picked or not, or given a role (a camera that had that role takes its old one).
  // tracking: its own Hand tracking switch (a running OAK camera starts again with or without
  // its hand models); secondLook: its Sentry's second look switch; video: a webcam's full screen as
  // video (H.264 made on this computer while a page plays it).
  function pick({ id, use, role, tracking, secondLook, video }) {
    const list = available();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return { ok: false, message: "That camera isn't plugged in any more." };
    if (typeof video === "boolean") {
      if (!cams().setCameraVideo || /^(oak|kinect|ps4):/.test(id)) return { ok: false, message: "This camera's full screen can't be made into video here." };
      cams().setCameraVideo(id, video);
      return { ok: true, message: `Full screen as video is ${video ? "on" : "off"} for ${labelOf(id)}${video ? " (made on this computer while it's played)" : ""}.` };
    }
    if (typeof secondLook === "boolean") {
      if (!cams().setSecondLook || id.startsWith("oak:")) return { ok: false, message: "This camera has no second look to turn on or off." };
      cams().setSecondLook(id, secondLook);
      return { ok: true, message: `Sentry's second look is ${secondLook ? "on" : "off"} for ${labelOf(id)}.` };
    }
    if (typeof tracking === "boolean") {
      if (!cams().setTracking) return { ok: false, message: "Hand tracking can't be turned off here." };
      cams().setTracking(id, tracking);
      const restarts = id.startsWith("oak:") && cams().isActive() && pickedIds().includes(id);
      return { ok: true, message: `Hand tracking is ${tracking ? "on" : "off"} for ${labelOf(id)}${restarts ? " (it starts again, a few seconds)" : ""}.` };
    }
    if (typeof use === "boolean") {
      const picked = pickedIds().filter((x) => x !== id);
      if (use && picked.filter((x) => list.some((c) => c.id === x && c.present)).length >= MAX_CAMERAS) return { ok: false, message: `At most ${MAX_CAMERAS} cameras.` };
      setPref("multiCameras", use ? [...picked, id] : picked);
      // Unticked stays unticked (a camera never unticked is picked by itself when it's found).
      const off = (prefs.multiCamerasOff || []).filter((x) => x !== id);
      setPref("multiCamerasOff", use ? off : [...off, id]);
    }
    if (role !== undefined) {
      const roles = CameraRoles.pick(list.map((c) => c.role), i, role);
      const saved = { ...(prefs.multiCameraRoles || {}) };
      // Only this camera's role and the one it took it from (a camera merely shown with no role
      // isn't set to "No role", which would stay).
      list.forEach((c, j) => {
        if (j === i || roles[j] !== c.role) saved[c.id] = roles[j];
      });
      setPref("multiCameraRoles", saved);
    }
    return { ok: true, message: "" };
  }

  // Whether the cameras are what the mode needs: those picked and plugged in (cameras off),
  // those running (on; running: only the ones already sending pictures).
  function requirement({ running = false } = {}) {
    const mode = modeNow();
    const on = cams().isActive();
    if (!on && (scanned.scanning || !scanned.at)) return { ok: false, missing: [], message: "Looking for cameras…" };
    const roles = on
      ? cams().remoteState().cameras.filter((c) => !c.error && (!running || c.fps > 0)).map((c) => c.roleId)
      : available().filter((c) => c.use && c.present).map((c) => c.role);
    const missing = MODES[mode].filter((r) => !roles.includes(r));
    if (!roles.length) return { ok: false, missing, message: on ? "No camera is running." : "Pick a camera that's plugged in." };
    if (missing.length) {
      const which = listOf(missing.map((r) => CameraRoles.label(r)));
      return { ok: false, missing, message: `${MODE_NAMES[mode]} needs ${missing.length === 1 ? "a" : "the"} ${which} camera${missing.length > 1 ? "s" : ""}${on ? " running" : ""}.` };
    }
    return { ok: true, missing: [], message: "" };
  }

  // ---------- what the phone asks for ----------
  async function startCameras() {
    if (cams().isActive()) return;
    if (cams().endPreview) cams().endPreview(); // (the small picture's camera: free for them)
    await scan(); // a fresh look: one may have come or gone
    const need = requirement();
    if (!need.ok) throw new Error(need.message);
    await cams().start(available().filter((c) => c.use && c.present).map((c) => c.id));
  }

  // Until every camera runs (or says why it can't).
  async function camerasReady(ms = 90000) {
    for (let t = 0; t < ms; t += 500) {
      const list = cams().remoteState().cameras;
      if (list.length && list.every((c) => c.fps > 0 || c.error)) return list.some((c) => c.fps > 0);
      await sleep(500);
    }
    return false;
  }

  async function startRecording() {
    // A take nobody exported is saved first (nobody may be here to say whether to keep it).
    if (app.hasUnsavedMotion()) {
      const saved = await app.saveMotionNow();
      if (saved && !saved.ok) return { ok: false, message: `The last take couldn't be saved, so a new one wasn't started: ${saved.message}` };
    }
    const r = await cams().startRecording();
    if (r.ok) {
      takeRate = rateOf(takeCameras());
      startVideos();
      takePhotos().catch(() => {});
    }
    return r;
  }

  // A photo from each camera as the take starts: what it sees (the picture its hands are found
  // in, without them drawn, as Sentry's photos are), saved beside the take with its videos.
  async function takePhotos() {
    photos = [];
    if (!remotePhoto()) return;
    const state = cams().remoteState().cameras;
    const views = cams().sentryViews ? cams().sentryViews() : [];
    for (const src of cams().previewSources()) {
      const cam = state.find((c) => c.index === src.i);
      if (!cam || cam.error) continue;
      let image = null;
      try {
        image = views[src.i] ? views[src.i].frame() : null;
      } catch {
        image = null;
      }
      image = image && (image.videoWidth || image.width) ? image : src.canvas; // (else as it's drawn)
      const blob = image ? await photoJpeg(image).catch(() => null) : null;
      if (blob && blob.size) photos.push({ role: cam.role || cam.name, blob });
    }
  }
  function photoJpeg(image) {
    const w = image.videoWidth || image.width, h = image.videoHeight || image.height;
    if (!w || !h) return Promise.reject(new Error("no picture"));
    const c = document.createElement("canvas");
    Object.assign(c, { width: w, height: h });
    c.getContext("2d").drawImage(image, 0, 0, w, h);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("no picture"))), "image/jpeg", 0.9));
  }
  // Saved beside the take: <take>-photo-<role>.jpg. -> the files' names.
  async function savePhotos(baseName) {
    const list = photos;
    photos = [];
    const saved = [];
    for (const { role, blob } of list) {
      if (!host) break;
      const slug = String(role).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera";
      try {
        const res = await host.remote.saveTake({ baseName, files: [{ format: "jpg", suffix: `-photo-${slug}`.slice(0, 24), ext: "jpg", data: new Uint8Array(await blob.arrayBuffer()) }] });
        const r = (res.results || [])[0];
        if (r && r.ok) saved.push(r.path.split(/[\\/]/).pop());
      } catch {
        // (the take's result says what was saved)
      }
    }
    return saved;
  }

  // Each camera's video, while a take records (its picture as drawn, with the hands), at up to
  // VIDEO_FPS: a camera gives as many as its tracking does (each picture is drawn with its hands).
  // In the desktop app with ffmpeg (2026-11-26), the picture is recorded clean and its labels as a layer of their
  // own (label-layers.js): once saved, <take>-video-<role>.mkv with them as tracks, and "… (labels).mp4" with
  // them drawn in. Phones keep them drawn in.
  const VIDEO_FPS = 30;
  const labelsSink = () => (host && host.remote && host.remote.labels && global.LabelLayers && global.LabelLayers.ready(host.remote.labels) ? host.remote.labels : null);
  function startVideos() {
    stopVideos(false);
    if (!remoteVideo() || !global.CameraVideo || !global.CameraVideo.supported()) return;
    const state = cams().remoteState().cameras;
    const views = cams().sentryViews ? cams().sentryViews() : [];
    for (const src of cams().previewSources()) {
      const cam = state.find((c) => c.index === src.i);
      if (!src.canvas || !cam || cam.error) continue;
      const view = views[src.i];
      let layer = null;
      try {
        if (view && view.want) view.want(true);
        layer = labelsSink() ? global.LabelLayers.record(src.canvas, labelsSink()) : null;
        // (in the desktop app written to disk as it's recorded, not held in memory)
        const rec = global.CameraVideo.start({ canvas: layer ? layer.canvas : src.canvas, fps: VIDEO_FPS, audio: remoteSound(), preferMp4: true, quality: remoteQuality(), file: host && host.remote && host.remote.clip ? host.remote.clip : null });
        videos.push({ role: cam.role || cam.name, roleId: cam.roleId || "", rec, view, layer });
      } catch (err) {
        if (layer) layer.discard().catch(() => {});
        if (view && view.want) view.want(false);
        notice = { at: Date.now(), message: `${cam.role || cam.name}'s video didn't start: ${errText(err)}` };
      }
    }
  }
  // -> [{ role, clip, labels }] (clip null if it failed; labels: its labels' id, label-layers.js); keep false:
  // they're thrown away.
  async function stopVideos(keep = true) {
    const list = videos;
    videos = [];
    const out = [];
    for (const v of list) {
      if (v.view && v.view.want) v.view.want(false);
      try {
        if (!keep) {
          if (v.layer) await v.layer.discard().catch(() => {});
          await v.rec.discard();
          continue;
        }
        const clip = await v.rec.stop();
        const labels = v.layer ? await v.layer.stop().catch(() => null) : null;
        out.push({ role: v.role, roleId: v.roleId, clip, labels });
      } catch {
        if (v.layer) await v.layer.discard().catch(() => {});
        if (keep) out.push({ role: v.role, roleId: v.roleId, clip: null });
      }
    }
    return out;
  }
  // Saved beside the take: <take>-video-<role>. -> the files' names; into: each one saved, for
  // the take's MCAP file and its list of videos ({ path, name, roleId, startMs }).
  // layers: each one saved with its labels as a layer of their own ({ path }), for finishLabels.
  async function saveVideos(baseName, list, into = [], layers = []) {
    const saved = [];
    for (const { role, roleId, clip, labels } of list) {
      const dropLabels = () => (labels && host && host.remote.labels ? host.remote.labels.discard(labels).catch(() => {}) : null);
      if (!clip || !host) {
        await dropLabels();
        continue;
      }
      if (!clip.size) {
        if (clip.fileId !== null && host.remote.clip) await host.remote.clip.discard(clip.fileId).catch(() => {});
        await dropLabels();
        continue;
      }
      const slug = String(role).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "camera";
      try {
        const body = clip.fileId !== null ? { clipId: clip.fileId } : { data: new Uint8Array(await clip.blob.arrayBuffer()) };
        const res = await host.remote.saveTake({ baseName, files: [{ format: clip.ext, suffix: `-video-${slug}`.slice(0, 24), ext: clip.ext, ...body, mimeType: clip.mimeType, ...(labels ? { labels } : {}) }] });
        const r = (res.results || [])[0];
        if (r && r.ok) {
          saved.push(r.path.split(/[\\/]/).pop());
          if (clip.startedAt) into.push({ path: r.path, name: role, roleId: roleId || "", startMs: clip.startedAt });
          if (labels) layers.push({ path: r.path });
        } else await dropLabels();
      } catch {
        // (the take's result says what was saved)
        await dropLabels();
      }
    }
    return saved;
  }
  // The take saved: its clips with their labels as a layer of their own made into their .mkv and labelled copy now
  // (in the background; the take's JSON then lists the .mkv). jsonName: its JSON's name, if any.
  function finishLabels(layers, jsonName) {
    const paths = layers.map((v) => v.path);
    if (paths.length && host && host.remote && host.remote.labels) host.remote.labels.finish({ paths, json: jsonName || null }).catch(() => {});
  }

  // The take gets the details it started with (they can't change meanwhile) and its length,
  // from Start to Stop, as metadata and in its name. Saving says so (no take's details are changed
  // meanwhile).
  async function stopAndSave() {
    saving = true;
    push();
    try {
      return await saveTake();
    } finally {
      saving = false;
      push();
    }
  }
  async function saveTake() {
    const d = takeDetails || details();
    const seconds = Math.round(cams().remoteState().elapsed_s * 100) / 100;
    const startedAt = Date.now() - seconds * 1000;
    const take = await cams().stopRecording(true, { metadata: { ...d, length: lengthText(seconds), length_s: seconds } });
    const clips = await stopVideos(true);
    const at = new Date().toISOString();
    const name = takeName(d, (take && take.recorded_at) || startedAt, seconds);
    const withTake = [], layers = [];
    const videoFiles = [...(await saveVideos(name, clips, withTake, layers)), ...(await savePhotos(name))];
    // Each Kinect's depth, infrared, colour and sound, saved beside it as they were kept.
    const kinect = cams().saveKinect ? await cams().saveKinect(name).catch(() => []) : [];
    for (const f of kinect) {
      videoFiles.push(f.path.split(/[\\/]/).pop());
      if (f.times) videoFiles.push(f.times.split(/[\\/]/).pop());
      if (["depth", "ir", "color"].includes(f.kind) && f.startMs) withTake.push({ path: f.path, name: f.name, startMs: f.startMs, kind: f.kind, times: f.times });
    }
    if (!take) {
      takeDetails = null;
      finishLabels(layers, null);
      lastTake = videoFiles.length
        ? { ok: true, at, files: videoFiles, duration: seconds, hands: 0, details: d }
        : { ok: false, at, message: "No hands were recorded, so nothing was saved." };
      return { ok: lastTake.ok, message: videoFiles.length ? `No hands were recorded; saved ${videoFiles.join(", ")}` : lastTake.message };
    }
    // Each camera's video in the take's JSON, with when it started on the take's clock (seconds: the
    // Recording Converter's grid video lines them up so).
    const t0 = Date.parse(take.recorded_at);
    const own = withTake.filter((v) => !v.kind);
    if (own.length && Number.isFinite(t0)) {
      take.videos = own.map((v) => ({ file: v.path.split(/[\\/]/).pop(), camera: v.name, role: v.roleId || null, start_s: Math.round(v.startMs - t0) / 1000 }));
    }
    const saved = await app.saveMotionNow(name, withTake);
    // (now its clips' .mkv and labelled copies: its JSON, saved, lists them once they're made)
    finishLabels(layers, saved && saved.ok ? (saved.files || []).find((f) => /\.json$/i.test(String(f))) || null : null);
    takeDetails = null; // saved: the next take can have others
    lastTake = saved && saved.ok
      ? { ok: true, at, files: [...saved.files, ...videoFiles], dir: saved.dir, duration: seconds, hands: take.hands.length, details: d }
      : { ok: false, at, message: `Recorded, but not saved: ${(saved && saved.message) || "export it on the computer"}${videoFiles.length ? ` (these were: ${videoFiles.join(", ")})` : ""}` };
    learnRoom(name, lastTake.ok ? seconds : 0, takeRate).catch(() => {});
    return { ok: lastTake.ok, message: lastTake.ok ? `Saved ${lastTake.files.join(", ")}` : lastTake.message };
  }

  // Runs a step in the background (starting cameras takes a while), showing what's going on.
  function inBackground(text, work) {
    pending = text;
    push();
    work()
      .catch((err) => (notice = { at: Date.now(), message: errText(err) }))
      .finally(() => {
        pending = "";
        push();
      });
  }

  // Sentry left on when the app last closed (a restart, a power cut): its cameras start again as
  // the app opens, once it's settled. A camera can take a while to show up after a restart, so a
  // start that fails is tried again, SENTRY_AGAIN.tries times in all.
  const SENTRY_AGAIN = { firstMs: 5000, ms: 30000, tries: 10 };
  function sentryOnLaunch(k = 0) {
    const armed = () => !!(global.Sentry && global.Sentry.isArmed && global.Sentry.isArmed());
    const later = (n) => setTimeout(() => sentryOnLaunch(n), SENTRY_AGAIN.ms);
    if (!armed() || cams().isActive()) return;
    if (pending || recordStarting) return void later(k);
    pending = "Sentry is on: starting the cameras…";
    push();
    startCameras()
      .catch((err) => {
        if (k + 1 < SENTRY_AGAIN.tries) later(k + 1);
        else notice = { at: Date.now(), message: `Sentry is on, but the cameras couldn't start: ${errText(err)}` };
      })
      .finally(() => {
        pending = "";
        push();
      });
  }

  async function carryOut(action, data = {}) {
    const locked = detailsLocked();
    if (data.details && !locked) setDetails(data.details);
    if (action === "details") return locked ? { ok: false, locked: true, message: "The take details can't be changed while recording." } : { ok: true, message: "" };
    if (action === "camera") {
      // One running camera's role (it moves to that block), turn or flip.
      const c = data.camera || {};
      if (!cams().remoteState().cameras.some((x) => x.index === c.index)) return { ok: false, message: "That camera isn't running." };
      if (c.role !== undefined) cams().setRole(c.index, c.role);
      if (c.rotation !== undefined || c.mirror !== undefined) cams().setView(c.index, { rotation: c.rotation, mirror: c.mirror });
      return { ok: true, message: "" };
    }
    if (action === "plantName") {
      // The plant namer (a beta: plant-namer.js), from the page's 🌿 on a camera: its picture named here,
      // full size, at the spot tapped (0-1 of it as shown) or its middle. The answer goes as words (plant:
      // JSON), which a phone's rig server passes on as they are.
      const p = data.plant || {};
      if (!cams().remoteState().cameras.some((x) => x.index === p.index)) return { ok: false, message: "That camera isn't running." };
      try {
        const r = await cams().plantName(p.index, Array.isArray(p.spot) ? p.spot : null);
        return { ok: true, message: "", plant: JSON.stringify(r) };
      } catch (err) {
        return { ok: true, message: "", plant: JSON.stringify({ error: errText(err) }) };
      }
    }
    const recording = cams().isRecording();
    if (action === "scan") {
      if (!cams().isActive()) scan();
      return { ok: true, message: "" };
    }
    if (action === "pick") {
      if (recording) return { ok: false, message: "Stop recording first." };
      return pick(data.pick || {});
    }
    if (action === "mode") {
      if (recording || pending) return { ok: false, message: recording ? "Stop recording first." : `Busy: ${pending}` };
      setPref("remoteMode", data.mode);
      return { ok: true, message: "" };
    }
    if (action === "sentry") {
      if (!global.Sentry || !global.Sentry.remoteState()) return { ok: false, message: "This Hand Tracker has no Sentry mode." };
      const c = data.sentry || {};
      const res = await global.Sentry.command(c);
      // Turned on with the cameras off: they start (Sentry watches remote recording's cameras).
      if (res.ok && c.armed === true && !cams().isActive() && !pending) {
        inBackground("Starting the cameras…", startCameras);
        return { ok: true, message: "Sentry is on: starting the cameras…" };
      }
      return res;
    }
    // The baby monitor (baby-monitor.js): its videos come from remote recording's cameras, so they start when it's
    // on with Video clip (as Sentry's do).
    if (action === "baby") {
      if (!global.BabyMonitor || !global.BabyMonitor.remoteState()) return { ok: false, message: "This Hand Tracker has no baby monitor." };
      const c = data.baby || {};
      const res = await global.BabyMonitor.command(c);
      const now = global.BabyMonitor.remoteState();
      if (res.ok && (c.armed === true || c.videoClip === true) && now && now.armed && now.videoClip && !cams().isActive() && !pending) {
        inBackground("Starting the cameras…", startCameras);
        return { ok: true, message: `${res.message ? `${res.message} ` : ""}Starting the cameras for its videos…` };
      }
      return res;
    }
    if (action === "settings") {
      const st = data.settings || {};
      // Each camera's video with the take, its sound and its quality (from the next take).
      if (typeof st.video === "boolean" || typeof st.sound === "boolean" || QUALITIES.includes(st.videoQuality)) {
        if (recording) return { ok: false, message: "Stop recording first." };
        if (typeof st.video === "boolean") setPref("remoteVideo", st.video);
        if (typeof st.sound === "boolean") setPref("remoteSound", st.sound);
        if (QUALITIES.includes(st.videoQuality)) setPref("remoteVideoQuality", st.videoQuality);
        showSettings();
        return { ok: true, message: !remoteVideo() ? "Takes are motion capture only." : `Each camera's video is recorded with the take, ${remoteSound() ? "with" : "without"} sound, at ${QUALITY_NAMES[remoteQuality()]} quality.` };
      }
      // Separate motion sensors listened for, or not (any time).
      if (typeof st.sensors === "boolean") {
        if (!canSensors()) return { ok: false, message: "This device can't take separate motion sensors." };
        setPref("remoteSensors", st.sensors);
        applySensors();
        showSettings();
        return { ok: true, message: st.sensors ? "Separate motion sensors (the network, USB, a phone) are used." : "Separate motion sensors are off." };
      }
      // A notification when the CPU, GPU, memory or network stays high ({ alerts: { cpu?, gpu?, memory?, net? } }, any time).
      if (st.alerts && typeof st.alerts === "object") {
        const changed = ALERT_KINDS.filter((k) => typeof st.alerts[k] === "boolean");
        if (!changed.length) return { ok: false, message: "Which notification?" };
        for (const k of changed) setPref(ALERT_PREF[k], st.alerts[k]);
        showSettings();
        const k = changed[0], name = { cpu: "the CPU", gpu: "the GPU", memory: "memory", net: "the network" }[k];
        const level = k === "net" ? rateText(NET_HIGH) : `${BUSY_HIGH}%`;
        return { ok: true, message: st.alerts[k] ? `A notification when ${name} stays over ${level} for a minute (sent as Sentry's alerts are).` : `No notification when ${name} is busy.` };
      }
      // A photo from each camera as each take starts (from the next take).
      if (typeof st.photo === "boolean") {
        if (recording) return { ok: false, message: "Stop recording first." };
        setPref("remotePhoto", st.photo);
        showSettings();
        return { ok: true, message: st.photo ? "Each camera takes a photo as each take starts." : "No photos with the takes." };
      }
      // The time on since the battery was changed, counted from now (any time).
      if (st.resetOnTime === true) {
        resetOnTime();
        return { ok: true, message: "Counting its time on, and the battery reminder's, from now." };
      }
      // The battery reminder's own count, from now (any time).
      if (st.resetReminder === true) {
        resetReminder();
        return { ok: true, message: `The battery reminder counts from now: ${reminderText(reminderHours())} on.` };
      }
      // The battery reminder and its hours (any time).
      if (typeof st.batteryReminder === "boolean" || Number(st.batteryHours) > 0) {
        if (typeof st.batteryReminder === "boolean") setPref("remoteBatteryReminder", st.batteryReminder);
        if (Number(st.batteryHours) > 0) setPref("remoteBatteryHours", reminderClamp(Number(st.batteryHours)));
        showSettings();
        watchBatteryReminder();
        showRoom();
        return { ok: true, message: batteryReminder() ? `A reminder to change or charge the battery once it has been on for ${reminderText(reminderHours())}.` : "No battery reminder." };
      }
      // The OAK cameras' pictures on this computer's screen (any time: recording doesn't mind).
      if (typeof st.screenPictures === "boolean" && !onPhone) {
        cams().setScreenPictures(st.screenPictures);
        if (typeof st.detailsRequired !== "boolean") {
          return { ok: true, message: st.screenPictures ? "The cameras' pictures are on its screen." : "The cameras' pictures are off its screen: the hands are still tracked and recorded." };
        }
      }
      if (typeof st.detailsRequired !== "boolean") return { ok: false, message: "Which setting?" };
      if (recording) return { ok: false, message: "Stop recording first." };
      setPref("remoteDetailsRequired", st.detailsRequired);
      return { ok: true, message: detailsRequired() ? "The take details are needed before recording." : "The take details are optional now." };
    }
    if (action === "timing") {
      // The timing check: the page flashes while every camera films it (multi-camera.js).
      if (!cams().timingCheck) return { ok: false, message: "The timing check isn't available here." };
      if (recording) return { ok: false, message: "Stop recording first." };
      if (!cams().isActive()) return { ok: false, message: "Start the cameras first." };
      const t = cams().timingState();
      if (t && t.phase === "measuring") return { ok: true, message: "The timing check is measuring." };
      setTimeout(() => cams().timingCheck().catch(() => {}), 1500); // (the page's flashing first; the cameras adjust to it)
      return { ok: true, message: "Timing check: let every camera see this phone's flashing screen (about 12 seconds)." };
    }
    if (action === "oak") {
      // One OAK camera's own settings: remembered for it; running, it starts again with them.
      const o = data.oak || {};
      if (!cams().setOakSettings) return { ok: false, message: "This Hand Tracker has no OAK cameras." };
      if (recording) return { ok: false, message: "Stop recording first." };
      cams().setOakSettings(o.id, o.options || {});
      const running = cams().isActive() && pickedIds().includes(o.id);
      return { ok: true, message: running ? `${labelOf(o.id)} starts again with its new settings (a few seconds).` : `Saved: ${labelOf(o.id)} starts with these.` };
    }
    if (action === "kinect") {
      // One Kinect's own settings: remembered for it; running, it takes them as it runs (its
      // picture size or microphones: it starts again).
      const o = data.kinect || {};
      if (!cams().setKinectSettings) return { ok: false, message: "This Hand Tracker has no Kinects." };
      if (recording) return { ok: false, message: "Stop recording first." };
      cams().setKinectSettings(o.id, o.options || {});
      const running = cams().isActive() && pickedIds().includes(o.id);
      const restarts = Object.keys(o.options || {}).some((k) => k === "size" || k === "mics" || k === "processing");
      return { ok: true, message: running ? (restarts ? `${labelOf(o.id)} starts again with its new settings (a few seconds).` : `${labelOf(o.id)}: done.`) : `Saved: ${labelOf(o.id)} starts with these.` };
    }
    if (action === "webcam") {
      // One webcam's own settings: remembered for it; running, it takes them as it runs (its hand model, hands, picture
      // size or frame rate: it starts again).
      const o = data.webcam || {};
      if (!cams().setWebcamSettings || !o.id || /^(oak|kinect|ps4):/.test(String(o.id))) return { ok: false, message: "That camera has no such settings." };
      if (recording) return { ok: false, message: "Stop recording first." };
      cams().setWebcamSettings(o.id, o.options || {});
      const running = cams().isActive() && pickedIds().includes(o.id);
      const restarts = Object.keys(o.options || {}).some((k) => ["model", "hands", "size", "fps"].includes(k));
      return { ok: true, message: running ? (restarts ? `${labelOf(o.id)} starts again with its new settings (a few seconds).` : `${labelOf(o.id)}: done.`) : `Saved: ${labelOf(o.id)} starts with these.` };
    }
    if (action === "ps4") {
      // One PS4 camera's own settings: remembered for it; running, it takes them as it runs (its
      // picture size or frame rate: it starts again).
      const o = data.ps4 || {};
      if (!cams().setPs4Settings) return { ok: false, message: "This Hand Tracker has no PS4 cameras." };
      if (recording) return { ok: false, message: "Stop recording first." };
      cams().setPs4Settings(o.id, o.options || {});
      const running = cams().isActive() && pickedIds().includes(o.id);
      const restarts = Object.keys(o.options || {}).some((k) => k === "size" || k === "fps");
      return { ok: true, message: running ? (restarts ? `${labelOf(o.id)} starts again with its new settings (a few seconds).` : `${labelOf(o.id)}: done.`) : `Saved: ${labelOf(o.id)} starts with these.` };
    }
    // (A computer's app does this itself, before it gets here: electron/main.js. A phone's page is
    // loaded again, a take being recorded saved first.)
    if (action === "restartApp") {
      if (!remote.restartApp || !system || !system.restartApp) return { ok: false, message: "This device's app can't be restarted from here." };
      const saving = recording;
      restartThisApp();
      return { ok: true, message: `${saving ? "Saving the take, then restarting" : "Restarting"} the app… This page reconnects when it's back.` };
    }
    if (action === "reboot") {
      if (!remote.reboot || !system || !system.reboot) return { ok: false, message: "This device can't be restarted from here." };
      if (recording) return { ok: false, message: "Stop recording first." };
      return remote.reboot();
    }
    if (action === "powerOff") {
      if (!remote.powerOff || !system || !system.powerOff) return { ok: false, message: "This device can't be turned off from here." };
      if (recording) return { ok: false, message: "Stop recording first." };
      return remote.powerOff();
    }
    if (pending) return { ok: false, message: `Busy: ${pending}` };
    if (action === "restartCamera") {
      // One camera stopped and started again (its USB off and on if that didn't bring it back),
      // the others carrying on: what came of it is said once it's done.
      const c = data.camera || {};
      const cam = cams().remoteState().cameras.find((x) => x.index === c.index);
      if (!cam || !cams().restartCamera) return { ok: false, message: "That camera isn't running." };
      if (recording) return { ok: false, message: "Stop recording first." };
      cams()
        .restartCamera(c.index)
        .then((r) => (notice = { at: Date.now(), message: r.message }), (err) => (notice = { at: Date.now(), message: errText(err) }))
        .finally(push);
      return { ok: true, message: `Restarting ${cam.role || cam.name}…` };
    }
    if (action === "resetCameras") {
      // The cameras stopped, their USB off and on (as unplugging them), then the ones that ran
      // started again.
      if (!remote.resetCameras || !system || !system.cameraReset) return { ok: false, message: "This device's cameras can't be reset from here." };
      if (recording) return { ok: false, message: "Stop recording first." };
      const wasRunning = cams().isActive();
      inBackground("Restarting the cameras…", async () => {
        if (cams().isActive()) {
          await stopVideos(false);
          cams().close();
          await new Promise((r) => setTimeout(r, 1500)); // (each camera's helper lets go)
        }
        const r = await remote.resetCameras();
        await new Promise((res) => setTimeout(res, r.how === "power" ? 5000 : 2500)); // (back on the USB)
        await scan();
        notice = { at: Date.now(), message: r.message };
        if (!r.ok) throw new Error(r.message);
        if (wasRunning) await startCameras();
      });
      return { ok: true, message: "Restarting the cameras…" };
    }
    if (action === "cameras") {
      if (cams().isActive()) return { ok: true, message: "The cameras are already running." };
      const need = requirement();
      if (!need.ok) return { ok: false, message: need.message };
      inBackground("Starting the cameras…", startCameras);
      return { ok: true, message: "Starting the cameras…" };
    }
    if (action === "record") {
      if (recording) return { ok: true, message: "Already recording." };
      const missing = missingDetails();
      if (missing.length) return { ok: false, missing, message: `Fill in ${listOf(missing.map((k) => DETAIL_LABELS[k]))} first: each take is named after them.` };
      const need = requirement({ running: cams().isActive() });
      if (!need.ok) return { ok: false, message: need.message };
      // The details are the take's from now on (until it's saved).
      takeDetails = details();
      recordStarting = true;
      const started = (r) => {
        recordStarting = false;
        if (!r.ok) takeDetails = null;
        return r;
      };
      if (cams().isActive()) return started(await startRecording().catch((err) => ({ ok: false, message: errText(err) })));
      inBackground("Starting the cameras, then recording…", async () => {
        let r = { ok: false, message: "No camera started, so recording didn't." };
        try {
          await startCameras();
          if (await camerasReady()) {
            // Every camera the mode needs has to be running, not only started.
            const ready = requirement({ running: true });
            r = ready.ok ? await startRecording() : { ok: false, message: `${ready.message} Recording didn't start.` };
          }
        } catch (err) {
          r = { ok: false, message: errText(err) };
        }
        if (!started(r).ok) throw new Error(r.message);
      });
      return { ok: true, message: "Starting the cameras, then recording…" };
    }
    if (action === "stop") {
      if (!recording) return { ok: true, message: "Not recording." };
      return stopAndSave();
    }
    // Standing straight and facing ahead now: the cameras with a motion sensor count their lean and turn from here.
    if (action === "upright") {
      const n = cams().setUpright ? cams().setUpright() : 0;
      return n ? { ok: true, message: `Upright now: ${n} camera${n === 1 ? "" : "s"} count${n === 1 ? "s" : ""} lean and turn from here.` } : { ok: false, message: "No camera here knows its posture (an OAK camera with a motion sensor does)." };
    }
    if (action === "forward") {
      const n = cams().setForward ? cams().setForward() : 0;
      return n ? { ok: true, message: `Learned where forward is: ${n} sensor${n === 1 ? "" : "s"}.` } : { ok: false, message: "Lean further forward (about 10° or more) and press again, after Upright now." };
    }
    if (action === "close") {
      if (recording) return { ok: false, message: "Stop recording first." };
      await stopVideos(false);
      cams().close();
      scan(); // the cameras let go are listed again
      return { ok: true, message: "Cameras stopped." };
    }
    return { ok: false, message: `Unknown request: ${action}` };
  }

  // ---------- the takes saved here, on this computer's own screen ----------
  // Under "Takes…", newest first, each with Edit details: its details as saved, changed in its
  // files and its files renamed to match (as from a phone's page: electron/remote-record.js).
  // Only in the computer apps (a phone keeps no list of its takes).
  function initTakes() {
    if (!remote || !remote.takes || !$("remoteTakesBtn")) return;
    $("remoteTakesRow").hidden = false;
    const box = $("remoteTakes");
    let list = [], open = false, edit = null; // edit: { id, details, loading, saving, note }
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const note = (text, err = false) => {
      $("remoteTakesNote").textContent = text || "";
      $("remoteTakesNote").classList.toggle("err", !!err);
    };
    async function load() {
      try {
        const r = await remote.takes();
        list = r.takes || [];
        if (r.more) note(`The newest ${list.length} are listed (${r.more} older not).`);
      } catch (err) {
        note(errText(err), true);
      }
      if (edit && !list.some((t) => t.id === edit.id)) edit = null;
      render();
    }
    function render() {
      $("remoteTakesBtn").textContent = open ? "Hide takes" : "Takes…";
      $("remoteTakesBtn").setAttribute("aria-expanded", String(open));
      box.hidden = !open;
      if (!open) return;
      box.innerHTML = list.length
        ? list.map((t) => {
          const row = `<div class="take-row" data-id="${esc(t.id)}"><div class="take-name">${esc(t.id)}</div>` +
            `<div class="note">${esc(new Date(t.at).toLocaleString())} · ${t.files.length} file${t.files.length === 1 ? "" : "s"}</div>`;
          if (!edit || edit.id !== t.id) return `${row}<button type="button" data-edit${edit ? " disabled" : ""}>Edit details</button></div>`;
          if (edit.loading) return `${row}<div class="note">Reading its details…</div></div>`;
          const dis = edit.saving ? " disabled" : "";
          const field = (k) => `<label>${DETAIL_LABELS[k]} <input type="text" maxlength="200" autocomplete="off" data-ek="${k}" value="${esc(edit.details[k] || "")}"${dis} /></label>`;
          return `${row}<div class="take-edit">${DETAILS.map(field).join("")}` +
            `<button type="button" class="primary" data-esave${dis}>${edit.saving ? "Saving…" : "Save"}</button> <button type="button" data-ecancel${dis}>Cancel</button>` +
            `<div class="note">${esc(edit.note || "Its files are renamed to match, and keep these inside them.")}</div></div></div>`;
        }).join("")
        : '<div class="note">None yet: each take is saved here when recording stops.</div>';
    }
    async function startEdit(id) {
      edit = { id, details: {}, loading: true };
      render();
      const r = await remote.takeDetails(id).catch((err) => ({ ok: false, message: errText(err) }));
      if (!edit || edit.id !== id) return;
      if (r && r.ok) edit = { id, details: { ...r.details } };
      else {
        edit = null;
        note((r && r.message) || "Its details couldn't be read.", true);
      }
      render();
      const first = box.querySelector("input[data-ek]");
      if (first) first.focus();
    }
    async function save() {
      if (!edit || edit.loading || edit.saving) return;
      edit.saving = true;
      render();
      const r = await remote.editTake(edit.id, edit.details).catch((err) => ({ ok: false, message: errText(err) }));
      if (r && r.ok) {
        edit = null;
        note(r.message);
        return load();
      }
      edit.saving = false;
      edit.note = (r && r.message) || "Not changed.";
      render();
    }
    $("remoteTakesBtn").addEventListener("click", () => {
      open = !open;
      note("");
      if (open) load();
      else {
        edit = null;
        render();
      }
    });
    box.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("button");
      if (!b || b.disabled) return;
      const row = b.closest(".take-row");
      if (b.hasAttribute("data-edit") && row) startEdit(row.dataset.id);
      else if (b.hasAttribute("data-esave")) save();
      else if (b.hasAttribute("data-ecancel")) {
        edit = null;
        render();
      }
    });
    box.addEventListener("input", (e) => {
      const k = e.target.dataset && e.target.dataset.ek;
      if (k && edit && edit.details) edit.details[k] = e.target.value;
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !(e.target.dataset && e.target.dataset.ek)) return;
      e.preventDefault();
      const boxes = [...box.querySelectorAll("input[data-ek]")];
      const next = boxes[boxes.indexOf(e.target) + 1];
      if (next) next.focus();
      else save();
    });
    // (One changed from a phone's page meanwhile, or a new take saved: the list again.)
    if (remote.onTakesChanged) remote.onTakesChanged(() => open && !edit && load());
    let lastAt = null;
    setInterval(() => {
      const at = lastTake && lastTake.at;
      if (at !== lastAt) {
        lastAt = at;
        if (open && !edit) load();
      }
    }, 2000);
  }

  function init(opts) {
    // A link to the page for opening a rig's remote page (remote.html): in place on the website
    // and in the Android app (it has a way back), a window of its own in the Windows, Mac and Linux app.
    const link = $("remoteLink");
    if (link) {
      link.hidden = false;
      if (opts.desktop) {
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Remote recording ↗";
      }
    }
    remote = (opts.desktop && opts.desktop.remote) || (opts.mobile && opts.mobile.remote) || null;
    // (someone listening to the baby monitor live: its sound sent on meanwhile, baby-monitor.js)
    if (remote && remote.listen && remote.listen.onWant) remote.listen.onWant((on) => global.BabyMonitor && global.BabyMonitor.wantListen(on));
    host = opts.desktop || opts.mobile || null;
    // (whether takes' labels can be a layer of their own: asked now, so it's known by the first take)
    if (host && host.remote && host.remote.labels && global.LabelLayers) global.LabelLayers.ready(host.remote.labels);
    if (!remote || !$("remoteRec")) return;
    if (rigApp && $("remoteAppName")) $("remoteAppName").textContent = "Remote Recording";
    onPhone = !opts.desktop;
    // On a phone: whether it's recording or saving a take (remote recording on or not), as it starts
    // and every 30 seconds meanwhile, for Cluster on the same phone, which doesn't update the
    // phone's apps then (AppStateProvider.java).
    if (onPhone && remote.setBusy) {
      let told = false, toldAt = 0;
      setInterval(() => {
        const busy = !!(saving || (cams() && cams().isRecording()) || (global.VideoRecorder && global.VideoRecorder.isRecording()) || (global.RobotMotion && global.RobotMotion.isRecording()));
        if (busy && (!told || Date.now() - toldAt > 30000)) {
          remote.setBusy(true);
          toldAt = Date.now();
        } else if (!busy && told) {
          remote.setBusy(false);
        }
        told = busy;
      }, 2000);
    }
    lookAtSystem();
    setInterval(lookAtSystem, 60000);
    lookAtRoom();
    setInterval(lookAtRoom, ROOM_MS);
    setInterval(lookAtBusy, BUSY_MS);
    // On a phone takes always go to Documents/Hand Tracker, and it doesn't open by itself.
    if (onPhone) {
      $("remoteFolderBtn").hidden = true;
      $("remoteToggle").title = "Lets another device (Hand Tracker on your PC, from its Remote recording page, or any browser) start and stop motion capture with this phone's cameras (picked on its page), with a live preview of each.";
    }
    prefs = opts.prefs;
    setPref = opts.setPref;
    app = opts.app;
    $("remoteRec").hidden = false;
    initTakes();
    remote.onStatus(show);
    remote.onWantPreviews(setPreviews);
    // (The cameras whose video a page is playing full screen: a webcam's is made only then.)
    if (remote.onVideoWant) remote.onVideoWant((ids) => cams() && cams().setVideoWant && cams().setVideoWant(ids));
    remote.onCommand(async ({ id, action, details: d, camera, pick: p, mode, settings: st, sentry, baby, oak, kinect, ps4, webcam, plant }) => {
      let result;
      try {
        result = await carryOut(action, { details: d, camera, pick: p, mode, settings: st, sentry, baby, oak, kinect, ps4, webcam, plant });
      } catch (err) {
        result = { ok: false, message: errText(err) };
      }
      push(); // (first: the page sees what was done as soon as it's answered)
      remote.result(id, result);
    });
    $("remoteToggle").addEventListener("click", async () => {
      try {
        const s = await remote.status();
        const next = s.on ? await remote.stop() : await remote.start();
        setPref("remoteRecord", next.on);
        show(next);
      } catch (err) {
        $("remoteStatus").textContent = `Couldn't turn it on: ${errText(err)}`;
      }
    });
    $("remoteNewKey").addEventListener("click", async () => show(await remote.newKey()));
    $("remoteFolderBtn").addEventListener("click", async () => {
      settings.folder = await remote.chooseFolder();
      showSettings();
    });
    $("remoteQuality").addEventListener("change", (e) => {
      if (!cams().isRecording() && QUALITIES.includes(e.target.value)) {
        setPref("remoteVideoQuality", e.target.value);
        push();
      }
      showSettings(); // (from the next take: not halfway through one)
      showRoom();
    });
    if ($("remoteBatteryReminder")) {
      const set = () => {
        setPref("remoteBatteryReminder", $("remoteBatteryReminder").checked);
        setPref("remoteBatteryHours", reminderClamp(Number($("remoteBatteryH").value) + Number($("remoteBatteryM").value) / 60));
        showSettings();
        watchBatteryReminder();
        showRoom();
      };
      $("remoteBatteryReminder").addEventListener("change", set);
      $("remoteBatteryH").addEventListener("change", set);
      $("remoteBatteryM").addEventListener("change", set);
    }
    if ($("remoteSensors")) {
      $("remoteSensors").addEventListener("change", (e) => {
        setPref("remoteSensors", e.target.checked);
        applySensors();
        push();
      });
    }
    applySensors();
    if ($("remoteOnTimeReset")) $("remoteOnTimeReset").addEventListener("click", () => confirm("Count its time on, and the battery reminder's, from now (a new or charged battery)?") && resetOnTime());
    if ($("remoteReminderReset")) $("remoteReminderReset").addEventListener("click", () => confirm("Count the battery reminder's hours from now?") && resetReminder());
    for (const [id, key] of [["remoteVideo", "remoteVideo"], ["remoteSound", "remoteSound"], ["remotePhoto", "remotePhoto"]]) {
      if (!$(id)) continue;
      $(id).addEventListener("change", (e) => {
        if (cams().isRecording()) {
          showSettings(); // (from the next take: not halfway through one)
          return;
        }
        setPref(key, e.target.checked);
        showSettings();
        showRoom();
        push();
      });
    }
    // Bluetooth (where this computer has it): how it is, and its password (on a Raspberry Pi set
    // up with pi/bluetooth-setup.sh, its hotspot's).
    const showBluetooth = (b) => {
      $("remoteBtRow").hidden = !(b && b.available);
      if (!b || !b.available) return;
      const pw = b.password === "hotspot" ? "with the hotspot's password" : "with its password";
      $("remoteBtStatus").textContent = b.on ? `on, ${pw}` : b.error || (b.password ? `on with remote recording, ${pw}` : "set a password to turn it on");
    };
    if (remote.bluetooth) {
      remote.bluetooth().then(showBluetooth).catch(() => {});
      remote.onBluetooth(showBluetooth);
      $("remoteBtSet").addEventListener("click", async () => {
        try {
          showBluetooth(await remote.setBluetoothPassword($("remoteBtPassword").value));
          $("remoteBtPassword").value = "";
        } catch (err) {
          $("remoteBtStatus").textContent = errText(err);
        }
      });
    }
    if ($("remoteRestartApp") && remote.restartApp) {
      $("remoteRestartAppRow").hidden = false;
      $("remoteRestartApp").addEventListener("click", async () => {
        if (!confirm(cams().isRecording() ? "Save the take being recorded, then close this app and open it again? The cameras stop." : "Close this app and open it again? The cameras stop.")) return;
        const r = await restartThisApp().catch((err) => ({ ok: false, message: errText(err) }));
        if (r && !r.ok) alert(r.message || "It couldn't be restarted.");
      });
    }
    $("remoteAutostart").addEventListener("change", async (e) => {
      try {
        const turnedOn = await remote.setAutostart(e.target.checked);
        settings.autostart = { ...settings.autostart, on: turnedOn };
        // Opened at login it waits for the phone, so remote recording stays on.
        if (turnedOn) setPref("remoteRecord", true);
      } catch (err) {
        $("remoteStatus").textContent = errText(err);
      }
      showSettings();
    });
    remote.settings().then((s) => {
      settings = s;
      showSettings();
      // On when it was left on, and always when opened at login to wait for the phone, or as
      // Remote Recording's rig (index.html?rig=1).
      if (prefs.remoteRecord === true || s.standby || rigApp) remote.start().then(show).catch((err) => ($("remoteStatus").textContent = `Couldn't turn it on: ${errText(err)}`));
      else remote.status().then(show);
      setTimeout(sentryOnLaunch, SENTRY_AGAIN.firstMs);
    });
  }

  // This computer's remote recording page over Tailscale (no key in it: only your own devices
  // reach it), for a Sentry alert to link to; "" if it has none.
  function tailnetLink() {
    const u = ((lastStatus && lastStatus.urls) || []).find((x) => !x.keyed && x.kind === "Tailscale");
    return u ? u.url : "";
  }

  // Whether a page is looking at the previews now (Sentry mode measures only then, unless it's on).
  const looking = () => previewsOn;
  // (The main page's Cameras card, camera-settings.js: the same list, changed by the same commands.)
  const cameraState = () => ({ running: cams().isActive(), recording: cams().isRecording(), pending, scanning: !!scanned.scanning });
  global.RemoteRecordUI = { init, tailnetLink, looking, cameras: () => available(), cameraState, changeCamera: (action, data) => carryOut(action, data), scanCameras: () => scan(),
    _carryOut: carryOut, _takeName: takeName, _sentryOnLaunch: sentryOnLaunch, _sentryAgain: SENTRY_AGAIN,
    _room: { rateOf, batteryNow, about, roomState, look: lookAtRoom, set: (s, b) => ((space = s), (battery = b), (drain = []), (current = 0)),
      // (as if storage() had said this temperature: -> what was told of, newly too hot)
      heat: (t) => {
        temp = cleanTemp(t);
        const told = watchHeat();
        showRoom();
        return told;
      },
      state,
      // (the room left as if the last look had found no camera)
      unlisted: () => {
        const was = scanned;
        scanned = { ...scanned, at: Date.now(), found: [] };
        try {
          return roomState();
        } finally {
          scanned = was;
        }
      } } };
})(window);
