/**
 * camera-tile.js — one camera of "Several cameras" (multi-camera.js), in its own page
 * (camera-tile.html, shown in a tile): its own hand tracker, so each camera has its own
 * left and right hand, its own smoothing and its own motion capture.
 *
 * Settings come from the page's address: ?device=<camera id>&label=<its name>&mirror=1|0&rot=0|90|180|270&model=0|1&name=<tile name>
 * (a webcam's own too: &hands=1|2&size=<w>x<h>&fps=<n>&picture=color|mono&night=auto|on|off),
 * or ?oak=<OAK camera id> for a Luxonis OAK camera: its hands are found on the camera, and the
 * page showing the tile passes its frames in (oakHands, then oakPicture now and then; oakStatus),
 * or ?kinect=<Kinect id>&bodies=1|0&people=<1-6>&view=<color|depth|blend|side> for a Kinect: the page
 * showing the tile passes each of its pictures in (kinectFrame), with the depth for each part of
 * it; the hands are found here, each with where it is (from the depth), and the bodies too
 * (body-tracker.js; on Windows the Kinect's own, from its frames),
 * or ?ps4=<its USB port>&model=0|1 for a PlayStation 4 camera: the page showing the tile passes
 * each frame in (ps4Frame): its left lens's picture, on which the hands are found here, the
 * picture its view makes from both lenses, and the depth for each part of it (each hand's place).
 * The tile page's API, for the page that shows it:
 *   await Tile.ready                          the camera is running
 *   Tile.hands()                              the hands on the last frame
 *   Tile.status()                             { fps, width, height, hands, recording, error, tracking }
 *   Tile.startRecording() / Tile.stopRecording() -> the recording (RobotMotion), with
 *     clock_origin_ms: when its first frame was, in ms since 1970 (to line cameras up)
 *   Tile.oakHands(w, h, results, t)           an OAK camera's frame's hands (results as HandTracker takes
 *                                             them, with its objects; its picture, w x h, isn't drawn) -> the
 *                                             hands; Tile.objects() its last objects
 *   await Tile.oakPicture(jpeg, hands)        then its picture, drawn with those hands
 *   Tile.oakStatus(status)                    its helper's status ("starting", "running", "error"…)
 *   await Tile.kinectFrame({ header, jpeg, depth, bodies, audio, t })   a Kinect's picture (jpeg) with its
 *                                             depth map (depth, kinect-view.js), its own bodies (Windows) and
 *                                             its microphones' latest (audio), taken at t (this page's
 *                                             clock): its hands found, drawn as its view says -> { hands, bodies }
 *   Tile.kinectStatus(status)                 its helper's status
 *   Tile.kinectOptions({ view, bodies, people, faces })   what it shows, and whether (and how many) bodies are tracked,
 *                                             and their faces
 *   Tile.bodies()                             the bodies on the last frame (body-tracker.js's)
 *   await Tile.ps4Frame({ header, jpeg, shown, depth, t })   a PS4 camera's frame: its left lens's picture
 *                                             (jpeg; none when shown has it: side by side, or merged),
 *                                             the one its view makes (shown, or none: that one) and its
 *                                             depth map (kinect-view.js's), taken at t: its hands found, the
 *                                             picture drawn with them (on its left half, side by side) -> { hands }
 *   Tile.ps4Status(status)                    its helper's status
 *   Tile.ps4Options({ model, hands })         its hand model and how many hands
 *   await Tile.startVideo(onChunk) -> ok      a webcam's picture as H.264, made here (WebCodecs' VideoEncoder:
 *                                             this computer's processor where it has no encoder chip), for
 *                                             remote recording's full screen: each picture as it's tracked (or
 *                                             drawn, with tracking off), onChunk({ u (ms since 1970), key, data
 *                                             (Annex B), hands: [{ lm: [[x, y]] 0-1 of the camera's own picture,
 *                                             unturned, label }] }); false where it can't be made here
 *   Tile.stopVideo()                          no more of it
 *   Tile.webcam({ picture, night, zoom })     a webcam's picture: Colour or Black and white, Night vision and its zoom
 *                                             (zoom: its percent, 100 to 400: its camera's own zoom, else its picture's
 *                                             middle part, tracked and recorded: HandTracker.setZoom)
 *                                             (Night vision: black and white and brightened in the dark: "auto" when it's dark,
 *                                             or its own infrared light makes it so; "on"; "off")
 *   Tile.webcamInfo()                         -> { sizes: ["1920x1080", ...], controls: { brightness, contrast, sharpness,
 *                                             exposureTime, colorTemperature: { min, max, step, value }, exposureAuto,
 *                                             whiteBalanceAuto }, night: on now }: what its camera says it has
 *   await Tile.setControls({ brightness, exposureAuto, exposureTime, ... })   its own controls (applyConstraints)
 *   Tile.setObjects(list)                     a webcam's objects (found by the page showing the tile: its Find
 *                                             objects), drawn while its Show objects is on (null: none)
 *   Tile.setView({ rotation, mirror })        turn the picture (and its tracking) clockwise by 0, 90, 180
 *                                             or 270 degrees, and show it mirrored or not (just the look:
 *                                             Left stays the person's left)
 *   Tile.setOptions({ display, overlay, square, far, gloves, readable, paused, tracking })
 *                                             the main window's More settings, any of them: what's drawn
 *                                             (the Show buttons, Overlay), Square crop, Far-away hands
 *                                             ({ enabled, focus, raisedOnly }), Black gloves, Readable text,
 *                                             Pause; and hand tracking (off while Sentry mode watches: the
 *                                             picture carries on, with no hands). An OAK camera finds its
 *                                             own hands, so Square crop, Black gloves and Readable text
 *                                             don't apply to it, and its far-away mode is the camera's
 *                                             (multi-camera.js starts it so); with tracking off, the hands
 *                                             it finds are let go.
 */

