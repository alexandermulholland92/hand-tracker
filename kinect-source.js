/**
 * kinect-source.js — a Kinect (for Xbox One or Xbox 360) as Hand Tracker's own camera, in the computer apps (the user,
 * 2026-12-02: "Make sure it works with the Kinect too": a 3D model lined up by touch, the Kinect measuring the
 * fingertip, and lined up by itself with its depth, as with an OAK-D). Its helper's pictures (electron/kinect.js) come
 * here; the hands are found on this page (HandTracker.trackExternalImage, as a Kinect's tile does), each with where it
 * is from the Kinect's depth map (kinect-view.js): its palm's place (distance) and its index fingertip's (tipDistance).
 *
 *   KinectSource.available()          // true where the app has Kinects (the computer apps)
 *   KinectSource.known()              // [{ id, name, model }]: the Kinects plugged in, as last listed
 *   await KinectSource.list()         // listed again
 *   await KinectSource.start(id, { size })   // its stream, the hands found here
 *   KinectSource.stop(); KinectSource.isActive(); KinectSource.id()
 *   KinectSource.onStatus(cb)         // cb({ status, message, camera, ... }) as its helper says
 */

(function (global) {
  const desktop = global.desktop;
  let active = null; // { id, view: KinectView, off: [], picture: ImageBitmap }
  let kinects = [];
  let onChange = () => {};
  let latest = []; // (the hands found last: drawn on the picture)
  if (global.HandTracker) HandTracker.onHandLandmarks((data) => (latest = (data && data.hands) || []));

  const available = () => !!(desktop && desktop.kinect && global.KinectView);
  async function list() {
    if (!available()) return [];
    const ok = await desktop.kinect.available().catch(() => null);
    kinects = ok && ok.ok ? await desktop.kinect.list().catch(() => []) : [];
    return kinects;
  }

  // A hand's places from the depth map: its palm's middle (the wrist and the knuckles) and its index fingertip, in mm
  // (x right, y down, z ahead: the unturned picture's axes; HandTracker turns them with the picture).
  function extras(view) {
    const turnBack = (u, v) => global.KinectView.unturn(u, v, HandTracker.getRotation ? HandTracker.getRotation() : 0);
    return (rawList) => rawList.map((raw) => {
      if (!raw || raw.length < 21) return { xyz: null };
      const ids = [0, 5, 9, 13, 17];
      const palm = turnBack(ids.reduce((a, i) => a + raw[i].x, 0) / ids.length, ids.reduce((a, i) => a + raw[i].y, 0) / ids.length);
      const tip = turnBack(raw[8].x, raw[8].y);
      return { xyz: view.at3d(palm[0], palm[1]), tip: view.at3d(tip[0], tip[1]) };
    });
  }

  async function frame({ id, header, jpeg, depth }) {
    if (!active || id !== active.id) return;
    try {
      if (!jpeg) return;
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      if (!active || id !== active.id) return bitmap.close();
      active.view.frame(header, depth);
      // (when it was taken, on this page's clock)
      const when = Number.isFinite(header.u) ? performance.now() - Math.max(0, Date.now() - header.u) : performance.now();
      await HandTracker.trackExternalImage(bitmap, when, extras(active.view));
      HandTracker.drawExternalPicture(bitmap, latest.map((h) => h.imageLandmarks));
      if (active.picture) active.picture.close();
      active.picture = bitmap;
    } catch (err) {
      console.warn("Kinect frame:", err);
    } finally {
      desktop.kinect.shown(id);
    }
  }

  async function start(id, { size } = {}) {
    if (!available()) throw new Error("A Kinect works in Hand Tracker's computer apps.");
    stop();
    if (global.OakSource) global.OakSource.stop();
    const k = kinects.find((x) => x.id === id);
    const name = k ? k.name : /^360-/.test(id) ? "Kinect for Xbox 360" : "Kinect for Xbox One";
    await HandTracker.useExternalSource(name);
    active = { id, view: global.KinectView.create(), off: [], picture: null };
    active.off.push(desktop.kinect.onFrame(frame));
    active.off.push(desktop.kinect.onStatus((s) => {
      if (active && s.id === active.id) onChange(s);
    }));
    await desktop.kinect.streamStart(id, { source: "auto", mics: false, ...(size ? { size } : {}) });
  }

  function stop() {
    if (!active) return;
    const was = active;
    active = null;
    for (const off of was.off) off();
    desktop.kinect.streamStop(was.id).catch(() => {});
    if (was.picture) was.picture.close();
  }

  // Switching to anything else (a webcam, the OAK camera, a window, a video file) ends the Kinect's stream.
  if (global.HandTracker) {
    HandTracker.onSourceChange((camera) => {
      if (active && (camera.source !== "external" || !/Kinect/.test(camera.name || ""))) stop();
    });
  }

  global.KinectSource = {
    available,
    known: () => kinects.slice(),
    list,
    start,
    stop,
    isActive: () => !!active,
    id: () => (active ? active.id : null),
    onStatus: (cb) => (onChange = cb || (() => {})),
  };
})(window);
