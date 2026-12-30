/**
 * recipe-core.js — the arithmetic of a recipe page (the Recording Converter's Recipe page: recipe-ui.js; the same in the
 * page, the workers and the app): a pasted recipe read into its name, ingredients and steps; words cut into the pieces its
 * model reads; each step's place in the video, in the recipe's order; and the page itself, one HTML file with its clips
 * inside.
 *
 *   RecipeCore.parse(text)                      // { name, ingredients: [text], steps: [text] }
 *   RecipeCore.phrases(step)                    // the sentences the model is asked for one step
 *   new RecipeCore.Pieces(list).cut(text)       // BigInt64Array(77): OpenCLIP's word pieces (list: its file's text)
 *   RecipeCore.match(pictures, steps, { every, longest })   // [{ start, end }]: a clip for each step, in seconds
 *                                               //   pictures: [Float32Array], one every `every` seconds; steps: [Float32Array]
 *   RecipeCore.clipArgs({ start, length, sound }, input, out)   // ffmpeg's arguments for one clip
 *   RecipeCore.page({ name, ingredients, steps }, clips)   // [string]: the page, in parts (a Blob's); clips[i]: { video
 *                                               //   (Uint8Array, MP4), poster (a data: address), seconds } or null
 */
(function (global) {
  const MOST_STEPS = 60, MOST_INGREDIENTS = 100, MOST_TEXT = 600;
  const LONGEST_CLIP = 60; // (seconds, a clip set by hand)

  // ---------- the recipe's text ----------
  const HEADERS = [
    ["ingredients", /^(?:the )?ingredients?(?: list)?$|^(?:what )?you(?:['’]ll| will)? need$/i],
    ["steps", /^(?:the )?(?:steps?|directions?|method|instructions?|preparation|procedure)$|^how to (?:make|cook|prepare) (?:it|this|them)$|^to (?:make|cook)$/i],
    ["other", /^(?:chef['’]s |cook['’]s |recipe )?(?:notes?|tips?)$|^nutrition(?:al)?(?: facts| information)?$|^(?:equipment|storage|serving suggestions?)$/i],
  ];
  const BULLET = /^(?:[-–—*•▢☐□·‣◦▪]|\[ ?\])\s+/;
  const NUMBER = /^(?:step\s*)?(\d{1,2})\s*[.):]\s+(?=\S)|^step\s*(\d{1,2})\s*[-–—.:)]?\s+(?=\S)/i;
  const NUMBER_ALONE = /^(?:step\s*)?\d{1,2}\s*[.):]?$/i;
  const AMOUNT = /^(?:about |around )?(?:\d|[½¼¾⅓⅔⅛⅜⅝⅞]|an? (?:few|pinch|handful|splash|dash|knob|bunch|clove|cup|can|tin)\b|(?:some|pinch|handful|splash|dash|salt|pepper)\b)/i;
  const tidy = (s) => String(s).replace(/\*\*|__/g, "").replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
  const headerOf = (line) => (HEADERS.find(([, re]) => re.test(line.replace(/\s*[:：]\s*$/, ""))) || [])[0] || "";
  const sentences = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim()).filter(Boolean);

  // A recipe as people paste them: its name first, then its ingredients and its steps, under headings or not, the steps
  // numbered, bulleted or a line each. A line that's neither (between numbered steps) goes on with the step before it.
  function parse(text) {
    const lines = String(text || "").split(/\r?\n/).map(tidy).filter(Boolean);
    const out = { name: "", ingredients: [], steps: [] };
    const stepsHeaded = lines.some((l) => headerOf(l) === "steps" || /^(?:steps|directions|method|instructions)\s*[:：]\s*\S/i.test(l));
    let part = "", numbered = false, waiting = false; // (waiting: "Step 2" on a line of its own, its text on the next)
    const step = (s) => out.steps.push(s);
    lines.forEach((line, i) => {
      const header = headerOf(line);
      if (header) return void ((part = header), (numbered = false), (waiting = false));
      const inline = line.match(/^(ingredients|steps|directions|method|instructions)\s*[:：]\s*(\S.*)$/i);
      if (inline) {
        part = /^ingredients$/i.test(inline[1]) ? "ingredients" : "steps";
        if (part === "ingredients") return void out.ingredients.push(...inline[2].split(/\s*[,;]\s*/).filter(Boolean));
        line = inline[2];
      }
      const number = NUMBER.test(line), alone = NUMBER_ALONE.test(line), bullet = BULLET.test(line);
      const bare = line.replace(NUMBER, "").replace(BULLET, "").trim();
      if (i === 0 && !part && !number && !bullet && !alone) return void (out.name = line.replace(/\s*[:：]$/, ""));
      if (part === "other") return;
      if (alone && part !== "ingredients") return void ((waiting = numbered = true), (part = "steps"));
      if (part === "ingredients" && !(number && !stepsHeaded)) return void out.ingredients.push(bare);
      if (!part && !number && !out.steps.length && line.length <= 60 && (bullet || AMOUNT.test(line)) && !/[.!]$/.test(line)) return void out.ingredients.push(bare);
      if (number) (part = "steps"), (numbered = true);
      if (numbered && !number && !waiting && !bullet && out.steps.length) out.steps[out.steps.length - 1] += ` ${line}`;
      else step(bare);
      waiting = false;
    });
    // (its steps in one paragraph: a step for each sentence)
    if (out.steps.length === 1 && !numbered && sentences(out.steps[0]).length > 2) out.steps = sentences(out.steps[0]);
    const cut = (s) => (s.length > MOST_TEXT ? `${s.slice(0, MOST_TEXT - 1).trim()}…` : s);
    return { name: cut(out.name).slice(0, 120), ingredients: out.ingredients.slice(0, MOST_INGREDIENTS).map(cut), steps: out.steps.slice(0, MOST_STEPS).map(cut) };
  }

  // What the model is asked for a step: each of its sentences (the first four), said three ways.
  const WAYS = [(s) => s, (s) => `a photo of a person cooking: ${s}`, (s) => `a cooking video, ${s}`];
  const phrases = (step) => sentences(step).slice(0, 4).map((s) => s.replace(/[.!]+$/, "")).flatMap((s) => WAYS.map((way) => way(s)));

  // ---------- word pieces (OpenAI's CLIP's way, which OpenCLIP's models read too: MIT) ----------
  const LENGTH = 77;
  class Pieces {
    constructor(list) {
      // (a byte as a letter: the printable ones are themselves, the rest from 256 on)
      const plain = [];
      for (const [a, b] of [[33, 126], [161, 172], [174, 255]]) for (let c = a; c <= b; c++) plain.push(c);
      this.letters = new Array(256);
      const order = plain.map((c) => ((this.letters[c] = String.fromCharCode(c)), this.letters[c]));
      for (let c = 0, n = 0; c < 256; c++) if (!this.letters[c]) order.push((this.letters[c] = String.fromCharCode(256 + n++)));
      const merges = String(list).split("\n").map((l) => l.trim()).filter(Boolean);
      this.ids = new Map();
      for (const l of order) this.ids.set(l, this.ids.size);
      for (const l of order) this.ids.set(`${l}</w>`, this.ids.size);
      this.ranks = new Map();
      for (const m of merges) this.ranks.set(m, this.ranks.size), this.ids.set(m.replace(" ", ""), this.ids.size);
      this.start = this.ids.size;
      this.end = this.start + 1;
      this.known = new Map();
    }
    word(w) {
      if (this.known.has(w)) return this.known.get(w);
      let parts = Array.from(new TextEncoder().encode(w), (b) => this.letters[b]);
      parts[parts.length - 1] += "</w>";
      while (parts.length > 1) {
        let best = Infinity, pair = "";
        for (let i = 0; i < parts.length - 1; i++) {
          const rank = this.ranks.get(`${parts[i]} ${parts[i + 1]}`);
          if (rank < best) (best = rank), (pair = i);
        }
        if (best === Infinity) break;
        const a = parts[pair], b = parts[pair + 1], next = [];
        for (let i = 0; i < parts.length; i++) {
          if (i < parts.length - 1 && parts[i] === a && parts[i + 1] === b) next.push(a + b), i++;
          else next.push(parts[i]);
        }
        parts = next;
      }
      const ids = parts.map((p) => this.ids.get(p)).filter((n) => n !== undefined);
      this.known.set(w, ids);
      return ids;
    }
    cut(text) {
      const words = String(text).replace(/\s+/g, " ").trim().toLowerCase().match(/'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/gu) || [];
      const ids = words.flatMap((w) => this.word(w)).slice(0, LENGTH - 2);
      const out = new BigInt64Array(LENGTH);
      [this.start, ...ids, this.end].forEach((id, i) => (out[i] = BigInt(id)));
      return out;
    }
  }

  // ---------- each step's place in the video ----------
  const ENOUGH = 0.7; // how far above its own usual likeness a picture has to be to speak for a step
  const LEAST_S = 4; // a step's shortest stretch, where the video is long enough
  // How alike each picture and each step are, against how alike that step is to the video's pictures as a whole; then the
  // stretches, one for each step and in the recipe's order, that are the most alike together (whatever lies between them,
  // talking or waiting, belongs to none). A step's clip is the best `longest` seconds of its stretch. (How much a clip stands
  // out says nothing of whether it's right: on a real cooking video the one wrong clip of six stood out most. So nothing is
  // called sure; they're there to be looked over.)
  function match(pictures, steps, { every = 2, longest = 12 } = {}) {
    const T = pictures.length, n = steps.length;
    if (!T || !n) return steps.map(() => null);
    const z = steps.map((s) => {
      const row = Float64Array.from(pictures, (p) => {
        let sum = 0;
        for (let k = 0; k < s.length; k++) sum += p[k] * s[k];
        return sum;
      });
      const mean = row.reduce((a, b) => a + b, 0) / T;
      return row.map((v) => v - mean);
    });
    let all = 0;
    for (const row of z) for (const v of row) all += v * v;
    const spread = Math.sqrt(all / (T * n)) || 1;
    for (const row of z) for (let t = 0; t < T; t++) row[t] /= spread;
    const least = Math.max(1, Math.min(Math.round(LEAST_S / every), Math.floor(T / n)));
    // (fewer pictures than steps: each step gets its share of the video)
    if (T < n) return steps.map((_, i) => ({ start: round((i * T * every) / n), end: round(((i + 1) * T * every) / n) }));
    const NEVER = -Infinity;
    let before = new Float64Array(T + 1); // the best so far with the steps before this one, ended by picture t
    const from = [], to = [];
    for (let i = 0; i < n; i++) {
      const sum = new Float64Array(T + 1);
      for (let t = 0; t < T; t++) sum[t + 1] = sum[t] + z[i][t] - ENOUGH;
      const now = new Float64Array(T + 1).fill(NEVER), a = new Int32Array(T + 1), b = new Int32Array(T + 1);
      let best = NEVER, at = 0;
      for (let t = least; t <= T; t++) {
        const s = t - least, v = before[s] - sum[s];
        if (v > best) (best = v), (at = s);
        const here = best + sum[t];
        if (here >= now[t - 1] && here > NEVER) (now[t] = here), (a[t] = at), (b[t] = t);
        else (now[t] = now[t - 1]), (a[t] = a[t - 1]), (b[t] = b[t - 1]);
      }
      from.push(a);
      to.push(b);
      before = now;
    }
    const out = new Array(n);
    for (let i = n - 1, t = T; i >= 0; i--) {
      const s = from[i][t], e = to[i][t], wide = Math.max(1, Math.min(e - s, Math.round(longest / every)));
      let best = NEVER, at = s;
      for (let k = s; k + wide <= e; k++) {
        let v = 0;
        for (let j = k; j < k + wide; j++) v += z[i][j];
        if (v > best) (best = v), (at = k);
      }
      out[i] = { start: round(at * every), end: round((at + wide) * every) };
      t = s;
    }
    return out;
  }
  const round = (v) => Math.round(v * 10) / 10;

  // ---------- a clip ----------
  // 640 across at most and 24 pictures a second at most, so that a page of ten steps is a few MB; as H.264 and AAC, which
  // every phone and browser plays.
  function clipArgs({ start, length, sound = true }, input, out) {
    return ["-y", "-ss", Number(start).toFixed(3), "-i", input, "-t", Number(length).toFixed(3), "-map", "0:v:0", ...(sound ? ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "64k", "-ac", "1"] : ["-an"]), "-sn", "-dn",
      "-vf", "fps=fps=min(24\\,source_fps),scale=trunc(min(640\\,iw)/2)*2:-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-f", "mp4", out];
  }

  // ---------- the page ----------
  const esc = (v) => String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  function base64(bytes) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 32766) parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 32766))));
    return parts.join("");
  }
  const STYLE = `
  :root { color-scheme: light dark; --page: #faf9f7; --ink: #1f1e1c; --quiet: #6b6862; --line: #e3e0da; --clip: #ece9e3; }
  @media (prefers-color-scheme: dark) { :root { --page: #1b1a19; --ink: #f0eeea; --quiet: #a5a19a; --line: #383633; --clip: #2a2826; } }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--ink); font: 17px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 820px; margin: 0 auto; padding: 32px 20px 56px; }
  h1 { font-size: 30px; line-height: 1.2; letter-spacing: -0.01em; margin: 0 0 6px; overflow-wrap: anywhere; }
  .count { color: var(--quiet); margin: 0 0 24px; }
  h2 { font-size: 18px; margin: 28px 0 8px; }
  .ingredients { margin: 0; padding: 0; list-style: none; columns: 2; column-gap: 32px; }
  .ingredients li { break-inside: avoid; padding: 4px 0; overflow-wrap: anywhere; }
  .steps { margin: 0; padding: 0; list-style: none; }
  .steps > li { display: grid; grid-template-columns: 300px 1fr; gap: 20px; align-items: start; padding: 18px 0; border-top: 1px solid var(--line); break-inside: avoid; }
  .steps > li.words { grid-template-columns: 1fr; }
  video { display: block; width: 100%; max-height: 420px; border-radius: 10px; background: var(--clip); }
  .steps p { margin: 0; overflow-wrap: anywhere; }
  .steps b { margin-right: 4px; }
  @media (max-width: 620px) { main { padding: 22px 16px 40px; } .ingredients { columns: 1; } .steps > li { grid-template-columns: 1fr; gap: 10px; } }
  @media print { video::-webkit-media-controls { display: none; } }`;
  // Each clip is kept as text in the page and handed to its player as a file of its own when the page opens: Safari doesn't
  // play a video written into its address. Only one plays at a time.
  const SCRIPT = `
  for (const v of document.querySelectorAll("video[data-clip]")) {
    const text = atob(document.getElementById(v.dataset.clip).textContent), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    v.src = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
    v.addEventListener("play", () => { for (const o of document.querySelectorAll("video")) if (o !== v) o.pause(); });
  }`;
  function page(recipe, clips = []) {
    const name = recipe.name || "Recipe", n = recipe.steps.length;
    const parts = [`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; media-src blob:; base-uri 'none'; form-action 'none'">
<title>${esc(name)}</title>
<style>${STYLE}
</style>
</head>
<body>
<main>
<h1>${esc(name)}</h1>
<p class="count">${n} step${n === 1 ? "" : "s"}</p>
`];
    if (recipe.ingredients.length) parts.push(`<h2>Ingredients</h2>\n<ul class="ingredients">\n${recipe.ingredients.map((x) => `<li>${esc(x)}</li>`).join("\n")}\n</ul>\n`);
    parts.push(`<h2>Steps</h2>\n<ol class="steps">\n`);
    recipe.steps.forEach((text, i) => {
      const c = clips[i];
      const video = c ? `<video data-clip="clip${i + 1}" controls loop playsinline preload="metadata"${c.poster ? ` poster="${esc(c.poster)}"` : ""} aria-label="Step ${i + 1}: a clip of ${Math.round(c.seconds)} seconds"></video>` : "";
      parts.push(`<li${c ? "" : ' class="words"'}>${video}<p><b>${i + 1}.</b> ${esc(text)}</p></li>\n`);
    });
    parts.push("</ol>\n</main>\n");
    clips.forEach((c, i) => c && i < n && parts.push(`<script type="text/plain" id="clip${i + 1}">`, base64(c.video), "</script>\n"));
    parts.push(`<script>${SCRIPT}\n</script>\n</body>\n</html>\n`);
    return parts;
  }

  const api = { parse, phrases, Pieces, match, clipArgs, page, LONGEST_CLIP };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.RecipeCore = api;
})(typeof window !== "undefined" ? window : globalThis);
