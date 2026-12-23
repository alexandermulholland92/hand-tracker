/**
 * multi-camera.js — several live cameras at once. Each camera runs in a tile of its own
 * (camera-tile.html: its own hand tracker, so each has its own left and right hand), side
 * by side in the "Several cameras" card, which takes the main view's place while they run (the
 * main camera is paused meanwhile) and goes back when they close. Each camera has a role, where it's worn (head,
 * chest, left or right wrist) or stands (north, south, east, west: camera-roles.js), remembered for that camera. Motion capture
 * records every camera together; stopping merges them into one recording on a shared clock,
 * with each hand named after its camera's role ("Head Left", "Chest Right"…, or "Cam 1 Left"
 * for a camera with no role), which then exports like any recording.
 *
 * The tiles sit in a grid by role: head, chest, left wrist, right wrist (in that order, two to
 * a row; a single camera takes the whole grid); the roles with no camera are listed under it.
 * Changing a camera's role moves it. Each tile takes its camera's shape (a phone held upright
 * gives a tall one, not a wide one with black bars). Each tile can be turned 90° at a time and flipped (mirrored) on its own, remembered
 * for that camera: every camera starts mirrored like a selfie, OAK cameras too. Each tile's Restart stops its
 * camera and starts it again, the others carrying on (and its USB off and on if that didn't bring it back: restartCamera).
 *
 * The picker ticks every camera found (up to four, OAK cameras first) except one that was
 * unticked before; only the ticked ones start. Remote recording shares the picks.
 *
 * Luxonis OAK cameras can be among them (Windows and Linux app): the picker lists each one
 * plugged in ("oak:<id>"), the camera finds the hands itself (a helper each, electron/oak.js),
 * and its tile only draws and records them. They're started one after another, which is
 * easier on USB power than all at once. Their pictures can be left off this screen ("Hide
 * pictures", or Remote recording's page): decoding and drawing them is most of what a small
 * computer like a Raspberry Pi does with four cameras, and the hands don't need them. They're
 * then only drawn as often as remote recording's previews need them.
 *
 *   MultiCamera.init({ prefs, setPref, app: HandTrackerApp, modelOf: () => 0 | 1, phone });
 *   MultiCamera.setOptions({ display, overlay, square, far, gloves, paused, oak, tracking })   // the main window's
 *     More settings, any of them, for every tile now and every tile started later (Tile.setOptions;
 *     an OAK camera is started again with a new far-away setting or new OAK camera options, oak:
 *     { detect, picture, motion, fps } (OakSource.cameraOptions), which run on the camera);
 *     tracking: false while Sentry mode watches with hand tracking off (not while a take records:
 *     its hands are tracked until it stops; meanwhile no take starts): an OAK camera is started
 *     again without the hands' models
 *   await MultiCamera.openPicker();          // choose cameras, then start
 *   await MultiCamera.start(ids);            // (the picker's Start; ids may repeat, for checks)
 *   await MultiCamera.start([id], { preview: true })   // one camera for the small picture alone (small-picture.js: its ⚙ open
 *                                            //   in the Cameras card while the cameras are off), with its own settings:
 *                                            //   not running to anything else (isActive, remote recording, Sentry), and
 *                                            //   Several cameras starting takes its place; false if they run or start
 *   MultiCamera.previewing(); MultiCamera.endPreview()   // that camera's id (or null); let go
 *   MultiCamera.pictures()                   // each tile's picture: [{ id, name, tile, el, frame }]
 *   MultiCamera.borrowOak(); MultiCamera.giveBack()   // the main window's OAK camera let go (to be listed, say), then taken back
 *   MultiCamera.keyOf(camera)                // a webcam's id for remembering it (see keyOf)
 *   MultiCamera.close();
 *   await MultiCamera.startRecording() / MultiCamera.stopRecording(show, extra)   // -> { ok, message } / the take (or null; extra: added to it)
 *     the take's camera_devices: each camera's role, serial and USB port as it started (deviceRecord)
 *   MultiCamera.remoteState(); MultiCamera.previewSources();           // for remote recording (remote-record-ui.js)
 *   MultiCamera.isTracking()                                           // any of the tiles tracks hands now
 *   MultiCamera.sentryViews()                                          // each camera, for Sentry mode (sentry.js)
 *   MultiCamera.secondLook(id) / MultiCamera.setSecondLook(id, on)     // Sentry's second look for a camera that doesn't
 *                                                                      //   find objects itself (its ⚙'s switch, remembered for it)
 *   MultiCamera.setRole(i, role); MultiCamera.setView(i, { rotation, mirror })
 *   MultiCamera.setScreenPictures(on); MultiCamera.screenPictures()   // OAK pictures on this screen (remembered)
 *   MultiCamera.setPreviewWant({ on, focus, ms, focusMs })             // remote recording's previews: how often each is made
 *   MultiCamera.cameraVideo(id) / setCameraVideo(id, on)                // a webcam's own switch: full screen as video (H.264 made here)
 *   MultiCamera.setVideoWant(ids)                                       // the cameras whose video pages are playing (webcams' made then)
 * A Kinect for Xbox One can be among them too (Linux and Windows app), and a Kinect for Xbox 360
 * (Linux, Mac and Windows app: "kinect:360-<serial>", with its tilt motor, light and tilt sensor):
 * the picker lists each one plugged in ("kinect:<id>"), a helper each streams its pictures with their depth (electron/kinect.js),
 * and its tile finds the hands (and bodies) in them, each with where it is. While a take records,
 * the Kinect's depth, infrared and sound (and its full-size colour, if asked) are kept beside it.
 *
 *   MultiCamera.kinectSettings(id) / MultiCamera.setKinectSettings(id, changes)   a Kinect's own
 *                                            // settings ("kinect:<id>", KINECT_OWN), remembered for it
 *   await MultiCamera.saveKinect(baseName)   // the last take's Kinect files, saved beside it -> [{ kind, path, startMs, times, name }]
 *   MultiCamera.oakSettings(id)              // an OAK camera's own settings ("oak:<id>"): { model, hands, depth, fps,
 *                                            //   detect, picture, night, dots }, and what it has (infrared, depth: null till known)
 *   MultiCamera.setOakSettings(id, changes)  // any of those, remembered for that camera; one running starts again with them
 *                                            //   (null: its own settings forgotten, the main window's again)
 * So can a PlayStation 4 camera (Linux and Windows app): the picker lists each one plugged in
 * ("ps4:<its USB port>"; one needing the one-time setup or its firmware file says so), a helper each
 * sends it its firmware and streams its pictures (electron/ps4cam.js), and its tile finds the hands
 * on its left lens's picture, each with where it is while depth is on, and shows its view.
 *
 *   MultiCamera.ps4Settings(id) / MultiCamera.setPs4Settings(id, changes)   a PS4 camera's own
 *                                            // settings ("ps4:<port>", PS4_OWN), remembered for it
 */

