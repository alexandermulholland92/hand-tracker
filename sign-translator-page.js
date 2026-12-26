/**
 * sign-translator-page.js — the card of Sign Reader's full translation (sign-reader.html's #fullBox; the add-on itself is
 * sign-translator.js): got once and taken off again, a video picked (or the one that's open in the window), how far it
 * is, and its sentences as they're written, each with its time: a tap on that plays the video from there. Done by this
 * device, or by one of the user's own computers where one answers (sign-remote.js).
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const T = window.SignTranslator, page = window.SignsPage, box = $("fullBox");
  if (!T || !page || !T.there()) return;
  box.hidden = false;
  const WHERE = "signs.full.where", HERE = "here";
  const recall = () => { try { return localStorage.getItem(WHERE) || ""; } catch { return ""; } };
  const remember = (v) => { try { localStorage.setItem(WHERE, v); } catch {} };
  const megabytes = Math.round(T.size() / 1e6);
  const said = $("fullSaid"), bar = $("fullBar"), list = $("fullList"), where = $("fullWhere"), seen = $("fullSeen");

  let here = false; // (its files are on this device)
  let doing = ""; // "get", "work" or nothing
  let computers = []; // [{ rig, name }]: the user's own that can do it, now
  let last = null; // the video translated last, { file, mirrored }
  let awake = null;

  function say(text, error = false) {
    said.textContent = text;
    said.hidden = !text;
    said.classList.toggle("error", error);
  }
  const by = () => computers.find((c) => c.rig === where.value) || null;
  function showCard() {
    const can = here || !!by(), open = page.video();
    $("fullGet").hidden = !!doing || here || !!by();
    $("fullGet").textContent = `Get it (${megabytes} MB)`;
    $("fullOpen").hidden = !!doing || !can;
    $("fullThis").hidden = !!doing || !can || !open;
    $("fullStop").hidden = doing !== "work";
    $("fullRemove").hidden = !!doing || !here;
    $("fullWhereBox").hidden = !!doing || !computers.length;
    bar.hidden = !doing;
    seen.hidden = doing !== "work";
    $("fullCopy").hidden = !list.children.length;
    list.hidden = !list.children.length;
  }
  function showWhere() {
    const picked = where.value || recall();
    where.replaceChildren(...computers.map((c) => new Option(c.name, c.rig)), new Option("This device", HERE));
    where.value = computers.some((c) => c.rig === picked) || picked === HERE ? picked : computers.length ? computers[0].rig : HERE;
    showCard();
  }
  where.addEventListener("change", () => {
    remember(where.value);
    showCard();
  });

  // ---------- its files ----------
  $("fullGet").addEventListener("click", async () => {
    doing = "get";
    bar.value = 0;
    say("Getting it…");
    showCard();
    try {
      await T.get((share) => {
        bar.value = share;
        say(`Getting it: ${Math.round(share * 100)}% of ${megabytes} MB`);
      });
      here = await T.has();
      say(here ? "It's ready: pick a video." : "It couldn't be kept on this device: is there room for it?", !here);
    } catch (err) {
      say(`It couldn't be downloaded: ${err.message}`, true);
    }
    doing = "";
    showCard();
  });
  $("fullRemove").addEventListener("click", async () => {
    if (!confirm("Remove the full translation from this device? You can get it again.")) return;
    await T.remove().catch(() => {});
    here = await T.has();
    say("");
    showCard();
  });

  // ---------- what's in a picture ----------
  let hands = [], bodies = null, before = null;
  async function finders() {
    await page.tracking();
    if (!finders.told) HandTracker.onHandLandmarks((r) => (hands = r.hands.filter((h) => !h.held).map((h) => h.rawImageLandmarks)));
    finders.told = true;
    await HandTracker.useExternalSource("Full translation");
    bodies = BodyTracker.create({ people: 1, faces: 1 });
    await bodies.ready;
    before = Promise.resolve();
  }
  function find(canvas, ms, whole) {
    let body = null;
    if (whole) {
      // (one at a time: the next waits for the last)
      body = before.catch(() => {}).then(() => bodies.detect(canvas, ms + 1, { people: 1, faces: 1, poses: true, mesh: true })).then((f) => ({
        face: f && f.faces[0] ? f.faces[0].mesh : null,
        pose: f && f.poses[0] && f.poses[0].landmarks.length >= 33 ? f.poses[0].landmarks : null,
      }));
      before = body;
      body.catch(() => {});
    }
    hands = [];
    return { hands: HandTracker.trackExternalImage(canvas, ms).then(() => hands), body };
  }

  // ---------- a video ----------
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const long = (s) => (s < 50 ? "less than a minute" : `about ${Math.max(1, Math.round(s / 60))} min`);
  let drawn = 0;
  // (alone: why this device does it by itself after all)
  async function work(file, mirrored, alone = "") {
    if (!file || doing) return;
    doing = "work";
    last = { file, mirrored };
    bar.value = 0;
    list.replaceChildren();
    say(alone || "Getting ready…");
    showCard();
    // (a computer that was there when the page opened may be off by now: then another one, or this device)
    const wanted = alone ? null : by();
    if (wanted) await lookAround();
    const computer = alone ? null : by();
    if (!computer && !here) {
      doing = "";
      say(`${wanted ? wanted.name : "Your computer"} doesn't answer now. Turn it on, or get the add-on on this device.`, true);
      return showCard();
    }
    if (navigator.wakeLock) awake = navigator.wakeLock.request("screen").catch(() => null);
    let ended = "", wrong = false, lost = false;
    try {
      await page.clear(); // (the window's camera or video let go: the finders are needed here)
      await finders();
      const r = await T.translate(file, {
        find, mirrored, engine: computer ? new SignRemote.There(computer.rig, computer.name) : null,
        show: (canvas) => {
          if (performance.now() - drawn < 250) return;
          drawn = performance.now();
          seen.width = 240;
          seen.height = Math.round((240 * canvas.height) / canvas.width);
          seen.getContext("2d").drawImage(canvas, 0, 0, seen.width, seen.height);
        },
        tell: ({ at, of, left, waiting, writing }) => {
          if (waiting) return say(waiting);
          bar.value = of ? at / of : 0;
          say(at >= of - 0.05 ? "Writing the last sentences…" : `At ${clock(at)} of ${clock(of)}${writing ? ": writing the sentences so far…" : left === null ? "" : `, ${long(left)} left`}`);
        },
        onSentence: add,
      });
      ended = r.sentences.length ? `Done: ${r.sentences.length === 1 ? "one sentence" : `${r.sentences.length} sentences`}, in ${r.seconds < 90 ? `${Math.round(r.seconds)} seconds` : long(r.seconds)}.` : "Nobody was seen signing in it.";
    } catch (err) {
      ended = err.stopped ? "Stopped." : `It couldn't be translated: ${err.message}`;
      wrong = !err.stopped;
      lost = !!err.lost;
      if (wrong && computer) lookAround();
    }
    if (bodies) bodies.close();
    bodies = null;
    if (awake) awake.then((w) => w && w.release()).catch(() => {});
    awake = null;
    doing = "";
    // (its computer gone in the middle of it: this device begins again by itself, if it can)
    if (lost && here) return work(file, mirrored, `${computer.name} stopped answering: this device does it now…`);
    say(ended, wrong);
    showCard();
  }
  function add(s) {
    const li = document.createElement("li"), b = Object.assign(document.createElement("button"), { type: "button", textContent: clock(s.from), title: "Play the video from here" });
    b.addEventListener("click", async () => {
      if (doing || !last) return;
      const open = page.video();
      if (!open || open.file !== last.file) await page.openFile(last.file);
      HandTracker.file.seek(s.from);
      HandTracker.file.play();
      $("signBox").scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    li.append(b, s.text);
    li.dataset.text = s.text;
    list.append(li);
    showCard();
  }
  $("fullStop").addEventListener("click", () => T.stop());
  $("fullThis").addEventListener("click", () => {
    const open = page.video();
    if (open) work(open.file, open.mirrored);
  });
  const input = Object.assign(document.createElement("input"), { type: "file", accept: "video/*", hidden: true });
  document.body.append(input);
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    input.value = "";
    work(file, $("signMirrored").checked);
  });
  $("fullOpen").addEventListener("click", () => input.click());
  $("fullCopy").addEventListener("click", () => page.copy([...list.children].map((li) => li.dataset.text).join("\n"), $("fullCopy")));
  // (the camera or another video opened in the window: the finders are its own again)
  document.addEventListener("signs-window", (e) => {
    if (e.detail.mode && doing === "work") T.stop();
    showCard();
  });

  // ---------- the user's own computers ----------
  const reach = !!window.SignRemote && SignRemote.canReach();
  async function lookAround() {
    if (!reach) return;
    computers = await SignRemote.computers().catch(() => []);
    showWhere();
  }
  $("fullComputers").hidden = !reach;
  $("fullAdd").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (doing) return;
    const go = $("fullAddGo");
    go.disabled = true;
    say("Looking for it…");
    try {
      const c = await SignRemote.add($("fullName").value, $("fullCode").value);
      await lookAround();
      where.value = c.rig;
      remember(c.rig);
      $("fullName").value = $("fullCode").value = "";
      $("fullComputers").open = false;
      say(`${c.name} does it from now on, whenever it can be reached.`);
    } catch (err) {
      say(err.message, true);
    }
    go.disabled = false;
    showCard();
  });
  // This computer, for the user's other devices: Sign Reader's own computer app (Hand Tracker has Remote recording's switch).
  const share = $("fullShare"), SHARE = "signs.full.share", remote = page.ownApp && window.desktop && desktop.remote;
  function showShare(s) {
    share.checked = !!s.on;
    const tail = s.on && s.urls.find((u) => !u.keyed), home = s.on && s.urls.find((u) => u.keyed && /^http:\/\/\d/.test(u.url)), parts = [];
    const at = (u) => new URL(u.url).host.replace(/:47821$/, "");
    if (tail) parts.push(`${at(tail).split(".")[0].match(/\D/) ? at(tail).split(".")[0] : at(tail)} over Tailscale`);
    if (home) parts.push(`${at(home)} with the code ${new URL(home.url).hash.slice(3)} on the same Wi-Fi`);
    $("fullShareSaid").textContent = parts.length ? `In Sign Reader or Hand Tracker there, add this computer: ${parts.join(", or ")}. It has to be on, with this app open.` : "It's on no network now.";
    $("fullShareSaid").hidden = !s.on;
  }
  if (remote) {
    $("fullShareBox").hidden = false;
    const turn = (on) => (on ? remote.start() : remote.stop()).then(showShare).catch((err) => ((share.checked = !on), say(`That didn't work: ${err.message}`, true)));
    share.addEventListener("change", () => {
      try {
        localStorage.setItem(SHARE, share.checked ? "1" : "");
      } catch {}
      turn(share.checked);
    });
    let was = "";
    try {
      was = localStorage.getItem(SHARE);
    } catch {}
    if (was) turn(true);
  }

  // ---------- as the page opens ----------
  showWhere();
  T.has().then((yes) => ((here = yes), showCard()));
  lookAround();
  window.SignsFull = { work, lookAround, state: () => ({ here, doing, computers, said: said.textContent, sentences: [...list.children].map((li) => li.dataset.text) }) };
})();
