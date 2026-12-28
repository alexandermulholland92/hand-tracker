/**
 * preload.js — the only bridge between the page and the desktop app.
 * Exposes a small, explicit API as window.desktop; the page never gets Node access.
 */

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("desktop", {
  // { version, built, ffmpeg: boolean, formats: [{ id, label, detail, group, ext, suffix }] }
  getInfo: () => ipcRenderer.invoke("app:info"),

  // Asks for a folder, then writes each file as <baseName><suffix>.<ext> (never overwriting).
  // job = { title, baseName, files: [{ format, suffix, ext, data: string | Uint8Array }] }
  // resolves { dir, results: [{ format, ok, path?, size?, error? }] } or { canceled: true }
  saveFiles: (job) => ipcRenderer.invoke("files:save", job),

  // Asks for an output folder, then converts the clip to each format.
  // job = { bytes: ArrayBuffer, container, formats: string[], baseName, duration, fps, retimeFps?, token? }
  // (token: a folder from chooseFolder, instead of asking)
  // resolves { dir, results: [{ format, ok, path?, size?, error? }], canceled }
  exportVideo: (job) => ipcRenderer.invoke("video:export", job),
  cancelExport: () => ipcRenderer.invoke("video:cancel-export"),

  // Any video file on disk (Recording Converter): what's in it, and converting it.
  // probeVideo resolves { duration, fps, width, height, videoCodec, hasAudio }.
  // convertVideoFile(job = { path, formats, baseName, token?, trim? }) asks for a folder (or
  // uses the one chooseFolder gave token for), then works like exportVideo (same progress
  // events, same result). trim: { start, length } seconds converts just that stretch.
  probeVideo: (videoPath) => ipcRenderer.invoke("video:probe", { path: videoPath }),
  convertVideoFile: (job) => ipcRenderer.invoke("video:convert-file", job),
  // A take's camera videos, beside its JSON on disk, and all of them as one grid video (Grid video):
  // takeVideos(jsonPath) -> { ok, name, videos: [{ file, camera, role, start, hasAudio }], length, timed };
  // gridVideo({ path, videos: [{ file, label: PNG bytes }] }) -> { ok, path, size, layout, sound } (progress
  // events as convertVideoFile's, format "grid").
  takeVideos: (jsonPath) => ipcRenderer.invoke("video:take-videos", { path: jsonPath }),
  gridVideo: (job) => ipcRenderer.invoke("video:grid", job),

  // cb({ format, index, total, progress 0..1 }); returns an unsubscribe function.
  onExportProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on("video:export-progress", listener);
    return () => ipcRenderer.removeListener("video:export-progress", listener);
  },

  showInFolder: (filePath) => ipcRenderer.invoke("shell:show-item", filePath),

  // One short clip of a video on disk, for a recipe page (recipe-ui.js): job = { path, start, length, sound } -> its bytes (MP4).
  recipeClip: (job) => ipcRenderer.invoke("recipe:clip", job),

  // XR glasses (electron/glasses.js, for glasses-view.js): the screens here, [{ id, label, w, h, internal, current }]; this
  // window moved to one of them, true once it's there; and back to where it was.
  glasses: {
    screens: () => ipcRenderer.invoke("glasses:screens"),
    show: (id) => ipcRenderer.invoke("glasses:show", id),
    back: () => ipcRenderer.invoke("glasses:back"),
  },

  // A 3D model built from pictures on this computer with COLMAP + OpenMVS (electron/photogrammetry.js, 3D Models):
  // tools() -> { ready, why, canGet }; getTools() downloads them; start() -> id; addImage(id, name, bytes);
  // build(id) -> { ok, files: [{ name, data }] (an OBJ, its MTL and pictures), images, registered, seconds, upright }
  // | { ok: false, error, log }; cancel(id);
  // onProgress(cb({ id, stage, progress 0..1, message })) -> unsubscribe.
  photogrammetry: {
    tools: () => ipcRenderer.invoke("photo:tools"),
    getTools: () => ipcRenderer.invoke("photo:get-tools"),
    start: () => ipcRenderer.invoke("photo:start"),
    addImage: (id, name, bytes) => ipcRenderer.invoke("photo:add", { id, name, bytes }),
    // (an OAK camera's depth with the picture added as number n: 16-bit mm; meta { w, h, colourW, colourH })
    addDepth: (id, n, meta, bytes) => ipcRenderer.invoke("photo:add-depth", { id, n, meta, bytes }),
    // (engine "apple": Apple's Object Capture on a Mac; else COLMAP + OpenMVS)
    build: (id, engine) => ipcRenderer.invoke("photo:build", { id, engine }),
    cancel: (id) => ipcRenderer.invoke("photo:cancel", { id }),
    onProgress: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("photo:progress", listener);
      return () => ipcRenderer.removeListener("photo:progress", listener);
    },
  },

  // Imported videos the page can't play: converts to MP4 with ffmpeg and resolves
  // { url } to play it from. cb({ progress 0..1 }) while converting.
  importVideo: (videoPath) => ipcRenderer.invoke("video:import", { path: videoPath }),
  onImportProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on("video:import-progress", listener);
    return () => ipcRenderer.removeListener("video:import-progress", listener);
  },

  // Screens and windows usable as the tracking source: [{ id, name, screen, thumbnail (data URL) }].
  // The page opens one with getUserMedia({ video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: id } } }).
  listCaptureSources: () => ipcRenderer.invoke("capture:sources"),

  // OptiTrack Motive's live NatNet stream: labelled markers, rigid bodies and skeletons,
  // in millimetres, Z-up. start({ server, multicast }) keeps trying until Motive answers.
  natnet: {
    start: (opts) => ipcRenderer.invoke("natnet:start", opts),
    stop: () => ipcRenderer.invoke("natnet:stop"),
    // While motion capture records: every frame, returned by recordStop().
    recordStart: () => ipcRenderer.invoke("natnet:record-start"),
    recordStop: () => ipcRenderer.invoke("natnet:record-stop"),
    // cb({ state: "waiting" | "connected" | "stopped", server, app, appVersion, version, error, warning })
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("natnet:status", listener);
      return () => ipcRenderer.removeListener("natnet:status", listener);
    },
    // cb({ t, markers: [{ id, model, p }], rigidBodies: [{ id, name, p, q, valid }], skeletons: [{ id, name, bones: [{ name, p, valid }] }] }), up to 30/s
    onFrame: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("natnet:frame", listener);
      return () => ipcRenderer.removeListener("natnet:frame", listener);
    },
  },

  // OptiTrack .tak takes, read through the Motive installed on this PC.
  // pathForFile(file) gives the on-disk path of a file the user picked or dropped.
  pathForFile: (file) => webUtils.getPathForFile(file),
  // resolves { info: { name, frameRate, frameCount, markers, rigidBodies, skeletons, motiveVersion }, c3d: Uint8Array }
  openTake: (takePath) => ipcRenderer.invoke("tak:open", { path: takePath }),
  // job = { path, formats (Motive's: c3d/trc/csv/fbx/bvh), baseName, title, extraFiles: [{ format, suffix, ext, data }] }
  exportTake: (job) => ipcRenderer.invoke("tak:export", job),

  // Saving many results into one folder: pick it once ({ token, dir } or { canceled }),
  // then saveFilesTo(token, { baseName, files }) like saveFiles.
  chooseFolder: (title) => ipcRenderer.invoke("files:choose-folder", { title }),
  saveFilesTo: (token, job) => ipcRenderer.invoke("files:save-to", { token, ...job }),

  // Capture sessions from a capture-operations dashboard (see electron/ops.js).
  ops: {
    status: () => ipcRenderer.invoke("ops:status"),
    configure: (site) => ipcRenderer.invoke("ops:configure", { site }),
    sendCode: (email) => ipcRenderer.invoke("ops:send-code", { email }),
    verifyCode: (email, code) => ipcRenderer.invoke("ops:verify-code", { email, code }),
    signInWithPassword: (email, password) => ipcRenderer.invoke("ops:password", { email, password }),
    signOut: () => ipcRenderer.invoke("ops:sign-out"),
    // Opens the dashboard's own sign-in page; resolves the new status once signed in there.
    signInWithSite: () => ipcRenderer.invoke("ops:sign-in-with-site"),
    // [{ id, when, duration, review, program, device, operator, venue, task }]
    sessions: (query) => ipcRenderer.invoke("ops:sessions", query),
    // { sessionId, window, clock, streams: [{ position, stream, path, bytes, fps, frames, resolution, startNs, device }] }
    manifest: (sessionId) => ipcRenderer.invoke("ops:manifest", { sessionId }),
    // An app:// address the video element can play (and seek) directly.
    stream: (sessionId, path) => ipcRenderer.invoke("ops:stream", { sessionId, path }),
    forget: (url) => ipcRenderer.invoke("ops:forget", { url }),
  },
  // Live pictures from capture rigs on a capture-fleet dashboard (hidden; see fleet.js).
  // Each camera's latest picture is at app://hand-tracker/__fleet/<rig>/<camera>[?full=1].
  // A motion capture's MCAP file with the videos recorded with it (mcap-video.js): videos
  // [{ path | data (bytes) + ext, name, startMs }] -> { ok, frames, message }.
  mcap: {
    addVideos: (mcap, videos) => ipcRenderer.invoke("mcap:add-videos", { mcap, videos }),
  },
  fleet: {
    status: () => ipcRenderer.invoke("fleet:status"),
    configure: (site) => ipcRenderer.invoke("fleet:configure", { site }),
    signIn: () => ipcRenderer.invoke("fleet:sign-in"),
    signOut: () => ipcRenderer.invoke("fleet:sign-out"),
    rigs: () => ipcRenderer.invoke("fleet:rigs"),
    sessions: (host) => ipcRenderer.invoke("fleet:sessions", { host }),
    // The work rigs' Bluetooth password (rig-ble.js), kept encrypted: "" for none.
    blePassword: () => ipcRenderer.invoke("fleet:ble-password"),
    setBlePassword: (password) => ipcRenderer.invoke("fleet:set-ble-password", { password }),
  },

  // Luxonis OAK cameras (OAK-D, OAK-D Lite, OAK-1...): hand tracking on the camera itself.
  oak: {
    // { ready, python, models, reason, versions }
    status: () => ipcRenderer.invoke("oak:status"),
    // The one-time setup (about 150 MB); cb(line) with progress. Resolves the new status.
    setup: (cb) => {
      const listener = (_event, line) => cb(line);
      ipcRenderer.on("oak:setup-progress", listener);
      return ipcRenderer.invoke("oak:setup").finally(() => ipcRenderer.removeListener("oak:setup-progress", listener));
    },
    // options = { lm: "lite" | "full", twoHands, xyz, far: null | "both" | "higher" | "left" | "right", allHands }
    start: (options) => ipcRenderer.invoke("oak:start", options),
    stop: () => ipcRenderer.invoke("oak:stop"),
    // A depth picture (started with depthFrames: 3D Models' real size, scanning, lining up), at most widest across, from
    // the main window's camera or a tile's (id): { w, h, fx, fy, cx, cy, u, depth (Uint8Array of 16-bit mm,
    // little-endian), colour (JPEG), colourW, colourH }
    depth: (widest, id) => ipcRenderer.invoke("oak:depth", { widest, id: id || null }),
    running: () => ipcRenderer.invoke("oak:running"),
    // cb({ header: { t, w, h, fps, hands }, jpeg: Uint8Array }); call shown() once it's drawn.
    onFrame: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("oak:frame", listener);
      return () => ipcRenderer.removeListener("oak:frame", listener);
    },
    shown: () => ipcRenderer.send("oak:shown"),
    // cb({ status: "running" | "error" | "stopped", message, camera, width, height, depth })
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("oak:status", listener);
      return () => ipcRenderer.removeListener("oak:status", listener);
    },
    // Several OAK cameras at once ("Several cameras"): [{ name, id, state }] of those plugged
    // in (with { detail: true }, { devices, silent }: silent, the USB ports of ones plugged in
    // that didn't answer), then a stream each by id, its frames and statuses tagged with that id.
    list: (opts) => ipcRenderer.invoke("oak:list", opts && opts.detail ? { detail: true } : undefined),
    streamStart: (id, options) => ipcRenderer.invoke("oak:stream-start", { ...options, id }),
    streamStop: (id) => ipcRenderer.invoke("oak:stream-stop", id || null),
    // cb({ id, header, jpeg }); call streamShown(id) once it's drawn.
    onStreamFrame: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("oak:stream-frame", listener);
      return () => ipcRenderer.removeListener("oak:stream-frame", listener);
    },
    streamShown: (id) => ipcRenderer.send("oak:stream-shown", id),
    // cb({ id, status, message, camera, depth, usb, ... })
    onStreamStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("oak:stream-status", listener);
      return () => ipcRenderer.removeListener("oak:stream-status", listener);
    },
  },

  // Annotating a take or a video (electron/annotate.js; the Recording Converter's Annotate): path is
  // the take's JSON or a video; its take and cameras' videos are found beside it.
  annotate: {
    status: () => ipcRenderer.invoke("annotate:status"), // { hasKey, model }
    setKey: (key) => ipcRenderer.invoke("annotate:set-key", { key }),
    find: (path) => ipcRenderer.invoke("annotate:find", { path }), // { takePath, takeName, videos: [{ camera, path }] }
    estimate: (path) => ipcRenderer.invoke("annotate:estimate", { path }), // { minutes, chunks, frames, dollars, model }
    run: (path, options) => ipcRenderer.invoke("annotate:run", { ...options, path }), // options: { task, primary } -> annotations
    cancel: () => ipcRenderer.invoke("annotate:cancel"),
    save: (annotations, path) => ipcRenderer.invoke("annotate:save", { annotations, path }),
    load: (path) => ipcRenderer.invoke("annotate:load", { path }), // { file, annotations } | null
    saveCsv: (csv, path) => ipcRenderer.invoke("annotate:save-csv", { csv, path }),
    // A capture session (Capture Sessions): { sessionId, streams: [{ camera, path }], primary, track, task,
    // name, token } -> { file, useful, steps, quality }, saved into the folder chosen for its tracking.
    runSession: (job) => ipcRenderer.invoke("annotate:run-session", job),
    media: (path) => ipcRenderer.invoke("annotate:media", { path }), // { url }: a take's video, to play in the page
    onProgress: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("annotate:progress", listener);
      return () => ipcRenderer.removeListener("annotate:progress", listener);
    },
  },
  // The Kinect for Xbox One (Linux and Windows app, electron/kinect.js) and for Xbox 360 (Linux, Mac
  // and Windows app): { ok, reason } here, the ones plugged in [{ id, name, model }], then a stream
  // each by id, as the OAK cameras' streams.
  kinect: {
    available: () => ipcRenderer.invoke("kinect:available"),
    list: () => ipcRenderer.invoke("kinect:list"),
    // A Kinect for Xbox 360's audio firmware (Linux and the Mac): { ok, size } | { ok: false, reason | canceled }
    chooseFirmware: () => ipcRenderer.invoke("kinect:choose-firmware"),
    // options: { source: "color" | "infrared" | "auto", size: "960x540"…, mics, pipeline }
    streamStart: (id, options) => ipcRenderer.invoke("kinect:stream-start", { ...options, id }),
    streamStop: (id) => ipcRenderer.invoke("kinect:stream-stop", id || null),
    // A running Kinect's depth picture with its picture (3D Models): { w, h, fx, fy, cx, cy, u, depth (16-bit mm),
    // colour (JPEG), colourW, colourH }; and the Kinects running now (their ids)
    depth: (widest, id) => ipcRenderer.invoke("kinect:depth", { widest, id }),
    running: () => ipcRenderer.invoke("kinect:running"),
    // A setting changed as it runs: "source infrared", "exposure auto 0.5", "led 200"…
    command: (id, line) => ipcRenderer.invoke("kinect:command", { id, line }),
    // cb({ id, header, jpeg, depth, body, audio }); call shown(id) once it's been dealt with.
    onFrame: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("kinect:frame", listener);
      return () => ipcRenderer.removeListener("kinect:frame", listener);
    },
    shown: (id) => ipcRenderer.send("kinect:shown", id),
    // cb({ id, status, message, camera, color, ir, mics, pipeline, ... })
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("kinect:status", listener);
      return () => ipcRenderer.removeListener("kinect:status", listener);
    },
    // A take's depth, infrared, colour and sound: recordStart(id, { depth, ir, color, sound }),
    // then recordStop(id, { baseName, role, keep }) -> { dir, files: [{ kind, path, startMs, times }], errors }.
    recordStart: (id, want) => ipcRenderer.invoke("kinect:record-start", { ...want, id }),
    recordEnd: (id) => ipcRenderer.invoke("kinect:record-end", id),
    recordStop: (id, opts) => ipcRenderer.invoke("kinect:record-stop", { ...opts, id }),
  },
  // The PlayStation 4 camera (Windows and Linux app, electron/ps4cam.js): { ok, reason } here, its
  // one-time setup and its firmware file, the ones plugged in [{ id, name, ready }], then a stream
  // each by id, as the Kinect's.
  ps4cam: {
    arch: process.arch, // (its picture size by default: smaller on an ARM board; the page's own navigator says x86 on every Linux)
    available: () => ipcRenderer.invoke("ps4cam:available"),
    status: () => ipcRenderer.invoke("ps4cam:status"), // { ready, firmware, reason }
    setup: (onLine) => {
      const listener = (_event, line) => onLine(line);
      ipcRenderer.on("ps4cam:setup-progress", listener);
      return ipcRenderer.invoke("ps4cam:setup").finally(() => ipcRenderer.removeListener("ps4cam:setup-progress", listener));
    },
    chooseFirmware: () => ipcRenderer.invoke("ps4cam:choose-firmware"), // { ok, size } | { ok: false, reason | canceled }
    list: () => ipcRenderer.invoke("ps4cam:list"),
    // options: { size: "1280x800" | "640x400", fps, view, depth, night }
    streamStart: (id, options) => ipcRenderer.invoke("ps4cam:stream-start", { ...options, id }),
    streamStop: (id) => ipcRenderer.invoke("ps4cam:stream-stop", id || null),
    // A setting changed as it runs: "view side", "depth on", "night auto"…
    command: (id, line) => ipcRenderer.invoke("ps4cam:command", { id, line }),
    // cb({ id, header, jpeg, shown, depth }); call shown(id) once it's been dealt with.
    onFrame: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("ps4cam:frame", listener);
      return () => ipcRenderer.removeListener("ps4cam:frame", listener);
    },
    shown: (id) => ipcRenderer.send("ps4cam:shown", id),
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("ps4cam:status", listener);
      return () => ipcRenderer.removeListener("ps4cam:status", listener);
    },
  },

  // Controlling this computer: the hand mouse, the floating keyboard and gesture actions.
  pc: {
    // Starts sending input; resolves, or rejects with why it can't (e.g. xdotool missing).
    start: () => ipcRenderer.invoke("pc:start"),
    // The pointer to (nx, ny), fractions of the chosen screen ("primary" or "all" screens).
    pointer: (nx, ny, screen) => ipcRenderer.send("pc:pointer", { nx, ny, screen }),
    // which: "left" | "right" | "middle"; action: "down" | "up" | "click" | "double"
    button: (which, action) => ipcRenderer.invoke("pc:button", { which, action }),
    wheel: (notches) => ipcRenderer.invoke("pc:wheel", { notches }),
    // combo like "ctrl+shift+s" or "volumeup"; action: "tap" | "down" | "up"
    key: (combo, action) => ipcRenderer.invoke("pc:key", { combo, action }),
    text: (text) => ipcRenderer.invoke("pc:text", { text }),
    // A web request (http/https): resolves { ok, status } or rejects.
    web: (req) => ipcRenderer.invoke("pc:web", req),
    // The floating keyboard window: show or hide it.
    setKeyboard: (show) => ipcRenderer.invoke("pc:keyboard", { show }),
    // What all this works: this computer, or an iPhone or iPad this computer is a Bluetooth
    // mouse and keyboard for (bt-hid.js): { target: "computer" | "device", screen, speed }
    // -> { target, state: "off" | "starting" | "waiting" | "connected" | "error", device, message }
    platform: process.platform,
    setTarget: (opts) => ipcRenderer.invoke("pc:target", opts),
    targetStatus: () => ipcRenderer.invoke("pc:target-status"),
    onTargetStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("pc:target-status", listener);
      return () => ipcRenderer.removeListener("pc:target-status", listener);
    },
    // A Mac: opens iPhone Mirroring (its window can be the hand mouse's screen).
    openMirroring: () => ipcRenderer.invoke("pc:open-mirroring"),
    // Hand mouse status, from the main window to the floating keyboard: { mouseOn, hand, dragging, note }
    status: (s) => ipcRenderer.send("pc:status", s),
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("pc:status", listener);
      return () => ipcRenderer.removeListener("pc:status", listener);
    },
    // Asks the main window to turn the hand mouse on/off (from the keyboard or Ctrl+Alt+M).
    toggleMouse: () => ipcRenderer.send("pc:toggle-mouse"),
    onToggleMouse: (cb) => {
      const listener = () => cb();
      ipcRenderer.on("pc:toggle-mouse", listener);
      return () => ipcRenderer.removeListener("pc:toggle-mouse", listener);
    },
    // A phone controlling this computer over Wi-Fi (phone-link.js): start() listens and
    // gives the pairing text for the QR code; status: { on, port, addresses, pairing, phone }.
    link: {
      status: () => ipcRenderer.invoke("link:status"),
      start: () => ipcRenderer.invoke("link:start"),
      stop: () => ipcRenderer.invoke("link:stop"),
      newKey: () => ipcRenderer.invoke("link:new-key"),
      onStatus: (cb) => {
        const listener = (_event, data) => cb(data);
        ipcRenderer.on("link:status", listener);
        return () => ipcRenderer.removeListener("link:status", listener);
      },
    },
    // cb(shown) whenever the floating keyboard opens or closes.
    onKeyboard: (cb) => {
      const listener = (_event, shown) => cb(shown);
      ipcRenderer.on("pc:keyboard-state", listener);
      return () => ipcRenderer.removeListener("pc:keyboard-state", listener);
    },
  },

  // Remote recording (remote-record.js): a phone's browser starts and stops motion capture
  // here. status: { on, port, addresses, urls: [{ kind, url, keyed }], viewer }.
  // Web Bluetooth's device (remote recording over Bluetooth, remote-client.js): the one named
  // (a computer's name), else one of those found, listed for the page to pick from.
  bluetooth: {
    prefer: (name) => ipcRenderer.send("bluetooth:prefer", String(name || "")),
    choose: (id) => ipcRenderer.send("bluetooth:choose", String(id || "")),
    onDevices: (cb) => {
      const listener = (_event, list) => cb(Array.isArray(list) ? list : []);
      ipcRenderer.on("bluetooth:devices", listener);
      return () => ipcRenderer.removeListener("bluetooth:devices", listener);
    },
  },
  // Motion sensors other than the OAK cameras' (electron/imu-in.js), while remote recording is on:
  // readings { id, name, rows: [tMs, ax, ay, az, gx, gy, gz] (m/s², rad/s), gravityFree } and status
  // { udp: port | null, serial: [paths], sensors: [{ id, name, hz, units, gravityFree }] }.
  imu: {
    status: () => ipcRenderer.invoke("imu:status"),
    // Listened for or not (remote recording's Separate motion sensors; off until turned on).
    enable: (on) => ipcRenderer.invoke("imu:enable", !!on),
    onReadings: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("imu:readings", listener);
      return () => ipcRenderer.removeListener("imu:readings", listener);
    },
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("imu:status", listener);
      return () => ipcRenderer.removeListener("imu:status", listener);
    },
  },
  remote: {
    status: () => ipcRenderer.invoke("remote:status"),
    start: () => ipcRenderer.invoke("remote:start"),
    stop: () => ipcRenderer.invoke("remote:stop"),
    newKey: () => ipcRenderer.invoke("remote:new-key"),
    // { standby (opened at login, waiting for the phone), folder, autostart: { available, on } }
    settings: () => ipcRenderer.invoke("remote:settings"),
    setAutostart: (on) => ipcRenderer.invoke("remote:set-autostart", on),
    // Over Bluetooth: { available, on, error, address, password: null | "hotspot" | "set" }; its password set.
    bluetooth: () => ipcRenderer.invoke("remote:bluetooth"),
    setBluetoothPassword: (password) => ipcRenderer.invoke("remote:set-bluetooth-password", password),
    onBluetooth: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("remote:bluetooth", listener);
      return () => ipcRenderer.removeListener("remote:bluetooth", listener);
    },
    chooseFolder: () => ipcRenderer.invoke("remote:choose-folder"),
    // Its takes (the remote recording folder's): takes() -> { takes: [{ id, at, size, files }], more };
    // takeDetails(id) -> { ok, details }; editTake(id, details) -> { ok, id, message } (renamed to
    // match); onTakesChanged(cb) when one is changed here or from a phone.
    takes: () => ipcRenderer.invoke("remote:takes"),
    takeDetails: (id) => ipcRenderer.invoke("remote:take-details", id),
    editTake: (id, details) => ipcRenderer.invoke("remote:edit-take", { id, details }),
    onTakesChanged: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("remote:takes-changed", listener);
      return () => ipcRenderer.removeListener("remote:takes-changed", listener);
    },
    // This computer restarted, and its cameras' USB turned off and on, from the device settings
    // page (electron/system-control.js): system() -> { reboot, powerOff, cameraReset }; turned off.
    system: () => ipcRenderer.invoke("remote:system"),
    reboot: () => ipcRenderer.invoke("remote:reboot"),
    // This app closed and opened again (as it was opened) -> { ok, message }
    restartApp: () => ipcRenderer.invoke("remote:restart-app"),
    powerOff: () => ipcRenderer.invoke("remote:power-off"),
    resetCameras: () => ipcRenderer.invoke("remote:reset-cameras"),
    // One camera's USB off and on: { serial, usb, dev } (an OAK camera's id, USB ids, a USB port)
    // -> { ok, message, how, others: [{ dev, serial, usb }] } (the other cameras switched with it)
    resetCamera: (match) => ipcRenderer.invoke("remote:reset-camera", match),
    cameraUsb: (match) => ipcRenderer.invoke("remote:camera-usb", match),
    // A webcam's own controls its browser track hasn't (Linux: its Gain, through v4l2), set and read by its name.
    cameraControl: (label, changes) => ipcRenderer.invoke("remote:camera-control", label, changes),
    // The room left where takes are saved, and whether it has a battery (electron/storage.js):
    // -> { free, total, battery }
    storage: () => ipcRenderer.invoke("remote:storage"),
    // A take saved without asking where: { baseName, files } -> { dir, results }
    saveTake: ({ baseName, files }) => ipcRenderer.invoke("files:save-remote", { baseName, files }),
    //   (a file's clipId instead of its data: a clip written as it was recorded, by clip below)
    // A camera's clip written to disk as it's recorded (camera-video.js): open(ext) -> id; write(id, bytes)
    // -> bytes so far; discard(id). Saved by saveTake with { clipId: id }.
    clip: {
      open: (ext) => ipcRenderer.invoke("clip:open", ext),
      write: (id, data) => ipcRenderer.invoke("clip:write", id, data),
      discard: (id) => ipcRenderer.invoke("clip:discard", id),
    },
    // A clip's labels as a layer of their own (label-layers.js): open() -> id; write(id, { hands, objects })
    // (subtitle lines); close(id, { width, height }); discard(id). Saved by saveTake with { labels: id } beside its
    // clip; finish({ paths, json }) once its take is saved: then its clean picture becomes <name>.mkv with the labels
    // as tracks, and <name> (labels).mp4 has them drawn in (made in the background: onDone says when, each).
    labels: {
      available: () => ipcRenderer.invoke("labels:available"), // -> whether this app can (its ffmpeg)
      open: () => ipcRenderer.invoke("labels:open"),
      write: (id, lines) => ipcRenderer.invoke("labels:write", id, lines),
      close: (id, info) => ipcRenderer.invoke("labels:close", id, info),
      discard: (id) => ipcRenderer.invoke("labels:discard", id),
      finish: (job) => ipcRenderer.invoke("labels:finish", job),
      onDone: (cb) => {
        const listener = (_event, data) => cb(data);
        ipcRenderer.on("labels:done", listener);
        return () => ipcRenderer.removeListener("labels:done", listener);
      },
    },
    // Sentry mode's photos and videos deleted from it: { names } or { all: true } -> { deleted, failed }
    // (baby: true, the baby monitor's sound clips and videos instead)
    deleteSentry: ({ names, all, baby } = {}) => ipcRenderer.invoke("files:delete-sentry", { names, all, baby: baby === true }),
    // The baby monitor's sound, live (baby-monitor.js): a tenth of a second of 16 kHz PCM at a time while someone
    // listens (remote-record.js's /api/listen); onWant(cb) says when someone starts or stops.
    listen: {
      write: (bytes) => ipcRenderer.send("remote:listen-chunk", bytes),
      onWant: (cb) => {
        const listener = (_event, on) => cb(on);
        ipcRenderer.on("remote:want-listen", listener);
        return () => ipcRenderer.removeListener("remote:want-listen", listener);
      },
    },
    // Someone talking to the baby (remote-record.js's /api/talk): onChunk(cb) gets { seq, data: 16 kHz µ-law } a
    // quarter of a second at a time, then { stop: true }.
    talk: {
      onChunk: (cb) => {
        const listener = (_event, t) => cb(t);
        ipcRenderer.on("remote:talk", listener);
        return () => ipcRenderer.removeListener("remote:talk", listener);
      },
    },
    onStatus: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("remote:status", listener);
      return () => ipcRenderer.removeListener("remote:status", listener);
    },
    // What the phone's page shows (about twice a second) and the cameras' previews.
    setState: (state) => ipcRenderer.send("remote:state", state),
    sendPreviews: (list) => ipcRenderer.send("remote:previews", list),
    // A webcam's H.264 for full screen, one picture ({ id, u, key, data, hands }), made here while a page plays it;
    // cb(ids): the cameras whose video pages are playing now.
    sendVideo: (picture) => ipcRenderer.send("remote:video", picture),
    onVideoWant: (cb) => {
      const listener = (_event, ids) => cb(ids);
      ipcRenderer.on("remote:video-want", listener);
      return () => ipcRenderer.removeListener("remote:video-want", listener);
    },
    onWantPreviews: (cb) => {
      const listener = (_event, on) => cb(on);
      ipcRenderer.on("remote:want-previews", listener);
      return () => ipcRenderer.removeListener("remote:want-previews", listener);
    },
    // cb({ id, action }) for each request from the phone; answer with result(id, { ok, message }).
    onCommand: (cb) => {
      const listener = (_event, data) => cb(data);
      ipcRenderer.on("remote:command", listener);
      return () => ipcRenderer.removeListener("remote:command", listener);
    },
    result: (id, result) => ipcRenderer.send("remote:result", { id, result }),
  },

  // Another computer's remote recording, from this app's remote recording page
  // (remote-client.js): { rig: "pi:47821", path, method, body, key } -> { status, type, body }.
  rig: {
    request: (opts) => ipcRenderer.invoke("rig:request", opts),
  },

  // The Hand Tracker website's hand mouse moving this computer's pointer (electron/web-link.js).
  webLink: {
    status: () => ipcRenderer.invoke("weblink:status"),
    start: () => ipcRenderer.invoke("weblink:start"),
    stop: () => ipcRenderer.invoke("weblink:stop"),
    onStatus: (cb) => {
      const listener = (_event, s) => cb(s);
      ipcRenderer.on("weblink:status", listener);
      return () => ipcRenderer.removeListener("weblink:status", listener);
    },
  },

  // Sentry mode's alerts through ntfy (electron/ntfy.js): { server, topic, title, message,
  // tags, priority, click, photo?, filename? } -> { ok }. Its models (sentry-models.js: "finder"
  // or "second"): their bytes, downloaded the first time.
  sentry: {
    ntfy: (req) => ipcRenderer.invoke("sentry:ntfy", req),
    model: (which) => ipcRenderer.invoke("sentry:model", which),
    // (Sign Reader's full translation, an extra: here already? taken off again; onModelBytes(cb): cb(which, n), so many of
    // a file's bytes have come)
    hasModel: (which) => ipcRenderer.invoke("sentry:has-model", which),
    removeModel: (which) => ipcRenderer.invoke("sentry:remove-model", which),
    onModelBytes: (cb) => {
      const listener = (_event, which, n) => cb(which, n);
      ipcRenderer.on("sentry:model-bytes", listener);
      return () => ipcRenderer.removeListener("sentry:model-bytes", listener);
    },
    // An alert (Sentry's, the baby monitor's) to Home Assistant's webhook: { url, payload, files: { photo, video,
    // sound } (their names) } -> { ok, status }; each file's signed link added (remote-record.js's haLink).
    homeAssistant: (job) => ipcRenderer.invoke("ha:webhook", job),
  },

  // A video's signs translated here for another of the user's devices (sign-host.html alone, in its hidden window):
  // onAsk(cb): cb({ id, what, data }); answer(id, answer).
  signs: {
    onAsk: (cb) => ipcRenderer.on("signs:ask", (_event, asked) => cb(asked)),
    answer: (id, answer) => ipcRenderer.send("signs:answer", { id, answer }),
  },

  // Cluster's own app (electron/cluster.js): the Pis running Cluster's service.
  // list() -> { nodes: [{ name, target, online, answering, seen, node, error }], tailscale, at };
  // settings({ target, module, on } | { target, module, key, value }), action({ target, module,
  // action, args }) -> the Pi's answer ({ status, ok?, message?, error? }); forget(name).
  cluster: {
    list: () => ipcRenderer.invoke("cluster:list"),
    settings: (change) => ipcRenderer.invoke("cluster:settings", change),
    action: (what) => ipcRenderer.invoke("cluster:action", what),
    forget: (name) => ipcRenderer.invoke("cluster:forget", name),
    // This computer's apps -> [{ kind, name, here, version, file, url }]; getApp(url): that one downloaded by the browser.
    apps: () => ipcRenderer.invoke("cluster:apps"),
    getApp: (url) => ipcRenderer.invoke("cluster:get-app", url),
    // openApp(kind): that app started on this computer, or brought up -> { opened } | { missing } | { error }
    openApp: (kind) => ipcRenderer.invoke("cluster:open-app", kind),
    // Jobs: files (or a model) picked on this computer -> [{ path, name, size }]; a folder to save
    // results in; upload({ target, job, files }) and download({ target, job, dir }), each telling
    // onProgress(cb) how it's going.
    pickFiles: () => ipcRenderer.invoke("cluster:pick-files"),
    pickModel: () => ipcRenderer.invoke("cluster:pick-model"),
    pickFolder: () => ipcRenderer.invoke("cluster:pick-folder"),
    upload: (what) => ipcRenderer.invoke("cluster:upload", what),
    download: (what) => ipcRenderer.invoke("cluster:download", what),
    // (3D Models' builds through Cluster: a piece of its pictures' zip sent, a piece of its model's files back)
    uploadPiece: (what) => ipcRenderer.invoke("cluster:upload-piece", what),
    resultPiece: (what) => ipcRenderer.invoke("cluster:result-piece", what),
    onProgress: (cb) => {
      const listener = (_event, p) => cb(p);
      ipcRenderer.on("cluster:progress", listener);
      return () => ipcRenderer.removeListener("cluster:progress", listener);
    },
    // (a device's shared folders over its FTP link, as on a phone: electron/cluster-ftp.js, with the phones' Ftp plugin's
    // calls: list, mkdir, download (where: a Save dialog), upload (a file picked here), and its "progress")
    ftp: (() => {
      const call = (channel, what) => ipcRenderer.invoke(channel, what).catch((e) => {
        throw new Error(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
      });
      return {
        list: (what) => call("cluster:ftp-list", what),
        mkdir: (what) => call("cluster:ftp-mkdir", what),
        download: (what) => call("cluster:ftp-download", what),
        upload: (what) => call("cluster:ftp-upload", what),
        addListener: async (_name, cb) => {
          const listener = (_event, p) => cb(p);
          ipcRenderer.on("cluster:ftp-progress", listener);
          return { remove: () => ipcRenderer.removeListener("cluster:ftp-progress", listener) };
        },
      };
    })(),
  },
  // 3D Models' library as files, shared by Hand Tracker and the 3D Models app (electron/model-store.js; model-library.js
  // uses it where shared() says so): list() -> entries; get(id) -> entry | null; glb(id) -> ArrayBuffer | null;
  // put(entry, glb?) (glb: an ArrayBuffer, when it's new or changed); remove(id); onChange(fn(ids)) -> stop.
  models: {
    shared: () => ipcRenderer.invoke("models:shared"),
    list: () => ipcRenderer.invoke("models:list"),
    get: (id) => ipcRenderer.invoke("models:get", id),
    glb: (id) => ipcRenderer.invoke("models:glb", id),
    put: (entry, glb) => ipcRenderer.invoke("models:put", entry, glb),
    remove: (id) => ipcRenderer.invoke("models:remove", id),
    onChange: (fn) => {
      const listener = (_event, ids) => fn(ids);
      ipcRenderer.on("models:changed", listener);
      return () => ipcRenderer.removeListener("models:changed", listener);
    },
  },
  // Cluster Call (its own app: electron/cluster-call.js): hello(device) -> { me, waiting: signals that came before the page
  // was ready, settings }; devices(device) -> your other devices on Tailscale; send(device, address, signal) -> its
  // reply; settings(change) -> { ringWhenClosed, canRingWhenClosed }; onSignal(cb): each call's signal as it comes.
  // (device: which of the simulated devices this page is, in the checks; 0 otherwise.)
  call: {
    hello: (device) => ipcRenderer.invoke("call:hello", device),
    devices: (device) => ipcRenderer.invoke("call:devices", device),
    send: (device, address, signal) => ipcRenderer.invoke("call:send", device, address, signal),
    // Hand Tracker's cameras on this device: rig(device, { do: "list" | "start" | "stop" | "frame", camera, after })
    rig: (device, what) => ipcRenderer.invoke("call:rig", device, what),
    settings: (change) => ipcRenderer.invoke("call:settings", change),
    onSignal: (cb) => {
      const listener = (_event, s) => cb(s);
      ipcRenderer.on("call:signal", listener);
      return () => ipcRenderer.removeListener("call:signal", listener);
    },
    // (whether the window is in view: a hidden one never has a camera open)
    onShown: (cb) => {
      const listener = (_event, on) => cb(!!on);
      ipcRenderer.on("call:shown", listener);
      return () => ipcRenderer.removeListener("call:shown", listener);
    },
    // Outside Tailscale (cluster-call-outside.js, kept by the app): outside(device, action, args) -> its answer
    // ("status", "setup", "ice", "ring", "invite"...); onOutside(cb): how it is, as that changes. pull(device, address,
    // call, after): what a device of someone else's said back about a call this one made to it.
    outside: (device, action, args) => ipcRenderer.invoke("call:outside", device, action, args),
    onOutside: (cb) => {
      const listener = (_event, st) => cb(st);
      ipcRenderer.on("call:outside", listener);
      return () => ipcRenderer.removeListener("call:outside", listener);
    },
    pull: (device, address, call, after) => ipcRenderer.invoke("call:pull", device, address, call, after),
    // Cluster Call and Cluster's Call tab on one computer (electron/call-host.js): inCall(device, on) while a call goes
    // on or rings (the app keeps the calls till it's over); onHost(cb): whether this app has the calls now, and if
    // not which has them, as that changes; showOther(): that app's window brought up.
    inCall: (device, on) => ipcRenderer.invoke("call:in-call", device, on),
    onHost: (cb) => {
      const listener = (_event, st) => cb(st);
      ipcRenderer.on("call:host", listener);
      return () => ipcRenderer.removeListener("call:host", listener);
    },
    showOther: () => ipcRenderer.invoke("call:show-other"),
    // (Cluster: another app's page asked for its calls' window: its Call tab shown)
    onWanted: (cb) => {
      const listener = () => cb();
      ipcRenderer.on("call:wanted", listener);
      return () => ipcRenderer.removeListener("call:wanted", listener);
    },
  },
});
