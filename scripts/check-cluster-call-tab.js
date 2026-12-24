/**
 * check-cluster-call-tab.js — Cluster Call inside the other apps on one computer, each its own app (an Electron process
 * of its own), sharing the computer's calls: Hand Tracker (this one: its Cluster Call ↗ and Cluster ↗ at the top, its
 * Cluster Call window), Cluster (its Call tab) and Cluster Call itself, on the simulated device "Desk", with "Pi" (served
 * here) to call it:  npm run check:cluster-call-tab
 * Checked: Hand Tracker's links at the top and what they open (its Cluster Call window, made hidden as it starts; Cluster
 * in a window of its own, without a Call tab of its own); a call to Desk rings in the app that should have it (the user,
 * 2026-11-29: "Whichever is open", several open: "Cluster Call, Cluster, Hand Tracker"), the others' pages pointing to
 * it ("Point to Cluster Call", with Open bringing it up); a window hidden or an app quitting: the next one takes the calls;
 * Cluster's Call tab shown by a call ringing in it.
 * (Helper mode, the other two apps: electron scripts/check-cluster-call-tab.js --tab-helper --kind=<app> --control=<port>.)
 */
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const DESK = 47981, PI = 47982;
const HELPER = process.argv.includes("--tab-helper");
const argOf = (n) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : null;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await sleep(200);
  }
  return null;
}

app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), `call-tab-${HELPER ? argOf("kind") : "full"}-`)));
// (no real Kinect or PlayStation camera is looked for, even one plugged into the computer this runs on)
Object.assign(process.env, { HAND_TRACKER_KINECT_NONE: "1", HAND_TRACKER_PS4CAM_NONE: "1" });
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
const fakeCamera = require("./fake-camera.js").fakeCameraFile();
if (fakeCamera) app.commandLine.appendSwitch("use-file-for-fake-video-capture", fakeCamera);

