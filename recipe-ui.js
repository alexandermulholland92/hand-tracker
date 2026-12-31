/**
 * recipe-ui.js — the recipe's card on Recipe Builder's page (recipe-builder.html; in the Recording Converter until
 * 2026-12-30: the user, "Only on its own page"): a video of a dish being cooked and its recipe, made into one page with a
 * short clip next to each step. The recipe's pasted beside the video; its steps are found in the video on this device
 * (recipe-finder.js) or set by hand; each clip can be played and moved; and the page (recipe-core.js) is saved as one HTML
 * file with the clips inside, which opens in any browser with nothing else. On every device: the clips are cut by the
 * computer apps' own ffmpeg, elsewhere by ffmpeg.wasm (video-convert.js).
 *
 *   RecipeUI.card()                               // its markup
 *   RecipeUI.attach({ file, path, video })        // file: the video opened; path: where it is on disk (the computer apps);
 *                                                 //   video: the page's player of it
 *
 * The recipe and its clips are kept on this device for that video (by its name and size), and the last recipe pasted is
 * there for the next.
 */
(function (global) {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const errText = (err) => (err && err.message ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const long = (s) => (s < 50 ? "less than a minute" : `about ${Math.max(1, Math.round(s / 60))} min`);
  const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const FIRST = 10; // (seconds: a clip whose other end isn't set yet)
  const KEPT = "hand-tracker:recipes", MOST_KEPT = 20;
  let st = null;

  function card() {
    return `
      <div class="card" id="recipeCard">
        <div class="section-label">Recipe</div>
        <div class="note">Paste the recipe and get it back as a page with a short clip next to each step. It's all done on this device: the video isn't sent anywhere.</div>
        <label class="field">Recipe <textarea id="recipeText" rows="8" spellcheck="false" placeholder="Scrambled eggs&#10;&#10;Ingredients&#10;3 eggs&#10;&#10;Steps&#10;1. Crack the eggs into a bowl&#10;2. Whisk until smooth&#10;3. Cook on low heat, stirring slowly"></textarea></label>
        <div class="toolbar">
          <button id="recipeFind" class="primary" disabled>Find the steps</button>
          <button id="recipeStop" hidden>Stop</button>
          <span id="recipeSaid" class="status" role="status"></span>
        </div>
        <div id="recipeProgress" class="progress" hidden><div class="progress-bar"><div id="recipeFill" class="progress-fill"></div></div><span id="recipeLabel"></span></div>
        <div id="recipeSteps" class="recipe-steps"></div>
        <div id="recipeMakeRow" hidden>
          <div class="toolbar">
            <button id="recipeMake" class="primary">Make the page</button>
            <label><input type="checkbox" id="recipeSound" checked /> With sound</label>
          </div>
          <ul id="recipeResults" class="results"></ul>
          <div id="recipeNote" class="note"></div>
        </div>
      </div>`;
  }

  // ---------- what's kept ----------
  function kept() {
    try {
      const k = JSON.parse(localStorage.getItem(KEPT) || "{}");
      return k && typeof k === "object" ? k : {};
    } catch {
      return {};
    }
  }
  function keep() {
    if (!st) return;
    const all = kept(), videos = Object.entries(all.videos || {}).filter(([k]) => k !== st.key).slice(-(MOST_KEPT - 1));
    if (st.text.trim()) videos.push([st.key, { text: st.text, clips: st.clips }]);
    try {
      localStorage.setItem(KEPT, JSON.stringify({ last: st.text.trim() ? st.text : all.last || "", videos: Object.fromEntries(videos) }));
    } catch {}
  }

  function attach({ file, path = "", video }) {
    const box = $("recipeCard");
    if (!box) return;
    RecipeFinder.stop();
    st = { file, path, video, key: `${file.name}:${file.size}`, text: "", recipe: RecipeCore.parse(""), clips: [], busy: "", playing: null };
    const mine = st, all = kept(), before = all.videos && all.videos[st.key];
    if (before && typeof before.text === "string") {
      st.text = before.text;
      st.recipe = RecipeCore.parse(st.text);
      st.clips = st.recipe.steps.map((_, i) => clean((before.clips || [])[i]));
    } else if (typeof all.last === "string") {
      st.text = all.last;
      st.recipe = RecipeCore.parse(st.text);
      st.clips = st.recipe.steps.map(() => null);
    }
    $("recipeText").value = st.text;
    $("recipeText").addEventListener("input", () => st === mine && read());
    $("recipeFind").addEventListener("click", () => find());
    $("recipeStop").addEventListener("click", () => stop());
    $("recipeMake").addEventListener("click", () => make());
    $("recipeSteps").addEventListener("click", onClick);
    video.addEventListener("timeupdate", () => {
      if (st !== mine || !st.playing) return;
      if (video.currentTime >= st.playing.end) video.pause(), (st.playing = null);
    });
    show();
    RecipeFinder.has().then((yes) => st === mine && ((st.here = yes), show()), () => {});
  }
  const clean = (c) => (c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.start >= 0 ? { start: c.start, end: c.end } : null);
  const length = () => (st.video && Number.isFinite(st.video.duration) && st.video.duration > 0 ? st.video.duration : Infinity);

  // The recipe as it's typed: a step that's still there keeps its clip.
  function read() {
    const was = new Map(st.recipe.steps.map((s, i) => [s, st.clips[i]])), old = st.recipe.steps;
    st.text = $("recipeText").value;
    st.recipe = RecipeCore.parse(st.text);
    const same = st.recipe.steps.length === old.length;
    st.clips = st.recipe.steps.map((s, i) => was.get(s) || (same && st.clips[i]) || null);
    keep();
    show();
  }

  // ---------- what's shown ----------
  const say = (text, bad = false) => {
    $("recipeSaid").textContent = text || "";
    $("recipeSaid").classList.toggle("error", bad);
  };
  function show() {
    const { recipe: r, clips, busy } = st, n = r.steps.length;
    $("recipeText").disabled = !!busy;
    $("recipeFind").hidden = !!busy;
    $("recipeFind").disabled = !n;
    $("recipeFind").textContent = `${clips.some(Boolean) ? "Find the steps again" : "Find the steps"}${st.here === false ? ` (downloads ${Math.round(RecipeFinder.size() / 1e6)} MB once)` : ""}`;
    $("recipeStop").hidden = !busy;
    $("recipeProgress").hidden = !busy;
    if (!busy && !st.said) say(n ? `${r.name ? `${r.name}: ` : ""}${r.ingredients.length ? `${count(r.ingredients.length, "ingredient")}, ` : ""}${count(n, "step")}` : st.text.trim() ? "No steps found in that yet: put each on a line of its own." : "");
    $("recipeSteps").innerHTML = r.steps.map((s, i) => {
      const c = clips[i];
      return `<div class="recipe-step${c ? "" : " empty"}" data-i="${i}">
        <div class="recipe-words"><b>${i + 1}.</b> ${esc(s)}</div>
        <div class="recipe-tools">
          <span class="recipe-time">${c ? `${clock(c.start)} – ${clock(c.end)}` : "no clip yet"}</span>
          <button data-act="play"${c ? "" : " disabled"} title="Play this step's clip in the video above">▶ Play</button>
          <button data-act="start" title="The clip starts where the video is now">Start here</button>
          <button data-act="end" title="The clip ends where the video is now">End here</button>
          <button data-act="none"${c ? "" : " disabled"} title="This step has no clip: the page has just its words">No clip</button>
        </div>
      </div>`;
    }).join("");
    for (const b of $("recipeSteps").querySelectorAll("button")) b.disabled = b.disabled || !!busy;
    $("recipeMakeRow").hidden = !n;
    $("recipeMake").disabled = !!busy || !clips.some(Boolean);
    $("recipeSound").disabled = !!busy;
    if (!busy) $("recipeNote").textContent = st.note || (clips.some(Boolean) ? "Play each clip first, and move any that's wrong: play the video to the right moment, then Start here and End here." : n ? "Or set the clips yourself: play the video to where a step starts, then Start here and End here." : "");
  }
  function progress(text, share) {
    $("recipeLabel").textContent = text;
    $("recipeFill").style.width = `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;
  }

  function onClick(e) {
    const b = e.target.closest && e.target.closest("button[data-act]");
    if (!b || st.busy) return;
    const i = Number(b.closest(".recipe-step").dataset.i), act = b.dataset.act, c = st.clips[i], now = Math.round(st.video.currentTime * 10) / 10, end = length();
    if (act === "play") {
      st.playing = { end: c.end };
      st.video.currentTime = c.start;
      st.video.play().catch(() => {});
      if (st.video.scrollIntoView) st.video.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    const longest = RecipeCore.LONGEST_CLIP;
    st.said = false;
    st.note = "";
    let cut = false;
    if (act === "none") st.clips[i] = null;
    else if (act === "start") {
      const start = Math.min(now, Math.max(0, end - 0.5)), to = c && c.end > start ? c.end : Math.min(end, start + FIRST);
      cut = to - start > longest;
      st.clips[i] = { start, end: Math.min(to, start + longest) };
    } else if (act === "end") {
      const to = Math.max(0.5, now), start = c && c.start < to ? c.start : Math.max(0, to - FIRST);
      cut = to - start > longest;
      st.clips[i] = { start: Math.max(start, to - longest), end: to };
    }
    st.playing = null;
    keep();
    show();
    if (cut) (st.said = true), say(`A clip is ${longest} seconds at most.`);
  }

  // ---------- finding ----------
  function stop() {
    if (st.busy === "find") RecipeFinder.stop();
    if (st.busy === "make") st.stopping = true;
  }
  let awake = null;
  const stayAwake = () => navigator.wakeLock && (awake = navigator.wakeLock.request("screen").catch(() => null));
  const letSleep = () => {
    if (awake) awake.then((w) => w && w.release()).catch(() => {});
    awake = null;
  };
  // (what the page plays: the video itself, or the copy made of one it can't play)
  const source = () => st.video.currentSrc || st.video.src || st.file;

  async function find() {
    const mine = st, n = mine.recipe.steps.length;
    if (mine.busy || !n) return;
    mine.busy = "find";
    mine.said = false;
    mine.note = "";
    mine.video.pause();
    say("");
    progress("Getting ready…", 0);
    show();
    stayAwake();
    try {
      const clips = await RecipeFinder.find(source(), mine.recipe.steps, {
        tell: ({ stage, at, left }) => {
          if (st !== mine) return;
          if (stage === "get") progress(`Getting its model: ${Math.round(at * 100)}% of ${Math.round(RecipeFinder.size() / 1e6)} MB (only the first time)`, at);
          else if (stage === "read") progress("Reading the recipe…", 0);
          else progress(`Looking through the video: ${Math.round(at * 100)}%${left === null ? "" : `, ${long(left)} left`}`, at);
        },
      });
      if (st !== mine) return;
      mine.clips = clips.map(clean);
      mine.here = mine.said = true;
      say(`${count(n, "step")} found. Play each one: some may be in the wrong place.`);
      keep();
    } catch (err) {
      if (st !== mine) return;
      mine.said = true;
      if (err.stopped) say("Stopped.");
      else say(`The steps couldn't be found: ${errText(err)}. You can set the clips yourself.`, true);
    } finally {
      letSleep();
      if (st === mine) {
        mine.busy = "";
        RecipeFinder.has().then((yes) => st === mine && ((mine.here = yes), show()), () => {});
        show();
      }
    }
  }

  // ---------- the page ----------
  const cutClip = (mine, c, sound) => {
    const job = { start: c.start, length: Math.max(0.3, c.end - c.start), sound };
    if (global.desktop && desktop.recipeClip && mine.path) return desktop.recipeClip({ ...job, path: mine.path });
    if (!global.VideoConvert || !VideoConvert.supported()) return Promise.reject(new Error("clips can't be cut in this browser"));
    return VideoConvert.clip(mine.file, { ...job, name: mine.file.name, onLoading: () => progress("Loading the video converter (about 32 MB, only the first time)…", 0) });
  };
  async function make() {
    const mine = st, { recipe } = mine;
    if (mine.busy || !mine.clips.some(Boolean)) return;
    mine.busy = "make";
    mine.stopping = false;
    mine.said = false;
    mine.video.pause();
    say("");
    $("recipeResults").innerHTML = "";
    $("recipeNote").textContent = "";
    progress("Getting ready…", 0);
    show();
    stayAwake();
    const stopped = () => {
      if (st !== mine || mine.stopping) throw Object.assign(new Error("Stopped."), { stopped: true });
    };
    try {
      const wanted = mine.clips.filter(Boolean).length, sound = $("recipeSound").checked, out = [];
      const posters = await RecipeFinder.poster(source(), mine.clips.map((c) => c && (c.start + c.end) / 2));
      for (const [i, c] of mine.clips.entries()) {
        stopped();
        if (!c) {
          out.push(null);
          continue;
        }
        const at = out.filter(Boolean).length;
        progress(`Cutting clip ${at + 1} of ${wanted}…`, at / wanted);
        out.push({ video: await cutClip(mine, c, sound), poster: posters[i], seconds: c.end - c.start });
      }
      stopped();
      progress("Saving the page…", 1);
      const page = new Blob(RecipeCore.page(recipe, out), { type: "text/html" }), baseName = recipe.name.trim() || mine.file.name.replace(/\.[^.]+$/, "");
      const res = await ExportUI.saveFiles({ title: "Save the recipe page", baseName, files: [{ format: "html", suffix: "", ext: "html", data: global.desktop ? new Uint8Array(await page.arrayBuffer()) : page }] });
      if (st !== mine) return;
      mine.page = page; // (for the checks)
      const good = res.results && res.results.find((r) => r.ok), bad = res.results && res.results.find((r) => !r.ok);
      if (res.canceled) mine.note = "Not saved.";
      else if (res.downloaded) mine.note = `Downloaded ${baseName}.html (${ExportUI.formatBytes(page.size)}). It opens in any browser, and it's all in that one file.`;
      else {
        ExportUI.renderResults($("recipeResults"), res.results);
        mine.note = good ? `Saved to ${res.dir}. It opens in any browser, and it's all in that one file.` : `It couldn't be saved: ${bad ? bad.error : "no reason given"}`;
      }
    } catch (err) {
      if (st !== mine) return;
      mine.note = err.stopped ? "Stopped." : `The page couldn't be made: ${errText(err)}`;
    } finally {
      letSleep();
      if (st === mine) {
        mine.busy = "";
        show();
      }
    }
  }

  global.RecipeUI = { card, attach, _state: () => st };
})(window);
