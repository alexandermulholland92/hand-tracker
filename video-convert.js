/**
 * video-convert.js
 * Opening and converting any video in the website and the Android app, with
 * ffmpeg.wasm. (The Windows app has a real ffmpeg: see electron/exporter.js.)
 * The engine (~32 MB) is only downloaded the first time it's needed. Formats and
 * their settings come from video-formats.js; the few ffmpeg.wasm can't make (HEVC,
 * AV1, AVIF, uncompressed AVI, Y4M) are made with video-native.js.
 *
 *   VideoConvert.supported()        true outside the Windows app, where WebAssembly works
 *   VideoConvert.formats()          VideoFormats.FORMATS, marked available or not here
 *   await VideoConvert.probe(file)  { duration, fps, width, height, videoCodec, hasAudio }
 *   await VideoConvert.toPlayable(file, onProgress)  -> Blob: H.264 MP4 any page can play
 *   await VideoConvert.convert(file, ids, options)   -> { results, canceled }
 *     options = { retimeFps, constantRate, copyFromWebm, fps, duration, trim, onProgress, onResult }
 *       trim: { start, length } in seconds, to convert just that stretch (synced videos)
 *       onProgress({ format, index, total, progress 0..1, loading })  loading: engine downloading
 *       onResult({ format, ok, ext, suffix, data: Uint8Array | Blob } | { format, ok: false, error })
 *         called as each format finishes, so callers can save it straight away;
 *         results then leave out the data.
 *   await VideoConvert.clip(file, { start, length, sound })  -> Uint8Array: one short clip, an MP4 (a recipe page's)
 *   VideoConvert.cancel()           stops the conversion in progress
 *
 * file: a File, or a Blob plus options.name (used for its extension).
 */

