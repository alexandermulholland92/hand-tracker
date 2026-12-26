/**
 * app-parts.js — where a folder of the app's own files is. It's the folder itself everywhere but in Hand Tracker's
 * Android app, whose APK leaves out a few big parts it doesn't always need, to be smaller (the user, 2026-12-12:
 * "optimize the code so that the apk for hand tracker isn't so large"): its video converter, readable text's reader,
 * far-away hands' body model and Sign Reader's face and body finder (scripts/make-app-parts.js). There each is downloaded
 * the first time it's wanted and kept on the phone (AppPartsPlugin.java), and its folder is where the phone keeps it.
 *
 *   await AppParts.path("node_modules/<folder>/", onProgress)  -> the folder's address (ending in "/"), or a file's
 *        onProgress({ got, size, title }) while it downloads (the first time only)
 *   await AppParts.size("node_modules/<folder>/")  -> how many bytes the part it's in is to download: 0 where it's in the app
 */
(function (global) {
  let parts = null;

  const plugin = () => {
    const cap = global.Capacitor;
    return cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.AppParts ? cap.Plugins.AppParts : null;
  };

  // The parts this app leaves out (none but in Hand Tracker's Android app).
  function leftOut() {
    if (!parts) {
      const p = plugin();
      parts = p ? p.list().then((r) => (r && r.parts) || []).catch(() => []) : Promise.resolve([]);
    }
    return parts;
  }

  const partOf = async (folder) => (await leftOut()).find((p) => p.prefixes.some((x) => folder.startsWith(x)));
  const size = async (folder) => ((await partOf(folder)) || { size: 0 }).size;

  async function path(folder, onProgress) {
    const part = await partOf(folder);
    if (!part) return folder;
    const p = plugin();
    const listener = onProgress
      ? await p.addListener("progress", (e) => {
          if (e && e.name === part.name) onProgress({ got: e.got, size: e.size, title: part.title });
        })
      : null;
    try {
      const { dir } = await p.get({ name: part.name, url: part.url, sha256: part.sha256, size: part.size });
      return `${global.Capacitor.convertFileSrc(`file://${dir}`)}/${folder}`;
    } catch (err) {
      throw new Error(`${part.title[0].toUpperCase()}${part.title.slice(1)} couldn't be downloaded (${(err && err.message) || err}). Check the connection and try again.`);
    } finally {
      if (listener) listener.remove();
    }
  }

  global.AppParts = { path, size };
})(window);
