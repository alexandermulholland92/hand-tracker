/**
 * model-place.js — a 3D model from this device's library (model-library.js: a scan of an object or a room) shown with
 * the live hands in Hand Tracker's 3D view (hand-3d.js), lined up with the real scene (the user, 2026-12-01: "Hands
 * inside it, live", lined up both ways: by touch, then fine-tuned by hand):
 *   - by hand: Move, Turn and Resize put a gizmo on the model, dragged with the mouse;
 *   - by touch: spots marked on the model (Mark spots: click it) are touched one after another with the index
 *     fingertip on the real object, held still a moment each, with a depth camera (an OAK-D or a Kinect) measuring the hand; the
 *     model is then moved, turned and sized to fit them (Horn's closed-form fit, its scale included).
 * Where it sits is kept with the model, for each camera (its placements), and recorded with motion capture
 * (sceneInfo, app.js: the Recording Converter plays the take inside it). "Real size" is switched on with a model:
 * that's how the hands are placed in the camera's space (metres).
 *
 *   ModelPlace.update(hands, camera)   // each frame (app.js)
 *   ModelPlace.sceneInfo()             -> { id, name, camera, placement, metres_per_unit } | null
 */

(function () {
  const $ = (id) => document.getElementById(id);
  const sel = $("model3d");
  if (!sel || !window.Hand3D || !window.ModelLibrary) return;
  const remember = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  const HOLD_MS = 700;        // a fingertip held still this long on a spot ...
  const STILL_M = 0.006;      // ... within this (m) of where it was: that spot touched
  const AWAY_M = 0.03;        // the next spot only after the fingertip has moved this far from the last
  const NO_DEPTH_MS = 2500;   // no depth camera's measurement this long after asking: it can't be done here

  let entry = null;           // the model shown (its library entry)
  let object = null;          // its three.js scene
  let localBox = null;        // its bounds in its own units (before it's placed)
  let camKey = "";
  let editMode = null;        // "translate" | "rotate" | "scale" | "mark" | null
  let touch = null;           // lining up by touch: { i, samples, points, away, started, lastDepth }
  let loading = 0;

  const note = (text, kind = "") => {
    const el = $("modelNote");
    el.hidden = !text;
    el.textContent = text || "";
    el.className = "viz3d-caption" + (kind ? " " + kind : "");
  };

  function keyOf(cam) {
    if (!cam) return "default";
    return `${cam.source || "camera"}:${cam.name || cam.deviceId || ""}`.slice(0, 160);
  }

  // ----- The list of models -----
  async function fill() {
    let list = [];
    try {
      list = await ModelLibrary.list();
    } catch {}
    const want = entry ? entry.id : recall("model3d");
    sel.innerHTML = "";
    sel.appendChild(new Option("None", ""));
    for (const m of list) sel.appendChild(new Option(m.name, m.id));
    sel.appendChild(new Option("Open 3D Models…", "#open"));
    sel.value = list.some((m) => m.id === want) ? want : "";
    if (entry && !list.some((m) => m.id === entry.id)) show("");
    return list;
  }

  // In front of the camera, upright (the model's up the camera's up), its real size or 25 cm across.
  function defaultPlacement(e) {
    const T = THREE;
    const box = localBox || new T.Box3(new T.Vector3(-0.5, -0.5, -0.5), new T.Vector3(0.5, 0.5, 0.5));
    const size = box.getSize(new T.Vector3());
    const middle = box.getCenter(new T.Vector3());
    const s = e.metresPerUnit || 0.25 / (Math.max(size.x, size.y, size.z) || 1);
    const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI);
    const t = new T.Vector3(0, 0, 0.6).sub(middle.multiplyScalar(s).applyQuaternion(q));
    return { position: t.toArray(), quaternion: q.toArray(), scale: s };
  }

  async function show(id) {
    const ticket = ++loading;
    stopTouch();
    setEdit(null);
    if (object) {
      Hand3D.setModel(null);
      ModelView.release(object);
      object = null;
    }
    entry = null;
    $("modelTools").hidden = true;
    note("");
    remember("model3d", id || null);
    if (!id) return;
    const e = await ModelLibrary.get(id);
    const glb = e && (await ModelLibrary.glb(id));
    if (ticket !== loading) return;
    if (!e || !glb) {
      note("That model isn't on this device any more.", "error");
      fill();
      return;
    }
    try {
      const obj = await ModelView.load(glb);
      if (ticket !== loading) return ModelView.release(obj);
      obj.traverse((o) => {
        if (o.isMesh) for (const m of [].concat(o.material || [])) if (m) m.side = THREE.DoubleSide;
        if (o.isPoints && o.material) {
          o.material.size = Math.max(o.material.size || 1, 2.5);
          o.material.sizeAttenuation = false;
        }
      });
      object = obj;
      entry = e;
      localBox = ModelView.box(obj);
      Hand3D.setModel(obj, (e.placements || {})[camKey] || defaultPlacement(e));
      Hand3D.setMarks(e.marks || []);
      $("modelTools").hidden = false;
      // (the hands in the camera's space, as the model is)
      const shape = $("shape3d");
      if (shape && shape.value !== "real") {
        shape.value = "real";
        shape.dispatchEvent(new Event("change"));
      }
      note(e.placements && e.placements[camKey]
        ? `${e.name}, where it was put for this camera.`
        : `${e.name} is in front of the camera. Line it up: Move, Turn and Resize it with the mouse, or mark 3 or more spots on it and touch them on the real object (Line up by touch, with a depth camera).`);
    } catch (err) {
      note(err.message || String(err), "error");
    }
  }

  async function save(placement) {
    if (!entry || !placement) return;
    const placements = { ...(entry.placements || {}), [camKey]: placement };
    try {
      entry = await ModelLibrary.update(entry.id, { placements });
    } catch (e) {
      note(`Where it is couldn't be kept: ${e.message}`, "error");
    }
  }
  Hand3D.onModelMoved((p) => save(p));

  sel.addEventListener("change", () => {
    if (sel.value === "#open") {
      sel.value = entry ? entry.id : "";
      // (the phone apps: the page in place, as their 3D Models link)
      const cap = window.Capacitor;
      if (window.mobile || (cap && cap.isNativePlatform && cap.isNativePlatform())) location.href = "models.html";
      else window.open("models.html", "_blank");
      return;
    }
    show(sel.value);
  });

  // ----- Move, Turn, Resize, Mark spots -----
  const EDIT_BUTTONS = { translate: "modelMove", rotate: "modelTurn", scale: "modelSize", mark: "modelMark" };
  function setEdit(mode) {
    editMode = mode;
    for (const [m, id] of Object.entries(EDIT_BUTTONS)) $(id).setAttribute("aria-pressed", String(m === mode));
    Hand3D.editModel(mode && mode !== "mark" ? mode : null);
    if (mode === "mark") note("Click spots on the model to mark them: 3 or more, spread apart, at corners or edges you can touch on the real object. Click a mark again to take it away.");
  }
  for (const [m, id] of Object.entries(EDIT_BUTTONS)) {
    $(id).addEventListener("click", () => {
      stopTouch();
      setEdit(editMode === m ? null : m);
    });
  }
  $("modelReset").addEventListener("click", async () => {
    if (!entry || !object) return;
    stopTouch();
    const p = defaultPlacement(entry);
    Hand3D.setPlacement(p);
    await save(p);
    note("Back in front of the camera.");
  });

  // Marks: a click (not a drag) on the 3D view, on the model.
  const canvasOf = () => (Hand3D.getCanvas && Hand3D.getCanvas()) || null;
  let downAt = null;
  document.addEventListener("pointerdown", (e) => {
    if (editMode === "mark" && e.target === canvasOf()) downAt = { x: e.clientX, y: e.clientY };
  }, true);
  document.addEventListener("pointerup", async (e) => {
    if (editMode !== "mark" || !downAt || e.target !== canvasOf() || !entry) return;
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
    downAt = null;
    if (moved > 5) return;
    const marks = (entry.marks || []).slice();
    // (near a mark on the screen: that mark taken away)
    const near = markNear(e.clientX, e.clientY, marks);
    if (near >= 0) marks.splice(near, 1);
    else {
      const p = Hand3D.pick(e.clientX, e.clientY);
      if (!p) return;
      marks.push(p);
    }
    entry = await ModelLibrary.update(entry.id, { marks });
    Hand3D.setMarks(marks);
    note(`${marks.length} spot${marks.length === 1 ? "" : "s"} marked${marks.length < 3 ? ` (${3 - marks.length} more for lining it up by touch)` : ": Line up by touch is ready"}.`);
  }, true);

  function markNear(x, y, marks) {
    const canvas = canvasOf();
    if (!canvas || !object || !marks.length) return -1;
    const rect = canvas.getBoundingClientRect();
    const cam = Hand3D._camera && Hand3D._camera();
    if (!cam) return -1;
    let best = -1, bestD = 14;
    marks.forEach((m, i) => {
      const v = object.localToWorld(new THREE.Vector3().fromArray(m)).project(cam);
      const sx = rect.left + ((v.x + 1) / 2) * rect.width;
      const sy = rect.top + ((1 - v.y) / 2) * rect.height;
      const d = Math.hypot(sx - x, sy - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  // ----- Lining it up by itself: the OAK camera's depth (model-depth.js; the user, 2026-12-01: "Utilize the oak
  // cameras depth sensor for better measurements", their choice "Line up by itself") -----
  let autoRunning = false;
  $("modelAuto").addEventListener("click", async () => {
    if (!entry || !object || autoRunning) return;
    stopTouch();
    setEdit(null);
    // (a depth camera as Hand Tracker's camera: an OAK-D, or a Kinect, the user's "Make sure it works with the Kinect too")
    const kinect = !!(window.KinectSource && KinectSource.isActive());
    if (!window.ModelDepth || (!kinect && (!window.OakSource || !OakSource.isActive()))) {
      note("Lining up by itself measures the object with a depth camera: pick an OAK-D camera or a Kinect as Hand Tracker's camera. With this camera, line the model up by hand (Move, Turn, Resize).", "error");
      return;
    }
    autoRunning = true;
    $("modelAuto").disabled = true;
    try {
      note("Measuring the object with the camera's depth…");
      const frame = kinect ? await ModelDepth.grabKinect(320, KinectSource.id()) : await ModelDepth.grab(320);
      const fit = await ModelDepth.lineUp(object, Hand3D.getPlacement(), frame, {
        metresPerUnit: entry.metresPerUnit || null,
        onProgress: (p) => note(`Fitting the model to what the camera measures… ${Math.round(p * 100)}%`),
      });
      if (!(fit.share > 0.25) || !(fit.error < 0.02)) {
        note(`It didn't fit well (${(fit.error * 1000).toFixed(0)} mm apart on average, ${Math.round(fit.share * 100)}% matched): put the model roughly where the object is (Move, Turn), make sure the camera sees the object, then try again.`, "error");
        return;
      }
      Hand3D.setPlacement(fit.placement);
      await save(fit.placement);
      if (!entry.metresPerUnit) entry = await ModelLibrary.update(entry.id, { metresPerUnit: fit.placement.scale });
      note(`Lined up by itself: its surface is on average ${(fit.error * 1000).toFixed(1)} mm from what the camera measures (${Math.round(fit.share * 100)}% of what it sees matched).`, fit.error < 0.008 ? "ok" : "");
    } catch (e) {
      note(`It couldn't be lined up: ${e.message || e}`, "error");
    } finally {
      autoRunning = false;
      $("modelAuto").disabled = false;
    }
  });

  // ----- Lining it up by touch -----
  function stopTouch(message) {
    if (!touch) return;
    touch = null;
    $("modelTouch").setAttribute("aria-pressed", "false");
    Hand3D.setTouch(null);
    if (entry) Hand3D.setMarks(entry.marks || []);
    if (message) note(message);
  }

  $("modelTouch").addEventListener("click", () => {
    if (touch) return stopTouch("Lining up by touch stopped.");
    if (!entry) return;
    const marks = entry.marks || [];
    if (marks.length < 3) {
      setEdit("mark");
      note(`Mark ${3 - marks.length} more spot${3 - marks.length === 1 ? "" : "s"} on the model first (click it), at places you can touch on the real object.`);
      return;
    }
    setEdit(null);
    touch = { i: 0, samples: [], points: [], away: true, started: performance.now(), lastDepth: 0 };
    $("modelTouch").setAttribute("aria-pressed", "true");
    Hand3D.setMarks(marks, 0, 0);
    note(`Touch spot 1 of ${marks.length} (yellow) on the real object with your index fingertip, and hold it still a moment.`);
  });

  function touchFrame(hands) {
    const now = performance.now();
    const tips = (hands || []).map((h) => Hand3D.fingertip(h)).filter(Boolean);
    if (tips.length) touch.lastDepth = now;
    else if (now - Math.max(touch.lastDepth, touch.started) > NO_DEPTH_MS && !touch.lastDepth) {
      stopTouch();
      note("Lining up by touch needs a depth camera measuring your hand (an OAK-D or a Kinect: pick it as the camera). With this camera, line the model up with Move, Turn and Resize.", "error");
      return;
    }
    const tip = tips[0] || null;
    Hand3D.setTouch(tip);
    // (a frame without the hand, a moment's dropout, doesn't start the hold again: only its last HOLD_MS counts)
    if (!tip) return;
    const last = touch.points[touch.points.length - 1];
    if (!touch.away) {
      if (!last || Math.hypot(tip[0] - last[0], tip[1] - last[1], tip[2] - last[2]) > AWAY_M) touch.away = true;
      return;
    }
    touch.samples.push({ t: now, p: tip });
    while (touch.samples.length && now - touch.samples[0].t > HOLD_MS) touch.samples.shift();
    if (touch.samples.length < 5 || now - touch.samples[0].t < HOLD_MS * 0.8) return;
    const mean = [0, 1, 2].map((k) => touch.samples.reduce((s, x) => s + x.p[k], 0) / touch.samples.length);
    const spread = Math.max(...touch.samples.map((x) => Math.hypot(x.p[0] - mean[0], x.p[1] - mean[1], x.p[2] - mean[2])));
    if (spread > STILL_M) return;
    touch.points.push(mean);
    touch.samples = [];
    touch.away = false;
    const marks = entry.marks || [];
    touch.i++;
    if (touch.i < marks.length) {
      Hand3D.setMarks(marks, touch.i, touch.i);
      note(`Spot ${touch.i} touched. Now spot ${touch.i + 1} of ${marks.length} (yellow).`);
      return;
    }
    finishTouch(marks, touch.points);
  }

  async function finishTouch(marks, points) {
    stopTouch();
    const fit = similarity(marks, points);
    if (!fit) {
      note("The spots touched don't fit the marks (were they touched in order, and spread apart?). Try again.", "error");
      return;
    }
    Hand3D.setPlacement(fit.placement);
    await save(fit.placement);
    // (its real size, now known, if it wasn't)
    if (entry && !entry.metresPerUnit) entry = await ModelLibrary.update(entry.id, { metresPerUnit: fit.placement.scale });
    note(`Lined up: the touched spots are on average ${(fit.error * 1000).toFixed(0)} mm from the marks. Fine-tune with Move, Turn and Resize if needed.`, fit.error < 0.015 ? "ok" : "");
  }

  // Horn's closed-form fit (its scale too): the model's marks (its own units) onto the spots touched (metres).
  function similarity(from, to) {
    const n = Math.min(from.length, to.length);
    if (n < 3) return null;
    const mean = (ps) => [0, 1, 2].map((k) => ps.reduce((s, p) => s + p[k], 0) / ps.length);
    const a = from.slice(0, n), b = to.slice(0, n);
    const ca = mean(a), cb = mean(b);
    const A = a.map((p) => p.map((v, k) => v - ca[k])), B = b.map((p) => p.map((v, k) => v - cb[k]));
    const sa = A.reduce((s, p) => s + p[0] * p[0] + p[1] * p[1] + p[2] * p[2], 0);
    const sb = B.reduce((s, p) => s + p[0] * p[0] + p[1] * p[1] + p[2] * p[2], 0);
    if (sa < 1e-18 || sb < 1e-12) return null;
    const scale = Math.sqrt(sb / sa);
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < n; i++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += A[i][r] * B[i][c];
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
    const N = [
      [xx + yy + zz, yz - zy, zx - xz, xy - yx],
      [yz - zy, xx - yy - zz, xy + yx, zx + xz],
      [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
      [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
    ];
    const [w, x, y, z] = largestEigenvector(N);
    const q = new THREE.Quaternion(x, y, z, w).normalize();
    const t = new THREE.Vector3().fromArray(cb).sub(new THREE.Vector3().fromArray(ca).multiplyScalar(scale).applyQuaternion(q));
    let err = 0;
    for (let i = 0; i < n; i++) {
      const p = new THREE.Vector3().fromArray(a[i]).multiplyScalar(scale).applyQuaternion(q).add(t);
      err += p.distanceTo(new THREE.Vector3().fromArray(b[i]));
    }
    return { placement: { position: t.toArray(), quaternion: q.toArray(), scale }, error: err / n };
  }

  // The eigenvector of a symmetric 4x4 matrix's largest eigenvalue (Jacobi's method).
  function largestEigenvector(M) {
    const a = M.map((r) => r.slice());
    const v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
      if (off < 1e-22) break;
      for (let p = 0; p < 4; p++) {
        for (let q = p + 1; q < 4; q++) {
          if (Math.abs(a[p][q]) < 1e-30) continue;
          const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
          const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1), s = t * c;
          for (let k = 0; k < 4; k++) {
            const akp = a[k][p], akq = a[k][q];
            a[k][p] = c * akp - s * akq;
            a[k][q] = s * akp + c * akq;
          }
          for (let k = 0; k < 4; k++) {
            const apk = a[p][k], aqk = a[q][k];
            a[p][k] = c * apk - s * aqk;
            a[q][k] = s * apk + c * aqk;
          }
          for (let k = 0; k < 4; k++) {
            const vkp = v[k][p], vkq = v[k][q];
            v[k][p] = c * vkp - s * vkq;
            v[k][q] = s * vkp + c * vkq;
          }
        }
      }
    }
    let best = 0;
    for (let i = 1; i < 4; i++) if (a[i][i] > a[best][best]) best = i;
    return [v[0][best], v[1][best], v[2][best], v[3][best]];
  }

  // ----- Each frame -----
  function update(hands, cam) {
    const key = keyOf(cam);
    if (key !== camKey) {
      camKey = key;
      // (another camera: where the model was put for it, or in front of it)
      if (entry && object) Hand3D.setPlacement((entry.placements || {})[camKey] || defaultPlacement(entry));
    }
    if (touch && entry) touchFrame(hands);
  }

  function sceneInfo() {
    if (!entry || !object) return null;
    return { id: entry.id, name: entry.name, camera: camKey, placement: Hand3D.getPlacement(), metres_per_unit: entry.metresPerUnit || null };
  }

  ModelLibrary.onChange(() => fill());
  // The model shown last, once the 3D view is there (app.js starts it).
  fill().then(async (list) => {
    const want = recall("model3d");
    if (!want || !list.some((m) => m.id === want)) return;
    for (let i = 0; i < 300 && !Hand3D.getCanvas(); i++) await new Promise((r) => setTimeout(r, 100));
    if (Hand3D.getCanvas()) show(want);
  });

  window.ModelPlace = { update, sceneInfo, similarity, show, _defaultPlacement: defaultPlacement };
})();