(function (global) {
  const MAX_CAMERAS = 4;
  const STATUS_MS = 500;

  let prefs = {}, setPref = () => {}, app = null, modelOf = () => 1, phone = false, onClose = () => {};
  let tileOptions = {}; // the main window's More settings, for every tile (setOptions)
  let els = {};
  let tiles = []; // { name, deviceId, role, view: { rotation, mirror }, label, frame, el, oak (its id, for an OAK camera), oakState }
  let statusTimer = null;
  let recording = false;
  let recordingSince = 0, clockTimer = null;
  let oakOff = []; // the OAK stream listeners, while OAK tiles run
  let restoreOak = false; // the main window's OAK camera was in use: back to it when the tiles close
  let restoreKinect = null; // (and its Kinect: its id)
  let backTimer = null; // (that camera on its way back to the main window)
  let oakLeft = -Infinity, kinectLeft = -Infinity; // when one was last let go: it can't be opened again at once
  let previewing = false; // the one tile is the small picture's (start's preview)
  let pausedMain = false; // (and the main picture was paused for it)
  let starts = 0, starting = 0; // each start's number; how many of Several cameras' own are under way
  let oakPorts = {}; // OAK camera id -> its USB port, from the last listing
  let kinectOff = []; // the Kinect stream listeners, while Kinect tiles run
  let kinectHere = null; // whether this app has Kinects: { ok, reason } (desktop.kinect.available)
  let kinectTakes = []; // the last take's Kinect tiles: [{ id, name }] (saveKinect)
  let ps4Off = []; // the PS4 camera stream listeners, while PS4 camera tiles run
  let home = null; // where the card goes back to when the cameras close: { parent, next }
  let previewWant = { on: false, focus: null, ms: 250, focusMs: 66 }; // remote recording's previews

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isOak = (id) => String(id).startsWith("oak:");
  const isKinect = (id) => String(id).startsWith("kinect:");
  const kinectLabel = (id) => `Kinect for Xbox ${/^360-/.test(String(id)) ? "360" : "One"}${id ? ` (${String(id).slice(-4)})` : ""}`;
  async function kinectAvailable() {
    if (!global.desktop || !desktop.kinect) return false;
    // (Asked again until it's yes: Microsoft's runtime installed meanwhile, say.)
    if (!kinectHere || !kinectHere.ok) kinectHere = await desktop.kinect.available().catch(() => ({ ok: false }));
    return !!kinectHere.ok;
  }
  const isPs4 = (id) => String(id).startsWith("ps4:");
  const ps4Label = (id) => `PlayStation 4 camera${id ? ` (USB ${id})` : ""}`;
  const ps4Available = async () => !!(global.desktop && desktop.ps4cam && (await desktop.ps4cam.available().catch(() => ({ ok: false }))).ok);
  // A webcam's id for remembering it (picks, roles, turn and flip): its device id, but on Android
  // each start of the app gives the cameras new ids, so there it's the camera's name
  // ("cam:camera 0, facing back"), which stays the same. OAK cameras are "oak:<id>".
  const keyOf = (c) => (global.mobile ? `cam:${c.label}` : c.deviceId);
  const OAK_REST = 2500, KINECT_REST = 1500; // ms until one let go can be opened again
  const rest = (left, ms) => sleep(Math.max(0, ms - (performance.now() - left)));
  const oakAvailable = () => !!(global.OakSource && OakSource.available() && global.desktop && desktop.oak && desktop.oak.list);
  // An OAK camera by its model once it's been seen ("OAK-D-W"), and its USB port.
  const oakLabel = (id) => `Luxonis ${(prefs.oakNames || {})[id] || "OAK camera"}${oakPorts[id] ? ` (USB ${oakPorts[id]})` : ""}`;

  // ---------- picking cameras ----------
  async function openPicker() {
    if (previewing) close(true); // (the small picture's camera: free to be listed and picked)
    const cams = await HandTracker.listCameras();
    const chosen = Array.isArray(prefs.multiCameras) ? prefs.multiCameras : [];
    const box = (value, label) => `<label class="multi-cam-pick"><input type="checkbox" value="${esc(value)}"${chosen.includes(value) ? " checked" : ""} /> ${esc(label)}</label>`;
    els.pickList.innerHTML = cams.map((c) => box(keyOf(c), c.label)).join("") + (oakAvailable() ? '<div id="multiCamOak" class="note">Looking for Luxonis OAK cameras…</div>' : "");
    els.dialog.hidden = false;
    updatePickButton();
    if (await kinectAvailable()) {
      const kinects = await desktop.kinect.list().catch(() => []);
      if (kinects.length) els.pickList.insertAdjacentHTML("afterbegin", kinects.map((k) => box(`kinect:${k.id}`, kinectLabel(k.id))).join(""));
    }
    if (await ps4Available()) await listPs4(box);
    if (oakAvailable()) await listOak(box);
    tickNew();
    updatePickButton();
  }

  // Every camera found is ticked, up to four (OAK cameras first), except one unticked before
  // (here or in Remote recording) or meanwhile.
  function tickNew() {
    const off = Array.isArray(prefs.multiCamerasOff) ? prefs.multiCamerasOff : [];
    const boxes = [...els.pickList.querySelectorAll("input")];
    let n = boxes.filter((b) => b.checked).length;
    const special = (x) => isOak(x.value) || isKinect(x.value) || isPs4(x.value);
    for (const b of [...boxes.filter(special), ...boxes.filter((x) => !special(x))]) {
      if (n >= MAX_CAMERAS) break;
      if (b.checked || b.dataset.touched || off.includes(b.value)) continue;
      b.checked = true;
      n++;
    }
  }

  // The OAK cameras plugged in, once OAK support is set up. One the main window is using
  // isn't free to list: it's let go first (and taken back if the picker is canceled).
  async function listOak(box) {
    const area = $("multiCamOak");
    try {
      const status = await desktop.oak.status();
      if (!status.ready) {
        area.innerHTML = 'Luxonis OAK cameras need a one-time setup first. <button id="multiCamOakSetup">Set up OAK support…</button>';
        $("multiCamOakSetup").onclick = async () => {
          try {
            if (await OakSource.ensureReady()) openPicker();
          } catch (err) {
            area.textContent = errText(err);
          }
        };
        return;
      }
      borrowOak();
      await rest(oakLeft, OAK_REST); // the camera resets before it can be listed again
      const { devices, silent } = await desktop.oak.list({ detail: true });
      if (!area.isConnected) return; // the picker went meanwhile
      oakPorts = Object.fromEntries(devices.map((d) => [d.id, d.name]));
      // One plugged in that didn't answer is said, rather than just missing.
      const stuck = silent.length ? `<div class="note">${esc(OakSource.silentNote(silent))}</div>` : "";
      area.outerHTML = (devices.length ? devices.map((d) => box(`oak:${d.id}`, oakLabel(d.id))).join("") : stuck ? "" : '<div class="note">No Luxonis OAK cameras found.</div>') + stuck;
    } catch (err) {
      if (area.isConnected) area.textContent = `Luxonis OAK cameras: ${errText(err)}`;
    }
    updatePickButton();
  }

  // The PS4 cameras plugged in, once its support is set up (one plugged in before then asks for the
  // one-time setup), and its firmware file asked for while it hasn't been chosen and one needs it.
  async function listPs4(box) {
    const got = await desktop.ps4cam.list().catch(() => ({ devices: [] }));
    const devices = got.devices || [];
    const ask = got.setup ? 'A PlayStation 4 camera is plugged in: it needs a one-time setup first. <button id="multiCamPs4Setup">Set up PS4 camera support…</button>'
      : devices.some((d) => !d.ready) && !got.firmware ? 'The PlayStation 4 camera needs its firmware file (firmware.bin, Sony\'s), chosen once. <button id="multiCamPs4Firmware">Choose it…</button>' : "";
    if (!devices.length && !ask) return;
    els.pickList.insertAdjacentHTML("afterbegin", devices.map((d) => box(`ps4:${d.id}`, ps4Label(d.id))).join("") + (ask ? `<div id="multiCamPs4" class="note">${ask}</div>` : ""));
    const area = $("multiCamPs4"), setup = $("multiCamPs4Setup"), firmware = $("multiCamPs4Firmware");
    if (setup) {
      setup.onclick = async () => {
        setup.disabled = true;
        try {
          await desktop.ps4cam.setup((line) => (area.textContent = line));
          openPicker();
        } catch (err) {
          area.textContent = `The setup didn't finish: ${errText(err)}`;
        }
      };
    }
    if (firmware) {
      firmware.onclick = async () => {
        const r = await desktop.ps4cam.chooseFirmware().catch((err) => ({ ok: false, reason: errText(err) }));
        if (r.ok) area.textContent = "Its firmware is kept: the camera starts with it.";
        else if (!r.canceled) area.textContent = r.reason;
      };
    }
  }

  function picked() {
    return [...els.pickList.querySelectorAll("input:checked")].map((i) => i.value);
  }
  function updatePickButton() {
    const n = picked().length;
    const available = els.pickList.querySelectorAll("input").length;
    els.pickNote.textContent = !available ? "No cameras found." : available < 2 ? "Only one camera is connected: plug in another to track several at once." : `Pick up to ${MAX_CAMERAS}.`;
    const kinectAlone = n === 1 && picked().some(isKinect), ps4Alone = n === 1 && picked().some(isPs4);
    els.start.disabled = (n < 2 && !kinectAlone && !ps4Alone) || n > MAX_CAMERAS;
    els.start.textContent = n > MAX_CAMERAS ? `At most ${MAX_CAMERAS} cameras` : kinectAlone ? "Start the Kinect" : ps4Alone ? "Start the PS4 camera" : `Start ${n >= 2 ? n : ""} cameras`.replace("  ", " ");
  }

  // ---------- the tiles ----------
  // The card in the main view's place (before any tile's page loads: moving one reloads it),
  // or back where it was.
  function inPlace(on) {
    const wrap = $("wrap");
    if (!wrap || !els.card) return;
    if (on && !home) {
      home = { parent: els.card.parentNode, next: els.card.nextSibling };
      wrap.parentNode.insertBefore(els.card, wrap);
      els.card.classList.add("in-place");
      wrap.hidden = true;
    } else if (!on && home) {
      home.parent.insertBefore(els.card, home.next);
      home = null;
      els.card.classList.remove("in-place");
      wrap.hidden = false;
    }
  }

  // The main window's OAK camera, let go for a tile (or the list): taken back when the tiles close (giveBack).
  function borrowOak() {
    if (backTimer && restoreOak === "soon") clearTimeout(backTimer);
    else if (global.OakSource && OakSource.isActive()) {
      OakSource.stop();
      oakLeft = performance.now();
    } else return;
    backTimer = null;
    restoreOak = true;
  }
  // Its Kinect likewise.
  function borrowKinect() {
    if (!global.KinectSource || !KinectSource.isActive()) return;
    restoreKinect = KinectSource.id();
    KinectSource.stop();
    kinectLeft = performance.now();
  }
  // Back to the main window, once it can be opened again (unless something else was picked there meanwhile).
  function giveBack() {
    const kinect = restoreKinect, still = () => HandTracker.getSource() === "external";
    restoreKinect = null;
    if (kinect && app && app.useKinect) rest(kinectLeft, KINECT_REST).then(() => !tiles.length && still() && app.useKinect(kinect));
    if (restoreOak !== true) return;
    restoreOak = app && app.useOak ? "soon" : false;
    if (!restoreOak) return;
    backTimer = setTimeout(() => {
      backTimer = null;
      restoreOak = false;
      if (still()) app.useOak();
    }, Math.max(0, OAK_REST - (performance.now() - oakLeft)));
  }

  async function start(deviceIds, { preview = false } = {}) {
    if (preview && (starting || (tiles.length && !previewing))) return false;
    if (!preview || previewing) close(true);
    const run = ++starts; // (closed or started again before its tiles are there: this start is let go)
    if (!preview) starting++;
    try {
      return await startTiles(deviceIds, preview, () => run === starts);
    } finally {
      if (!preview) starting--;
    }
  }
  async function startTiles(deviceIds, preview, wanted) {
    if (!preview) inPlace(true);
    const cams = await HandTracker.listCameras();
    if (!wanted()) return false;
    const find = (id) => cams.find((c) => c.deviceId === id || keyOf(c) === id);
    const labelOf = (id) => (isOak(id) ? oakLabel(id.slice(4)) : isKinect(id) ? kinectLabel(id.slice(7)) : isPs4(id) ? ps4Label(id.slice(4)) : (find(id) || {}).label || (id.startsWith("cam:") ? id.slice(4) : "Camera"));
    // (A camera by name that isn't found by its id is looked for by its name in its tile.)
    const deviceOf = (id) => (find(id) || {}).deviceId || id;
    // An OAK camera or a Kinect the main window is using can't be a tile too.
    if (deviceIds.some(isOak)) {
      borrowOak();
      await rest(oakLeft, OAK_REST);
    }
    if (deviceIds.some(isKinect)) {
      borrowKinect();
      await rest(kinectLeft, KINECT_REST);
    }
    if (!wanted()) return false;
    // The main camera's tracking pauses while the tiles track (they'd compete for the same computer). For the small
    // picture's camera only a phone's does (it may have one camera at a time): a computer's main picture carries on.
    previewing = preview;
    if (!preview) HandTracker.setPaused(true);
    else if (phone && HandTracker.getSource() === "camera" && !HandTracker.isPaused()) {
      pausedMain = true;
      HandTracker.setPaused(true);
      onClose(); // (the main window's Pause button says so)
    }
    els.dialog.hidden = true;
    els.card.classList.toggle("preview", preview); // (only its picture is seen, where the small picture is)
    els.card.hidden = false;
    els.grid.className = "multi-cam-grid";
    const ids = deviceIds.slice(0, MAX_CAMERAS);
    const saved = prefs.multiCameraRoles || {};
    const roles = CameraRoles.assign(ids.map((id) => ({ name: labelOf(id), saved: saved[id] })));
    tiles = ids.map((id, i) => {
      const name = `Cam ${i + 1}`;
      const view = viewOf(id);
      const el = document.createElement("div");
      el.className = "multi-cam-tile";
      el.innerHTML =
        `<div class="multi-cam-pic"><iframe title="${esc(name)}" allow="camera"></iframe></div><div class="multi-cam-caption"><b>${esc(name)}</b> ` +
        `<select class="role" data-i="${i}" title="Where this camera is worn: its hands are named after it, and its picture goes in that block">${CameraRoles.options(roles[i])}</select> ` +
        `<button type="button" class="rot" data-i="${i}" title="Turn this camera's picture (and its tracking) 90° clockwise"></button> ` +
        `<button type="button" class="flip" data-i="${i}" aria-pressed="false" title="Show this camera's picture mirrored (only the look: the left hand stays the left)">Flip</button> ` +
        `<button type="button" class="gear" data-i="${i}" aria-expanded="false" title="This camera's own settings">⚙</button> ` +
        `<button type="button" class="restart" data-i="${i}" title="Stop this camera and start it again (if it doesn't come back, its USB is turned off and on, where this computer can, and it's started once more)">Restart</button> ` +
        `<button type="button" class="plant" data-i="${i}" hidden title="Name the plant or fungus in this camera's picture: its middle, or anywhere you click or tap (Plant namer on cameras (beta), in More settings)">🌿</button> ` +
        `<span class="lbl">${esc(labelOf(id))}</span> <span class="st"></span> <button type="button" class="retry" data-i="${i}" hidden>Try again</button></div>` +
        '<div class="multi-cam-set" hidden></div>';
      const frame = el.querySelector("iframe");
      const look = `mirror=${view.mirror ? 1 : 0}&rot=${view.rotation}${phone ? "&phone=1" : ""}`;
      const k = isKinect(id) ? kinectSettingsOf(id) : null;
      frame.src = isOak(id)
        ? `camera-tile.html?oak=${encodeURIComponent(id.slice(4))}&${look}&name=${encodeURIComponent(name)}`
        : k
          ? `camera-tile.html?kinect=${encodeURIComponent(id.slice(7))}&${look}&model=${k.model === "lite" ? 0 : 1}&name=${encodeURIComponent(name)}&bodies=${k.bodies ? 1 : 0}&people=${k.people}&faces=${k.faces ? 1 : 0}&view=${k.picture}`
          : isPs4(id)
            ? `camera-tile.html?ps4=${encodeURIComponent(id.slice(4))}&${look}&model=${ps4SettingsOf(id).model === "lite" ? 0 : 1}&name=${encodeURIComponent(name)}`
            : webcamSrc(id, name, look, deviceOf(id), labelOf(id));
      els.grid.appendChild(el);
      return { name, deviceId: id, role: roles[i], view, label: labelOf(id), frame, el, oak: isOak(id) ? id.slice(4) : null, oakState: "", kinect: isKinect(id) ? id.slice(7) : null, ps4: isPs4(id) ? id.slice(4) : null,
        webcamWith: isOak(id) || k || isPs4(id) ? null : webcamFixed(id), camDevice: deviceOf(id), camLabel: labelOf(id) };
    });
    tiles.forEach(showView);
    tiles.forEach(applyOptions);
    showPlantButtons();
    layout();
    showPictures();
    if (tiles.some((t) => t.oak)) startOakTiles(tiles.filter((t) => t.oak));
    if (tiles.some((t) => t.kinect)) startKinectTiles(tiles.filter((t) => t.kinect));
    if (tiles.some((t) => t.ps4)) startPs4Tiles(tiles.filter((t) => t.ps4));
    els.record.disabled = false;
    if (!preview) els.note.textContent = "Each camera has its own hand tracker. With several cameras each one runs slower than a single camera would.";
    clearInterval(statusTimer);
    statusTimer = setInterval(() => {
      for (const t of tiles) {
        const api = isWebcam(t) ? tileApi(t) : null;
        if (api && api.webcamInfo) t.webcamInfo = api.webcamInfo();
      }
      findWebcamObjects();
      showStatus();
      checkFrozen();
      for (const t of tiles) if (t.settingsOpen) drawSettings(t, false);
    }, STATUS_MS);
    if (!preview) els.card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return true;
  }
  // The small picture's camera let go (or its start, under way): nothing of Several cameras' own.
  function endPreview() {
    if (previewing) close();
    else if (!starting && !tiles.length) {
      starts++;
      giveBack();
    }
  }
  // Each tile's picture, for the small picture.
  const pictures = () => tiles.map((t) => ({ id: t.deviceId, name: CameraRoles.label(t.role) || t.label, tile: t.el, el: t.el.querySelector(".multi-cam-pic"), frame: t.frame }));

  // A camera's name in its hands' names and the recording: its role, or "Cam 1".
  const nameOf = (t) => CameraRoles.label(t.role) || t.name;

  // A role picked for one camera: a camera that had it takes this one's old role.
  function setRole(i, role) {
    if (!tiles[i] || (role && !CameraRoles.ROLES.some((r) => r.id === role))) return;
    const roles = CameraRoles.pick(tiles.map((t) => t.role), i, role);
    const saved = { ...(prefs.multiCameraRoles || {}) };
    tiles.forEach((t, j) => {
      t.role = roles[j];
      t.el.querySelector("select.role").value = t.role;
      saved[t.deviceId] = t.role;
    });
    setPref("multiCameraRoles", saved);
    layout();
  }

  // Each tile in its role's block (by CSS order, so no tile's page reloads), the rest "no camera".
  function layout() {
    const { slots, emptyLabels } = CameraRoles.blocks(tiles.map((t) => t.role));
    tiles.forEach((t, i) => (t.el.style.order = slots[i]));
    els.grid.classList.toggle("one", tiles.length === 1);
    if (els.missing) els.missing.textContent = tiles.length && emptyLabels.length ? `Not connected: ${emptyLabels.join(", ")}` : "";
  }

  // A tile in its camera's shape (once its size is known), no taller than most of the window.
  function shape(t, st) {
    if (!st || !st.width || !st.height) return;
    const ratio = st.width / st.height;
    if (t.ratio === ratio) return;
    t.ratio = ratio;
    t.frame.style.aspectRatio = `${st.width} / ${st.height}`;
    t.frame.style.maxWidth = `calc(75vh * ${ratio.toFixed(4)})`;
  }

  // A camera's turn and flip, remembered for it: every camera starts mirrored like a selfie.
  function viewOf(id) {
    const v = (prefs.multiCameraView || {})[id] || {};
    return { rotation: [0, 90, 180, 270].includes(v.rotation) ? v.rotation : 0, mirror: typeof v.mirror === "boolean" ? v.mirror : true };
  }
  function setView(i, change) {
    const t = tiles[i];
    if (!t) return;
    const next = { ...t.view };
    if (change.rotation !== undefined) next.rotation = (((Math.round(Number(change.rotation) / 90) * 90) % 360) + 360) % 360;
    if (change.mirror !== undefined) next.mirror = !!change.mirror;
    t.view = next;
    const api = tileApi(t);
    if (api && api.setView) api.setView(next);
    setPref("multiCameraView", { ...(prefs.multiCameraView || {}), [t.deviceId]: next });
    showView(t);
  }
  function showView(t) {
    t.el.querySelector("button.rot").textContent = `⟳ ${t.view.rotation}°`;
    const flip = t.el.querySelector("button.flip");
    flip.classList.toggle("active", t.view.mirror);
    flip.setAttribute("aria-pressed", String(t.view.mirror));
  }

  // ---------- More settings in every tile ----------
  // A tile gets the main window's settings once its page is up (Pause only when on: a tile
  // starts tracking), and every change after that.
  async function applyOptions(t) {
    let api = null;
    for (let i = 0; i < 100 && tiles.includes(t) && !(api = tileApi(t)); i++) await sleep(100);
    if (!api || !api.setOptions || !tiles.includes(t)) return;
    api.setOptions({ tracking: tracking(t) }); // (from its first frame)
    await api.ready.catch(() => {});
    if (!tiles.includes(t)) return;
    const { paused, ...rest } = tileOptions;
    api.setOptions(forTile(t, { ...(paused ? tileOptions : rest), tracking: tracking(t) }));
    if (isWebcam(t)) applyWebcam(t);
  }
  // An OAK camera's objects are drawn by its own Show objects (its found objects are left out where
  // that's off), not the main window's Show → Objects, which is the one camera's view's (2026-11-15:
  // pi's was off, so no camera there drew any). A webcam's (its Find objects') likewise.
  const forTile = (t, o) => ((t.oak || isWebcam(t)) && o.display ? { ...o, display: { ...o.display, objects: true } } : o);
  function setOptions(o = {}) {
    tileOptions = { ...tileOptions, ...o };
    for (const t of tiles) {
      const api = tileApi(t);
      if (api && api.setOptions) api.setOptions(forTile(t, { ...o, tracking: tracking(t) }));
    }
    syncOak();
  }
  // Far-away hands as an OAK camera's helper takes it.
  const oakFar = (far) => (far && far.enabled ? { far: far.focus || "both", allHands: far.raisedOnly === false } : { far: null, allHands: false });
  // Each OAK camera's own settings, set on remote recording's page and remembered by its id
  // ("oak:<id>"): only those changed there; the rest are the main window's (its model, both
  // hands, depth, More settings → OAK camera).
  const OAK_OWN = {
    model: (v) => ["lite", "full"].includes(v), hands: (v) => [1, 2].includes(v), depth: (v) => typeof v === "boolean", fps: (v) => [0, 60].includes(v),
    detect: (v) => typeof v === "boolean", picture: (v) => OakSource.VIEWS.includes(v), night: (v) => ["auto", "on", "off"].includes(v), dots: (v) => typeof v === "boolean",
    imu: (v) => typeof v === "boolean", showObjects: (v) => typeof v === "boolean",
    // (its zoom, its percent: on the camera, its picture's middle, which its hands are found in, shown and recorded; the
    // user, 2026-11-30, "yes fix the oak helper")
    zoom: (v) => [100, 150, 200, 300, 400].includes(v),
  };
  const oakOwn = (id) => ((prefs && prefs.oakCameraOptions) || {})[id] || {};
  // Its settings as they are: { model, hands, depth, fps, detect, picture, night, dots, imu }. imu: its motion
  // sensor's readings and posture (imu-body.js), off until turned on for that camera.
  function oakSettingsOf(id) {
    const own = oakOwn(id), main = tileOptions.oak || {};
    const o = { model: modelOf() === 1 ? "full" : "lite", hands: 2, depth: true, fps: Number(main.fps) || 0, detect: !!main.chosenDetect, picture: OakSource.VIEWS.includes(main.picture) ? main.picture : "color",
      night: ["on", "off"].includes(main.night) ? main.night : "auto", dots: !!main.dots, imu: false,
      showObjects: true, zoom: 100 }; // (Show objects: the objects it finds drawn on its picture, here and in remote recording's previews; 2026-11-15)
    for (const k of Object.keys(OAK_OWN)) if (OAK_OWN[k](own[k])) o[k] = own[k];
    return o;
  }
  // What an OAK camera's helper is started with now: its model, one or two hands and depth,
  // whether it finds hands (not with hand tracking off), its far-away mode (only with hands) and
  // its OAK options, which run on it (Sentry mode's needs added: its small grey picture, and the
  // objects for "ignore pets and animals").
  function oakStart(t) {
    const hands = tracking(t), o = oakSettingsOf(t.deviceId), main = tileOptions.oak || {};
    const options = OakSource.cameraOptions({ ...main, fps: o.fps, detect: o.detect || !!main.needObjects, picture: o.picture, night: o.night, dots: o.dots });
    // (h264: its colour picture as H.264 too, from the camera's own encoder: remote recording's full screen plays it)
    // (depthFrames: its depth pictures on request, with its depth on: 3D Models' real size, scanning, lining up)
    return { lm: o.model, twoHands: o.hands !== 1, xyz: o.depth, depthFrames: !!o.depth, ...(hands ? oakFar(tileOptions.far) : { far: null, allHands: false }), ...options, hands, imu: !!o.imu, h264: true,
      zoom: o.zoom > 100 ? o.zoom / 100 : undefined }; // (its own zoom, never the main window's OAK camera's)
  }
  // An OAK camera keeps what it was started with: one that's running (or failed) is started
  // again when that changes (the hands, with hand tracking off or on; far-away hands; its
  // settings). One waiting its turn or starting isn't: it starts with them, or once it runs.
  function syncOak() {
    for (const t of tiles) if (t.oak && t.oakWith && t.oakState !== "starting" && !t.restarting && t.oakWith !== JSON.stringify(oakStart(t))) restartOak(t);
  }
  // Remote recording's page: an OAK camera's own settings, and what it's known to have (from its
  // last start: an infrared light for night vision, depth cameras), null until it's been started.
  function oakSettings(id) {
    const kind = ((prefs && prefs.oakKinds) || {})[String(id).replace(/^oak:/, "")] || {};
    return { ...oakSettingsOf(id), infrared: typeof kind.infrared === "boolean" ? kind.infrared : null, hasDepth: typeof kind.depth === "boolean" ? kind.depth : null };
  }
  function setOakSettings(id, changes = {}) {
    const all = { ...((prefs && prefs.oakCameraOptions) || {}) };
    if (changes === null) delete all[id];
    else {
      const own = { ...oakOwn(id) };
      for (const k of Object.keys(OAK_OWN)) if (k in changes && OAK_OWN[k](changes[k])) own[k] = changes[k];
      all[id] = own;
    }
    setPref("oakCameraOptions", all);
    syncOak();
    return oakSettings(id);
  }
  async function restartOak(t, message = "Starting the OAK camera again with the new settings…") {
    t.oakState = "starting";
    t.restarting = true; // (its old helper says "stopped" meanwhile: it's still being started again)
    t.grey = t.objects = null; // (Sentry mode measures afresh once the camera's back)
    const api = tileApi(t);
    if (api && api.oakStatus) api.oakStatus({ status: "starting", message });
    await desktop.oak.streamStop(t.oak).catch(() => {});
    await sleep(2500); // until the camera is let go
    t.restarting = false;
    if (tiles.includes(t)) await startOakTiles([t]);
  }

  // Hand tracking: each camera's own switch (remote recording's page, under its ⚙; on unless
  // it's turned off there), and off for every camera while Sentry mode watches with it off
  // (tileOptions.tracking). A take keeps what each camera had when it started until it stops: a
  // camera with it off records its video only, and one with it on keeps its hands.
  const ownTracking = (id) => ((prefs && prefs.cameraTracking) || {})[id] !== false;
  const tracking = (t) => (recording && typeof t.takeHands === "boolean" ? t.takeHands : tileOptions.tracking !== false && ownTracking(t.deviceId));
  function setTracking(id, on) {
    const all = { ...((prefs && prefs.cameraTracking) || {}) };
    if (on) delete all[id];
    else all[id] = false;
    setPref("cameraTracking", all);
    applyTracking();
  }
  function applyTracking() {
    for (const t of tiles) {
      const api = tileApi(t);
      if (api && api.setOptions) api.setOptions({ tracking: tracking(t) });
    }
    syncOak(); // (an OAK camera finds hands on its own processor: started again without them, or with)
  }
  // Sentry's second look at an animal found in a camera's picture (sentry.js): each camera's own
  // switch (under its ⚙: off unless it's turned on there). Not an OAK camera's: its animals always
  // have one. Its model is downloaded as it's first turned on (second-look.js).
  const ownSecondLook = (id) => !isOak(id) && ((prefs && prefs.cameraSecondLook) || {})[id] === true;
  function setSecondLook(id, on) {
    const all = { ...((prefs && prefs.cameraSecondLook) || {}) };
    if (on && !isOak(id)) all[id] = true;
    else delete all[id];
    setPref("cameraSecondLook", all);
    if (on && global.SecondLook) SecondLook.prepare(true);
  }

  // Remote recording's full screen as video for a webcam (its own switch, under its ⚙: off unless turned
  // on there): its picture made into H.264 here (camera-tile.js startVideo: this computer's processor,
  // where it has no encoder chip, a Raspberry Pi's say), only while a page plays it. An OAK camera's comes
  // from the camera itself; a Kinect's and a PS4 camera's not at all (their pictures, as before).
  const isWebcam = (t) => !!t && !t.oak && !t.kinect && !t.ps4;
  const ownVideo = (id) => !/^(oak|kinect|ps4):/.test(String(id)) && ((prefs && prefs.cameraVideo) || {})[id] === true;
  function setCameraVideo(id, on) {
    const all = { ...((prefs && prefs.cameraVideo) || {}) };
    if (on && !/^(oak|kinect|ps4):/.test(String(id))) all[id] = true;
    else delete all[id];
    setPref("cameraVideo", all);
    for (const t of tiles) if (t.deviceId === id) t.videoCant = false; // (tried again, when next asked for)
    applyVideoWant();
  }
  // The cameras whose video pages are playing now (remote recording's server says): each such webcam's made
  // (once its tile's started), the others' stopped.
  let videoWant = [];
  function setVideoWant(ids) {
    videoWant = Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [];
    applyVideoWant();
  }
  function applyVideoWant() {
    for (const t of tiles) {
      if (!isWebcam(t)) continue;
      const api = tileApi(t);
      if (!api || !api.startVideo) continue;
      const want = !previewing && ownVideo(t.deviceId) && !t.videoCant && videoWant.includes(t.deviceId);
      if (want && !t.videoStarting && !(api.video && api.video())) {
        t.videoStarting = true;
        const id = t.deviceId;
        api.startVideo(({ u, key, data, hands }) => desktop.remote && desktop.remote.sendVideo && desktop.remote.sendVideo({ id, u, key, data, hands }))
          .then((ok) => {
            if (!ok) t.videoCant = true; // (this computer can't make it: its pictures, and not offered again until its switch is)
          }, () => (t.videoCant = true))
          .finally(() => (t.videoStarting = false));
      } else if (!want && api.video && api.video()) {
        api.stopVideo();
      }
    }
  }

  const tileApi = (t) => {
    try {
      return t.frame.contentWindow && t.frame.contentWindow.Tile;
    } catch {
      return null;
    }
  };

  function showStatus() {
    if (videoWant.length) applyVideoWant(); // (a webcam whose tile is ready only now)
    for (const t of tiles) {
      const api = tileApi(t);
      const st = api ? api.status() : null;
      // (With hand tracking off, nothing about the hands.)
      const hands = st && st.tracking === false ? "" : st && st.hands.length ? st.hands.join(" + ") : "no hands";
      t.el.querySelector(".st").textContent = !st ? "starting…" : st.error ? st.error : `${st.fps} fps${hands ? ` · ${hands}` : ""}${st.recording ? " · recording" : ""}${t.oak && !screenPictures() ? " · picture off" : ""}`;
      t.el.querySelector(".retry").hidden = !((t.oak || t.kinect || t.ps4) && st && st.error && t.oakState !== "starting");
      t.el.querySelector(".restart").disabled = !!t.byHand || recording; // (not while a take records)
      if (st && !st.error) shape(t, st);
    }
  }

  // An OAK camera that didn't start (or stopped) is started again, the others carry on.
  function retryOak(t) {
    if (!t || !t.oak || t.oakState === "starting") return;
    t.el.querySelector(".retry").hidden = true;
    const api = tileApi(t);
    if (api && api.oakStatus) api.oakStatus({ status: "starting" });
    startOakTiles([t]);
  }

  // ---------- OAK cameras in tiles ----------
  // One after another: each is started once its tile is ready, and the next once it runs
  // (or failed, or 30 s went by).
  async function startOakTiles(list) {
    if (!oakOff.length) oakOff = [desktop.oak.onStreamFrame(onOakFrame), desktop.oak.onStreamStatus(onOakStatus)];
    const model = modelOf();
    for (const t of list) {
      let api = null;
      for (let i = 0; i < 100 && tiles.includes(t) && !(api = tileApi(t)); i++) await sleep(100);
      if (!api || !tiles.includes(t)) continue;
      await api.ready.catch(() => {});
      if (!tiles.includes(t)) return;
      t.oakState = "starting";
      const start = oakStart(t);
      t.oakWith = JSON.stringify(start);
      try {
        await desktop.oak.streamStart(t.oak, start);
      } catch (err) {
        t.oakState = "error";
        api.oakStatus({ status: "error", message: errText(err) });
        continue;
      }
      for (let i = 0; i < 300 && tiles.includes(t) && t.oakState === "starting"; i++) await sleep(100);
    }
  }

  // ---------- Kinects in tiles ----------
  // Each Kinect's own settings, set on remote recording's page (its ⚙) and remembered by its id
  // ("kinect:<id>"): the rest are the main window's (its hand model) or the Kinect's own defaults.
  //   picture: what its tile shows (the picture, its depth, the two laid over each other, side by side);
  //   night: hands found on the infrared camera ("on": it sees in the dark), the colour one ("off"), or
  //     the infrared one while it's dark ("auto"); size: the colour picture's size for tracking;
  //   bodies, people: bodies tracked (and how many people); depth: each hand's place from the depth;
  //   saveDepth / saveColor / saveSound: kept with each take (the depth and infrared; the colour camera's
  //     own 1920 x 1080 pictures; the four microphones); mics: its microphones on;
  //   exposure: the colour camera's (-2 to 2 brighter or darker); led: its light; range: depth's far limit (m);
  //   filters: the depth smoothed (libfreenect2's two filters: on a Raspberry Pi they'd take most of
  //     its graphics chip, which the hand model needs); processing: where the depth is worked out
  //     (Linux: "auto" the graphics chip where it can, "gpu", "cpu" the processor).
  //   A Kinect for Xbox 360's ("kinect:360-…"): tilt: its head's tilt motor (-27° to 27°); light: its
  //     light (off, green, red, yellow, or blinking); size: 640x480 or 1280x960 (its colour camera's
  //     bigger picture, 10 to 15 a second); it has no filters, processing, exposure or led of these.
  const KINECT_OWN = {
    model: (v) => ["lite", "full"].includes(v), hands: (v) => [1, 2].includes(v), picture: (v) => ["color", "depth", "blend", "side"].includes(v), night: (v) => ["auto", "on", "off"].includes(v),
    size: (v) => ["960x540", "1440x810", "1920x1080", "640x480", "1280x960"].includes(v), bodies: (v) => typeof v === "boolean", people: (v) => Number.isInteger(v) && v >= 1 && v <= 6, depth: (v) => typeof v === "boolean",
    faces: (v) => typeof v === "boolean",
    saveDepth: (v) => typeof v === "boolean", saveColor: (v) => typeof v === "boolean", saveSound: (v) => typeof v === "boolean", mics: (v) => typeof v === "boolean",
    exposure: (v) => [-2, -1, 0, 1, 2].includes(v), led: (v) => ["on", "dim", "off"].includes(v), range: (v) => [3, 4.5, 8].includes(v),
    filters: (v) => typeof v === "boolean", processing: (v) => ["auto", "gpu", "cpu"].includes(v),
    tilt: (v) => Number.isInteger(v) && v >= -27 && v <= 27, light: (v) => ["off", "green", "red", "yellow", "blink-green", "blink-red-yellow"].includes(v),
    sentryDepth: (v) => typeof v === "boolean", sentryPicture: (v) => typeof v === "boolean",
  };
  const is360 = (id) => /^kinect:360-/.test(String(id));
  const kinectOwn = (id) => ((prefs && prefs.kinectCameraOptions) || {})[id] || {};
  function kinectSettingsOf(id) {
    const k360 = is360(id);
    const o = { model: modelOf() === 1 ? "full" : "lite", hands: 2, picture: "color", night: "auto", size: k360 ? "640x480" : "960x540", bodies: true, people: 1, depth: true, faces: false,
      saveDepth: true, saveColor: false, saveSound: true, mics: true, exposure: 0, led: "on", range: 4.5, filters: false, processing: "auto", tilt: 0, light: "green",
      sentryDepth: true, sentryPicture: true };
    const own = kinectOwn(id);
    const sizes = k360 ? ["640x480", "1280x960"] : ["960x540", "1440x810", "1920x1080"];
    for (const k of Object.keys(KINECT_OWN)) if (KINECT_OWN[k](own[k]) && (k !== "size" || sizes.includes(own[k]))) o[k] = own[k];
    return o;
  }
  function kinectSettings(id) {
    const t = tiles.find((x) => x.deviceId === id);
    // (linux: its depth is worked out here, by libfreenect2: the smoothing and where are choices;
    // k360: a Kinect for Xbox 360, with its tilt and light, and t.kinectMotion its tilt sensor's last.)
    return { ...kinectSettingsOf(id), running: !!t, mics: kinectSettingsOf(id).mics, hasMics: t ? t.kinectMics : null, pipeline: t ? t.kinectPipeline || "" : "", linux: /Linux/i.test(navigator.platform || ""),
      k360: is360(id), motion: t ? t.kinectMotion || null : null, firmwareChoice: is360(id) && !/Win/i.test(navigator.platform || ""), audioFirmware: t ? t.kinectFirmware : null };
  }
  // What a Kinect's helper is started with; a change to its size, microphones or where its depth
  // is worked out starts it again, the rest change as it runs (applyKinect).
  const kinectSource = (o) => (o.night === "on" ? "infrared" : o.night === "off" ? "color" : "auto");
  const kinectStart = (t) => {
    const o = kinectSettingsOf(t.deviceId);
    return { source: kinectSource(o), size: o.size, mics: o.mics, pipeline: o.processing === "gpu" ? "opengl" : o.processing, ...(is360(t.deviceId) ? { tilt: o.tilt, light: o.light } : {}) };
  };
  const kinectFixed = (t) => {
    const { size, mics, pipeline } = kinectStart(t);
    return JSON.stringify({ size, mics, pipeline });
  };
  // The settings a running Kinect takes as it runs: its picture's view, the bodies, the colour
  // camera's exposure, its light and depth's range.
  function applyKinect(t) {
    const o = kinectSettingsOf(t.deviceId), api = tileApi(t);
    if (api && api.kinectOptions) api.kinectOptions({ view: o.picture, bodies: o.bodies, people: o.people, faces: o.faces, model: o.model === "lite" ? 0 : 1, hands: o.hands });
    const send = (line) => desktop.kinect.command(t.kinect, line).catch(() => {});
    send(`source ${kinectSource(o)}`);
    send(`depthrange 0.5 ${o.range}`);
    if (is360(t.deviceId)) {
      send(`tilt ${o.tilt}`);
      send(`light ${o.light}`);
      return;
    }
    send(`exposure auto ${o.exposure}`);
    send(`led ${o.led === "off" ? 0 : o.led === "dim" ? 150 : 1000}`);
    send(`filters ${o.filters ? "on" : "off"}`);
  }
  function setKinectSettings(id, changes = {}) {
    const all = { ...((prefs && prefs.kinectCameraOptions) || {}) };
    if (changes === null) delete all[id];
    else {
      const own = { ...kinectOwn(id) };
      for (const k of Object.keys(KINECT_OWN)) if (k in changes && KINECT_OWN[k](changes[k])) own[k] = changes[k];
      all[id] = own;
    }
    setPref("kinectCameraOptions", all);
    const t = tiles.find((x) => x.deviceId === id);
    if (t && t.kinect) {
      if (t.kinectWith !== kinectFixed(t)) restartKinect(t);
      else applyKinect(t);
      // (A new hand model is the tile's: it starts again.)
    }
    return kinectSettings(id);
  }
  async function restartKinect(t, message = "Starting the Kinect again with the new settings…") {
    t.oakState = "starting";
    const api = tileApi(t);
    if (api && api.kinectStatus) api.kinectStatus({ status: "starting", message });
    await desktop.kinect.streamStop(t.kinect).catch(() => {});
    await sleep(1500);
    if (tiles.includes(t)) await startKinectTiles([t]);
  }
  // Retry: at once, and its restarts counted afresh.
  function retryKinect(t) {
    t.kinectStuck = false;
    clearTimeout(t.kinectTimer);
    t.kinectTimer = null;
    t.kinectAgain = [];
    startKinectTiles([t]);
  }
  async function startKinectTiles(list) {
    if (!kinectOff.length) kinectOff = [desktop.kinect.onFrame(onKinectFrame), desktop.kinect.onStatus(onKinectStatus)];
    for (const t of list) {
      let api = null;
      for (let i = 0; i < 100 && tiles.includes(t) && !(api = tileApi(t)); i++) await sleep(100);
      if (!api || !tiles.includes(t)) continue;
      await api.ready.catch(() => {});
      if (!tiles.includes(t)) return;
      t.oakState = "starting";
      const start = kinectStart(t);
      t.kinectWith = kinectFixed(t);
      try {
        await desktop.kinect.streamStart(t.kinect, start);
      } catch (err) {
        t.oakState = "error";
        api.kinectStatus({ status: "error", message: errText(err) });
        continue;
      }
      for (let i = 0; i < 200 && tiles.includes(t) && t.oakState === "starting"; i++) await sleep(100);
    }
  }
  function onKinectFrame({ id, header, jpeg, depth, body, audio }) {
    const i = tiles.findIndex((x) => x.kinect === id);
    const t = tiles[i];
    const api = t && tileApi(t);
    if (!api || !api.kinectFrame) return desktop.kinect.shown(id);
    t.frameAt = performance.now();
    if (timing && timing.phase === "measuring" && timing.oak.has(`kinect:${id}`)) timingSample(timing.oak.get(`kinect:${id}`), header, jpeg);
    t.night = !!header.night;
    t.audio = audio || null;
    // (a Kinect 360's tilt motor, light and tilt sensor, as its frames say)
    if (Array.isArray(header.accel)) t.kinectMotion = { tilt: header.tilt, accel: header.accel, light: header.light, moving: !!header.moving };
    // (its depth for each part of the picture, for Sentry: mm, 0 = none)
    t.kinectDepth = depth && header.map && header.map.w && header.map.h ? { w: header.map.w, h: header.map.h, bytes: depth } : null;
    let bodies = null;
    if (body && body.byteLength) {
      try {
        bodies = JSON.parse(new TextDecoder().decode(body));
      } catch {}
    }
    // The next frame once this one's dealt with (its hands found): the helper's frames meanwhile are dropped.
    api
      .kinectFrame({ header, jpeg, depth, bodies, audio, t: tileTime(t, header) })
      .catch(() => {})
      .finally(() => desktop.kinect.shown(id));
  }
  function onKinectStatus(s) {
    const t = tiles.find((x) => x.kinect === s.id);
    if (!t) return;
    const api = tileApi(t);
    if (s.status === "note") {
      if (typeof s.mics === "boolean") t.kinectMics = s.mics;
      return;
    }
    if (s.status === "running") {
      t.oakState = "running";
      t.kinectPipeline = s.pipeline || "";
      if (typeof s.mics === "boolean") t.kinectMics = s.mics;
      if (s.model === "360" && typeof s.firmware === "boolean") t.kinectFirmware = s.firmware;
      t.label = `Kinect for Xbox ${s.model === "360" ? "360" : "One"} · depth · infrared${s.bodies ? " · bodies" : ""}${s.motor ? " · tilt" : ""}`;
      t.el.querySelector(".lbl").textContent = t.label;
      applyKinect(t);
    } else if (s.status === "error" || s.status === "stopped") {
      if (t.kinectTimer) return; // (it's starting again: its helper's own end after the error)
      if (s.status === "stopped" && t.kinectStuck) return; // (its helper's end: the power-cycle message stays)
      const ran = t.oakState === "running";
      t.oakState = s.status;
      // Stopped while it ran (its pictures stopped coming, or its helper ended badly): again, by itself;
      // not one that's stopped answering (stuck): only its power going off and on brings that back.
      if (s.stuck) t.kinectStuck = true;
      else if (ran && (s.status === "error" || s.code) && !t.kinectStuck && !t.byHand) return kinectAgain(t, s.status === "error" ? s.message || "The Kinect stopped." : "The Kinect's helper stopped.");
    }
    if (api && api.kinectStatus) api.kinectStatus(s);
  }

  // ---------- webcams' own settings (the user, 2026-11-30: "set it up with settings like the oaks have", for every USB
  // camera; their answers: hand model and hands, frame rate, find and show objects, night vision, picture size, Picture
  // (colour or black and white, and its flip and turn) and its own controls) ----------
  // Each webcam's, set under its ⚙ (here or on remote recording's page) and remembered by its id: hand model, hands,
  // picture size and frame rate (a change starts it again), Picture, Night vision (black and white and brightened in the
  // dark; off until turned on), Find objects (found here by the object finder, ObjectFinder, a picture at a time) and
  // Show objects, and its own controls as its camera has them (kept, and set again each time it starts). Its turn and
  // mirror are its tile's ⟳ and Flip (multiCameraView), under its ⚙ too.
  const WEBCAM_SIZES = ["auto", "1920x1080", "1280x1024", "1280x960", "1280x720", "1024x768", "800x600", "640x480", "352x288", "320x240"];
  const WEBCAM_OWN = {
    model: (v) => ["lite", "full"].includes(v), hands: (v) => [1, 2].includes(v), size: (v) => WEBCAM_SIZES.includes(v), fps: (v) => [0, 15, 30].includes(v),
    picture: (v) => ["color", "mono"].includes(v), night: (v) => ["auto", "on", "off"].includes(v), detect: (v) => typeof v === "boolean", showObjects: (v) => typeof v === "boolean",
    // (its zoom, its percent: the camera's own zoom, else its picture's middle part, tracked and recorded; the user,
    // 2026-11-30: "add zoom for hand tracker and remote recording too", the rig's cameras' zoom)
    zoom: (v) => [100, 150, 200, 300, 400].includes(v),
  };
  const WEBCAM_CONTROLS = { brightness: "number", contrast: "number", sharpness: "number", exposureTime: "number", colorTemperature: "number", gain: "number",
    exposureAuto: "boolean", whiteBalanceAuto: "boolean" };
  const webcamOwn = (id) => ((prefs && prefs.webcamOptions) || {})[id] || {};
  function webcamSettingsOf(id) {
    const o = { model: modelOf() === 1 ? "full" : "lite", hands: 2, size: "auto", fps: 0, picture: "color", night: "off", detect: false, showObjects: true, zoom: 100 };
    const own = webcamOwn(id);
    for (const k of Object.keys(WEBCAM_OWN)) if (WEBCAM_OWN[k](own[k])) o[k] = own[k];
    return o;
  }
  // What its ⚙ shows: its settings, its turn and mirror, and once it runs, the sizes and controls its camera says it has
  // (each control as it is now) and whether Night vision is on now.
  function webcamSettings(id) {
    const t = tiles.find((x) => x.deviceId === id);
    const v = t ? t.view : viewOf(id);
    const info = t && t.webcamInfo ? t.webcamInfo : null;
    const controls = { ...((info && info.controls) || {}) };
    if (t && t.gain) controls.gain = { ...t.gain };
    return { ...webcamSettingsOf(id), rotation: v.rotation, mirror: v.mirror, sizes: (info && info.sizes) || [], controls, running: !!t, nightNow: !!(info && info.night) };
  }
  // Its tile's page, with its settings (those that start it again are kept as t.webcamWith).
  const webcamFixed = (id) => JSON.stringify((({ model, hands, size, fps }) => ({ model, hands, size, fps }))(webcamSettingsOf(id)));
  function webcamSrc(id, name, look, device, label) {
    const o = webcamSettingsOf(id);
    return `camera-tile.html?device=${encodeURIComponent(device)}&label=${encodeURIComponent(label)}&${look}&model=${o.model === "lite" ? 0 : 1}&hands=${o.hands}` +
      `${o.size !== "auto" ? `&size=${o.size}` : ""}${o.fps ? `&fps=${o.fps}` : ""}&picture=${o.picture}&night=${o.night}&name=${encodeURIComponent(name)}`;
  }
  // (changes null: its own settings forgotten, the defaults again)
  function setWebcamSettings(id, changes = {}) {
    if (!id || /^(oak|kinect|ps4):/.test(String(id)) || (changes !== null && typeof changes !== "object")) return null;
    const all = { ...((prefs && prefs.webcamOptions) || {}) };
    let ctl = null;
    if (changes === null) delete all[id];
    else {
      const own = { ...webcamOwn(id) };
      for (const k of Object.keys(WEBCAM_OWN)) if (k in changes && WEBCAM_OWN[k](changes[k])) own[k] = changes[k];
      if (changes.controls && typeof changes.controls === "object") {
        ctl = {};
        for (const [k, type] of Object.entries(WEBCAM_CONTROLS)) if (typeof changes.controls[k] === type && (type !== "number" || Number.isFinite(changes.controls[k]))) ctl[k] = changes.controls[k];
        // (a time or a warmth set by hand: no longer automatic)
        if (typeof ctl.exposureTime === "number") ctl.exposureAuto = false;
        if (typeof ctl.colorTemperature === "number") ctl.whiteBalanceAuto = false;
        own.controls = { ...(own.controls || {}), ...ctl };
      }
      all[id] = own;
    }
    setPref("webcamOptions", all);
    const i = tiles.findIndex((x) => x.deviceId === id);
    changes = changes || {};
    const turn = typeof changes.rotation === "number" ? { rotation: changes.rotation } : {}, flip = typeof changes.mirror === "boolean" ? { mirror: changes.mirror } : {};
    if (Object.keys({ ...turn, ...flip }).length) {
      if (i >= 0) setView(i, { ...turn, ...flip });
      else {
        const was = viewOf(id);
        const r = "rotation" in turn ? (((Math.round(Number(turn.rotation) / 90) * 90) % 360) + 360) % 360 : was.rotation;
        setPref("multiCameraView", { ...(prefs.multiCameraView || {}), [id]: { rotation: r, mirror: "mirror" in flip ? flip.mirror : was.mirror } });
      }
    }
    const t = tiles[i];
    if (t && isWebcam(t)) {
      if (t.webcamWith !== webcamFixed(id)) restartWebcam(t);
      else applyWebcam(t, ctl || {});
    }
    return webcamSettings(id);
  }
  // Started again with its new hand model, hands, picture size or frame rate (startOver: its page as it is now).
  function restartWebcam(t) {
    t.webcamInfo = null;
    return startOver(t, "Starting the camera again with its new settings…");
  }
  // Its Picture, Night vision and objects as it runs; its own controls (all of them kept for it, as it starts; or those
  // just changed), Gain through this computer where its camera's browser control has none (Linux: its v4l2 control).
  async function applyWebcam(t, ctl = null) {
    const api = tileApi(t);
    if (!api || !api.webcam) return;
    const o = webcamSettingsOf(t.deviceId);
    api.webcam({ picture: o.picture, night: o.night, zoom: o.zoom });
    if (api.setObjects) api.setObjects(o.detect && o.showObjects ? t.objects || null : null);
    const controls = ctl || webcamOwn(t.deviceId).controls || {};
    if (!Object.keys(controls).length) return;
    await api.ready.catch(() => {});
    if (!tiles.includes(t)) return;
    const { gain, ...rest } = controls;
    if (Object.keys(rest).length && api.setControls) await api.setControls(rest).catch(() => {});
    if (typeof gain === "number" && global.desktop && desktop.remote && desktop.remote.cameraControl) {
      const r = await desktop.remote.cameraControl(t.camLabel || "", { gain }).catch(() => null);
      if (r && r.gain) t.gain = r.gain;
    }
  }
  // A webcam's Gain where this computer sets it (Linux): read once it runs, for its ⚙.
  async function readGain(t) {
    if (t.gainRead || !global.desktop || !desktop.remote || !desktop.remote.cameraControl) return;
    t.gainRead = true;
    const r = await desktop.remote.cameraControl(t.camLabel || "", {}).catch(() => null);
    if (r && r.gain) t.gain = r.gain;
  }
  // Its objects (its Find objects): found here, a picture at a time from each webcam that has it on, by the object
  // finder (its model downloaded the first time); drawn on its picture while its Show objects is on.
  let finding = null;
  async function findWebcamObjects() {
    for (const t of tiles) if (isWebcam(t) && t.webcamInfo) readGain(t);
    if (finding || !global.ObjectFinder) return;
    const want = tiles.filter((t) => isWebcam(t) && webcamSettingsOf(t.deviceId).detect);
    for (const t of tiles) {
      if (!isWebcam(t) || want.includes(t) || !t.objects) continue;
      t.objects = null;
      const api = tileApi(t);
      if (api && api.setObjects) api.setObjects(null);
    }
    if (!want.length) return;
    const mine = (finding = {});
    try {
      for (const t of want) {
        const frame = tileFrame(t);
        if (!frame || !(frame.width || frame.videoWidth)) continue;
        let found;
        try {
          found = await ObjectFinder.find(frame);
        } catch {
          continue; // (still loading: looked for again next time)
        }
        if (finding !== mine || !tiles.includes(t)) return;
        t.objects = found;
        const api = tileApi(t);
        if (api && api.setObjects) api.setObjects(webcamSettingsOf(t.deviceId).showObjects ? found : null);
      }
    } finally {
      if (finding === mine) finding = null;
    }
  }

  // ---------- PS4 cameras in tiles ----------
  // Each PS4 camera's own settings, set under its ⚙ (here or on remote recording's page) and
  // remembered by its USB port ("ps4:<port>"): the rest are the main window's (its hand model).
  //   picture: what its tile shows (ps4cam_helper.py's views: one lens, the two side by side, red/cyan
  //     3D, laid over each other, merged into one, the depth alone, laid over the picture or beside it);
  //   size: each lens's picture (smaller is faster; it's what the hands are found on); fps;
  //   depth: worked out for each hand's place (the merged and depth pictures work it out anyway);
  //   night: black and white and brightened in the dark ("auto": after 8 s of dark).
  const PS4_VIEWS = ["left", "right", "side", "anaglyph", "blend", "merged", "depth", "depth-blend", "depth-side"];
  const PS4_OWN = {
    model: (v) => ["lite", "full"].includes(v), hands: (v) => [1, 2].includes(v), picture: (v) => PS4_VIEWS.includes(v), size: (v) => ["1280x800", "640x400"].includes(v),
    fps: (v) => [15, 30, 60, 120].includes(v), depth: (v) => typeof v === "boolean", night: (v) => ["auto", "on", "off"].includes(v),
  };
  const ps4Own = (id) => ((prefs && prefs.ps4CameraOptions) || {})[id] || {};
  function ps4SettingsOf(id) {
    // (A Raspberry Pi works the smaller pictures out faster: its default.)
    const arm = !!(global.desktop && desktop.ps4cam && desktop.ps4cam.arch === "arm64");
    const o = { model: modelOf() === 1 ? "full" : "lite", hands: 2, picture: "side", size: arm ? "640x400" : "1280x800", fps: 30, depth: false, night: "auto" };
    const own = ps4Own(id);
    for (const k of Object.keys(PS4_OWN)) if (PS4_OWN[k](own[k])) o[k] = own[k];
    if (o.fps === 120 && o.size !== "640x400") o.fps = 60; // (120 a second only with the smaller pictures)
    return o;
  }
  function ps4Settings(id) {
    const t = tiles.find((x) => x.deviceId === id);
    return { ...ps4SettingsOf(id), running: !!t };
  }
  // What its helper is started with; a change to its size or frame rate starts it again, the rest
  // change as it runs (applyPs4).
  const ps4Start = (t) => {
    const o = ps4SettingsOf(t.deviceId);
    return { size: o.size, fps: o.fps, view: o.picture, depth: o.depth, night: o.night };
  };
  const ps4Fixed = (t) => JSON.stringify({ size: ps4Start(t).size, fps: ps4Start(t).fps });
  function applyPs4(t) {
    const o = ps4SettingsOf(t.deviceId), api = tileApi(t);
    if (api && api.ps4Options) api.ps4Options({ model: o.model === "lite" ? 0 : 1, hands: o.hands });
    const send = (line) => desktop.ps4cam.command(t.ps4, line).catch(() => {});
    send(`view ${o.picture}`);
    send(`depth ${o.depth ? "on" : "off"}`);
    send(`night ${o.night}`);
  }
  function setPs4Settings(id, changes = {}) {
    const all = { ...((prefs && prefs.ps4CameraOptions) || {}) };
    if (changes === null) delete all[id];
    else {
      const own = { ...ps4Own(id) };
      for (const k of Object.keys(PS4_OWN)) if (k in changes && PS4_OWN[k](changes[k])) own[k] = changes[k];
      all[id] = own;
    }
    setPref("ps4CameraOptions", all);
    const t = tiles.find((x) => x.deviceId === id);
    if (t && t.ps4) {
      if (t.ps4With !== ps4Fixed(t)) restartPs4(t);
      else applyPs4(t);
    }
    return ps4Settings(id);
  }
  async function restartPs4(t, message = "Starting the PS4 camera again with the new settings…") {
    t.oakState = "starting";
    const api = tileApi(t);
    if (api && api.ps4Status) api.ps4Status({ status: "starting", message });
    await desktop.ps4cam.streamStop(t.ps4).catch(() => {});
    await sleep(1000);
    if (tiles.includes(t)) await startPs4Tiles([t]);
  }
  async function startPs4Tiles(list) {
    if (!ps4Off.length) ps4Off = [desktop.ps4cam.onFrame(onPs4Frame), desktop.ps4cam.onStatus(onPs4Status)];
    for (const t of list) {
      let api = null;
      for (let i = 0; i < 100 && tiles.includes(t) && !(api = tileApi(t)); i++) await sleep(100);
      if (!api || !tiles.includes(t)) continue;
      await api.ready.catch(() => {});
      if (!tiles.includes(t)) return;
      t.oakState = "starting";
      t.ps4With = ps4Fixed(t);
      try {
        await desktop.ps4cam.streamStart(t.ps4, ps4Start(t));
      } catch (err) {
        t.oakState = "error";
        api.ps4Status({ status: "error", message: errText(err) });
        continue;
      }
      // (One after another: sending its firmware and starting can take a few seconds.)
      for (let i = 0; i < 300 && tiles.includes(t) && t.oakState === "starting"; i++) await sleep(100);
    }
  }
  function onPs4Frame({ id, header, jpeg, shown, depth }) {
    const t = tiles.find((x) => x.ps4 === id);
    const api = t && tileApi(t);
    if (!api || !api.ps4Frame) return desktop.ps4cam.shown(id);
    t.frameAt = performance.now();
    t.night = !!header.night;
    // The next frame once this one's dealt with (its hands found): the helper's frames meanwhile are dropped.
    api
      .ps4Frame({ header, jpeg, shown, depth, t: tileTime(t, header) })
      .catch(() => {})
      .finally(() => desktop.ps4cam.shown(id));
  }
  function onPs4Status(s) {
    const t = tiles.find((x) => x.ps4 === s.id);
    if (!t || s.status === "note") return;
    const api = tileApi(t);
    if (s.status === "running") {
      t.oakState = "running";
      t.label = `PlayStation 4 camera · ${s.size || ""}${s.simulated ? " (simulated)" : ""}`;
      t.el.querySelector(".lbl").textContent = t.label;
      applyPs4(t);
    } else if (s.status === "error" || s.status === "stopped") {
      if (s.status === "stopped" && t.oakState === "error") return; // (its helper's end after the error: the error stays)
      t.oakState = s.status;
    }
    if (api && api.ps4Status) api.ps4Status(s);
  }

  // ---------- a tile's own settings (its ⚙) ----------
  // The ones remote recording's page has under the camera's ⚙ (camera-settings.js): its hand
  // tracking, and an OAK camera's or a Kinect's own; not while recording.
  const cameraOf = (t) => ({ id: t.deviceId, tracking: ownTracking(t.deviceId), ...(t.oak ? { oak: oakSettings(t.deviceId) } : t.kinect ? { kinect: kinectSettings(t.deviceId) } : t.ps4 ? { ps4: ps4Settings(t.deviceId) }
    : { webcam: webcamSettings(t.deviceId) }) });
  function drawSettings(t, force) {
    const panel = t.el.querySelector(".multi-cam-set"), gear = t.el.querySelector("button.gear");
    if (!panel || !global.CameraSettings) return;
    if (gear) gear.setAttribute("aria-expanded", String(!!t.settingsOpen));
    panel.hidden = !t.settingsOpen;
    if (!t.settingsOpen) return;
    if (!panel.dataset.wired) {
      panel.dataset.wired = "1";
      CameraSettings.wire(panel, (kind, data) => {
        if (recording) return;
        if (kind === "pick" && typeof data.tracking === "boolean") setTracking(data.id, data.tracking);
        else if (kind === "pick" && typeof data.secondLook === "boolean") setSecondLook(data.id, data.secondLook);
        else if (kind === "oak") setOakSettings(data.id, data.options);
        else if (kind === "kinect") setKinectSettings(data.id, data.options);
        else if (kind === "ps4") setPs4Settings(data.id, data.options);
        else if (kind === "webcam") setWebcamSettings(data.id, data.options);
        else if (kind === "ps4firmware") return choosePs4Firmware(t);
        else if (kind === "kinectfirmware") return chooseKinectFirmware(t);
        drawSettings(t, true);
      });
    }
    const html = CameraSettings.html({ ...cameraOf(t), ...(t.oak ? {} : { secondLook: ownSecondLook(t.deviceId) }) }, recording);
    // (not while one of its menus or sliders is in use)
    const using = document.activeElement && ["SELECT", "INPUT"].includes(document.activeElement.tagName) && panel.contains(document.activeElement);
    if ((force || html !== t.settingsShown) && !using) {
      t.settingsShown = html;
      panel.innerHTML = html;
    }
  }
  // A PS4 camera's firmware file, chosen (again): it starts again with it.
  async function choosePs4Firmware(t) {
    const r = await desktop.ps4cam.chooseFirmware().catch((err) => ({ ok: false, reason: errText(err) }));
    if (r.canceled) return;
    if (!r.ok) {
      const api = tileApi(t);
      if (api && api.ps4Status) api.ps4Status({ status: "error", message: r.reason });
      return;
    }
    if (tiles.includes(t)) restartPs4(t, "Starting the PS4 camera with its firmware…");
  }

  // A Kinect for Xbox 360's audio firmware (Linux and the Mac), chosen here: it starts again with it.
  async function chooseKinectFirmware(t) {
    const r = await desktop.kinect.chooseFirmware().catch((err) => ({ ok: false, reason: errText(err) }));
    if (r.canceled) return;
    const api = tileApi(t);
    if (!r.ok) return api && api.kinectStatus && api.kinectStatus({ status: "error", message: r.reason });
    if (tiles.includes(t)) restartKinect(t, "Starting the Kinect again with its audio firmware…");
  }

  // A Kinect that stopped as it ran starts again by itself: after 3 s, then 6, 12, 24 and 48, five
  // times in 10 minutes at most; then it waits for Retry (a Kinect that's stuck needs its power
  // off and on: a USB reset, which each start is, doesn't do it).
  const KINECT_AGAIN_S = [3, 6, 12, 24, 48];
  function kinectAgain(t, why) {
    const now = Date.now(), api = tileApi(t);
    t.kinectAgain = (t.kinectAgain || []).filter((at) => now - at < 10 * 60000);
    if (t.kinectAgain.length >= KINECT_AGAIN_S.length) {
      t.oakState = "error";
      if (api && api.kinectStatus) api.kinectStatus({ status: "error", message: `${why} It's stopped again and again: turn its power off and on (unplug its power adapter for 5 seconds), then press Retry.` });
      return;
    }
    const wait = KINECT_AGAIN_S[t.kinectAgain.length];
    t.kinectAgain.push(now);
    t.oakState = "starting";
    if (api && api.kinectStatus) api.kinectStatus({ status: "starting", message: `${why} Starting it again in ${wait} s…` });
    t.kinectTimer = setTimeout(async () => {
      await desktop.kinect.streamStop(t.kinect).catch(() => {});
      await sleep(500);
      t.kinectTimer = null;
      if (tiles.includes(t)) startKinectTiles([t]);
    }, wait * 1000);
  }

  // ---------- an OAK camera's pictures ----------
  // Each frame's hands go to its tile at once, and the next frame is asked for straight away:
  // its picture follows when one's due and the last one is drawn (decoding and drawing a
  // picture can take far longer than a frame on a Raspberry Pi, and the hands don't wait).
  // Pictures are due on this screen (unless they're off, or the window is hidden); otherwise
  // only as often as remote recording's previews need them.
  const screenPictures = () => prefs.screenPictures !== false;
  const screenShows = () => (screenPictures() || previewing) && document.visibilityState !== "hidden";
  function pictureDue(t, i) {
    if (!t.lastPicture || screenShows()) return true; // (the first one: the tile shows something)
    if (t.wants > 0 && performance.now() - t.lastPicture >= 30) return true; // its video's being recorded (up to ~30 a second)
    const w = previewWant;
    const every = !w.on ? Infinity : w.focus !== null ? (w.focus === i ? w.focusMs : Infinity) : w.ms;
    return performance.now() - t.lastPicture >= every - 15;
  }

  // An OAK camera's frame's time on its tile's clock (performance.now() there), as a webcam's
  // frames are, so a take lines the cameras up: when the camera took it (header.u, ms since
  // 1970), else when it came. (header.t is its helper's own clock, from when that started.)
  function tileTime(t, header) {
    let origin = performance.timeOrigin;
    try {
      origin = t.frame.contentWindow.performance.timeOrigin;
    } catch {
      // (its page going away)
    }
    return (typeof header.u === "number" && isFinite(header.u) ? header.u : performance.timeOrigin + performance.now()) - origin;
  }

  // A tile's label: what it is, its chip's temperature, and (a camera with a motion sensor) its posture.
  function showLabel(t) {
    const posture = t.posture ? ` · ${t.posture}` : "";
    t.el.querySelector(".lbl").textContent = t.label + (typeof t.chipC === "number" ? ` · chip ${Math.round(t.chipC)} °C` : "") + posture;
  }

  // Its motion sensor's readings into its posture; while a take records, its posture ten times a second.
  const BODY_ROW_MS = 100;
  function feedBody(t, readings) {
    for (const r of readings) if (Array.isArray(r) && r.length === 7) t.body.add(r[0], r[1], r[2], r[3], r[4], r[5], r[6]);
    const last = readings.length ? readings[readings.length - 1][0] : null;
    if (t.bodyRows && last !== null && (!t.bodyRows.length || last - t.bodyRows[t.bodyRows.length - 1][0] >= BODY_ROW_MS)) {
      const row = t.body.row(last);
      if (row) t.bodyRows.push(row);
    }
    const now = performance.now();
    if (!t.postureAt || now - t.postureAt > 500) {
      t.postureAt = now;
      const text = global.ImuBody.text(t.body.state());
      if (text !== t.posture) {
        t.posture = text;
        showLabel(t);
      }
    }
  }

  // Standing straight and facing ahead now, for every camera and motion sensor that knows its posture
  // (remote recording's Upright now).
  function setUpright() {
    const with_ = [...tiles.filter((t) => t.body), ...liveSensors()];
    for (const x of with_) x.body.setUpright();
    return with_.length;
  }

  // Leaning forward now: each motion sensor not in a camera learns where forward is (so it can tell
  // forward and side, not only how far it leans). How many learned it.
  function setForward() {
    return liveSensors().filter((s) => s.body.setForward()).length;
  }

  // ---------- motion sensors other than the OAK cameras' (electron/imu-in.js) ----------
  // Each: its posture (imu-body.js), its role (where it's worn: the Chest unless said otherwise), and while a
  // take records, its readings and its posture ten times a second.
  const sensors = new Map();
  const SENSOR_GONE_MS = 30000;
  let sensorsOff = null;
  function onSensor({ id, name, rows, gravityFree }) {
    if (!global.ImuBody || !Array.isArray(rows) || !id) return;
    let s = sensors.get(id);
    if (!s) {
      s = { id, name, role: ((prefs && prefs.imuRoles) || {})[id] || "chest", body: global.ImuBody.create({}), raw: recording ? [] : null, bodyRows: recording ? [] : null };
      sensors.set(id, s);
    }
    s.name = name || s.name;
    s.gravityFree = !!gravityFree;
    s.at = performance.now();
    for (const r of rows) if (Array.isArray(r) && r.length === 7) s.body.add(r[0], r[1], r[2], r[3], r[4], r[5], r[6]);
    if (s.raw) for (const r of rows) if (Array.isArray(r) && r.length === 7) s.raw.push(r);
    const last = rows.length ? rows[rows.length - 1][0] : null;
    if (s.bodyRows && last !== null && (!s.bodyRows.length || last - s.bodyRows[s.bodyRows.length - 1][0] >= BODY_ROW_MS)) {
      const row = s.body.row(last);
      if (row) s.bodyRows.push(row);
    }
  }
  function liveSensors() {
    const now = performance.now();
    for (const [id, s] of sensors) if (now - s.at > SENSOR_GONE_MS && !s.raw) sensors.delete(id);
    return [...sensors.values()];
  }
  function sensorState(s) {
    const st = s.body.state();
    return { id: s.id, name: s.name, role: s.role, roleLabel: CameraRoles.label(s.role) || "", text: st.ready ? global.ImuBody.text(st) : "", knowsForward: s.body.knowsForward,
             gravityFree: s.gravityFree, quiet: performance.now() - s.at > 3000 };
  }

  function onOakFrame({ id, header, jpeg }) {
    const i = tiles.findIndex((x) => x.oak === id);
    const t = tiles[i];
    if (timing && timing.phase === "measuring" && timing.oak.has(id)) timingSample(timing.oak.get(id), header, jpeg);
    if (recording && t && t.imuReadings && Array.isArray(header.imu)) for (const r of header.imu) if (Array.isArray(r) && r.length === 7) t.imuReadings.push(r);
    const api = t && tileApi(t);
    if (t) t.frameAt = performance.now();
    // Its chip's temperature: kept for remote recording (too hot: remote-record-ui.js), and on its tile.
    if (t && typeof header.chipC === "number" && Math.round(header.chipC) !== Math.round(t.chipC)) {
      t.chipC = header.chipC;
      showLabel(t);
    }
    if (t && t.body && Array.isArray(header.imu)) feedBody(t, header.imu);
    if (!api || !api.oakHands) return desktop.oak.streamShown(id);
    let hands = null;
    try {
      // Its objects are drawn while its own Show objects is on (on unless turned off): those Find objects
      // finds, and those Sentry mode's Ignore or Track animals has it find. Show objects only draws them.
      const results = OakSource.toResults(header);
      if (!oakSettingsOf(t.deviceId).showObjects) results.objects = null;
      hands = api.oakHands(header.w, header.h, results, tileTime(t, header));
    } catch {
      // its page going away meanwhile
    }
    desktop.oak.streamShown(id);
    // For Sentry mode: the camera's small grey picture, and what it found.
    if (header.grey) t.grey = OakSource.decodeGrey(header.grey) || t.grey;
    t.objects = Array.isArray(header.objects) ? header.objects : null;
    if (!hands || !jpeg || t.drawing || !pictureDue(t, i)) return;
    t.drawing = true;
    t.lastPicture = performance.now();
    api
      .oakPicture(jpeg, hands)
      .catch(() => {})
      .finally(() => (t.drawing = false));
  }

  function setScreenPictures(on) {
    setPref("screenPictures", !!on);
    showPictures();
  }

  function setPreviewWant(w = {}) {
    previewWant = { ...previewWant, ...w, on: !!w.on, focus: w.on && Number.isInteger(w.focus) ? w.focus : null };
  }

  // The card's button, and each OAK tile dimmed (its picture is old) while they're off.
  function showPictures() {
    if (!els.screenBtn) return;
    const oak = tiles.some((t) => t.oak);
    els.screenBtn.hidden = !oak;
    els.screenBtn.textContent = screenPictures() ? "Hide pictures" : "Show pictures";
    els.screenBtn.setAttribute("aria-pressed", String(!screenPictures()));
    for (const t of tiles) t.el.classList.toggle("no-picture", !!t.oak && !screenPictures() && !previewing);
  }

  // An OAK camera that ran and whose helper then stops by itself (the camera's own software
  // crashing, say), or that runs but sends nothing for frozenMs, while Sentry mode is on or a take
  // records is started again (not one that never started: unplugged, say). The first time after
  // firstMs, twice as long each time after that up to mostMs; one that's failed benchFails times
  // in benchWindowMs rests benchMs first. Up to `tries` times in windowMs, then it's left
  // stopped, saying so. (The checks shorten these.)
  const AGAIN = { tries: 5, windowMs: 10 * 60000, firstMs: 10000, mostMs: 60000, benchFails: 2, benchWindowMs: 5 * 60000, benchMs: 2 * 60000, frozenMs: 10000 };
  const keepGoing = () => recording || !!(global.Sentry && global.Sentry.isArmed && global.Sentry.isArmed());
  const minutes = (ms) => `${ms / 60000} minute${ms === 60000 ? "" : "s"}`;
  const span = (ms) => (ms >= 60000 && ms % 60000 === 0 ? minutes(ms) : `${Math.round(ms / 1000)} seconds`);
  function startAgain(t, s) {
    const now = Date.now(), api = tileApi(t);
    t.again = (t.again || []).filter((at) => now - at < AGAIN.windowMs);
    const why = t.oakError || `The OAK camera stopped${s.detail ? `: ${s.detail}` : "."}`;
    if (t.again.length >= AGAIN.tries) {
      t.oakState = s.status;
      if (api && api.oakStatus) api.oakStatus({ ...s, message: `${why} It was started again ${AGAIN.tries} times in ${minutes(AGAIN.windowMs)}, so it's left off.` });
      return;
    }
    const failed = t.again.filter((at) => now - at < AGAIN.benchWindowMs).length + 1;
    const bench = failed >= AGAIN.benchFails;
    const wait = Math.max(Math.min(AGAIN.firstMs * 2 ** t.again.length, AGAIN.mostMs), bench ? AGAIN.benchMs : 0);
    t.again.push(now);
    t.oakState = "starting";
    t.restarting = true;
    t.grey = t.objects = null; // (Sentry mode measures afresh once the camera's back)
    const when = bench
      ? `It failed ${failed} times in ${minutes(AGAIN.benchWindowMs)}, so it rests ${span(wait)} before it's started again…`
      : `Starting it again in ${span(wait)}…`;
    if (api && api.oakStatus) api.oakStatus({ status: "starting", message: `${why} ${when}` });
    setTimeout(() => {
      t.restarting = false;
      if (tiles.includes(t) && t.oakState === "starting") startOakTiles([t]);
    }, wait);
  }

  // A running OAK camera that's sent nothing for frozenMs: its helper's stopped and it's started
  // again as one that crashed (only while Sentry mode is on or a take records, as those).
  function checkFrozen() {
    if (!keepGoing()) return;
    const now = performance.now();
    for (const t of tiles) {
      if (!t.oak || t.oakState !== "running" || t.restarting || t.byHand || now - (t.frameAt || now) < AGAIN.frozenMs) continue;
      t.restarting = true; // (its helper's "stopped" is this)
      t.oakError = `The OAK camera sent nothing for ${Math.round(AGAIN.frozenMs / 1000)} seconds.`;
      desktop.oak
        .streamStop(t.oak)
        .catch(() => {})
        .then(() => sleep(2500)) // until the camera is let go
        .then(() => {
          t.restarting = false;
          if (tiles.includes(t)) startAgain(t, { id: t.oak, status: "stopped", code: 1 });
        });
    }
  }

  // ---------- Restart (each tile's button, and its camera's on remote recording's page) ----------
  // A camera stopped and started again, the others carrying on (its automatic restarts counted
  // afresh). If it isn't back (running, with frames) within RESTART.backMs, its USB is turned off
  // and on where this computer can (a Raspberry Pi set up for it: system-control.js) and it's
  // started once more, with any other camera on the ports switched with it. Not while a take records.
  const RESTART = { backMs: 30000 };
  const KINECT_USB = "045e:02c4,045e:02d8";
  // How its USB device is found: an OAK camera by its id, a Kinect by its USB ids (and its id),
  // a PS4 camera by its port (its id), a webcam by the USB ids in its name ("… (046d:082d)").
  function usbOf(t) {
    if (t.oak) return { serial: t.oak };
    if (t.kinect) return { usb: KINECT_USB, serial: t.kinect };
    if (t.ps4) return { dev: t.ps4 };
    const m = /\(([0-9a-f]{4}):([0-9a-f]{4})\)\s*$/i.exec(t.label || "");
    return m ? { usb: `${m[1]}:${m[2]}`.toLowerCase() } : null;
  }
  // A camera's record in a take (camera_devices): its name and role, what it is, its serial (an OAK camera's or
  // a Kinect's id, else the USB's), its USB port ("1-1.2": bus 1, then each hub's port; on a Linux computer, a
  // Raspberry Pi; null elsewhere or not found) and its USB ids. Cameras alike on the USB (the same ids and no
  // serial to tell them apart): usb_port null, usb_ports_alike every one's.
  function deviceRecord(t, u = null) {
    return { camera: nameOf(t), role: t.role || null, label: t.label || "", kind: t.oak ? "oak" : t.kinect ? "kinect" : t.ps4 ? "ps4" : "webcam", ...usbFields(t, u) };
  }
  // u: where this computer found it on the USB (system-control.js's cameraUsb), or null.
  function usbFields(t, u) {
    const own = usbOf(t) || {};
    const at = u || {};
    const out = { serial: at.serial || own.serial || null, usb_port: at.port || null, usb_id: at.usb || (own.usb && !own.usb.includes(",") ? own.usb : null) };
    if (Array.isArray(at.ports) && at.ports.length > 1) out.usb_ports_alike = at.ports;
    return out;
  }
  const switchedWith = (t, others) => {
    const own = usbOf(t);
    return !!own && others.some((o) => (own.serial && o.serial === own.serial) || (own.dev && o.dev === own.dev) || (!own.serial && !own.dev && own.usb && own.usb.split(",").includes(o.usb)));
  };
  function say(t, message) {
    const api = tileApi(t);
    const status = { status: "starting", message };
    if (t.oak && api && api.oakStatus) api.oakStatus(status);
    else if (t.kinect && api && api.kinectStatus) api.kinectStatus(status);
    else if (t.ps4 && api && api.ps4Status) api.ps4Status(status);
  }
  // Stopped, and let go (before its USB goes off). An OAK camera stays "restarting" (its helper's
  // "stopped" isn't a crash to start it again for) until it's started.
  async function letGo(t) {
    t.oakState = "starting";
    if (t.oak) {
      t.restarting = true;
      await desktop.oak.streamStop(t.oak).catch(() => {});
      await sleep(2500);
    } else if (t.kinect) {
      await desktop.kinect.streamStop(t.kinect).catch(() => {});
      await sleep(1500);
    } else if (t.ps4) {
      await desktop.ps4cam.streamStop(t.ps4).catch(() => {});
      await sleep(1000);
    } else {
      t.src = t.src || t.frame.src;
      t.frame.src = "about:blank"; // (a tile's page going away releases its camera)
      await sleep(1000);
    }
  }
  // Started (again): stopped first unless it's been let go.
  async function startOver(t, message, stopped = false) {
    t.again = [];
    t.oakError = null;
    if (t.oak) {
      if (!stopped) return restartOak(t, message);
      t.restarting = false;
      say(t, message);
      return startOakTiles([t]);
    }
    if (t.kinect) {
      t.kinectStuck = false;
      clearTimeout(t.kinectTimer);
      t.kinectTimer = null;
      t.kinectAgain = [];
      return stopped ? startKinectTiles([t]) : restartKinect(t, message);
    }
    if (t.ps4) return stopped ? startPs4Tiles([t]) : restartPs4(t, message);
    if (!stopped) await letGo(t);
    // (a webcam's page as it is now: its turn and mirror, and its own settings; it came back as it started, before)
    if (isWebcam(t)) {
      t.src = webcamSrc(t.deviceId, t.name, `mirror=${t.view.mirror ? 1 : 0}&rot=${t.view.rotation}${phone ? "&phone=1" : ""}`, t.camDevice || t.deviceId, t.camLabel || "");
      t.webcamWith = webcamFixed(t.deviceId);
    }
    t.frame.src = t.src || t.frame.src;
    await applyOptions(t);
  }
  // Running with frames (an OAK camera, a Kinect or a PS4 camera: a frame since `since`; a
  // webcam's tile page is a new one) within RESTART.backMs: true; false once it's said it failed (or then).
  async function cameBack(t, since) {
    const until = Date.now() + RESTART.backMs;
    while (tiles.includes(t) && Date.now() < until) {
      const api = tileApi(t);
      const st = api ? api.status() : null;
      const fresh = t.oak || t.kinect || t.ps4 ? t.oakState === "running" && t.frameAt > since : st && st.fps > 0;
      if (st && !st.error && fresh) return true;
      if (st && st.error && t.oakState !== "starting") return false;
      await sleep(500);
    }
    return false;
  }
  async function restartCamera(i) {
    const t = tiles[i];
    if (!t) return { ok: false, message: "That camera isn't running." };
    if (recording) return { ok: false, message: "Stop recording first." };
    if (t.byHand) return { ok: true, message: `${nameOf(t)} is already being started again…` };
    t.byHand = true;
    showStatus();
    try {
      let since = performance.now();
      await startOver(t, "Starting the camera again…");
      if (!tiles.includes(t)) return { ok: false, message: "The cameras were stopped." };
      if (await cameBack(t, since)) return { ok: true, message: `${nameOf(t)} started again.` };
      const match = usbOf(t);
      const system = desktop.remote && desktop.remote.system ? await desktop.remote.system().catch(() => null) : null;
      if (!match || !system || !system.cameraReset || !desktop.remote.resetCamera) return { ok: false, message: `${nameOf(t)} didn't start again. Check its cable and its power.` };
      await letGo(t);
      say(t, "Turning its USB off and on…");
      const usb = await desktop.remote.resetCamera(match).catch((err) => ({ ok: false, message: errText(err), how: null, others: [] }));
      await sleep(usb.how === "power" ? 5000 : 2500); // (back on the USB)
      if (!tiles.includes(t)) return { ok: false, message: "The cameras were stopped." };
      for (const o of tiles) if (o !== t && !o.byHand && switchedWith(o, usb.others || [])) startOver(o, "Starting the camera again: its USB was turned off and on with another's…");
      since = performance.now();
      await startOver(t, "Starting the camera again…", true);
      if (await cameBack(t, since)) return { ok: true, message: `${nameOf(t)} started again. ${usb.message}` };
      return { ok: false, message: `${nameOf(t)} didn't start again, even after this: ${usb.message} Check its cable and its power.` };
    } finally {
      t.byHand = false;
      if (t.oak && t.restarting && t.oakState !== "starting") t.restarting = false;
    }
  }

  function onOakStatus(s) {
    const t = tiles.find((x) => x.oak === s.id);
    if (!t) return;
    if (s.status === "stopped" && s.code && t.ran && !t.restarting && !t.byHand && keepGoing()) return startAgain(t, s);
    if (s.status === "running") {
      t.oakState = "running";
      t.ran = true;
      t.frameAt = performance.now();
      t.cameraHands = s.hands !== false; // (what the camera itself was started with)
      if (t.oakWith !== JSON.stringify(oakStart(t))) setTimeout(() => tiles.includes(t) && syncOak(), 0); // (changed while it started)
      // Remembered by model, so the picker can name it next time; and what it has (an infrared
      // light, depth cameras), for its settings on remote recording's page.
      if (s.camera && (prefs.oakNames || {})[s.id] !== s.camera) setPref("oakNames", { ...(prefs.oakNames || {}), [s.id]: s.camera });
      // (depth: whether it has depth cameras, not whether they're on: one started with Depth off
      // still has them, and its Depth and Picture settings stay on remote recording's page)
      const kind = { infrared: !!s.infrared, depth: typeof s.depthCameras === "boolean" ? s.depthCameras : !!s.depth };
      if (JSON.stringify((prefs.oakKinds || {})[s.id]) !== JSON.stringify(kind)) setPref("oakKinds", { ...(prefs.oakKinds || {}), [s.id]: kind });
      t.label = `Luxonis ${s.camera || "OAK camera"}${s.depth ? " · depth" : ""}${s.night ? " · night vision" : ""}${s.usb === "HIGH" ? " · USB 2" : ""}`;
      t.night = !!s.night;
      t.infrared = !!s.infrared;
      // Its motion sensor's posture (imu-body.js): which way it leans, turns, and whether it's walking,
      // against its own camera (its calibration says how the sensor sits in it).
      t.body = s.imu && global.ImuBody ? global.ImuBody.create({ imuToCamera: s.imuToCamera }) : null;
      t.imuToCamera = s.imu ? s.imuToCamera || null : null;
      t.bodyRows = recording && t.body ? [] : null;
      showLabel(t);
    } else if (s.status === "error" || s.status === "stopped") {
      t.oakState = s.status;
    }
    if (s.status === "running" || s.status === "starting") t.oakError = "";
    else if (s.status === "error") t.oakError = s.message || "";
    const api = tileApi(t);
    // (Its helper having said why before it stopped: that, rather than how it stopped.)
    if (api && api.oakStatus) api.oakStatus(s.status === "stopped" && s.code && t.oakError ? { ...s, message: t.oakError } : s);
  }

  // ---------- the timing check (timing-check.js) ----------
  // Every running camera's pictures measured for `seconds` while they film the beacon (on a
  // phone's remote recording page, or this screen): an OAK camera's as they come here (its grey
  // picture where it sends one, else its JPEG, small), a webcam's in its tile. Each one's
  // offset from the first that saw it, then. timing: { phase, until, results } for the page.
  let timing = null;
  const TIMING = { seconds: 10 };
  const smallCanvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  async function timingSample(samples, header, jpeg) {
    const at = performance.timeOrigin + performance.now(); // (when it came, before decoding it)
    try {
      const grey = header.grey && OakSource.decodeGrey(header.grey);
      if (grey) return samples.push({ t: at, cells: TimingCheck.cells(grey.data, grey.w, grey.h, 1) });
      if (!jpeg) return;
      const [gw, gh] = TimingCheck.GRID;
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }), { resizeWidth: gw * 4, resizeHeight: gh * 4 });
      smallCanvas.width = gw * 4;
      smallCanvas.height = gh * 4;
      const sctx = smallCanvas.getContext("2d", { willReadFrequently: true });
      sctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      samples.push({ t: at, cells: TimingCheck.cells(sctx.getImageData(0, 0, gw * 4, gh * 4).data, gw * 4, gh * 4, 4) });
    } catch {
      // (a picture that didn't decode: left out)
    }
  }
  // beacon: () -> the beacon's own flash times, when it's on this screen.
  async function timingCheck({ seconds = TIMING.seconds, beacon = null } = {}) {
    if (!tiles.length || previewing) return { ok: false, message: "No cameras are running." };
    if (timing && timing.phase === "measuring") return { ok: false, message: "The timing check is already measuring." };
    if (!global.TimingCheck) return { ok: false, message: "The timing check isn't available here." };
    const run = (timing = { phase: "measuring", until: Date.now() + seconds * 1000, results: null, oak: new Map() });
    const measured = new Set();
    for (const t of tiles) {
      if (t.oak) run.oak.set(t.oak, []);
      else if (t.kinect) run.oak.set(`kinect:${t.kinect}`, []);
      else {
        const api = tileApi(t);
        if (api && api.timing && api.timing(true)) measured.add(t);
      }
    }
    els.note.textContent = "Timing check: point every camera at the flashing beacon…";
    await sleep(seconds * 1000);
    const cameras = tiles.map((t) => {
      const api = tileApi(t);
      const samples = t.oak ? run.oak.get(t.oak) || [] : t.kinect ? run.oak.get(`kinect:${t.kinect}`) || [] : measured.has(t) && api && api.timing ? api.timing(false) : [];
      return { name: nameOf(t), samples: samples.slice().sort((a, b) => a.t - b.t) };
    });
    run.oak.clear();
    run.results = TimingCheck.compare(cameras, beacon ? beacon() : null);
    run.phase = "done";
    els.note.textContent = timingText(run.results);
    return { ok: true, message: els.note.textContent, results: run.results };
  }
  function timingText(results) {
    const each = results.map((r) =>
      r.offsetMs === null ? `${r.name}: didn't see the beacon` : r.offsetMs === 0 && r === results.find((x) => x.offsetMs !== null) ? `${r.name}: the reference${r.afterBeaconMs !== null ? ` (${r.afterBeaconMs} ms after the screen)` : ""}` :
        `${r.name}: ${r.offsetMs > 0 ? "+" : ""}${r.offsetMs} ms (±${r.spreadMs})${r.afterBeaconMs !== null ? `, ${r.afterBeaconMs} ms after the screen` : ""}`);
    return `Timing check: ${each.join(" · ")}`;
  }
  const timingState = () => (timing ? { phase: timing.phase, until: timing.until, results: timing.results, text: timing.results ? timingText(timing.results) : "" } : null);

  // The beacon on this screen (the cameras film it), for the check's length.
  async function timingHere() {
    const el = document.createElement("div");
    el.style.cssText = "position:fixed;inset:0;z-index:99999;background:#000;cursor:none";
    const note = document.createElement("div");
    note.textContent = "Timing check: let every camera see this flashing (Esc stops it)";
    note.style.cssText = "position:absolute;bottom:12px;left:0;right:0;text-align:center;color:#888;font:14px sans-serif;mix-blend-mode:difference";
    el.appendChild(note);
    document.body.appendChild(el);
    const b = TimingCheck.beacon(el);
    const esc = (e) => e.key === "Escape" && el.remove();
    document.addEventListener("keydown", esc);
    try {
      await sleep(1500); // (the screen settles, the cameras adjust to it)
      if (!el.isConnected) return { ok: false, message: "Timing check stopped." };
      return await timingCheck({ beacon: b.flashes });
    } finally {
      b.stop();
      el.remove();
      document.removeEventListener("keydown", esc);
    }
  }

  // keepOak: another set of tiles comes next (the main window's OAK camera isn't taken back yet).
  function close(keepOak) {
    if (recording) stopRecording(false);
    starts++; // (a start whose tiles aren't there yet is let go)
    const preview = previewing;
    previewing = false;
    clearInterval(statusTimer);
    finding = null; // (a look under way when they close: its answer let go)
    const hadOak = tiles.some((t) => t.oak);
    if (hadOak) oakLeft = performance.now();
    if (tiles.some((t) => t.kinect)) kinectLeft = performance.now();
    for (const t of tiles) if (t.plantView) t.plantView.close(); // (its plant namer's looks stop)
    for (const t of tiles) t.el.remove(); // a tile's page going away releases its camera
    for (const t of tiles) clearTimeout(t.kinectTimer);
    kinectTakes = [];
    tiles = [];
    if (els.missing) els.missing.textContent = "";
    if (hadOak) desktop.oak.streamStop().catch(() => {});
    for (const off of oakOff) off();
    oakOff = [];
    if (kinectOff.length) desktop.kinect.streamStop().catch(() => {});
    for (const off of kinectOff) off();
    kinectOff = [];
    if (ps4Off.length) desktop.ps4cam.streamStop().catch(() => {});
    for (const off of ps4Off) off();
    ps4Off = [];
    if (els.card) {
      els.card.hidden = true;
      els.card.classList.remove("preview");
    }
    if (els.grid) els.grid.innerHTML = "";
    if (!preview) inPlace(false);
    if (!preview || pausedMain) HandTracker.setPaused(false);
    pausedMain = false;
    tileOptions.paused = false; // the next tiles start tracking
    onClose();
    if (keepOak !== true) giveBack(); // once the cameras are let go
  }

  // ---------- motion capture from every camera ----------
  async function toggleRecording() {
    if (!recording) return startRecording();
    stopRecording(true);
  }

  async function startRecording() {
    if (recording) return { ok: true, message: "Already recording." };
    const fail = (message) => {
      els.note.textContent = message;
      return { ok: false, message };
    };
    if (!tiles.length || previewing) return fail("No cameras are running.");
    const apis = tiles.map(tileApi);
    if (apis.some((a) => !a)) return fail("Wait for every camera to start.");
    if (app.readyForNewMotion && !app.readyForNewMotion()) return { ok: false, message: "The last capture hasn't been exported." }; // kept unless you say otherwise
    await Promise.all(apis.map((a) => a.ready.catch(() => {})));
    const live = apis.filter((a) => !a.status().error);
    if (!live.length) return fail("No camera is running.");
    for (const t of tiles) {
      t.takeHands = tracking(t);
      t.imuReadings = t.oak ? [] : null; // (an OAK camera's motion sensor, while the take records)
      t.bodyRows = t.body ? [] : null; // (and its posture)
      // Its role as the take starts (its video's named after it) and where it is on the USB (its port and
      // serial), kept with the take: camera_devices.
      const rec = (t.deviceAtTake = deviceRecord(t));
      const match = usbOf(t);
      if (match && global.desktop && desktop.remote && desktop.remote.cameraUsb) {
        desktop.remote.cameraUsb(match).then((u) => Object.assign(rec, usbFields(t, u)), () => {});
      }
    }
    for (const s of liveSensors()) {
      s.raw = [];
      s.bodyRows = [];
    }
    for (const a of live) a.startRecording();
    // Each Kinect's depth, infrared, colour and sound, kept as they come (electron/kinect.js).
    kinectTakes = [];
    for (const t of tiles) {
      if (!t.kinect || !live.includes(tileApi(t))) continue;
      const o = kinectSettingsOf(t.deviceId);
      if (!o.saveDepth && !o.saveColor && !o.saveSound) continue;
      desktop.kinect.recordStart(t.kinect, { depth: o.saveDepth, ir: o.saveDepth, color: o.saveColor, sound: o.saveSound && o.mics }).catch(() => {});
      kinectTakes.push({ id: t.kinect, name: nameOf(t), saved: false });
    }
    recording = true;
    recordingSince = Date.now();
    showClock();
    clockTimer = setInterval(showClock, 250);
    els.record.textContent = "Stop Motion Capture";
    els.record.classList.add("recording");
    const hands = tiles.filter((t) => tracking(t) && live.includes(tileApi(t))).length;
    els.note.textContent = hands ? "Recording every camera's hands…" : "Hand tracking is off for every camera: recording their videos only…";
    return { ok: true, message: `Recording ${live.length} camera${live.length === 1 ? "" : "s"}${hands ? "" : " (videos only: hand tracking is off)"}.` };
  }

  // The take's length beside its button: "REC 01:05", or past an hour "REC 1:02:03".
  function showClock() {
    if (!els.clock) return;
    const s = Math.floor((Date.now() - recordingSince) / 1000), h = Math.floor(s / 3600), p = (n) => String(n).padStart(2, "0");
    els.clock.textContent = `REC ${h ? `${h}:` : ""}${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
    els.clock.hidden = false;
  }

  // Returns the take (null if no hands were recorded); show: hand it to the export card.
  // extra: more for the take (remote recording's take details).
  function stopRecording(show = true, extra = null) {
    if (!recording) return null;
    recording = false;
    clearInterval(clockTimer);
    if (els.clock) els.clock.hidden = true;
    for (const t of tiles) delete t.takeHands;
    els.record.textContent = "Start Motion Capture";
    els.record.classList.remove("recording");
    const parts = tiles
      .map((t) => {
        const api = tileApi(t);
        return api && api.status().recording ? { tile: t, data: api.stopRecording() } : null;
      })
      .filter(Boolean);
    // The Kinects stop keeping theirs now (saveKinect saves them, named after the take).
    for (const k of kinectTakes) desktop.kinect.recordEnd(k.id).catch(() => {});
    applyTracking(); // (off again, if Sentry mode has it so)
    if (!show) {
      for (const k of kinectTakes) desktop.kinect.recordStop(k.id, { keep: false }).catch(() => {});
      kinectTakes = [];
      return null;
    }
    const merged = merge(parts);
    if (!merged) {
      els.note.textContent = "No hands were recorded.";
      return null;
    }
    if (extra) Object.assign(merged, extra);
    // Each camera in the take: its role, and where it was on the USB (its port and serial).
    merged.camera_devices = parts.map((p) => p.tile.deviceAtTake || deviceRecord(p.tile));
    // Each OAK camera's motion sensor, on the take's clock (t: seconds, as the hands'): the
    // readings from its first frame on.
    const origin = Date.parse(merged.recorded_at);
    const imu = tiles
      .filter((t) => t.imuReadings && t.imuReadings.length)
      .map((t) => ({
        camera: nameOf(t),
        units: "t s, acceleration m/s², angular velocity rad/s, on the camera's motion sensor's own axes",
        columns: ["t", "ax", "ay", "az", "gx", "gy", "gz"],
        samples: t.imuReadings.map((r) => [Math.round(r[0] - origin) / 1000, ...r.slice(1)]).filter((r) => r[0] >= 0),
      }))
      .filter((m) => m.samples.length);
    // Each camera's posture from its motion sensor (imu-body.js), ten times a second: forward and side lean
    // against where its camera looks, its turn since the start (it drifts), still / moving / walking, its
    // orientation (sensor to world, z up), and the turn that sets its camera's points upright (its lean
    // taken out, its facing kept: hand points times it are as if it stood straight).
    const BODY_UNITS = "t s; forward, side, turn degrees (forward +, right +, turned left +); activity 0 still, 1 moving, 2 walking; steps a minute; q sensor to world (w x y z, z up); level camera to upright (w x y z)";
    const body = tiles
      .filter((t) => t.bodyRows && t.bodyRows.length)
      .map((t) => ({
        camera: nameOf(t),
        role: t.role || "",
        imu_to_camera: t.imuToCamera,
        units: BODY_UNITS,
        columns: ["t", "forward", "side", "turn", "activity", "steps_per_min", "qw", "qx", "qy", "qz", "lw", "lx", "ly", "lz"],
        samples: t.bodyRows.map((r) => [Math.round(r[0] - origin) / 1000, ...r.slice(1)]).filter((r) => r[0] >= 0),
      }))
      .filter((m) => m.samples.length);
    for (const t of tiles) {
      if (t.imuToCamera) for (const m of imu) if (m.camera === nameOf(t)) m.imu_to_camera = t.imuToCamera;
      t.imuReadings = null;
      t.bodyRows = null;
    }
    // The motion sensors other than the OAK cameras' (electron/imu-in.js): their readings and posture, alike.
    for (const s of sensors.values()) {
      const label = `${CameraRoles.label(s.role) || "Body"} sensor (${s.name})`;
      if (s.raw && s.raw.length) {
        imu.push({ camera: label, sensor: s.id, role: s.role, units: "t s, acceleration m/s², angular velocity rad/s, on the sensor's own axes", columns: ["t", "ax", "ay", "az", "gx", "gy", "gz"],
                   samples: s.raw.map((r) => [Math.round(r[0] - origin) / 1000, ...r.slice(1)]).filter((r) => r[0] >= 0) });
      }
      if (s.bodyRows && s.bodyRows.length) {
        body.push({ camera: label, sensor: s.id, role: s.role, imu_to_camera: null, units: BODY_UNITS, columns: ["t", "forward", "side", "turn", "activity", "steps_per_min", "qw", "qx", "qy", "qz", "lw", "lx", "ly", "lz"],
                    samples: s.bodyRows.map((r) => [Math.round(r[0] - origin) / 1000, ...r.slice(1)]).filter((r) => r[0] >= 0) });
      }
      s.raw = null;
      s.bodyRows = null;
    }
    if (imu.length) merged.imu = imu.filter((x) => x.samples.length);
    if (body.length) merged.body = body.filter((x) => x.samples.length);
    // Each Kinect's bodies, on the take's clock (t: seconds, as the hands'), as the Kinect gives
    // them: its 25 joints, each [x, y, z, u, v, state], each hand's state and the body's lean.
    const bodies = parts
      .filter((p) => Array.isArray(p.data.bodyFrames) && p.data.bodyFrames.length)
      .map((p) => ({
        camera: nameOf(p.tile),
        joints: p.data.bodyJoints || [],
        units: "x, y, z: mm from the camera (x right, y down, z ahead: where its depth camera sees that joint), u, v: 0-1 of its picture, state: 2 tracked, 1 inferred, 0 not seen; hands: left, right (open, closed, lasso, unknown, notTracked); lean: -1 to 1 (to the body's right, forwards); face (when looked for): rotation [yaw, pitch, roll] degrees, happy, eyesClosed [left, right], mouthOpen 0-1, mouthMoved, lookingAway, engaged, box (0-1 of the picture), shapes (faceShapes' scores, 0-1)",
        columns: ["x", "y", "z", "u", "v", "state"],
        ...(p.data.faceShapes ? { faceShapes: p.data.faceShapes } : {}),
        frames: p.data.bodyFrames.map((f) => ({ t: Math.round(f.t - origin) / 1000, bodies: f.bodies })).filter((f) => f.t >= 0),
      }))
      .filter((b) => b.frames.length);
    if (bodies.length) merged.bodies = bodies;
    els.note.textContent = `Recorded ${merged.hands.length} hand${merged.hands.length === 1 ? "" : "s"} from ${parts.length} camera${parts.length === 1 ? "" : "s"}: export below.`;
    app.showMotionExport(merged);
    return merged;
  }

  // The last take's Kinect files, saved beside it as <baseName>-<kind>-<camera> (depth, infrared,
  // colour, sound…): [{ kind, path, startMs, times, name }] (once each; errors in the note).
  async function saveKinect(baseName) {
    const out = [];
    for (const k of kinectTakes) {
      if (k.saved) continue;
      k.saved = true;
      try {
        const r = await desktop.kinect.recordStop(k.id, { baseName, role: k.name });
        for (const f of r.files || []) out.push({ ...f, name: k.name });
        if (r.errors && r.errors.length && els.note) els.note.textContent = r.errors.join(" ");
      } catch (err) {
        if (els.note) els.note.textContent = `The Kinect's files couldn't be saved: ${errText(err)}`;
      }
    }
    kinectTakes = kinectTakes.filter((k) => !k.saved);
    return out;
  }

  // ---------- for remote recording (remote-record-ui.js) ----------
  // Its posture for remote recording's page: { text, forward, side, lean, turn, activity, stepsPerMin, bending, upright }.
  function bodyState(t) {
    const s = t.body.state();
    if (!s.ready) return { text: "" };
    return { text: global.ImuBody.text(s), forward: s.forward, side: s.side, lean: s.lean, turn: s.turn, activity: s.activity, stepsPerMin: s.stepsPerMin, bending: s.bending, upright: s.upright };
  }

  const running = () => (previewing ? [] : tiles); // (the small picture's camera isn't one of them)
  function remoteState() {
    const list = running();
    return {
      running: list.length > 0,
      recording,
      tracking: list.some((t) => tracking(t)),
      elapsed_s: recording ? (Date.now() - recordingSince) / 1000 : 0,
      cameras: list.map((t, i) => {
        const api = tileApi(t);
        const st = api ? api.status() : null;
        return {
          index: i, name: t.name, roleId: t.role || "", role: CameraRoles.label(t.role) || "", label: t.label, rotation: t.view.rotation, mirror: t.view.mirror,
          fps: st ? st.fps : 0, hands: st ? st.hands : [], tracking: st ? st.tracking !== false : tracking(t), error: st ? st.error || "" : "", restarting: !!t.byHand,
          // (videoId: which camera's H.264 is this one's, for remote recording's full screen, which keeps it to
          // itself: an OAK camera's own, or a webcam's made here once a page asks for it (videoOnDemand, its own
          // switch on and this computer able to make it); showObjects: whether its objects are drawn over that
          // video, as on its tile)
          ...(t.oak ? { oak: true, night: !!t.night, chipC: typeof t.chipC === "number" ? t.chipC : null, videoId: t.oak, showObjects: oakSettingsOf(t.deviceId).showObjects !== false } : {}),
          ...(isWebcam(t) && ownVideo(t.deviceId) && !t.videoCant ? { videoId: t.deviceId, videoOnDemand: true } : {}),
          ...(t.body ? { body: bodyState(t) } : {}),
          ...(t.kinect ? { kinect: true, night: !!t.night, bodies: st && st.bodies ? st.bodies : 0, sound: t.audio ? { angle: t.audio.angle, level: Math.max(...(t.audio.level || [0])), active: t.audio.active } : null,
            depthId: `kinect:${t.kinect}` } : {}), // (depthId: its depth pictures, for 3D Models from another device: GET /api/depth)
          ...(t.ps4 ? { ps4: true, night: !!t.night } : {}),
        };
      }),
      note: els.note ? els.note.textContent : "",
      sensors: liveSensors().map(sensorState),
    };
  }

  // A Kinect's last depth as { w, h, data: mm }: null once it's a second old (its pictures stopped).
  function kinectDepthOf(t) {
    const d = t.kinectDepth;
    if (!d || performance.now() - (t.frameAt || 0) > 1000 || d.bytes.byteLength < d.w * d.h * 2) return null;
    const b = d.bytes;
    const data = b.byteOffset % 2 ? new Uint16Array(b.slice(0, d.w * d.h * 2).buffer) : new Uint16Array(b.buffer, b.byteOffset, d.w * d.h);
    return { w: d.w, h: d.h, data };
  }

  // For Sentry mode (sentry.js): each tile's camera (its place in remoteState's list), its
  // picture and what it tracks.
  function sentryViews() {
    return running().map((t, i) => ({
      key: t.deviceId,
      index: i,
      name: nameOf(t),
      canvas: () => t.frame.contentDocument && t.frame.contentDocument.getElementById("stage"),
      frame: () => t.frame.contentWindow.HandTracker.getFrameImage(),
      mirrored: () => !!t.view.mirror,
      rotation: () => t.view.rotation || 0,
      grey: t.oak ? () => t.grey || null : null,
      objects: t.oak ? () => t.objects || null : null,
      secondLook: t.oak ? null : () => ownSecondLook(t.deviceId),
      // A Kinect: its depth (mm, 0 = none, lined up with its picture), and which of the two its ⚙ has Sentry watch.
      depth: t.kinect ? () => kinectDepthOf(t) : null,
      watch: t.kinect ? () => ({ picture: kinectSettingsOf(t.deviceId).sentryPicture, depth: kinectSettingsOf(t.deviceId).sentryDepth }) : null,
      oak: !!t.oak,
      want: (on) => (t.wants = Math.max(0, (t.wants || 0) + (on ? 1 : -1))),
      // Its frame rate now (Sentry's videos follow it).
      fps: () => {
        const api = tileApi(t);
        const st = api ? api.status() : null;
        return st ? st.fps : 0;
      },
    }));
  }

  // ---------- The plant namer (a beta: plant-namer.js), over a tile's picture ----------
  // Its 🌿 while More settings' Plant namer on cameras (beta) is on; a camera's picture named as it's shown
  // (turned, and mirrored if its Flip is on), from its tracker's own (clean) picture.
  const plantOn = () => !!(global.PlantNamer && global.PlantNamerUI && PlantNamer.enabled());
  function showPlantButtons() {
    for (const t of tiles) {
      t.el.querySelector("button.plant").hidden = !plantOn();
      if (!plantOn() && t.plantView) t.plantView.close();
    }
  }
  function tileFrame(t) {
    try {
      return t.frame.contentWindow.HandTracker.getFrameImage();
    } catch {
      return null;
    }
  }
  // Where the tile shows its picture, in this page (its canvas in its frame).
  function tilePicture(t) {
    const f = t.frame.getBoundingClientRect();
    try {
      const c = t.frame.contentDocument && t.frame.contentDocument.getElementById("stage");
      const r = c && PlantNamerUI.shownRect(c);
      if (r && r.width) return { left: f.left + r.left, top: f.top + r.top, width: r.width, height: r.height };
    } catch {}
    return { left: f.left, top: f.top, width: f.width, height: f.height };
  }
  function openPlantNamer(t) {
    if (t.plantView && t.plantView.isOpen()) return t.plantView.close();
    t.plantView = PlantNamerUI.open(t.el.querySelector(".multi-cam-pic"), {
      target: () => tilePicture(t),
      name: (spot, tap) => PlantNamer.name(tileFrame(t), { spot, mirrored: !!t.view.mirror, tap }),
      live: true,
      onClose: () => (t.plantView = null),
    });
  }
  // For remote recording's page (its 🌿 on a camera): camera i's picture named at spot ([x, y], 0-1 of it
  // as shown, or null: the middle).
  async function plantName(i, spot) {
    const t = running()[i];
    if (!t) return { error: "That camera isn't running." };
    if (!global.PlantNamer) return { error: "This Hand Tracker hasn't the plant namer." };
    return PlantNamer.name(tileFrame(t), { spot, mirrored: !!t.view.mirror });
  }

  // Each tile's picture, with its hands drawn (its tracker's canvas).
  function previewSources() {
    return running().map((t, i) => {
      try {
        return { i, canvas: t.frame.contentDocument && t.frame.contentDocument.getElementById("stage") };
      } catch {
        return { i, canvas: null };
      }
    });
  }

  // The cameras' recordings as one: each camera's clock shifted onto the earliest one's,
  // each hand named after its camera.
  function merge(parts) {
    const withHands = parts.filter((p) => p.data && p.data.hands && p.data.hands.length && p.data.clock_origin_ms !== null);
    if (!withHands.length) return null;
    const origin = Math.min(...withHands.map((p) => p.data.clock_origin_ms));
    const sizes = new Set(withHands.map((p) => (p.data.image_size || []).join("x")));
    const hands = [];
    for (const p of withHands) {
      const shift = (p.data.clock_origin_ms - origin) / 1000;
      for (const h of p.data.hands) {
        const at = (t) => Math.round((t + shift) * 1e6) / 1e6;
        hands.push({
          ...h,
          handedness: `${nameOf(p.tile)} ${h.handedness}`,
          frames: h.frames.map((f) => ({ ...f, t: at(f.t) })),
          trajectories: Object.fromEntries(Object.entries(h.trajectories || {}).map(([k, rows]) => [k, rows.map((r) => [at(r[0]), ...r.slice(1)])])),
        });
      }
    }
    const first = withHands[0].data;
    const duration = Math.max(...hands.map((h) => (h.frames.length ? h.frames[h.frames.length - 1].t : 0)));
    return {
      ...first,
      duration,
      hands,
      recorded_at: new Date(origin).toISOString(),
      time_origin_s: null,
      cameras: withHands.map((p) => ({ name: nameOf(p.tile), role: p.tile.role || null, camera: p.tile.label, offset_s: Math.round(((p.data.clock_origin_ms - origin) / 1000) * 1e6) / 1e6, image_size: p.data.image_size })),
      notes: [
        ...(first.notes || []),
        `Recorded from ${withHands.length} cameras at once (${withHands.map((p) => `${nameOf(p.tile)}: ${p.tile.label}`).join("; ")}); every hand's t is on one shared clock, and each hand is named after its camera${withHands.some((p) => p.tile.role) ? "'s role (where it's worn)" : ""}.`,
        ...(sizes.size > 1 ? ["The cameras' pictures were different sizes: 3D exports use the first camera's proportions."] : []),
      ],
    };
  }

  function init(opts) {
    prefs = opts.prefs;
    setPref = opts.setPref;
    if (global.desktop && desktop.imu && !sensorsOff) sensorsOff = desktop.imu.onReadings(onSensor);
    app = opts.app;
    modelOf = opts.modelOf || modelOf;
    phone = !!opts.phone;
    onClose = opts.onClose || onClose;
    els = {
      dialog: $("multiCamDialog"), pickList: $("multiCamPicks"), pickNote: $("multiCamPickNote"), start: $("multiCamStart"), cancel: $("multiCamCancel"),
      card: $("multiCamCard"), grid: $("multiCamGrid"), record: $("multiCamRecord"), clock: $("multiCamClock"), closeBtn: $("multiCamClose"), note: $("multiCamNote"),
      screenBtn: $("multiCamScreen"), missing: $("multiCamMissing"), timingBtn: $("multiCamTiming"),
    };
    if (els.timingBtn) els.timingBtn.addEventListener("click", () => {
      els.timingBtn.disabled = true;
      timingHere().then((r) => r && !r.ok && (els.note.textContent = r.message)).finally(() => (els.timingBtn.disabled = false));
    });
    if (!els.dialog) return;
    // OAK cameras used to start not mirrored, and a camera turned then kept that: it's let go
    // once, so they're mirrored like the others (a flip from now on is remembered as ever).
    if (!prefs.oakMirrored) {
      const views = { ...(prefs.multiCameraView || {}) };
      for (const [id, v] of Object.entries(views)) {
        if (isOak(id) && v && v.mirror === false) views[id] = { rotation: v.rotation };
      }
      setPref("multiCameraView", views);
      setPref("oakMirrored", true);
    }
    els.pickList.addEventListener("change", (e) => {
      if (e.target && e.target.dataset) e.target.dataset.touched = "1";
      updatePickButton();
    });
    els.cancel.addEventListener("click", () => {
      els.dialog.hidden = true;
      if ((restoreOak === true || restoreKinect) && !tiles.length) close(); // the main window's camera, let go to list it
    });
    els.start.addEventListener("click", () => {
      const ids = picked();
      // Those left unticked stay that way next time (a new camera is ticked by itself).
      const left = [...els.pickList.querySelectorAll("input:not(:checked)")].map((b) => b.value);
      setPref("multiCameras", ids);
      setPref("multiCamerasOff", [...new Set([...(prefs.multiCamerasOff || []).filter((id) => !ids.includes(id)), ...left])]);
      start(ids);
    });
    els.record.addEventListener("click", () => toggleRecording());
    els.grid.addEventListener("change", (e) => {
      if (e.target.matches && e.target.matches("select.role")) setRole(Number(e.target.dataset.i), e.target.value);
    });
    els.grid.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("button");
      if (!b) return;
      const i = Number(b.dataset.i);
      if (b.matches("button.retry")) (tiles[i] && tiles[i].kinect ? retryKinect(tiles[i]) : tiles[i] && tiles[i].ps4 ? restartPs4(tiles[i], "Starting the PS4 camera again…") : retryOak(tiles[i]));
      else if (b.matches("button.restart") && tiles[i]) restartCamera(i).then((r) => (els.note.textContent = r.message));
      else if (b.matches("button.plant") && tiles[i] && plantOn()) openPlantNamer(tiles[i]);
      else if (b.matches("button.rot") && tiles[i]) setView(i, { rotation: tiles[i].view.rotation + 90 });
      else if (b.matches("button.flip") && tiles[i]) setView(i, { mirror: !tiles[i].view.mirror });
      else if (b.matches("button.gear") && tiles[i]) {
        tiles[i].settingsOpen = !tiles[i].settingsOpen;
        drawSettings(tiles[i], true);
      }
    });
    els.closeBtn.addEventListener("click", () => close());
    if (els.screenBtn) els.screenBtn.addEventListener("click", () => setScreenPictures(!screenPictures()));
    if (global.PlantNamer) PlantNamer.onEnabled(showPlantButtons);
  }

  global.MultiCamera = {
    init, openPicker, start, close, keyOf, setOptions, options: () => ({ ...tileOptions }), startRecording, stopRecording, remoteState, setUpright, setForward, tracking: ownTracking, setTracking, timingCheck, timingState, previewSources, sentryViews, setRole, setView, setScreenPictures, screenPictures, setPreviewWant,
    cameraVideo: ownVideo, setCameraVideo, setVideoWant, webcamSettings, setWebcamSettings,
    oakSettings, setOakSettings, kinectSettings, setKinectSettings, saveKinect, kinectAvailable, ps4Settings, setPs4Settings, restartCamera, plantName,
    _restart: RESTART, // (the checks shorten its wait)
    isActive: () => running().length > 0, runningIds: () => tiles.map((t) => t.deviceId), isRecording: () => recording, isTracking: () => running().some((t) => tracking(t)),
    previewing: () => (previewing && tiles.length ? tiles[0].deviceId : null), endPreview, pictures, borrowOak, giveBack,
    secondLook: ownSecondLook, setSecondLook,
    _again: AGAIN, // (the checks shorten its times)
    _kinectAgain: KINECT_AGAIN_S, // (and these)
    _tiles: () => tiles.map((t) => ({ name: t.name, role: t.role, status: tileApi(t) ? tileApi(t).status() : null, cameraHands: t.oak ? t.cameraHands : undefined, oakWith: t.oak ? t.oakWith : undefined, oakState: t.oakState, again: (t.again || []).length, chipC: t.chipC, lbl: t.el.querySelector(".lbl").textContent })),
  };
})(window);
