/**
 * model-capture.js — the pictures a 3D model is built from (3D Models' "Build a model", 2026-12-01): filmed with a
 * camera, taken from a video, or opened as photos; only sharp ones kept, and only when the view has changed since the
 * last (filmed or from a video). Either way of filming (the user's choice, "Both"):
 *   "moves"  the camera moves around the object, which stays still: the pictures as they are
 *   "turns"  the object turns (on a turntable, or in your hand) in front of a camera that stays still: what doesn't
 *            change from picture to picture (the room behind it) is painted out flat grey before building, so the
 *            builder sees an object with the camera going round it (as photogrammetry needs)
 *
 *   const shots = ModelCapture.shots()                        // [{ blob (JPEG), thumb (data URL), sharpness, width, height, depth? }]
 *   const film = await ModelCapture.film(videoEl, { deviceId, onShot })   film.stop()
 *   const film = ModelCapture.filmOak(imgEl, { id, grab, onShot, onDepth, onError })   film.stop()   (an OAK camera's
 *        pictures, each with the depth it measured with it; shots keep theirs as depth { w, h, data }: the computer
 *        apps' own OAK cameras, by id, or grab(widest), each picture another way: a rig's, ModelDepth.grabRig)
 *   ModelCapture.depthFrames()   // every depth picture filmed with an OAK camera, for a depth scan (model-scan.js)
 *   await ModelCapture.fromDepthScan(frames, { onShot, onDepth })   a scan made elsewhere (the Android app's ARCore, the
 *        browser's WebXR): its depth pictures, each with where the camera was (pose), kept for a depth scan, and its
 *        sharp, changed colour pictures kept as shots with their depth
 *   ModelCapture.readDepthScan(bytes)  -> frames: the Android app's scan file (ArScanActivity.java's layout)
 *   await ModelCapture.fromVideo(file, { onShot, onProgress, max })
 *   await ModelCapture.fromPhotos(files, { onShot, onProgress })
 *   await ModelCapture.flattenBackground(shots, onProgress)  -> shots with the still background painted out
 *   ModelCapture.clear()
 */

