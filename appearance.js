// appearance.js: the look of every page (theme.css): the user, 2026-11-28, "A choice in settings": Auto (this
// device's own light or dark), Polished dark, Light, Glassy dark or Bright and colorful. Remembered on this device (each
// app its own; every page of one app follows a change at once), and set before the page is drawn: loaded in <head>.
// Glassy dark until one is chosen (the user, 2026-12-04: "Have the theme be glassy dark for all apps by default"; it
// was Auto): a choice made before stays, Auto now kept as one too.
//   Appearance.LOOKS: [[value, label]]; Appearance.get() / set(value); Appearance.look(): the one shown now.
//   Any <select data-appearance> on the page is filled with the choices and kept to the setting.
(function (global) {
  const KEY = "hand-tracker:appearance";
  const FIRST = "glass"; // (the look until one is chosen)
  const LOOKS = [
    ["auto", "Auto (this device's light or dark)"],
    ["dark", "Polished dark"],
    ["light", "Light"],
    ["glass", "Glassy dark"],
    ["bright", "Bright and colorful"],
  ];
  const root = document.documentElement;
  const dark = global.matchMedia ? global.matchMedia("(prefers-color-scheme: dark)") : null;
  const listeners = [];

  function get() {
    try {
      const v = global.localStorage.getItem(KEY);
      return LOOKS.some(([k]) => k === v) ? v : FIRST;
    } catch {
      return FIRST; // (storage blocked)
    }
  }
  const look = (choice = get()) => (choice === "auto" ? (dark && !dark.matches ? "light" : "dark") : choice);

  function apply() {
    const choice = get(), now = look(choice);
    if (root.dataset.look === now && root.dataset.lookChoice === choice) return;
    root.dataset.look = now;
    root.dataset.lookChoice = choice;
    // (the phone's own bars and the browser's tab strip take the page's color)
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta && document.head) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.appendChild(meta);
    }
    if (meta) meta.content = { dark: "#0c0d10", light: "#f2f4f7", glass: "#070912", bright: "#fbf7ff" }[now];
    for (const sel of document.querySelectorAll("select[data-appearance]")) sel.value = choice;
    for (const fn of listeners) {
      try {
        fn(now, choice);
      } catch {}
    }
  }

  function set(choice) {
    if (!LOOKS.some(([k]) => k === choice)) return;
    try {
      global.localStorage.setItem(KEY, choice);
    } catch {}
    apply();
  }

  function wire() {
    for (const sel of document.querySelectorAll("select[data-appearance]")) {
      if (sel.dataset.appearanceWired) continue;
      sel.dataset.appearanceWired = "1";
      sel.innerHTML = LOOKS.map(([v, label]) => `<option value="${v}">${label}</option>`).join("");
      sel.value = get();
      sel.addEventListener("change", () => set(sel.value));
    }
  }

  apply();
  if (dark && dark.addEventListener) dark.addEventListener("change", apply);
  global.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) apply(); // (another page of this app changed it)
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
  global.Appearance = { LOOKS, get, set, look: () => look(), onChange: (fn) => listeners.push(fn), wire };
})(typeof window !== "undefined" ? window : globalThis);
