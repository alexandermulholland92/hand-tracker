/**
 * plant-fungus-namer.js — Plant & Fungus Namer's first page (an app of its own, 2026-12-23, on every platform: the
 * computer apps' "plants" app opens it, and it's the phones' apps' start page): the Plant & Fungus Namer page
 * (plant-namer.html) on its own. It marks the tab as the app's (sessionStorage, as 3d-models.js does for 3D Models),
 * which plant-namer-page.js reads (no "Back to tracker" there: there's no tracker in the app), and opens it in its place,
 * so the phone's Back leaves the app from there.
 */

(function () {
  try {
    sessionStorage.setItem("hand-tracker:app", "plants");
  } catch {}
  location.replace("plant-namer.html");
})();