(function (global) {
  const MAX_SIDE = 1600;       // pictures kept up to this big (the builders use them so)
  const MAX_SHOTS = 160;
  const EVERY_MS = 250;        // a filmed frame looked at this often ...
  const MIN_GAP_MS = 450;      // ... one kept at most this often ...
  const CHANGED = 5;           // ... when its small grey copy differs from the last kept one's by this much (0-255) ...
  const SHARP = 0.6;           // ... and it's at least this sharp, against the recent ones' middle sharpness
  const MAX_DEPTH = 300;       // an OAK camera's depth pictures kept for a scan (a minute's) ...
  const DEPTH_EVERY_MS = 200;  // ... one asked for at most this often ...
  const DEPTH_WIDEST = 640;    // ... at most this wide (the camera's own depth is about this: no finer, and twice what
                               //     320 gives in each direction, which a small object needs to be followed by)
  let list = [];
  let depthList = [];

  const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });

  // A frame (video, image, bitmap) as a picture at most MAX_SIDE across, its sharpness (the variance of a Laplacian of
  // a 320-wide grey copy) and a 64 x 48 grey copy (to tell whether the view has changed).
  function grab(source, w, h) {
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = canvas(Math.round(w * k), Math.round(h * k));
    c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
    const sw = 320, sh = Math.max(1, Math.round((320 * h) / w));
    const s = canvas(sw, sh);
    const g = s.getContext("2d", { willReadFrequently: true });
    g.drawImage(c, 0, 0, sw, sh);
    const px = g.getImageData(0, 0, sw, sh).data;
    const gray = new Float32Array(sw * sh);
    for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    let sum = 0, sum2 = 0, n = 0;
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const i = y * sw + x;
        const lap = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - sw] - gray[i + sw];
        sum += lap;
        sum2 += lap * lap;
        n++;
      }
    }
    const sharpness = n ? sum2 / n - (sum / n) ** 2 : 0;
    const tiny = new Float32Array(64 * 48);
    for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) tiny[y * 64 + x] = gray[Math.floor((y * sh) / 48) * sw + Math.floor((x * sw) / 64)];
    return { canvas: c, sharpness, tiny };
  }

  const differs = (a, b) => {
    if (!a || !b) return Infinity;
    let d = 0;
    for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
    return d / a.length;
  };

  async function keep(g, onShot, depth = null) {
    if (list.length >= MAX_SHOTS) return false;
    const blob = await new Promise((r) => g.canvas.toBlob(r, "image/jpeg", 0.92));
    const t = canvas(96, Math.round((96 * g.canvas.height) / g.canvas.width));
    t.getContext("2d").drawImage(g.canvas, 0, 0, t.width, t.height);
    const shot = { blob, thumb: t.toDataURL("image/jpeg", 0.7), sharpness: g.sharpness, width: g.canvas.width, height: g.canvas.height, tiny: g.tiny };
    if (depth) shot.depth = depth;
    list.push(shot);
    if (onShot) onShot(shot, list.length);
    return true;
  }

  // The sharpness a picture must reach: SHARP of the middle of the recent ones'.
  function sharpEnough(recent, s) {
    if (recent.length < 4) return true;
    const sorted = recent.slice().sort((a, b) => a - b);
    return s >= sorted[Math.floor(sorted.length / 2)] * SHARP;
  }

  async function film(video, { deviceId, facing, onShot } = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: facing || "environment" }), width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    let alive = true, last = null, lastAt = 0;
    const recent = [];
    const tick = async () => {
      if (!alive) return;
      if (video.videoWidth && list.length < MAX_SHOTS) {
        const g = grab(video, video.videoWidth, video.videoHeight);
        recent.push(g.sharpness);
        if (recent.length > 20) recent.shift();
        const now = performance.now();
        if (now - lastAt >= MIN_GAP_MS && sharpEnough(recent, g.sharpness) && differs(g.tiny, last) >= CHANGED) {
          if (await keep(g, onShot)) {
            last = g.tiny;
            lastAt = now;
          }
        }
      }
      if (alive) setTimeout(tick, EVERY_MS);
    };
    tick();
    return {
      stream,
      stop() {
        alive = false;
        for (const t of stream.getTracks()) t.stop();
        video.srcObject = null;
      },
    };
  }

  // An OAK camera's pictures (the computer apps: its id, or the main window's camera), each with the depth it measured
  // with it, lined up with it (model-depth.js's grab): each shown in img; every one kept for a depth scan (up to
  // MAX_DEPTH); the sharp, changed ones (as film's) kept as the builders' pictures, with their depth (COLMAP's model's
  // real size from it). onError(e) when the camera stops answering.
  function filmOak(img, { id = null, grab: get = null, onShot, onDepth, onError } = {}) {
    let alive = true, last = null, lastAt = 0, url = null, failures = 0;
    const next = get || ((widest) => global.ModelDepth.grab(widest, id));
    const recent = [];
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      while (alive) {
        const started = performance.now();
        let d;
        try {
          d = await next(DEPTH_WIDEST);
          failures = 0;
        } catch (e) {
          if (!alive) return;
          if (++failures >= 3) {
            alive = false;
            if (onError) onError(e);
            return;
          }
          await wait(400);
          continue;
        }
        if (!alive) return;
        if (d.colour) {
          const next = URL.createObjectURL(d.colour);
          img.src = next;
          if (url) URL.revokeObjectURL(url);
          url = next;
        }
        if (depthList.length < MAX_DEPTH) {
          depthList.push({ w: d.w, h: d.h, fx: d.fx, fy: d.fy, cx: d.cx, cy: d.cy, u: d.u, depth: d.depth, colour: d.colour });
          if (onDepth) onDepth(depthList.length, MAX_DEPTH);
        }
        if (d.colour && list.length < MAX_SHOTS) {
          try {
            const bmp = await createImageBitmap(d.colour);
            const g = grab(bmp, bmp.width, bmp.height);
            if (bmp.close) bmp.close();
            recent.push(g.sharpness);
            if (recent.length > 20) recent.shift();
            const now = performance.now();
            if (now - lastAt >= MIN_GAP_MS && sharpEnough(recent, g.sharpness) && differs(g.tiny, last) >= CHANGED) {
              if (await keep(g, onShot, { w: d.w, h: d.h, data: d.depth })) {
                last = g.tiny;
                lastAt = now;
              }
            }
          } catch {}
        }
        const left = DEPTH_EVERY_MS - (performance.now() - started);
        if (left > 0) await wait(left);
      }
    })();
    return {
      stop() {
        alive = false;
      },
    };
  }

  // A video's frames, looked at evenly through it (about 3 times as many as kept), the sharp and changed ones kept.
  async function fromVideo(file, { onShot, onProgress, max = 120 } = {}) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.src = URL.createObjectURL(file);
    video.load(); // (an iPhone reads only a video's length, and never its pictures, until it's told to load or play)
    try {
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () => reject(new Error(`${file.name || "That video"} can't be played here (convert it to MP4 first, in the Recording Converter).`));
      });
      const duration = video.duration;
      if (!(duration > 0)) throw new Error("That video has no length.");
      const looks = Math.min(600, Math.max(30, Math.round(max * 3)));
      const seek = (t) => new Promise((r) => {
        video.onseeked = r;
        video.currentTime = t;
      });
      let last = null;
      const recent = [];
      for (let i = 0; i < looks && list.length < MAX_SHOTS; i++) {
        await seek((duration * (i + 0.5)) / looks);
        const g = grab(video, video.videoWidth, video.videoHeight);
        recent.push(g.sharpness);
        if (recent.length > 20) recent.shift();
        if (sharpEnough(recent, g.sharpness) && differs(g.tiny, last) >= CHANGED) {
          await keep(g, onShot);
          last = g.tiny;
        }
        if (onProgress) onProgress((i + 1) / looks);
      }
    } finally {
      URL.revokeObjectURL(video.src);
    }
    return list;
  }

  async function fromPhotos(files, { onShot, onProgress } = {}) {
    const pics = Array.from(files).filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|bmp)$/i.test(f.name));
    for (const [i, f] of pics.entries()) {
      let bitmap;
      try {
        bitmap = await createImageBitmap(f, { imageOrientation: "from-image" });
      } catch {
        continue; // (a picture this browser can't open, a HEIC say)
      }
      await keep(grab(bitmap, bitmap.width, bitmap.height), onShot);
      bitmap.close && bitmap.close();
      if (onProgress) onProgress((i + 1) / pics.length);
    }
    return list;
  }

  // "turns": the room behind (what doesn't change from picture to picture) painted out flat grey. Its picture: each
  // pixel's middle value across the pictures (at a small size); a pixel far from it (in any colour) is the object,
  // widened a little; pictures with almost nothing of the object left are dropped.
  async function flattenBackground(shots, onProgress) {
    if (shots.length < 8) throw new Error("Turning the object needs 8 pictures or more, all from the same still camera.");
    const W = 240, H = Math.max(1, Math.round((240 * shots[0].height) / shots[0].width));
    const smalls = [];
    for (const s of shots) {
      const bmp = await createImageBitmap(s.blob);
      const c = canvas(W, H);
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(bmp, 0, 0, W, H);
      smalls.push(g.getImageData(0, 0, W, H).data);
      bmp.close && bmp.close();
    }
    const bg = new Uint8ClampedArray(W * H * 4);
    const vals = new Uint8Array(smalls.length);
    for (let i = 0; i < W * H * 4; i++) {
      for (let k = 0; k < smalls.length; k++) vals[k] = smalls[k][i];
      vals.sort();
      bg[i] = vals[vals.length >> 1];
    }
    const out = [];
    for (const [n, s] of shots.entries()) {
      const px = smalls[n];
      let mask = new Uint8Array(W * H), on = 0;
      for (let i = 0; i < W * H; i++) {
        const d = Math.max(Math.abs(px[i * 4] - bg[i * 4]), Math.abs(px[i * 4 + 1] - bg[i * 4 + 1]), Math.abs(px[i * 4 + 2] - bg[i * 4 + 2]));
        if (d > 28) mask[i] = 1;
      }
      // (widened by 3 small pixels, so the object's edges are kept)
      for (let pass = 0; pass < 3; pass++) {
        const next = mask.slice();
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          if (!mask[i] && (mask[i - 1] || mask[i + 1] || mask[i - W] || mask[i + W])) next[i] = 1;
        }
        mask = next;
      }
      for (let i = 0; i < mask.length; i++) on += mask[i];
      if (on < W * H * 0.01) continue; // (no object in it)
      const bmp = await createImageBitmap(s.blob);
      const c = canvas(s.width, s.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      bmp.close && bmp.close();
      // the mask, made a picture the full size: grey where the background was
      const m = canvas(W, H);
      const mg = m.getContext("2d");
      const md = mg.createImageData(W, H);
      for (let i = 0; i < mask.length; i++) {
        md.data[i * 4] = md.data[i * 4 + 1] = md.data[i * 4 + 2] = 128;
        md.data[i * 4 + 3] = mask[i] ? 0 : 255;
      }
      mg.putImageData(md, 0, 0);
      g.imageSmoothingEnabled = true;
      g.drawImage(m, 0, 0, s.width, s.height);
      const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
      out.push({ ...s, blob });
      if (onProgress) onProgress((n + 1) / shots.length);
    }
    if (out.length < 8) throw new Error("The object couldn't be told from what's behind it in enough pictures: keep the camera quite still, and the background plain.");
    return out;
  }

  // A scan made elsewhere: frames [{ w, h, fx, fy, cx, cy, u (ms), pose { R, t }, depth (Uint16Array, mm), colour (a JPEG
  // Blob) }], as filmOak keeps an OAK camera's (the shots' timing by their u).
  async function fromDepthScan(frames, { onShot, onDepth } = {}) {
    let last = null, lastAt = -Infinity;
    const recent = [];
    for (const d of frames) {
      if (depthList.length < MAX_DEPTH) {
        depthList.push({ w: d.w, h: d.h, fx: d.fx, fy: d.fy, cx: d.cx, cy: d.cy, u: d.u, depth: d.depth, colour: d.colour, colourW: d.colourW || 0, colourH: d.colourH || 0, pose: d.pose || null });
        if (onDepth) onDepth(depthList.length, MAX_DEPTH);
      }
      if (!d.colour || list.length >= MAX_SHOTS) continue;
      try {
        const bmp = await createImageBitmap(d.colour);
        const g = grab(bmp, bmp.width, bmp.height);
        if (bmp.close) bmp.close();
        recent.push(g.sharpness);
        if (recent.length > 20) recent.shift();
        if (d.u - lastAt >= MIN_GAP_MS && sharpEnough(recent, g.sharpness) && differs(g.tiny, last) >= CHANGED) {
          if (await keep(g, onShot, { w: d.w, h: d.h, data: d.depth })) {
            last = g.tiny;
            lastAt = d.u;
          }
        }
      } catch {}
    }
  }

  // The Android app's scan file (ArScanActivity.java): each frame a 4-byte little-endian length, its JSON, its depth
  // (16-bit), its JPEG.
  function readDepthScan(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const frames = [];
    for (let at = 0; at + 4 <= b.length; ) {
      const n = dv.getUint32(at, true);
      if (!n || at + 4 + n > b.length) break;
      const head = JSON.parse(new TextDecoder().decode(b.subarray(at + 4, at + 4 + n)));
      at += 4 + n;
      if (at + head.depthBytes + head.colourBytes > b.length) break;
      const depth = new Uint16Array(b.slice(at, at + head.depthBytes).buffer);
      at += head.depthBytes;
      const colour = head.colourBytes ? new Blob([b.slice(at, at + head.colourBytes)], { type: "image/jpeg" }) : null;
      at += head.colourBytes;
      frames.push({ w: head.w, h: head.h, fx: head.fx, fy: head.fy, cx: head.cx, cy: head.cy, u: head.u, pose: head.pose || null, depth, colour, colourW: head.colourW || 0, colourH: head.colourH || 0 });
    }
    return frames;
  }

  global.ModelCapture = {
    shots: () => list,
    depthFrames: () => depthList,
    clear: () => ((list = []), (depthList = [])),
    remove: (shot) => (list = list.filter((s) => s !== shot)),
    film, filmOak, fromVideo, fromPhotos, flattenBackground, fromDepthScan, readDepthScan,
    MAX_SHOTS, MAX_DEPTH,
  };
})(window);
