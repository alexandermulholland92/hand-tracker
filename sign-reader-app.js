/**
 * sign-reader-app.js — Sign Reader's first page (an app of its own, 2026-12-25, on every platform: the computer apps'
 * "signs" app opens it, and it's the phones' apps' start page): the Sign Reader page (sign-reader.html) on its own. It
 * marks the tab as the app's (sessionStorage, as plant-fungus-namer.js does for Plant & Fungus Namer), which
 * sign-reader-page.js reads (no "Back to tracker" there: there's no tracker in the app), and opens it in its place, so
 * the phone's Back leaves the app from there.
 */

(function () {
  try {
    sessionStorage.setItem("hand-tracker:app", "signs");
  } catch {}
  location.replace("sign-reader.html");
})();