(function (global) {
  const FFMPEG_JS = "node_modules/@ffmpeg/ffmpeg/dist/umd/ffmpeg.js";
  // (the engine's folder: Hand Tracker's Android app downloads it the first time it's wanted, its APK smaller without
  // it: app-parts.js; the user, 2026-12-12)
  const CORE_DIR = "node_modules/@ffmpeg/core/dist/umd/";
  const coreDir = () => (global.AppParts ? global.AppParts.path(CORE_DIR) : Promise.resolve(CORE_DIR));
  const EVEN = "scale=trunc(iw/2)*2:trunc(ih/2)*2";

  let engine = null; // Promise<FFmpeg>
  let wasmBlobUrl = null; // the joined engine, kept for restarts
  let log = [];
  let onLog = null;
  let canceled = false;
  let jobCount = 0;

  const absolute = (url) => new URL(url, global.location.href).href;

  function supported() {
    return !global.desktop && typeof WebAssembly === "object" && typeof Worker === "function";
  }

  // The formats ffmpeg.wasm can't make are made by video-native.js, where this device can.
  const native = (id) => !!global.VideoNative && global.VideoNative.handles(id);
  function formats() {
    return global.VideoFormats.FORMATS.map((f) => {
      const here = f.wasm || (native(f.id) && global.VideoNative.available(f.id));
      return {
        ...f,
        detail: f.wasmDetail || f.detail,
        available: here,
        why: here ? "" : native(f.id) ? global.VideoNative.why(f.id) : "Only the Windows app can make this format",
      };
    });
  }

  // Resolves once it's known which of video-native.js's formats this device can make.
  const ready = () => (global.VideoNative ? global.VideoNative.ready().then(() => true) : Promise.resolve(true));

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("The video converter couldn't be loaded. Check the connection and try again."));
      document.head.appendChild(s);
    });
  }

  // Websites can't host files over 25 MB, so the build splits the engine into parts
  // listed in ffmpeg-core.wasm.json and they're joined here. From source it's one file.
  async function engineWasm(dir) {
    if (wasmBlobUrl) return wasmBlobUrl;
    const CORE_WASM = `${dir}ffmpeg-core.wasm`;
    let parts = [CORE_WASM];
    try {
      const res = await fetch(`${CORE_WASM}.json`);
      if (res.ok) parts = (await res.json()).parts.map((p) => new URL(p, absolute(CORE_WASM)).href);
    } catch {
      // no parts list: the whole file
    }
    const blobs = await Promise.all(
      parts.map(async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error("The video converter couldn't be downloaded. Check the connection and try again.");
        return res.blob();
      })
    );
    wasmBlobUrl = URL.createObjectURL(new Blob(blobs, { type: "application/wasm" }));
    return wasmBlobUrl;
  }

  function getEngine() {
    if (!engine) {
      engine = (async () => {
        if (!global.FFmpegWASM) await loadScript(FFMPEG_JS);
        const ff = new global.FFmpegWASM.FFmpeg();
        ff.on("log", ({ message }) => {
          log.push(message);
          if (log.length > 500) log.splice(0, 250);
          if (onLog) onLog(message);
        });
        const dir = await coreDir();
        await ff.load({ coreURL: absolute(`${dir}ffmpeg-core.js`), wasmURL: await engineWasm(dir) });
        return ff;
      })();
      engine.catch(() => (engine = null));
    }
    return engine;
  }

  // Errors ffmpeg reports are Errors we make from its log; anything else (RuntimeError,
  // TypeError, even undefined) means the engine itself crashed.
  const isCrash = (err) => !(err instanceof Error && err.name === "Error");

  // After a crash (or a cancel) the engine can't be reused; the next job starts a new one.
  function discardEngine() {
    const old = engine;
    engine = null;
    if (old) old.then((ff) => ff.terminate()).catch(() => {});
  }

  // One ffmpeg run. The log level is set every time: ffmpeg.wasm keeps it between runs.
  async function run(ff, args, onTime) {
    log = [];
    onLog = onTime
      ? (line) => {
          const m = /time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
          if (m) onTime(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
        }
      : null;
    try {
      const code = await ff.exec(["-hide_banner", "-loglevel", "info", ...args]);
      return { code, text: log.join("\n") };
    } finally {
      onLog = null;
    }
  }

  function failure(text) {
    const lines = text.split("\n").filter((l) => /error|invalid|not supported|unsupported|could not|failed/i.test(l));
    return new Error((lines.pop() || "The conversion failed").trim());
  }

  // Makes the file readable by the engine without copying it into memory (WORKERFS).
  async function attach(ff, file, name) {
    const dir = `/in${++jobCount}`;
    const named = file instanceof File ? file : new File([file], name || "input.bin");
    await ff.createDir(dir);
    await ff.mount("WORKERFS", { files: [named] }, dir);
    return {
      path: `${dir}/${named.name}`,
      async detach() {
        try {
          await ff.unmount(dir);
          await ff.deleteDir(dir);
        } catch {
          // the engine may already be gone
        }
      },
    };
  }

  async function probeWith(ff, path) {
    const info = global.VideoFormats.parseProbe((await run(ff, ["-i", path])).text);
    if (!info.width) throw new Error("No video was found in this file, or its format isn't supported.");
    return info;
  }

  async function probe(file, name) {
    const ff = await getEngine();
    const input = await attach(ff, file, name);
    try {
      return await probeWith(ff, input.path);
    } finally {
      await input.detach();
    }
  }

  async function toPlayable(file, onProgress = () => {}, name) {
    canceled = false;
    onProgress({ progress: 0, loading: !engine });
    const ff = await getEngine();
    const input = await attach(ff, file, name);
    try {
      const info = await probeWith(ff, input.path);
      const out = `/playable-${jobCount}.mp4`;
      const args = [
        "-y", "-i", input.path, "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p", "-vf", EVEN,
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out,
      ];
      const { code, text } = await run(ff, args, (t) => info.duration && onProgress({ progress: Math.min(1, t / info.duration) }));
      if (code !== 0) throw failure(text);
      const data = await ff.readFile(out);
      await ff.deleteFile(out);
      return new Blob([data], { type: "video/mp4" });
    } catch (err) {
      if (isCrash(err) || canceled) discardEngine();
      throw canceled ? new Error("Canceled") : isCrash(err) ? new Error("The video converter crashed on this file.") : err;
    } finally {
      await input.detach();
    }
  }

  // The input, or just a stretch of it: seeking before the input keeps it quick, and as
  // every format is re-encoded the cut is still exact to the frame.
  function trimArgs(trim, inputPath) {
    return trim ? ["-ss", trim.start.toFixed(3), "-i", inputPath, "-t", trim.length.toFixed(3)] : ["-i", inputPath];
  }

  async function convert(file, ids, options = {}) {
    const { retimeFps = 0, constantRate = false, copyFromWebm = false, fps = 0, duration = 0, name, trim = null } = options;
    const onProgress = options.onProgress || (() => {});
    await ready(); // which of video-native.js's formats this device can make
    const byId = new Map(formats().map((f) => [f.id, f]));
    const list = ids.filter((id) => byId.has(id));
    const results = [];
    canceled = false;

    onProgress({ format: list[0], index: 0, total: list.length, progress: 0, loading: !engine });
    let ff = await getEngine();
    let input = await attach(ff, file, name);
    let info;
    try {
      info = await probeWith(ff, input.path);
    } catch (err) {
      await input.detach();
      throw err;
    }
    const total = trim ? trim.length : duration || (retimeFps && fps ? (info.duration * fps) / retimeFps : info.duration);

    for (let i = 0; i < list.length; i++) {
      const f = byId.get(list[i]);
      const report = (progress) => onProgress({ format: f.id, index: i, total: list.length, progress });
      let result;
      if (canceled) result = { format: f.id, ok: false, error: "Canceled" };
      else if (!f.available) result = { format: f.id, ok: false, error: f.why };
      else {
        const out = `/out-${jobCount}-${i}.${f.ext}`;
        report(0);
        try {
          let data;
          if (!f.wasm && native(f.id)) {
            // HEVC, AV1, AVIF, uncompressed AVI and Y4M: video-native.js (its errors, even the
            // device encoder's, are reported as they are; they don't mean the engine crashed).
            data = await global.VideoNative.make({
              id: f.id, ff, run, input: input.path, info, rate: fps || info.fps, retimeFps, trim, duration: total,
              onProgress: report, canceled: () => canceled,
            }).catch((err) => {
              throw isCrash(err) && err && err.message ? new Error(err.message) : err;
            });
          } else {
            const args = [
              "-y", ...trimArgs(trim, input.path),
              ...global.VideoFormats.outputArgs(f.id, { fps: fps || info.fps, retimeFps, constantRate, copyFromWebm, wasm: true }),
              out,
            ];
            const { code, text } = await run(ff, args, (t) => total && report(Math.min(1, t / total)));
            if (code !== 0) throw failure(text);
            data = await ff.readFile(out);
            await ff.deleteFile(out);
          }
          report(1);
          result = { format: f.id, ok: true, ext: f.ext, suffix: f.suffix, data };
        } catch (err) {
          result = { format: f.id, ok: false, error: canceled ? "Canceled" : (err && err.message) || String(err) };
          if (isCrash(err) && !canceled) result.error = "The video converter crashed on this format.";
          // A crash leaves the engine unusable: start a fresh one for the next format.
          if (!canceled && isCrash(err)) {
            discardEngine();
            ff = await getEngine();
            input = await attach(ff, file, name);
          }
        }
      }
      if (options.onResult) {
        options.onResult(result);
        if (result.ok) result = { ...result, data: undefined, size: result.data.size === undefined ? result.data.length : result.data.size };
      }
      results.push(result);
    }
    await input.detach();
    return { results, canceled };
  }

  // One short clip of a video, for a recipe page (recipe-core.js says how it's made): { start, length, sound } -> its
  // bytes, an MP4.
  async function clip(file, { start, length, sound = true, name, onLoading = () => {} }) {
    if (!engine) onLoading();
    const ff = await getEngine(), input = await attach(ff, file, name), out = `/clip-${jobCount}.mp4`;
    try {
      const { code, text } = await run(ff, global.RecipeCore.clipArgs({ start, length, sound }, input.path, out));
      if (code !== 0) throw failure(text);
      const data = await ff.readFile(out);
      await ff.deleteFile(out);
      return data;
    } catch (err) {
      if (isCrash(err)) discardEngine();
      throw isCrash(err) ? new Error("The video converter crashed on this clip.") : err;
    } finally {
      await input.detach();
    }
  }

  function cancel() {
    canceled = true;
    discardEngine(); // stops the ffmpeg run in progress
  }

  global.VideoConvert = { supported, formats, ready, probe, toPlayable, convert, clip, cancel };
})(window);
