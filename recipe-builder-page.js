/**
 * recipe-builder-page.js — Recipe Builder's page (recipe-builder.html; the user, 2026-12-30: "Can you make the recipe builder
 * its own page with its name at the top like the others?"): opens a video of a dish being cooked (picked, or dropped
 * anywhere on the page) and puts the recipe's card under it (recipe-ui.js, which does the rest).
 *
 * A video the page can't play (an iPhone's HEVC in some browsers, say) gets a copy it can: made by the computer apps' own
 * ffmpeg, elsewhere by ffmpeg.wasm (video-convert.js). The clips are still cut from the video itself.
 *
 *   await RecipeBuilder.openVideo(file, path)   // what the picker does (path: where it is on disk, the computer apps);
 *                                               //   true once its picture shows. The automated checks call it.
 *
 * RecipeBuilder.selfTest() is the app's own check (the iPhone build runs it: window.__htSelfTest).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const zone = $("dropZone"), input = $("videoInput"), preview = $("videoPreview"), meta = $("videoMeta"), status = $("videoStatus");
  const desktop = window.desktop;
  const errText = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  let open = null; // { file, urls: [], copying } (the video open now)

  // Recipe Builder, the app of its own (recipe-builder-app.js marked the tab): no tracker to go back to.
  let ownApp = false;
  try {
    ownApp = sessionStorage.getItem("hand-tracker:app") === "recipes";
  } catch {}
  // In Hand Tracker's phone app this page replaces the tracker's screen (app.js opens it in place): a way back.
  const cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform() && !ownApp) {
    document.querySelector("header").prepend(Object.assign(document.createElement("a"), { href: "index.html", textContent: "← Back to tracker", className: "back-link" }));
  }

  function say(text, bad = false) {
    status.textContent = text;
    status.classList.toggle("error", bad);
  }

  // -> true once the page shows the video's first picture
  function plays(url) {
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        preview.removeEventListener("loadedmetadata", onLength);
        preview.removeEventListener("loadeddata", onData);
        preview.removeEventListener("error", onError);
        resolve(ok);
      };
      // (moved by a hair: Android's web view covers a video with a grey play picture until it's played or moved)
      const onLength = () => (preview.currentTime = 0.001);
      const onData = () => done(preview.videoWidth > 0), onError = () => done(false);
      const timer = setTimeout(() => done(false), 8000);
      preview.addEventListener("loadedmetadata", onLength);
      preview.addEventListener("loadeddata", onData);
      preview.addEventListener("error", onError);
      preview.src = url;
      preview.load();
    });
  }

  // A copy of the video this page can play -> its address
  async function copyOf(mine, path) {
    const making = (share) => open === mine && say(`Making a copy this page can play… ${Math.round(share * 100)}%`);
    if (desktop && desktop.importVideo && path) {
      const off = desktop.onImportProgress(({ progress }) => making(progress));
      try {
        return (await desktop.importVideo(path)).url;
      } finally {
        off();
      }
    }
    if (!VideoConvert.supported()) throw new Error("this browser can't play or convert it");
    mine.copying = true;
    const copy = await VideoConvert.toPlayable(mine.file, ({ progress, loading }) => {
      if (loading) open === mine && say("Loading the video converter (about 32 MB, only the first time)…");
      else making(progress);
    }).finally(() => (mine.copying = false));
    const url = URL.createObjectURL(copy);
    mine.urls.push(url);
    return url;
  }

  async function openVideo(file, filePath) {
    if (open) for (const url of open.urls) URL.revokeObjectURL(url);
    if (open && open.copying) VideoConvert.cancel(); // (the last one's copy, still being made here)
    const mine = (open = { file, urls: [URL.createObjectURL(file)], copying: false });
    const path = filePath || (desktop && desktop.pathForFile ? desktop.pathForFile(file) : "");
    zone.classList.add("open");
    $("openBtn").textContent = "Open another video…";
    $("videoCard").hidden = false;
    meta.textContent = `${file.name} · ${ExportUI.formatBytes(file.size)}`;
    say("");
    $("recipeSlot").innerHTML = RecipeUI.card();
    RecipeUI.attach({ file, path, video: preview });
    if (await plays(mine.urls[0])) return open === mine;
    if (open !== mine) return false;
    try {
      say("Making a copy this page can play…");
      const url = await copyOf(mine, path);
      if (open !== mine) return false;
      if (!(await plays(url))) throw new Error("its copy doesn't play either");
      if (open === mine) say("");
      return open === mine;
    } catch (err) {
      if (open === mine) say(`This video can't be shown (${errText(err)}).`, true);
      return false;
    }
  }

  // ---------- picking it ----------
  input.accept = VideoFormats.IMPORT_ACCEPT;
  zone.addEventListener("click", (e) => e.target !== input && input.click());
  input.addEventListener("change", () => {
    const file = input.files[0];
    input.value = "";
    if (file) openVideo(file);
  });
  for (const kind of ["dragenter", "dragover"]) {
    document.addEventListener(kind, (e) => {
      if (![...e.dataTransfer.types].includes("Files")) return; // (words dragged into the recipe)
      e.preventDefault();
      zone.classList.add("drag");
    });
  }
  document.addEventListener("dragleave", (e) => !e.relatedTarget && zone.classList.remove("drag"));
  document.addEventListener("drop", (e) => {
    zone.classList.remove("drag");
    const file = e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    openVideo(file);
  });

  // ---------- the app's own check ----------
  // A video made here: red, then green, then blue, four seconds each, as plain pictures (Y4M), which no page can play, so
  // it's opened as a copy.
  function colours() {
    const W = 160, H = 120, parts = [`YUV4MPEG2 W${W} H${H} F2:1 Ip A1:1 C420jpeg\n`];
    for (const [y, u, v] of [[76, 85, 255], [150, 44, 21], [29, 255, 107]]) {
      const picture = new Uint8Array((W * H * 3) / 2).fill(y, 0, W * H).fill(u, W * H, (W * H * 5) / 4).fill(v, (W * H * 5) / 4);
      for (let i = 0; i < 8; i++) parts.push("FRAME\n", picture);
    }
    return new File(parts, "self-test.y4m");
  }
  // That video and a recipe of its colours: each step found with the model, downloaded as the app does (a download that
  // can't be had there is said, and isn't the app's fault: the clips are set by hand then), and the page made of the clips
  // and saved. path: the same video on disk, where the computer apps' own ffmpeg reads it (the automated checks write it).
  async function selfTest({ file = colours(), path = "" } = {}) {
    const until = async (fn, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (fn()) return true;
      return !!fn();
    };
    const out = { ownApp, back: !!document.querySelector("a.back-link"), title: document.title };
    try {
      out.opened = await openVideo(file, path);
      out.copy = `${preview.videoWidth}x${preview.videoHeight}`;
      const st = RecipeUI._state, idle = () => !st().busy;
      $("recipeText").value = "Self-test\n\nSteps\n1. Show the red\n2. Show the green\n3. Show the blue";
      $("recipeText").dispatchEvent(new Event("input"));
      $("recipeFind").click();
      await until(idle, 400000);
      out.said = $("recipeSaid").textContent;
      out.found = st().clips.map((c) => (c ? [c.start, c.end] : null));
      const notHad = !out.found.some(Boolean) && /download|network|host|connection|offline|timed out/i.test(out.said);
      if (notHad) {
        for (let i = 0; i < 3; i++) {
          for (const [act, at] of [["start", 4 * i + 0.5], ["end", 4 * i + 3]]) {
            const there = new Promise((r) => preview.addEventListener("seeked", r, { once: true }));
            preview.currentTime = at;
            await there;
            document.querySelector(`.recipe-step[data-i="${i}"] button[data-act="${act}"]`).click();
          }
        }
      }
      out.right = st().clips.every((c, i) => c && c.start <= 4 * i + 2 && c.end >= 4 * i + 2); // (its colour, at its middle)
      $("recipeMake").click();
      await until(idle, 200000);
      out.note = $("recipeNote").textContent;
      out.page = st().page ? st().page.size : 0;
      out.clips = st().page ? ((await st().page.text()).match(/id="clip\d+">/g) || []).length : 0;
      out.ok = ownApp && !out.back && out.opened && out.copy === "160x120" && out.right && out.clips === 3 && /^Saved to/.test(out.note);
    } catch (err) {
      out.ok = false;
      out.error = String((err && err.stack) || err);
    }
    return out;
  }
  if (window.__htSelfTest && ownApp) selfTest().then((out) => console.log("HT-SELFTEST " + JSON.stringify(out)));

  window.RecipeBuilder = { openVideo, selfTest, colours, ownApp };
})();
