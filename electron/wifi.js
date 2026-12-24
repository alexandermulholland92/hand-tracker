/**
 * wifi.js — this computer's Wi-Fi, through NetworkManager (Linux: a Raspberry Pi camera rig,
 * say), for remote recording's page (electron/remote-record.js lets only phones on the Pi's
 * own hotspot or over Tailscale use it): the networks around, and joining one.
 *
 *   const wifi = createWifi();   // null where there's no NetworkManager
 *   wifi.available()             // nmcli answered
 *   wifi.status()                // { connecting: ssid | null, last: { ssid, ok, message, at } | null,
 *                                //   hotspot: { available, on, forced, ssid, keeper, beside } }
 *   await wifi.list()            // { device, current: { ssid, signal } | null, networks: [{ ssid, signal, secure, saved }],
 *                                //   saved: [ssid], hotspot }
 *   wifi.connect(ssid, password) // -> { ok, message } now; joining goes on in the background
 *   await wifi.save(ssid, password)  // kept, to be joined by itself when it's in range (not now)
 *   await wifi.forget(ssid)      // a saved one deleted
 *   await wifi.hotspotMode(on)   // hotspot mode: the hotspot on, and it stays on (whatever's in
 *                                // range) until switched off or the computer restarts
 *
 * The hotspot's own network (pi/hotspot-setup.sh) isn't listed. The hotspot is the Wi-Fi itself
 * when that isn't on a network, so joining one turns it off (and it comes back if the network
 * can't be joined). A network that couldn't be joined (a wrong password, say) isn't kept.
 * Hotspot mode is a file in the logged-in person's /run/user (gone when the computer restarts)
 * that hotspot-setup.sh's keeper looks for (one set up or updated since it had hotspot mode).
 *
 * A travel router (hotspot-setup.sh --travel; the user, 2026-12-21, of pi with a USB Wi-Fi adapter:
 * "1 and 2"): networks are listed and joined on the adapter, and the hotspot (on wlan0, the Pi's own
 * Wi-Fi) stays on beside it, sharing the adapter's network; a saved network is joined with the copy
 * of it the adapter has.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const HOTSPOT = "Hand Tracker hotspot";
const KEEPER = "/usr/local/sbin/hand-tracker-hotspot";
const HOTSPOT_DEV = "wlan0"; // (the hotspot's own Wi-Fi: hotspot-setup.sh's)
const TRAVEL = "/etc/hand-tracker/travel-router"; // (hotspot-setup.sh --travel: a USB Wi-Fi adapter the way out)
const UPLINK = "/run/hand-tracker-hotspot.travel"; // (its keeper: the adapter's name while it's the way out, wlan0 the hotspot)
const modeFile = () => path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid ? process.getuid() : 0}`, "hand-tracker-hotspot-mode");

function nmcli(args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    execFile("nmcli", args, { timeout, maxBuffer: 1 << 20, env: { ...process.env, LC_ALL: "C" } }, (err, out, errOut) => {
      if (err) reject(new Error(String(errOut || err.message).trim().replace(/^Error:\s*/, "")));
      else resolve(String(out));
    });
  });
}

// nmcli -t's fields: split at ":" that isn't escaped ("\:"), then unescaped.
function fields(line) {
  const out = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && i + 1 < line.length) cur += line[++i];
    else if (line[i] === ":") {
      out.push(cur);
      cur = "";
    } else cur += line[i];
  }
  out.push(cur);
  return out;
}

// The nmcli steps that join a network: a saved one is brought up (with the new password, if
// one's given); a new one is made first, with the security it was seen with when listed. Not
// "nmcli device wifi connect", which needs the network in the Wi-Fi's own latest look around:
// while the Wi-Fi is the hotspot that look is old, and the profile it makes then has no
// security ("802-11-wireless-security.key-mgmt: property is missing").
// security: what the list said ("WPA2", "WPA1 WPA2", "WPA3", "--"); WPA3 alone is SAE.
// fits: the saved one is already for this Wi-Fi (a travel router's adapter's copy, kept to "wlx*"): not tied to it by name.
function joinSteps({ ssid, password, dev, savedName, security, fits }) {
  const keyMgmt = /WPA1|WPA2/.test(security || "") || !/WPA3/.test(security || "") ? "wpa-psk" : "sae";
  const secret = password ? ["wifi-sec.key-mgmt", keyMgmt, "wifi-sec.psk", password] : [];
  const steps = [];
  let name = savedName;
  if (!name) {
    name = ssid;
    steps.push(["connection", "add", "type", "wifi", "ifname", dev, "con-name", name, "ssid", ssid, ...secret]);
  } else if (password) {
    steps.push(["connection", "modify", name, ...secret]);
  }
  // On the normal Wi-Fi only (not a hotspot's own interface).
  if (savedName && !fits) steps.push(["connection", "modify", name, "connection.interface-name", dev]);
  steps.push(["--wait", "30", "connection", "up", "id", name, "ifname", dev]);
  return steps;
}

