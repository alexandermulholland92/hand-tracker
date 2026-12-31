/**
 * recipe-builder-app.js — Recipe Builder's first page (an app of its own, 2026-12-31, on every platform; the user: "make the
 * recipe builder its own app like the others": the computer apps' "recipes" app opens it, and it's the phones' apps' start
 * page): the Recipe Builder page (recipe-builder.html) on its own. It marks the tab as the app's (sessionStorage, as
 * sign-reader-app.js does for Sign Reader), which recipe-builder-page.js reads (no "Back to tracker" there: there's no
 * tracker in the app), and opens it in its place, so the phone's Back leaves the app from there.
 */

(function () {
  try {
    sessionStorage.setItem("hand-tracker:app", "recipes");
  } catch {}
  location.replace("recipe-builder.html");
})();
