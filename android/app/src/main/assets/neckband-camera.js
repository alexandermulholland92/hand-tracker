/**
 * neckband-camera.js — the camera of VITURE's Pro Neckband as an ordinary camera of the page's. NeckbandCamera.java opens
 * it, and puts this into each page as it starts, on a neckband only: with `camera`, what the camera is ({ id, name, width,
 * height, frameRate }), and `neckbandCamera`, the page's line to it.
 *
 * navigator.mediaDevices lists it (enumerateDevices) and opens it (getUserMedia: by its deviceId, or whichever camera is
 * asked for while no other is plugged in). Its track is a real one (MediaStreamTrackGenerator), so recordings, calls and
 * the rest take it as they do any. Each picture is asked for once the last one is in the track: none pile up while the
 * page is busy finding hands.
 */
"use strict";
const media = navigator.mediaDevices;
const real = media && { list: media.enumerateDevices.bind(media), open: media.getUserMedia.bind(media) };
const COLOURS = { primaries: "smpte170m", transfer: "smpte170m", matrix: "smpte170m", fullRange: true }; // (Android's cameras')
const NAMES = { 403: "NotAllowedError" };
const openings = new Map(); // its number (`who`) -> what's done with what it's told
const say = (what) => neckbandCamera.postMessage(JSON.stringify(what));
const asked = (c, otherwise) => (typeof c === "number" ? c : (c && (c.exact || c.ideal || c.max || c.min)) || otherwise);
const failed = (status, why) => Object.assign(new DOMException(why, NAMES[status] || "NotReadableError"), status === 409 ? { say: why } : {});

if (media && typeof MediaStreamTrackGenerator !== "undefined") {
  // A picture (NV12, and at its end whose it is, its width, its height and its time), or why there's none.
  neckbandCamera.onmessage = ({ data }) => {
    if (typeof data === "string") data = JSON.parse(data);
    else {
      const end = new DataView(data, data.byteLength - 20);
      data = { who: end.getInt32(0), width: end.getInt32(4), height: end.getInt32(8), at: Number(end.getBigInt64(12)), picture: data };
    }
    const told = openings.get(data.who);
    if (told) told(data);
  };

  media.enumerateDevices = async () => {
    const own = { deviceId: camera.id, groupId: "", kind: "videoinput", label: camera.name };
    return [...(await real.list()), { ...own, toJSON: () => own }];
  };

  media.getUserMedia = async (want = {}) => {
    if (!(await meant(want.video))) return real.open(want);
    const sound = want.audio ? await real.open({ audio: want.audio }) : null;
    try {
      return new MediaStream([await open(want.video), ...(sound ? sound.getTracks() : [])]);
    } catch (err) {
      if (sound) for (const t of sound.getTracks()) t.stop();
      throw err;
    }
  };
}

// Whether it's the one meant: by its number, or any camera at all while no other is there.
async function meant(video) {
  if (!video || video.mandatory) return false;
  const id = video.deviceId;
  if ([id && (id.exact || id.ideal || id)].flat().includes(camera.id)) return true;
  return !(id && id.exact) && !(await real.list()).some((d) => d.kind === "videoinput");
}

async function open(video) {
  // Android asks the person, the first time. (Capacitor answers the app's own page only, not one in a frame of it.)
  let app = null;
  try {
    app = window.top.Capacitor;
  } catch {
    // (a page of another address around it)
  }
  const allow = app && app.Plugins && app.Plugins.NeckbandCamera;
  if (allow && !(await allow.allow()).ok) throw failed(403, "Permission denied");

  const track = new MediaStreamTrackGenerator({ kind: "video" }), into = track.writable.getWriter();
  const who = Math.floor(Math.random() * 2 ** 31);
  const ask = { who, w: asked(video.width, 640), fps: Math.min(camera.frameRate, asked(video.frameRate, camera.frameRate)) };
  const now = { width: 0, height: 0 };
  const stop = track.stop.bind(track);
  const close = () => say({ who, close: true });
  const next = () => openings.has(who) && say(ask);
  const end = (lost) => {
    if (!openings.delete(who)) return;
    removeEventListener("pagehide", close);
    close();
    stop();
    if (lost) track.dispatchEvent(new Event("ended"));
  };
  addEventListener("pagehide", close);
  await new Promise((ok, no) => {
    openings.set(who, ({ picture, width, height, at, status, why }) => {
      if (picture) {
        const frame = new VideoFrame(picture, { format: "NV12", codedWidth: width, codedHeight: height, timestamp: at, colorSpace: COLOURS, transfer: [picture] });
        into.write(frame).then(next, () => frame.close()); // (not taken: the track has been stopped)
        Object.assign(now, { width, height });
        return ok();
      }
      if (!now.width) return end(), no(failed(status, why));
      // (taken away: behind another app it's Android's doing, and it comes back with the page)
      if (document.hidden) document.addEventListener("visibilitychange", next, { once: true });
      else end(true);
    });
    next();
  });
  const about = () => ({ deviceId: camera.id, groupId: "", facingMode: "environment", resizeMode: "none", ...now, aspectRatio: now.width / now.height, frameRate: ask.fps });
  const own = {
    label: camera.name,
    stop: () => end(false),
    getSettings: about,
    getCapabilities: () => ({ deviceId: camera.id, groupId: "", facingMode: ["environment"], resizeMode: ["none"], width: { min: 1, max: camera.width }, height: { min: 1, max: camera.height }, frameRate: { min: 1, max: camera.frameRate } }),
    applyConstraints: async (c = {}) => {
      ask.w = asked(c.width, ask.w);
      ask.fps = Math.min(camera.frameRate, asked(c.frameRate, ask.fps));
    },
  };
  for (const [name, value] of Object.entries(own)) Object.defineProperty(track, name, { value, configurable: true });
  return track;
}
