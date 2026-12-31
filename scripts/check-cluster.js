/**
 * check-cluster.js — checks the Cluster app (its own app: --app=cluster) with a Pi simulated on
 * this computer: Cluster's real service (cluster/node, --simulate) beside a stand-in Hand Tracker
 * and a stand-in GitHub, found through HT_CLUSTER_NODES.
 *   npm run check:cluster        (Python 3 needed: PYTHON, else python3, python or py -3)
 * Checked in the app's window: the Pi listed with its modules' summaries; a module turned off
 * under ⚙ (and the Pi says so); Sentry turned off from Camera rigs (Hand Tracker is asked);
 * a module the page doesn't know shown all the same; Transmission's torrents moved in (with
 * cluster/test_apps.py's stand-in Transmission), each torrent's percentage (beside its name and on
 * a bar), each torrent's Traffic drop-down (its speeds,
 * totals, peers, a graph over 1 h and 24 h), asking for more peers, a waiting torrent moved up the
 * queue, and how many download, seed and connect at once; a download on another computer (its word posted
 * to the Pi's Downloads as one would send it: Download it on, the split and hand-over choices, its card,
 * Remove); on a phone (the app's plugins standing
 * in: fake-cluster-plugin.js), the Pi found and a job done from there, and this phone's apps (a
 * newer build's notice, the list, Update all, Install; the iPhone's notice only); in a browser, the
 * page as a Pi serves it (a second Pi asked through it, a job from a file picked there, its results
 * saved from a one-time link, another site's page refused); a Pi that stops answering faded, with
 * Forget; Hand Tracker ↗ at the top (the app started on a computer or phone, or offered where it's missing; a
 * browser's opens its page); with pyftpdlib (HT_TEST_PYFTPDLIB: a folder with it, for a Python that has asyncore), the
 * Pi's shared folders opened from this computer over its FTP link (a file fetched, one sent). The service's own checks:
 * cluster/test_cluster.py.
 */
const { app, BrowserWindow } = require("electron");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
app.commandLine.appendSwitch("use-fake-device-for-media-stream"); // (never this computer's own camera or microphone)
const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 400)})`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = require("net").createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(300);
  }
  return null;
}

function python() {
  for (const [cmd, args] of [[process.env.PYTHON, []], ["python3", []], ["python", []], ["py", ["-3"]]]) {
    if (!cmd) continue;
    const r = spawnSync(cmd, [...args, "--version"], { encoding: "utf8" });
    if (r.status === 0 && /Python 3\./.test(r.stdout + r.stderr)) return [cmd, args];
  }
  return null;
}

function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
}
const json = (res, code, body) => {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { "Content-Type": "application/json", "Content-Length": data.length });
  res.end(data);
};

// A stand-in Hand Tracker (its remote recording API) and GitHub (no newer build).
const HT = { armed: true, video: true, commands: [] };
const fakeHT = (req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "GET" && req.url === "/api/state") {
      return json(res, 200, { recording: false, saving: false, cameras: [{ name: "OAK-D-W", role: "Head", fps: 30, oak: true, chipC: 51 }], sentry: { armed: HT.armed },
        host: "sim-rig", video: HT.video, sound: true });
    }
    if (req.method === "POST" && req.url === "/api/command") {
      const msg = JSON.parse(body || "{}");
      HT.commands.push(msg);
      if (msg.action === "sentry") HT.armed = !!(msg.sentry && msg.sentry.armed);
      if (msg.action === "settings" && msg.settings && typeof msg.settings.video === "boolean") HT.video = msg.settings.video;
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: "Not found" });
  });
};
const fakeGitHub = (req, res) => json(res, 200, { target_commitish: "c".repeat(40), published_at: "2026-11-17T12:00:00Z", assets: [] });

function ask(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers: { "X-HT-Cluster": "1", Host: `127.0.0.1:${port}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (res) => {
      let s = "";
      res.on("data", (c) => (s += c));
      res.on("end", () => resolve(JSON.parse(s || "{}")));
    });
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