(function (global) {
  const params = new URLSearchParams(location.search);
  const video = document.getElementById("video"), stage = document.getElementById("stage"), message = document.getElementById("message");
  // (your view of its picture zoomed, on this screen only: pinched, Ctrl+scrolled or double-clicked; view-zoom.js)
  const viewZoom = typeof document !== "undefined" && global.ViewZoom ? global.ViewZoom.attach(document.body, stage, { wheel: "ctrl" }) : null;
  let latest = [], error = "";
  let objects = null; // an OAK camera's last objects found
  const oak = params.get("oak");
  const kinect = params.get("kinect");
  const ps4Id = params.get("ps4");
  let lastBitmap = null;
  let pictures = 0; // pictures drawn (an OAK camera's hands can come without theirs; a webcam's, each frame)

  // What's drawn over the picture: the main window's tags, boxes and far-away search area,
  // as its Show buttons say (setOptions); until they arrive, which hand each is.
  const overlay = StageOverlay.create(stage, { phone: params.get("phone") === "1" });
  const gestures = HandGestures.create();
  const options = { display: { side: true, skeleton: true }, overlay: true, far: false, readable: false };
  let timing = null; // { samples, handle } while the timing check measures this webcam
  function startTiming() {
    stopTiming();
    if (oak || kinect || ps4Id || !video || typeof video.requestVideoFrameCallback !== "function" || !global.TimingCheck) return false;
    const [gw, gh] = TimingCheck.GRID;
    const small = Object.assign(document.createElement("canvas"), { width: gw * 4, height: gh * 4 });
    const sctx = small.getContext("2d", { willReadFrequently: true });
    const t = (timing = { samples: [], handle: 0 });
    const each = (now) => {
      if (timing !== t) return;
      sctx.drawImage(video, 0, 0, small.width, small.height);
      t.samples.push({ t: performance.timeOrigin + now, cells: TimingCheck.cells(sctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height, 4) });
      t.handle = video.requestVideoFrameCallback(each);
    };
    t.handle = video.requestVideoFrameCallback(each);
    return true;
  }
  function stopTiming() {
    const t = timing;
    timing = null;
    if (t && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(t.handle);
    return t ? t.samples : [];
  }

  function drawTags(hands, objs = objects || look.objects) {
    if (options.overlay) overlay.draw(hands, { display: options.display, far: options.far && !oak, gestureOf: (h) => gestures.of(h), objects: objs });
  }
  // An OAK camera's side-by-side picture (its colour half, then its depth): the hands and
  // objects found are the colour half's, so they're drawn there (wherever the turned picture has it).
  let oakSize = null; // its frames' size (the colour picture's)
  function onColourHalf(p) {
    const r = HandTracker.getRotation ? HandTracker.getRotation() : 0;
    if (r === 90) return { ...p, y: p.y / 2 };
    if (r === 180) return { ...p, x: 0.5 + p.x / 2 };
    if (r === 270) return { ...p, y: 0.5 + p.y / 2 };
    return { ...p, x: p.x / 2 };
  }
  function boxOnColourHalf(o) {
    if (!Array.isArray(o.box)) return o;
    const a = onColourHalf({ x: o.box[0], y: o.box[1] }), b = onColourHalf({ x: o.box[2], y: o.box[3] });
    return { ...o, box: [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)] };
  }

  // The tile's camera. Its id from the page showing the tile works on a computer, but Android's
  // WebView gives each page its own camera ids, so there it's found by its name ("camera 0,
  // facing back"), which is the same everywhere. Names only show once this page may use a
  // camera: it opens one which way the camera faces for a moment first.
  async function cameraId() {
    const id = params.get("device"), label = params.get("label");
    let list = await navigator.mediaDevices.enumerateDevices();
    if (!label || list.some((d) => d.deviceId === id)) return id;
    // (XR glasses' camera is listed by a name of its own: glasses.js)
    const nameOf = (d) => (global.Glasses && global.Glasses.cameraName(d.label)) || d.label;
    const byLabel = () => list.find((d) => d.kind === "videoinput" && nameOf(d) === label);
    if (!byLabel()) {
      const facing = /back|rear|environment/i.test(label) ? "environment" : /front|user/i.test(label) ? "user" : null;
      const probe = await navigator.mediaDevices.getUserMedia({ video: facing ? { facingMode: { exact: facing } } : true, audio: false });
      probe.getTracks().forEach((t) => t.stop());
      list = await navigator.mediaDevices.enumerateDevices();
    }
    const found = byLabel();
    if (!found) throw Object.assign(new Error(`${label} wasn't found.`), { name: "NotFoundError" });
    return found.deviceId;
  }

  // ---------- a Kinect ----------
  // Its pictures come from the page showing this tile; the hands (and bodies) are found here.
  const kin = kinect
    ? { view: KinectView.create(), show: ["depth", "blend", "side"].includes(params.get("view")) ? params.get("view") : "color", bodies: params.get("bodies") !== "0",
      people: Math.max(1, Math.min(6, Number(params.get("people")) || 1)), faces: params.get("faces") === "1", tracker: null, found: [], recording: null, audio: null, mirrored: false }
    : null;
  // A point of the picture the hand tracker saw (turned) in the depth map's own (unturned) one.
  const at3dTurned = (u, v) => {
    const [x, y] = KinectView.unturn(u, v, HandTracker.getRotation ? HandTracker.getRotation() : 0);
    return kin.view.at3d(x, y);
  };
  // A hand's place: its palm's middle, from the depth there.
  const handXyz = (raw) => palmXyz(kin.view, raw);
  function startBodies() {
    if (!kin || (!kin.bodies && !kin.faces) || kin.tracker || !global.BodyTracker || typeof Worker === "undefined") return;
    kin.tracker = BodyTracker.create({ people: kin.people });
  }
  // The Kinect's own bodies (Windows: its SDK's), as body-tracker.js's: joints in the colour
  // picture (u, v: 0-1, unturned) and where they are (mm).
  function ownBodies(list) {
    const r = HandTracker.getRotation ? HandTracker.getRotation() : 0;
    const turn = (u, v) => (r === 90 ? [1 - v, u] : r === 180 ? [1 - u, 1 - v] : r === 270 ? [v, 1 - u] : [u, v]);
    return list.map((b) => ({
      ...b,
      joints: (b.joints || []).map((j) => {
        if (j.u === null || j.u === undefined) return j;
        const [u, v] = turn(j.u, j.v);
        return { ...j, u, v };
      }),
    }));
  }
  async function kinectFrame({ header, jpeg, depth, bodies, audio, t }) {
    if (!kin || !jpeg) return { hands: latest, bodies: kin ? kin.found : [] };
    const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
    kin.view.frame(header, depth);
    kin.audio = audio || null;
    const when = Number.isFinite(t) ? t : performance.now();
    await HandTracker.trackExternalImage(bitmap, when, (rawList) => rawList.map((raw) => ({ xyz: handXyz(raw) })));
    if (!error) message.hidden = true;
    // Bodies: the Kinect's own (Windows), or found here in the picture as tracked (turned), as
    // often as the body model keeps up (the hands don't wait for it).
    // Faces (when asked): each one's direction and expressions, on its body.
    const own = Array.isArray(bodies);
    if (own) {
      const before = kin.found;
      kin.found = ownBodies(bodies);
      if (kin.faces && kin.lastFaces) BodyTracker.attachFaces(kin.found, kin.lastFaces, before);
    }
    if (((kin.bodies && !own) || kin.faces) && HandTracker.isTracking()) {
      startBodies();
      if (kin.tracker) {
        const seen = latest.map((h) => ({ imageLandmarks: h.imageLandmarks, handedness: h.handedness, gesture: gestures.of(h).label }));
        kin.tracker.detect(HandTracker.getFrameImage(), when, { people: kin.people, faces: kin.faces ? kin.people : 0, poses: kin.bodies && !own }).then((got) => {
          if (!got) return;
          kin.lastFaces = kin.faces ? got.faces : null;
          if (kin.bodies && !own) kin.found = BodyTracker.fromPoses(got.poses, { at3d: at3dTurned, hands: seen, previous: kin.found, faces: kin.lastFaces });
        }).catch(() => {});
      }
    } else if (!own) kin.found = [];
    if (kin.recording && kin.found.length) kin.recording.push({ t: performance.timeOrigin + when, bodies: kin.found.map(compactBody) });
    // Its view: the picture (colour, or infrared at night), the depth, the two laid over each
    // other, or side by side (the hands and bodies drawn on the picture's half).
    const shown = kin.view.picture(bitmap, kin.show);
    const onPicture = shown.side ? (hands) => hands.map((h) => ({ ...h, imageLandmarks: h.imageLandmarks.map(onColourHalf) })) : (hands) => hands;
    const drawn = onPicture(latest);
    HandTracker.drawExternalPicture(shown.image, drawn.map((h) => h.imageLandmarks), shown.side);
    drawTags(drawn);
    const ctx = stage.getContext("2d");
    const unit = Math.max(1, stage.width / (shown.side ? 1280 : 640));
    if (kin.found.length) BodyTracker.draw(ctx, kin.found, (p) => HandTracker.toCanvasPoint(shown.side ? onColourHalf(p) : p), unit);
    KinectView.drawSound(ctx, kin.audio, stage.width, stage.height, unit, HandTracker.isMirrored());
    pictures++;
    if (lastBitmap) lastBitmap.close();
    lastBitmap = bitmap;
    return { hands: latest, bodies: kin.found };
  }
  // ---------- a PS4 camera ----------
  // Its frames come from the page showing this tile: the hands are found here on its left lens's
  // picture (or the merged one), each with where it is (from the depth, while it's worked out), and
  // the picture its view makes is drawn with them (on its left half when it's two side by side).
  const ps4 = ps4Id ? { depth: KinectView.create(), hasDepth: false, picture: null } : null;
  async function ps4Frame({ header, jpeg, shown, depth, t }) {
    if (!ps4 || !(jpeg || shown)) return { hands: latest };
    const picture = shown ? await createImageBitmap(new Blob([shown], { type: "image/jpeg" })) : null;
    // The hands' picture: the left lens's own, or (when that isn't sent) the left half of the two
    // side by side, or the picture itself (merged: the left lens's made better).
    const bitmap = jpeg ? await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })) : picture.width >= 2 * header.w ? await createImageBitmap(picture, 0, 0, header.w, header.h) : picture;
    ps4.hasDepth = !!(header.map && depth && depth.byteLength);
    if (ps4.hasDepth) ps4.depth.frame(header, depth);
    const when = Number.isFinite(t) ? t : performance.now();
    await HandTracker.trackExternalImage(bitmap, when, (rawList) => rawList.map((raw) => ({ xyz: ps4.hasDepth ? palmXyz(ps4.depth, raw) : null })));
    if (!error) message.hidden = true;
    const side = !!picture && picture.width / picture.height > 1.8 * (bitmap.width / bitmap.height);
    const drawn = side ? latest.map((h) => ({ ...h, imageLandmarks: h.imageLandmarks.map(onColourHalf) })) : latest;
    HandTracker.drawExternalPicture(picture || bitmap, drawn.map((h) => h.imageLandmarks), side);
    drawTags(drawn);
    pictures++;
    if (lastBitmap) lastBitmap.close();
    if (ps4.picture) ps4.picture.close();
    lastBitmap = bitmap;
    ps4.picture = picture;
    return { hands: latest };
  }
  // A hand's place from a depth map (a Kinect's or a PS4 camera's): its palm's middle (the wrist
  // and the knuckles).
  function palmXyz(view, raw) {
    if (!raw || raw.length < 21) return null;
    const ids = [0, 5, 9, 13, 17];
    const u = ids.reduce((a, i) => a + raw[i].x, 0) / ids.length, v = ids.reduce((a, i) => a + raw[i].y, 0) / ids.length;
    const [x, y] = KinectView.unturn(u, v, HandTracker.getRotation ? HandTracker.getRotation() : 0);
    return view.at3d(x, y);
  }

  // A body as a take keeps it: each joint [x, y, z, u, v, state] (state 2 tracked, 1 inferred, 0 none).
  const STATE = { tracked: 2, inferred: 1, none: 0 };
  const compactBody = (b) => ({
    id: b.id,
    joints: b.joints.map((j) => [j.x, j.y, j.z, j.u, j.v, STATE[j.state] || 0]),
    hands: [b.hands.left, b.hands.right],
    lean: b.lean,
    ...(b.face ? { face: { rotation: b.face.rotation, happy: b.face.happy, eyesClosed: b.face.eyesClosed, mouthOpen: b.face.mouthOpen, mouthMoved: b.face.mouthMoved,
      lookingAway: b.face.lookingAway, engaged: b.face.engaged, box: b.face.box, shapes: b.face.shapes } } : {}),
  });

  // ---------- a webcam's own picture: its size, Black and white, Night vision, its controls, its objects ----------
  // (the user, 2026-11-30, for every USB camera: "set it up with settings like the oaks have")
  const sizeParam = /^(\d{2,5})x(\d{2,5})$/.exec(params.get("size") || "");
  const size = sizeParam ? [Number(sizeParam[1]), Number(sizeParam[2])] : null;
  const SIZES = [[1920, 1080], [1280, 1024], [1280, 960], [1280, 720], [1024, 768], [800, 600], [640, 480], [352, 288], [320, 240]];
  const look = { picture: params.get("picture") === "mono" ? "mono" : "color", night: ["auto", "on"].includes(params.get("night")) ? params.get("night") : "off",
    dark: false, darkFor: 0, lightFor: 0, gain: 1, timer: 0, objects: null };
  const tiny = typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), { width: 40, height: 30 }) : null;
  // How dark its picture is (its mean brightness 0-255) and how grey (its mean colour, 0-1: its own infrared light on
  // makes it grey), from a small copy of the camera's own picture.
  function measure() {
    if (!tiny || !video || video.readyState < 2) return null;
    const c = tiny.getContext("2d", { willReadFrequently: true });
    c.drawImage(video, 0, 0, tiny.width, tiny.height);
    const d = c.getImageData(0, 0, tiny.width, tiny.height).data;
    let y = 0, sat = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], hi = Math.max(r, g, b), lo = Math.min(r, g, b);
      y += 0.299 * r + 0.587 * g + 0.114 * b;
      sat += hi ? (hi - lo) / hi : 0;
    }
    const n = d.length / 4;
    return { y: y / n, sat: sat / n };
  }
  // Its picture's filter now: Night vision's (black and white, brightened to a middle grey, a little more contrast)
  // while it's on, or plain black and white, or none.
  function webcamLook() {
    if (oak || kinect || ps4Id) return;
    clearInterval(look.timer);
    look.timer = 0;
    const apply = () => {
      const m = look.night === "off" ? null : measure();
      if (look.night === "auto") {
        // (dark, or grey with some light: its infrared light on; in after 3 s, out after 5 s of a light colour picture)
        const night = !!m && (m.y < 50 || (m.sat < 0.06 && m.y < 200));
        look.darkFor = night ? look.darkFor + 1 : 0;
        look.lightFor = night || !m ? 0 : look.lightFor + 1;
        if (!look.dark && look.darkFor >= 3) look.dark = true;
        else if (look.dark && look.lightFor >= 5 && m.y > 70 && m.sat > 0.1) look.dark = false;
      } else look.dark = look.night === "on";
      if (look.dark && m) look.gain += (Math.max(1, Math.min(4, 115 / Math.max(m.y, 8))) - look.gain) * 0.5;
      const f = look.dark ? `grayscale(1) brightness(${look.gain.toFixed(2)}) contrast(1.15)` : look.picture === "mono" ? "grayscale(1)" : "";
      if (HandTracker.getPictureFilter() !== f) HandTracker.setPictureFilter(f);
    };
    apply();
    if (look.night !== "off") look.timer = setInterval(apply, 1000);
  }
  const CONTROLS = ["brightness", "contrast", "sharpness", "exposureTime", "colorTemperature"];
  function webcamInfo() {
    const track = !oak && !kinect && !ps4Id && HandTracker.getTrack ? HandTracker.getTrack() : null;
    let caps = {}, set = {};
    try {
      caps = (track && track.getCapabilities && track.getCapabilities()) || {};
      set = (track && track.getSettings && track.getSettings()) || {};
    } catch {
      // (its controls unknown)
    }
    const controls = {};
    for (const k of CONTROLS) {
      const c = caps[k];
      if (c && typeof c.min === "number" && typeof c.max === "number" && c.max > c.min) controls[k] = { min: c.min, max: c.max, step: c.step || 1, value: typeof set[k] === "number" ? set[k] : c.min };
    }
    const both = (modes) => Array.isArray(modes) && modes.includes("manual") && modes.includes("continuous");
    if (both(caps.exposureMode)) controls.exposureAuto = set.exposureMode !== "manual";
    if (both(caps.whiteBalanceMode)) controls.whiteBalanceAuto = set.whiteBalanceMode !== "manual";
    const W = caps.width && caps.width.max, H = caps.height && caps.height.max;
    return { sizes: W && H ? SIZES.filter(([w, h]) => w <= W && h <= H).map(([w, h]) => `${w}x${h}`) : [], controls, width: set.width || 0, height: set.height || 0,
      fps: set.frameRate || 0, night: !!look.dark };
  }
  async function setControls(changes = {}) {
    const track = !oak && !kinect && !ps4Id && HandTracker.getTrack ? HandTracker.getTrack() : null;
    if (!track || !track.applyConstraints) return false;
    const want = {};
    if (typeof changes.exposureAuto === "boolean") want.exposureMode = changes.exposureAuto ? "continuous" : "manual";
    if (typeof changes.whiteBalanceAuto === "boolean") want.whiteBalanceMode = changes.whiteBalanceAuto ? "continuous" : "manual";
    for (const k of CONTROLS) if (typeof changes[k] === "number" && Number.isFinite(changes[k])) want[k] = changes[k];
    if (typeof changes.exposureTime === "number" && !("exposureMode" in want)) want.exposureMode = "manual"; // (a time set: set by hand)
    if (typeof changes.colorTemperature === "number" && !("whiteBalanceMode" in want)) want.whiteBalanceMode = "manual";
    if (!Object.keys(want).length) return true;
    await track.applyConstraints({ advanced: [want] });
    return true;
  }

  async function start() {
    if (kinect) {
      await HandTracker.init({ videoEl: video, canvasEl: stage, overlay: true, mirror: params.get("mirror") !== "0", maxNumHands: 2,
        modelComplexity: params.get("model") === "0" ? 0 : 1, external: "Kinect", trackExternal: true });
      HandTracker.setRotation(Number(params.get("rot")) || 0);
      message.textContent = "Starting the Kinect…";
      HandTracker.onHandLandmarks(({ hands, timestamp }) => {
        latest = hands;
        gestures.update(hands);
        if (RobotMotion.isRecording()) RobotMotion.feed(hands, timestamp);
      });
      startBodies();
      return;
    }
    if (ps4Id) {
      await HandTracker.init({ videoEl: video, canvasEl: stage, overlay: true, mirror: params.get("mirror") !== "0", maxNumHands: 2,
        modelComplexity: params.get("model") === "0" ? 0 : 1, external: "PS4 camera", trackExternal: true });
      HandTracker.setRotation(Number(params.get("rot")) || 0);
      message.textContent = "Starting the PS4 camera…";
      HandTracker.onHandLandmarks(({ hands, timestamp }) => {
        latest = hands;
        gestures.update(hands);
        if (RobotMotion.isRecording()) RobotMotion.feed(hands, timestamp);
      });
      return;
    }
    if (oak) {
      // The camera's helper finds the hands; this page draws and records them.
      await HandTracker.init({ videoEl: video, canvasEl: stage, overlay: true, mirror: params.get("mirror") !== "0", maxNumHands: 2, external: "OAK camera" });
      HandTracker.setRotation(Number(params.get("rot")) || 0);
      message.textContent = "Starting the OAK camera…";
      HandTracker.onHandLandmarks(({ hands, timestamp, noPicture }) => {
        latest = hands;
        gestures.update(hands);
        if (!noPicture) drawTags(hands);
        if (RobotMotion.isRecording()) RobotMotion.feed(hands, timestamp);
      });
      return;
    }
    try {
      await HandTracker.init({
        videoEl: video,
        canvasEl: stage,
        overlay: true,
        mirror: params.get("mirror") !== "0",
        maxNumHands: params.get("hands") === "1" ? 1 : 2,
        modelComplexity: params.get("model") === "0" ? 0 : 1,
        deviceId: (await cameraId()) || null,
        exactCamera: true, // another camera instead would be a copy of one already in a tile
        width: size ? size[0] : 1280,
        height: size ? size[1] : 720,
        frameRate: Number(params.get("fps")) || 0,
      });
      HandTracker.setRotation(Number(params.get("rot")) || 0);
      webcamLook();
      message.hidden = true;
      HandTracker.onHandLandmarks(({ hands, timestamp }) => {
        latest = hands;
        pictures++;
        if (videoOut) videoOut.frame(hands, timestamp);
        gestures.update(hands);
        // Readable text (only when it's on: one text reader per camera would be a lot for a
        // small computer): text in a mirrored picture shown the right way round.
        if (options.readable && !HandTracker.getCamera().crop) ReadableText.process(HandTracker.getFrameImage(), stage, HandTracker.isMirrored(), hands, false);
        drawTags(hands);
        if (RobotMotion.isRecording()) RobotMotion.feed(hands, timestamp);
      });
    } catch (err) {
      error = String((err && err.message) || err);
      message.textContent = `This camera couldn't start: ${error}`;
      throw err;
    }
  }

  const ready = start();
  ready.catch(() => {});

  // ---------- a webcam's own H.264, for remote recording's full screen ----------
  // Made only while a page plays it (the page showing this tile starts and stops it), at the pictures'
  // own size, a keyframe a second (VIDEO_KEY_EVERY), constrained baseline first (what software encoders
  // make), then Main. A picture the encoder isn't ready for is skipped (the next is encoded against the
  // last it took). Its hands go with it, in the camera's own picture's terms (unturned, uncropped), for the
  // page to draw: as an OAK camera's come.
  const VIDEO_CODECS = ["avc1.42e01f", "avc1.4d401f"];
  const VIDEO_KEY_EVERY = 30;
  const VIDEO_KBPS = 2500;
  let videoOut = null;
  function rawHands(hands, zoom = 1) {
    const r = HandTracker.getRotation ? HandTracker.getRotation() : 0;
    const vw = video.videoWidth, vh = video.videoHeight, cam = HandTracker.getCamera();
    // (where the hands were found in its picture, 0-1: its own crop, Square crop's middle square and its zoom's middle
    // part together, as the tracker says; else as before)
    const crop = cam.region || (cam.crop ? cam.crop : cam.square && vw && vh ? (vw > vh ? { x: (1 - vh / vw) / 2, y: 0, w: vh / vw, h: 1 } : { x: 0, y: (1 - vw / vh) / 2, w: 1, h: vw / vh }) : null);
    const m = (1 - 1 / zoom) / 2; // (its video zoomed as the picture is: its middle part, 1/zoom of it)
    return (hands || []).map((h) => ({
      lm: (h.imageLandmarks || []).map((p) => {
        let [x, y] = KinectView.unturn(p.x, p.y, r);
        if (crop) [x, y] = [crop.x + x * crop.w, crop.y + y * crop.h];
        if (zoom > 1) [x, y] = [(x - m) * zoom, (y - m) * zoom];
        return [Math.round(x * 10000) / 10000, Math.round(y * 10000) / 10000];
      }),
      label: h.handedness === "Left" || h.handedness === "Right" ? h.handedness : "",
    }));
  }
  async function startVideo(onChunk) {
    if (videoOut) {
      videoOut.onChunk = onChunk;
      return true;
    }
    if (oak || kin || ps4 || error || typeof VideoEncoder !== "function" || typeof VideoFrame !== "function") return false;
    const w = video.videoWidth & ~1, h = video.videoHeight & ~1;
    if (!w || !h) return false;
    let config = null;
    for (const codec of VIDEO_CODECS) {
      const c = { codec, width: w, height: h, bitrate: VIDEO_KBPS * 1000, framerate: 30, latencyMode: "realtime", avc: { format: "annexb" } };
      const ok = await VideoEncoder.isConfigSupported(c).then((x) => !!(x && x.supported), () => false);
      if (ok) {
        config = c;
        break;
      }
    }
    if (!config || videoOut) return !!videoOut;
    const out = { onChunk, hands: new Map(), count: 0, w, h };
    out.encoder = new VideoEncoder({
      output: (chunk) => {
        if (videoOut !== out) return;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const hands = out.hands.get(chunk.timestamp) || [];
        out.hands.delete(chunk.timestamp);
        out.onChunk({ u: chunk.timestamp / 1000, key: chunk.type === "key", data, hands });
      },
      error: () => stopVideo(),
    });
    try {
      out.encoder.configure(config);
    } catch {
      return false;
    }
    out.frame = (hands, timestamp) => {
      if (videoOut !== out || out.encoder.state !== "configured" || video.readyState < 2) return;
      if ((video.videoWidth & ~1) !== out.w || (video.videoHeight & ~1) !== out.h) return stopVideo(); // (its size changed: started again when next asked)
      if (out.encoder.encodeQueueSize > 2) return; // (the encoder busy: this one skipped)
      const u = performance.timeOrigin + (Number.isFinite(timestamp) ? timestamp : performance.now());
      // (zoomed as its picture is, where that's its middle part cut out here: the same part, at its whole size)
      const cam = HandTracker.getCamera(), zoom = cam.zoom > 1 && !cam.zoomOwn ? cam.zoom : 1;
      let from = video;
      if (zoom > 1 && typeof OffscreenCanvas === "function") {
        if (!out.canvas) {
          out.canvas = new OffscreenCanvas(out.w, out.h);
          out.g = out.canvas.getContext("2d");
        }
        const sw = video.videoWidth / zoom, sh = video.videoHeight / zoom;
        out.g.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, out.w, out.h);
        from = out.canvas;
      }
      let frame;
      try {
        frame = new VideoFrame(from, { timestamp: Math.round(u * 1000) });
      } catch {
        return;
      }
      out.hands.set(frame.timestamp, HandTracker.isTracking() ? rawHands(hands, from === video ? 1 : zoom) : []);
      if (out.hands.size > 60) out.hands.delete(out.hands.keys().next().value);
      try {
        out.encoder.encode(frame, { keyFrame: out.count++ % VIDEO_KEY_EVERY === 0 });
      } catch {
        stopVideo();
      }
      frame.close();
    };
    videoOut = out;
    return true;
  }
  function stopVideo() {
    const out = videoOut;
    videoOut = null;
    if (out && out.encoder.state !== "closed") {
      try {
        out.encoder.close();
      } catch {
        // (closed already)
      }
    }
  }

  global.Tile = {
    ready,
    name: params.get("name") || "Camera",
    hands: () => latest,
    objects: () => objects || look.objects, // (an OAK camera's, or a webcam's found by its Find objects)
    status: () => {
      const cam = error ? { width: 0, height: 0 } : HandTracker.getCamera();
      return { fps: error ? 0 : HandTracker.getFPS(), width: cam.width, height: cam.height, hands: latest.map((h) => h.handedness), recording: RobotMotion.isRecording(), error, pictures, tracking: HandTracker.isTracking(),
        ...(kin ? { bodies: kin.found.length, bodyError: kin.tracker ? kin.tracker.error() : "" } : {}) };
    },
    oakHands: (w, h, results, t) => {
      if (!oak) return null;
      objects = results && Array.isArray(results.objects) ? results.objects : null;
      oakSize = { w, h };
      HandTracker.pushExternalHands(w, h, results, t);
      if (!error) message.hidden = true;
      return latest;
    },
    oakPicture: async (jpeg, hands) => {
      if (!oak || !jpeg) return;
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      const side = !!oakSize && bitmap.width / bitmap.height > 1.8 * (oakSize.w / oakSize.h);
      const shown = side ? (hands || []).map((h) => ({ ...h, imageLandmarks: h.imageLandmarks.map(onColourHalf) })) : hands || [];
      HandTracker.drawExternalPicture(bitmap, shown.map((h) => h.imageLandmarks), side);
      drawTags(shown, side && objects ? objects.map(boxOnColourHalf) : objects);
      pictures++;
      if (lastBitmap) lastBitmap.close();
      lastBitmap = bitmap;
    },
    kinectFrame: (f) => kinectFrame(f),
    bodies: () => (kin ? kin.found : []),
    kinectOptions: (o = {}) => {
      if (!kin) return;
      if (["color", "depth", "blend", "side"].includes(o.view)) kin.show = o.view;
      if (Number.isInteger(o.people) && o.people >= 1 && o.people <= 6) kin.people = o.people;
      if (o.model === 0 || o.model === 1) HandTracker.setModelComplexity(o.model);
      if (o.hands === 1 || o.hands === 2) HandTracker.setMaxHands(o.hands);
      if (typeof o.faces === "boolean") kin.faces = o.faces;
      if (typeof o.bodies === "boolean") kin.bodies = o.bodies;
      if (!kin.bodies && !kin.faces) {
        if (kin.tracker) kin.tracker.close();
        kin.tracker = null;
        kin.found = [];
      }
      if (!kin.bodies) kin.found = [];
    },
    kinectStatus: (s) => {
      if (s.status === "error" || (s.status === "stopped" && s.code)) {
        error = s.message || `The Kinect stopped${s.detail ? `: ${s.detail}` : "."}`;
        message.hidden = false;
        message.textContent = error;
      } else if (s.status === "starting") {
        error = "";
        message.hidden = false;
        message.textContent = s.message || "Starting the Kinect…";
      } else if (s.status === "running") {
        error = "";
      }
    },
    ps4Frame: (f) => ps4Frame(f),
    startVideo: (onChunk) => startVideo(onChunk),
    stopVideo: () => stopVideo(),
    video: () => !!videoOut,
    _rawHands: (hands, zoom) => rawHands(hands, zoom), // (for the checks: hands as its video carries them)
    viewZoom: () => viewZoom,
    ps4Status: (s) => {
      if (s.status === "error" || (s.status === "stopped" && s.code)) {
        error = s.message || `The PS4 camera stopped${s.detail ? `: ${s.detail}` : "."}`;
        message.hidden = false;
        message.textContent = error;
      } else if (s.status === "starting") {
        error = "";
        message.hidden = false;
        message.textContent = s.message || "Starting the PS4 camera…";
      } else if (s.status === "running") {
        error = "";
      }
    },
    ps4Options: (o = {}) => {
      if (!ps4) return;
      if (o.model === 0 || o.model === 1) HandTracker.setModelComplexity(o.model);
      if (o.hands === 1 || o.hands === 2) HandTracker.setMaxHands(o.hands);
    },
    oakStatus: (s) => {
      if (s.status === "error" || (s.status === "stopped" && s.code)) {
        error = s.message || `The OAK camera stopped${s.detail ? `: ${s.detail}` : "."}`;
        message.hidden = false;
        message.textContent = error;
      } else if (s.status === "starting") {
        // Started (again): the last error is gone until the camera says otherwise.
        error = "";
        message.hidden = false;
        message.textContent = s.message || "Starting the OAK camera…";
      } else if (s.status === "running") {
        error = "";
      }
    },
    setOptions: (o = {}) => {
      if (o.display) options.display = { ...o.display };
      if (o.overlay !== undefined) options.overlay = !!o.overlay;
      if (o.readable !== undefined) options.readable = !!o.readable && !oak && !kinect && !ps4Id;
      HandTracker.setOverlay(options.overlay && options.display.skeleton !== false);
      if (!oak) {
        if (o.square !== undefined) HandTracker.setSquareCrop(!!o.square);
        if (o.gloves !== undefined) HandTracker.setGloves(!!o.gloves);
        if (o.far) {
          options.far = !!o.far.enabled;
          HandTracker.setFarMode({ enabled: !!o.far.enabled, focus: o.far.focus || "both", raisedOnly: o.far.raisedOnly !== false });
        }
      }
      if (o.paused !== undefined && !!o.paused !== HandTracker.isPaused()) HandTracker.setPaused(!!o.paused);
      if (o.tracking !== undefined) HandTracker.setTracking(!!o.tracking);
    },
    options: () => ({ ...options, display: { ...options.display }, square: !oak && HandTracker.isSquareCrop(), gloves: !oak && HandTracker.getGloves(), farMode: HandTracker.getFarMode(), paused: HandTracker.isPaused(), tracking: HandTracker.isTracking() }),
    // The timing check (timing-check.js): a webcam's pictures measured as they come, from
    // timing(true) until timing(false) -> [{ t (ms since 1970), cells }]. (An OAK camera's are
    // measured by the page showing the tile; timing(true) is then false.)
    timing: (on) => (on ? startTiming() : stopTiming()),
    setView: ({ rotation, mirror } = {}) => {
      if (rotation !== undefined) HandTracker.setRotation(rotation);
      if (mirror !== undefined) HandTracker.setMirror(!!mirror);
    },
    webcam: ({ picture, night, zoom } = {}) => {
      if (Number.isFinite(zoom) && !oak && !kinect && !ps4Id) HandTracker.setZoom(zoom / 100);
      if (picture === "color" || picture === "mono") look.picture = picture;
      if (["auto", "on", "off"].includes(night)) look.night = night;
      look.darkFor = look.lightFor = 0;
      webcamLook();
    },
    webcamInfo: () => webcamInfo(),
    setControls: (changes) => setControls(changes),
    setObjects: (list) => {
      if (oak) return;
      look.objects = Array.isArray(list) ? list : null;
    },
    startRecording: () => {
      if (kin) kin.recording = [];
      return RobotMotion.start();
    },
    stopRecording: () => {
      const data = RobotMotion.stop();
      // A Kinect's bodies, each frame's time in ms since 1970 (multi-camera.js puts them on the take's clock).
      if (kin) {
        if (kin.recording && kin.recording.length) {
          data.bodyFrames = kin.recording;
          data.bodyJoints = BodyTracker.JOINTS;
          if (BodyTracker.shapes().length) data.faceShapes = BodyTracker.shapes();
        }
        kin.recording = null;
      }
      // RobotMotion's clock is this page's (performance.now); in ms since 1970 the cameras line up.
      data.clock_origin_ms = data.time_origin_s === null || data.time_origin_s === undefined ? null : performance.timeOrigin + data.time_origin_s * 1000;
      return data;
    },
  };
})(window);
