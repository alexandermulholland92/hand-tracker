/**
 * plant-namer-page.js — Plant & Fungus Namer's page (plant-namer.html; the user, 2026-12-23: a page of the website's own,
 * at the top with the others, and an app of its own on every device; the plant namer's card left Hand Tracker for it):
 * the camera, a photo or a video in a tall window, the plant or fungus in its middle named over it (plant-namer.js does
 * the naming, plant-namer-ui.js its look). A tap or click on the window opens it full screen, and there a tap names that
 * spot; ✕, Back or Escape goes back to the window, whose own ✕ closes the photo or lets the camera go.
 *
 *   A phone or tablet: its back camera first (what plants are looked at with), a button for the front one. A computer:
 *   its webcams, one picked is remembered. The camera's only open while its picture shows: let go while the page is out
 *   of sight, and opened again as it comes back.
 *   A photo or a video: opened, dropped on the page or pasted. A video plays round and round, with a pause and a slider.
 *   Several photos of the same plant (the user, the same day: "Several photos of a plant"): "＋ Another photo", or with the
 *   camera or a video "＋ Keep this view"; up to MOST kept beside what's shown, small over the names, and named together
 *   with it. Another camera, photo or video opened, or the window closed: another plant.
 *   Where you are (the user, the same day: "Choose where you are"): a menu under the window (plant-namer.js's places).
 *
 * PlantsPage.selfTest() is the app's own check (the iPhone build runs it: window.__htSelfTest).
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const remember = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  // (what's remembered on this device: the webcam picked, the phone's side, whether the camera was open last, and the
  // model it already has)
  const KEEP = { camera: "plants.camera", facing: "plants.facing", last: "plants.last", model: "plants.model" };

  // Plant & Fungus Namer, the app of its own (plant-fungus-namer.js marked the tab): no tracker to go back to.
  let ownApp = false;
  try {
    ownApp = sessionStorage.getItem("hand-tracker:app") === "plants";
  } catch {}
  // In Hand Tracker's phone app this page replaces the tracker's screen (app.js opens it in place): a way back.
  const cap = window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  if (native && !ownApp) {
    document.querySelector("header").prepend(Object.assign(document.createElement("a"), { href: "index.html", textContent: "← Back to tracker", className: "back-link" }));
  }
  const handheld = native || matchMedia("(pointer: coarse)").matches;
  const APP = ownApp ? "Plant & Fungus Namer" : "Hand Tracker";
  const MODEL = (window.SentryModels && SentryModels.MODELS.plants) || { name: "", size: 0 };

  const view = $("plantView"), video = $("plantVideo"), photo = $("plantPhoto"), start = $("plantStart"), said = $("plantSaid");
  const pick = $("plantCameraPick"), cameras = $("plantCameras"), row = $("plantVideoRow"), seek = $("plantSeek"), pauseBtn = $("plantPause");
  const FIRST = handheld ? "Point the camera at a plant or a mushroom, or open a photo of one." : "Hold a plant or a mushroom up to the camera, or open a photo of one. You can drop a photo here too.";

  let mode = null; // what the window shows: "camera", "photo", "video" or nothing yet
  let overlay = null, stream = null, fileUrl = null;
  let cameraOn = false; // (the camera is wanted: opened again when the page comes back into sight)
  let facing = recall(KEEP.facing) === "user" ? "user" : "environment"; // a phone's side asked for
  let turn = 0; // (a camera, photo or video asked for later wins)
  let full = false;
  let still = null; // a paused video's middle, already named: { at, result }
  let spotShown = null; // the spot it looked at last (null: the middle)

  function say(text, error = false) {
    said.textContent = text;
    said.classList.toggle("error", error);
  }

  // ---------- the window: what it shows, and the namer over it ----------
  const picture = () => (mode === "photo" ? photo : video);

  async function nameIt(spot, tap, again = false) {
    const el = picture();
    spotShown = spot;
    const paused = mode === "video" && video.paused;
    if (paused && !tap && still && still.at === video.currentTime) return still.result; // (the same picture)
    const at = video.currentTime;
    // (the ones kept that the namer hasn't yet, and what's shown, asked for at once: what's shown is looked at now)
    const telling = kept.filter((look) => !look.told).map((look) => PlantNamer.name(look.picture, { keep: look.name }).then((r) => (look.told = !!r.answer), () => {}));
    const result = await PlantNamer.name(el, { spot, mirrored: mirrored(), tap, together: kept.map((look) => look.name) });
    await Promise.all(telling);
    if (result && result.answer) {
      remember(KEEP.model, MODEL.name);
      if (result.photos <= kept.length && !again) { // (a namer started afresh hasn't the ones kept: told again)
        for (const look of kept) look.told = false;
        return nameIt(spot, tap, true);
      }
      if (result.photos > 1) result.together = `${result.photos} ${mode === "photo" ? "photos" : "views"} together`;
      still = paused && !spot ? { at, result } : null;
    }
    return result;
  }

  // ---------- several photos of the same plant ----------
  // Each kept as what the namer looked at there (a small canvas, shown in the strip over the names).
  const MOST = 5; // (beside what's shown)
  let kept = []; // [{ name, picture, told }] (told: the namer has it)
  let looks = 0;
  const strip = Object.assign(document.createElement("div"), { className: "pn-strip" });
  const mirrored = () => picture() === video && video.classList.contains("mirrored");

  function button(cls, title, onClick, ...inside) {
    const b = Object.assign(document.createElement("button"), { type: "button", className: cls, title });
    b.append(...inside);
    b.addEventListener("click", onClick);
    return b;
  }
  function showStrip(why = "") {
    const photos = mode === "photo";
    strip.replaceChildren(
      ...kept.map((look, i) => {
        const b = button("pn-thumb", `Leave this ${photos ? "photo" : "view"} out`, () => leaveOut(look), look.picture, Object.assign(document.createElement("span"), { textContent: "✕" }));
        b.setAttribute("aria-label", `Leave ${photos ? "photo" : "view"} ${i + 1} out`);
        return b;
      }),
      ...(kept.length >= MOST ? []
        : photos ? [button("pn-more", "Another photo of the same plant, say its leaf or its flower: they're named together, and that's right more often", () => choose(true), "＋ Another photo")]
          : [button("pn-more", "Keep what it looks at now, then show it another part of the same plant, say its flower: they're named together, and that's right more often", keepView, "＋ Keep this view")]),
      ...(why ? [Object.assign(document.createElement("span"), { className: "pn-said", textContent: why })] : []),
    );
  }
  function keep(image, spot, flipped = false) {
    const look = PlantNamer.cut(image, { spot, mirrored: flipped });
    if (!look || kept.length >= MOST) return;
    look.classList.toggle("mirrored", flipped);
    kept.push({ name: `look-${++looks}`, picture: look, told: false });
  }
  // The camera's or a video's view now, kept; then on to the next one.
  function keepView() {
    if (mode !== "camera" && mode !== "video") return;
    keep(video, spotShown, mirrored());
    still = null;
    showStrip();
    overlay.setLive(true);
  }
  function leaveOut(look) {
    kept = kept.filter((l) => l !== look);
    PlantNamer.forget([look.name]);
    still = null;
    showStrip();
    if (overlay) overlay.nameNow(spotShown);
  }
  function anotherPlant() {
    PlantNamer.forget(kept.map((look) => look.name));
    kept = [];
    spotShown = null;
  }
  // More photos of the same plant: the one shown is kept, and the last of these is shown.
  async function addPhotos(files) {
    if (mode !== "photo") return;
    const mine = turn;
    const opened = [];
    let why = "";
    for (const file of files.slice(0, MOST - kept.length)) {
      const url = URL.createObjectURL(file), image = new Image();
      image.src = url;
      if (await image.decode().then(() => true, () => false)) opened.push({ url, image });
      else {
        URL.revokeObjectURL(url);
        why = cantOpen(file, false);
      }
    }
    const last = opened.pop();
    if (mine !== turn || !last) {
      for (const o of [...opened, ...(last ? [last] : [])]) URL.revokeObjectURL(o.url);
      if (mine === turn) showStrip(why);
      return;
    }
    keep(photo, spotShown);
    for (const o of opened) {
      keep(o.image, null);
      URL.revokeObjectURL(o.url);
    }
    dropFile();
    fileUrl = last.url;
    photo.src = last.url;
    await photo.decode().catch(() => {});
    if (mine !== turn) return;
    present("photo");
    showStrip(why);
  }

  function present(next) {
    if (overlay) {
      const was = overlay;
      overlay = null;
      was.close();
    }
    mode = next;
    still = spotShown = null;
    start.hidden = !!mode;
    $("plantTools").hidden = !mode;
    $("plantCamera").hidden = mode === "camera";
    video.hidden = mode !== "camera" && mode !== "video";
    photo.hidden = mode !== "photo";
    row.hidden = mode !== "video";
    if (mode !== "camera") {
      video.classList.remove("mirrored");
      pick.hidden = true;
    }
    if (!mode) return closeFull();
    showStrip();
    overlay = PlantNamerUI.open(view, {
      strip,
      target: picture,
      name: nameIt,
      live: mode !== "photo",
      canLive: mode !== "photo",
      note: '<span class="when-window">' + (handheld ? "Tap" : "Click") + ' the picture for full screen.</span><span class="when-full">' + (handheld ? "Tap" : "Click") + " anything in the picture to name it.</span>",
      buttons: [
        { label: "⛶ Full screen", title: "Full screen: there, anything you click or tap in the picture is named", cls: "pn-fullscreen", first: true, onClick: openFull },
        ...(mode === "camera" && handheld ? [{ label: "", title: "The phone's other camera", cls: "pn-side", onClick: otherSide }] : []),
      ],
      onTap: () => !full && (openFull(), true),
      closing: () => full && (closeFull(), true),
      onClose: () => {
        if (!overlay) return; // (another picture's coming)
        overlay = null;
        clear();
      },
    });
    showSide();
  }

  // Nothing in the window: the camera let go, the photo or video closed.
  function clear(text = FIRST, error = false) {
    turn++;
    cameraOn = false;
    anotherPlant();
    if (!error) remember(KEEP.last, null);
    dropCamera();
    dropFile();
    present(null);
    say(text, error);
  }

  // ---------- full screen ----------
  let asked = Promise.resolve(); // (the phone's own full screen, or the browser's: on its way)
  function openFull() {
    if (full || !mode) return;
    full = true;
    document.documentElement.classList.add("plant-full");
    try {
      history.pushState({ plantFull: true }, ""); // (a phone's Back goes back to the window, not out of the page)
    } catch {}
    if (ScreenModes.canFull()) asked = ScreenModes.setFull(true).catch(() => {}); // (the phone's own, or the browser's; else the page's)
  }
  function closeFull(fromHistory = false) {
    if (!full) return;
    full = false;
    document.documentElement.classList.remove("plant-full");
    asked.then(() => !full && ScreenModes.isFull() && ScreenModes.setFull(false)).catch(() => {}); // (once it's there: closed as it opened, it would stay)
    if (!fromHistory && history.state && history.state.plantFull) history.back();
  }
  window.addEventListener("popstate", () => closeFull(true));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeFull();
  });
  let browserFull = false;
  document.addEventListener("fullscreenchange", () => {
    if (browserFull && !document.fullscreenElement) closeFull(); // (Escape there leaves the browser's own first)
    browserFull = !!document.fullscreenElement;
  });

  // ---------- in XR glasses (glasses-view.js): the picture, what it says drawn on it ----------
  if (window.GlassesView) {
    GlassesView.button($("plantGlasses"), () => mode && {
      title: "The plant namer", picture, mirrored,
      over: (g, w, h) => overlay && PlantNamerUI.draw(g, w, h, overlay.last()),
      extra: [{ label: () => pauseBtn.textContent, key: "p", show: () => mode === "video", run: () => pauseBtn.click() }],
    });
  }

  // ---------- the camera ----------
  function dropCamera() {
    if (stream) for (const t of stream.getTracks()) (t.onended = null), t.stop();
    stream = null;
    if (video.srcObject) video.srcObject = null;
  }
  // Which way it points: the phone says, or its name does ("camera2 0, facing back"; XR glasses' looks where you do).
  function sideOf(track) {
    if (window.Glasses && Glasses.isCamera(track.label)) return "environment";
    const said = track.getSettings().facingMode;
    if (said === "user" || said === "environment") return said;
    if (/\b(back|rear|environment|world)\b/i.test(track.label)) return "environment";
    if (/\b(front|user|selfie|facetime)\b/i.test(track.label)) return "user";
    return null;
  }
  function showSide() {
    const b = overlay && overlay.element.querySelector(".pn-side");
    if (b) b.textContent = facing === "environment" ? "Front camera" : "Back camera";
  }
  function otherSide() {
    facing = facing === "environment" ? "user" : "environment";
    remember(KEEP.facing, facing);
    openCamera();
  }
  function cameraSays(err) {
    if (err && err.say) return err.say;
    const name = err && err.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      if (native && cap.getPlatform() === "ios") return `The camera isn't allowed. Open Settings › ${APP}, turn on Camera, then come back.`;
      if (native) return `The camera isn't allowed. Open Android Settings › Apps › ${APP} › Permissions, allow the camera, then come back.`;
      if (!window.desktop) return "The camera isn't allowed on this page. Allow it by the address at the top, then try again.";
      return /Macintosh/.test(navigator.userAgent)
        ? `The camera is blocked. Open System Settings › Privacy & Security › Camera, turn on ${APP}, then open it again.`
        : "The camera is blocked. In Windows, open Settings › Privacy › Camera, turn on camera access for desktop apps, then try again.";
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found. You can still open a photo or a video.";
    if (name === "NotReadableError") return "Another app is using the camera. Close it there, then try again.";
    return `The camera didn't open: ${(err && err.message) || err}`;
  }

  // The video's first picture is drawn (what's named before that is black).
  const firstPicture = () => new Promise((done) => {
    const late = setTimeout(done, video.requestVideoFrameCallback ? 1500 : 200);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => (clearTimeout(late), done()));
  });

  async function openCamera() {
    const mine = ++turn;
    cameraOn = true;
    dropCamera();
    dropFile();
    if (mode !== "camera") {
      anotherPlant();
      present(null);
      say("Opening the camera…");
    }
    const picked = handheld ? null : recall(KEEP.camera);
    const want = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (handheld) want.facingMode = { ideal: facing };
    else if (picked) want.deviceId = { exact: picked };
    const ask = () => navigator.mediaDevices.getUserMedia({ video: want, audio: false });
    let got;
    try {
      if (!navigator.mediaDevices) throw Object.assign(new Error("no camera"), { name: "NotFoundError" });
      got = await ask().catch((err) => {
        if (!want.deviceId || (err.name !== "OverconstrainedError" && err.name !== "NotFoundError")) throw err;
        delete want.deviceId; // (the one picked isn't plugged in now: another, this time)
        return ask();
      });
    } catch (err) {
      if (mine === turn) clear(cameraSays(err), true);
      return;
    }
    if (mine !== turn) return got.getTracks().forEach((t) => t.stop());
    stream = got;
    const track = stream.getVideoTracks()[0];
    track.onended = () => {
      if (stream === got && !document.hidden) clear("The camera stopped. Is it still plugged in?", true);
    };
    video.removeAttribute("src");
    video.srcObject = stream;
    video.hidden = false;
    await Promise.all([video.play().catch(() => {}), firstPicture()]);
    if (mine !== turn) return;
    remember(KEEP.last, "camera");
    // (a camera that faces you is shown as a mirror is, so what you hold moves the way you move it)
    const side = sideOf(track) || (handheld ? facing : null);
    if (mode !== "camera") present("camera");
    video.classList.toggle("mirrored", side !== "environment");
    showSide();
    listCameras();
  }

  async function listCameras() {
    if (handheld || !navigator.mediaDevices || !stream) return;
    const now = stream.getVideoTracks()[0].getSettings().deviceId;
    const found = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === "videoinput" && d.deviceId);
    cameras.replaceChildren(...found.map((d, i) => new Option((window.Glasses && Glasses.cameraName(d.label)) || d.label || `Camera ${i + 1}`, d.deviceId, false, d.deviceId === now)));
    pick.hidden = mode !== "camera" || found.length < 2;
  }
  cameras.addEventListener("change", () => {
    remember(KEEP.camera, cameras.value);
    openCamera();
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener("devicechange", listCameras);

  document.addEventListener("visibilitychange", () => {
    if (!cameraOn) return;
    if (document.hidden) {
      turn++;
      dropCamera();
    } else if (!stream) openCamera();
  });

  // ---------- a photo or a video ----------
  function dropFile() {
    photo.onload = photo.onerror = video.onloadeddata = video.onerror = null;
    if (!fileUrl) return;
    photo.removeAttribute("src");
    if (video.hasAttribute("src")) {
      video.removeAttribute("src");
      video.load();
    }
    URL.revokeObjectURL(fileUrl);
    fileUrl = null;
  }

  const cantOpen = (file, clip) => (/hei[cf]/i.test(`${file.type} ${file.name}`) ? "This device can't open that kind of photo (HEIC). Save it as a JPEG first." : `That ${clip ? "video" : "photo"} couldn't be opened here.`);
  function openFile(file) {
    if (!file) return;
    clear("Opening it…");
    const mine = turn;
    const clip = /^video\//.test(file.type) || (!file.type && /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i.test(file.name || ""));
    fileUrl = URL.createObjectURL(file);
    const failed = () => {
      if (mine !== turn) return;
      clear(cantOpen(file, clip), true);
    };
    const el = clip ? video : photo;
    el[clip ? "onloadeddata" : "onload"] = async () => {
      el.onload = el.onloadeddata = null;
      if (mine !== turn) return;
      if (clip && !video.videoWidth) return failed(); // (only its sound plays here)
      if (clip) {
        video.hidden = false;
        await Promise.all([video.play().catch(() => {}), firstPicture()]);
        if (mine !== turn) return;
      }
      present(clip ? "video" : "photo");
      showVideo();
    };
    el.onerror = failed;
    if (clip) video.loop = true;
    el.src = fileUrl;
    if (clip) video.load(); // (an iPhone reads only a video's length, and never its pictures, until it's told to load or play)
  }

  const clock = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "–");
  function showVideo() {
    if (mode !== "video") return;
    pauseBtn.textContent = video.paused ? "▶ Play" : "❚❚ Pause";
    $("plantTime").textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
    seek.disabled = !Number.isFinite(video.duration);
    if (!seek.disabled && document.activeElement !== seek) seek.value = String(Math.round((video.currentTime / (video.duration || 1)) * 1000));
  }
  for (const e of ["play", "pause", "timeupdate", "durationchange", "seeked"]) video.addEventListener(e, showVideo);
  pauseBtn.addEventListener("click", () => (video.paused ? video.play().catch(() => {}) : video.pause()));
  seek.addEventListener("input", () => {
    if (Number.isFinite(video.duration)) video.currentTime = (Number(seek.value) / 1000) * video.duration;
  });
  seek.addEventListener("change", () => seek.blur());

  // The device's own picker: a photo or a video, or (same) more photos of the same plant.
  const input = $("plantFile");
  let same = false;
  function choose(more = false) {
    same = input.multiple = more;
    input.accept = more ? "image/*" : "image/*,video/*";
    input.click();
  }
  input.addEventListener("change", () => {
    const files = [...(input.files || [])];
    input.value = "";
    if (same) addPhotos(files);
    else openFile(files[0]);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-plant]");
    if (!b) return;
    if (b.dataset.plant === "camera") openCamera();
    else choose();
  });
  // Dropped on the page, or pasted.
  const dropped = (data) => [...((data && data.files) || [])].find((f) => /^(image|video)\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|avif|hei[cf]|mp4|m4v|mov|webm|mkv|avi)$/i.test(f.name));
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    document.body.classList.add("dragging");
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) document.body.classList.remove("dragging");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    document.body.classList.remove("dragging");
    openFile(dropped(e.dataTransfer));
  });
  window.addEventListener("paste", (e) => openFile(dropped(e.clipboardData)));

  // ---------- where you are ----------
  const where = $("plantPlace");
  where.replaceChildren(...PlantNamer.PLACES.map((id) => new Option(PlantNamerUI.PLACES[id].name, id)));
  function showPlace() {
    const id = PlantNamer.place(), p = PlantNamerUI.PLACES[id];
    where.value = id;
    $("plantWhere").textContent = p.said;
    $("plantFirst").textContent = p.first;
    $("plantFive").textContent = p.five;
    still = null;
    if (overlay) overlay.nameNow(spotShown); // (what's shown, weighed for there)
  }
  where.addEventListener("change", () => PlantNamer.setPlace(where.value));
  PlantNamer.onPlace(showPlace);
  showPlace();

  // ---------- as the page opens ----------
  say(FIRST);
  if (MODEL.size) $("plantSize").textContent = `What it names them with (${Math.round(MODEL.size / 1e6)} MB) is downloaded once, the first time.`;
  if (MODEL.name && recall(KEEP.model) === MODEL.name) PlantNamer.prepare(); // (it's here already: ready by the time it's wanted)
  // The camera again, if it was open last (and may be opened without asking: not a question as the page opens).
  (async () => {
    if (recall(KEEP.last) !== "camera") return;
    if (!native) {
      const p = await navigator.permissions.query({ name: "camera" }).catch(() => null);
      if (!p || p.state !== "granted") return;
    }
    if (!mode && !cameraOn && !turn) openCamera();
  })();

  // ---------- the app's own check ----------
  // A picture drawn here, opened as a photo; the window tapped (full screen, and back); its middle named with the model,
  // downloaded as the app does (a download that can't be had there is said, and isn't the app's fault).
  async function selfTest() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true;
      return !!fn();
    };
    const out = { ownApp, back: !!document.querySelector("a.back-link"), title: document.title };
    try {
      const c = Object.assign(document.createElement("canvas"), { width: 300, height: 400 });
      const g = c.getContext("2d");
      g.fillStyle = "#2b5d2b";
      g.fillRect(0, 0, 300, 400);
      g.fillStyle = "#e8d44d";
      for (let i = 0; i < 12; i++) {
        g.beginPath();
        g.ellipse(150 + 60 * Math.cos((i * Math.PI) / 6), 200 + 60 * Math.sin((i * Math.PI) / 6), 34, 13, (i * Math.PI) / 6, 0, 7);
        g.fill();
      }
      openFile(new File([await new Promise((r) => c.toBlob(r, "image/png"))], "self-test.png", { type: "image/png" }));
      out.opened = await until(() => mode === "photo" && !!overlay, 10000);
      const tall = $("plantBox").getBoundingClientRect();
      out.tall = Math.round((100 * tall.height) / innerHeight);
      photo.parentElement.querySelector(".pn-overlay").click();
      const box = $("plantBox").getBoundingClientRect();
      out.full = full && Math.round(box.width) === innerWidth && Math.round(box.height) >= innerHeight - 1;
      overlay.element.querySelector(".pn-close").click();
      out.window = !full && mode === "photo";
      await PlantNamer.prepare(true);
      const s = PlantNamer.state();
      out.model = s.state === "ready" ? "ready" : s.error;
      if (s.state === "ready") {
        const r = await PlantNamer.name(photo, { tap: true });
        out.guesses = (r.guesses || []).length;
        out.shares = (r.guesses || []).every((x) => x.share >= 0 && x.share <= 1);
        // Another photo of it, named with the first; and as if in California (its weights are in the app, not downloaded).
        const was = PlantNamer.place();
        await addPhotos([new File([await new Promise((r) => c.toBlob(r, "image/jpeg"))], "self-test-2.jpg", { type: "image/jpeg" })]);
        out.two = await until(() => /2 photos together/.test(strip.nextSibling.textContent), 20000);
        await PlantNamer.setPlace("california", false);
        out.place = (await PlantNamer.name(photo, { tap: true })).place;
        await PlantNamer.setPlace(was, false);
      }
      clear();
      const named = out.guesses === 5 && out.shares && out.two && out.place === "california";
      const notHad = s.state !== "ready" && /download|network|host|connection|offline|timed out/i.test(s.error);
      out.ok = ownApp && !out.back && out.opened && out.tall > 60 && out.full && out.window && (named || notHad);
    } catch (err) {
      out.ok = false;
      out.error = String((err && err.stack) || err);
    }
    return out;
  }
  if (window.__htSelfTest && ownApp) selfTest().then((out) => console.log("HT-SELFTEST " + JSON.stringify(out)));

  window.PlantsPage = { openFile, addPhotos, openCamera, keepView, openFull, closeFull, clear: () => clear(), selfTest, ownApp, state: () => ({ mode, full, facing, camera: !!stream, kept: kept.length }) };
})();
