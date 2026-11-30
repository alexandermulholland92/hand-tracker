/**
 * cluster-call-page.js — Cluster Call's page (cluster-call.html): your own devices on Tailscale, and calls between them.
 * A call's pictures and sound go straight between the two apps (WebRTC, over Tailscale: no server in between,
 * nothing looked up outside); its offer, answer and hang up go through each app's own service
 * (electron/cluster-call.js), as "signals".
 *
 *   calling: offer (this app's description, every address it can be reached at in it) -> the other app rings ->
 *            answer (its description) | decline | busy (already in a call); cancel (given up before an answer);
 *   in a call: hangup; state (muted, camera off), also over the call's own data channel.
 *   outside Tailscale, also: accept (answered, said at once, before this side's description is ready: the caller stops
 *   ringing and waits for it, its addresses from Cloudflare taking a few seconds to gather).
 *
 * Only a device that answers rings out (45 s); a call that isn't answered in that time is given up.
 *
 * On hand-tracker.com (the user, 2026-11-27: "can you add integrations to the website for cluster and cluster call?"):
 * the page goes through one of your devices with Use from hand-tracker.com on (electron/cluster-call.js: its own HTTPS
 * address on Tailscale), which lists your devices for it, passes its signals on, and keeps the ones for it until it
 * asks (webHost below). Which device: the link that switch shows (#via=<its address>), remembered; or typed in. It
 * rings only while it's open. A browser page is called through the device it's on: its device list entry names it
 * (to), and so does each signal to it.
 *
 * Outside Tailscale (the user, 2026-11-29: "Can you make cluster call work with a device outside the tailscale
 * network?"; cluster-call-outside.js, cloudflare/call/home.js): through the meeting point on hand-tracker.com —
 *   guests: someone you invited with a link (kept until you remove it) calls you from any browser or their own Cluster
 *     Call: a "knock", which rings each of your devices with Ring for guests on; the first to answer sends the call
 *     (its offer), the others stop ringing. You can call a guest while their link page (or app) is open.
 *   your own devices without Tailscale: paired once with a pairing link, then they call and are called as any other.
 *   (people with Tailscale of their own: calls straight over Tailscale, to the devices you share with them.)
 * Each outside call's addresses include Cloudflare's relay (its TURN credentials asked for that call), and a call to a
 * guest leaves this device's own network addresses out of what it sends.
 * window.__clusterCall: what the checks look at.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const device = Number(params.get("device")) || 0; // (which simulated device this page is, in the checks)
  // Cluster's Call tab (the user, 2026-11-29: "put a call tab in cluster", all of Cluster Call in it): this page in a
  // frame of Cluster's own page, using that app's bridge (a frame has none of its own) and telling Cluster's page when a
  // call rings, so it shows the tab.
  const up = (() => {
    try {
      return window.parent !== window && window.parent.location.origin === location.origin ? window.parent : null;
    } catch {
      return null;
    }
  })();
  const inCluster = params.get("in") === "cluster" && !!up;
  if (inCluster) document.documentElement.classList.add("embedded");
  // (Hand Tracker's own Cluster Call page on a phone, opened at the top of its page in place of it: a way back, as the
  // Recording Converter has)
  if (params.get("in") === "hand-tracker" && window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    const back = document.createElement("a");
    back.href = "index.html";
    back.textContent = "← Back to tracker";
    back.className = "back-link";
    document.querySelector("header").before(back);
  }
  const desktop = (window.desktop && window.desktop.call) || (inCluster && up.desktop && up.desktop.call) || null;
  // (on a phone: the app's own plugin, ClusterCallPlugin.java; an iPhone's, ClusterCallPlugin.swift)
  const cap = (inCluster && up.Capacitor) || window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const phone = !desktop && native && cap.Plugins && cap.Plugins.ClusterCall;
  const platform = native && cap.getPlatform ? cap.getPlatform() : "";
  const OUT = window.ClusterCallOutside || null;
  // (on hand-tracker.com: through one of your devices; none known yet, its address asked for: askForDevice())
  const VIA_KEY = "clusterCall.via";
  const onWebsite = !desktop && !native && /^https?:$/.test(location.protocol);
  // (an invite link or a pairing link opened: the page is a guest's, or pairs this browser; its secret out of the
  // address bar at once, kept in this browser instead)
  const openedLink = OUT ? OUT.parse(location.hash) : null;
  function viaDevice() {
    let via = "";
    const m = /(?:^#|&)via=([^&]+)/.exec(location.hash);
    try {
      via = m ? decodeURIComponent(m[1]) : localStorage.getItem(VIA_KEY) || "";
    } catch {}
    via = via.trim().replace(/^https:\/\//i, "").replace(/\/+$/, "");
    if (!/^[A-Za-z0-9.-]{1,200}(:\d{1,5})?$/.test(via)) return "";
    if (!/:\d+$/.test(via)) via += ":47865"; // (typed without its port)
    try {
      localStorage.setItem(VIA_KEY, via);
    } catch {}
    return via;
  }
  const via = onWebsite && !openedLink ? viaDevice() : "";
  // (the website with no device of yours to go through: only calls through hand-tracker.com, as a guest or a device paired)
  const outsideOnly = onWebsite && !via && !!OUT;
  const host = desktop
    ? {
        hello: () => desktop.hello(device),
        devices: () => desktop.devices(device),
        send: (address, signal) => desktop.send(device, address, signal),
        settings: (change) => desktop.settings(change),
        onSignal: (cb) => desktop.onSignal(cb),
        onShown: (cb) => desktop.onShown(cb),
        rig: (what) => (desktop.rig ? desktop.rig(device, what) : null),
        pull: (address, call, after) => (desktop.pull ? desktop.pull(device, address, call, after) : null),
        // (its app keeps this computer's calls while one goes on here: Cluster Call and Cluster both on it)
        inCall: (on) => (desktop.inCall ? desktop.inCall(device, on) : null),
        onHost: (cb) => (desktop.onHost ? desktop.onHost(cb) : null),
        showOther: () => (desktop.showOther ? desktop.showOther() : null),
      }
    : phone
      ? {
          hello: () => phone.hello(),
          devices: async () => ((await phone.devices()) || {}).devices || [],
          send: (address, signal) => phone.send({ address, signal }),
          settings: (change) => phone.settings(change || {}),
          onSignal: (cb) => phone.addListener("signal", cb),
          onShown: (cb) => phone.addListener("shown", (e) => cb(!!(e && e.on))),
          rig: async () => null, // (no Hand Tracker cameras on a phone)
          inCall: (on) => phone.inCall({ on }),
          pull: (address, call, after) => phone.pull({ address, call, after }),
          homeAsk: (address) => phone.home({ address }),
          homeTell: (address, home) => phone.home({ address, home }),
          // (Android: Cluster Call's own app, Cluster and Hand Tracker on one phone, one of them taking its calls)
          onHost: (cb) => phone.addListener("host", cb),
          showOther: () => (platform === "android" ? phone.showOther() : null),
        }
      : via
        ? webHost(`https://${via}`)
        : outsideOnly
          ? outsideOnlyHost()
          : null;

  // The page on hand-tracker.com, through that device: its id (kept in this browser), its signals picked up as they come.
  function webHost(base) {
    let id = "";
    try {
      id = localStorage.getItem("clusterCall.client") || "";
    } catch {}
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
      try {
        localStorage.setItem("clusterCall.client", id);
      } catch {}
    }
    const ask = async (method, path, body) => {
      const r = await fetch(`${base}${path}${path.includes("?") ? "&" : "?"}client=${id}`, {
        method, cache: "no-store", credentials: "omit",
        headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `It answered ${r.status}.`);
      return j;
    };
    const listeners = [];
    let seq = 0, polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      for (;;) {
        try {
          const r = await ask("GET", `/vc/web/inbox?after=${seq}`);
          seq = Number(r.seq) || seq;
          for (const sig of r.signals || []) for (const cb of listeners) cb(sig);
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
          await ask("GET", "/vc/web/hello").catch(() => {}); // (the device started again, say: hello again)
        }
      }
    }
    return {
      web: true,
      base,
      hello: async () => {
        const h = await ask("GET", "/vc/web/hello");
        poll();
        return { me: h.me, home: h.home, settings: { canRingWhenClosed: false }, shown: !document.hidden };
      },
      devices: async () => (await ask("GET", "/vc/web/devices")).devices || [],
      send: (address, signal) => ask("POST", "/vc/web/send", { address, signal }).catch((e) => ({ ok: false, error: e.message })),
      settings: async () => ({ canRingWhenClosed: false }),
      onSignal: (cb) => listeners.push(cb),
      onShown: (cb) => document.addEventListener("visibilitychange", () => cb(!document.hidden)),
      rig: async () => null,
    };
  }

  // The website with none of your Tailscale devices to go through: calls through hand-tracker.com only (outside, below).
  function outsideOnlyHost() {
    return {
      outsideOnly: true,
      hello: async () => ({ me: null, settings: { canRingWhenClosed: false }, shown: !document.hidden }),
      devices: async () => [],
      send: async () => ({ ok: false, error: "That device can't be reached from here." }),
      settings: async () => ({ canRingWhenClosed: false }),
      onSignal: () => {},
      onShown: (cb) => document.addEventListener("visibilitychange", () => cb(!document.hidden)),
      rig: async () => null,
    };
  }

  let shown = false; // (the window in view: told by the app; until then, a camera stays closed)
  // (in Cluster: whether its Call tab is the one showing, told by its page; a camera opens only while it is)
  let tabShown = !inCluster;
  let reloadWhenIdle = false; // (this app's calls taken by the other app, or given back: started again once idle)
  function toCluster() {
    if (!inCluster) return;
    try {
      up.postMessage({ clusterCall: "mode", mode: state.mode }, "*");
    } catch {}
  }
  if (inCluster) {
    window.addEventListener("message", (e) => {
      if (e.source !== up || !e.data || typeof e.data !== "object" || !("clusterCallTab" in e.data)) return;
      tabShown = !!e.data.clusterCallTab;
      if (state.mode === "idle") showPreview();
    });
  }
  const RING_MS = Number(params.get("ringMs")) || 45000;
  const NAMES = { windows: "Windows", linux: "Linux", macos: "Mac", android: "Android", ios: "iPhone", win32: "Windows", darwin: "Mac", guest: "Guest" };

  let me = null;
  let list = [];
  let state = { mode: "idle" }; // idle | calling | ringing | in-call
  let call = null; // { id, peer: { address, name, to?, outside?, pull? }, pc, dc, offer?, timer, started, remoteState, knock? }
  let local = null; // this app's camera and microphone while in a call (or showing its preview)
  let muted = false, cameraOff = false;

  const note = (text, err = false) => {
    $("note").textContent = text || "";
    $("note").className = "note" + (err ? " err" : "");
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

  // ---------- Outside Tailscale: the meeting point on hand-tracker.com (cluster-call-outside.js) ----------
  // A computer's app and an Android phone's keep their connections themselves (electron/cluster-call.js,
  // ClusterCallService.java), so a guest's call rings with the window closed; an iPhone's (which rings only while open)
  // and the website's are this page's own (a Manager here, what it keeps in this browser's storage).
  let outside = null;
  let outsideStatus = null;
  const outsideListeners = [];
  const isOutside = (address) => /^o:/.test(String(address || ""));
  function meetUrl() {
    const m = params.get("meet");
    if (m && /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^wss?:\/\//.test(m)) return m; // (the checks' stand-in)
    if (onWebsite && location.protocol === "https:") return `wss://${location.host}/call/ws`; // (a preview of the site has its own)
    return OUT ? OUT.URL_DEFAULT : "";
  }
  function nativeOutside(api) {
    const o = {
      native: true,
      status: () => outsideStatus,
      do: (action, args) => api.call(action, args || {}),
      // (a phone's plugin answers with an object: the servers in it)
      ice: async (address, callId) => {
        const r = await api.call("ice", { address, call: callId });
        return Array.isArray(r) ? r : r && Array.isArray(r.servers) ? r.servers : [];
      },
      onChange: (cb) => outsideListeners.push(cb),
    };
    api.onChange((st) => {
      outsideStatus = st;
      for (const cb of outsideListeners) cb(st);
    });
    return o;
  }
  function pageOutside() {
    const KEY = `clusterCall.outside${device ? `.${device}` : ""}`;
    const store = {
      get: () => {
        try {
          return JSON.parse(localStorage.getItem(KEY) || "null") || {};
        } catch {
          return {};
        }
      },
      set: (s) => {
        try {
          localStorage.setItem(KEY, JSON.stringify(s));
        } catch {}
      },
    };
    const mgr = new OUT.Manager({
      url: meetUrl(),
      store,
      me: () => ({ name: (me && me.name) || browserName(), os: platform || "web" }),
      onSignal: (s) => onSignal(s).catch(() => {}),
      onChange: (st) => {
        outsideStatus = st;
        for (const cb of outsideListeners) cb(st);
      },
    });
    return {
      native: false,
      mgr,
      start: () => mgr.start(),
      status: () => outsideStatus || mgr.status(),
      do: (action, args) => (action === "setup" ? pageSetup(mgr) : action === "status" ? Promise.resolve(mgr.status()) : mgr.do(action, args || {})),
      ice: (address, callId) => mgr.ice(address, callId),
      send: (address, signal) => mgr.send(address, signal),
      onChange: (cb) => outsideListeners.push(cb),
    };
  }
  // An iPhone, one of your devices on Tailscale, setting up calls from outside: your home from one of your computers (or
  // told by one already: hello's outside.home), or a new one, told to your computers.
  async function pageSetup(mgr) {
    const st = mgr.status();
    if (st.mode === "member") return { ok: true };
    if (!host.homeAsk) return { error: "Not here." };
    const computers = list.filter((d) => d.app && d.online && !d.to && !d.outside && !/^(android|ios|web)$/i.test(String(d.os)));
    for (const d of computers) {
      const r = await host.homeAsk(d.address).catch(() => null);
      if (r && r.home && r.home.id && r.home.key) return mgr.do("home", { id: r.home.id, key: r.home.key });
    }
    const made = OUT.newHome();
    await mgr.do("home", { ...made, create: true });
    for (const d of computers) await host.homeTell(d.address, made).catch(() => null);
    return { ok: true };
  }
  function browserName() {
    const ua = navigator.userAgent || "";
    const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
    const o = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone" : /Mac OS X/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "";
    return o ? `${b} on ${o}` : b;
  }
  // (a signal to an outside device: through the app's own connection, or this page's)
  const sendOut = (address, signal) => (outside && !outside.native ? outside.send(address, signal) : host.send(address, signal));

  // ---------- Camera and microphone ----------
  const chosen = { camera: localStorage.getItem("vc.camera") || "", mic: localStorage.getItem("vc.mic") || "" };

  // The cameras and microphones here. A camera just let go of can be missing from the list for a moment: a look that
  // finds none is tried again, and until one is plugged in or out (changed) the cameras last listed are kept.
  let lastWebcams = [], lastMics = [];
  async function fillDevices(changed = false) {
    let all = [];
    for (let i = 0; i < 3; i++) {
      try {
        all = await navigator.mediaDevices.enumerateDevices();
      } catch {}
      if (all.some((d) => d.kind === "videoinput")) break;
      await sleep(400);
    }
    let webcams = all.filter((d) => d.kind === "videoinput").map((d, i) => [d.deviceId, d.label || `Camera ${i + 1}`]);
    let mics = all.filter((d) => d.kind === "audioinput" && d.deviceId !== "communications").map((d, i) => [d.deviceId, d.label || `Microphone ${i + 1}`]);
    if (!changed && !webcams.length) webcams = lastWebcams;
    if (!changed && !mics.length) mics = lastMics;
    [lastWebcams, lastMics] = [webcams, mics];
    // (Hand Tracker's cameras on this device too: an OAK, a Kinect, a PS4 camera, as "rig:<its number>")
    let rigCams = [];
    try {
      rigCams = (host && (await host.rig({ do: "list" }))) || [];
    } catch {}
    rigCount = rigCams.length;
    // (Default camera, first: this device's own camera when a call starts, else Hand Tracker's first: see openMedia)
    const cams = [["", "Default camera"], ...webcams, ...rigCams.map((c) => [`rig:${c.index}`, `${c.role || c.name} (Hand Tracker)`])];
    const fill = (sel, items, none, value) => {
      sel.innerHTML = "";
      for (const [v, label] of [...items, ["none", none]]) {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = label;
        sel.appendChild(o);
      }
      sel.value = [...sel.options].some((o) => o.value === value) ? value : sel.options[0] ? sel.options[0].value : "none";
    };
    fill($("camera"), cams, "No camera", chosen.camera);
    fill($("mic"), [["", "Default microphone"], ...mics], "No microphone", chosen.mic);
    fill($("callCamera"), cams, "No camera", $("camera").value);
  }
  let rigCount = 0;

  let rigUsed = false; // (this call started Hand Tracker's cameras: let go of after it)

  // One of Hand Tracker's cameras as a camera of this page's own: its pictures (asked for one after another) drawn
  // into a canvas, whose own video is what the call sends.
  async function rigTrack(index) {
    const r = await host.rig({ do: "start" });
    if (!r || !r.ok) throw new Error((r && r.message) || "Hand Tracker's cameras didn't start.");
    rigUsed = true;
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const g = canvas.getContext("2d");
    g.fillStyle = "#000";
    g.fillRect(0, 0, canvas.width, canvas.height);
    const track = canvas.captureStream(30).getVideoTracks()[0];
    (async () => {
      let after = -1;
      while (track.readyState === "live") {
        let f = null;
        try {
          f = await host.rig({ do: "frame", camera: index, after: after >= 0 ? after : undefined });
        } catch {}
        if (track.readyState !== "live") break;
        if (!f || !f.data) {
          await sleep(150); // (the camera starting, or no newer picture yet)
          continue;
        }
        after = f.seq;
        try {
          const bmp = await createImageBitmap(new Blob([f.data], { type: "image/jpeg" }));
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
            canvas.width = bmp.width;
            canvas.height = bmp.height;
          }
          g.drawImage(bmp, 0, 0);
          bmp.close();
        } catch {}
      }
    })();
    return track;
  }

  async function openMedia({ camera = $("camera").value, mic = $("mic").value, preview = false } = {}) {
    if (/^rig:\d+$/.test(camera)) {
      const video = await rigTrack(Number(camera.slice(4)));
      const sound = mic === "none" ? null : await openMedia({ camera: "none", mic }).catch(() => null);
      return new MediaStream([video, ...(sound ? sound.getAudioTracks() : [])]);
    }
    // Default camera: this device's own (whichever the system gives, however the list looks just now); none here, then
    // Hand Tracker's first (a Pi with only an OAK, say).
    if (camera === "" && rigCount > 0) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
        const sound = mic === "none" ? null : await openMedia({ camera: "none", mic }).catch(() => null);
        return new MediaStream([...s.getVideoTracks(), ...(sound ? sound.getAudioTracks() : [])]);
      } catch (e) {
        if (preview) throw e; // (Hand Tracker's cameras aren't started for a preview)
        return openMedia({ camera: "rig:0", mic });
      }
    }
    const want = {
      video: camera === "none" ? false : { deviceId: camera ? { ideal: camera } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: mic === "none" ? false : { deviceId: mic ? { ideal: mic } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    };
    if (!want.video && !want.audio) return new MediaStream();
    try {
      return await navigator.mediaDevices.getUserMedia(want);
    } catch (first) {
      // (a camera just let go of may need a moment: once more, then the call goes on with sound only; or, the
      // microphone not allowed here, with the picture only)
      await new Promise((r) => setTimeout(r, 600));
      try {
        return await navigator.mediaDevices.getUserMedia(want);
      } catch (e) {
        if (want.video && want.audio) {
          try {
            const s = await navigator.mediaDevices.getUserMedia({ audio: want.audio });
            note(`The camera couldn't be opened (${e.message}): sound only.`, true);
            return s;
          } catch (noSound) {
            const s = await navigator.mediaDevices.getUserMedia({ video: want.video });
            note(`The microphone couldn't be opened (${noSound.message}): the call goes on without your sound.`, true);
            return s;
          }
        }
        throw e;
      }
    }
  }

  // Safari (on a Mac, and every browser on an iPhone, the iPhone's app too) asks the person for the camera and
  // microphone only while a button's being pressed: asked a moment later, after the call's other waits, it turns the
  // request down ("not allowed by the user agent or the platform in the current context": a guest's call from an
  // iPhone, 2026-11-29). There they're asked for at once, as the button's pressed; the preview's camera let go of after.
  const ASK_AT_ONCE = /AppleWebKit/.test(navigator.userAgent) && !/(Chrome|Chromium|Edg|OPR)\//.test(navigator.userAgent);
  function mediaAtOnce() {
    if (!ASK_AT_ONCE) return null;
    const p = openMedia();
    p.catch(() => {});
    return p;
  }
  // (a call given up before its camera and microphone came: let go of once they do)
  const letGo = (early) => early && early.then(stopMedia, () => {});

  function stopMedia(stream) {
    if (stream) for (const t of stream.getTracks()) t.stop();
  }

  // The chosen camera's picture beside your devices: only while the window is in view and no call is going on (a
  // window hidden in the background, waiting for calls, never has a camera open).
  let previewStream = null, previewTurn = 0, previewOpening = Promise.resolve();
  function showPreview() {
    const turn = ++previewTurn;
    stopMedia(previewStream);
    previewStream = null;
    const cam = $("camera").value;
    const rig = /^rig:/.test(cam); // (Hand Tracker's cameras aren't started just for this: in a call only)
    $("previewOff").hidden = cam !== "none" && !rig;
    $("previewOff").textContent = rig ? "Hand Tracker's camera: its picture in a call" : "Camera off";
    if (cam === "none" || rig || state.mode !== "idle" || !shown || !tabShown) {
      $("preview").srcObject = null;
      return previewOpening;
    }
    previewOpening = (async () => {
      try {
        const s = await openMedia({ camera: cam, mic: "none", preview: true });
        // (a call started, or the window hidden, while it opened: let go at once)
        if (turn !== previewTurn || state.mode !== "idle" || !shown || !tabShown) return stopMedia(s);
        previewStream = s;
        $("preview").srcObject = s;
      } catch (e) {
        if (turn !== previewTurn) return;
        $("previewOff").hidden = false;
        $("previewOff").textContent = `No picture: ${e.message}`;
      }
    })();
    return previewOpening;
  }

  // The preview's camera let go of (one still opening waited for first), before a call opens it.
  async function dropPreview() {
    previewTurn++;
    await previewOpening.catch(() => {});
    stopMedia(previewStream);
    previewStream = null;
    $("preview").srcObject = null;
  }

  // ---------- Your devices ----------
  let tailnet = [];
  async function refresh() {
    if (!host) return;
    try {
      tailnet = host.outsideOnly ? [] : await host.devices();
    } catch (e) {
      note(`Your devices couldn't be listed: ${e.message}`, true);
      tailnet = [];
    }
    showDevices();
  }

  // Your devices reached through hand-tracker.com, beside the ones on Tailscale (one of yours on both: listed once).
  function outsideDevices() {
    const st = outside && outside.status();
    if (!st || st.state !== "open" || !(st.mode === "member" || st.mode === "paired")) return [];
    return (st.people || [])
      .filter((p) => p.as !== "guest" && !(st.mode === "member" && p.as === "member"))
      .map((p) => ({ name: p.name, address: p.address, os: p.os, online: true, app: true, outside: p.as }));
  }

  function showDevices() {
    list = [...tailnet, ...outsideDevices()];
    const ul = $("devices");
    ul.innerHTML = "";
    $("devicesBox").hidden = !!host.outsideOnly && !(outsideStatus && outsideStatus.mode === "paired");
    if (!list.length) {
      const li = document.createElement("li");
      li.textContent = outsideStatus && outsideStatus.mode === "paired" ? "None of your other devices is connected just now." : "No other devices on your Tailscale network.";
      ul.appendChild(li);
    }
    for (const d of list) {
      const what = [NAMES[String(d.os).toLowerCase()] || d.os, d.owner ? `${d.owner}'s` : "", d.outside === "paired" ? "without Tailscale" : d.outside === "member" ? "through hand-tracker.com" : "",
        !d.online ? "offline" : d.app ? "ready for calls" : "no Cluster Call there"].filter(Boolean).join(" · ");
      ul.appendChild(row(d.name, what, "Call", !(d.online && d.app) || state.mode !== "idle", () => startCall(d), !(d.online && d.app)));
    }
    renderOutside();
  }

  // A row of a list: its name, a line under it, a button (and more, given).
  function row(name, what, label, disabled, onClick, off = false, extra = []) {
    const li = document.createElement("li");
    li.className = off ? "off" : "";
    const n = document.createElement("span");
    n.className = "name";
    n.textContent = name;
    const w = document.createElement("span");
    w.className = "what";
    w.textContent = what;
    li.append(n, w, ...extra);
    if (label) {
      const btn = document.createElement("button");
      btn.className = "go call";
      btn.textContent = label;
      btn.disabled = disabled;
      btn.addEventListener("click", onClick);
      li.append(btn);
    }
    return li;
  }
  const button = (label, onClick, cls = "") => {
    const b = document.createElement("button");
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener("click", onClick);
    return b;
  };

  // A link to hand on: copied, or shared where the device can (a phone's share sheet).
  async function handOn(link, title) {
    try {
      if (navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent)) {
        await navigator.share({ title, url: link });
        return "Shared.";
      }
    } catch {}
    try {
      await navigator.clipboard.writeText(link);
      return "Copied: send it to them.";
    } catch {
      return "Select the link and copy it.";
    }
  }
  function showLink(box, link, title, lead) {
    box.hidden = false;
    box.replaceChildren();
    const p = document.createElement("div");
    p.textContent = lead;
    const input = Object.assign(document.createElement("input"), { type: "text", value: link, readOnly: true, className: "link" });
    input.addEventListener("focus", () => input.select());
    const said = document.createElement("span");
    said.className = "sub";
    box.append(p, input, button(navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent) ? "Share" : "Copy", async () => (said.textContent = await handOn(link, title))), " ", said);
  }

  // The outside parts of the page: Ring for guests, your invites, your devices without Tailscale, invites you hold.
  function renderOutside() {
    const st = outside && outside.status();
    const box = $("outside");
    if (!st) {
      box.hidden = true;
      $("ringGuestsLabel").hidden = true;
      $("guestOf").hidden = true;
      $("addLink").hidden = !outsideOnly;
      return;
    }
    const yours = st.mode === "member" || st.mode === "paired";
    const onTailscale = !!(me && me.ips && me.ips.length) && !host.web;
    const canHave = yours || (st.mode === "none" && onTailscale);
    box.hidden = !canHave;
    $("ringGuestsLabel").hidden = !canHave;
    $("ringGuests").checked = !!st.ring;
    $("addLink").hidden = false;
    const line = $("outsideNote");
    line.className = "sub" + (st.why || st.error ? " err" : "");
    const ringing = !!st.ring || (st.people || []).some((p) => p.as !== "guest" && p.ring);
    line.textContent = st.why || st.error
      ? `⚠ ${st.why || st.error}`
      : yours && st.state !== "open" ? "Connecting to hand-tracker.com…" : st.mode === "none" ? "Not set up yet: invite someone or pair a device to start."
        : (st.invites || []).length && !ringing ? "None of your devices rings for guests yet: turn on Ring for guests on the ones that should." : "";
    // (your invites: who for, whether their link page is open now)
    const invites = $("invites");
    invites.replaceChildren();
    const guests = (st.people || []).filter((p) => p.as === "guest");
    for (const inv of yours ? st.invites || [] : []) {
      const here = guests.find((g) => g.invite === inv.id);
      const name = here && here.said && here.said !== inv.label ? `${inv.label} (${here.said})` : inv.label;
      const extra = [button("Copy link", async (e) => (e.target.textContent = (await handOn(inv.link, "Cluster Call")).startsWith("Copied") ? "Copied" : "Copy link")),
        button("Remove", () => removeInvite(inv))];
      invites.append(row(name, here ? "their link is open: you can call them" : "invited", here ? "Call" : "", state.mode !== "idle",
        () => here && startCall({ name, address: here.address, outside: "guest", os: "guest" }), !here, extra));
    }
    if (yours && !(st.invites || []).length) invites.append(row("No one invited yet.", "", "", true, null, true));
    // (your devices without Tailscale)
    const paired = $("pairedList");
    paired.replaceChildren();
    const people = st.people || [];
    for (const p of yours ? st.paired || [] : []) {
      const here = people.find((x) => x.as === "paired" && x.id === p.id);
      const mine = st.mode === "paired" && st.me && st.me.id === p.id;
      paired.append(row(mine ? `${p.name} (this device)` : p.name, mine ? "" : here ? "connected" : "not connected", here && !mine ? "Call" : "", state.mode !== "idle",
        () => startCall({ name: p.name, address: here.address, outside: "paired", os: here.os }), !here && !mine,
        [button(mine ? "Leave" : "Remove", () => removePaired(p, mine))]));
    }
    if (yours && !(st.paired || []).length) paired.append(row("None paired yet.", "", "", true, null, true));
    if (st.pairing && st.pairing.expires > Date.now() && $("pairMade").hidden) {
      showLink($("pairMade"), st.pairing.link, "Cluster Call", "Open this link on the device to pair (within 10 minutes, once):");
    }
    // (invites someone gave this device: call them)
    const g = $("guestList");
    g.replaceChildren();
    for (const i of st.guestOf || []) {
      const who = i.from || "them";
      const ready = i.state === "open" && i.available > 0;
      g.append(row(i.from || "An invite", i.why ? `⚠ ${i.why}` : i.state !== "open" ? "connecting…" : ready ? "ready for your call" : "no one's there to answer just now",
        `Call ${who}`, !ready || state.mode !== "idle", () => knockCall(i), !ready, [button("Remove", () => forgetInvite(i))]));
    }
    $("guestOf").hidden = !(st.guestOf || []).length;
    $("guestName").value = document.activeElement === $("guestName") ? $("guestName").value : st.guestName || "";
    $("guestNameLabel").hidden = !(st.guestOf || []).length;
    for (const b of document.querySelectorAll("button.call")) if (state.mode !== "idle") b.disabled = true;
  }

  async function ensureHome() {
    const st = outside.status();
    if (st && (st.mode === "member" || st.mode === "paired")) return true;
    const r = await outside.do("setup");
    if (r && r.error) {
      $("outsideNote").textContent = `⚠ ${r.error}`;
      return false;
    }
    for (let i = 0; i < 40; i++) {
      const s = outside.status();
      if (s && s.state === "open") return true;
      if (s && s.state === "denied") break;
      await sleep(250);
    }
    return !!(outside.status() && outside.status().state === "open");
  }

  async function makeInvite() {
    const label = $("inviteLabel").value.trim();
    if (!label) return $("inviteLabel").focus();
    const from = $("inviteFrom").value.trim();
    try {
      localStorage.setItem("clusterCall.from", from);
    } catch {}
    $("inviteMake").disabled = true;
    try {
      if (!(await ensureHome())) return;
      const r = await outside.do("invite", { label, from });
      if (!r || !r.ok) return void ($("outsideNote").textContent = `⚠ The invite couldn't be made: ${(r && r.error) || "no answer"}`);
      $("inviteForm").hidden = true;
      $("inviteLabel").value = "";
      showLink($("inviteMade"), r.link, "Cluster Call", `${label}'s link: they open it in any browser (or paste it into their Cluster Call) to call you.`);
    } finally {
      $("inviteMake").disabled = false;
    }
  }
  async function removeInvite(inv) {
    if (!confirm(`Remove ${inv.label}'s invite? Their link stops working.`)) return;
    const r = await outside.do("uninvite", { id: inv.id });
    if (r && r.error) $("outsideNote").textContent = `⚠ ${r.error}`;
  }
  async function makePairing() {
    $("pairBtn").disabled = true;
    try {
      if (!(await ensureHome())) return;
      const r = await outside.do("pair-code", {});
      if (!r || !r.ok) return void ($("outsideNote").textContent = `⚠ ${(r && r.error) || "No pairing link came."}`);
      showLink($("pairMade"), r.link, "Cluster Call", "Open this link on the device to pair (within 10 minutes, once):");
    } finally {
      $("pairBtn").disabled = false;
    }
  }
  async function removePaired(p, mine) {
    if (!confirm(mine ? "Leave your devices? This device won't be called or call through hand-tracker.com until it's paired again." : `Remove ${p.name}? It won't be able to call or be called until it's paired again.`)) return;
    const r = await outside.do(mine ? "leave" : "unpair", { id: p.id });
    if (r && r.error) $("outsideNote").textContent = `⚠ ${r.error}`;
  }
  async function forgetInvite(i) {
    if (!confirm(`Remove the invite from ${i.from || "them"}? You can't call them with it any more unless they send it again.`)) return;
    await outside.do("forget-invite", { key: i.key });
  }
  // A link pasted (or opened): an invite to someone's home, or a pairing link for this device.
  async function addLink(text, name) {
    const r = await outside.do("link", { text, name });
    if (!r || !r.ok) {
      $("linkNote").textContent = `⚠ ${(r && r.error) || "No answer."}`;
      return false;
    }
    $("linkText").value = "";
    $("linkNote").textContent = r.kind === "pair" ? "Paired: this device is one of yours now." : "Added: call them from Invites from others.";
    return true;
  }

  // ---------- Tones (made here: no sound files) ----------
  let tone = null;
  function playTone(kind) {
    stopTone();
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
    for (const hz of [440, 480]) {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(gain);
      o.start();
    }
    const level = kind === "ring" ? 0.18 : 0.06;
    const beat = () => {
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(level, t);
      gain.gain.setValueAtTime(0, t + 2);
    };
    beat();
    tone = { ctx, timer: setInterval(beat, 6000) };
  }
  function stopTone() {
    if (!tone) return;
    clearInterval(tone.timer);
    tone.ctx.close().catch(() => {});
    tone = null;
  }

  // ---------- Calls ----------
  function setMode(mode) {
    // (a phone: its screen kept on, and the call over the lock screen, only while it rings or goes on; a computer's app
    // keeps its calls meanwhile)
    if (host && host.inCall && (mode === "idle") !== (state.mode === "idle")) Promise.resolve(host.inCall(mode !== "idle")).catch(() => {});
    state.mode = mode;
    toCluster();
    if (mode === "idle" && reloadWhenIdle) location.reload();
    $("ringing").hidden = mode !== "ringing";
    $("calling").hidden = mode !== "calling";
    $("call").hidden = mode !== "in-call";
    for (const b of document.querySelectorAll("button.call")) b.disabled = mode !== "idle" || b.closest("li").classList.contains("off");
  }

  // Waits until the connection's addresses are all in its description (sent whole: no addresses after it).
  function gathered(pc, ms = 3000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      const done = () => {
        if (pc.iceGatheringState !== "complete") return;
        pc.removeEventListener("icegatheringstatechange", done);
        resolve();
      };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(resolve, ms);
    });
  }

  // A call's addresses: over Tailscale each other's own addresses only; outside, Cloudflare's too (its STUN, and its
  // relay with this call's credentials, from the meeting point).
  async function iceFor(peer, callId) {
    if (!isOutside(peer.address) || !outside) return [];
    try {
      return (await outside.ice(peer.address, callId)) || [];
    } catch {
      return [];
    }
  }
  // (to a guest: this device's own network addresses left out of the description, its public one and the relay's kept;
  // nor said where those came from, nor given as the description's default address)
  function forGuest(sdp) {
    return sdp.split(/\r\n/)
      .filter((l) => !/^a=candidate:.* typ host( |$)/.test(l))
      .map((l) => (/^a=candidate:/.test(l) ? l.replace(/ raddr \S+ rport \d+/, " raddr 0.0.0.0 rport 0") : l))
      .map((l) => (/^c=IN IP4 /.test(l) ? "c=IN IP4 0.0.0.0" : /^c=IN IP6 /.test(l) ? "c=IN IP6 ::" : /^a=rtcp:\d+ IN IP[46] /.test(l) ? "a=rtcp:9 IN IP4 0.0.0.0" : l))
      .join("\r\n");
  }

  function connection(c, servers = []) {
    // (over Tailscale: each other's own addresses, nothing outside; outside Tailscale: the meeting point's too)
    const pc = new RTCPeerConnection({ iceServers: servers });
    pc.ontrack = (e) => {
      const stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
      if ($("remote").srcObject !== stream) $("remote").srcObject = stream;
    };
    pc.onconnectionstatechange = () => {
      if (call !== c) return;
      if (pc.connectionState === "connected") {
        $("callNote").textContent = "";
        if (!c.started) startTimer(c);
      } else if (pc.connectionState === "disconnected") $("callNote").textContent = "The connection is struggling…";
      else if (pc.connectionState === "failed") end(`The call was lost: ${c.peer.name} couldn't be reached any more.`, true);
    };
    pc.ondatachannel = (e) => useChannel(c, e.channel);
    return pc;
  }

  function useChannel(c, dc) {
    c.dc = dc;
    dc.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.type === "state") showRemoteState(c, m);
        // (hung up there: said over the call itself too, for when the other way doesn't get through)
        if (m.type === "hangup" && call === c) end(`${c.peer.name} hung up.`);
      } catch {}
    };
    dc.onopen = () => tellState();
  }

  function showRemoteState(c, s) {
    c.remoteState = { muted: !!s.muted, camera: s.camera !== false };
    $("remoteState").textContent = [c.remoteState.muted ? "🔇 muted" : "", c.remoteState.camera ? "" : "camera off"].filter(Boolean).join(" · ");
  }

  function tellState() {
    if (!call) return;
    const s = { type: "state", muted, camera: !cameraOff };
    if (call.dc && call.dc.readyState === "open") call.dc.send(JSON.stringify(s));
  }

  function startTimer(c) {
    c.started = Date.now();
    clearInterval(c.clock);
    c.clock = setInterval(() => {
      const s = Math.floor((Date.now() - c.started) / 1000);
      $("callTime").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }, 500);
  }

  // This app's camera and microphone added to the call. Without one, its place is kept all the same (sending
  // nothing), so a camera chosen during the call is sent without setting the call up again, and the other's still comes.
  function addLocal(pc, stream, answering) {
    for (const t of stream.getTracks()) pc.addTrack(t, stream);
    if (answering) {
      for (const t of pc.getTransceivers()) if (t.direction === "recvonly") t.direction = "sendrecv";
    } else {
      if (!stream.getVideoTracks().length) pc.addTransceiver("video", { direction: "sendrecv" });
      if (!stream.getAudioTracks().length) pc.addTransceiver("audio", { direction: "sendrecv" });
    }
  }

  const videoSender = (pc) => {
    const t = pc.getTransceivers().find((x) => (x.sender.track && x.sender.track.kind === "video") || (x.receiver.track && x.receiver.track.kind === "video"));
    return t ? t.sender : null;
  };

  // This page's offer for a call: its connection set up with this camera and microphone, its description whole.
  async function makeOffer(c) {
    const servers = await iceFor(c.peer, c.id);
    if (call !== c) return null;
    c.pc = connection(c, servers);
    addLocal(c.pc, local);
    useChannel(c, c.pc.createDataChannel("vc"));
    await c.pc.setLocalDescription(await c.pc.createOffer());
    await gathered(c.pc, isOutside(c.peer.address) ? 5000 : 3000);
    if (call !== c) return null;
    const sdp = c.pc.localDescription.sdp;
    return c.peer.outside === "guest" ? forGuest(sdp) : sdp;
  }

  async function startCall(d) {
    if (state.mode !== "idle" || !host) return;
    const early = mediaAtOnce();
    const c = { id: newId(), peer: { address: d.address, name: d.name, ...(d.to ? { to: d.to } : {}), ...(d.outside ? { outside: d.outside } : {}), ...(d.pull ? { pull: true } : {}) }, outgoing: true };
    call = c;
    $("callee").textContent = d.name;
    setMode("calling");
    note("");
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices(); // (the cameras and microphones there now)
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const sdp = await makeOffer(c);
      if (!sdp) return;
      const r = await tell(c.peer, { kind: "offer", call: c.id, sdp, video: local.getVideoTracks().length > 0, ...(c.peer.pull ? { pull: true } : {}) });
      if (call !== c) return;
      if (!r || !r.ok) return end(`${d.name} couldn't be called: ${(r && r.error) || "no answer"}`, true);
      if (c.peer.pull) pullFrom(c);
      playTone("ringback");
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        tell(c.peer, { kind: "cancel", call: c.id });
        end(`${d.name} didn't answer.`);
      }, RING_MS);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A guest calling the home that invited it: its knock rings their devices; the one that answers sends the call.
  async function knockCall(g) {
    if (state.mode !== "idle" || !outside) return;
    const early = mediaAtOnce();
    const c = { id: newId(), peer: { address: `o:${g.key}:`, name: g.from || "them", outside: "home" }, outgoing: true, knock: true };
    call = c;
    $("callee").textContent = c.peer.name;
    setMode("calling");
    note("");
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices();
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const r = await sendOut(c.peer.address, { kind: "knock", call: c.id, video: local.getVideoTracks().length > 0 });
      if (call !== c) return;
      if (!r || !r.ok) return end(r && r.error === "none" ? `No one's there to answer just now.` : `${c.peer.name} couldn't be called: ${(r && r.error) || "no answer"}`, true);
      playTone("ringback");
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        sendOut(c.peer.address, { kind: "unknock", call: c.id });
        end(`${c.peer.name} didn't answer.`);
      }, RING_MS);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A signal to a call's other side: one that's a browser page (to) named in each; one outside, through hand-tracker.com.
  const tell = (peer, signal) => (isOutside(peer.address) ? sendOut(peer.address, signal) : host.send(peer.address, peer.to ? { ...signal, to: peer.to } : signal));

  // A call to a device of someone else's Tailscale that can't call this one back (a device shared with you): its
  // answer and the rest picked up from it while the call lasts.
  async function pullFrom(c) {
    if (!host.pull) return;
    let after = 0;
    while (call === c) {
      let r = null;
      try {
        r = await host.pull(c.peer.address, c.id, after);
      } catch {}
      if (call !== c) return;
      if (!r || r.error) {
        await sleep(2000);
        continue;
      }
      after = Number(r.seq) || after;
      for (const s of r.signals || []) await onSignal({ ...s, from: { ...c.peer, ...(s.from || {}), address: c.peer.address } }).catch(() => {});
    }
  }

  function cancelCall() {
    if (!call || state.mode !== "calling") return;
    if (call.knock && !call.pc) sendOut(call.peer.address, { kind: "unknock", call: call.id });
    else tell(call.peer, { kind: call.answeringKnock ? "hangup" : "cancel", call: call.id });
    end("");
  }

  async function answer() {
    const c = call;
    if (!c || state.mode !== "ringing") return;
    const early = mediaAtOnce();
    stopTone();
    clearTimeout(c.timer);
    if (c.knocked) return answerKnock(c, early);
    // (outside Tailscale: answered, said at once; its description takes a few seconds more)
    if (isOutside(c.peer.address)) tell(c.peer, { kind: "accept", call: c.id });
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices(); // (the cameras and microphones there now)
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const servers = await iceFor(c.peer, c.id);
      if (call !== c) return stopMedia(local);
      c.pc = connection(c, servers);
      await c.pc.setRemoteDescription({ type: "offer", sdp: c.offer });
      addLocal(c.pc, local, true);
      await c.pc.setLocalDescription(await c.pc.createAnswer());
      await gathered(c.pc, isOutside(c.peer.address) ? 5000 : 3000);
      if (call !== c) return;
      const r = await tell(c.peer, { kind: "answer", call: c.id, sdp: c.pc.localDescription.sdp });
      if (!r || !r.ok) return end(`${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, true);
      inCall(c);
    } catch (e) {
      if (call === c) {
        tell(c.peer, { kind: "hangup", call: c.id });
        end(`The call couldn't start: ${e.message}`, true);
      }
    }
  }

  // Answering a guest's call: this device sends it the call (its offer), the guest's page answers it.
  async function answerKnock(c, early = null) {
    c.answeringKnock = true;
    $("callee").textContent = c.peer.name;
    setMode("calling");
    $("callingWhat").textContent = "Connecting to";
    // (this device has it: said at once, so the guest stops ringing and the others stop too)
    const took = await tell(c.peer, { kind: "accept", call: c.id });
    if (call !== c) return letGo(early);
    if (!took || !took.ok) {
      letGo(early);
      return end(took && took.error === "taken" ? "Answered on another of your devices." : `${c.peer.name} couldn't be reached: ${(took && took.error) || "no answer"}`, !(took && took.error === "taken"));
    }
    try {
      if (early) local = await early;
      await dropPreview();
      await fillDevices();
      if (!early) local = await openMedia();
      if (call !== c) return stopMedia(local);
      const sdp = await makeOffer(c);
      if (!sdp) return;
      const r = await tell(c.peer, { kind: "offer", call: c.id, sdp, video: local.getVideoTracks().length > 0 });
      if (call !== c) return;
      if (!r || !r.ok) return end(r && r.error === "taken" ? "Answered on another of your devices." : `${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, !(r && r.error === "taken"));
      c.timer = setTimeout(() => {
        if (call === c && state.mode === "calling") {
          tell(c.peer, { kind: "hangup", call: c.id });
          end(`${c.peer.name}'s side didn't answer.`, true);
        }
      }, 30000);
    } catch (e) {
      if (call === c) end(`The call couldn't start: ${e.message}`, true);
    }
  }

  // A guest's page: the call its knock brought (an offer from the device of theirs that answered), answered at once.
  async function takeKnockAnswer(c, s) {
    clearTimeout(c.timer);
    stopTone();
    c.peer = { ...c.peer, address: s.from.address, name: s.from.name || c.peer.name, outside: "home" };
    $("callee").textContent = c.peer.name;
    try {
      const servers = await iceFor(c.peer, c.id);
      if (call !== c) return;
      c.pc = connection(c, servers);
      await c.pc.setRemoteDescription({ type: "offer", sdp: s.sdp });
      addLocal(c.pc, local, true);
      await c.pc.setLocalDescription(await c.pc.createAnswer());
      await gathered(c.pc, 5000);
      if (call !== c) return;
      const r = await tell(c.peer, { kind: "answer", call: c.id, sdp: c.pc.localDescription.sdp });
      if (!r || !r.ok) return end(`${c.peer.name} couldn't be reached: ${(r && r.error) || "no answer"}`, true);
      inCall(c);
    } catch (e) {
      if (call === c) {
        tell(c.peer, { kind: "hangup", call: c.id });
        end(`The call couldn't start: ${e.message}`, true);
      }
    }
  }

  function decline() {
    if (!call || state.mode !== "ringing") return;
    if (call.knocked) sendOut(call.peer.address, { kind: "knock-reply", call: call.id, reply: "decline" });
    else tell(call.peer, { kind: "decline", call: call.id });
    end("");
  }

  function inCall(c) {
    stopTone();
    clearTimeout(c.timer);
    muted = false;
    cameraOff = false;
    $("self").srcObject = local;
    $("remoteName").textContent = c.peer.name;
    $("remoteState").textContent = "";
    $("callTime").textContent = "0:00";
    $("callCamera").value = $("camera").value;
    syncButtons();
    setMode("in-call");
    watchCamera();
    showScreenButtons();
    // (Android: the call goes small by itself as you leave the app, its buttons there)
    if (screen) screen.auto(true, { aspect: remoteAspect(), actions: callActions(), onAction: callAction });
    for (const t of local ? local.getVideoTracks() : []) if (t.readyState === "ended") recoverCamera(t);
  }

  // A camera that stops by itself during a call (unplugged and back, its driver starting over): opened again and its
  // picture sent in place of the old one's (three tries). (A track this page stops itself doesn't count.)
  function watchCamera() {
    for (const t of local ? local.getVideoTracks() : []) {
      if (t.__watched) continue;
      t.__watched = true;
      t.addEventListener("ended", () => recoverCamera(t));
    }
  }
  async function recoverCamera(old) {
    const id = $("callCamera").value;
    if (id === "none" || old.__recovering) return;
    old.__recovering = true;
    for (let i = 0; i < 3; i++) {
      await sleep(700);
      if (!call || state.mode !== "in-call" || !local || !local.getVideoTracks().includes(old)) return;
      try {
        await switchCamera(id, true);
        $("callNote").textContent = "The camera stopped by itself: it's been started again.";
        return;
      } catch {}
    }
    $("callNote").textContent = "The camera stopped and couldn't be started again: choose another.";
  }

  function hangup() {
    if (!call) return;
    if (call.dc && call.dc.readyState === "open") {
      try {
        call.dc.send(JSON.stringify({ type: "hangup" }));
      } catch {}
    }
    tell(call.peer, { kind: "hangup", call: call.id });
    end("Call ended.");
  }

  function end(text, err = false) {
    const c = call;
    call = null;
    stopTone();
    $("callingWhat").textContent = "Calling";
    if (screen) {
      screen.auto(false);
      // (a call that ends while small over other apps: that window goes; full screen ends with it)
      if (screen.inPip()) screen.leavePip({ toApp: false });
      if (screen.isFull()) screen.setFull(false).catch(() => {});
    }
    if (c) {
      clearTimeout(c.timer);
      clearInterval(c.clock);
      if (c.pc) c.pc.close();
    }
    stopMedia(local);
    local = null;
    if (rigUsed) {
      rigUsed = false;
      Promise.resolve(host.rig({ do: "stop" })).catch(() => {}); // (Hand Tracker's cameras, if this call started them)
    }
    $("remote").srcObject = null;
    $("self").srcObject = null;
    setMode("idle");
    note(text, err);
    showPreview();
    refresh();
  }

  async function onSignal(s) {
    if (!s || !s.kind) return;
    const same = call && call.id === s.call;
    if (s.kind === "knock") {
      // (a guest calling: it rings here, as Ring for guests is on)
      if (state.mode !== "idle") return sendOut(s.from.address, { kind: "knock-reply", call: s.call, reply: "busy" });
      call = { id: s.call, peer: { ...s.from, outside: "guest" }, knocked: true };
      $("caller").textContent = `${s.from.name} (a guest)`;
      setMode("ringing");
      note("");
      playTone("ring");
      call.timer = setTimeout(() => {
        if (call && call.id === s.call && state.mode === "ringing") end(`Missed call from ${s.from.name}.`);
      }, RING_MS);
      return;
    }
    if (s.kind === "taken") {
      if (same && call.knocked && (state.mode === "ringing" || (state.mode === "calling" && !call.pc))) end(`${call.peer.name}'s call was answered on ${s.by || "another of your devices"}.`);
      return;
    }
    if (s.kind === "offer") {
      // (a guest's page: the call its knock brought)
      if (same && call.knock && state.mode === "calling" && !call.pc) return takeKnockAnswer(call, s);
      if (state.mode !== "idle") return tell(s.from, { kind: "busy", call: s.call });
      call = { id: s.call, peer: s.from, offer: s.sdp };
      $("caller").textContent = s.from.name;
      setMode("ringing");
      note("");
      playTone("ring");
      call.timer = setTimeout(() => {
        if (call && call.id === s.call && state.mode === "ringing") end(`Missed call from ${s.from.name}.`);
      }, RING_MS);
      return;
    }
    if (!same) return;
    if (s.kind === "accept" && state.mode === "calling") {
      // (answered there: no more ringing here, waiting for its description)
      clearTimeout(call.timer);
      stopTone();
      $("callingWhat").textContent = "Connecting to";
      const c = call;
      c.timer = setTimeout(() => {
        if (call !== c || state.mode !== "calling") return;
        tell(c.peer, { kind: c.knock ? "hangup" : "cancel", call: c.id });
        end(`The call with ${c.peer.name} couldn't connect.`, true);
      }, 30000);
      return;
    }
    if (s.kind === "answer" && state.mode === "calling") {
      try {
        await call.pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
        inCall(call);
      } catch (e) {
        hangup();
        end(`The call couldn't start: ${e.message}`, true);
      }
    } else if (s.kind === "decline" && state.mode === "calling") end(call.knock ? `${call.peer.name} couldn't answer.` : `${call.peer.name} declined.`);
    else if (s.kind === "busy" && state.mode === "calling") end(`${call.peer.name} is in another call.`);
    else if (s.kind === "cancel" && state.mode === "ringing") end(`Missed call from ${call.peer.name}.`);
    else if (s.kind === "hangup") end(`${call.peer.name} hung up.`);
    else if (s.kind === "state" && s.state) showRemoteState(call, s.state);
  }

  // ---------- In a call ----------
  function syncButtons() {
    $("mute").textContent = muted ? "Unmute" : "Mute";
    $("mute").classList.toggle("on", muted);
    $("mute").setAttribute("aria-pressed", String(muted));
    $("cameraOff").textContent = cameraOff ? "Camera on" : "Camera off";
    $("cameraOff").classList.toggle("on", cameraOff);
    $("cameraOff").setAttribute("aria-pressed", String(cameraOff));
  }

  function setMuted(on) {
    muted = on;
    if (local) for (const t of local.getAudioTracks()) t.enabled = !on;
    syncButtons();
    tellState();
    screenFollows();
  }

  function setCameraOff(on) {
    cameraOff = on;
    if (local) for (const t of local.getVideoTracks()) t.enabled = !on;
    syncButtons();
    tellState();
    screenFollows();
  }

  // ---------- Full screen, and picture-in-picture over other apps (screen-modes.js) ----------
  // (the user, 2026-11-27: "make a fullscreen mode as well as picture in picture to use over other apps")
  const screen = window.ScreenModes || null;
  const remoteAspect = () => {
    const v = $("remote");
    return v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
  };
  // Its buttons there: each shows how it is now (the microphone crossed out while muted), its title what it does.
  const callActions = () => [
    { id: "mute", title: muted ? "Unmute" : "Mute", icon: muted ? "micOff" : "mic" },
    { id: "camera", title: cameraOff ? "Camera on" : "Camera off", icon: cameraOff ? "cameraOff" : "camera" },
    { id: "hangup", title: "Hang up", icon: "hangup" },
  ];
  function callAction(id) {
    if (state.mode !== "in-call") return;
    if (id === "mute") setMuted(!muted);
    else if (id === "camera") setCameraOff(!cameraOff);
    else if (id === "hangup") hangup();
  }
  function screenFollows() {
    if (!screen || state.mode !== "in-call") return;
    screen.update({ actions: callActions() });
    screen.media({ mic: !muted, camera: !cameraOff });
  }
  async function showScreenButtons() {
    if (!screen) return;
    $("fullBtn").hidden = !screen.canFull();
    $("pipBtn").hidden = !(await screen.canPip());
    syncScreen();
    screen.media({ mic: !muted, camera: !cameraOff });
  }
  function syncScreen() {
    if (!screen) return;
    const on = screen.isFull();
    $("fullBtn").textContent = on ? "Leave full screen" : "Full screen";
    $("fullBtn").classList.toggle("on", on);
    $("fullBtn").setAttribute("aria-pressed", String(on));
  }
  async function toggleFull() {
    try {
      await screen.setFull(!screen.isFull());
    } catch (e) {
      $("callNote").textContent = `Full screen didn't start: ${e.message}`;
    }
    syncScreen();
  }
  async function startPip() {
    const r = await screen.pip({ source: $("remote"), aspect: remoteAspect(), actions: callActions(), onAction: callAction });
    if (!r || !r.ok) $("callNote").textContent = `Picture in picture didn't start: ${(r && r.error) || "no answer"}`;
  }

  // Another camera for the call (or none): its picture sent in place of the last one's.
  async function switchCamera(id, recovering = false) {
    if (!call || !call.pc || !local) return;
    const sender = videoSender(call.pc);
    let track = null;
    if (id !== "none") {
      try {
        const s = await openMedia({ camera: id, mic: "none" });
        track = s.getVideoTracks()[0] || null;
      } catch (e) {
        if (recovering) throw e;
        $("callNote").textContent = `That camera couldn't be opened: ${e.message}`;
        return;
      }
      if (recovering && (!track || track.readyState !== "live")) throw new Error("not started");
    }
    if (track) track.enabled = !cameraOff;
    for (const t of local.getVideoTracks()) {
      t.stop();
      local.removeTrack(t);
    }
    if (track) local.addTrack(track);
    if (sender) await sender.replaceTrack(track);
    $("self").srcObject = local;
    $("camera").value = id;
    watchCamera();
  }

  // ---------- Start ----------
  async function start() {
    $("refresh").addEventListener("click", refresh);
    $("answer").addEventListener("click", answer);
    $("decline").addEventListener("click", decline);
    $("cancel").addEventListener("click", cancelCall);
    $("hangup").addEventListener("click", hangup);
    $("mute").addEventListener("click", () => setMuted(!muted));
    $("cameraOff").addEventListener("click", () => setCameraOff(!cameraOff));
    $("callCamera").addEventListener("change", () => switchCamera($("callCamera").value));
    if (screen) {
      $("fullBtn").addEventListener("click", toggleFull);
      $("pipBtn").addEventListener("click", startPip);
      screen.onChange(syncScreen);
    }
    $("camera").addEventListener("change", () => {
      chosen.camera = $("camera").value;
      localStorage.setItem("vc.camera", chosen.camera);
      showPreview();
    });
    $("mic").addEventListener("change", () => {
      chosen.mic = $("mic").value;
      localStorage.setItem("vc.mic", chosen.mic);
    });
    $("ringClosed").addEventListener("change", async () => {
      const s = await host.settings({ ringWhenClosed: $("ringClosed").checked });
      if (s && s.error) note(s.error, true);
    });
    if ($("webOn")) {
      $("webOn").addEventListener("change", async () => {
        showWebSwitch({ want: $("webOn").checked });
        const s = await host.settings({ web: $("webOn").checked });
        showWebSwitch(s && s.web);
      });
    }
    // (outside Tailscale)
    $("ringGuests").addEventListener("change", async () => {
      const on = $("ringGuests").checked;
      if (on && !(await ensureHome())) return void ($("ringGuests").checked = false);
      await outside.do("ring", { on });
    });
    $("inviteBtn").addEventListener("click", () => {
      $("inviteForm").hidden = false;
      $("inviteMade").hidden = true;
      try {
        $("inviteFrom").value = $("inviteFrom").value || localStorage.getItem("clusterCall.from") || "";
      } catch {}
      $("inviteLabel").focus();
    });
    $("inviteCancel").addEventListener("click", () => ($("inviteForm").hidden = true));
    $("inviteMake").addEventListener("click", makeInvite);
    $("inviteLabel").addEventListener("keydown", (e) => e.key === "Enter" && makeInvite());
    $("pairBtn").addEventListener("click", makePairing);
    $("linkAdd").addEventListener("click", () => addLink($("linkText").value, ""));
    $("linkText").addEventListener("keydown", (e) => e.key === "Enter" && addLink($("linkText").value, ""));
    $("guestName").addEventListener("change", () => outside && outside.do("guest-name", { name: $("guestName").value.trim() }));
    if (!host) {
      if (onWebsite) askForDevice();
      else note("Cluster Call works in its app, or on hand-tracker.com in a browser on your Tailscale network.", true);
      return;
    }
    host.onSignal((s) => onSignal(s).catch(() => {}));
    host.onShown((on) => {
      shown = on;
      if (state.mode === "idle") showPreview();
    });
    const hello = await host.hello();
    shown = !!hello.shown;
    me = hello.me;
    // (Cluster Call and Cluster's Call tab both on this device: the other app has its calls just now — this page points
    // to it; started again when that changes, once no call's going on here)
    const had = hello.host || null;
    if (host.onHost) {
      host.onHost((h) => {
        const changed = !!(h && h.host) !== !!(had && had.host) || (h && h.elsewhere) !== (had && had.elsewhere) || (!(h && h.host) && !!(h && h.otherInCall) !== !!(had && had.otherInCall));
        if (!changed) return;
        if (state.mode === "idle") location.reload();
        else reloadWhenIdle = true;
      });
    }
    if (had && !had.host && had.elsewhere) return showElsewhere(had);
    // (Ring when closed: said of the app this page is in — Cluster, in its Call tab)
    if (had && had.app && had.app !== "Cluster Call") {
      const label = $("ringClosed").closest("label");
      label.title = label.title.replace(/Cluster Call/g, had.app);
    }
    // (calls outside Tailscale: the app's own connection, or this page's: an iPhone's, the website's)
    if (OUT && !host.web) {
      if (desktop && desktop.outside) outside = nativeOutside({ call: (a, b) => desktop.outside(device, a, b), onChange: (cb) => desktop.onOutside(cb) });
      else if (phone && platform === "android") outside = nativeOutside({ call: (a, b) => phone.outside({ action: a, args: b }), onChange: (cb) => phone.addListener("outside", cb) });
      else {
        outside = pageOutside();
        outside.start();
        const h = hello.outside && hello.outside.home;
        if (h && h.id && h.key && outside.status().mode !== "member") await outside.do("home", { id: h.id, key: h.key });
      }
      outside.onChange(() => showDevices());
      if (outside.native) {
        outsideStatus = await outside.do("status").catch(() => null);
        if (!outsideStatus) outside = null; // (not in this app)
      }
    }
    $("me").textContent = host.web
      ? `${(me && me.name) || "This browser"}, through ${(hello.home && hello.home.name) || host.base.replace(/^https:\/\//, "")} · rings only while this page is open`
      : host.outsideOnly
        ? "Through hand-tracker.com · rings only while this page is open"
        : me && me.name ? `This device: ${me.name}` : "This device isn't on Tailscale: calls go through hand-tracker.com.";
    if (host.web) {
      const other = Object.assign(document.createElement("a"), { href: "#", textContent: " (through another device)" });
      other.onclick = (e) => {
        e.preventDefault();
        try {
          localStorage.removeItem(VIA_KEY);
        } catch {}
        location.hash = "";
        location.reload();
      };
      $("me").append(other);
    }
    showWebSwitch(hello.settings && hello.settings.web);
    $("ringClosed").checked = !!(hello.settings && hello.settings.ringWhenClosed);
    // (an iPhone rings only with the app open: no such choice there)
    if (hello.settings && hello.settings.canRingWhenClosed === false) $("ringClosed").closest("label").hidden = true;
    if (hello.error) note(hello.error, true);
    await fillDevices();
    navigator.mediaDevices.addEventListener("devicechange", () => fillDevices(true));
    showPreview();
    for (const s of hello.waiting || []) await onSignal(s).catch(() => {});
    // (an invite link or a pairing link this page was opened with)
    if (openedLink && outside) {
      history.replaceState(null, "", location.pathname + location.search);
      if (openedLink.kind === "pair") askToPair();
      else await addLink(`#guest=${openedLink.home}.${openedLink.invite}.${openedLink.secret}`, "");
    }
    // (the website, neither a guest's nor paired: how to use it through one of your devices on Tailscale, too)
    const st0 = outside && outside.status();
    if (host.outsideOnly && !openedLink && st0 && st0.mode === "none" && !(st0.guestOf || []).length) askForDevice();
    await refresh();
    setInterval(() => {
      if (state.mode === "idle" && !document.hidden) refresh();
    }, 30000);
  }

  // The other app on this device has its calls ("Point to Cluster Call", the user's choice for both open): said, with
  // its window a button away; nothing else here meanwhile.
  function showElsewhere(h) {
    const what = platform === "android" ? "phone" : "computer";
    $("elsewhereText").textContent = h.otherInCall
      ? `${h.elsewhere} is in a call on this ${what}: calls come here once it's over.`
      : `${h.elsewhere} is open on this ${what}, so calls ring there.`;
    $("elsewhereOpen").textContent = `Open ${h.elsewhere}`;
    $("elsewhereOpen").onclick = () => Promise.resolve(host.showOther && host.showOther()).catch(() => {});
    $("elsewhere").hidden = false;
    document.querySelector(".home").hidden = true;
    $("me").textContent = me && me.name ? `This device: ${me.name}` : "";
  }

  // (a pairing link opened in a browser: this browser named, then paired)
  function askToPair() {
    const box = $("pairHere");
    box.hidden = false;
    $("pairName").value = browserName();
    $("pairGo").onclick = async () => {
      $("pairGo").disabled = true;
      const ok = await addLink(`#pair=${openedLink.home}.${openedLink.code}`, $("pairName").value.trim());
      $("pairGo").disabled = false;
      if (ok) box.hidden = true;
    };
  }

  // (no device known to go through yet, on hand-tracker.com: its address asked for)
  function askForDevice() {
    const n = $("note");
    n.className = "note";
    n.textContent = "On hand-tracker.com, Cluster Call works through one of your computers or Pis on Tailscale: in its Cluster Call app, " +
      "turn on Use from hand-tracker.com and open the link it shows. Or type that device's Tailscale name here: ";
    const input = Object.assign(document.createElement("input"), { type: "text", placeholder: "pi.your-tailnet.ts.net", spellcheck: false, autocapitalize: "off" });
    input.setAttribute("aria-label", "Your device's Tailscale name");
    const go = Object.assign(document.createElement("button"), { textContent: "Use it" });
    go.onclick = () => {
      location.hash = `via=${encodeURIComponent(input.value.trim())}`;
      location.reload();
    };
    input.addEventListener("keydown", (e) => e.key === "Enter" && go.click());
    n.append(input, " ", go);
  }

  // A computer's Use from hand-tracker.com switch (electron/cluster-call.js): its HTTPS address, the link to open, or why not.
  function showWebSwitch(w) {
    const label = $("webLabel");
    if (!label) return;
    label.hidden = !w;
    if (!w) return;
    $("webOn").checked = !!w.want;
    const line = $("webLine");
    line.hidden = !w.want;
    line.replaceChildren();
    if (w.error) line.append(`⚠ ${w.error}`);
    else if (w.link) line.append(Object.assign(document.createElement("a"), { href: w.link, target: "_blank", rel: "noopener", textContent: "Open hand-tracker.com/cluster-call.html" }), ` (through https://${w.address})`);
    else if (w.want) line.append("Turning on…");
  }

  window.__clusterCall = {
    state: () => ({
      mode: state.mode,
      peer: call ? call.peer.name : null,
      muted,
      cameraOff,
      remote: call && call.remoteState ? { ...call.remoteState } : null,
      note: $("note").textContent,
      devices: list.map((d) => ({ name: d.name, app: d.app, online: d.online, ...(d.to ? { web: true } : {}), ...(d.outside ? { outside: d.outside } : {}), ...(d.owner ? { owner: d.owner } : {}) })),
      web: host && host.web ? { base: host.base, me: me && me.name } : null,
      connection: call && call.pc ? call.pc.connectionState : null,
      screen: screen ? { pip: screen.inPip(), full: screen.isFull(), pipButton: !$("pipBtn").hidden, fullButton: !$("fullBtn").hidden } : null,
      outside: outside ? (() => {
        const st = outside.status() || {};
        return { mode: st.mode, home: st.home || null, state: st.state, why: st.why || st.error || "", ring: !!st.ring, people: (st.people || []).map((p) => ({ name: p.name, as: p.as, said: p.said })),
          invites: (st.invites || []).map((i) => ({ id: i.id, label: i.label, from: i.from, online: i.online, link: i.link })),
          paired: (st.paired || []).map((p) => ({ id: p.id, name: p.name, online: p.online })),
          guestOf: (st.guestOf || []).map((g) => ({ from: g.from, state: g.state, available: g.available, why: g.why })), note: $("outsideNote").textContent, link: $("linkNote").textContent };
      })() : null,
    }),
    // (the checks: an outside action, as the page's buttons do it)
    outside: (action, args) => (outside ? (action === "add-link" ? addLink(args.text, args.name || "") : outside.do(action, args)) : null),
    call: (name) => {
      const d = list.find((x) => x.name === name);
      if (d) startCall(d);
      return !!d;
    },
    callGuest: (label) => {
      const st = outside && outside.status();
      const inv = st && (st.invites || []).find((i) => i.label === label);
      const here = inv && (st.people || []).find((p) => p.as === "guest" && p.invite === inv.id);
      if (here) startCall({ name: label, address: here.address, outside: "guest", os: "guest" });
      return !!here;
    },
    knock: (from) => {
      const st = outside && outside.status();
      const g = st && (st.guestOf || []).find((x) => !from || x.from === from);
      if (g) knockCall(g);
      return !!g;
    },
    // What's coming in: video frames decoded, sound packets received (and how loud, 0-1).
    async received() {
      if (!call || !call.pc) return null;
      const out = { frames: 0, width: 0, audioPackets: 0, audioLevel: 0, sent: 0, videoPackets: 0 };
      (await call.pc.getStats()).forEach((r) => {
        if (r.type === "outbound-rtp" && r.kind === "video") out.sent = r.framesEncoded || 0;
        if (r.type !== "inbound-rtp") return;
        if (r.kind === "video") {
          out.frames = r.framesDecoded || 0;
          out.width = r.frameWidth || 0;
          out.videoPackets = r.packetsReceived || 0;
        } else if (r.kind === "audio") {
          out.audioPackets = r.packetsReceived || 0;
          out.audioLevel = r.audioLevel || 0;
        }
      });
      return out;
    },
    // (what's set up, when something doesn't come)
    debug() {
      if (!call || !call.pc) return null;
      return {
        transceivers: call.pc.getTransceivers().map((t) => ({ mid: t.mid, dir: t.direction, cur: t.currentDirection, send: t.sender.track ? `${t.sender.track.kind}:${t.sender.track.readyState}:${t.sender.track.enabled}:${t.sender.track.muted}` : null, recv: t.receiver.track ? `${t.receiver.track.kind}:${t.receiver.track.readyState}:${t.receiver.track.muted}` : null })),
        local: local ? local.getTracks().map((t) => `${t.kind}:${t.label}:${t.readyState}`) : null,
        remote: $("remote").srcObject ? $("remote").srcObject.getTracks().map((t) => `${t.kind}:${t.readyState}:${t.muted}`) : null,
        sdp: call.pc.localDescription ? call.pc.localDescription.sdp : null,
        remoteSdp: call.pc.remoteDescription ? call.pc.remoteDescription.sdp : null,
      };
    },
  };

  start().catch((e) => note(`Cluster Call couldn't start: ${e.message}`, true));
})();
