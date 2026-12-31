/**
 * recipe-builder-page.js — Recipe Builder's page (recipe-builder.html; the user, 2026-12-30: "Can you make the recipe builder
 * its own page with its name at the top like the others?"): opens a video of a dish being cooked (picked, or dropped
 * anywhere on the page) and puts the recipe's card under it (recipe-ui.js, which does the rest: the same card as on a video
 * opened in the Recording Converter, with what's kept for a video there on both).
 *
 * A video the page can't play (an iPhone's HEVC in some browsers, say) gets a copy it can: made by the computer apps' own
 * ffmpeg, elsewhere by ffmpeg.wasm (video-convert.js). The clips are still cut from the video itself.
 *
 *   await RecipeBuilder.openVideo(file, path)   // what the picker does (path: where it is on disk, the computer apps);
 *                                               //   true once its picture shows. The automated checks call it.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const zone = $("dropZone"), input = $("videoInput"), preview = $("videoPreview"), meta = $("videoMeta"), status = $("videoStatus");
  const desktop = window.desktop;
  const errText = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  let open = null; // { file, urls: [], copying } (the video open now)

  // In Hand Tracker's phone app this page replaces the tracker's screen (app.js opens it in place): a way back.
  const cap = window.Capacitor;
  if (cap && cap.isNativePlatform && cap.isNativePlatform()) {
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
        preview.removeEventListener("loadeddata", onData);
        preview.removeEventListener("error", onError);
        resolve(ok);
      };
      const onData = () => done(preview.videoWidth > 0), onError = () => done(false);
      const timer = setTimeout(() => done(false), 8000);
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

  window.RecipeBuilder = { openVideo };
})();
