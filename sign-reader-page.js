/**
 * sign-reader-page.js — Sign Reader's page (sign-reader.html; the user, 2026-12-25: "make it it's own page like the other
 * apps"; an app of its own as well): the camera or a video in a tall window, and what's signed in it as captions over
 * its lower edge, as it's signed: the words it's sure of white, the newest ones grey (they may still change), then the
 * whole of it as an English sentence once the hands go down (sign-reader.js does the reading). A tap or click on the
 * window opens it full screen; ✕, Back or Escape goes back to the window, whose own ✕ closes the camera or the video.
 *
 *   A phone or tablet: the side picked last, its back camera at first (somebody else signs, you read), a button for the
 *   front one. A computer: its webcams, one picked is remembered. The camera's only open while its picture shows: let go
 *   while the page is out of sight, and opened again as it comes back.
 *   A video: opened, dropped on the page or pasted; played at its own speed, or slower on a device that can't keep up.
 *   What was signed so far: a list under the window, with Copy and Clear; gone when the page is closed.
 *   Teach it a sign: typed, then recorded three times; kept on this device.
 *
 * SignsPage.selfTest() is the app's own check (the iPhone build runs it: window.__htSelfTest).
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const remember = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  // (what's remembered on this device: the webcam picked, the phone's side, whether the camera was open last, what it
  // looks for, and the models it already has)
  const KEEP = { camera: "signs.camera", facing: "signs.facing", last: "signs.last", mode: "signs.mode", model: "signs.model" };

  // Sign Reader, the app of its own (sign-reader-app.js marked the tab): no tracker to go back to.
  let ownApp = false;
  try {
    ownApp = sessionStorage.getItem("hand-tracker:app") === "signs";
  } catch {}
  // In Hand Tracker's phone app this page replaces the tracker's screen (app.js opens it in place): a way back.
  const cap = window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  if (native && !ownApp) {
    document.querySelector("header").prepend(Object.assign(document.createElement("a"), { href: "index.html", textContent: "← Back to tracker", className: "back-link" }));
  }
  const handheld = native || matchMedia("(pointer: coarse)").matches;
  const APP = ownApp ? "Sign Reader" : "Hand Tracker";
  const MODELS = (window.SentryModels && SentryModels.MODELS) || {};
  const MODEL = MODELS.signs || { name: "", size: 0 };
  let bytes = ["signs", "spelling", "sentences", "sentencePieces"].reduce((n, k) => n + ((MODELS[k] && MODELS[k].size) || 0), 0);
  const megabytes = () => Math.round(bytes / 1e6);

  const view = $("signView"), stage = $("signStage"), startBox = $("signStart"), said = $("signSaid"), bar = $("signBar"), how = $("signHow");
  const pick = $("signCameraPick"), cameras = $("signCameras"), row = $("signVideoRow"), seek = $("signSeek"), pauseBtn = $("signPause"), flipped = $("signMirrored");
  const FIRST = handheld ? "Point the camera at somebody who's signing, or sign to it yourself, and read here what it means." : "Sign to the camera, from the waist up in the picture, and read here what it means. Or open a video of somebody signing: you can drop one here too.";

  let mode = null; // what the window shows: "camera", "video" or nothing yet
  let stream = null, fileUrl = null, fileOpen = null;
  let cameraOn = false; // (the camera is wanted: opened again when the page comes back into sight)
  let facing = recall(KEEP.facing) === "user" ? "user" : "environment"; // a phone's side asked for
  let turn = 0; // (a camera or video asked for later wins)
  let full = false;
  let awake = null; // (the screen kept on while it reads)

  function say(text, error = false) {
    said.textContent = text;
    said.classList.toggle("error", error);
  }

  // The tracker, set up (MediaPipe loaded) but with no camera yet.
  let tracker = null;
  const tracking = () => (tracker = tracker || HandTracker.init({ videoEl: $("signVideo"), canvasEl: stage, overlay: true, mirror: false, maxNumHands: 2, modelComplexity: 1, noCamera: true }).catch((err) => {
    tracker = null;
    throw err;
  }));

  // ---------- the captions ----------
  const caption = $("signCaption"), sentenceEl = $("signSentence"), wordsEl = $("signWords"), tellEl = $("signTell");
  let shown = null; // what's shown now: { items, maybe, over, words, sentence }
  function showCaption() {
    const now = shown, teaching = !tellEl.hidden;
    const any = !teaching && now && (now.items.length || now.maybe.length);
    sentenceEl.hidden = !(any && now.sentence);
    sentenceEl.textContent = (any && now.sentence) || "";
    wordsEl.hidden = !any;
    wordsEl.classList.toggle("small", !!(any && now.sentence));
    const word = (item, maybe) => Object.assign(document.createElement("span"), { textContent: SignWords.told(item) + (maybe && item.kind === "spelled" ? "…" : ""), className: `${maybe || item.guess ? "maybe " : ""}${item.kind === "spelled" ? "spelled" : ""}` });
    wordsEl.replaceChildren(...(any ? [...now.items.map((i) => word(i, false)), ...now.maybe.map((i) => word(i, true))].flatMap((el, i) => (i ? [" ", el] : [el])) : []));
    caption.hidden = !(any || teaching);
  }
  SignReader.onRead((now) => {
    if (now.over && now.items.length) log(now); // (what was being signed as the camera closed, too)
    if (!mode) return;
    if (!now.items.length && !now.maybe.length && shown && shown.over) return; // (the last sentence stays until the next one)
    if (now.sentence && !(shown && shown.items === now.items)) return; // (written as the next one is being signed already)
    shown = now;
    showCaption();
  });

  // ---------- what was signed so far ----------
  const MOST = 200;
  const entries = []; // [{ items, words, sentence, el }]
  function log({ items, words, sentence }) {
    let e = entries.find((x) => x.items === items);
    if (!e && sentence) return; // (cleared while it was being written)
    if (!e) {
      e = { items, words, sentence: null, el: document.createElement("li") };
      entries.push(e);
      $("signLog").append(e.el);
      if (entries.length > MOST) entries.shift().el.remove();
    }
    e.sentence = sentence || e.sentence;
    const b = Object.assign(document.createElement("b"), { textContent: e.sentence || words });
    e.el.replaceChildren(b, ...(e.sentence ? [Object.assign(document.createElement("span"), { textContent: words })] : []));
    $("signLogBox").hidden = false;
    $("signLog").scrollTop = $("signLog").scrollHeight;
  }
  $("signCopy").addEventListener("click", () => copy(entries.map((e) => e.sentence || e.words).join("\n"), $("signCopy")));
  async function copy(text, b) {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(t);
      t.select();
      ok = document.execCommand("copy");
      t.remove();
    }
    b.textContent = ok ? "Copied" : "Couldn't copy";
    setTimeout(() => (b.textContent = "Copy"), 1500);
  }
  $("signClear").addEventListener("click", () => {
    entries.splice(0).forEach((e) => e.el.remove());
    $("signLogBox").hidden = true;
  });

  // ---------- how it's getting on ----------
  function showHow() {
    const s = SignReader.state();
    let text = "";
    if (mode && s.state === "loading") text = recall(KEEP.model) === MODEL.name ? "Getting ready…" : `Getting ready: what it reads with (${megabytes()} MB) is downloaded once…`;
    else if (mode && s.state === "failed") text = `It couldn't get ready: ${s.error}`;
    how.textContent = text;
    how.hidden = !text;
    if (s.state === "ready") remember(KEEP.model, MODEL.name);
  }
  SignReader.onState(showHow);
  how.addEventListener("click", (e) => {
    e.stopPropagation();
    if (SignReader.state().state === "failed") SignReader.prepare(true);
  });

  // ---------- the window: what it shows ----------
  function present(next) {
    mode = next;
    startBox.hidden = !!mode;
    stage.hidden = bar.hidden = !mode;
    $("signTools").hidden = !mode;
    $("signCamera").hidden = mode === "camera";
    row.hidden = mode !== "video";
    if (mode !== "camera") pick.hidden = true;
    $("signSide").hidden = !(mode === "camera" && handheld);
    $("signSide").textContent = facing === "environment" ? "Front camera" : "Back camera";
    shown = null;
    showCaption();
    showHow();
    keepAwake(!!mode);
    document.dispatchEvent(new CustomEvent("signs-window", { detail: { mode } })); // (sign-translator-page.js)
    if (!mode) return closeFull();
    SignReader.start();
    SignReader.prepare(true);
  }
  function keepAwake(on) {
    if (!on) {
      if (awake) awake.then((w) => w && w.release()).catch(() => {});
      awake = null;
    } else if (!awake && navigator.wakeLock) awake = navigator.wakeLock.request("screen").catch(() => null);
  }

  // Nothing in the window: the camera let go, the video closed.
  async function clear(text = FIRST, error = false) {
    turn++;
    cameraOn = false;
    if (!error) remember(KEEP.last, null);
    SignReader.stopTeaching();
    SignReader.stop();
    present(null);
    say(text, error);
    await letGo();
  }
  async function letGo() {
    dropStream();
    const url = fileUrl;
    fileUrl = fileOpen = null;
    if (tracker) await tracker.then(() => HandTracker.useExternalSource("Sign Reader: off")).catch(() => {});
    if (url) URL.revokeObjectURL(url);
  }

  // ---------- full screen ----------
  let asked = Promise.resolve(); // (the phone's own full screen, or the browser's: on its way)
  function openFull() {
    if (full || !mode) return;
    full = true;
    document.documentElement.classList.add("sign-full");
    try {
      history.pushState({ signFull: true }, ""); // (a phone's Back goes back to the window, not out of the page)
    } catch {}
    if (ScreenModes.canFull()) asked = ScreenModes.setFull(true).catch(() => {}); // (the phone's own, or the browser's; else the page's)
  }
  function closeFull(fromHistory = false) {
    if (!full) return;
    full = false;
    document.documentElement.classList.remove("sign-full");
    asked.then(() => !full && ScreenModes.isFull() && ScreenModes.setFull(false)).catch(() => {}); // (once it's there: closed as it opened, it would stay)
    if (!fromHistory && history.state && history.state.signFull) history.back();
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
  view.addEventListener("click", (e) => {
    if (mode && !full && !e.target.closest("button, #signStart")) openFull();
  });
  $("signFull").addEventListener("click", openFull);
  $("signClose").addEventListener("click", () => (full ? closeFull() : clear()));
  $("signSide").addEventListener("click", () => {
    facing = facing === "environment" ? "user" : "environment";
    remember(KEEP.facing, facing);
    openCamera();
  });

  // ---------- in XR glasses (glasses-view.js): the picture, with its captions drawn on it ----------
  function drawCaption(g, w, h) {
    if (!shown || !(shown.items.length || shown.maybe.length)) return;
    const { sentence } = shown, words = [...shown.items, ...shown.maybe].map(SignWords.told).join(" ");
    let y = h - h * 0.04;
    for (const [text, size, color] of [[words, sentence ? 0.04 : 0.062, sentence ? "#c4cbd8" : "#ffffff"], [sentence, 0.075, "#ffffff"]]) {
      if (!text) continue;
      const px = Math.round(h * size), lines = [""];
      g.font = `600 ${px}px system-ui, sans-serif`;
      for (const word of text.split(" ")) {
        const last = lines.length - 1, longer = lines[last] ? `${lines[last]} ${word}` : word;
        if (lines[last] && g.measureText(longer).width > w * 0.9) lines.push(word);
        else lines[last] = longer;
      }
      g.textAlign = "center";
      g.textBaseline = "bottom";
      for (const line of lines.slice(-3).reverse()) {
        const wide = g.measureText(line).width + px;
        g.fillStyle = "rgba(0, 0, 0, 0.72)";
        g.fillRect((w - wide) / 2, y - px * 1.2, wide, px * 1.35);
        g.fillStyle = color;
        g.fillText(line, w / 2, y);
        y -= px * 1.35;
      }
    }
  }
  if (window.GlassesView) {
    GlassesView.button($("signGlasses"), () => mode && {
      title: "Sign Reader", picture: () => stage, mirrored: () => false, over: drawCaption,
      extra: [{ label: () => pauseBtn.textContent, key: "p", show: () => mode === "video", run: () => pauseBtn.click() }],
    });
  }

  // ---------- the camera ----------
  function dropStream() {
    if (stream) for (const t of stream.getTracks()) (t.onended = null), t.stop();
    stream = null;
  }
  // Which way it points: the phone says, or its name does ("camera2 0, facing back"; XR glasses' looks where you do).
  function sideOf(track) {
    if (window.Glasses && Glasses.isCamera(track.label)) return "environment";
    const told = track.getSettings().facingMode;
    if (told === "user" || told === "environment") return told;
    if (/\b(back|rear|environment|world)\b/i.test(track.label)) return "environment";
    if (/\b(front|user|selfie|facetime)\b/i.test(track.label)) return "user";
    return null;
  }
  function cameraSays(err) {
    if (err && err.say) return err.say; // (the neckband's own: which app has it, or what Android said)
    const name = err && err.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      if (native && cap.getPlatform() === "ios") return `The camera isn't allowed. Open Settings › ${APP}, turn on Camera, then come back.`;
      if (native) return `The camera isn't allowed. Open Android Settings › Apps › ${APP} › Permissions, allow the camera, then come back.`;
      if (!window.desktop) return "The camera isn't allowed on this page. Allow it by the address at the top, then try again.";
      return /Macintosh/.test(navigator.userAgent)
        ? `The camera is blocked. Open System Settings › Privacy & Security › Camera, turn on ${APP}, then open it again.`
        : "The camera is blocked. In Windows, open Settings › Privacy › Camera, turn on camera access for desktop apps, then try again.";
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found. You can still open a video.";
    if (name === "NotReadableError") return "Another app is using the camera. Close it there, then try again.";
    return `The camera didn't open: ${(err && err.message) || err}`;
  }

  // (given: the app's own check's, a drawn picture instead of a camera's; same: the camera that stopped by itself, by its id)
  const STOPPED = "The camera stopped. Is it still plugged in?", AGAIN_MS = 15000;
  let stoppedAt = -Infinity;
  async function openCamera(given = null, same = "") {
    const mine = ++turn;
    cameraOn = true;
    SignReader.stop();
    if (mode !== "camera") {
      present(null);
      say("Opening the camera…");
    }
    await letGo();
    if (mine !== turn) return;
    const picked = handheld ? null : recall(KEEP.camera);
    const want = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    if (same) want.deviceId = { exact: same };
    else if (handheld) want.facingMode = { ideal: facing };
    else if (picked) want.deviceId = { exact: picked };
    const ask = () => navigator.mediaDevices.getUserMedia({ video: want, audio: false });
    let got;
    try {
      if (!given && !navigator.mediaDevices) throw Object.assign(new Error("no camera"), { name: "NotFoundError" });
      got = given || await ask().catch((err) => {
        if (same || !want.deviceId || (err.name !== "OverconstrainedError" && err.name !== "NotFoundError")) throw err;
        delete want.deviceId; // (the one picked isn't plugged in now: another, this time)
        return ask();
      });
    } catch (err) {
      if (mine === turn) clear(same && /^(NotFound|Overconstrained)Error$/.test(err && err.name) ? STOPPED : cameraSays(err), true);
      return;
    }
    const track = got.getVideoTracks()[0], side = sideOf(track) || (handheld ? facing : "user");
    try {
      if (mine !== turn) throw null;
      stream = got;
      track.onended = () => {
        if (stream !== got || document.hidden) return;
        // (it can stop by itself, plugged in all the while: when the browser starts its graphics program anew, say. Opened
        // again then, that camera and no other; stopped again soon after, it's told)
        const id = track.getSettings().deviceId || "", again = !given && (id || handheld) && performance.now() - stoppedAt > AGAIN_MS;
        stoppedAt = performance.now();
        if (again) openCamera(null, handheld ? "" : id);
        else clear(STOPPED, true);
      };
      await tracking();
      if (mine !== turn) throw null;
      HandTracker.setMirror(side !== "environment"); // (a camera that faces you is shown as a mirror is)
      await HandTracker.setCamera({ stream: got, streamName: track.label || "Camera" });
      if (mine !== turn) throw null;
    } catch (err) {
      got.getTracks().forEach((t) => t.stop());
      if (err && mine === turn) clear(cameraSays(err), true);
      return;
    }
    remember(KEEP.last, "camera");
    present("camera");
    listCameras();
  }

  async function listCameras() {
    if (handheld || !navigator.mediaDevices || !stream) return;
    const now = stream.getVideoTracks()[0].getSettings().deviceId, found = (await HandTracker.listCameras().catch(() => [])).filter((c) => c.deviceId);
    cameras.replaceChildren(...found.map((c) => new Option(c.label, c.deviceId, false, c.deviceId === now)));
    pick.hidden = mode !== "camera" || found.length < 2;
  }
  cameras.addEventListener("change", () => {
    remember(KEEP.camera, cameras.value);
    openCamera();
  });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener("devicechange", listCameras);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (cameraOn) {
        turn++;
        SignReader.stopTeaching();
        letGo();
      } else if (mode === "video") HandTracker.file.pause();
      awake = null; // (the browser lets go of it by itself)
    } else {
      if (cameraOn && !stream) openCamera();
      keepAwake(!!mode);
    }
  });

  // ---------- a video ----------
  async function openFile(file) {
    if (!file) return;
    const mine = ++turn;
    cameraOn = false;
    SignReader.stop();
    present(null);
    say("Opening it…");
    await letGo();
    if (mine !== turn) return;
    const url = URL.createObjectURL(file);
    try {
      await tracking();
      HandTracker.setMirror(false);
      SignReader.start(); // (from its first picture on)
      SignReader.prepare(true);
      await HandTracker.useVideoFile(url, { name: file.name || "video", mirrored: flipped.checked, live: true });
    } catch (err) {
      URL.revokeObjectURL(url);
      if (mine === turn) clear(`That video couldn't be opened here: ${(err && err.message) || err}.`, true);
      return;
    }
    if (mine !== turn) return URL.revokeObjectURL(url);
    fileUrl = url;
    fileOpen = file;
    present("video");
    showVideo();
  }
  const clock = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "–");
  function showVideo() {
    if (mode !== "video") return;
    const f = HandTracker.file;
    pauseBtn.textContent = f.playing() ? "❚❚ Pause" : "▶ Play";
    const speed = Math.round(f.speed() * 10) / 10; // (a slow device plays it slower, so it sees enough of it)
    $("signTime").textContent = `${clock(f.time())} / ${clock(f.duration())}${speed < 1 ? ` · ${speed}×` : ""}`;
    seek.disabled = !f.duration();
    if (!seek.disabled && document.activeElement !== seek) seek.value = String(Math.round((f.time() / f.duration()) * 1000));
  }
  for (const e of ["timeupdate", "durationchange", "seeked", "ended"]) $("signVideo").addEventListener(e, showVideo);
  pauseBtn.addEventListener("click", () => {
    if (HandTracker.file.playing()) HandTracker.file.pause();
    else HandTracker.file.play();
    showVideo();
  });
  seek.addEventListener("input", () => HandTracker.file.seek((Number(seek.value) / 1000) * HandTracker.file.duration()));
  seek.addEventListener("change", () => seek.blur());
  flipped.addEventListener("change", () => {
    if (mode !== "video") return;
    SignReader.clear();
    HandTracker.setFileMirrored(flipped.checked);
  });

  const input = $("signFile");
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    input.value = "";
    openFile(file);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-sign]");
    if (!b) return;
    if (b.dataset.sign === "camera") openCamera();
    else input.click();
  });
  const dropped = (data) => [...((data && data.files) || [])].find((f) => /^video\//.test(f.type) || /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i.test(f.name));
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

  // ---------- what it looks for ----------
  $("signMode").value = ["signs", "spelling"].includes(recall(KEEP.mode)) ? recall(KEEP.mode) : "auto";
  SignReader.setMode($("signMode").value);
  $("signMode").addEventListener("change", () => {
    remember(KEEP.mode, $("signMode").value);
    SignReader.setMode($("signMode").value);
  });

  // ---------- teach it a sign ----------
  const teachSaid = $("teachSaid"), teachGo = $("teachGo"), teachWord = $("teachWord");
  function teachSay(text, error = false, over = false) {
    teachSaid.textContent = text;
    teachSaid.hidden = !text;
    teachSaid.classList.toggle("error", error);
    tellEl.textContent = over ? text : ""; // (over the picture as well, while it records: that's where one looks)
    tellEl.hidden = !(over && text);
    showCaption();
  }
  const STEPS = {
    down: "Put your hands down, out of the picture.",
    wait: "Now make the sign, then put your hands down again.",
    signing: "Recording… then your hands down.",
  };
  $("teachForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (SignReader.teaching()) return SignReader.stopTeaching();
    const word = teachWord.value.trim();
    if (!word) {
      teachSay("Type what the sign means first.", true);
      return teachWord.focus();
    }
    if (mode !== "camera") return teachSay("Open the camera first: the sign is recorded from its picture.", true);
    if (SignReader.state().state !== "ready") return teachSay("It's still getting ready: try again in a moment.", true);
    teachWord.blur();
    teachWord.disabled = true;
    teachGo.textContent = "Stop";
    $("signBox").scrollIntoView({ block: "nearest", behavior: "smooth" });
    try {
      const done = await SignReader.teach(word, ({ take, of, now }) => teachSay(`${take} of ${of}: ${STEPS[now]}`, false, true));
      teachWord.value = "";
      teachSay(`It knows “${done.word}” now: make the sign to try it.${done.alike < 0.5 ? " The three recordings look quite different from one another, so it may miss it: if it does, take it out and record it again." : ""}`);
    } catch (err) {
      teachSay(err.stopped ? "" : err.message, !err.stopped);
    }
    teachWord.disabled = false;
    teachGo.textContent = `Record it ${SignReader.TAKES} times`;
  });
  SignReader.onTaught(() => {
    $("teachList").replaceChildren(...SignReader.taught().map(({ id, word }) => {
      const li = Object.assign(document.createElement("li"), { textContent: word });
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: "✕", title: `Take “${word}” out` });
      b.setAttribute("aria-label", `Take “${word}” out`);
      b.addEventListener("click", () => confirm(`Take out the sign “${word}”? Its recordings are deleted from this device.`) && SignReader.forget(id));
      li.append(b);
      return li;
    }));
  });

  $("knownList").replaceChildren(...[...SignWords.LIST].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })).map((w) => Object.assign(document.createElement("span"), { textContent: w })));

  // ---------- as the page opens ----------
  say(FIRST);
  const tellSize = () => bytes && ($("signSize").textContent = `What it reads with (${megabytes()} MB) is downloaded once, the first time.`);
  tellSize();
  // (Hand Tracker's Android app downloads its face and body finder then too: app-parts.js)
  if (window.AppParts) AppParts.size("node_modules/@mediapipe/tasks-vision/").then((more) => ((bytes += more), tellSize()));
  if (MODEL.name && recall(KEEP.model) === MODEL.name) SignReader.prepare(); // (it's here already: ready by the time it's wanted)
  // The camera again, if it was open last (and may be opened without asking: not a question as the page opens).
  (async () => {
    if (recall(KEEP.last) !== "camera") return;
    if (!native) {
      const p = await navigator.permissions.query({ name: "camera" }).catch(() => null);
      if (!p || p.state !== "granted") return;
    }
    if (!mode && !cameraOn && !turn) openCamera();
  })();

  // The app's own check: a drawn picture (nobody in it) as the camera, its window opened full screen and closed again; its
  // models downloaded as the app does, and the face and body finder's; then a movement made by a formula, read as it was on
  // the computer this was written on, and a sentence written. (HAD: that computer's answers, to the thousandth.) Then its
  // full translation, the add-on (sign-translator.js): got, its networks tried one piece at a time, and taken off again.
  const HAD = { sign: 73, sure: 0.1404, letters: 0.6004 };
  async function selfTest() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (fn()) return true;
      return !!fn();
    };
    const out = { ownApp, back: !!document.querySelector("a.back-link"), title: document.title, pictures: 0 };
    const c = Object.assign(document.createElement("canvas"), { width: 360, height: 480 }), g = c.getContext("2d");
    const draw = () => {
      g.fillStyle = "#24405e";
      g.fillRect(0, 0, 360, 480);
      g.fillStyle = "#d9c27a";
      g.fillRect(100 + 60 * Math.sin(performance.now() / 400), 200, 80, 80);
    };
    draw();
    const drawing = setInterval(draw, 60);
    try {
      HandTracker.onHandLandmarks(() => out.pictures++);
      await openCamera(c.captureStream(15));
      out.opened = mode === "camera" && (await until(() => stage.width === 360 && stage.height === 480, 15000));
      out.tall = Math.round((100 * $("signBox").getBoundingClientRect().height) / innerHeight);
      openFull();
      const box = $("signBox").getBoundingClientRect();
      out.full = full && Math.round(box.width) === innerWidth && Math.round(box.height) >= innerHeight - 1;
      $("signClose").click();
      out.window = !full && mode === "camera";
      await SignReader.prepare(true);
      const s = SignReader.state();
      out.models = s.state === "ready" ? "ready" : s.error;
      if (s.state === "ready") {
        out.sentences = MODELS.sentences ? (await until(() => !["off", "loading"].includes(SignReader.state().sentences), 60000), SignReader.state().sentences) : "none";
        out.read = await SignReader.check();
      }
      await clear();
      const T = window.SignTranslator;
      if (T && T.there()) {
        out.translation = await T.get().then(() => T.check(new T.Here({ low: true }))).catch((err) => ({ error: err.message }));
        await T.remove().catch(() => {});
      }
      const r = out.read, near = (a, b) => Math.abs(a - b) < 0.002;
      const right = !!r && r.sign === HAD.sign && near(r.sure, HAD.sure) && near(r.letters, HAD.letters) && (out.sentences === "none" || /\bmom\b.*\bstore\b/i.test(r.sentence || ""));
      const offline = (text) => /download|network|host|connection|offline|timed out/i.test(text || ""), full_ = out.translation;
      out.ok = ownApp && !out.back && out.opened && out.tall > 60 && out.full && out.window && (right || (!r && offline(out.models))) && (!full_ || full_.right || offline(full_.error));
    } catch (err) {
      out.ok = false;
      out.error = String((err && err.stack) || err);
    }
    clearInterval(drawing);
    return out;
  }
  if (window.__htSelfTest && ownApp) selfTest().then((out) => console.log("HT-SELFTEST " + JSON.stringify(out)));

  window.SignsPage = { openFile, openCamera: () => openCamera(), openFull, closeFull, clear: (text) => clear(text), selfTest, ownApp, tracking, copy, video: () => (mode === "video" ? { file: fileOpen, mirrored: flipped.checked } : null), state: () => ({ mode, full, facing, camera: !!stream, shown, log: entries.map(({ words, sentence }) => ({ words, sentence })) }) };
})();
