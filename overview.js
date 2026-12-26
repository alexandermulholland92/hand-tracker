/**
 * overview.js — the website's overview page (overview.html; the user, 2026-12-26: "Add the hand tracker overview as
 * another page but the first one"): its sections opened and closed together, all of them open and in the light look while
 * it's printed, and each app's files for each device, from the Download menu's own lists (download-menu.js), so the two
 * can't differ.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const { APPS, DEVICES, EXTENSION, RELEASE } = DownloadMenu;
  const PLAY = "https://play.google.com/store/apps/details?id=com.handtracker.app";
  const parts = [...document.querySelectorAll(".part")];
  const all = (open) => parts.forEach((p) => (p.open = open));
  $("openAll").addEventListener("click", () => all(true));
  $("closeAll").addEventListener("click", () => all(false));

  // Printed: every section, dark letters on white, and back as it was afterwards.
  let before = null;
  addEventListener("beforeprint", () => {
    if (before) return;
    before = { open: parts.map((p) => p.open), look: document.documentElement.dataset.look };
    $("files").hidden = true;
    all(true);
    document.documentElement.dataset.look = "light";
  });
  addEventListener("afterprint", () => {
    if (!before) return;
    parts.forEach((p, i) => (p.open = before.open[i]));
    document.documentElement.dataset.look = before.look;
    before = null;
  });
  $("print").addEventListener("click", () => print());

  // This build (build-web.js's meta): the version its files on the release are named with, and its day. A copy run from
  // the source folder has none: its files are then on the release's own page.
  const build = document.querySelector('meta[name="hand-tracker-build"]');
  const v = build && /^\d+\.\d+\.\d+$/.test(build.dataset.version || "") ? build.dataset.version : "";
  const made = build && new Date(build.content);
  if (v && !isNaN(made)) $("builtWhen").textContent = ` (version ${v}, built ${made.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })})`;

  // The files of one app, or of one system, as links in a box over the page.
  let from = null;
  const row = (title, href, note) => {
    const li = document.createElement("li"), a = document.createElement("a"), b = document.createElement("b"), small = document.createElement("small");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    b.textContent = title;
    small.textContent = note;
    a.append(b, small);
    li.append(a);
    return li;
  };
  const file = (title, name) => row(title, `${RELEASE}/download/latest-build/${name}`, name);
  const extension = () => file("Chrome, Edge, Brave and other Chromium browsers", `HandTracker-${v}-chrome-extension.zip`);
  const onPlay = (title) => row(title, PLAY, "play.google.com · updates itself; remove a copy installed from a file first");
  const devicesOf = (a) => DEVICES.filter((d) => !d.only || d.only(a));
  function show(title, rows, button) {
    from = button;
    $("filesTitle").textContent = title;
    $("filesList").replaceChildren(...(v ? rows : [row("All files on GitHub", `${RELEASE}/tag/latest-build`, "The Latest build release")]));
    $("files").hidden = false;
    $("filesClose").focus();
  }
  function close() {
    if ($("files").hidden) return;
    $("files").hidden = true;
    if (from) from.focus();
  }
  document.querySelectorAll("[data-app]").forEach((b) =>
    b.addEventListener("click", () => {
      const a = APPS.find((x) => x.name === b.dataset.app);
      if (!a) return show("Chrome extension", [extension()], b);
      const rows = devicesOf(a).map((d) => file(d.label, d.file(a, v)));
      if (a.file === "HandTracker") rows.unshift(onPlay("Android, from Google Play"));
      show(a.name, rows, b);
    })
  );
  // (a system: its devices' ids start with its name, "mac-arm64" and "mac-x64")
  document.querySelectorAll("[data-os]").forEach((b) =>
    b.addEventListener("click", () => {
      const os = b.dataset.os;
      if (os === EXTENSION.id) return show("Chrome extension", [extension()], b);
      const own = DEVICES.filter((d) => d.id.startsWith(os));
      const rows = own.flatMap((d) => APPS.filter((a) => devicesOf(a).includes(d)).map((a) => file(own.length > 1 ? `${a.name} · ${d.label}` : a.name, d.file(a, v))));
      if (os === "android") rows.unshift(onPlay("Hand Tracker · Google Play"));
      show(b.textContent, rows, b);
    })
  );
  $("filesClose").addEventListener("click", close);
  $("files").addEventListener("click", (e) => e.target === $("files") && close());
  addEventListener("keydown", (e) => e.key === "Escape" && close());
})();
