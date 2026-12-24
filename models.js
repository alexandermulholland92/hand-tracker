/**
 * models.js — the 3D Models page (models.html): the models on this device (model-library.js), opened from a scanning
 * app's or photogrammetry's files (model-import.js), looked around (model-view.js) with the mouse, a finger or your
 * hands (Use my hands: the camera and hand tracking, loaded only then), renamed, deleted, saved as a GLB, and given
 * their real size (how long the longest side is), which showing your live hands with a model needs.
 *
 * Opened with models.html?id=<model> it shows that model first; otherwise the one shown last on this device.
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const LAST = "models.last";
  const remember = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  // 3D Models, the app of its own (3d-models.js marked the tab; the user, 2026-12-02): no tracker to go back to.
  let ownApp = false;
  try {
    ownApp = sessionStorage.getItem("hand-tracker:app") === "models";
  } catch {}
  // In the phone apps this page replaces the tracker's screen (app.js opens it in place): a way back.
  const cap = window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  if (native && !ownApp) {
    const back = Object.assign(document.createElement("a"), { href: "index.html", textContent: "← Back to tracker", className: "back-link" });
    back.style.cssText = "font-size:13px;margin-right:4px";
    document.querySelector("h1").before(back);
  }
  // Its computers and devices, added in the app itself (the user: "Add them in the new app"), with Hand Tracker's own
  // pages: the computers and camera rigs (remote.html) and Cluster's devices (cluster.html). A window of each in the
  // computer apps (Cluster's devices there: the Cluster app's, as Hand Tracker has them); in place on a phone, each with
  // its way back here; Cluster's only where the app can reach them (Android's Cluster plugin).
  if (ownApp) {
    $("devicesMenu").hidden = false;
    const comp = $("computersLink"), clus = $("clusterDevicesLink");
    if (window.desktop) {
      for (const a of [comp, clus]) {
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent += " ↗";
      }
    }
    clus.hidden = native && !(cap.Plugins && cap.Plugins.Cluster);
    // (a link followed: the menu closed behind it)
    $("devicesList").addEventListener("click", (e) => {
      if (e.target.closest("a")) $("devicesMenu").open = false;
    });
  }

  // (3D needs WebGL. Where it can't be had now — a browser that turned it off for the site after its graphics card was
  // reset, as Chrome does — the library still lists, opens files into, renames, deletes and saves models; showing one
  // says what brings 3D back.)
  let view = null;
  let noView = "";
  try {
    view = ModelView.create($("view"), { grid: true });
  } catch (e) {
    console.warn(e);
    noView = `3D can't be shown here now (${(e && e.message) || e}). Close the ${native ? "app" : "browser"} and open it again to have it back.`;
  }
  let openId = null;
  let openEntry = null;
  let models = [];

  function status(text, kind = "") {
    $("status").textContent = text || "";
    $("status").className = kind;
  }

  const SOURCES = {
    file: "opened from a file", mat: "built here (marker mat)", colmap: "built with COLMAP + OpenMVS",
    "colmap-web": "built with COLMAP in the browser", "object-capture": "built with Apple's Object Capture",
  };
  const bytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const count = (n, one) => `${Number(n || 0).toLocaleString()} ${one}${Number(n) === 1 ? "" : "s"}`;

  function describeSize(entry) {
    const s = (entry.info && entry.info.size) || [0, 0, 0];
    if (entry.metresPerUnit) {
      const m = s.map((v) => v * entry.metresPerUnit);
      const big = Math.max(...m);
      const [unit, k] = big >= 1 ? ["m", 1] : ["cm", 100];
      return `${m.map((v) => (v * k).toFixed(big * k >= 10 ? 1 : 2)).join(" × ")} ${unit}`;
    }
    return `${s.map((v) => (+v).toPrecision(3)).join(" × ")} units (real size not set)`;
  }

  function details(entry) {
    const i = entry.info || {};
    const what = i.points && !i.triangles ? count(i.points, "point") : `${count(i.triangles, "triangle")}${i.points ? ` + ${count(i.points, "point")}` : ""}`;
    return `${what}${i.textured ? " · textured" : ""} · ${bytes(entry.bytes || 0)} · ${SOURCES[entry.source] || entry.source || ""}`;
  }

  // ----- The library list -----
  async function refresh() {
    try {
      models = await ModelLibrary.list();
    } catch (e) {
      status(`The models on this device couldn't be read: ${e.message}`, "error");
      return;
    }
    const list = $("library");
    list.innerHTML = "";
    $("libraryEmpty").hidden = models.length > 0;
    for (const m of models) list.appendChild(card(m));
    if (openId && !models.some((m) => m.id === openId)) close();
  }

  function card(m) {
    const el = document.createElement("div");
    el.className = "model" + (m.id === openId ? " open" : "");
    el.dataset.id = m.id;
    const pic = m.thumb ? Object.assign(document.createElement("img"), { src: m.thumb, alt: "" }) : Object.assign(document.createElement("div"), { className: "noimg" });
    const body = document.createElement("div");
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = m.name;
    name.title = m.name;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = details(m);
    const acts = document.createElement("div");
    acts.className = "acts";
    const rename = Object.assign(document.createElement("button"), { textContent: "Rename" });
    const del = Object.assign(document.createElement("button"), { textContent: "Delete" });
    acts.append(rename, del);
    body.append(name, meta, acts);
    el.append(pic, body);
    el.addEventListener("click", (e) => {
      if (e.target.closest("button, input")) return;
      open(m.id);
    });
    rename.addEventListener("click", () => {
      const input = Object.assign(document.createElement("input"), { type: "text", value: m.name });
      name.textContent = "";
      name.appendChild(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const value = input.value.trim();
        if (save && value && value !== m.name) {
          await ModelLibrary.update(m.id, { name: value.slice(0, 120) });
          if (m.id === openId) $("modelTitle").textContent = value;
        } else {
          name.textContent = m.name;
        }
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
    });
    // Delete: asked on the button itself (a second press within 4 s), not in a dialog.
    let sureTimer = 0;
    del.addEventListener("click", async () => {
      if (!del.classList.contains("sure")) {
        del.classList.add("sure");
        del.textContent = "Delete it?";
        sureTimer = setTimeout(() => {
          del.classList.remove("sure");
          del.textContent = "Delete";
        }, 4000);
        return;
      }
      clearTimeout(sureTimer);
      await ModelLibrary.remove(m.id);
      status(`Deleted ${m.name}.`);
    });
    return el;
  }

  // ----- The model shown -----
  function close() {
    openId = null;
    openEntry = null;
    if (view) view.show(new THREE.Group());
    $("viewEmpty").hidden = false;
    $("modelTitle").textContent = "";
    $("fitBtn").disabled = $("exportBtn").disabled = $("arBtn").disabled = $("glassesBtn").disabled = true;
    $("splatBtn").hidden = true;
    $("sizeRow").hidden = true;
    showExport(false);
    remember(LAST, null);
  }

  async function open(id) {
    const entry = await ModelLibrary.get(id);
    const glb = entry && (await ModelLibrary.glb(id));
    if (!entry || !glb) {
      status("That model isn't on this device any more.", "error");
      return;
    }
    status(`Opening ${entry.name}…`);
    try {
      if (!view) throw new Error(noView);
      const shown = await view.show(glb);
      // (a model saved drawn as nothing, made solid as it was read: kept so, with a picture of it as it is now)
      if (ModelLibrary.mended(id) && shown) ModelLibrary.update(id, { glb, thumb: ModelView.picture(shown, 192) || entry.thumb }).catch(() => {});
    } catch (e) {
      status(e.message, "error");
      return;
    }
    openId = id;
    openEntry = entry;
    remember(LAST, id);
    $("viewEmpty").hidden = true;
    $("modelTitle").textContent = entry.name;
    $("fitBtn").disabled = $("exportBtn").disabled = $("glassesBtn").disabled = false;
    $("splatBtn").hidden = !(view && ModelSplat.has(view.object));
    $("splatBtn").setAttribute("aria-pressed", String(ModelSplat.look() === "splats"));
    $("arBtn").disabled = !((entry.info && entry.info.triangles) > 0); // (AR shows surfaces: not a point cloud)
    if (!$("exportPanel").hidden) showExport(true); // (its formats: a point cloud has no STL or USDZ)
    showSize(entry);
    for (const el of document.querySelectorAll(".model")) el.classList.toggle("open", el.dataset.id === id);
    status(details(entry));
  }

  function showSize(entry) {
    $("sizeRow").hidden = false;
    $("realSize").textContent = describeSize(entry);
    const s = (entry.info && entry.info.size) || [0, 0, 0];
    const longest = Math.max(...s);
    $("sizeCm").value = entry.metresPerUnit && longest ? +(longest * entry.metresPerUnit * 100).toFixed(1) : "";
  }

  $("sizeSet").addEventListener("click", async () => {
    if (!openEntry) return;
    const cm = parseFloat($("sizeCm").value);
    const longest = Math.max(...((openEntry.info && openEntry.info.size) || [0]));
    if (!(cm > 0) || !(longest > 0)) {
      status("Enter how long the model's longest side really is, in centimetres.", "error");
      return;
    }
    openEntry = await ModelLibrary.update(openEntry.id, { metresPerUnit: cm / 100 / longest });
    showSize(openEntry);
    status(`Its real size: ${describeSize(openEntry)}.`, "ok");
  });

  $("fitBtn").addEventListener("click", () => view && view.frame());
  // A splat build's model: its splats or the mesh made from them (kept for the next one)
  $("splatBtn").addEventListener("click", () => {
    const on = $("splatBtn").getAttribute("aria-pressed") !== "true";
    ModelSplat.look(on ? "splats" : "mesh");
    $("splatBtn").setAttribute("aria-pressed", String(on));
    if (view && view.object) ModelSplat.show(view.object, on ? "splats" : "mesh");
  });
  $("gridBtn").addEventListener("click", () => {
    const on = $("gridBtn").getAttribute("aria-pressed") !== "true";
    $("gridBtn").setAttribute("aria-pressed", String(on));
    if (view) view.setGrid(on);
  });

  // In XR glasses (glasses-view.js): turned with the mouse, a finger or your hands as here; a room stood in at its real
  // size, once that's set; the library's next model.
  if (window.GlassesView && view) {
    GlassesView.button($("glassesBtn"), () => view.object && {
      title: openEntry ? openEntry.name : "The model",
      scene: () => ({
        renderer: view.renderer, scene: view.scene, camera: view.camera, controls: view.controls, borrow: view.borrow,
        of: () => openId, box: () => new THREE.Box3().setFromObject(view.holder),
        metresPerUnit: () => (openEntry && openEntry.metresPerUnit) || 0,
      }),
      extra: [{
        label: () => "Next model", key: "n", show: () => models.length > 1,
        run: async () => {
          await open(models[(models.findIndex((m) => m.id === openId) + 1) % models.length].id);
          GlassesView.say(openEntry ? openEntry.name : "");
        },
      }],
    });
  }

  // ----- Saving it in several formats at once (model-export.js; the user: "make sure you can save and export to
  // multiple formats") -----
  const EXPORT_PREF = "models.exportFormats";
  // (named as each platform saves it, spaces too made underscores: an OBJ names its .mtl and pictures by it)
  const safeName = (n) => String(n || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").replace(/\s+/g, "_").slice(0, 120) || "model";
  function showExport(on) {
    $("exportPanel").hidden = !on;
    $("exportBtn").setAttribute("aria-pressed", String(!!on));
    if (!on || !openEntry) return;
    let chosen = ["glb"];
    try {
      chosen = JSON.parse(recall(EXPORT_PREF) || '["glb"]');
    } catch {}
    ExportUI.renderFormatGrid($("exportGrid"), ModelExport.formats(openEntry.info), chosen, (ids) => remember(EXPORT_PREF, JSON.stringify(ids)));
    $("exportResults").innerHTML = "";
    $("exportNote").textContent = "";
  }
  $("exportBtn").addEventListener("click", () => showExport($("exportPanel").hidden));

  // ----- Seeing it in AR, standing in the room at its real size (model-ar.js; the user, 2026-12-02: "See models in AR":
  // the iPhone's Quick Look, the Android app's own AR view, and from the website) -----
  ModelAR.kind().then((k) => ($("arBtn").hidden = !k)).catch(() => {});
  // (the Android app: why its AR view or scan crashed last time, said once, so it can be told and fixed)
  ModelAR.lastStop().then((why) => why && status(why, "error")).catch(() => {});
  $("arBtn").addEventListener("click", async () => {
    if (!openEntry || $("arBtn").disabled) return;
    $("arBtn").disabled = true;
    try {
      const glb = await ModelLibrary.glb(openEntry.id);
      await ModelAR.show(openEntry, glb, { note: (text) => status(text) });
    } catch (e) {
      status(e.message || String(e), "error");
    } finally {
      $("arBtn").disabled = !openEntry;
    }
  });
  $("exportGo").addEventListener("click", async () => {
    if (!openEntry) return;
    const ids = ExportUI.checkedIds($("exportGrid"));
    if (!ids.length) {
      $("exportNote").textContent = "Tick at least one format.";
      return;
    }
    $("exportGo").disabled = true;
    $("exportNote").textContent = "Writing the files…";
    $("exportResults").innerHTML = "";
    try {
      const glb = await ModelLibrary.glb(openEntry.id);
      if (!glb) throw new Error("the model isn't on this device any more");
      const base = safeName(openEntry.name);
      const files = await ModelExport.files(glb, ids, base);
      const res = await ExportUI.saveFiles({ title: "Save the 3D model", baseName: base, files });
      if (res && res.canceled) {
        $("exportNote").textContent = "";
        return;
      }
      if (res && res.results) ExportUI.renderResults($("exportResults"), res.results);
      const failed = res && res.results ? res.results.filter((r) => !r.ok).length : 0;
      $("exportNote").textContent = res && res.dir ? `Saved in ${res.dir}${failed ? ` (${failed} not saved)` : ""}.`
        : res && res.downloaded ? `${res.count} file${res.count === 1 ? "" : "s"} downloaded.` : "Saved.";
    } catch (e) {
      $("exportNote").textContent = `It couldn't be saved: ${e.message || e}`;
    } finally {
      $("exportGo").disabled = false;
    }
  });

  // ----- Opening model files -----
  let importing = false;
  async function importFiles(files) {
    if (importing || !files || !files.length) return;
    importing = true;
    $("importBtn").disabled = true;
    status(`Opening ${files.length === 1 ? files[0].name : `${files.length} files`}…`);
    let model = null;
    try {
      model = await ModelImport.fromFiles(files);
      const thumb = ModelView.picture(model.object, 192);
      const id = await ModelLibrary.add({ name: model.name, glb: model.glb, source: "file", thumb, info: model.info, metresPerUnit: model.metresPerUnit });
      await refresh();
      await open(id);
      status(`Added ${model.name} (${details((await ModelLibrary.get(id)) || {})}).${model.warnings.length ? " " + model.warnings.join(" ") : ""}`, model.warnings.length ? "" : "ok");
    } catch (e) {
      console.warn(e);
      status(e.message || String(e), "error");
    } finally {
      if (model && model.object) ModelView.release(model.object);
      importing = false;
      $("importBtn").disabled = false;
    }
  }

  $("fileInput").accept = ModelImport.ACCEPT;
  $("importBtn").addEventListener("click", () => $("fileInput").click());
  $("dropZone").addEventListener("click", () => $("fileInput").click());
  $("dropZone").addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && $("fileInput").click());
  $("fileInput").addEventListener("change", () => {
    const files = Array.from($("fileInput").files || []);
    $("fileInput").value = "";
    importFiles(files);
  });
  let dragDepth = 0;
  document.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
    dragDepth++;
    document.body.classList.add("dragging");
  });
  document.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) {
      dragDepth = 0;
      document.body.classList.remove("dragging");
    }
  });
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    importFiles(Array.from((e.dataTransfer && e.dataTransfer.files) || []));
  });

  // ----- Use my hands: the camera and hand tracking, loaded the first time -----
  let handsOn = false;
  let trackerReady = null;
  function script(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`${src} couldn't be loaded.`));
      document.head.appendChild(s);
    });
  }
  async function loadTracker() {
    if (!trackerReady) {
      trackerReady = (async () => {
        if (!window.Hands) await script("node_modules/@mediapipe/hands/hands.js");
        if (!window.drawConnectors) await script("node_modules/@mediapipe/drawing_utils/drawing_utils.js");
        if (!window.HandTracker) await script("hand-tracker.js");
      })();
    }
    return trackerReady;
  }

  async function startHands() {
    $("handsBtn").disabled = true;
    status("Starting the camera…");
    try {
      await loadTracker();
      const deviceId = $("handsCamera").value || recall("models.handsCamera") || undefined;
      await HandTracker.init({
        videoEl: $("handVideo"), canvasEl: $("handPreview"), overlay: true, mirror: true, maxNumHands: 2,
        deviceId, width: 640, height: 480,
      });
      HandTracker.onHandLandmarks((data) => {
        if (!handsOn) return;
        const cam = HandTracker.getCamera && HandTracker.getCamera();
        const pinches = view ? view.hands(data.hands, { mirrored: !cam || cam.facing !== "environment" }) : [];
        $("handHint").classList.toggle("pinching", pinches > 0);
      });
      handsOn = true;
      $("handsBtn").setAttribute("aria-pressed", "true");
      $("handPreview").hidden = $("handHint").hidden = false;
      fillCameras();
      status("Your hands move the model: pinch your thumb and index finger together and move to turn it; pinch with both hands to zoom and move it.");
    } catch (e) {
      status(`The camera couldn't be started: ${e.message || e}`, "error");
      stopHands();
    } finally {
      $("handsBtn").disabled = false;
    }
  }

  function stopHands() {
    handsOn = false;
    try {
      if (window.HandTracker && HandTracker.stop) HandTracker.stop();
    } catch {}
    if (view) view.hands([]);
    $("handsBtn").setAttribute("aria-pressed", "false");
    $("handPreview").hidden = $("handHint").hidden = $("handsCamera").hidden = true;
  }

  async function fillCameras() {
    try {
      const cams = await HandTracker.listCameras();
      const sel = $("handsCamera");
      sel.innerHTML = "";
      for (const c of cams) sel.appendChild(new Option(c.label || "Camera", c.deviceId));
      const cur = HandTracker.getCamera && HandTracker.getCamera();
      if (cur && cur.deviceId) sel.value = cur.deviceId;
      sel.hidden = cams.length < 2;
    } catch {}
  }
  $("handsCamera").addEventListener("change", async () => {
    remember("models.handsCamera", $("handsCamera").value);
    try {
      await HandTracker.setCamera({ deviceId: $("handsCamera").value, width: 640, height: 480 });
    } catch (e) {
      status(`That camera couldn't be started: ${e.message || e}`, "error");
    }
  });
  $("handsBtn").addEventListener("click", () => (handsOn ? stopHands() : startHands()));

  // ----- Building a model from pictures (model-capture.js, model-build.js) -----
  let filming = null;
  let building = false;
  let oakOwn = null;      // an OAK camera started here to film with (stopped with the filming)
  let kinectOwn = null;   // a Kinect started here to film with (stopped with the filming)
  let filmedOak = false;  // filmed with an OAK camera since the ways were last listed
  const desktop = window.desktop || null;
  const buildNote = (text, kind = "") => {
    $("buildNote").textContent = text || "";
    $("buildNote").className = "note" + (kind ? " " + kind : "");
  };
  const mode = () => (document.querySelector('input[name="buildMode"]:checked') || {}).value || "moves";

  function showShots() {
    const shots = ModelCapture.shots(), depth = ModelCapture.depthFrames().length;
    const scan = $("buildWith").value === "scan";
    const depthNote = depth ? `; ${depth} depth picture${depth === 1 ? "" : "s"} for a depth scan${depth >= ModelCapture.MAX_DEPTH ? " (the most kept)" : ""}` : "";
    $("buildCount").textContent = shots.length || depth
      ? `${shots.length} picture${shots.length === 1 ? "" : "s"}${depthNote}${!scan && shots.length < 30 ? ": keep going (40 to 120 from all round is best)" : shots.length >= ModelCapture.MAX_SHOTS ? " (the most pictures kept)" : ""}. Click a picture to drop it.`
      : "No pictures yet. Go all the way round the object (and over it), slowly: 40 to 120 sharp pictures from all sides.";
    $("buildClear").disabled = !(shots.length || depth) || building;
    $("buildGo").disabled = building || !$("buildWith").value || (scan ? depth < 5 : shots.length < 3);
  }
  function addThumb(shot) {
    const img = Object.assign(document.createElement("img"), { src: shot.thumb, alt: "", title: "Drop this picture" });
    img.addEventListener("click", () => {
      if (building) return;
      ModelCapture.remove(shot);
      img.remove();
      showShots();
    });
    $("buildStrip").appendChild(img);
    showShots();
  }

  // What each way of building does, how long it takes, and how to film for it.
  const HINTS = {
    here: "COLMAP and OpenMVS on this computer: about 20 to 30 minutes for 50 pictures. Its real size is measured when the pictures came with an OAK camera's depth; else set it afterwards.",
    scan: "Fuses the depth camera's depth pictures (an OAK-D's or a Kinect's): a minute or two, at its real size. Go round slowly, keeping the object in the middle, about half a metre away (a Kinect: 70 cm to a metre).",
    mat: "Stand the object on the printed marker mat (Marker mat (PDF)…, printed at 100%) and keep the whole mat in every picture; film all round from about 45°, then lower down. Its real size comes from the mat. Hollows (a cup's inside) come out filled.",
    phone: "COLMAP and OpenMVS in this app, on this phone: about 15 to 25 minutes for 90 pictures. Set its real size afterwards.",
    splats: "COLMAP, then Gaussian splats trained on this phone's graphics (Brush), and a mesh made from them: the splats look most like the real thing, the mesh is for saving and printing. Keep the phone charging; quick takes longer than a mesh, best much longer. Set its real size afterwards.",
    web: "COLMAP in this browser, then each picture's depth on its graphics card: a few minutes for 30 to 50 pictures. Set its real size afterwards.",
    cluster: "The pictures go through Cluster to a computer of yours with COLMAP and OpenMVS, which builds the model (about 20 to 30 minutes for 50 pictures), then it comes back here. Its real size is measured when the pictures came with a depth camera's depth; else set it afterwards.",
    apple: "Apple's Object Capture on this Mac: a few minutes to half an hour for 50 pictures (Apple silicon is quickest). Set its real size afterwards.",
    pc: "The pictures are sent to that computer, whose Hand Tracker builds the model with COLMAP and OpenMVS (about 20 to 30 minutes for 50 pictures), then it comes back here. Its real size is measured when the pictures came with a depth camera's depth; else set it afterwards.",
  };
  let wayList = [];
  const showHint = () => {
    const way = $("buildWith").value;
    // (splats: on a phone whose app has Brush)
    const w = wayList.find((x) => x.id === way);
    $("buildSplats").hidden = !(w && w.splats);
    const splats = !$("buildSplats").hidden && Number($("buildSplats").value) > 0;
    $("buildHint").textContent = splats ? HINTS.splats : HINTS[way] || (/^pc:/.test(way) ? HINTS.pc : "");
  };
  $("buildSplats").addEventListener("change", showHint);

  // The ways to build here, the one chosen kept while it can be used (prefer: chosen instead when it can be).
  async function fillWays(prefer) {
    const sel = $("buildWith");
    const had = sel.value;
    const ways = await ModelBuild.ways();
    wayList = ways;
    sel.innerHTML = "";
    for (const w of ways) {
      const o = new Option(w.label + (w.ready ? "" : ` (${w.why})`), w.id);
      o.disabled = !w.ready;
      sel.appendChild(o);
    }
    const ready = (id) => ways.find((w) => w.id === id && w.ready);
    const first = ready(prefer) || ready(had) || ways.find((w) => w.ready);
    sel.value = first ? first.id : "";
    showHint();
    if (!ways.length) buildNote("Building needs a computer app here (Windows, Mac or Linux). On this device, open the pictures on a computer with Hand Tracker.", "");
    showShots();
  }

  $("buildBtn").addEventListener("click", () => {
    const on = $("buildCard").hidden;
    $("buildCard").hidden = !on;
    $("buildBtn").setAttribute("aria-pressed", String(on));
    if (on) {
      fillWays();
      fillFilmCameras();
    } else stopFilming();
  });

  // The cameras to film with: the device's, and in the computer apps an OAK camera (its depth too: a depth scan, and a
  // built model's real size).
  async function fillFilmCameras() {
    const sel = $("buildCamera");
    const had = sel.value;
    sel.innerHTML = "";
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
      for (const c of cams) sel.appendChild(new Option((window.Glasses && Glasses.cameraName(c.label)) || c.label || "Camera", c.deviceId));
    } catch {}
    if (desktop && desktop.oak && desktop.oak.depth) sel.appendChild(new Option("OAK camera (and its depth)", "oak"));
    // (a Kinect, Xbox One or Xbox 360: its depth too; the user, 2026-12-02: "Make sure it works with the Kinect too")
    if (desktop && desktop.kinect && desktop.kinect.depth) {
      for (const k of await desktop.kinect.list().catch(() => [])) sel.appendChild(new Option(`${k.name} (and its depth)`, `kinect:${k.id}`));
    }
    if (ModelDepth.canReachRigs()) sel.appendChild(new Option("A depth camera on a rig, an OAK or a Kinect (and its depth)…", "rig"));
    // This phone's own depth: the Android app's ARCore, or WebXR's in Chrome on Android (model-ar.js; the user,
    // 2026-12-02: "Build on the phone itself", "Build in the browser itself")
    const phone = window.ModelAR ? await ModelAR.canScan().catch(() => null) : null;
    if (phone === "android-app") sel.appendChild(new Option("This phone's AR depth (ARCore: scan it)", "phone-scan"));
    if (phone === "webxr") sel.appendChild(new Option("This phone's depth (WebXR: scan it)", "phone-scan"));
    // (an iPhone or iPad with LiDAR: Apple's Object Capture, which films and builds the model itself)
    const apple = window.ModelAR ? await ModelAR.canCapture().catch(() => ({ ok: false })) : { ok: false };
    if (apple.ok) sel.appendChild(new Option("This iPhone: Apple's Object Capture (films and builds it)", "object-capture"));
    if (had && [...sel.options].some((o) => o.value === had)) sel.value = had;
    sel.hidden = sel.options.length < 2;
    showRigCams();
  }
  // A rig's OAK cameras (remote recording's computers this device has reached), chosen from when filming with one.
  async function showRigCams() {
    const list = $("buildRigCam");
    list.hidden = $("buildCamera").value !== "rig";
    if (list.hidden) return;
    list.innerHTML = "";
    list.appendChild(new Option("Looking for the rigs' depth cameras…", ""));
    const cams = await ModelDepth.rigCameras().catch(() => []);
    list.innerHTML = "";
    for (const c of cams) list.appendChild(new Option(c.name, JSON.stringify({ rig: c.rig, i: c.i, kinect: !!c.kinect })));
    if (!cams.length) list.appendChild(new Option("No rig's OAK camera or Kinect is running (start one in Remote Recording)", ""));
  }

  // The OAK camera to film with: the main window's or a tile's when one's running (its depth on), else one started here
  // (the first plugged in), stopped when the filming stops.
  async function oakToFilm() {
    const running = desktop.oak.running ? await desktop.oak.running().catch(() => null) : null;
    const ids = running ? [...(running.main ? [null] : []), ...running.tiles] : [null];
    let why = null;
    for (const id of ids) {
      try {
        await ModelDepth.grab(64, id);
        return { id, own: false };
      } catch (e) {
        why = e;
      }
    }
    if (running && (running.main || running.tiles.length)) throw why;
    const devices = await desktop.oak.list().catch(() => []);
    if (!devices.length) throw new Error("No OAK camera was found: plug one in (an OAK-D: it measures depth).");
    const id = devices[0].id;
    buildNote("Starting the OAK camera…");
    await desktop.oak.streamStart(id, { lm: "lite", xyz: true, depthFrames: true });
    for (let i = 0; i < 60; i++) {
      try {
        await ModelDepth.grab(64, id);
        return { id, own: true };
      } catch (e) {
        why = e;
        if (/isn't measuring depth/.test(e.message || "")) break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    desktop.oak.streamStop(id).catch(() => {});
    throw why || new Error("The OAK camera didn't start.");
  }

  // A Kinect to film with: the one chosen, running already (a tile's) or started here (its colour picture; stopped when
  // the filming stops).
  async function kinectToFilm(id) {
    const running = await desktop.kinect.running().catch(() => []);
    if (running.includes(id)) return { id, own: false };
    buildNote("Starting the Kinect…");
    await desktop.kinect.streamStart(id, { source: "color", mics: false });
    let why = null;
    for (let i = 0; i < 60; i++) {
      try {
        await ModelDepth.grabKinect(64, id);
        return { id, own: true };
      } catch (e) {
        why = e;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    desktop.kinect.streamStop(id).catch(() => {});
    throw why || new Error("The Kinect didn't start.");
  }

  function stopFilming() {
    if (!filming) return;
    filming.stop();
    filming = null;
    if (oakOwn) {
      desktop.oak.streamStop(oakOwn).catch(() => {});
      oakOwn = null;
    }
    if (kinectOwn) {
      desktop.kinect.streamStop(kinectOwn).catch(() => {});
      kinectOwn = null;
    }
    $("buildLive").hidden = true;
    $("buildFilm").setAttribute("aria-pressed", "false");
    $("buildFilm").textContent = "Film it with a camera";
    if (filmedOak) {
      filmedOak = false;
      fillWays("scan");
    }
  }
  $("buildFilm").addEventListener("click", async () => {
    if (filming) return stopFilming();
    // (Apple's Object Capture: its own screen films the object and the model is made on the device, at its real size)
    if ($("buildCamera").value === "object-capture") {
      try {
        buildNote("Object Capture: follow its screen round the object…");
        const r = await ModelAR.capture();
        const object = await ModelView.load(r.glb);
        const info = ModelImport.describe(object);
        const thumb = ModelView.picture(object, 192);
        ModelView.release(object);
        const id = await ModelLibrary.add({ name: `Model ${new Date().toLocaleString()}`, glb: r.glb, source: "object-capture", thumb, info, metresPerUnit: 1 });
        await refresh();
        await open(id);
        buildNote(`Built by Object Capture on this iPhone from ${r.pictures} pictures, at its real size (${r.size.map((v) => (v * 100).toFixed(1)).join(" × ")} cm). Rename it in the list.`, "ok");
      } catch (e) {
        buildNote(e.message === "Stopped." ? "Stopped." : `Object Capture didn't make it: ${e.message || e}`, e.message === "Stopped." ? "" : "error");
      }
      return;
    }
    // (a scan with this phone's own depth: full screen, its depth pictures and places back here)
    if ($("buildCamera").value === "phone-scan") {
      try {
        buildNote("Scanning with the phone's depth…");
        const frames = await ModelAR.scan({ note: (t) => buildNote(t) });
        await ModelCapture.fromDepthScan(frames, { onShot: addThumb, onDepth: () => showShots() });
        buildNote(`${frames.length} depth pictures from the phone, each with where it was: build with "This phone, from its depth scan" for its real size.`, "ok");
        fillWays("scan");
      } catch (e) {
        buildNote(e.message === "Stopped." ? "Stopped." : `The scan didn't work: ${e.message || e}`, e.message === "Stopped." ? "" : "error");
      }
      return;
    }
    const rig = $("buildCamera").value === "rig";
    const kinect = /^kinect:/.test($("buildCamera").value) ? $("buildCamera").value.slice(7) : null;
    const oak = $("buildCamera").value === "oak" || rig || !!kinect; // (a depth camera: an OAK camera or a Kinect)
    let what = kinect ? "the Kinect" : "the OAK camera";
    try {
      $("buildLive").hidden = false;
      $("buildVideo").hidden = oak;
      $("buildOak").hidden = !oak;
      if (oak) {
        let grab = null, id = null;
        if (rig) {
          const pick = $("buildRigCam").value ? JSON.parse($("buildRigCam").value) : null;
          if (!pick) throw new Error("Choose the rig's camera first.");
          what = pick.kinect ? "the rig's Kinect" : "the rig's OAK camera";
          buildNote(`Asking ${what} for its depth…`);
          grab = (widest) => ModelDepth.grabRig(pick.rig, pick.i, widest);
          await grab(64);
        } else if (kinect) {
          buildNote("Finding the Kinect…");
          const cam = await kinectToFilm(kinect);
          if (cam.own) kinectOwn = cam.id;
          grab = (widest) => ModelDepth.grabKinect(widest, cam.id);
        } else {
          buildNote("Finding the OAK camera…");
          const cam = await oakToFilm();
          if (cam.own) oakOwn = cam.id;
          id = cam.id;
        }
        filming = ModelCapture.filmOak($("buildOak"), {
          id,
          grab,
          onShot: addThumb,
          onDepth: () => showShots(),
          onError: (e) => {
            stopFilming();
            buildNote(`${what[0].toUpperCase()}${what.slice(1)} stopped answering: ${e.message || e}`, "error");
          },
        });
        filmedOak = true;
      } else {
        filming = await ModelCapture.film($("buildVideo"), { deviceId: $("buildCamera").value || undefined, onShot: addThumb });
        fillFilmCameras();
      }
      $("buildFilm").setAttribute("aria-pressed", "true");
      $("buildFilm").textContent = "Stop filming";
      // (how far: an OAK-D's depth starts at about 20 cm, a Kinect for Xbox One's at 50 cm, a Kinect for Xbox 360's at 80)
      const away = !/Kinect/.test(what) ? "about half a metre" : /^360-/.test(kinect || "") ? "about a metre" : "about 70 cm";
      buildNote(oak
        ? mode() === "turns"
          ? `Filming with ${what} and its depth: keep it still, ${away} from the object, and turn the object slowly, a full turn (a turntable is best).`
          : `Filming with ${what} and its depth: go slowly all the way round the object, ${away} from it and keeping it in the middle, then round again from higher up.`
        : mode() === "turns"
          ? "Filming: keep the camera still and turn the object slowly, a full turn, then turn it over and go round again. Sharp, changed views are kept by themselves."
          : "Filming: go slowly all the way round the object, then round again from higher up. Sharp, changed views are kept by themselves.");
    } catch (e) {
      $("buildLive").hidden = true;
      if (oakOwn) {
        desktop.oak.streamStop(oakOwn).catch(() => {});
        oakOwn = null;
      }
      if (kinectOwn) {
        desktop.kinect.streamStop(kinectOwn).catch(() => {});
        kinectOwn = null;
      }
      buildNote(`The camera couldn't be started: ${e.message || e}`, "error");
    }
  });
  $("buildCamera").addEventListener("change", async () => {
    showRigCams();
    if (!filming) return;
    stopFilming();
    $("buildFilm").click();
  });
  $("buildOpen").addEventListener("click", () => $("buildInput").click());
  $("buildInput").addEventListener("change", async () => {
    const files = Array.from($("buildInput").files || []);
    $("buildInput").value = "";
    if (!files.length) return;
    stopFilming();
    const video = files.find((f) => /^video\//.test(f.type) || /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(f.name));
    $("buildProgress").hidden = false;
    try {
      if (video) {
        buildNote(`Looking through ${video.name} for sharp views…`);
        await ModelCapture.fromVideo(video, { onShot: addThumb, onProgress: (p) => ($("buildProgress").value = p) });
      }
      const photos = files.filter((f) => f !== video);
      if (photos.length) {
        buildNote(`Opening ${photos.length} photo${photos.length === 1 ? "" : "s"}…`);
        await ModelCapture.fromPhotos(photos, { onShot: addThumb, onProgress: (p) => ($("buildProgress").value = p) });
      }
      buildNote("");
    } catch (e) {
      buildNote(e.message || String(e), "error");
    } finally {
      $("buildProgress").hidden = true;
      showShots();
    }
  });
  $("buildClear").addEventListener("click", () => {
    ModelCapture.clear();
    $("buildStrip").innerHTML = "";
    fillWays();
  });
  $("buildWith").addEventListener("change", () => {
    showShots();
    showHint();
  });
  // The marker mat to print (model-mat.js): saved as a PDF where this device saves files
  $("buildMat").addEventListener("click", async () => {
    try {
      const data = new Uint8Array(await ModelMat.pdf().arrayBuffer());
      const res = await ExportUI.saveFiles({ title: "Save the marker mat", baseName: "hand-tracker-marker-mat", files: [{ format: "pdf", ext: "pdf", data }] });
      if (res && !res.canceled) buildNote("The marker mat is saved: print it at 100% (actual size), check its 10 cm line, then choose \"This device, on the printed marker mat\" to build.", "ok");
    } catch (e) {
      buildNote(`The mat couldn't be saved: ${e.message || e}`, "error");
    }
  });

  $("buildGo").addEventListener("click", async () => {
    if (building) return;
    stopFilming();
    building = true;
    $("buildGo").disabled = $("buildClear").disabled = true;
    $("buildStop").hidden = false;
    $("buildProgress").hidden = false;
    $("buildProgress").value = 0;
    const t0 = Date.now();
    // (the seconds go on every second, not only when the build says something new: a step that says nothing for
    // minutes, as placing the cameras can, looked stalled with its time stopped, 2026-12-07)
    let said = "";
    const sayTime = () => said && buildNote(`${said} (${Math.round((Date.now() - t0) / 1000)} s)`);
    const clock = setInterval(sayTime, 1000);
    try {
      const way = $("buildWith").value;
      let shots = ModelCapture.shots();
      if (mode() === "turns" && way !== "scan" && way !== "mat") {
        buildNote("Painting out what's behind the object…");
        shots = await ModelCapture.flattenBackground(shots, (p) => ($("buildProgress").value = p * 0.02));
      }
      const r = await ModelBuild.build(way, shots, {
        mode: mode(),
        splats: $("buildSplats").hidden ? 0 : Number($("buildSplats").value) || 0,
        onProgress: (p) => {
          $("buildProgress").value = p.progress || 0;
          said = p.message || "";
          sayTime();
        },
      });
      clearInterval(clock);
      const object = await ModelView.load(r.glb);
      const info = ModelImport.describe(object);
      const thumb = ModelView.picture(object, 192);
      ModelView.release(object);
      const id = await ModelLibrary.add({ name: `Model ${new Date().toLocaleString()}`, glb: r.glb, source: r.source, thumb, info, metresPerUnit: r.metresPerUnit || null });
      await refresh();
      await open(id);
      buildNote(`Built. ${r.note}${r.metresPerUnit ? "" : " Set its real size under the model."} Rename it in the list.`, "ok");
      ModelCapture.clear();
      $("buildStrip").innerHTML = "";
      fillWays();
    } catch (e) {
      buildNote(e.message === "Stopped." ? "Stopped." : `It couldn't be built: ${e.message || e}`, e.message === "Stopped." ? "" : "error");
    } finally {
      clearInterval(clock);
      building = false;
      $("buildStop").hidden = true;
      $("buildProgress").hidden = true;
      showShots();
    }
  });
  $("buildStop").addEventListener("click", () => ModelBuild.cancel());

  // ----- Start -----
  ModelLibrary.onChange(() => refresh());
  const started = (async () => {
    await refresh();
    const asked = new URLSearchParams(location.search).get("id");
    const first = (asked && models.find((m) => m.id === asked)) || models.find((m) => m.id === recall(LAST));
    if (first) await open(first.id);
    if (!models.length) status("Open a model from a scanning app or photogrammetry to start.");
  })();

  // 3D Models' own check (the iPhone simulator's: the app launched with -HTSelfTest; the automated checks call it too):
  // a box, as a 3D printing app saves one (an STL), opened as Open model files… opens one, kept in this device's library,
  // listed and read back, shown, saved in every format, then taken out again. Its result goes to the log.
  async function selfTest() {
    await started.catch(() => {});
    const out = { ownApp, back: !!document.querySelector("a.back-link"), devices: !$("devicesMenu").hidden, title: document.title };
    let id = null;
    try {
      const stl = ["solid box"];
      const c = (i) => [i & 1 ? 0.05 : -0.05, i & 2 ? 0.03 : -0.03, i & 4 ? 0.02 : -0.02];
      for (const [a, b, d] of [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]]) {
        stl.push(" facet normal 0 0 0", "  outer loop", ...[a, b, d].map((i) => `   vertex ${c(i).join(" ")}`), "  endloop", " endfacet");
      }
      stl.push("endsolid box");
      const model = await ModelImport.fromFiles([new File([stl.join("\n")], "self-test box.stl")]);
      out.opened = { triangles: model.info.triangles, size: model.info.size };
      id = await ModelLibrary.add({ name: "Self-test box", glb: model.glb, source: "file", thumb: ModelView.picture(model.object, 64), info: model.info, metresPerUnit: null });
      const listed = (await ModelLibrary.list()).some((m) => m.id === id);
      const glb = await ModelLibrary.glb(id);
      out.library = { listed, bytes: glb ? glb.byteLength : 0, same: !!glb && glb.byteLength === model.glb.byteLength };
      out.webgl = !!view;
      if (view) {
        await open(id);
        out.shown = openId === id;
      }
      const saved = await ModelExport.files(glb, ModelExport.FORMATS.map((f) => f.id), "self-test");
      const size = (d) => (typeof d === "string" ? d.length : d ? d.byteLength : 0);
      out.formats = saved.map((f) => `${f.ext}:${size(f.data)}`).join();
      out.ok = ownApp && !out.back && out.opened.triangles === 12 && listed && out.library.same && (!view || out.shown) &&
        ModelExport.FORMATS.every((f) => saved.some((x) => x.format === f.id && size(x.data) > 0));
    } catch (e) {
      out.error = (e && e.message) || String(e);
      out.ok = false;
    } finally {
      if (id) {
        await ModelLibrary.remove(id).catch(() => {});
        await refresh();
      }
    }
    return out;
  }
  if (window.__htSelfTest && ownApp) selfTest().then((out) => console.log("HT-SELFTEST " + JSON.stringify(out)));

  window.ModelsPage = { importFiles, open, view, refresh, selfTest, ownApp, get openId() { return openId; } };
})();