const py = python();
if (!py) {
  console.error("Python 3 is needed (PYTHON=…, python3, python or py -3).");
  process.exit(1);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-check-"));
const port = 47900 + Math.floor(Math.random() * 90);
// (an extra module, as one added later would be: the page has to show it without knowing it)
const nodeDir = path.join(tmp, "node");
fs.cpSync(path.join(ROOT, "cluster", "node"), nodeDir, { recursive: true, filter: (src) => !src.includes("__pycache__") });
// (the Cluster page beside the service, as a build puts it there: what a simulated Pi serves to a browser; its files as
// the service lists them, PAGE_FILES)
const pageFiles = (() => {
  const src = fs.readFileSync(path.join(ROOT, "cluster", "node", "ht_cluster.py"), "utf8");
  const block = src.slice(src.indexOf("PAGE_FILES = ("), src.indexOf("PAGE_TYPES = "));
  return [...block.replace(/#.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
})();
if (!pageFiles.includes("cluster.html") || !pageFiles.includes("remote-client.html")) throw new Error(`The Cluster page's files weren't found in ht_cluster.py: ${pageFiles}`);
for (const f of pageFiles) {
  fs.mkdirSync(path.dirname(path.join(nodeDir, "web", f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(nodeDir, "web", f));
}
fs.writeFileSync(path.join(nodeDir, "modules", "zz_later.py"), [
  'TITLE = "Later module"', "ORDER = 90", "ON = True",
  'SETTINGS = [{"key": "speed", "title": "Speed", "default": "slow", "choices": [["slow", "Slow"], ["fast", "Fast"]]}]',
  'def status(node): return {"summary": "Something new: speed " + str(node.setting("zz_later", "speed")), "warnings": ["A new warning"]}',
  'ACTIONS = {"poke": {"title": "Poke it", "run": lambda node, args: {"ok": True, "message": "Poked."}}}',
].join("\n"));

// Jobs: a clip in the simulated Pi's recordings folder, a file "from this computer", and a folder to
// save results in (the file pickers answer by themselves).
const recordings = path.join(tmp, "recordings");
const ffmpegPath = require("ffmpeg-static");
fs.mkdirSync(recordings);
spawnSync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=2", "-pix_fmt", "yuv420p", path.join(recordings, "Sentry_Head_2026-11-17_12-00-00.mp4")]);
const letter = path.join(tmp, "letter.txt");
fs.writeFileSync(letter, "hello from this computer\n");
const saveIn = path.join(tmp, "saved");
fs.mkdirSync(saveIn);
// (the Pi's FTP link, with pyftpdlib: a shared folder, as its NFS exports would be)
const ftpLib = process.env.HT_TEST_PYFTPDLIB || "";
const ftpShared = path.join(tmp, "ftp-shared", "shared");
fs.mkdirSync(ftpShared, { recursive: true });
fs.writeFileSync(path.join(ftpShared, "film.txt"), "a film");
const { dialog } = require("electron");
dialog.showOpenDialog = async (_win, options) => ({ canceled: false, filePaths: (options.properties || []).includes("openDirectory") ? [saveIn] : [letter] });

// Transmission: the window app's torrents to move in (cluster/test_apps.py's stand-ins: a Transmission's
// RPC, keeping its torrents in its settings folder, and a root helper that starts it).
const trHome = path.join(tmp, "home");
const gtk = path.join(trHome, ".config", "transmission");
const trConfig = path.join(tmp, "transmission");
for (const d of [path.join(gtk, "torrents"), path.join(gtk, "resume"), path.join(trHome, "Videos", "shows"), path.join(trHome, "Videos", "movies"), path.join(trHome, "Downloads")]) fs.mkdirSync(d, { recursive: true });
["Videos/shows", "Videos/shows", "Videos/movies"].forEach((sub, i) => {
  const dest = Buffer.from(path.join(trHome, ...sub.split("/")));
  fs.writeFileSync(path.join(gtk, "resume", `t${i}.resume`), Buffer.concat([Buffer.from(`d11:destination${dest.length}:`), dest, Buffer.from("5:addedi1ee")]));
  fs.writeFileSync(path.join(gtk, "torrents", `t${i}.torrent`), `d4:infod4:name2:t${i}ee`);
});
fs.writeFileSync(path.join(gtk, "settings.json"), JSON.stringify({ "download-dir": path.join(trHome, "Downloads"), "rpc-port": 9092, "download-queue-enabled": true, "download-queue-size": 3,
  "seed-queue-enabled": false, "seed-queue-size": 10, "peer-limit-global": 60, "peer-limit-per-torrent": 20, "peer-port": 51413 }));
const fakeTr = path.join(tmp, "fake-tr.py"), fakeHelper = path.join(tmp, "fake-helper.py");
spawnSync(py[0], [...py[1], "-c", "import sys; sys.path.insert(0, sys.argv[1]); import test_apps; open(sys.argv[2], 'w').write(test_apps.FAKE_TRANSMISSION); open(sys.argv[3], 'w').write(test_apps.FAKE_HELPER)",
  path.join(ROOT, "cluster"), fakeTr, fakeHelper]);
const fakeState = () => {
  try {
    return JSON.parse(fs.readFileSync(path.join(trConfig, "fake-state.json"), "utf8"));
  } catch {
    return {};
  }
};

let service = null;
process.argv.push("--app=cluster");
process.env.HT_CLUSTER_NODES = `127.0.0.1:${port}`;
const phonePort = port + 100; // (a phone of the cluster: the Cluster app's member service, simulated)
process.env.HT_CLUSTER_PHONES = `127.0.0.1:${phonePort}`;
process.env.HT_CLUSTER_ONLY = "1"; // (not the real Pis on this computer's Tailscale)
// (its folder from before the rename, 2026-11-25, "Pi Cluster", with what it kept: moved to the new name as it starts)
fs.mkdirSync(path.join(tmp, "Pi Cluster"));
fs.writeFileSync(path.join(tmp, "Pi Cluster", "kept-before.json"), "{}");
app.setPath("userData", path.join(tmp, "Cluster"));
require("../electron/main.js");
const folderMoved = fs.existsSync(path.join(tmp, "Cluster", "kept-before.json")) && !fs.existsSync(path.join(tmp, "Pi Cluster"));

app.whenReady().then(async () => {
  let code = 1;
  try {
    const ht = await serve(fakeHT);
    const gh = await serve(fakeGitHub);
    service = spawn(py[0], [...py[1], path.join(nodeDir, "ht_cluster.py"), "--simulate", "--port", String(port)], {
      env: {
        ...process.env, HT_CLUSTER_STATE: path.join(tmp, "state"), HT_CLUSTER_HT_URL: `http://127.0.0.1:${ht.address().port}`, HT_CLUSTER_GITHUB_API: `http://127.0.0.1:${gh.address().port}`,
        HT_CLUSTER_JOBS_DIR: path.join(tmp, "jobs"), HT_CLUSTER_FFMPEG: ffmpegPath, HT_CLUSTER_SIM_RECORDINGS: recordings, PYTHONDONTWRITEBYTECODE: "1",
        HT_CLUSTER_SIM_NAME: os.hostname().split(".")[0], HT_CLUSTER_ROOT_HELPER: fakeHelper, HT_TEST_HELPER_LOG: path.join(tmp, "helper.log"), HT_TEST_FAKE_TR: fakeTr,
        HT_CLUSTER_TR_PORT: String(await freePort()), HT_CLUSTER_TR_OLD_PORT: String(await freePort()), HT_CLUSTER_TR_CONFIG: trConfig, HT_CLUSTER_SIM_GTK: gtk,
        HT_CLUSTER_SIM_HOME: trHome, HT_CLUSTER_SIM_FAST: "1", HT_CLUSTER_SIM_WIFI: path.join(tmp, "wifi.json"),
        ...(ftpLib ? { PYTHONPATH: [ftpLib, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter), HT_CLUSTER_FTP_FOLDERS: ftpShared, HT_CLUSTER_FTP_PORT: String(await freePort()) } : {}),
      },
      stdio: "ignore",
    });
    const win = await until(() => BrowserWindow.getAllWindows().find((w) => /cluster\.html/.test(w.webContents.getURL())));
    check("The Cluster app opens its page", !!win);
    check("...its folder from before the rename (Pi Cluster) moved to its new name first, with what it kept", folderMoved);
    const js = (code) => win.webContents.executeJavaScript(code, true);
    // (HT_CLUSTER_SHOT=folder: pictures of the window as it's checked)
    const shot = async (name) => {
      if (!process.env.HT_CLUSTER_SHOT) return;
      await sleep(400);
      fs.writeFileSync(path.join(process.env.HT_CLUSTER_SHOT, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    await until(() => js("document.readyState === 'complete'"));
    await js("window.confirm = () => true; null");
    const host = os.hostname().split(".")[0].toLowerCase();
    const text = () => js("document.getElementById('pis').innerText");
    const listed = await until(async () => {
      const t = await text();
      return t.includes("CPU") && t.includes("Hand Tracker running") && t.includes("Something new") && t;
    }, 30000);
    check("The simulated Pi is listed with its health and its rig", !!listed, await text());
    await shot("1-pis");
    check("...by its name", !!listed && listed.toLowerCase().includes(host), listed);
    check("A module the page doesn't know is shown with its summary and warning", !!listed && listed.includes("Something new: speed slow") && listed.includes("A new warning"), listed);
    const buttons = await js("[...document.querySelectorAll('#pis button')].map((b) => b.textContent)");
    check("...and its button", buttons.includes("Poke it"), buttons);
    check("The updates module's buttons are there", buttons.includes("Check for updates") && buttons.includes("Restart this device"), buttons);
    // Hand Tracker's apps on the Pi (modules/installs.py): an Install button only for each one not there.
    const installButtons = buttons.filter((b) => /^Install /.test(b));
    check("The Pi's missing apps each have an Install button (none for one it has)",
      installButtons.length > 0 && installButtons.every((b) => ["Install Hand Tracker", "Install Hand Mouse", "Install Remote Recording", "Install Recording Converter", "Install 3D Models", "Install Plant & Fungus Namer", "Install Sign Reader", "Install Recipe Builder", "Install Cluster", "Install Cluster Call"].includes(b)),
      installButtons);
    // This computer's apps: Cluster here, each of the others with a download of this system's file.
    const mine = await until(() => js(`(async () => {
      const list = await window.desktop.cluster.apps();
      document.getElementById("phoneAppsBtn").click();
      await new Promise((r) => setTimeout(r, 600));
      return { list, btn: document.getElementById("phoneAppsBtn").textContent, box: document.getElementById("phoneAppsBox").textContent };
    })()`));
    const fileRe = process.platform === "win32" ? /-1\.\d+\.\d+-portable\.exe$/ : process.platform === "darwin" ? /-mac-(arm64|x64)\.dmg$/ : /_(amd64|arm64)\.deb$/;
    check("This computer's apps: Cluster here, the others not yet, each with a download of this system's file from the Latest build",
      !!mine && mine.list.length === 10 && mine.list.find((a) => a.kind === "cluster").here && mine.list.filter((a) => !a.here).every((a) => fileRe.test(a.file)
        && a.url.startsWith("https://github.com/alexandermulholland92/hand-tracker/releases/download/latest-build/")) && /This computer's apps/.test(mine.btn) && /not on this computer/.test(mine.box),
      mine);
    await js(`document.getElementById("phoneAppsBox").hidden = true; true`);
    // The Pi's shared folders from this computer, over its FTP link (the user, 2026-12-02: "allow computers to run the ftp
    // as well"; electron/cluster-ftp.js, with a login the Pi gives this computer): its Shared folders button, a folder
    // opened, a file fetched where the Save dialog says, one of this computer's sent into it
    if (ftpLib) {
      const filesText = () => js("(document.querySelector('#pis .files') || {}).innerText || ''");
      const row = (name) => js(`(() => { const r = [...document.querySelectorAll('#pis .files .fileRow')].find((x) => x.textContent.includes(${JSON.stringify(name)})); if (r) r.click(); return !!r; })()`);
      const opened = await until(() => js("(() => { const b = [...document.querySelectorAll('#pis button')].find((x) => x.textContent === 'Shared folders'); if (b) b.click(); return !!b; })()"), 30000);
      const top = await until(async () => { const t = await filesText(); return /shared/.test(t) && !/Looking/.test(t) && t; }, 20000);
      const getFtp = await js("[...document.querySelectorAll('#pis button')].some((b) => /^Get the FTP server/.test(b.textContent))");
      check("This computer opens the Pi's shared folders (its Shared folders button, over its FTP link; no Get the FTP server where it's there)", !!opened && !!top && !getFtp, { opened, getFtp, top: await filesText() });
      await until(() => row("shared"), 10000);
      const inside = await until(async () => { const t = await filesText(); return t.includes("film.txt") && t; }, 20000);
      check("...a folder opened, its files listed with their sizes", !!inside && /film\.txt · 6 B/.test(inside), await filesText());
      const savedTo = path.join(saveIn, "film-copy.txt");
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: savedTo });
      await row("film.txt");
      const fetched = await until(async () => fs.existsSync(savedTo) && /is in/.test(await filesText()), 20000);
      check("...a file fetched to where this computer's Save dialog says", !!fetched && fs.readFileSync(savedTo, "utf8") === "a film", await filesText());
      await js("[...document.querySelectorAll('#pis .files button')].find((b) => b.textContent === 'Send a file here').click(); null");
      const sent = await until(async () => fs.existsSync(path.join(ftpShared, path.basename(letter))) && /Sent /.test(await filesText()), 20000);
      check("...a file of this computer's sent into it", !!sent && fs.readFileSync(path.join(ftpShared, path.basename(letter)), "utf8") === fs.readFileSync(letter, "utf8"), await filesText());
      await js("[...document.querySelectorAll('#pis .files button')].find((b) => b.textContent === '✕').click(); null");
    } else {
      console.log("SKIP  the Pi's shared folders from this computer (no pyftpdlib: HT_TEST_PYFTPDLIB)");
    }
    // Hand Tracker ↗ at the top (the user, 2026-11-30: "Have cluster include a hand tracker page"; on a computer "Open the
    // Hand Tracker app"): the app started or brought up (here written down instead: HT_CLUSTER_OPEN_APP_SIM), or, not on
    // this computer, its download offered (the browser's download stood in for)
    const openLog = path.join(tmp, "open-app.txt");
    process.env.HT_CLUSTER_OPEN_APP_SIM = openLog;
    const htLink = await js("(() => { const l = document.getElementById('handTrackerLink'); return !!l && !l.hidden && l.offsetParent !== null && { text: l.textContent, target: l.getAttribute('target') }; })()");
    await js("document.getElementById('handTrackerLink').click(); null");
    const htOpened = await until(async () => fs.existsSync(openLog) && fs.readFileSync(openLog, "utf8") === "full\n" && /Opening Hand Tracker/.test(await js("document.getElementById('message').textContent")));
    check("Hand Tracker ↗ at the top: the Hand Tracker app started on this computer (or brought up)", !!htLink && htLink.text === "Hand Tracker ↗" && htLink.target === null && !!htOpened,
      { htLink, asked: fs.existsSync(openLog) && fs.readFileSync(openLog, "utf8"), said: await js("document.getElementById('message').textContent") });
    {
      const { shell } = require("electron");
      const realOpen = shell.openExternal;
      const gotten = [];
      shell.openExternal = async (u) => void gotten.push(u);
      process.env.HT_CLUSTER_OPEN_APP_MISSING = "1";
      try {
        await js("window.__asked = []; window.confirm = (q) => (window.__asked.push(q), true); document.getElementById('handTrackerLink').click(); null");
        const offered = await until(async () => gotten.length && /Downloading Hand Tracker/.test(await js("document.getElementById('message').textContent")) && js("window.__asked"));
        // (worded as "Cluster couldn't find it" where its installs say it was installed here, as on a computer that has it)
        check("...not on this computer: its download offered, this system's file from the Latest build",
          !!offered && /(Hand Tracker isn't on this computer yet|Cluster couldn't find Hand Tracker on this computer)\. Download it/.test(offered[0]) && gotten.length === 1 && fileRe.test(gotten[0]) && /\/latest-build\/(HandTracker-|hand-tracker_)/.test(gotten[0]), { offered, gotten });
      } finally {
        shell.openExternal = realOpen;
        delete process.env.HT_CLUSTER_OPEN_APP_MISSING;
        delete process.env.HT_CLUSTER_OPEN_APP_SIM;
        await js("window.confirm = () => true; null");
      }
    }
    // (Hand Tracker's own Cluster window, ?in=hand-tracker: no Hand Tracker ↗, it's there already)
    {
      const inTracker = new BrowserWindow({ show: false, webPreferences: { preload: path.join(ROOT, "electron", "preload.js"), contextIsolation: true, sandbox: true } });
      await inTracker.loadURL("app://hand-tracker/cluster.html?in=hand-tracker");
      const hiddenThere = await until(() => inTracker.webContents.executeJavaScript("document.readyState === 'complete' && document.getElementById('handTrackerLink').hidden", true));
      check("...and none on Hand Tracker's own Cluster page (opened from it)", !!hiddenThere);
      inTracker.destroy();
    }

    // ⚙: a module turned off; another's setting changed
    await js("[...document.querySelectorAll('#pis button')].find((b) => b.textContent === '⚙').click(); null");
    const settings = await until(() => js("[...document.querySelectorAll('.settings label')].map((l) => l.textContent)"));
    check("⚙ lists each module's switch and its settings", !!settings && settings.includes("Camera rig") && settings.includes("Update Raspberry Pi OS by itself") && settings.includes("SpeedSlowFast"), settings);
    await shot("2-settings");
    await js("[...document.querySelectorAll('.settings label')].find((l) => l.textContent === 'Camera rig').querySelector('input').click(); null");
    const rigOff = await until(async () => {
      const d = await ask(port, "GET", "/api/node");
      return d.modules.find((m) => m.name === "rig").on === false;
    });
    check("Turning Camera rig off under ⚙ turns it off on the Pi", !!rigOff);
    const noRigGear = await until(() => js("/camera rig module is off/.test(document.getElementById('rigs').textContent) && ![...document.querySelectorAll('#rigs .card .top button')].some((b) => /^⚙/.test(b.textContent))"));
    check("...and its Camera rigs card has no ⚙ (device settings) meanwhile", !!noRigGear, await js("document.getElementById('rigs').innerText"));
    await js("(() => { const s = [...document.querySelectorAll('.settings label')].find((l) => l.textContent.startsWith('Speed')).querySelector('select'); s.value = 'fast'; s.dispatchEvent(new Event('change')); })(); null");
    const fast = await until(async () => (await text()).includes("speed fast"));
    check("A setting changed under ⚙ reaches the Pi", !!fast, await text());
    await js("document.activeElement && document.activeElement.blur(); null");
    await js("[...document.querySelectorAll('.settings label')].find((l) => l.textContent === 'Camera rig').querySelector('input').click(); null");
    await until(async () => (await ask(port, "GET", "/api/node")).modules.find((m) => m.name === "rig").on === true);

    // Camera rigs: Sentry off
    await js("document.getElementById('tabRigs').click(); null");
    const rigText = await until(async () => {
      const t = await js("document.getElementById('rigs').innerText");
      return t.includes("Turn Sentry off") && t;
    });
    check("Camera rigs shows the rig, its camera and Sentry's button", !!rigText && rigText.includes("Head: OAK-D-W") && rigText.includes("chip 51"), rigText);
    await shot("3-rigs");
    await js("[...document.querySelectorAll('#rigs button')].find((b) => b.textContent === 'Turn Sentry off').click(); null");
    const off = await until(() => HT.commands.some((c) => c.action === "sentry" && c.sentry && c.sentry.armed === false));
    check("Turn Sentry off asks the Pi's Hand Tracker", !!off, HT.commands);
    const msg = await until(() => js("document.getElementById('message').textContent"));
    check("...and says what it did", /Sentry off/.test(msg || ""), msg);

    {
      // Camera rigs: ⚙ opens the rig's device settings (Remote Recording's page) in its card (the user, 2026-12-12), through
      // this app's bridge to Hand Tracker there; a setting changed in it; the frame kept as the cards are drawn again; ⚙ Close.
      const rigGear = "[...document.querySelectorAll('#rigs .card .top button')].find((b) => /^⚙/.test(b.textContent))";
      const modulesGear = "(() => { const b = [...document.querySelectorAll('#pis .card .top button')].find((x) => /^⚙/.test(x.textContent)); return b ? b.textContent : null; })()";
      const modulesBefore = await js(modulesGear);
      await js(`${rigGear}.click(); null`);
      const inFrame = (code) => js(`(() => { const f = document.querySelector('#rigs .card .rigFrame'); const d = f && f.contentDocument; return d && d.readyState === 'complete' ? (${code}) : null; })()`);
      const shown = await until(() => inFrame(`(() => {
        const seen = (id) => { const e = d.getElementById(id); return !!e && !e.hidden && !e.closest('[hidden]'); };
        return seen('settingsPage') && d.getElementById('settingsHost').textContent === 'On sim-rig.' && seen('videoPanel') &&
          { cameras: seen('mainPage'), back: seen('settingsBack'), video: d.getElementById('videoBtn').textContent, height: f.getBoundingClientRect().height,
            page: Math.ceil(d.body.getBoundingClientRect().height), gear: ${rigGear}.textContent, src: f.getAttribute('src') };
      })()`), 30000);
      check("Camera rigs: ⚙ opens the rig's device settings (Remote Recording's page) in its card, reaching Hand Tracker there",
        !!shown && !shown.cameras && !shown.back && shown.video === "On" && shown.gear === "⚙ Close" && /[?&]in=cluster(&|$)/.test(shown.src), shown || (await js("document.getElementById('rigs').innerHTML")).slice(0, 600));
      check("...the frame as tall as the page in it", !!shown && Math.abs(shown.height - shown.page) <= 2 && shown.height > 100, shown);
      await shot("3b-rig-settings");
      await inFrame("(f.contentWindow.__kept = 1)");
      await inFrame("d.getElementById('videoBtn').click()");
      const videoOff = await until(() => HT.commands.some((c) => c.action === "settings" && c.settings && c.settings.video === false) &&
        inFrame("d.getElementById('videoBtn').textContent === 'Off'"));
      check("...a setting changed there goes to Hand Tracker (video off)", !!videoOff, HT.commands.slice(-3));
      await sleep(9000); // (the cards drawn again twice meanwhile)
      const stayed = await inFrame("f.contentWindow.__kept === 1 && d.getElementById('settingsHost').textContent");
      check("...and stays open as it is while the cards are drawn again", stayed === "On sim-rig.", stayed);
      await js(`${rigGear}.click(); null`);
      const closed = await until(() => js(`!document.querySelector('#rigs .rigFrame') && ${rigGear}.textContent === '⚙'`));
      check("...⚙ Close closes it", !!closed);
      const modulesAfter = await js(modulesGear);
      check("...the Devices tab's ⚙ (its modules) left as it was", !!modulesBefore && modulesAfter === modulesBefore, [modulesBefore, modulesAfter]);
    }

    // Jobs: this Pi keeps the job list; a conversion of its recording, and a command over a file from this computer
    await ask(port, "POST", "/api/settings", { module: "jobs", key: "withCameras", value: true }); // (its stand-in Hand Tracker's cameras run)
    await js("document.getElementById('tabJobs').click(); null");
    const keep = await until(() => js("[...document.querySelectorAll('#jobsHome button')].some((b) => b.textContent === 'Keep it there')"));
    check("Jobs asks which Pi keeps the job list", !!keep);
    await js("[...document.querySelectorAll('#jobsHome button')].find((b) => b.textContent === 'Keep it there').click(); null");
    const kept = await until(() => js("/keeps the job list/.test(document.getElementById('jobsHome').textContent)"));
    check("...and that Pi keeps it", !!kept, await js("document.getElementById('jobsHome').textContent"));
    const click = (sel, text) => js(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click(); null`);
    await click("#jobs button", "New job");
    await js("document.querySelector('input[name=kind][value=convert]').click(); null");
    await click("#newJob button", "Recordings on the devices");
    await until(() => js("document.querySelectorAll('#recordingsBox label input').length >= 2"));
    await js("[...document.querySelectorAll('#recordingsBox label')].find((l) => l.textContent.startsWith('Sentry_Head')).querySelector('input').click(); null");
    const chosen = await js("document.getElementById('chosen').textContent");
    check("A conversion job's recording is chosen from the Pi's list", /1 recording on the devices/.test(chosen), chosen);
    await click("#newJob button", "Start the job");
    const converted = await until(async () => {
      const t = await js("document.getElementById('jobList').innerText");
      return /Videos to MP4[\s\S]*1 of 1 done/.test(t) && t;
    }, 90000);
    check("...it's done, there on the job list", !!converted, (await js("document.getElementById('jobList').innerText")) + " | message: " + (await js("document.getElementById('message').textContent")));
    await shot("4-jobs");
    await click("#jobs button", "New job");
    await js("document.querySelector('input[name=kind][value=command]').click(); null");
    await js(`document.getElementById('command').value = ${JSON.stringify(`${py[0]} ${py[1].join(" ")} -c "import shutil,sys; shutil.copy(sys.argv[1], sys.argv[2])" {in} {out}`)}; null`);
    await click("#newJob button", "Files from this computer");
    await until(async () => /1 file from this computer/.test(await js("document.getElementById('chosen').textContent")));
    await click("#newJob button", "Start the job");
    const commanded = await until(async () => {
      const t = await js("document.getElementById('jobList').innerText");
      return /A command for each file\n[^\n]*1 of 1 done/.test(t) && t; // (its own card's line: the list is newest first, and the jobs before are done)
    }, 90000);
    check("A command job over a file sent from this computer is done", !!commanded, await js("document.getElementById('jobList').innerText"));
    await js("[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('A command for each file')).querySelector('button').click(); null");
    const saved = await until(() => fs.existsSync(path.join(saveIn, "A command for each file", "letter.txt")) && fs.existsSync(path.join(saveIn, "A command for each file", "log.txt")), 30000);
    check("...and its results saved on this computer", !!saved && fs.readFileSync(path.join(saveIn, "A command for each file", "letter.txt"), "utf8").startsWith("hello"), fs.existsSync(saveIn) && fs.readdirSync(saveIn));

    // Any command or script across the cluster (the user, 2026-11-24: "make the cluster do anything together"): the
    // cluster password set on every member from the form, then a command run as root once on each member, its results saved
    await click("#jobs button", "New job");
    await js("document.querySelector('input[name=kind][value=run]').click(); null");
    const runShown = await js("!document.getElementById('runOpts').hidden && document.getElementById('filesField').hidden && document.querySelectorAll('#runMembers input:checked').length");
    check("Any command or script: its own options, once on each member (every one ticked at first), and no files asked for", runShown === 1, runShown);
    // (the user, 2026-12-26, on the phone: "python3" had become "Python3")
    const typed = await js("['command', 'runCommand', 'runLines'].map((id) => { const b = document.getElementById(id); return ['autocapitalize', 'autocorrect', 'autocomplete', 'spellcheck'].map((a) => b.getAttribute(a)).join(); })");
    check("...a phone's keyboard told to leave a command as it's typed", typed.length === 3 && typed.every((t) => t === "off,off,off,false"), typed);
    await js("document.getElementById('clusterPassword').click(); for (const id of ['pwNew', 'pwAgain']) document.getElementById(id).value = 'correct horse 42'; document.getElementById('pwSet').click(); null");
    const pwSet = await until(async () => /Set on every member/.test(await js("document.getElementById('passwordState').textContent")) && js("document.getElementById('pwSaid').textContent"), 30000);
    check("...the cluster password set on every member from there, each saying so", !!pwSet && /: set/.test(pwSet), pwSet || (await js("document.getElementById('passwordState').textContent")));
    const member = os.hostname().split(".")[0];
    await js(`document.getElementById('runCommand').value = ${JSON.stringify(`${py[0]} ${py[1].join(" ")} -c "import os,sys; open(os.path.join(sys.argv[1], 'who.txt'), 'w').write(sys.argv[2]); print('hello from', sys.argv[2])" {out} {member}`)};
      document.getElementById('runRoot').click(); document.getElementById('runPassword').value = 'correct horse 42'; document.getElementById('jobTitle').value = 'Who runs it'; null`);
    await click("#newJob button", "Start the job");
    const ran = await until(async () => {
      const t = await js("document.getElementById('jobList').innerText");
      return /Who runs it\n[^\n]*1 of 1 done/.test(t) && t; // (its own card's line, as above)
    }, 90000);
    check("...a command run as root on each member, with the password", !!ran, (await js("document.getElementById('jobList').innerText")) + " | message: " + (await js("document.getElementById('message').textContent")));
    const itsCard = "[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('Who runs it'))";
    const prints = () => js(`(() => { const c = ${itsCard}, p = c.querySelector('.items pre'); return { said: p && p.textContent, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent), line: (c.querySelector('.items') || {}).innerText }; })()`);
    const printed = await until(async () => { const p = await prints(); return p.said && p; }, 15000);
    check("...what it printed shows on its card by itself, once it's done", !!printed && printed.said === `hello from ${member}` && printed.buttons.includes("Hide what it printed"), printed || (await prints()));
    // (text picked there, to copy it, isn't taken away by the list's next look, every few seconds)
    const copied = await js(`(async () => { getSelection().selectAllChildren(${itsCard}.querySelector('.items pre')); await new Promise((r) => setTimeout(r, 7000)); return getSelection().toString(); })()`);
    check("...and can be picked to copy it, while the list goes on being looked at", copied.trim() === `hello from ${member}`, copied);
    await js(`[...${itsCard}.querySelectorAll('button')].find((b) => b.textContent === 'Hide what it printed').click(); null`);
    const put = await prints();
    check("...and is put away with its button", put.said === null && put.buttons.includes("What it printed"), put);
    await js(`${itsCard}.querySelector('button').click(); null`);
    const whoFile = path.join(saveIn, "Who runs it", member, "who.txt");
    const savedWho = await until(() => fs.existsSync(whoFile), 30000);
    check("...its results saved on this computer, in a folder for each member", !!savedWho && fs.readFileSync(whoFile, "utf8") === member, fs.existsSync(saveIn) && fs.readdirSync(saveIn));
    const pwLeft = await js("document.getElementById('runPassword').value + document.getElementById('pwNew').value + document.getElementById('pwAgain').value");
    check("...and no password left in the page's fields", pwLeft === "", pwLeft);

    // Transmission: which Pi keeps its files, then the offer to move the window app's torrents in
    await js("document.getElementById('tabTransmission').click(); null");
    const trAsk = await until(() => js("[...document.querySelectorAll('#trHome button')].some((b) => b.textContent === 'Keep them there')"));
    check("Transmission asks which Pi keeps its files", !!trAsk, await js("document.getElementById('trHome').innerText"));
    await js("[...document.querySelectorAll('#trHome button')].find((b) => b.textContent === 'Keep them there').click(); null");
    const offer = await until(async () => /Move .* Transmission torrents in/.test(await js("document.getElementById('trHome').innerText")));
    check("...then offers to move the window app's torrents in", !!offer, await js("document.getElementById('trHome').innerText"));
    const homeOn = await until(async () => (await ask(port, "GET", "/api/node")).modules.find((m) => m.name === "apps").status.home === true);
    check("...that Pi now keeps them", !!homeOn);

    // Moved in: each torrent's traffic (speeds, totals, a graph over 1 h / 24 h / 7 days), asking for more
    // peers, a waiting torrent's place in the queue, and how many download, seed and connect at once
    await js("[...document.querySelectorAll('#trHome button')].find((b) => /Move .* Transmission torrents in/.test(b.textContent)).click(); null");
    const trList = () => js("document.getElementById('trList').innerText");
    const three = await until(async () => (await js("document.querySelectorAll('#trList details.traffic').length")) === 3, 60000);
    check("Moved in: the torrents listed, each with a Traffic drop-down", !!three, await trList());
    // (the user, 2026-11-22: "show download percentage for each torrent": a bar, the number beside its name, one decimal place)
    const pcts = await js(`[...document.querySelectorAll('#trList .card')].map((c) => {
      const top = c.querySelector('.top'), name = top.querySelector('.summary'), pct = top.querySelector('.tr-pct'), button = top.querySelector('button');
      const bar = c.querySelector('.tr-bar'), fill = bar && bar.querySelector('.fill'), r = (e) => e.getBoundingClientRect();
      return { name: name.textContent, beside: pct && pct.textContent, onBar: bar && bar.querySelector('.num').textContent,
        filled: bar && Math.round((1000 * r(fill).width) / r(bar).width) / 10, now: bar && bar.getAttribute('aria-valuenow'), role: bar && bar.getAttribute('role'),
        done: !!bar && bar.classList.contains('done'), line: c.querySelector('.cams').textContent,
        besideName: !!pct && r(pct).left >= r(name).right && r(pct).right <= r(button).left && r(pct).top < r(name).bottom && r(pct).bottom > r(name).top,
        bigger: !!pct && parseFloat(getComputedStyle(pct).fontSize) > parseFloat(getComputedStyle(c.querySelector('.cams')).fontSize),
        underName: !!bar && r(bar).top >= r(top).bottom && r(bar).width >= 0.9 * r(c).width - 40 };
    })`);
    const pctOf = (n) => pcts.find((p) => p.name === n) || {};
    const fine = (p, words, filled, done) => p.beside === words && p.onBar === words && p.now === words.replace("%", "") && Math.abs(p.filled - filled) <= 0.5 &&
      p.done === done && p.role === "progressbar" && p.besideName && p.bigger && p.underName && !/%/.test(p.line);
    check("Each torrent's percentage beside its name in larger type, and on a bar under it filled that far, to one decimal place (100% only once it's all here)",
      pcts.length === 3 && fine(pctOf("t0"), "100%", 100, true) && fine(pctOf("t1"), "47.3%", 47.4, false) && fine(pctOf("t2"), "99.9%", 100, false), pcts);
    // (the user, 2026-12-22: "Make transmission show the total ratio as well as the ratio for each torrent" -> "Cluster
    // app's Transmission tab", "All-time": the stand-in's 1.2345, 0.049 and none yet; all-time 4125 sent of 10000)
    const allTime = await until(async () => /all-time ratio 0\.41/.test(await js("document.getElementById('trLine').textContent")));
    // (and what each has sent: the user, 2026-12-23: "Yes add the amount shared"; the stand-in's half a megabyte, 1 and 1.5)
    check("Each torrent's amount sent and its ratio on the line under its name, cut as Transmission writes it (none yet: –), and the all-time ratio at the top of the tab",
      /^seeding · 500 KB sent · ratio 1\.23 · /.test(pctOf("t0").line || "") && / · 1 MB sent · ratio 0\.04/.test(pctOf("t1").line || "") && / · 2 MB sent · ratio –/.test(pctOf("t2").line || "") && !!allTime,
      [pcts.map((p) => p.line), await js("document.getElementById('trLine').textContent")]);
    const sums = await js("[...document.querySelectorAll('#trList details.traffic > summary')].map((s) => s.textContent)");
    check("...its speeds on it, 0 too", sums.length === 3 && sums.every((s) => /^Traffic\s+↓ \d+ KB\/s\s+↑ \d+ KB\/s$/.test(s)) && sums.some((s) => /↑ 2 KB\/s/.test(s)) && sums.some((s) => /↑ 0 KB\/s/.test(s)), sums);
    const card = (name) => `[...document.querySelectorAll('#trList .card')].find((c) => c.querySelector('.summary').textContent === ${JSON.stringify(name)})`;
    const order = () => js("[...document.querySelectorAll('#trList .card .summary')].map((s) => s.textContent).join(',')");
    check("...in Transmission's queue order at first", (await order()) === "t0,t1,t2", await order());
    await js(`${card("t0")}.querySelector('summary').click(); null`);
    const opened = await until(() => js(`(() => { const c = ${card("t0")}; const p = c && c.querySelector('.graph path.up'); return p && /L/.test(p.getAttribute('d')) && c.querySelector('details').innerText + ' | ' + c.querySelector('.graph').textContent; })()`), 30000);
    check("Opened: what it's received and sent in all, its peers, and its traffic over the last hour", !!opened && /In all: ↓ 1 MB\s+↑ 500 KB · 3 peers connected/.test(opened) && /1 h ago/.test(opened), opened || (await trList()));
    if (process.env.HT_CLUSTER_SHOT) await js(`${card("t0")}.scrollIntoView({ block: "end" }); null`);
    await shot("5-transmission");
    await js(`[...${card("t0")}.querySelectorAll('.spans button')].find((b) => b.textContent === '24 h').click(); null`);
    await sleep(9000); // (the list drawn again meanwhile: it stays open, on 24 h)
    const day = await until(() => js(`(() => { const c = ${card("t0")}; const d = c && c.querySelector('details'); return d && d.open && /24 h ago/.test(d.querySelector('.graph').textContent) && c.querySelector('.spans button[aria-pressed=true]').textContent; })()`), 30000);
    check("...over 24 hours too, and it stays open as the list is drawn again", day === "24 h", day);
    await js(`[...${card("t0")}.querySelectorAll('button')].find((b) => b.textContent === 'Ask for more peers').click(); null`);
    const askedOne = await until(() => JSON.stringify(fakeState().reannounced || []) === "[[1]]");
    check("Ask for more peers: that torrent's trackers asked", !!askedOne, fakeState());
    await js("document.getElementById('trPeersAll').click(); null");
    const askedAll = await until(() => (fakeState().reannounced || []).includes("all"));
    check("...and every torrent's, from the button for all", !!askedAll, fakeState());
    await js(`${card("t2")}.querySelector('summary').click(); null`);
    const second = await until(() => js(`/2 of 2 waiting to download/.test(${card("t2")}.innerText)`));
    check("A waiting torrent says its place in the queue", !!second, await trList());
    await js(`[...${card("t2")}.querySelectorAll('button')].find((b) => b.textContent === 'Up').click(); null`);
    const upped = await until(async () => (await order()) === "t0,t2,t1", 20000);
    check("...and moves up it from its drop-down", !!upped, await order());
    // (the user, 2026-11-24: sorted alphabetically, by activity (fastest now first), by age (newest first) or by queue,
    // reversed if asked, the last choice remembered on this device)
    const sortBy = (by, reverse = false) => js(`(() => { const s = document.getElementById('trSort'), r = document.getElementById('trReverse');
      s.focus(); s.value = ${JSON.stringify(by)}; s.dispatchEvent(new Event('change')); if (r.checked !== ${reverse}) r.click(); return null; })()`);
    const sorted = {};
    for (const [by, reverse] of [["name", false], ["activity", false], ["age", false], ["age", true], ["queue", false]]) {
      await sortBy(by, reverse);
      sorted[by + (reverse ? " reversed" : "")] = await order();
    }
    check("Torrents sorted alphabetically, by activity (the one sending first, then queue order), by age (newest first), reversed, and by queue",
      sorted.name === "t0,t1,t2" && sorted.activity === "t0,t2,t1" && sorted.age === "t2,t1,t0" && sorted["age reversed"] === "t0,t1,t2" && sorted.queue === "t0,t2,t1", sorted);
    await sortBy("age");
    const sortKept = await js("localStorage.getItem('cluster.torrentSort')");
    await sortBy("queue");
    check("...the choice remembered on this device", sortKept === JSON.stringify({ by: "age", reverse: false }), sortKept);
    if (process.env.HT_CLUSTER_SHOT) await js(`${card("t2")}.scrollIntoView({ block: "end" }); null`);
    await shot("5b-transmission-queue");
    // Someone on this Pi's own network: Transmission's turtle on while they're there, a toggle to ignore a device (the
    // user, 2026-12-22: "have it so that when someone joins pis hotspot it turns on turtle mode for transmission",
    // "make a toggle to ignore a device"). cluster/test_cluster.py checks the rules; here the page and Transmission.
    const onHotspot = (...stations) => fs.writeFileSync(path.join(tmp, "wifi.json"), JSON.stringify({ travel: true, uplink: null,
      own: { ssid: "HandTracker-Test", band: "a", channel: 36, on: true, devices: stations.length, stations } }));
    const guest = { mac: "02:00:00:00:00:11", s: 700, name: "Kates-iPhone" };
    const guestBox = () => js("document.getElementById('trOnIt').innerText.replace(/\\s+/g, ' ').trim()");
    const guestTick = () => js("document.querySelector('#trOnIt input').click(); null");
    const turtleNow = () => !!fakeState().alt;
    const before = turtleNow();
    onHotspot(guest);
    const guestOn = await until(async () => {
      const t = await guestBox();
      return turtleNow() && /^On HandTracker-Test: Transmission's turtle is on while they're here Ignore Kates-iPhone here for 12 min$/.test(t) && t;
    }, 30000);
    check("Someone on this Pi's own network: Transmission's turtle goes on by itself, and they're listed by its button with an Ignore toggle", !before && !!guestOn,
      [before, turtleNow(), await guestBox()]);
    const guestButton = await until(() => js("document.getElementById('trTurtle').textContent === 'Turtle off' && / · turtle on/.test(document.getElementById('trLine').textContent)"), 6000);
    check("...with its button and its line saying so too", !!guestButton, await js("document.getElementById('trTurtle').textContent + ' | ' + document.getElementById('trLine').textContent"));
    await js("document.getElementById('trOnIt').scrollIntoView({ block: 'center' }); null");
    await shot("5c-hotspot-turtle");
    if (guestOn) await guestTick();
    const guestOff = await until(async () => !turtleNow() && (await js("document.querySelector('#trOnIt input').checked")) && (await js("document.getElementById('message').textContent")), 30000);
    check("...ignored: the turtle goes off at once", !!guestOn && /Kates-iPhone is ignored: it doesn't turn Transmission's turtle on/.test(guestOff || ""), [guestOff, turtleNow(), await guestBox()]);
    onHotspot();
    const guestAway = await until(async () => /Ignore Kates-iPhone not here now$/.test(await guestBox()), 30000);
    if (guestAway) await guestTick();
    const guestGone = await until(async () => (await guestBox()) === "", 30000);
    check("...still listed once it's gone, to count it again; then nobody's there and nothing's shown", !!guestAway && !!guestGone && !turtleNow(), [guestAway, await guestBox(), turtleNow()]);
    const limits = await until(() => js("!document.getElementById('trLimits').hidden && document.getElementById('trPeerAll').value === '60' && document.getElementById('trDlSize').value === '3'"), 20000);
    check("How many download, seed and connect at once, as Transmission has them", !!limits, await js("document.getElementById('trLimits').innerText"));
    const change = (id, value) => js(`(() => { const i = document.getElementById(${JSON.stringify(id)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('change')); })(); null`);
    await change("trDlSize", "2");
    await change("trPeerAll", "100");
    await js("document.getElementById('trSeedQueue').click(); null");
    const set = await until(() => {
      const l = fakeState().limits || {};
      return l["download-queue-size"] === 2 && l["peer-limit-global"] === 100 && l["seed-queue-enabled"] === true && l;
    });
    check("...changed there: Transmission told", !!set, fakeState());
    const shown = await until(() => js("document.getElementById('trDlSize').value === '2' && document.getElementById('trPeerAll').value === '100' && document.getElementById('trSeedQueue').checked && !document.getElementById('trSeedSize').disabled"), 20000);
    check("...and the page shows it", !!shown, await js("document.getElementById('trLimits').innerText"));
    // Copies to pi at most (the user, 2026-12-17: "set max copy to pi speed with a dropdown menu listing different speeds
    // to choose from" -> "Both lists together", no limit first)
    const capMenu = await until(() => js("!document.getElementById('trCopyLine').hidden && [...document.getElementById('trCopyCap').options].map((o) => o.textContent).join(',')"));
    const capWas = await js("document.getElementById('trCopyCap').value");
    check("Copies to it from the other computers at most: a menu of speeds, no limit chosen at first",
      capMenu === "No limit,256 KB/s,512 KB/s,1 MB/s,2 MB/s,4 MB/s,5 MB/s,8 MB/s,10 MB/s" && capWas === "", [capMenu, capWas]);
    await change("trCopyCap", String(2 << 20));
    const capKept = await until(async () => {
      const n = await ask(port, "GET", "/api/node");
      const d = (n.modules || []).find((m) => m.name === "downloads");
      return d && d.status && d.status.copyCap === 2 << 20;
    });
    const capShown = await until(() => js(`document.getElementById('trCopyCap').value === '${2 << 20}' && document.getElementById('trCopyCap').selectedOptions[0].textContent`));
    check("...2 MB/s chosen: kept there, and the page shows it", !!capKept && capShown === "2 MB/s", [capKept, capShown]);
    await change("trCopyCap", "");
    await until(async () => {
      const n = await ask(port, "GET", "/api/node");
      const d = (n.modules || []).find((m) => m.name === "downloads");
      return d && d.status && d.status.copyCap === null;
    });
    await shot("6-transmission-limits");

    // Downloads on other computers (the user, 2026-11-24: "decentralize the transmission downloads from pi so any device
    // can download and seed from that device and send it to pi"): another computer's word posted to this Pi's Downloads,
    // as one would send it every few seconds; then Download it on lists it, a magnet link is added there, its card shows
    // where it is and what comes after, and Remove takes it off (that computer told to delete its copy)
    const farBeat = () => ask(port, "POST", "/api/action", { module: "downloads", action: "beat", args: { worker: "faraway", ready: true, free: true, why: "",
      room: 100e9, reserve: 4e9, net: 2000, pieces: false, torrents: [] } });
    const onList = await until(async () => {
      await farBeat();
      const t = await js("[...document.getElementById('trOn').options].map((o) => o.value + '=' + o.textContent).join(' | ')");
      return /faraway=faraway \(/.test(t) && /freest=The computer with the most free network/.test(t) && t;
    }, 30000);
    check("Download it on: this Pi (its Transmission), the computer with the most free network, or another computer, its room and network beside it",
      !!onList && /^home=/.test(onList) && /faraway \(96\.0 GB free · network 2 KB\/s · no libtorrent\)/.test(onList), onList);
    await js("(() => { const s = document.getElementById('trOn'); s.value = 'faraway'; s.dispatchEvent(new Event('change')); })(); null");
    const choices = await until(() => js("!document.getElementById('trSplitField').hidden && !document.getElementById('trAfterField').hidden && document.getElementById('trAfterField').innerText"));
    check("...another computer chosen: whether to split it, and what happens once it's copied here", !!choices && /takes it over/.test(choices) && /keeps seeding it/.test(choices), choices);
    // (a split: this Pi takes a share too, whenever it's free with room: the user, 2026-11-30, "when you split a
    // download in transmission that pi is included as an option"; cluster/test_downloads.py checks the share itself)
    const pickSplit = (v) => js(`(() => { const s = document.getElementById('trSplit'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })(); null`);
    await pickSplit("files");
    const splitNote = await until(() => js("(() => { const t = document.getElementById('trOnNote').textContent; return /^Shared out/.test(t) && t; })()"));
    await pickSplit("");
    check("...split chosen: shared out between the computers free with room for a share, this Pi too",
      /^Shared out between the computers free with room for a share, \S+ too\.$/.test(splitNote || ""), splitNote);
    const farMagnet = "magnet:?xt=urn:btih:" + "c".repeat(40) + "&dn=Far+Film";
    await farBeat();
    await js(`document.getElementById('trMagnet').value = ${JSON.stringify(farMagnet)}; document.getElementById('trAdd').click(); null`);
    const farCard = await until(async () => {
      await farBeat();
      return js("(() => { const b = document.getElementById('dlBox'); return !b.hidden && document.getElementById('dlList').innerText; })()");
    }, 30000);
    check("...added there: its card under Downloading on other computers, saying where it is and what comes after",
      !!farCard && /Far Film/.test(farCard) && /on faraway · then \S+ takes it over/.test(farCard) && /faraway: 0\.0%/.test(farCard), farCard || (await js("document.getElementById('message').textContent")));
    const asked = await farBeat();
    check("...and that computer is asked to download it (its magnet link)", (asked.want || []).some((w) => w.magnet === farMagnet && w.files === null), asked);
    // Its time left (the user, 2026-11-26: "estimated time remaining for each torrent"): that computer's word of it,
    // a quarter there at 2 MB/s, its Transmission saying 25 minutes: on its part's line and the whole download's.
    const farReport = () => ask(port, "POST", "/api/action", { module: "downloads", action: "beat", args: { worker: "faraway", ready: true, free: true, why: "",
      room: 100e9, reserve: 4e9, net: 2000, pieces: false, torrents: [{ hash: "c".repeat(40), name: "Far Film", pct: 0.25, status: 4, down: 2e6, up: 0, eta: 1500,
        size: 1e9, left: 7.5e8, peers: 3, error: "", meta: 1, upEver: 0, downEver: 2.5e8 }] } });
    const farLeft = await until(async () => {
      await farReport();
      const t = await js("document.getElementById('dlList').innerText");
      return /faraway: 25\.0% · 25 min left · ↓ 2\.0 MB\/s/.test(t) && /on faraway · then \S+ takes it over · 0 B sent · ratio [–0-9.]+ · into .* · 25 min left/.test(t) && t;
    }, 30000);
    check("...its time left: on that computer's part (as its Transmission says) and on the whole download (its slowest part's)", !!farLeft, farLeft || (await js("document.getElementById('dlList').innerText")));
    const keptWhere = await js("localStorage.getItem('cluster.addOn')");
    check("...the choice remembered on this device", /"where":"faraway"/.test(keptWhere || ""), keptWhere);
    await shot("6b-transmission-elsewhere");
    await js("[...document.querySelectorAll('#dlList button')].find((b) => b.textContent === 'Remove').click(); null");
    const farGone = await until(async () => (await js("document.getElementById('dlBox').hidden")) && ((await farBeat()).drop || []).some((d) => d.hash === "c".repeat(40) && d.deleteData), 30000);
    check("Removed from its card: off the list, and that computer told to delete its copy", !!farGone,
      (await js("document.getElementById('dlList').innerText")) + " | " + (await js("document.getElementById('message').textContent")));
    // What its computers have downloaded so far, of its size (the user, 2026-12-14: "Something like 57 megabytes out of
    // 2 gigabytes" -> "Card + each computer"), and Pause's two ways ("when you hit pause have an option to keep copying
    // from the split computers" -> "All of them"): a .torrent file's download on faraway, a quarter there
    const torrentOf = (name, what, pl = 262144) => { // (one file of so many bytes, or [[file, bytes]…]; its pieces' hashes zeros; its info's SHA-1 its hash)
      const files = Array.isArray(what) ? what : null;
      const n = Math.ceil((files ? files.reduce((sum, f) => sum + f[1], 0) : what) / pl);
      const sizes = files ? `5:filesl${files.map(([f, size]) => `d6:lengthi${size}e4:pathl${Buffer.byteLength(f)}:${f}ee`).join("")}e` : `6:lengthi${what}e`;
      const info = Buffer.concat([Buffer.from(`d${sizes}4:name${Buffer.byteLength(name)}:${name}12:piece lengthi${pl}e6:pieces${n * 20}:`), Buffer.alloc(n * 20), Buffer.from("e")]);
      return { raw: Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]), hash: require("crypto").createHash("sha1").update(info).digest("hex") };
    };
    const sized = torrentOf("Sized Film.mkv", 1e9);
    await farBeat();
    const sizedAdd = await ask(port, "POST", "/api/action", { module: "downloads", action: "add", args: { torrent: sized.raw.toString("base64"), where: "faraway", after: "home" } });
    const sizedReport = () => ask(port, "POST", "/api/action", { module: "downloads", action: "beat", args: { worker: "faraway", ready: true, free: true, why: "",
      room: 100e9, reserve: 4e9, net: 2000, pieces: false, torrents: [{ hash: sized.hash, name: "Sized Film.mkv", pct: 0.25, status: 4, down: 2e6, up: 0, eta: 1500,
        size: 1e9, left: 7.5e8, peers: 3, error: "", meta: 1, upEver: 1.5e8, downEver: 2.5e8 }] } });
    const sizedCard = "[...document.querySelectorAll('#dlList .card')].find((c) => c.querySelector('.summary').textContent === 'Sized Film.mkv')";
    const sizedText = () => js(`((c) => c && c.innerText)(${sizedCard})`);
    const sizedButton = (start) => `((c) => c && [...c.querySelectorAll('button')].find((b) => b.textContent.startsWith(${JSON.stringify(start)})))(${sizedCard})`;
    const amounts = await until(async () => {
      await sizedReport();
      const t = await sizedText();
      return t && /250 MB of 1\.0 GB · on faraway/.test(t) && /faraway: 250 MB of 1\.0 GB \(25\.0%\)/.test(t) && t;
    }, 30000);
    check("A download's card: what its computers have downloaded so far, of its size; and each computer's line, of its share",
      !!sizedAdd.ok && !!amounts, amounts || [sizedAdd, await js("document.getElementById('dlList').innerText")]);
    // (what its computers have sent of it, and its ratio, that over its size: 150 MB of 1 GB)
    check("...and what its computers have sent of it, and its ratio, that over its size",
      /on faraway · then \S+ takes it over · 150 MB sent · ratio 0\.15 · into /.test(amounts || ""), amounts);
    await js(`${sizedButton("Pause")}.click(); null`);
    const twoWays = await until(() => js(`!!${sizedButton("Pause downloading and copying")} && !!${sizedButton("Pause downloading, keep copying to ")}`));
    await js("document.getElementById('message').textContent = ''; null");
    if (twoWays) await js(`${sizedButton("Pause downloading, keep copying to ")}.click(); null`);
    const pausedCopy = await until(async () => {
      await sizedReport();
      const t = await sizedText();
      const said = await js("document.getElementById('message').textContent");
      return /paused \(still copying to \S+\)/.test(t || "") && /still copied/.test(said || "") && [t, said];
    }, 30000);
    check("...Pause offers its two ways; paused, what's finished still copied: its card says so", !!twoWays && !!pausedCopy,
      pausedCopy || [twoWays, await sizedText(), await js("document.getElementById('message').textContent")]);
    if (pausedCopy) await js(`${sizedButton("Resume")}.click(); null`);
    const goingOn = await until(async () => {
      await sizedReport();
      return !/paused/.test((await sizedText()) || "paused") && /going on/.test(await js("document.getElementById('message').textContent"));
    }, 30000);
    check("...and Resume: going on", !!goingOn, await sizedText());
    await ask(port, "POST", "/api/action", { module: "downloads", action: "remove", args: { id: sizedAdd.id } });
    await until(async () => {
      await farBeat();
      return !(await sizedText());
    }, 30000);
    // A download split between computers as it was added, its split stopped (the user, 2026-12-13: "you can't unsplit a
    // torrent after you've selected to share it between computers" -> "Copy first, then pi"): Stop splitting on its
    // card; one still getting its list of files goes to this Pi's Transmission at once. (cluster/test_downloads.py
    // checks one stopped partway: what the computers have copied here first, then the rest downloaded here.)
    const nearBeat = () => ask(port, "POST", "/api/action", { module: "downloads", action: "beat", args: { worker: "nearby", ready: true, free: true, why: "",
      room: 100e9, reserve: 4e9, net: 3000, pieces: false, torrents: [] } });
    const bothBeat = async () => { await farBeat(); await nearBeat(); };
    // (another computer chosen to download it on, split between those free: chosen here, not left from the check above)
    const onFar = await until(async () => {
      await bothBeat();
      return js("['faraway', 'nearby'].every((n) => [...document.getElementById('trOn').options].some((o) => o.value === n && !o.disabled))"); // (both heard)
    }, 30000);
    await js("(() => { const s = document.getElementById('trOn'); s.value = 'faraway'; s.dispatchEvent(new Event('change')); })(); null");
    await pickSplit("files");
    // Which computers (the user, 2026-12-14: "have it have a checkbox for each computer that you want to download on"):
    // every computer, this Pi too, each free one ticked; one unticked is left out
    const pickRows = () => js("[...document.querySelectorAll('#trPick label')].map((l) => [l.querySelector('span').textContent, l.querySelector('input').checked, " +
      "l.querySelector('input').disabled, (l.querySelector('.why') || {}).textContent || ''])");
    const tickBox = (name) => js(`[...document.querySelectorAll('#trPick label')].find((l) => l.querySelector('span').textContent === ${JSON.stringify(name)}).querySelector('input').click(); null`);
    const ticks = await until(async () => {
      await bothBeat();
      const r = await pickRows();
      return !(await js("document.getElementById('trPick').hidden")) && r.length >= 3 && ["faraway", "nearby"].every((n) => r.some((x) => x[0] === n && x[1] && !x[2])) && r;
    }, 30000);
    check("Split chosen on Add a download: a checkbox for each computer (this Pi too), each free one ticked", !!ticks, ticks || (await pickRows()));
    await tickBox("nearby");
    const nearOff = await until(async () => (await pickRows()).some((x) => x[0] === "nearby" && !x[1] && !x[2]));
    const tickedMagnet = "magnet:?xt=urn:btih:" + "e".repeat(40) + "&dn=Ticked+Film";
    await js("document.getElementById('message').textContent = ''; null");
    await js(`document.getElementById('trMagnet').value = ${JSON.stringify(tickedMagnet)}; document.getElementById('trAdd').click(); null`);
    const tickedSaid = await until(async () => {
      await bothBeat();
      const m = await js("document.getElementById('message').textContent");
      return m && !/^Adding it/.test(m) && m; // (its answer, not "Adding it…")
    }, 30000);
    // (split between the ticked ones, this Pi too where it can take a share; else refused, as one alone can't be split)
    check("...one unticked (nearby): left out of the split", !!nearOff && /faraway/.test(tickedSaid || "") && !/nearby/.test(tickedSaid || ""), tickedSaid);
    const dlListed = async () => (await ask(port, "POST", "/api/action", { module: "downloads", action: "list", args: {} })).downloads || [];
    const tickedOne = (await dlListed()).find((d) => d.hash === "e".repeat(40));
    if (tickedOne) await ask(port, "POST", "/api/action", { module: "downloads", action: "remove", args: { id: tickedOne.id } });
    await until(async () => !(await dlListed()).some((d) => d.hash === "e".repeat(40)));
    if ((await pickRows()).some((x) => x[0] === "nearby" && !x[1])) await tickBox("nearby");
    const splitMagnet = "magnet:?xt=urn:btih:" + "d".repeat(40) + "&dn=Split+Film";
    await js("document.getElementById('message').textContent = ''; null");
    await js(`document.getElementById('trMagnet').value = ${JSON.stringify(splitMagnet)}; document.getElementById('trAdd').click(); null`);
    const stopSplit = "((c) => c && [...c.querySelectorAll('button')].find((b) => b.textContent === 'Stop splitting'))(" +
      "[...document.querySelectorAll('#dlList .card')].find((c) => c.querySelector('.summary').textContent === 'Split Film'))";
    const splitCard = await until(async () => {
      await bothBeat();
      return js(`(() => { const t = document.getElementById('dlList').innerText; return /Split Film/.test(t) && !!${stopSplit} && t; })()`);
    }, 30000);
    check("A download split between computers as it was added: Stop splitting on its card", !!onFar && !!splitCard,
      splitCard || [onFar, await js("document.getElementById('message').textContent")]);
    await js("document.getElementById('message').textContent = ''; null");
    if (splitCard) await js(`${stopSplit}.click(); null`);
    const unsplitSaid = await until(async () => {
      await bothBeat();
      const added = (fakeState().added || []).some((t) => t.name === splitMagnet.slice(-12));
      const gone = await js("document.getElementById('dlBox').hidden || !/Split Film/.test(document.getElementById('dlList').innerText)");
      return added && gone && (await js("document.getElementById('message').textContent"));
    }, 30000);
    check("...still getting its list of files: given to this Pi's Transmission at once, and off the list", /isn't split any more/.test(unsplitSaid || ""),
      unsplitSaid || [fakeState().added, await js("document.getElementById('message').textContent")]);
    // ...one with its list of files, stopped: its computers copy what they have here, and till then it can go on after
    // all (the user, 2026-12-22: "First add the option to keep splitting after you select stop splitting"): split as
    // before, and out of this Pi's Transmission again. (cluster/test_downloads.py checks what they download then.)
    const keptShow = torrentOf("Kept Show", [["a.mkv", 5e8], ["b.mkv", 5e8]]);
    await bothBeat();
    const keptAdd = await ask(port, "POST", "/api/action", { module: "downloads", action: "add", args: { torrent: keptShow.raw.toString("base64"), where: "faraway",
      split: "files", computers: ["faraway", "nearby"], after: "keep" } });
    const keptCard = "[...document.querySelectorAll('#dlList .card')].find((c) => c.querySelector('.summary').textContent === 'Kept Show')";
    const keptLook = () => js(`((c) => c && { text: c.innerText, buttons: [...c.querySelectorAll('button')].map((b) => b.textContent) })(${keptCard})`);
    const keptPress = (name) => js(`((c) => [...c.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(name)}).click())(${keptCard}); null`);
    const keptHere = () => (fakeState().added || []).some((t) => t.hash === keptShow.hash);
    const isSplit = (c) => /split between (faraway, nearby|nearby, faraway) \(by files\)/.test(c.text) && c.buttons.includes("Stop splitting") && !c.buttons.includes("Keep splitting");
    const keptFirst = await until(async () => {
      await bothBeat();
      const c = await keptLook();
      return c && isSplit(c) && c;
    }, 30000);
    // (faraway says it has sent 30 MB of it, which stays counted once it's in this Pi's Transmission: the user,
    // 2026-12-23: "Yes add the amount shared" -> "Count all computers")
    const keptWord = () => ask(port, "POST", "/api/action", { module: "downloads", action: "beat", args: { worker: "faraway", ready: true, free: true, why: "",
      room: 100e9, reserve: 4e9, net: 2000, pieces: false, torrents: [{ hash: keptShow.hash, name: "Kept Show", pct: 0.1, status: 4, down: 1e6, up: 1e5, eta: 900,
        size: 5e8, left: 4.5e8, peers: 2, error: "", meta: 1, upEver: 3e7, downEver: 5e7 }] } });
    const keptSent = keptFirst && (await until(async () => {
      await keptWord();
      await nearBeat();
      const c = await keptLook();
      return c && / · 30 MB sent · ratio 0\.03 · into /.test(c.text) && c.text;
    }, 30000));
    if (keptFirst) await keptPress("Stop splitting");
    const keptStopped = keptFirst && (await until(async () => {
      await bothBeat();
      const c = await keptLook();
      return c && /no longer split/.test(c.text) && keptHere() && c;
    }, 30000));
    check("A split stopped, its computers still copying what they have here: Keep splitting offered beside Stop copying",
      !!keptStopped && ["Keep splitting", "Stop copying"].every((b) => keptStopped.buttons.includes(b)) && !keptStopped.buttons.includes("Stop splitting"),
      keptStopped || [await js("document.getElementById('message').textContent"), keptHere(), keptAdd, await keptLook()]);
    const keptLines = async () => {
      const lines = (await js(`((c) => c && [...c.querySelectorAll('.cams')].map((x) => x.textContent))(${card("Kept Show")})`)) || [];
      return [lines[0] || "", lines.find((x) => x.startsWith("In all: ")) || ""];
    };
    const keptBoth = keptStopped && (await until(async () => {
      await bothBeat();
      const t = (fakeState().added || []).find((x) => x.hash === keptShow.hash), sent = t ? 500000 * t.id + 3e7 : 0;
      const [line, all] = await keptLines();
      return t && line.includes(` · ${Math.round(sent / 1e6)} MB sent · ratio ${(Math.floor(sent / 1e7) / 100).toFixed(2)} · `) &&
        all.includes(`↑ ${Math.round(sent / 1e6)} MB (30 MB of it by the computers that downloaded it)`) && !/ sent · ratio /.test((await keptLook()).text) && [line, all];
    }, 30000));
    check("What a split's computers sent: on its card, then counted with this Pi's own on the torrent's in the list, its ratio too, and how much was theirs",
      !!keptSent && !!keptBoth, [!!keptSent, await keptLines(), ((await keptLook()) || {}).text]);
    if (process.env.HT_CLUSTER_SHOT && keptStopped) await js(`${keptCard}.scrollIntoView({ block: "center" }); null`);
    await shot("6b2-keep-splitting");
    await js("document.getElementById('message').textContent = ''; null");
    if (keptStopped) await keptPress("Keep splitting");
    const keptOn = keptStopped && (await until(async () => {
      await bothBeat();
      const c = await keptLook(), said = await js("document.getElementById('message').textContent");
      return c && isSplit(c) && /is split again: faraway, nearby go on downloading their shares/.test(said || "") && !keptHere() && [c, said];
    }, 30000));
    check("...pressed: split between them as before (who seeds it after too), and out of this Pi's Transmission again",
      !!keptOn && keptOn[0].buttons.join() === keptFirst.buttons.join(), keptOn || [await js("document.getElementById('message').textContent"), keptHere(), await keptLook()]);
    await ask(port, "POST", "/api/action", { module: "downloads", action: "remove", args: { id: keptAdd.id } });
    await until(async () => {
      await bothBeat();
      return !(await keptLook());
    }, 30000);
    await pickSplit("");
    await js("(() => { const s = document.getElementById('trOn'); s.value = 'home'; s.dispatchEvent(new Event('change')); })(); null");
    // A torrent the cluster's Transmission has begun, split between computers by the pieces it's missing (the user,
    // 2026-11-28: "is there a way to set already downloading torrents to be split by pieces between computers?"): a
    // button on each it hasn't finished, none on one it has all of; and the home's answer said (here why not: the
    // stand-in Transmission doesn't say which files and pieces it has). cluster/test_downloads.py checks the split itself.
    const hasSplit = (name) => `((c) => c ? [...c.querySelectorAll('button')].some((b) => b.textContent === 'Split between computers') : null)(${card(name)})`;
    const splitShown = await until(async () => {
      await farBeat();
      return js(`${hasSplit("t1")} === true && ${hasSplit("t2")} === true && ${hasSplit("t0")} === false`);
    }, 30000);
    check("Split between computers: offered on each torrent the cluster's Transmission hasn't finished, not on one it has all of", !!splitShown, await trList());
    // (2026-12-14: "have it have a checkbox for each computer that you want to download on"; here none but this Pi has
    // libtorrent, so it isn't offered)
    await js(`[...${card("t1")}.querySelectorAll('button')].find((b) => b.textContent === 'Split between computers').click(); null`);
    const panelRows = () => js(`((c) => c ? [...c.querySelectorAll('.split-pick label')].map((l) => [l.querySelector('span').textContent, l.querySelector('input').checked, ` +
      `l.querySelector('input').disabled, (l.querySelector('.why') || {}).textContent || '']) : null)(${card("t1")})`);
    const panel = await until(async () => {
      await bothBeat();
      const r = await panelRows();
      return r && ["faraway", "nearby"].every((n) => r.some((x) => x[0] === n && !x[1] && x[2] && /libtorrent/.test(x[3]))) && r;
    }, 30000);
    const goOff = await js(`((c) => { const b = c && [...c.querySelectorAll('button')].find((b) => b.textContent === 'Split it'); return b ? b.disabled : null; })(${card("t1")})`);
    check("...opens a checkbox for each computer: one that can't take a share greyed out with why (no libtorrent); Split it waits for two that can",
      !!panel && goOff === true, [panel || (await panelRows()), goOff]);
    await js(`[...${card("t1")}.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click(); null`);
    const closed = await until(() => js(`${hasSplit("t1")} === true && !${card("t1")}.querySelector('.split-pick')`));
    check("...and Cancel closes it", !!closed, await trList());
    // A torrent's files and their priorities (the user, 2026-11-30: "view the files in a torrent and change their
    // priority levels"; their answers: a Files drop-down beside Traffic, one flat list, each file set on its own and all
    // at once, High, Normal, Low and Don't download): t1's, from the stand-in Transmission (it keeps what's set)
    const filesOf = `${card("t1")}.querySelector('details.files')`;
    await js(`${filesOf}.open = true; null`);
    const fileRows = () => js(`[...${filesOf}.querySelectorAll('.file-row')].map((r) => [r.querySelector('.file-name').textContent, r.querySelector('.file-size').textContent, r.querySelector('select').value])`);
    const rows = await until(async () => {
      const r = await fileRows();
      return r.length === 3 && r;
    });
    check("A torrent's Files, beside Traffic: each file by its path in its folder, its size and how far it's got, and its priority (one it doesn't want: Don't download)",
      !!rows && rows.map((r) => r[0]).join() === "one.mkv,two.mkv,notes.txt" && /47\.3%/.test(rows[0][1]) && rows.map((r) => r[2]).join() === "normal,normal,skip", rows);
    const keptFiles = () => Object.values(fakeState().files || {})[0];
    await js(`(() => { const s = ${filesOf}.querySelectorAll('.file-row select')[1]; s.value = 'high'; s.dispatchEvent(new Event('change')); })(); null`);
    const high = await until(async () => keptFiles() && keptFiles().prio.join() === "0,1,0" && (await fileRows()).map((r) => r[2]).join() === "normal,high,skip");
    check("...one given High: Transmission told, and the list says so", !!high, [keptFiles(), await fileRows()]);
    if (process.env.HT_CLUSTER_SHOT) await js(`${filesOf}.scrollIntoView({ block: "center" }); null`);
    await shot("6c-transmission-files");
    await js(`(() => { const s = ${filesOf}.querySelector('.files-head select'); s.value = 'skip'; s.dispatchEvent(new Event('change')); })(); null`);
    const none = await until(async () => keptFiles() && keptFiles().wanted.every((w) => !w) && (await fileRows()).every((r) => r[2] === "skip"));
    check("...Set all: every file at once (here Don't download)", !!none, [keptFiles(), await fileRows(), await js("document.getElementById('message').textContent")]);
    await js(`${filesOf}.open = false; null`);

    // On a phone: the same page through the app's Cluster plugin (here fake-cluster-plugin.js): the
    // Pi found by its Tailscale name, a command job over a file picked on the phone, its results as one zip
    const downloads = path.join(tmp, "phone-downloads");
    fs.mkdirSync(downloads);
    Object.assign(process.env, { FAKE_CLUSTER_NAMES: JSON.stringify({ pi: `127.0.0.1:${port}` }), FAKE_CLUSTER_DOWNLOADS: downloads, FAKE_CLUSTER_PICK: letter });
    // (what a device remembered under the names from before the rename, 2026-11-25, is still there when the page opens:
    // here the torrents' order, kept as piCluster.torrentSort)
    const sortNow = await js("localStorage.getItem('cluster.torrentSort')");
    await js("localStorage.removeItem('cluster.torrentSort'); localStorage.setItem('piCluster.torrentSort', JSON.stringify({ by: 'name', reverse: true })); null");
    const phone = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
    await phone.loadURL("app://hand-tracker/cluster.html");
    const pjs = (code) => phone.webContents.executeJavaScript(code, true);
    const sortCopied = await pjs("localStorage.getItem('cluster.torrentSort')");
    check("Settings a device kept under the names from before the rename are kept (copied to the new names)",
      sortCopied === JSON.stringify({ by: "name", reverse: true }), sortCopied);
    await js(`localStorage.removeItem('piCluster.torrentSort'); localStorage.setItem('cluster.torrentSort', ${JSON.stringify(sortNow)}); null`);
    await pjs("window.confirm = () => true; null");
    const phoneText = () => pjs("document.getElementById('pis').innerText");
    const onPhone = await until(async () => /CPU/.test(await phoneText()) && /Hand Tracker running/.test(await phoneText()), 30000);
    check("On a phone: the Pi found by its Tailscale name (pi) and listed", !!onPhone, await phoneText());
    const calls = await pjs("window.__clusterCalls.map((c) => c.join(' '))");
    check("...through the app's Cluster plugin", calls.includes("GET pi /api/node"), calls.slice(0, 6));
    check("...and Add a Pi offers to look for one by its name", (await pjs("document.getElementById('phoneAdd').hidden")) === false);
    await pjs("document.getElementById('tabJobs').click(); null");
    await until(() => pjs("/keeps the job list/.test(document.getElementById('jobsHome').textContent)"));
    const pclick = (sel, text) => pjs(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click(); null`);
    await pclick("#jobs button", "New job");
    await pjs("document.querySelector('input[name=kind][value=command]').click(); null");
    await pjs(`document.getElementById('command').value = ${JSON.stringify(`${py[0]} ${py[1].join(" ")} -c "import shutil,sys; shutil.copy(sys.argv[1], sys.argv[2])" {in} {out}`)}; document.getElementById('jobTitle').value = 'From the phone'; null`);
    await pclick("#newJob button", "Files from this phone");
    const picked = await until(async () => /1 file from this phone/.test(await pjs("document.getElementById('chosen').textContent")));
    check("A file picked on the phone is chosen", !!picked, await pjs("document.getElementById('chosen').textContent"));
    await pclick("#newJob button", "Start the job");
    // (its own card's line: the list is newest first, so "From the phone" then another job's "1 of 1 done" matched while
    // it still ran, and its card's first button, pressed next, was Stop: "Stopping From the phone.", 2026-12-13)
    const phoneCard = "[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('From the phone'))";
    const phoneDone = await until(() => pjs(`((c) => !!c && /1 of 1 done/.test(c.innerText))(${phoneCard})`), 90000);
    check("...sent to the Pi a piece at a time, and the job done", !!phoneDone, (await pjs("document.getElementById('jobList').innerText")) + " | " + (await pjs("document.getElementById('message').textContent")));
    await pjs("[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('From the phone')).querySelector('button').click(); null");
    const zipped = await until(async () => /Saved From the phone.zip/.test(await pjs("document.getElementById('message').textContent")) && fs.existsSync(path.join(downloads, "From the phone.zip")), 30000);
    const zipBytes = zipped ? fs.readFileSync(path.join(downloads, "From the phone.zip")) : Buffer.alloc(0);
    check("...its results saved on the phone as one zip in Downloads", !!zipped && zipBytes.includes(Buffer.from("letter.txt")) && zipBytes.includes(Buffer.from("hello from this computer")), await pjs("document.getElementById('message').textContent"));
    phone.destroy();

    // This phone's apps (Android): GitHub's newest build, through the app's AppUpdates plugin (here
    // fake-cluster-plugin.js's): a notice for the older ones, the list, Update all, and Install
    const NEW = "b".repeat(40);
    const OLD = "a".repeat(40);
    const asset = (n) => ({ asset: `${n}-1.1.0.apk`, size: 50e6, sha256: "0".repeat(64), url: `https://github.com/x/${n}.apk` });
    Object.assign(process.env, {
      FAKE_APPS: JSON.stringify([
        { pkg: "com.handtracker.app", name: "Hand Tracker", installed: true, commit: OLD, updated: Date.now() - 86400000 },
        { pkg: "com.handtracker.mouse", name: "Hand Mouse", installed: true, commit: NEW, updated: Date.now() },
        { pkg: "com.handtracker.remote", name: "Remote Recording", installed: false },
        { pkg: "com.handtracker.converter", name: "Recording Converter", installed: true, commit: "", updated: Date.parse("2026-11-01T12:00:00Z") },
        { pkg: "com.handtracker.cluster", name: "Cluster", installed: true, commit: OLD, updated: Date.now() - 86400000, self: true, ours: true },
      ]),
      FAKE_LATEST: JSON.stringify({ commit: NEW, published: "2026-11-20T22:40:51Z", apps: {
        "com.handtracker.app": asset("HandTracker"), "com.handtracker.mouse": asset("HandMouse"), "com.handtracker.remote": asset("RemoteRecording"),
        "com.handtracker.converter": asset("RecordingConverter"), "com.handtracker.cluster": asset("Cluster") } }),
    });
    const handset = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
    await handset.loadURL("app://hand-tracker/cluster.html");
    const hjs = (code) => handset.webContents.executeJavaScript(code, true);
    await hjs("window.confirm = () => true; null");
    const notice = await until(() => hjs("!document.getElementById('appNotice').hidden && document.getElementById('appNotice').innerText"), 20000);
    check("This phone's apps: a notice when GitHub has a newer build, naming the older ones here",
      !!notice && /build bbbbbbb/.test(notice) && /Hand Tracker, Recording Converter, Cluster/.test(notice) && !/Hand Mouse/.test(notice) && /3 newer/.test(await hjs("document.getElementById('phoneAppsBtn').textContent")), notice);
    check("...and Android asked once whether it may notify (the look's notices)", (await hjs("window.__notices")) === 1, await hjs("window.__notices"));
    await hjs("[...document.querySelectorAll('#appNotice button')].find((b) => b.textContent === 'See all').click(); null");
    const appList = () => hjs("document.getElementById('phoneAppsBox').innerText");
    const appsListed = await until(async () => {
      const t = await appList();
      return /Hand Mouse — this phone: build bbbbbbb · up to date/.test(t) && /Recording Converter — this phone: an older build/.test(t) && /Remote Recording — not on this phone/.test(t) && t;
    });
    check("...the list: each app's build here (up to date, older, or not on this phone)", !!appsListed, await appList());
    const list = await appList();
    check("...which update by themselves (Cluster installed them) and which Android asks about once",
      /Cluster — this phone: build aaaaaaa · updates by itself/.test(list) && /Hand Tracker — this phone: build aaaaaaa · Android asks once: Update/.test(list), list);
    const installs = () => hjs("JSON.stringify(window.__appInstalls)");
    const lookAgain = "[...document.querySelectorAll('#phoneAppsBox button')].find((b) => b.textContent === 'Look again').click(); null";
    await hjs(`window.__appRecording = 'Hand Tracker'; window.__appAuto = '16:40: Waiting: Hand Tracker is recording or saving a take (looks again within an hour).'; ${lookAgain}`);
    const waiting = await until(async () => /Waiting: Hand Tracker is recording or saving a take/.test(await appList()) && /Last look: 16:40/.test(await appList()));
    check("While this phone records: the apps wait, it says so, with what the last look did", !!waiting, await appList());
    await hjs("[...document.querySelectorAll('#phoneAppsBox button')].find((b) => b.textContent.startsWith('Update all')).click(); null");
    await sleep(800);
    check("...and Update all doesn't update meanwhile", (await installs()) === "[]" && /recording or saving a take/.test(await hjs("document.getElementById('message').textContent")),
      (await installs()) + " | " + (await hjs("document.getElementById('message').textContent")));
    await hjs(`window.__appRecording = null; ${lookAgain}`);
    await until(async () => !/Waiting:/.test(await appList()));
    await hjs("[...document.querySelectorAll('#phoneAppsBox button')].find((b) => b.textContent.startsWith('Update all')).click(); null");
    const updatedAll = await until(async () => (await installs()) === JSON.stringify([["com.handtracker.app", "com.handtracker.converter", "com.handtracker.cluster"]]) &&
      /updated to build bbbbbbb/.test(await hjs("document.getElementById('message').textContent")) && /Hand Tracker — this phone: build bbbbbbb · up to date/.test(await appList()));
    check("Update all: the older ones updated, Cluster last, and up to date after", !!updatedAll, (await installs()) + " | " + (await appList()));
    await hjs("[...document.querySelectorAll('#phoneAppsBox .app-row')].find((r) => r.textContent.startsWith('Remote Recording')).querySelector('button').click(); null");
    const installedOne = await until(async () => JSON.parse(await installs()).length === 2 && JSON.parse(await installs())[1].join() === "com.handtracker.remote" &&
      /Remote Recording — this phone: build bbbbbbb · up to date/.test(await appList()));
    check("Install: an app not on this phone put on it", !!installedOne, (await installs()) + " | " + (await appList()));
    check("...and with nothing older left, no notice", await until(() => hjs("document.getElementById('appNotice').hidden && document.getElementById('phoneAppsBtn').textContent === \"This phone's apps\"")));
    handset.destroy();
    // A copy from Google Play (the user, 2026-12-30, told that Cluster offers GitHub's update for Google Play's Hand
    // Tracker, which fails: "yes fix it"): signed with another key, so Cluster leaves it alone, as any copy that isn't
    // GitHub's, and the others update as before
    const older = Date.now() - 86400000;
    process.env.FAKE_APPS = JSON.stringify([
      { pkg: "com.handtracker.app", name: "Hand Tracker", installed: true, commit: OLD, updated: older, elsewhere: "Google Play" },
      { pkg: "com.handtracker.mouse", name: "Hand Mouse", installed: true, commit: NEW, updated: Date.now(), ours: true },
      { pkg: "com.handtracker.converter", name: "Recording Converter", installed: true, commit: OLD, updated: older, elsewhere: "" },
      { pkg: "com.handtracker.cluster", name: "Cluster", installed: true, commit: OLD, updated: older, self: true, ours: true },
    ]);
    const played = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
    await played.loadURL("app://hand-tracker/cluster.html");
    const gjs = (code) => played.webContents.executeJavaScript(code, true);
    await gjs("window.confirm = () => true; null");
    const playNotice = await until(() => gjs("!document.getElementById('appNotice').hidden && document.getElementById('appNotice').innerText"), 20000);
    check("Google Play's Hand Tracker on the phone: the notice names only the older apps that are GitHub's",
      !!playNotice && /are out \(build bbbbbbb[^)]*\): Cluster\./.test(playNotice) && !/Hand Tracker|Recording Converter/.test(playNotice.replace("Hand Tracker apps", "")) &&
        /\(1 newer\)/.test(await gjs("document.getElementById('phoneAppsBtn').textContent")), playNotice);
    await gjs("[...document.querySelectorAll('#appNotice button')].find((b) => b.textContent === 'See all').click(); null");
    const playRows = await until(async () => {
      const rows = await gjs("[...document.querySelectorAll('#phoneAppsBox .app-row')].map((r) => [r.querySelector('.what').innerText.trim(), [...r.querySelectorAll('button')].map((b) => b.textContent).join()])");
      return rows.length === 4 && /up to date/.test(rows[1][0]) && rows;
    });
    check("...its row says Google Play updates it, with no Update; another copy that isn't GitHub's says what helps",
      !!playRows && playRows[0].join("|") === "Hand Tracker — this phone: from Google Play, which updates it|" &&
        playRows[2].join("|") === "Recording Converter — this phone: a copy signed with another key (uninstall it to have GitHub's)|" && playRows[3][1] === "Update", playRows);
    await gjs("[...document.querySelectorAll('#phoneAppsBox button')].find((b) => b.textContent === 'Update all (1)').click(); null");
    const playAll = await until(async () => (await gjs("JSON.stringify(window.__appInstalls)")) === '[["com.handtracker.cluster"]]' && /Cluster: updated to build bbbbbbb/.test(await gjs("document.getElementById('message').textContent")));
    check("...Update all leaves both alone, and with nothing older of GitHub's left there's no notice",
      !!playAll && !!(await until(() => gjs("document.getElementById('appNotice').hidden && document.getElementById('phoneAppsBtn').textContent === \"This phone's apps\""))),
      await gjs("JSON.stringify([window.__appInstalls, document.getElementById('message').textContent, document.getElementById('phoneAppsBtn').textContent])"));
    await gjs("document.getElementById('handTrackerLink').click(); null");
    check("...and Hand Tracker ↗ starts it", !!(await until(() => gjs("(window.__appLaunches || []).join() === 'com.handtracker.app' && /Opening Hand Tracker/.test(document.getElementById('message').textContent)"))),
      await gjs("JSON.stringify([window.__appLaunches, document.getElementById('message').textContent])"));
    played.destroy();
    // Hand Tracker ↗ on Android (the user's answer: "The Hand Tracker app"): not on this phone, Cluster offers it and
    // installs it from the latest build, as Install does; there, Hand Tracker ↗ starts it (AppUpdates.launch)
    process.env.FAKE_APPS = JSON.stringify([{ pkg: "com.handtracker.app", name: "Hand Tracker", installed: false },
      { pkg: "com.handtracker.cluster", name: "Cluster", installed: true, commit: NEW, updated: Date.now(), self: true, ours: true }]);
    const droid = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
    await droid.loadURL("app://hand-tracker/cluster.html");
    const djs = (code) => droid.webContents.executeJavaScript(code, true);
    await djs("window.__asked = []; window.confirm = (q) => (window.__asked.push(q), true); null");
    await until(() => djs("!document.getElementById('handTrackerLink').hidden"));
    await djs("document.getElementById('handTrackerLink').click(); null");
    const putOn = await until(async () => JSON.stringify(await djs("window.__appInstalls")) === JSON.stringify([["com.handtracker.app"]]) &&
      djs("({ launched: window.__appLaunches, asked: window.__asked, said: document.getElementById('message').textContent })"));
    check("On Android, Hand Tracker ↗ with Hand Tracker not on the phone: Cluster offers it and installs it from the latest build",
      !!putOn && putOn.launched.join() === "com.handtracker.app" && /^Hand Tracker isn't on this phone yet\. Install it \(build bbbbbbb/.test(putOn.asked[0] || ""), putOn || (await djs("JSON.stringify([window.__appLaunches, window.__asked, document.getElementById('message').textContent])")));
    await until(() => djs("/Hand Tracker: updated to build bbbbbbb/.test(document.getElementById('message').textContent)")); // (put on)
    await djs("window.__appLaunches = []; document.getElementById('handTrackerLink').click(); null");
    const droidOpened = await until(() => djs("window.__appLaunches.join() === 'com.handtracker.app' && /Opening Hand Tracker/.test(document.getElementById('message').textContent)"));
    check("...and once it's there, Hand Tracker ↗ starts it", !!droidOpened, await djs("JSON.stringify([window.__appLaunches, document.getElementById('message').textContent])"));
    droid.destroy();

    // The iPhone app: only a notice that a newer build (with the iPhone app in it) is out, as GitHub says
    // (here a stand-in for api.github.com); installing stays with AltServer
    const { session, net } = require("electron");
    let githubAsked = 0, notes = "";
    session.defaultSession.protocol.handle("https", (req) => {
      if (new URL(req.url).hostname !== "api.github.com") return net.fetch(req, { bypassCustomProtocolHandlers: true });
      githubAsked++;
      return new Response(JSON.stringify({ target_commitish: NEW, published_at: "2026-11-20T22:40:51Z", body: notes, assets: [{ name: "Cluster-1.1.0-ios-unsigned.ipa" }, { name: "Cluster-1.1.0.apk" }] }),
        { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
    });
    delete process.env.FAKE_APPS;
    Object.assign(process.env, { FAKE_PLATFORM: "ios", FAKE_BUILD_COMMIT: OLD });
    try {
      const iphone = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
      await iphone.loadURL("app://hand-tracker/cluster.html");
      const ijs = (code) => iphone.webContents.executeJavaScript(code, true);
      // (the iPhone files of the newest build kept from an earlier one, GitHub having had no Mac free: that one's what counts)
      const kept = async (commit) => {
        notes = `Built from bbbbbbb on main. The iPhone files are from an earlier build, ${commit} (2026-11-19): GitHub had no Mac free to build them this time. Windows: HandTracker-*-portable.exe`;
        const asked = githubAsked;
        await iphone.loadURL("app://hand-tracker/cluster.html");
        await until(() => githubAsked > asked);
        await new Promise((r) => setTimeout(r, 800));
        return ijs("document.getElementById('appNotice').hidden ? '' : document.getElementById('appNotice').innerText");
      };
      const keptMine = await kept(OLD), keptOther = await kept("c".repeat(40));
      check("iPhone: a newest build that kept an earlier one's iPhone files is no newer for an iPhone that has those, and named by them for one that hasn't",
        keptMine === "" && /newer build of the apps is out \(build ccccccc, Nov 19\)/.test(keptOther), JSON.stringify({ keptMine, keptOther }));
      notes = "";
      await iphone.loadURL("app://hand-tracker/cluster.html");
      const iNotice = await until(() => ijs("!document.getElementById('appNotice').hidden && document.getElementById('appNotice').innerText"), 20000);
      check("iPhone: a notice that a newer build is out, to install with AltServer (no updating there)",
        !!iNotice && /newer build of the apps is out \(build bbbbbbb/.test(iNotice) && /AltServer/.test(iNotice) && (await ijs("document.getElementById('phoneAppsBtn').hidden")) === true && githubAsked > 0, iNotice);
      await ijs("document.querySelector('#appNotice button').click(); null");
      check("...gone once seen, until the next build", !!(await until(() => ijs("document.getElementById('appNotice').hidden"))));
      iphone.destroy();
      // Hand Tracker ↗ on an iPhone: opened by its link name (handtracker-full); not on this iPhone, its download shown,
      // to put on with AltStore as before (an iPhone app can't put another on)
      process.env.FAKE_IPHONE_APPS = JSON.stringify({ full: false, cluster: true });
      const iphone2 = new BrowserWindow({ show: false, width: 400, height: 860, webPreferences: { preload: path.join(__dirname, "fake-cluster-plugin.js"), contextIsolation: false, sandbox: false } });
      await iphone2.loadURL("app://hand-tracker/cluster.html");
      const i2 = (code) => iphone2.webContents.executeJavaScript(code, true);
      await until(() => i2("!document.getElementById('handTrackerLink').hidden"));
      await i2("document.getElementById('handTrackerLink').click(); null");
      const iOffered = await until(async () => /Hand Tracker isn't on this iPhone yet/.test(await i2("document.getElementById('message').textContent")) && !(await i2("document.getElementById('phoneAppsBox').hidden")) &&
        i2("({ opens: window.__appOpens, box: document.getElementById('phoneAppsBox').innerText, links: [...document.querySelectorAll('#phoneAppsBox a')].map((a) => a.href) })"));
      check("On an iPhone, Hand Tracker ↗ with Hand Tracker not there: its download shown (its .ipa, to put on with AltStore)",
        !!iOffered && iOffered.opens.join() === "full" && /Hand Tracker — not on this iPhone · HandTracker-1\.\d+\.\d+-ios-unsigned\.ipa/.test(iOffered.box) &&
        iOffered.links.some((h) => /\/latest-build\/HandTracker-1\.\d+\.\d+-ios-unsigned\.ipa$/.test(h)), iOffered || (await i2("document.getElementById('message').textContent")));
      await i2("window.__iphoneApps.full = true; window.__appOpens = []; document.getElementById('handTrackerLink').click(); null");
      const iOpened = await until(() => i2("window.__appOpens.join() === 'full' && /Opening Hand Tracker/.test(document.getElementById('message').textContent)"));
      check("...and there, Hand Tracker ↗ opens it", !!iOpened, await i2("JSON.stringify([window.__appOpens, document.getElementById('message').textContent])"));
      iphone2.destroy();
    } finally {
      session.defaultSession.protocol.unhandle("https");
      delete process.env.FAKE_PLATFORM;
      delete process.env.FAKE_BUILD_COMMIT;
      delete process.env.FAKE_IPHONE_APPS;
    }

    // In a browser: the page as a Pi serves it itself (http://<the Pi>:47830/), with the other Pi asked through
    // it: both listed, a setting changed on the other one, a command job over a file picked in the browser, its
    // results saved from a one-time link; and another site's page can't use the service (a pair of Pis of their own)
    const aPort = await freePort();
    const bPort = await freePort();
    // (alpha's Use from hand-tracker.com, below: its HTTPS address with a certificate for 127.0.0.1 made here, openssl
    // standing in for Tailscale's; hand-tracker.com stood in for by a server of this folder's pages)
    const webPort = await freePort(), sitePort = await freePort();
    const webCert = (() => {
      const openssl = [process.env.OPENSSL, "C:/Program Files/Git/mingw64/bin/openssl.exe", "C:/Program Files/Git/usr/bin/openssl.exe", "/usr/bin/openssl", "/opt/homebrew/bin/openssl", "/usr/local/bin/openssl"]
        .find((f) => f && fs.existsSync(f)) || "openssl";
      const cert = path.join(tmp, "web-cert.pem"), key = path.join(tmp, "web-key.pem");
      const r = require("child_process").spawnSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { encoding: "utf8" });
      return r.status === 0 && fs.existsSync(cert) ? { cert, key } : null;
    })();
    const pair = [["alpha", aPort, bPort], ["beta", bPort, aPort]].map(([name, p, other]) => spawn(py[0], [...py[1], path.join(nodeDir, "ht_cluster.py"), "--simulate", "--port", String(p)], {
      env: {
        ...process.env, HT_CLUSTER_SIM_NAME: name, HT_CLUSTER_SIM_PEERS: `127.0.0.1:${other}`, HT_CLUSTER_STATE: path.join(tmp, `state-${name}`), HT_CLUSTER_JOBS_DIR: path.join(tmp, `jobs-${name}`),
        HT_CLUSTER_HT_URL: `http://127.0.0.1:${ht.address().port}`, HT_CLUSTER_GITHUB_API: `http://127.0.0.1:${gh.address().port}`, HT_CLUSTER_ROOT_HELPER: fakeHelper,
        HT_TEST_HELPER_LOG: path.join(tmp, `helper-${name}.log`), PYTHONDONTWRITEBYTECODE: "1", HT_CLUSTER_SIM_FAST: "1",
        ...(name === "alpha" && webCert ? { HT_CLUSTER_WEB_CERT: webCert.cert, HT_CLUSTER_WEB_KEY: webCert.key, HT_CLUSTER_WEB_PORT: String(webPort), HT_CLUSTER_WEB_ORIGIN: `http://127.0.0.1:${sitePort}` } : {}),
      },
      stdio: "ignore",
    }));
    try {
      for (const [p, name] of [[aPort, "alpha"], [bPort, "beta"]]) {
        await until(() => ask(p, "GET", "/api/node").then((d) => d.name === name), 20000);
        await ask(p, "POST", "/api/settings", { module: "jobs", key: "withCameras", value: true }); // (its stand-in Hand Tracker's cameras run)
      }
      const browser = new BrowserWindow({ show: false, width: 1000, height: 900 }); // (no preload: an ordinary browser)
      const browserSaved = path.join(tmp, "browser-downloads");
      fs.mkdirSync(browserSaved);
      const downloads = [];
      browser.webContents.session.on("will-download", (_e, item) => {
        item.setSavePath(path.join(browserSaved, item.getFilename()));
        item.once("done", (_e2, state) => downloads.push([item.getFilename(), state]));
      });
      await browser.loadURL(`http://127.0.0.1:${aPort}/`);
      const bjs = (code) => browser.webContents.executeJavaScript(code, true);
      await bjs("window.confirm = () => true; null");
      const browserText = () => bjs("document.getElementById('pis').innerText");
      const both = await until(async () => {
        const t = await browserText();
        return /alpha/.test(t) && /beta/.test(t) && (t.match(/CPU/g) || []).length >= 2 && t;
      }, 30000);
      check("In a browser: the page a Pi serves lists that Pi, and the other one through it", !!both, await browserText());
      const through = await bjs("document.getElementById('buildInfo').textContent");
      check("...saying which Pi it came through", through === "through alpha", through);
      const bLink = await bjs("(() => { const l = document.getElementById('handTrackerLink'); return !!l && !l.hidden && l.href + ' ' + l.target; })()");
      check("...and Hand Tracker ↗ opens hand-tracker.com's Hand Tracker (the page a Pi serves has only Cluster's files)", bLink === "https://hand-tracker.com/ _blank", bLink);
      // (a rig's ⚙ there: its device settings, Remote Recording's page as the Pi serves it, asking Hand Tracker on the other
      // Pi through this one's service)
      const betaGear = `(() => { const c = [...document.querySelectorAll('#rigs .card')].find((x) => (x.querySelector('.name') || {}).textContent === 'beta');
        return (c && [...c.querySelectorAll('.top button')].find((b) => /^⚙/.test(b.textContent))) || null; })()`;
      const bOpened = await until(() => bjs(`(() => {
        try { document.getElementById('tabRigs').click(); } catch (e) { return 'Camera rigs tab: ' + e.message; }
        const g = ${betaGear};
        if (!g) return false;
        g.click();
        return true;
      })()`));
      const bShown = bOpened === true && await until(() => bjs(`(() => {
        const f = document.querySelector('#rigs .rigFrame'), d = f && f.contentDocument;
        return !!d && !!d.getElementById('settingsHost') && d.getElementById('settingsHost').textContent === 'On sim-rig.' && !d.getElementById('settingsPage').hidden && f.getAttribute('src');
      })()`), 30000);
      check("...a rig's ⚙ there opens its device settings in its card, through the Pi that served the page", !!bShown && /name=beta/.test(bShown),
        bOpened !== true ? [bOpened, (await bjs("document.getElementById('rigs').innerHTML")).slice(0, 700)]
          : bShown || (await bjs("(() => { const f = document.querySelector('#rigs .rigFrame'); const d = f && f.contentDocument; return d ? d.body.innerText.slice(0, 400) : 'no frame'; })()")));
      await bjs(`(() => { const g = ${betaGear}; if (g && /Close/.test(g.textContent)) g.click(); document.getElementById('tabPis').click(); return null; })()`);
      const card = (name) => `[...document.querySelectorAll('#pis .card')].find((c) => c.querySelector('.name').textContent === ${JSON.stringify(name)})`;
      await bjs(`${card("beta")}.querySelector('.top button').click(); null`);
      await until(() => bjs(`!!${card("beta")}.querySelector('.settings')`));
      await bjs(`(() => { const s = [...${card("beta")}.querySelectorAll('.settings label')].find((l) => l.textContent.startsWith('Speed')).querySelector('select'); s.value = 'fast'; s.dispatchEvent(new Event('change')); })(); null`);
      const speed = async (p) => ((await ask(p, "GET", "/api/node")).modules.find((m) => m.name === "zz_later").settings.find((s) => s.key === "speed") || {}).value;
      const relayed = await until(async () => (await speed(bPort)) === "fast");
      check("...a setting changed under the other Pi's ⚙ is made there (passed on), not on the Pi the page came from", !!relayed && (await speed(aPort)) === "slow", [await speed(bPort), await speed(aPort)]);
      await bjs("document.activeElement && document.activeElement.blur(); document.getElementById('tabJobs').click(); null");
      await until(() => bjs("[...document.querySelectorAll('#jobsHome button')].some((b) => b.textContent === 'Keep it there')"));
      await bjs("document.querySelector('#jobsHome select').value = 'alpha'; [...document.querySelectorAll('#jobsHome button')].find((b) => b.textContent === 'Keep it there').click(); null");
      await until(() => bjs("/alpha keeps the job list/.test(document.getElementById('jobsHome').textContent)"));
      const bclick = (sel, text) => bjs(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.startsWith(${JSON.stringify(text)})).click(); null`);
      await bclick("#jobs button", "New job");
      await bjs("document.querySelector('input[name=kind][value=command]').click(); null");
      await bjs(`document.getElementById('command').value = ${JSON.stringify(`${py[0]} ${py[1].join(" ")} -c "import shutil,sys; shutil.copy(sys.argv[1], sys.argv[2])" {in} {out}`)}; document.getElementById('jobTitle').value = 'From a browser'; null`);
      // (the browser's file box answers by itself: a file "picked" on this device)
      await bjs(`HTMLInputElement.prototype.click = function () { if (this.type !== 'file') return; const dt = new DataTransfer(); dt.items.add(new File(['hello from this device\\n'.repeat(3000)], 'letter.txt', { type: 'text/plain' })); this.files = dt.files; this.onchange && this.onchange(); }; null`);
      await bclick("#newJob button", "Files from this device");
      const bpicked = await until(async () => /1 file from this device/.test(await bjs("document.getElementById('chosen').textContent")));
      check("...a file picked in the browser is chosen", !!bpicked, await bjs("document.getElementById('chosen').textContent"));
      await bclick("#newJob button", "Start the job");
      const bcard = "[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('From a browser'))";
      const bdone = await until(() => bjs(`((c) => !!c && /1 of 1 done/.test(c.innerText))(${bcard})`), 90000); // (its own card's, as the phone's)
      check("...sent to the Pi that keeps the job list, and the job done", !!bdone, (await bjs("document.getElementById('jobList').innerText")) + " | " + (await bjs("document.getElementById('message').textContent")));
      await bjs("[...document.querySelectorAll('#jobList .card')].find((c) => c.textContent.startsWith('From a browser')).querySelector('button').click(); null");
      const zipPath = path.join(browserSaved, "From a browser.zip");
      const bzip = await until(() => downloads.some(([n, s]) => n === "From a browser.zip" && s === "completed") && fs.existsSync(zipPath), 30000);
      const bzipBytes = bzip ? fs.readFileSync(zipPath) : Buffer.alloc(0);
      check("...its results saved by the browser as one zip (from a one-time link)", !!bzip && bzipBytes.includes(Buffer.from("letter.txt")) && bzipBytes.includes(Buffer.from("hello from this device")),
        JSON.stringify(downloads) + " | " + (await bjs("document.getElementById('message').textContent")));
      browser.destroy();
      // Another site's page in the same browser: its request with the app's header isn't let through (no CORS)
      const other = new BrowserWindow({ show: false });
      await other.loadURL("data:text/html,<title>another site</title>");
      const foreign = await other.webContents.executeJavaScript(`fetch("http://127.0.0.1:${aPort}/api/node", { headers: { "X-HT-Cluster": "1" } }).then((r) => "answered " + r.status, (e) => "refused: " + e.message)`, true);
      check("Another site's page can't use the service", /^refused/.test(foreign), foreign);
      other.destroy();

      // On hand-tracker.com (the user, 2026-11-27: "can you add integrations to the website for cluster and cluster call?"):
      // alpha's Use from hand-tracker.com on, the site's Cluster page lists alpha and beta through it, and a setting
      // changed on beta from there is made on beta.
      if (!webCert) check("Cluster on hand-tracker.com (skipped: no openssl here to make a test certificate)", true);
      else {
        await ask(aPort, "POST", "/api/settings", { module: "web", on: true });
        const link = await until(async () => {
          const m = (await ask(aPort, "GET", "/api/node")).modules.find((x) => x.name === "web");
          return m && m.status && m.status.link ? m.status.link.url : null;
        }, 20000);
        check("Use from hand-tracker.com, switched on for alpha: its HTTPS address and the link to open there", link === `https://hand-tracker.com/cluster.html#via=127.0.0.1:${webPort}`, link);
        const FILES = ["cluster.html", "cluster.js", "video-formats.js", "sentry-models.js", "models/kinds.js", "favicon.png", "apple-touch-icon.png", "theme.css", "appearance.js"];
        const site = http.createServer((req, res) => {
          const file = new URL(req.url, "http://site").pathname.slice(1) || "cluster.html";
          if (!FILES.includes(file)) {
            res.writeHead(404);
            return res.end();
          }
          let data = fs.readFileSync(path.join(__dirname, "..", file));
          // (the page's own rule lets it reach your devices' names on Tailscale; here, alpha's stand-in address)
          if (file.endsWith(".html")) data = Buffer.from(data.toString("utf8").replace("https://*.ts.net:47835", `https://127.0.0.1:${webPort}`));
          res.writeHead(200, { "Content-Type": file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "image/png" });
          res.end(data);
        });
        await new Promise((r) => site.listen(sitePort, "127.0.0.1", r));
        const { session } = require("electron");
        const ses = session.fromPartition("cluster-website");
        ses.setCertificateVerifyProc((req, cb) => cb(req.hostname === "127.0.0.1" ? 0 : -3)); // (the made-up certificate, as Tailscale's would be trusted)
        const sitePage = new BrowserWindow({ show: false, width: 1000, height: 900, webPreferences: { partition: "cluster-website" } });
        await sitePage.loadURL(`http://127.0.0.1:${sitePort}/cluster.html#via=127.0.0.1:${webPort}`);
        const sjs = (code) => sitePage.webContents.executeJavaScript(code, true);
        const siteText = () => sjs("document.getElementById('pis').innerText");
        const listedThere = await until(async () => {
          const t = await siteText();
          return /alpha/.test(t) && /beta/.test(t) && (t.match(/CPU/g) || []).length >= 2 && t;
        }, 30000);
        check("The Cluster page on hand-tracker.com lists alpha and beta through alpha's HTTPS address", !!listedThere, await siteText());
        const sLink = await sjs("(() => { const l = document.getElementById('handTrackerLink'); return !!l && !l.hidden && l.getAttribute('href') + ' ' + l.target; })()");
        check("...with Hand Tracker ↗ at the top, opening the site's Hand Tracker page", sLink === "index.html _blank", sLink);
        await sjs(`${card("beta")}.querySelector('.top button').click(); null`);
        await until(() => sjs(`!!${card("beta")}.querySelector('.settings')`));
        await sjs(`(() => { const s = [...${card("beta")}.querySelectorAll('.settings label')].find((l) => l.textContent.startsWith('Speed')).querySelector('select'); s.value = 'slow'; s.dispatchEvent(new Event('change')); })(); null`);
        const madeThere = await until(async () => (await speed(bPort)) === "slow");
        check("...a setting changed there on beta is made on beta (passed on by alpha)", !!madeThere, await speed(bPort));
        sitePage.destroy();
        site.close();
      }
    } finally {
      for (const p of pair) p.kill();
    }

    // A phone of the cluster (the Cluster app's own member service, simulated): it gives the Pi its key, and the app
    // reaches it through the Pi (only the Pis have its key), listed with the Pis with its own health
    const phoneService = spawn(py[0], [...py[1], path.join(nodeDir, "ht_cluster.py"), "--simulate", "--port", String(phonePort)], {
      env: { ...process.env, HT_CLUSTER_PLATFORM: "android", HT_CLUSTER_NAME: "OnePlus", HT_CLUSTER_SEEDS: `127.0.0.1:${port}`, HT_CLUSTER_PHONE_SIM: "64,charging",
        HT_CLUSTER_STATE: path.join(tmp, "state-phone"), HT_CLUSTER_JOBS_DIR: path.join(tmp, "jobs-phone"), HT_CLUSTER_SIM_FAST: "1", PYTHONDONTWRITEBYTECODE: "1" },
      stdio: "ignore",
    });
    try {
      await js("document.getElementById('tabPis').click(); null");
      const shown = await until(async () => {
        const t = await text();
        return t.includes("OnePlus") && t.includes("Charging (battery 64%)") && t;
      }, 100000); // (its address was asked before it started: not again for a minute, cluster.js's NOT_ONE_MS)
      check("A phone of the cluster is listed with the Pis (reached through the Pi, which has its key), with its own health", !!shown, await text());
    } finally {
      phoneService.kill();
    }

    // The Pi goes away
    service.kill();
    await js("document.getElementById('tabPis').click(); null");
    const away = await until(async () => {
      const t = await text();
      return /isn't answering|Away/.test(t) && t.includes("Forget") && t;
    }, 30000);
    check("A Pi that stops answering is faded, with Forget", !!away, await text());
    code = results.every(Boolean) ? 0 : 1;
  } catch (err) {
    console.error(err);
    check("No errors", false, err.message);
  } finally {
    if (service) service.kill();
    try {
      process.kill(Number(fs.readFileSync(path.join(tmp, "state", "tr-running"), "utf8")), "SIGKILL"); // (the stand-in Transmission)
    } catch {}
    console.log(`${results.filter(Boolean).length}/${results.length} checks passed.`);
    try {
      fs.rmSync(path.join(tmp, "node"), { recursive: true, force: true });
      fs.rmSync(path.join(tmp, "state"), { recursive: true, force: true });
    } catch {} // (the app's own folder is still in use until it has quit)
    app.exit(code);
  }
});