if (HELPER) {
  // Cluster Call or Cluster, on Desk too (Pi is the check's), its window there to see as it starts; driven from the check
  // over a port of its own: POST /js { code, frame } (frame: its Call tab's page), /show, /hide, /minimize, /quit, /window.
  const kind = argOf("kind"), control = Number(argOf("control"));
  process.argv.push(`--app=${kind}`);
  process.env.HT_CLUSTER_CALL_SIM = JSON.stringify([{ name: "Desk", port: DESK }, { name: "Pi", port: PI, external: true }]);
  require("../electron/main.js");
  app.whenReady().then(async () => {
    const page = kind === "clustercall" ? "cluster-call.html" : "cluster.html";
    const win = await until(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(page)), 30000);
    http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        const send = (v) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(v === undefined ? null : v));
        };
        try {
          const q = body ? JSON.parse(body) : {};
          if (req.url === "/js") {
            const frame = q.frame ? win.webContents.mainFrame.framesInSubtree.find((f) => f !== win.webContents.mainFrame && f.url.includes("cluster-call.html")) : null;
            if (q.frame && !frame) return send({ error: "no frame" });
            return send({ value: await (frame || win.webContents).executeJavaScript(q.code, true) });
          }
          if (req.url === "/show") win.show();
          if (req.url === "/hide") win.hide();
          if (req.url === "/minimize") win.minimize();
          if (req.url === "/window") return send({ visible: win.isVisible(), minimized: win.isMinimized() });
          if (req.url === "/quit") {
            send({ ok: true });
            return setTimeout(() => app.quit(), 100);
          }
          send({ ok: true });
        } catch (e) {
          send({ error: String(e && e.message) });
        }
      });
    }).listen(control, "127.0.0.1", () => console.log("HELPER READY"));
  });
} else {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(!!ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 2000)})`}`);
  };
  // (the apps' talk about who takes Desk's calls: ports and a key of the check's own, never the installed apps')
  const hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "call-tab-host-"));
  process.env.HT_CALL_HOST = JSON.stringify({ ports: { clustercall: 47983, cluster: 47984, full: 47985 }, keyFile: path.join(hostDir, "key"), dir: hostDir });
  process.argv.push("--app=full");
  process.env.HT_CLUSTER_CALL_SIM = JSON.stringify([{ name: "Desk", port: DESK }, { name: "Pi", port: PI }]);
  require("../electron/main.js");

  const helpers = [];
  function helper(kind, control) {
    const child = spawn(process.execPath, [__filename, "--tab-helper", `--kind=${kind}`, `--control=${control}`], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    helpers.push(child);
    let out = "";
    const ready = new Promise((resolve) => {
      child.stdout.on("data", (d) => {
        out += d;
        if (out.includes("HELPER READY")) resolve(true);
      });
      child.on("exit", () => resolve(false));
      setTimeout(() => resolve(false), 40000);
    });
    child.stderr.on("data", () => {});
    const ask = (where, body) => new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify(body || {}));
      const q = http.request({ host: "127.0.0.1", port: control, path: where, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": data.length } }, (r) => {
        let t = "";
        r.on("data", (c) => (t += c));
        r.on("end", () => {
          try {
            resolve(JSON.parse(t));
          } catch {
            resolve(null);
          }
        });
      });
      q.on("error", () => resolve(null));
      q.end(data);
    });
    const js = async (code, frame = false) => {
      const r = await ask("/js", { code, frame });
      return r && "value" in r ? r.value : undefined;
    };
    return { child, ready, ask, js, gone: new Promise((r) => child.on("exit", r)) };
  }

  app.whenReady().then(async () => {
    let code = 1;
    try {
      const preload = path.join(ROOT, "electron", "preload.js");
      const main = await until(() => BrowserWindow.getAllWindows().find((w) => /\/index\.html/.test(w.webContents.getURL())), 30000);
      await until(() => main && !main.webContents.isLoading(), 30000);
      const H = (c) => main.webContents.executeJavaScript(c, true);
      const links = await until(() => H(`(() => { const a = document.getElementById("clusterCallLink"), b = document.getElementById("clusterLink"), r = document.querySelector('a[href="viewer.html"]');
        return a && b && r ? { callLink: a.hidden ? null : a.textContent.trim(), clusterLink: b.hidden ? null : b.textContent.trim(), beside: (() => { let e = r.nextElementSibling; while (e && e !== a && e.matches("a.header-link")) e = e.nextElementSibling; return e === a; })() } : null; })()`)); // (only other apps' links between them)
      check("Hand Tracker's page has Cluster Call ↗ and Cluster ↗ at the top, beside Recording Converter ↗",
        links && links.callLink === "Cluster Call ↗" && links.clusterLink === "Cluster ↗" && links.beside, links);

      const callWin = await until(() => BrowserWindow.getAllWindows().find((w) => /\/cluster-call\.html(\?|$)/.test(w.webContents.getURL()) && !/device=1/.test(w.webContents.getURL())), 15000);
      check("...its Cluster Call window is made as it starts, hidden (a call rings in it)", !!callWin && !callWin.isVisible(), callWin && callWin.webContents.getURL());
      const C = (c) => callWin.webContents.executeJavaScript(c, true);
      const pi = new BrowserWindow({ show: false, width: 1000, height: 760, webPreferences: { preload, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
      await pi.loadURL("app://hand-tracker/cluster-call.html?device=1");
      const P = (c) => pi.webContents.executeJavaScript(c, true);
      const state = (f) => f("window.__clusterCall ? window.__clusterCall.state() : null");
      const callButton = (f, name) => f(`(() => { const li = [...document.querySelectorAll("#devices li")].find((l) => l.querySelector(".name").textContent === ${JSON.stringify(name)}); const b = li && li.querySelector("button"); if (!b || b.disabled) return false; b.click(); return true; })()`);
      const elsewhere = (f) => f(`(() => { const e = document.getElementById("elsewhere"); return e && !e.hidden ? document.getElementById("elsewhereText").textContent : ""; })()`);

      await H('document.getElementById("clusterCallLink").click(); true');
      const shown = await until(() => callWin.isVisible(), 8000);
      const listed = await until(async () => ((await state(C)) || { devices: [] }).devices.some((d) => d.name === "Pi" && d.online), 20000);
      check("Cluster Call ↗ brings Hand Tracker's Cluster Call window up: it lists Pi, ready for calls", shown && listed, { shown, st: await state(C) });

      // A call to Desk with only Hand Tracker open: it rings there.
      const ringsIn = async (f) => ((await state(f)) || {}).mode === "ringing";
      const callDesk = async () => until(() => callButton(P, "Desk"), 15000);
      const declineIn = (f) => f('document.getElementById("decline").click(); true');
      await callDesk();
      const htRang = await until(() => ringsIn(C), 10000);
      check("Pi calls Desk with only Hand Tracker open: it rings in Hand Tracker's Cluster Call window", htRang, { ht: await state(C), pi: await state(P) });
      await declineIn(C);
      await until(async () => ((await state(P)) || {}).mode === "idle" && ((await state(C)) || {}).mode === "idle", 10000);

      await H('document.getElementById("clusterLink").click(); true');
      const clusterWin = await until(() => BrowserWindow.getAllWindows().find((w) => /\/cluster\.html\?in=hand-tracker/.test(w.webContents.getURL())), 10000);
      await until(() => clusterWin && !clusterWin.webContents.isLoading(), 15000);
      const clusterTabs = clusterWin && (await clusterWin.webContents.executeJavaScript(`({ call: !document.getElementById("tabCall").hidden, devices: !!document.getElementById("tabPis") })`, true));
      check("Cluster ↗ opens Cluster in a window of its own, without a Call tab of its own (Hand Tracker has its window)", clusterTabs && clusterTabs.devices && !clusterTabs.call, clusterTabs);
      if (clusterWin) clusterWin.close();

      // Cluster Call opened too: it has the calls (before Hand Tracker); Hand Tracker's page points to it.
      const cc = helper("clustercall", 47986);
      check("Cluster Call starts beside it (an app of its own)", await cc.ready);
      const htPoints = await until(async () => /^Cluster Call is open on this computer, so calls ring there/.test(await elsewhere(C)), 20000);
      check("...Hand Tracker's Cluster Call window then says Cluster Call is open on this computer, so calls ring there", htPoints, await elsewhere(C));
      const ccListed = await until(async () => ((await cc.js("window.__clusterCall.state()")) || { devices: [] }).devices.some((d) => d.name === "Pi" && d.online), 20000);
      await callDesk();
      const ccRang = await until(async () => ((await cc.js("window.__clusterCall.state()")) || {}).mode === "ringing", 10000);
      const htQuiet = !(await ringsIn(C));
      check("Pi calls Desk: it rings in Cluster Call, not in Hand Tracker", ccListed && ccRang && htQuiet, { ccListed, ccRang, htQuiet });
      await cc.js('document.getElementById("decline").click(); true');
      await until(async () => ((await state(P)) || {}).mode === "idle", 10000);

      // Cluster Call's window closed (in the background): Hand Tracker's open, so it takes them back.
      await cc.ask("/hide");
      const back = await until(async () => !(await elsewhere(C)) && ((await state(C)) || { devices: [] }).devices.some((d) => d.name === "Pi" && d.online), 20000);
      await callDesk();
      const htAgain = back && (await until(() => ringsIn(C), 10000));
      check("Cluster Call's window closed (it goes on in the background): Hand Tracker's open, so a call rings there again", htAgain, { back, ht: await state(C) });
      await declineIn(C);
      await until(async () => ((await state(P)) || {}).mode === "idle", 10000);

      // Cluster opened: it has the calls (Cluster Call in the background, Hand Tracker after Cluster); its Call tab rings.
      const cl = helper("cluster", 47987);
      check("Cluster starts beside them", await cl.ready);
      const tab = await until(() => cl.js(`(() => { const t = document.getElementById("tabCall"); return t && !t.hidden; })()`), 15000);
      const htPointsCluster = await until(async () => /^Cluster is open on this computer/.test(await elsewhere(C)), 20000);
      check("...Cluster has a Call tab, and Hand Tracker's window says Cluster is open, so calls ring there", tab && htPointsCluster, { tab, htSays: await elsewhere(C) });
      await until(async () => ((await cl.js("window.__clusterCall.state()", true)) || { devices: [] }).devices.some((d) => d.name === "Pi" && d.online), 20000);
      await callDesk();
      const clRang = await until(async () => ((await cl.js("window.__clusterCall.state()", true)) || {}).mode === "ringing", 10000);
      const tabShown = await cl.js(`document.getElementById("tabCall").getAttribute("aria-selected") === "true" && !document.getElementById("call").hidden`);
      check("Pi calls Desk: it rings in Cluster's Call tab, which is shown for it", clRang && tabShown && !(await ringsIn(C)), { clRang, tabShown });
      await cl.js('document.getElementById("decline").click(); true', true);
      await until(async () => ((await state(P)) || {}).mode === "idle", 10000);

      // Cluster Call opened again: it has them; Cluster's tab points to it, and its Open brings Cluster Call up.
      await cc.ask("/show");
      const clPoints = await until(async () => /^Cluster Call is open on this computer/.test((await cl.js(`(() => { const e = document.getElementById("elsewhere"); return e && !e.hidden ? document.getElementById("elsewhereText").textContent : ""; })()`, true)) || ""), 20000);
      check("Cluster Call opened again: Cluster's Call tab says calls ring in Cluster Call", clPoints);
      // (minimized, Cluster Call is still open, so it keeps the calls: Open brings it back up)
      await cc.ask("/minimize");
      await until(async () => (await cc.ask("/window")).minimized, 5000);
      await sleep(1500);
      const stillPoints = /^Cluster Call is open/.test((await cl.js(`document.getElementById("elsewhereText").textContent`, true)) || "");
      await cl.js('document.getElementById("elsewhereOpen").click(); true', true);
      const broughtUp = await until(async () => {
        const w = await cc.ask("/window");
        return w && w.visible && !w.minimized;
      }, 8000);
      check("...Cluster Call minimized still has them, and the tab's Open brings its window back up", stillPoints && broughtUp, { stillPoints, window: await cc.ask("/window") });

      // Cluster Call quits: Cluster (open) takes them; Cluster quits too: Hand Tracker.
      await cc.ask("/quit");
      await Promise.race([cc.gone, sleep(15000)]);
      const clTook = await until(async () => !((await cl.js(`(() => { const e = document.getElementById("elsewhere"); return e && !e.hidden; })()`, true))) && /^Cluster is open/.test(await elsewhere(C)), 20000);
      check("Cluster Call quits: Cluster (open) has the calls at once", clTook, { htSays: await elsewhere(C) });
      // (its Call tab's page started again as the calls came back: a call still reaches it)
      await until(async () => ((await cl.js("window.__clusterCall.state()", true)) || { devices: [] }).devices.some((d) => d.name === "Pi" && d.online), 20000);
      await callDesk();
      const clAgain = await until(async () => ((await cl.js("window.__clusterCall.state()", true)) || {}).mode === "ringing", 10000);
      check("...a call then rings in Cluster's Call tab again (its page started afresh as the calls came back)", clAgain, await cl.js("window.__clusterCall.state()", true));
      if (clAgain) await cl.js('document.getElementById("decline").click(); true', true);
      await until(async () => ((await state(P)) || {}).mode === "idle", 10000);
      await cl.ask("/quit");
      await Promise.race([cl.gone, sleep(15000)]);
      const htTook = await until(async () => !(await elsewhere(C)), 20000);
      await callDesk();
      const htLast = htTook && (await until(() => ringsIn(C), 10000));
      check("Cluster quits too: Hand Tracker has them again, and a call rings there", htLast, { htSays: await elsewhere(C), ht: await state(C) });
      await declineIn(C);

      const passed = results.filter(Boolean).length;
      console.log(`\n${passed}/${results.length} checks passed.`);
      code = passed === results.length ? 0 : 1;
    } catch (e) {
      console.error(e);
    }
    for (const h of helpers) {
      try {
        h.child.kill();
      } catch {}
    }
    app.exit(code);
  });
}
