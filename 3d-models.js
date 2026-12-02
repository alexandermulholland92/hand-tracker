/**
 * 3d-models.js — 3D Models' first page (an app of its own, 2026-12-02, on every platform: the computer apps' "models"
 * app opens it, and it's the phones' apps' start page): the 3D Models page (models.html) on its own. It marks the tab
 * as 3D Models' (sessionStorage, as recording-converter.js does for the Recording Converter), which models.js reads (no
 * "Back to tracker" there: there's no tracker in the app; its own "Computers & devices"), and opens it in its place,
 * so the phone's Back leaves the app from there.
 */

(function () {
  try {
    sessionStorage.setItem("hand-tracker:app", "models");
  } catch {}
  location.replace("models.html");
})();
