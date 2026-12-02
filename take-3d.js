/**
 * take-3d.js — a recorded take played in 3D in the Recording Converter (viewer.js), its hands drawn as Hand Tracker's
 * live 3D view draws them (hand-3d.js), inside the 3D model it was recorded with (the user, 2026-12-01: "Recordings in
 * it": the take's scene_model, from this device's 3D Models, where it was put for the camera then) or one picked here.
 *
 *   const view = Take3D.attach(containerEl, data, { select, note })   // select: a <select> of models; note: an element
 *   view.draw(t)                                                      // the take at t seconds (the player's time)
 */

(function (global) {
  const MAX_GAP_S = 0.5; // a hand not seen for longer than this between two frames is hidden (as the 2D playback)
  const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
  const NAMES = ["thumb", "index", "middle", "ring", "pinky"];

  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const v3 = (p) => ({ x: num(p[0]), y: num(p[1]), z: num(p[2]) });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

  function frameAt(frames, t) {
    let lo = 0, hi = frames.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (num(frames[mid].t) <= t + 1e-9) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }

  // How curled each finger is (0 straight, 1 curled), from how far its tip is from its knuckle against its length:
  // the take doesn't keep the tracker's own, and the grippers follow it.
  function curls(lm) {
    const out = {};
    FINGERS.forEach((f, k) => {
      const length = dist(lm[f[0]], lm[f[1]]) + dist(lm[f[1]], lm[f[2]]) + dist(lm[f[2]], lm[f[3]]);
      const straight = dist(lm[f[0]], lm[f[3]]);
      out[NAMES[k]] = length > 1e-9 ? Math.min(1, Math.max(0, (1 - straight / length) / 0.55)) : 0;
    });
    return out;
  }

  // One hand at time t as the tracker gives it (what Hand3D.update draws), or null when it wasn't seen then.
  function handAt(hand, t) {
    const frames = hand.frames || [];
    const i = frameAt(frames, t);
    if (i < 0 || t - num(frames[i].t) > MAX_GAP_S) return null;
    const f = frames[i];
    if (!Array.isArray(f.joints) || f.joints.length < 21) return null;
    const ee = (hand.trajectories && hand.trajectories.end_effector) || [];
    const landmarks = f.joints.map((j) => v3(j.position || [0, 0, 0]));
    const q = f.joints[0].orientation || [0, 0, 0, 1];
    return {
      handedness: hand.handedness,
      landmarks,
      worldLandmarks: Array.isArray(f.world_joints) && f.world_joints.length === 21 ? f.world_joints.map(v3) : null,
      distance: Array.isArray(f.distance_mm) ? f.distance_mm.map((v) => num(v)) : null,
      features: { worldPosition: ee[i] ? v3(ee[i].slice(1, 4)) : { x: 0.5, y: 0.5, z: 0 }, fingerCurls: curls(landmarks) },
      orientation: { palm: { x: num(q[0]), y: num(q[1]), z: num(q[2]), w: num(q[3], 1) } },
    };
  }

  function attach(container, data, { select = null, note = null } = {}) {
    const H = global.Hand3D;
    if (!H || !global.THREE) return null;
    H.init(container);
    H.setMirror(data.display_mirrored !== false);
    const hands = (data.hands || []).filter((h) => Array.isArray(h.frames) && h.frames.length);
    const real = hands.some((h) => h.frames.some((f) => Array.isArray(f.world_joints)));
    H.setOptions({ shape: real ? "real" : "picture", spin: "off", hold: true });
    const recorded = data.scene_model && typeof data.scene_model === "object" ? data.scene_model : null;
    let shown = null; // { id, object }
    const say = (text, kind = "") => {
      if (!note) return;
      note.textContent = text || "";
      note.className = "canvas-caption" + (kind ? " " + kind : "");
    };

    async function showModel(id, placement) {
      if (shown) {
        H.setModel(null);
        if (global.ModelView) global.ModelView.release(shown.object);
        shown = null;
      }
      if (!id || !global.ModelLibrary) return;
      const entry = await global.ModelLibrary.get(id);
      const glb = entry && (await global.ModelLibrary.glb(id));
      if (!entry || !glb) return;
      const object = await global.ModelView.load(glb);
      object.traverse((o) => {
        if (o.isMesh) for (const m of [].concat(o.material || [])) if (m) m.side = global.THREE.DoubleSide;
        if (o.isPoints && o.material) {
          o.material.size = Math.max(o.material.size || 1, 2.5);
          o.material.sizeAttenuation = false;
        }
      });
      // Where it was when recorded (the same model), else where it was put for the camera that recorded the take,
      // else in front of it.
      const place = placement || (recorded && entry.placements && entry.placements[recorded.camera]) ||
        Object.values(entry.placements || {})[0] || inFront(object, entry);
      H.setModel(object, place);
      shown = { id, object };
    }

    function inFront(object, entry) {
      const T = global.THREE;
      const box = global.ModelView.box(object);
      const size = box.getSize(new T.Vector3());
      const s = entry.metresPerUnit || 0.25 / (Math.max(size.x, size.y, size.z) || 1);
      const q = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI);
      const t = new T.Vector3(0, 0, 0.6).sub(box.getCenter(new T.Vector3()).multiplyScalar(s).applyQuaternion(q));
      return { position: t.toArray(), quaternion: q.toArray(), scale: s };
    }

    (async () => {
      const list = global.ModelLibrary ? await global.ModelLibrary.list().catch(() => []) : [];
      // The model it was recorded with: by its id, or one of the same name (added again on this device).
      const match = recorded && (list.find((m) => m.id === recorded.id) || list.find((m) => m.name === recorded.name));
      if (select) {
        select.innerHTML = "";
        select.appendChild(new Option("None", ""));
        for (const m of list) select.appendChild(new Option(m.name + (match && m.id === match.id ? " (recorded with it)" : ""), m.id));
        select.value = match ? match.id : "";
        select.onchange = () => showModel(select.value, match && select.value === match.id && recorded ? recorded.placement : null);
      }
      if (match) {
        await showModel(match.id, recorded.placement);
        say(`Inside ${match.name}, where it was while this was recorded.${real ? "" : " (This take has no real-size hands: they're placed from the picture.)"}`);
      } else if (recorded) {
        say(`Recorded with the 3D model “${recorded.name}”, which isn't on this device. Add its file in 3D Models (with the same name) to play the take inside it.`, "warn");
      } else {
        say(list.length ? "Pick a 3D model to see the take inside it." : "");
      }
    })();

    return {
      draw(t) {
        H.update(hands.map((h) => handAt(h, t)).filter(Boolean));
      },
    };
  }

  global.Take3D = { attach, handAt };
})(window);
