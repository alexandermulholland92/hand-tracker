// A phone app's web view as the pages see it, with nothing of Node in it (its window is sandboxed; fake-capacitor.js needs
// Node, and Electron crashes when Hand Tracker's page is left while its camera and hand model are still starting with Node in
// the page: by any of its links, 2026-12-30). For checks that go from page to page: every plugin's there and answers with
// nothing.
const plugin = () => new Proxy({}, {
  get: (_target, method) => {
    if (method === "then") return undefined;
    if (method === "addListener") return () => Promise.resolve({ remove: async () => {} });
    return () => (/^(get|is|has|list|status)/.test(String(method)) ? Promise.resolve({}) : new Promise(() => {}));
  },
});
const plugins = {}, one = (name) => (plugins[name] = plugins[name] || plugin());
window.Capacitor = {
  isNativePlatform: () => true, getPlatform: () => "android", isPluginAvailable: () => true, convertFileSrc: (path) => path,
  registerPlugin: one, Plugins: new Proxy({}, { get: (_target, name) => one(name) }),
};