// Whether a saved network (its connection.interface-name and match.interface-name) can be joined on
// that Wi-Fi: tied to it by name, or to names like it ("wlx*": a travel router's adapter's copies),
// or to none.
function fitsDevice(iface, match, dev) {
  if (iface) return iface === dev;
  if (!match) return true;
  return match.split(",").some((p) => new RegExp("^" + p.trim().replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$").test(dev));
}

// Why a network couldn't be joined, in a few words.
function why(err) {
  const m = String((err && err.message) || err);
  if (/secrets were required|802-1x|psk|password/i.test(m)) return "the password isn't right";
  if (/no network with ssid|not found/i.test(m)) return "it isn't in range any more";
  if (/not authorized|insufficient privileges/i.test(m)) return "Hand Tracker isn't allowed to change the Wi-Fi here";
  return m.split("\n")[0].slice(0, 160);
}

function createWifi() {
  if (process.platform !== "linux") return null;
  let ok = false;
  let connecting = null;
  let last = null;
  const seen = new Map(); // network name -> its security, from the last list
  nmcli(["--version"], 5000).then(() => {
    ok = true;
    lookAtHotspot().catch(() => {}); // (its hotspot, known from the start)
  }, () => (ok = false));

  // The Wi-Fi devices (wlan0 on a Pi; a travel router's USB adapter beside it).
  async function wifiDevices() {
    const out = [];
    for (const line of (await nmcli(["-t", "-f", "DEVICE,TYPE", "device"])).split("\n")) {
      const [dev, type] = fields(line);
      if (type === "wifi") out.push(dev);
    }
    return out;
  }
  // A travel router's adapter: on one, networks are joined on it (wlan0 is the hotspot beside it).
  const travel = () => fs.existsSync(TRAVEL);
  // The Wi-Fi device networks are joined on: a travel router's adapter, else the first (wlan0 on a Pi).
  async function device() {
    const devs = await wifiDevices();
    if (!devs.length) throw new Error("No Wi-Fi here.");
    if (travel()) return devs.find((d) => d !== HOTSPOT_DEV) || devs[0];
    return devs[0];
  }
  // The hotspot's own Wi-Fi.
  async function hotspotDevice() {
    const devs = await wifiDevices();
    return devs.includes(HOTSPOT_DEV) ? HOTSPOT_DEV : device();
  }

  // The saved Wi-Fi networks: connection name by network name (not the hotspot); with dev, the one
  // that can be joined on that Wi-Fi first (fits: it's for it already).
  async function savedOn(dev) {
    const out = new Map();
    for (const line of (await nmcli(["-t", "-f", "NAME,TYPE", "connection", "show"])).split("\n")) {
      const [name, type] = fields(line);
      if (type !== "802-11-wireless" || name === HOTSPOT) continue;
      const got = {};
      const said = await nmcli(["-e", "no", "-t", "-f", "802-11-wireless.ssid,connection.interface-name,match.interface-name", "connection", "show", name]).catch(() => "");
      for (const l of said.split("\n")) {
        const i = l.indexOf(":");
        if (i > 0) got[l.slice(0, i)] = l.slice(i + 1);
      }
      const ssid = (got["802-11-wireless.ssid"] || "").trim();
      if (!ssid) continue;
      const iface = (got["connection.interface-name"] || "").trim();
      const match = (got["match.interface-name"] || "").trim();
      const fits = !!dev && fitsDevice(iface, match, dev) && !!(iface || match);
      const usable = !dev || fitsDevice(iface, match, dev);
      const had = out.get(ssid);
      if (!had || (usable && !had.usable) || (fits && !had.fits)) out.set(ssid, { name, fits, usable });
    }
    return out;
  }
  async function saved(dev) {
    return new Map([...(await savedOn(dev))].map(([ssid, x]) => [ssid, x.name]));
  }

  async function list() {
    const dev = await device();
    const known = await saved();
    const hotspotSsid = (await nmcli(["-g", "802-11-wireless.ssid", "connection", "show", HOTSPOT]).catch(() => "")).trim();
    const out = await nmcli(["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list", "ifname", dev, "--rescan", "auto"], 30000);
    const bySsid = new Map();
    let current = null;
    for (const line of out.split("\n")) {
      const [inUse, ssid, signal, security] = fields(line);
      if (!ssid || ssid === hotspotSsid) continue;
      const n = { ssid, signal: Number(signal) || 0, secure: !!security && security !== "--", saved: known.has(ssid) };
      if (security) seen.set(ssid, security);
      if (inUse.trim() === "*") current = { ssid, signal: n.signal };
      const had = bySsid.get(ssid);
      if (!had || had.signal < n.signal) bySsid.set(ssid, n);
    }
    return { device: dev, current, networks: [...bySsid.values()].sort((a, b) => b.signal - a.signal).slice(0, 40) };
  }

  function connect(ssid, password) {
    if (connecting) return { ok: false, message: `Still joining ${connecting}…` };
    connecting = ssid;
    last = null;
    (async () => {
      let made = false;
      try {
        const dev = await device();
        const had = (await savedOn(dev)).get(ssid);
        // (a travel router: the adapter's own copy of a saved network, or a new one for it; wlan0's left as it is)
        const savedName = had && (had.usable || !travel()) ? had.name : undefined;
        made = !savedName;
        for (const args of joinSteps({ ssid, password, dev, savedName, security: seen.get(ssid), fits: !!(had && had.fits && savedName) })) await nmcli(args, 45000);
        last = { ssid, ok: true, message: `Joined ${ssid}.`, at: Date.now() };
      } catch (err) {
        // A network that couldn't be joined isn't kept (NetworkManager would keep trying it).
        if (made) {
          const dev = await device().catch(() => null);
          const left = (await savedOn(dev).catch(() => new Map())).get(ssid);
          if (left && (!dev || left.fits)) await nmcli(["connection", "delete", "id", left.name]).catch(() => {});
        }
        last = { ssid, ok: false, message: `Couldn't join ${ssid}: ${why(err)}.`, at: Date.now() };
      } finally {
        connecting = null;
      }
    })();
    if (travel()) return { ok: true, message: `Joining ${ssid} on the USB Wi-Fi adapter… The hotspot stays on, sharing it once it's joined.` };
    return { ok: true, message: `Joining ${ssid}… The hotspot goes off while this computer is on it: to keep reaching it, join ${ssid} on this phone too (or use Tailscale). If it can't be joined, the hotspot comes back within a minute.` };
  }

  // ---------- the hotspot ----------
  let hot = { available: false, on: false, ssid: "" };
  const keeper = () => {
    try {
      return fs.readFileSync(KEEPER, "utf8").includes("hand-tracker-hotspot-mode");
    } catch {
      return false;
    }
  };
  const forced = () => fs.existsSync(modeFile());
  async function lookAtHotspot() {
    const ssid = (await nmcli(["-g", "802-11-wireless.ssid", "connection", "show", HOTSPOT]).catch(() => "")).trim();
    const active = (await nmcli(["-t", "-f", "NAME", "connection", "show", "--active"]).catch(() => "")).split("\n").map((l) => fields(l)[0]);
    hot = { available: !!ssid, on: active.includes(HOTSPOT), ssid };
    return hotspot();
  }
  // (beside: a travel router's, on beside the network its adapter is on)
  const hotspot = () => ({ ...hot, forced: forced(), keeper: keeper(), beside: hot.on && fs.existsSync(UPLINK) });
  if (process.platform === "linux") {
    const t = setInterval(() => ok && lookAtHotspot().catch(() => {}), 15000);
    if (t.unref) t.unref();
  }

  async function hotspotMode(on) {
    await lookAtHotspot();
    if (!hot.available) return { ok: false, message: "This computer has no hotspot: set one up with pi/hotspot-setup.sh." };
    if (!keeper()) return { ok: false, message: "Its hotspot needs updating for hotspot mode first: on it, run sudo bash hotspot-setup.sh --update." };
    const dev = await hotspotDevice();
    if (on) {
      const now = (await nmcli(["-g", "GENERAL.CONNECTION", "device", "show", dev]).catch(() => "")).trim();
      const was = now && now !== HOTSPOT ? { ssid: now } : null;
      fs.writeFileSync(modeFile(), String(Date.now()));
      // (In the background: a phone reaching it over the same Wi-Fi loses it now.)
      nmcli(["--wait", "20", "connection", "up", HOTSPOT, "ifname", dev], 30000).then(lookAtHotspot, () => {});
      return { ok: true, message: `Hotspot mode: ${was ? `this computer leaves ${was.ssid}, and ` : ""}its hotspot ${hot.ssid} stays on until you switch it back (or it restarts). To keep reaching it, join ${hot.ssid} on this phone (or use Bluetooth).` };
    }
    fs.rmSync(modeFile(), { force: true });
    // (a travel router with its adapter the way out: the hotspot stays on beside it)
    if (fs.existsSync(UPLINK)) return { ok: true, message: `Hotspot mode is off: ${hot.ssid} stays on beside the USB Wi-Fi adapter's network, as a travel router's does.` };
    if (hot.on) nmcli(["connection", "down", HOTSPOT], 30000).then(() => nmcli(["device", "connect", dev], 45000)).catch(() => {}).finally(() => lookAtHotspot().catch(() => {}));
    return { ok: true, message: "Back to Wi-Fi: this computer joins a saved network in range (its hotspot comes back if there's none). To keep reaching it, join that network on this phone too (or use Tailscale)." };
  }

  // ---------- saved networks ----------
  async function save(ssid, password) {
    const dev = await device();
    const had = (await savedOn(dev)).get(ssid);
    const name = had && (had.usable || !travel()) ? had.name : undefined;
    const security = seen.get(ssid) || "";
    const keyMgmt = /WPA1|WPA2/.test(security) || !/WPA3/.test(security) ? "wpa-psk" : "sae";
    const secret = password ? ["wifi-sec.key-mgmt", keyMgmt, "wifi-sec.psk", password] : [];
    if (name) {
      if (password) await nmcli(["connection", "modify", name, ...secret]);
      return { ok: true, message: password ? `${ssid} was saved already: its password is the new one.` : `${ssid} is saved already.` };
    }
    await nmcli(["connection", "add", "type", "wifi", "ifname", dev, "con-name", ssid, "ssid", ssid, "connection.autoconnect", "yes", ...secret]);
    return { ok: true, message: `Saved ${ssid}: this computer joins it by itself when it's in range${hot.on ? " (while the hotspot has no phone on it, it looks every three minutes)" : ""}.` };
  }

  async function forget(ssid) {
    const names = [];
    for (const line of (await nmcli(["-t", "-f", "NAME,TYPE,ACTIVE", "connection", "show"])).split("\n")) {
      const [name, type, active] = fields(line);
      if (type !== "802-11-wireless" || name === HOTSPOT) continue;
      const s = (await nmcli(["-g", "802-11-wireless.ssid", "connection", "show", name]).catch(() => "")).trim();
      if (s === ssid) names.push({ name, active: active === "yes" });
    }
    if (!names.length) return { ok: false, message: `${ssid} isn't saved here.` };
    for (const n of names) await nmcli(["connection", "delete", "id", n.name]);
    const left = names.some((n) => n.active);
    return { ok: true, message: `Forgot ${ssid}${left ? ": this computer left it (it joins another saved network in range, or its hotspot comes on)" : ""}.` };
  }

  async function listAll() {
    const out = await list();
    out.saved = [...(await saved()).keys()].sort((a, b) => a.localeCompare(b));
    out.hotspot = await lookAtHotspot();
    return out;
  }

  return { available: () => ok, status: () => ({ connecting, last, hotspot: hotspot() }), list: listAll, connect, save, forget, hotspotMode };
}

module.exports = { createWifi, fields, joinSteps, fitsDevice, modeFile };
