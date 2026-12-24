/**
 * electron/glasses.js — VITURE's XR glasses in the computers' apps (the page's side: glasses.js, glasses-view.js; the user,
 * 2026-12-24): their USB (which way your head is turned) read by the app's own pages, without a box to choose them in; and
 * the window moved onto the glasses' screen while a view is shown in them, then back to where it was.
 *
 *   glasses.register({ ses, isAppUrl })    // once, at the start (ses: the pages' session)
 *   window.desktop.glasses (preload.js):
 *     screens() -> [{ id, label, w, h, internal, current }]
 *     show(id)  -> true once this window is on that screen (full screen there is the page's own doing)
 *     back()    // where it was before the first show()
 */
const { BrowserWindow, ipcMain, screen } = require("electron");

const VENDOR = 0x35ca; // VITURE's

function register({ ses, isAppUrl }) {
  ses.setDevicePermissionHandler((d) => d.deviceType === "hid" && isAppUrl(d.origin) && !!d.device && d.device.vendorId === VENDOR);
  ses.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    const theirs = (details.deviceList || []).find((d) => d.vendorId === VENDOR);
    callback(theirs ? theirs.deviceId : null);
  });

  const before = new Map(); // a window moved: its id -> where it was ({ bounds, maximized })
  const own = (event) => (isAppUrl(event.senderFrame ? event.senderFrame.url : "") ? BrowserWindow.fromWebContents(event.sender) : null);
  const here = (win) => screen.getDisplayMatching(win.getBounds()).id;
  // A full window can't be moved: out of it first, whether it's still on its way (a Mac takes a moment) or was so by itself.
  const unfull = async (win) => {
    if (!win.isFullScreen()) return;
    const left = new Promise((done) => {
      win.once("leave-full-screen", done);
      setTimeout(done, 2000);
    });
    win.setFullScreen(false);
    await left;
  };

  ipcMain.handle("glasses:screens", (event) => {
    const win = own(event);
    if (!win) return [];
    const now = here(win);
    return screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label || "", w: d.size.width, h: d.size.height, internal: !!d.internal, current: d.id === now }));
  });
  ipcMain.handle("glasses:show", async (event, id) => {
    const win = own(event), to = screen.getAllDisplays().find((d) => d.id === id);
    if (!win || !to) return false;
    if (here(win) === to.id) return true;
    await unfull(win);
    if (win.isDestroyed()) return false;
    if (!before.has(win.id)) {
      const key = win.id;
      before.set(key, { bounds: win.getNormalBounds(), maximized: win.isMaximized() });
      win.once("closed", () => before.delete(key));
    }
    if (win.isMaximized()) win.unmaximize();
    win.setBounds(to.workArea);
    return here(win) === to.id;
  });
  ipcMain.handle("glasses:back", async (event) => {
    const win = own(event), was = win && before.get(win.id);
    if (!was) return false;
    before.delete(win.id);
    await unfull(win);
    if (win.isDestroyed()) return false;
    // (its screen unplugged meanwhile: onto one that's there)
    const at = screen.getDisplayMatching(was.bounds).workArea, b = was.bounds;
    const seen = b.x < at.x + at.width - 60 && b.x + b.width > at.x + 60 && b.y >= at.y - 20 && b.y < at.y + at.height - 60;
    win.setBounds(seen ? b : { ...b, x: at.x + 40, y: at.y + 40 });
    if (was.maximized) win.maximize();
    return true;
  });
}

module.exports = { register, VENDOR };
