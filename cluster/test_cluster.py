#!/usr/bin/env python3
"""
test_cluster.py - checks Cluster's service (cluster/node) on any computer:  python3 cluster/test_cluster.py

The service runs --simulate against stand-ins: a Hand Tracker (its remote recording API), GitHub (the
"Latest build" release, its files and downloads) and a root helper that only notes what it was
asked. Checked: who may ask it (the header, the Host), each module's switch and settings, an update
of Hand Tracker waiting while it records and then going in (Hand Tracker restarted, Sentry turned
back on), Raspberry Pi OS updates and the restart they ask for, the service updating itself
(it ends, for systemd to start it again), the Pi fixes (switched on and off, waiting while it
records, put in again when their script changes, one put in by hand left as it is, the Wi-Fi
recovery's test, a fix that fails), and the real root helper's downloads: checked against GitHub's
size and SHA-256, and its own files (with the Pi fixes from pi/) against GitHub's list of them (on
Linux and Macs: it switches folders with a symbolic link).
"""

import atexit
import concurrent.futures
import hashlib
import http.server
import importlib.machinery
import importlib.util
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import types
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NODE = os.path.join(HERE, "node")
REPO = "alexandermulholland92/hand-tracker"
OLD = "a" * 40
NEW = "b" * 40
MAIN = "c" * 40  # (main's newest commit, ahead of the latest build: what the service follows since 2026-12-17)
BROKEN = "d" * 40  # (a commit on main whose service doesn't start: a module with a mistake in it)
DEB = b"not really a .deb, but the right size and hash" * 100
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print("%s  %s%s" % ("PASS" if ok else "FAIL", name, "" if ok else "  (%s)" % (detail,)), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def serve(handler_cls):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, "http://127.0.0.1:%d" % srv.server_address[1]


class Quiet(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code, body, ctype="application/json", headers=None):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)


# ----- a stand-in Hand Tracker -----
HT = {"recording": False, "saving": False, "armed": True, "down_until": 0, "commands": []}
TAKE_PIECE = bytes(range(256)) * 300  # (a take's piece, as the device settings page downloads it)


class FakeHT(Quiet):
    def do_GET(self):
        if time.time() < HT["down_until"]:
            return self.reply(503, {"error": "restarting"})
        if self.path == "/api/state":
            return self.reply(200, {"recording": HT["recording"], "saving": HT["saving"], "elapsed_s": 61,
                                    "cameras": [{"name": "OAK-D-W", "role": "Head", "fps": 30, "oak": True}],
                                    "sentry": {"armed": HT["armed"], "shown": False},
                                    "storage": {"free": 4e10, "total": 5e11, "hours": 0.7, "low": True,
                                                "text": "40 GB free of 500 GB · about 40 minutes of takes (1 camera, standard video)"}})
        if self.path == "/api/take?f=take%201.mp4&at=0":
            return self.reply(200, TAKE_PIECE, "video/mp4")
        self.reply(404, {"error": "Not found"})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        HT["commands"].append(body)
        if body.get("action") == "restartApp":
            HT["down_until"] = time.time() + 2.5
            HT["armed"] = False  # (as if it hadn't turned Sentry back on by itself)
            return self.reply(200, {"ok": True, "message": "Restarting"})
        if body.get("action") == "sentry":
            HT["armed"] = bool((body.get("sentry") or {}).get("armed"))
            return self.reply(200, {"ok": True})
        self.reply(400, {"error": "Unknown"})


# ----- a stand-in GitHub -----
GH = {"tamper": False, "requests": [], "main": NEW, "tag": NEW, "wrong": []}  # (wrong: what its next answers are instead)


def node_files():
    out = []
    for root, dirs, files in os.walk(NODE):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, NODE).replace(os.sep, "/")
            with open(full, "rb") as fh:
                out.append(("cluster/node/" + rel, fh.read()))
    return out


FIX_SCRIPTS = ("wifi-watchdog", "tailscale-watchdog", "network-tuning", "freeze-restart", "usb-current", "wifi-autoconnect",
               "drive-reset", "sd-fallback")


PAGE = ("cluster.html", "cluster.js", "video-formats.js", "sentry-models.js", "models/kinds.js", "favicon.png", "apple-touch-icon.png",
        "theme.css", "appearance.js",
        "remote-client.html", "remote-client.js", "bt-link-client.js", "screen-modes.js", "view-zoom.js", "plant-namer-ui.js",
        "glasses.js", "glasses-view.js")


def repo_files(commit=NEW):
    """The build's files the service's update looks at: cluster/node's, the Pi fixes in pi/ (with one of
    pi/'s other scripts, which isn't taken), and the Cluster page's (with one of the top folder's other
    files, which isn't). BROKEN's: one of its modules with a mistake in it."""
    out = node_files()
    if commit == BROKEN:
        out = [(p, b"def broken(:\n" if p == "cluster/node/modules/health.py" else d) for p, d in out]
    for f in FIX_SCRIPTS:
        with open(os.path.join(HERE, "..", "pi", f + ".sh"), "rb") as fh:
            out.append(("pi/%s.sh" % f, fh.read()))
    out.append(("pi/hotspot-setup.sh", b"# not a fix: never taken\n"))
    for f in PAGE:
        with open(os.path.join(HERE, "..", *f.split("/")), "rb") as fh:
            out.append((f, fh.read()))
    out.append(("index.html", b"<!-- not the Cluster page: never taken -->\n"))
    return out


class FakeGitHub(Quiet):
    def do_GET(self):
        GH["requests"].append(self.path)
        base = "http://127.0.0.1:%d" % self.server.server_address[1]
        if GH["wrong"]:
            how = GH["wrong"].pop(0)
            if how == "halfway":
                self.send_response(200)
                self.send_header("Content-Length", "100")
                self.end_headers()
                self.wfile.write(b"some of it")
                self.close_connection = True
                return
            return self.reply(how, {"message": "Not now"})
        if self.path == "/repos/%s/releases/tags/latest-build" % REPO:
            if self.headers.get("If-None-Match") == '"v1"':
                return self.reply(304, b"")
            return self.reply(200, {"target_commitish": NEW, "published_at": "2026-11-17T12:00:00Z", "assets": [
                {"name": "hand-tracker_1.1.0_arm64.deb", "size": len(DEB), "updated_at": "2026-11-17T11:59:00Z",
                 "digest": "sha256:" + hashlib.sha256(DEB).hexdigest(), "browser_download_url": base + "/dl/hand-tracker_1.1.0_arm64.deb"},
                {"name": "hand-mouse_1.1.0_arm64.deb", "size": 1, "updated_at": "2026-11-17T11:59:00Z", "browser_download_url": base + "/dl/x"}]},
                headers={"ETag": '"v1"'})
        if self.path == "/%s.git/info/refs?service=git-upload-pack" % REPO:
            # (GitHub's git server: its branches' newest commits, as git ls-remote reads them; a look-alike name first)
            if not GH["main"]:
                return self.reply(404, b"Repository not found.", "text/plain")
            lines = ["# service=git-upload-pack\n", None, "%s HEAD\0multi_ack side-band-64k symref=HEAD:refs/heads/main\n" % GH["main"],
                     "%s refs/heads/main-old\n" % OLD, "%s refs/heads/main\n" % GH["main"], "%s refs/heads/iphone-member\n" % OLD,
                     "%s refs/tags/latest-build-old\n" % OLD] + (["%s refs/tags/latest-build\n" % GH["tag"]] if GH.get("tag") else []) + [None]
            body = "".join("0000" if l is None else "%04x%s" % (len(l) + 4, l) for l in lines)
            return self.reply(200, body.encode(), "application/x-git-upload-pack-advertisement")
        for c in (NEW, BROKEN):
            if self.path.startswith("/repos/%s/git/trees/%s" % (REPO, c)):
                tree = [{"path": p, "type": "blob", "sha": hashlib.sha1(b"blob %d\0" % len(d) + d).hexdigest()} for p, d in repo_files(c)]
                tree.append({"path": "cluster/node/../../evil", "type": "blob", "sha": "0"})  # (never taken)
                tree.append({"path": "README.md", "type": "blob", "sha": "0"})
                return self.reply(200, {"tree": tree})
            if self.path.startswith("/raw/%s/%s/" % (REPO, c)):
                want = self.path[len("/raw/%s/%s/" % (REPO, c)):]
                for p, d in repo_files(c):
                    if p == want:
                        return self.reply(200, d + (b"#" if GH["tamper"] and p.endswith("ht_cluster.py") else b""), "application/octet-stream")
        if self.path == "/dl/hand-tracker_1.1.0_arm64.deb":
            return self.reply(200, DEB, "application/octet-stream")
        if self.path == "/repos/%s/compare/%s...%s" % (REPO, OLD, NEW):
            return self.reply(200, {"status": "ahead", "ahead_by": 3, "behind_by": 0})
        self.reply(404, {"message": "Not Found"})


FAKE_HELPER = r'''
import hashlib, importlib.util, json, os, sys, time
job = sys.argv[1]
with open(os.environ["HT_TEST_HELPER_LOG"], "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\n")
if job in ("fix-install", "fix-remove"):
    # (the fix's files, as modules/fixes.py looks for them, made or taken away in the stand-in for /)
    name = sys.argv[2]
    spec = importlib.util.spec_from_file_location("fixes", os.environ["HT_TEST_FIXES_PY"])
    fixes = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixes)
    marks = next(m for _, n, _, _, m in fixes.FIXES if n == name)
    fail = os.environ.get("HT_TEST_FIX_FAIL")
    if fail and os.path.exists(fail) and open(fail).read().strip() == name:
        print(json.dumps({"ok": False, "error": "This needs nft (sudo apt install nftables)."}))
        sys.exit(1)
    for p in marks:
        full = os.path.join(os.environ["HT_CLUSTER_SIM_ROOT"], p.lstrip("/"))
        if job == "fix-install":
            os.makedirs(os.path.dirname(full), exist_ok=True)
            open(full, "w").close()
        elif os.path.exists(full):
            os.remove(full)
    if name == "usb-current":  # (its setting in config.txt, as pi/usb-current.sh puts it)
        conf = os.path.join(os.environ["HT_CLUSTER_SIM_ROOT"], "boot", "firmware", "config.txt")
        os.makedirs(os.path.dirname(conf), exist_ok=True)
        with open(conf, "w") as f:
            f.write("dtparam=audio=on\n" + ("[all]\nusb_max_current_enable=1\n" if job == "fix-install" else ""))
    script = os.path.join(os.environ["HT_CLUSTER_SIM_FIXES"], name + ".sh")
    if not os.path.exists(script):  # (the real one fetches it for its version, from GitHub)
        with open(script, "w") as f:
            f.write("# stand-in for pi/" + name + ".sh, fetched")
    if job == "fix-install":
        with open(script, "rb") as f:
            sha = hashlib.sha256(f.read()).hexdigest()
        print(json.dumps({"ok": True, "fix": name, "sha256": sha, "said": "Set up." + (" Restart this Pi for it to take effect." if name == "usb-current" else "")}))
    else:
        print(json.dumps({"ok": True, "fix": name, "said": "Removed." + (" Restart this Pi for it to take effect." if name == "usb-current" else "")}))
elif job == "wifi-test":
    print(json.dumps({"ok": True, "in": 0}))
elif job == "install-app":  # (modules/installs.py: the app noted as here, as dpkg would then say)
    p = os.environ.get("HT_CLUSTER_SIM_APPS")
    have = [x for x in open(p).read().split(",") if x] if p and os.path.exists(p) else []
    if p:
        with open(p, "w") as f:
            f.write(",".join(have + [sys.argv[2]]))
    print(json.dumps({"ok": True, "asset": sys.argv[2] + "_1.1.0_arm64.deb"}))
elif job == "install-hand-tracker":
    with open(os.environ["HT_CLUSTER_SIM_HT"], "w") as f:
        json.dump({"commit": os.environ["HT_TEST_NEW"], "installedAt": time.time()}, f)
    print(json.dumps({"ok": True, "commit": os.environ["HT_TEST_NEW"]}))
elif job == "update-cluster":  # (the real one: main's newest commit)
    print(json.dumps({"ok": True, "commit": os.environ.get("HT_TEST_MAIN") or os.environ["HT_TEST_NEW"]}))
elif job == "os-check":
    print(json.dumps({"ok": True, "upgradable": 3, "packages": ["a", "b", "c"]}))
elif job == "os-upgrade":
    print(json.dumps({"ok": True, "upgraded": 3, "rebootNeeded": True}))
else:
    print(json.dumps({"ok": True}))
'''


def ask(port, method="GET", path="/api/node", body=None, headers=None):
    h = {"X-HT-Cluster": "1", "Host": "127.0.0.1:%d" % port}
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    if data is not None:
        h.setdefault("Content-Type", "application/json")
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def module(port, name):
    _, d = ask(port)
    return next((m for m in d.get("modules", []) if m["name"] == name), {})


def wait_for(fn, seconds=30):
    until = time.time() + seconds
    while time.time() < until:
        try:
            v = fn()
            if v:
                return v
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.3)
    return None


def start_node(tmp, gh, ht, version=None, extra=None, port=None):
    port = port or free_port()
    env = dict(os.environ, HT_CLUSTER_STATE=os.path.join(tmp, "state-%d" % port), HT_CLUSTER_HT_URL=ht,
               HT_CLUSTER_GITHUB_API=gh, HT_CLUSTER_GITHUB_GIT=gh, HT_CLUSTER_ROOT_HELPER=os.path.join(tmp, "fake-helper.py"),
               HT_TEST_HELPER_LOG=os.path.join(tmp, "helper.log"), HT_CLUSTER_SIM_HT=os.path.join(tmp, "installed.json"),
               HT_TEST_NEW=NEW, PYTHONDONTWRITEBYTECODE="1")
    env.update(extra or {})
    if version:
        env["HT_CLUSTER_SIM_VERSION"] = version
    p = subprocess.Popen([sys.executable, os.path.join(NODE, "ht_cluster.py"), "--simulate", "--port", str(port)],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    wait_for(lambda: ask(port)[0] == 200, 15)
    return p, port


def helper_log(tmp):
    try:
        with open(os.path.join(tmp, "helper.log")) as f:
            return f.read().split()
    except OSError:
        return []


def helper_lines(tmp):
    """What the root helper was asked, a job (with its words) a line."""
    try:
        with open(os.path.join(tmp, "helper.log")) as f:
            return [l.strip() for l in f if l.strip()]
    except OSError:
        return []


def check_fixes(tmp, gh, ht):
    """The Pi fixes module (modules/fixes.py), against the stand-in root helper: what it makes and takes
    away stands in for the fixes' files, under a folder standing in for /."""
    sim_root, sim_fixes = os.path.join(tmp, "sim-root"), os.path.join(tmp, "sim-fixes")
    os.makedirs(sim_fixes)
    for f in FIX_SCRIPTS:
        with open(os.path.join(sim_fixes, f + ".sh"), "w") as fh:
            fh.write("# stand-in for pi/%s.sh, version 1\n" % f)
    fixes_py = os.path.join(NODE, "modules", "fixes.py")
    spec = importlib.util.spec_from_file_location("fixes_for_checks", fixes_py)
    fixes = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fixes)
    marks = {n: [os.path.join(sim_root, p.lstrip("/")) for p in m] for _, n, _, _, m in fixes.FIXES}
    for p in marks["freeze-restart"]:  # (put in by hand before)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, "w").close()
    fail, journal = os.path.join(tmp, "fix-fail"), os.path.join(tmp, "journal.txt")
    open(os.path.join(tmp, "helper.log"), "w").close()
    with open(os.path.join(tmp, "installed.json"), "w") as f:  # (Hand Tracker up to date: not restarted meanwhile)
        json.dump({"commit": NEW, "installedAt": time.time()}, f)
    HT["recording"] = False
    HT["down_until"] = 0  # (a restart the service before asked for, as it updated Hand Tracker, is over: it answers again)
    node, port = start_node(tmp, gh, ht, extra=dict(HT_CLUSTER_SIM_ROOT=sim_root, HT_CLUSTER_SIM_FIXES=sim_fixes, HT_TEST_FIXES_PY=fixes_py,
                                                     HT_TEST_FIX_FAIL=fail, HT_CLUSTER_SIM_JOURNAL=journal))
    mod = lambda: module(port, "fixes")
    setting = lambda m, key: next((s.get("value") for s in m.get("settings", []) if s["key"] == key), None)
    state = lambda m, script: next((f["state"] for f in (m.get("status") or {}).get("fixes", []) if f["script"] == script), None)
    hidden = lambda m, action: next((a["hidden"] for a in m.get("actions", []) if a["name"] == action), None)
    there = lambda script: all(os.path.exists(p) for p in marks[script])
    poke = lambda: ask(port, "POST", "/api/action", {"module": "fixes", "action": "retry"})  # (a look now, not in a minute)
    try:
        m = wait_for(lambda: state(mod(), "freeze-restart") == "On" and mod(), 20) or mod()
        check("Fixes: one put in by hand shows on", setting(m, "freezeRestart") is True, m.get("status"))
        check("...the others are off on a new Pi", all(setting(m, k) is False for k in ("wifiWatchdog", "tailscaleWatchdog", "networkTuning"))
              and all(state(m, s) == "Off" for s in ("wifi-watchdog", "tailscale-watchdog", "network-tuning")), m.get("status"))
        check("...nothing was put in by itself, nor the one put in by hand run again", not any(l.startswith("fix-") for l in helper_lines(tmp)), helper_lines(tmp))
        check("...and the Wi-Fi test button is hidden while the Wi-Fi recovery is off", hidden(m, "testWifi") is True, m.get("actions"))
        code, _ = ask(port, "POST", "/api/action", {"module": "fixes", "action": "testWifi"})
        check("...and refused", code == 409 and "wifi-test" not in helper_lines(tmp), code)

        HT["recording"] = True
        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "wifiWatchdog", "value": True})
        w = wait_for(lambda: state(mod(), "wifi-watchdog") == "Waiting: recording", 20)
        check("A fix switched on waits while Hand Tracker records", bool(w) and not there("wifi-watchdog") and not any(l.startswith("fix-install") for l in helper_lines(tmp)),
              (state(mod(), "wifi-watchdog"), helper_lines(tmp)))
        HT["recording"] = False
        poke()
        m = wait_for(lambda: state(mod(), "wifi-watchdog") == "On" and mod(), 30) or mod()
        check("...then it's put in", "fix-install wifi-watchdog" in helper_lines(tmp) and there("wifi-watchdog"), (m.get("status"), helper_lines(tmp)))
        check("...and the Wi-Fi test button shows", hidden(m, "testWifi") is False, m.get("actions"))

        with open(journal, "w") as f:
            f.write("Reloading the Wi-Fi driver now, as asked (a test).\nThe Wi-Fi driver is reloaded: rmmod + modprobe.\nBack on TestNet 4 s after the reload.\n")
        code, d = ask(port, "POST", "/api/action", {"module": "fixes", "action": "testWifi"})
        check("The Wi-Fi recovery's test asks the root helper", code == 200 and "wifi-test" in helper_lines(tmp), (code, d))
        time.sleep(6)
        poke()
        r = wait_for(lambda: ((mod().get("status") or {}).get("test") or {}).get("result"), 20)
        check("...and says how it went", r == "Back on TestNet 4 s after the reload.", r)

        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "wifiWatchdog", "value": False})
        m = wait_for(lambda: state(mod(), "wifi-watchdog") == "Off" and mod(), 30) or mod()
        check("A fix switched off is taken away", "fix-remove wifi-watchdog" in helper_lines(tmp) and not there("wifi-watchdog"), (m.get("status"), helper_lines(tmp)))
        time.sleep(1.5)
        check("...and stays off (not taken for one put in by hand)", setting(mod(), "wifiWatchdog") is False and not there("wifi-watchdog"))

        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "tailscaleWatchdog", "value": True})
        wait_for(lambda: state(mod(), "tailscale-watchdog") == "On", 30)
        with open(os.path.join(sim_fixes, "tailscale-watchdog.sh"), "a") as f:
            f.write("# version 2\n")
        poke()
        again = wait_for(lambda: helper_lines(tmp).count("fix-install tailscale-watchdog") == 2 and state(mod(), "tailscale-watchdog") == "On", 30)
        check("A fix whose script changed in a newer build is put in again", bool(again), helper_lines(tmp))
        check("...and one put in by hand isn't, while its script is the same", "fix-install freeze-restart" not in helper_lines(tmp), helper_lines(tmp))

        with open(fail, "w") as f:
            f.write("network-tuning")
        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "networkTuning", "value": True})
        m = wait_for(lambda: (state(mod(), "network-tuning") or "").startswith("Didn't go in") and mod(), 30) or mod()
        warns = (m.get("status") or {}).get("warnings") or []
        check("A fix that didn't go in says why", any(w.startswith("Network tuning: Didn't go in") and "nft" in w for w in warns), warns)
        check("...with a button to try again", hidden(m, "retry") is False, m.get("actions"))
        tries = helper_lines(tmp).count("fix-install network-tuning")
        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "tailscaleWatchdog", "value": True})  # (a look, not a retry)
        time.sleep(2)
        check("...and isn't tried again by itself straight away", helper_lines(tmp).count("fix-install network-tuning") == tries, helper_lines(tmp))
        os.remove(fail)
        poke()
        m = wait_for(lambda: state(mod(), "network-tuning") == "On" and mod(), 30) or mod()
        check("...until that button is pressed", there("network-tuning") and hidden(m, "retry") is True, (m.get("status"), m.get("actions")))
        # USB power: in effect at the Pi's next restart (this start's boot ID, the supply the Pi takes it has and the
        # firmware's word standing in)
        sim = lambda rel, data: (os.makedirs(os.path.dirname(os.path.join(sim_root, rel)), exist_ok=True),
                                 open(os.path.join(sim_root, rel), "wb").write(data))
        sim("proc/sys/kernel/random/boot_id", b"boot-1\n")
        sim("proc/device-tree/chosen/power/max_current", (3000).to_bytes(4, "big"))
        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "usbCurrent", "value": True})
        m = wait_for(lambda: state(mod(), "usb-current") == "On" and mod(), 30) or mod()
        warns = (m.get("status") or {}).get("warnings") or []
        check("USB power put in: until the Pi restarts, it says to restart it", "fix-install usb-current" in helper_lines(tmp) and
              any(w.startswith("USB power: restart this device") for w in warns), (m.get("status"), helper_lines(tmp)))
        check("...and shows the supply the Pi takes it has, and the USB ports' limit now", "the device takes its supply as 3 A, USB limited to 0.6 A" in (m.get("status") or {}).get("summary", ""),
              (m.get("status") or {}).get("summary"))
        sim("proc/sys/kernel/random/boot_id", b"boot-2\n")  # (restarted: the bootloader takes the supply as 5 A, the ports have 1.6 A)
        sim("proc/device-tree/chosen/power/max_current", (5000).to_bytes(4, "big"))
        sim("run/ht-sim-usb-current", b"1")
        poke()
        m = wait_for(lambda: not any(w.startswith("USB power") for w in (mod().get("status") or {}).get("warnings") or []) and mod(), 30) or mod()
        check("...restarted: no more warning, the supply taken as 5 A, the ports up to 1.6 A", not any(w.startswith("USB power") for w in (m.get("status") or {}).get("warnings") or []) and
              "the device takes its supply as 5 A, USB up to 1.6 A" in (m.get("status") or {}).get("summary", ""), m.get("status"))
        ask(port, "POST", "/api/settings", {"module": "fixes", "key": "usbCurrent", "value": False})
        m = wait_for(lambda: state(mod(), "usb-current") == "Off" and mod(), 30) or mod()
        check("...switched off: taken away, and a restart asked for again", "fix-remove usb-current" in helper_lines(tmp) and
              any(w.startswith("USB power: restart this device") for w in (m.get("status") or {}).get("warnings") or []), m.get("status"))

        _, d = ask(port)
        texts = " | ".join(e["text"] for e in d.get("events", []))
        check("Its events say what happened", all(t in texts for t in ("Freeze restart was on this device already", "Wi-Fi recovery put in", "Wi-Fi recovery taken off",
                                                                         "Tailscale recovery updated", "Network tuning didn't go in", "Wi-Fi recovery test: Back on TestNet",
                                                                         "USB power put in")), texts)
    finally:
        node.terminate()
        node.wait(10)

    # A Pi whose service's update didn't bring the scripts (the first update to a version with fixes is done
    # by the root helper from before): the root helper fetches them for that version. A copy of the code
    # run as it is ("dev") hasn't got them.
    for version, expect in ((NEW, "On"), (None, fixes.NOT_HERE)):
        empty = os.path.join(tmp, "sim-fixes-" + (version or "dev")[:5])
        os.makedirs(empty)
        open(os.path.join(tmp, "helper.log"), "w").close()
        node, port = start_node(tmp, gh, ht, version=version, extra=dict(HT_CLUSTER_SIM_ROOT=os.path.join(tmp, "sim-root-" + (version or "dev")[:5]),
                                                                          HT_CLUSTER_SIM_FIXES=empty, HT_TEST_FIXES_PY=fixes_py, HT_TEST_FIX_FAIL=fail))
        try:
            ask(port, "POST", "/api/settings", {"module": "fixes", "key": "tailscaleWatchdog", "value": True})
            got = wait_for(lambda: state(module(port, "fixes"), "tailscale-watchdog") == expect, 30)
            asked = "fix-install tailscale-watchdog" in helper_lines(tmp)
            if version:
                check("A build's service without the scripts has the root helper fetch them, then it's put in", bool(got) and asked, (state(module(port, "fixes"), "tailscale-watchdog"), helper_lines(tmp)))
            else:
                check("A copy of the code without them says so, and asks nothing", bool(got) and not asked, (state(module(port, "fixes"), "tailscale-watchdog"), helper_lines(tmp)))
        finally:
            node.terminate()
            node.wait(10)


def raw(port, path, headers=None, method="GET", data=None):
    """A request as a browser makes it (without the app's header unless it's given): (status, headers, bytes)."""
    h = {"Host": "127.0.0.1:%d" % port}
    h.update(headers or {})
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def test_cert(tmp):
    """A certificate for 127.0.0.1 made here (openssl), standing in for Tailscale's: (cert, key) or None."""
    openssl = shutil.which("openssl")
    if not openssl:
        return None
    cert, key = os.path.join(tmp, "web-cert.pem"), os.path.join(tmp, "web-key.pem")
    p = subprocess.run([openssl, "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], capture_output=True, text=True)
    return (cert, key) if p.returncode == 0 and os.path.exists(cert) else None


def check_web(tmp, gh, ht):
    """Use from hand-tracker.com (modules/web.py): off until switched on; then an HTTPS address of its own, which takes
    the cluster's requests from that site's page (asked first by the browser: CORS) and from nowhere else, and only
    /api/; closed again when switched off."""
    import ssl
    made = test_cert(tmp)
    if not made:
        check("Use from hand-tracker.com (skipped: no openssl here to make a test certificate)", True)
        return
    cert, key = made
    site = "https://hand-tracker.test"
    web_port = free_port()
    node, port = start_node(tmp, gh, ht, extra=dict(HT_CLUSTER_WEB_CERT=cert, HT_CLUSTER_WEB_KEY=key, HT_CLUSTER_WEB_ORIGIN=site,
                                                   HT_CLUSTER_WEB_PORT=str(web_port)))
    ctx = ssl.create_default_context(cafile=cert)

    def web(method="GET", path="/api/node", headers=None, body=None):
        h = {"Host": "127.0.0.1:%d" % web_port}
        h.update(headers or {})
        data = json.dumps(body).encode() if body is not None else None
        if data is not None:
            h.setdefault("Content-Type", "application/json")
        req = urllib.request.Request("https://127.0.0.1:%d%s" % (web_port, path), data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=10, context=ctx) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read()

    def opened():
        try:
            socket.create_connection(("127.0.0.1", web_port), timeout=1).close()
            return True
        except OSError:
            return False
    try:
        m = module(port, "web")
        time.sleep(1.5)
        check("Use from hand-tracker.com is off until it's switched on: no HTTPS address", m.get("on") is False and not opened(), (m, opened()))
        ask(port, "POST", "/api/settings", {"module": "web", "on": True})
        check("Switched on, it opens its HTTPS address (with the device's certificate)", bool(wait_for(opened, 20)))
        st = wait_for(lambda: (module(port, "web").get("status") or {}).get("link"), 10) or {}
        check("...and says where hand-tracker.com reaches it, with the link to open there",
              st.get("url") == "https://hand-tracker.com/cluster.html#via=127.0.0.1:%d" % web_port, module(port, "web").get("status"))
        code, h, _ = web("OPTIONS", headers={"Origin": site, "Access-Control-Request-Method": "POST",
                                             "Access-Control-Request-Headers": "content-type,x-ht-cluster,x-ht-cluster-to",
                                             "Access-Control-Request-Private-Network": "true"})
        allowed = (h.get("Access-Control-Allow-Headers") or "").lower()
        check("A browser asking first for hand-tracker.com's page is told yes (its headers, and a request to a private address)",
              code == 204 and h.get("Access-Control-Allow-Origin") == site and "x-ht-cluster" in allowed and "x-ht-cluster-to" in allowed
              and h.get("Access-Control-Allow-Private-Network") == "true", (code, h))
        code, h, data = web(headers={"Origin": site, "X-HT-Cluster": "1"})
        d = json.loads(data or b"{}")
        check("hand-tracker.com's page reads the device, and may read the answer", code == 200 and h.get("Access-Control-Allow-Origin") == site
              and any(x.get("name") == "web" for x in d.get("modules", [])), (code, h))
        code, h, _ = web("POST", "/api/settings", headers={"Origin": site, "X-HT-Cluster": "1"}, body={"module": "health", "key": "power", "value": "battery"})
        check("...and changes it as the app does", code == 200 and h.get("Access-Control-Allow-Origin") == site, (code, h))
        code, h, data = web(path="/api/rig/page?path=%2Fapi%2Fstate", headers={"Origin": site, "X-HT-Cluster": "1"})
        check("...and a rig's device settings page there reads Hand Tracker's state through it, seeing that it's Hand Tracker's answer",
              code == 200 and h.get("X-HT-Rig") == "1" and "X-HT-Rig" in (h.get("Access-Control-Expose-Headers") or "")
              and bool(json.loads(data or b"{}").get("cameras")), (code, h))
        code, h, _ = web("OPTIONS", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
        check("Another site's page is told no when its browser asks first", code == 403 and not h.get("Access-Control-Allow-Origin"), (code, h))
        code, h, _ = web(headers={"Origin": "https://evil.example", "X-HT-Cluster": "1"})
        check("...and refused if it asks all the same", code == 403 and not h.get("Access-Control-Allow-Origin"), (code, h))
        code, _, _ = web(headers={"Origin": site})
        check("A request without the app's header is refused there too", code == 403, code)
        code, _, _ = web(headers={"Origin": site, "X-HT-Cluster": "1", "Host": "evil.example:%d" % web_port})
        check("...as is one naming another host", code == 403, code)
        code, _, _ = web(path="/", headers={"Origin": site})
        check("Only the cluster's requests are there, not the page", code == 404, code)
        req = urllib.request.Request("http://127.0.0.1:%d/api/node" % port, method="OPTIONS", headers={"Origin": site, "Access-Control-Request-Method": "GET"})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                plain = (r.status, r.headers.get("Access-Control-Allow-Origin"))
        except urllib.error.HTTPError as e:
            plain = (e.code, e.headers.get("Access-Control-Allow-Origin"))
        check("The usual port never tells a web page yes", plain[0] != 204 and not plain[1], plain)
        ask(port, "POST", "/api/settings", {"module": "web", "on": False})
        check("Switched off, its HTTPS address closes again", bool(wait_for(lambda: not opened(), 20)))
    finally:
        node.terminate()


def check_installs(tmp, gh, ht):
    """Hand Tracker's apps on this device (modules/installs.py): which are here and which aren't; one put in from its
    Install button (the root helper's install-app), then listed as here; one that's here already left as it is."""
    apps = os.path.join(tmp, "sim-apps.txt")
    with open(apps, "w") as f:
        f.write("hand-tracker,cluster-call")
    node, port = start_node(tmp, gh, ht, extra=dict(HT_CLUSTER_SIM_APPS=apps))
    try:
        st = wait_for(lambda: (module(port, "installs").get("status") or {}).get("apps"), 15) and module(port, "installs")["status"]
        here = [a["slug"] for a in (st or {}).get("apps", []) if a["here"]]
        check("Hand Tracker's apps: the ones here and the ones not, each of the ten",
              bool(st) and len(st["apps"]) == 10 and here == ["hand-tracker", "cluster-call"] and st.get("canInstall") is True
              and st["summary"].startswith("Not here yet: Hand Mouse, Remote Recording, Recording Converter, 3D Models, Plant & Fungus Namer, Sign Reader, Recipe Builder, Cluster."), st)
        names = [a["name"] for a in module(port, "installs").get("actions", [])]
        check("...each with its Install button (the page shows only the ones not here)", "install-hand-mouse" in names and "install-cluster-call" in names, names)
        code, d = ask(port, "POST", "/api/action", {"module": "installs", "action": "install-hand-mouse"})
        check("...Install puts it in from the latest build (the root helper's install-app)", code == 200 and "Putting in Hand Mouse" in str(d.get("message")), (code, d))
        done = wait_for(lambda: "install-app hand-mouse" in " ".join(helper_lines(tmp)) and any(
            a["slug"] == "hand-mouse" and a["here"] for a in (module(port, "installs").get("status") or {}).get("apps", [])), 20)
        st = module(port, "installs").get("status") or {}
        check("...then it's listed as here", bool(done) and "Hand Mouse" not in st.get("summary", "") and not st.get("doing"), st)
        code, d = ask(port, "POST", "/api/action", {"module": "installs", "action": "install-cluster-call"})
        check("...one that's here already is left as it is", code == 200 and "here already" in str(d.get("message"))
              and "install-app cluster-call" not in " ".join(helper_lines(tmp)), (code, d))
    finally:
        node.terminate()


def check_page(tmp, gh, ht):
    """The Cluster page in a browser: the Pi serves it itself (only its own files, never in another site's
    frame), passes the page's requests for another Pi of the cluster on, and gives one-time download links."""
    a_port, b_port = free_port(), free_port()
    a, _ = start_node(tmp, gh, ht, port=a_port, extra={"HT_CLUSTER_SIM_NAME": "alpha", "HT_CLUSTER_SIM_PEERS": "127.0.0.1:%d" % b_port,
                                                        "HT_CLUSTER_STATE": os.path.join(tmp, "state-alpha"), "HT_CLUSTER_JOBS_DIR": os.path.join(tmp, "jobs-alpha")})
    # (beta's Hand Tracker not answering: nothing listens where it's asked)
    b, _ = start_node(tmp, gh, "http://127.0.0.1:%d" % free_port(), port=b_port, extra={"HT_CLUSTER_SIM_NAME": "beta", "HT_CLUSTER_SIM_PEERS": "127.0.0.1:%d" % a_port,
                                                       "HT_CLUSTER_STATE": os.path.join(tmp, "state-beta"), "HT_CLUSTER_JOBS_DIR": os.path.join(tmp, "jobs-beta")})
    try:
        code, hd, body = raw(a_port, "/")
        check("The Pi serves the Cluster page to a browser (no app header needed for the page)",
              code == 200 and hd.get("Content-Type", "").startswith("text/html") and b"<title>Cluster</title>" in body, (code, hd.get("Content-Type")))
        check("...saying which Pi served it", b'<meta name="ht-cluster-page" content="alpha" />' in body, body[:300])
        code, _, old = raw(a_port, "/pi-cluster.html")
        check("...at its name from before the rename too (/pi-cluster.html, as a bookmark may have it)", code == 200 and old == body, code)
        check("...never inside another site's page", "frame-ancestors 'none'" in (hd.get("Content-Security-Policy") or "") and hd.get("X-Frame-Options") == "DENY",
              dict(hd))
        with open(os.path.join(HERE, "..", "cluster.js"), "rb") as f:
            want = f.read()
        code, hd, body = raw(a_port, "/cluster.js")
        check("...and the files it loads", code == 200 and body == want and hd.get("Content-Type", "").startswith("text/javascript") and
              raw(a_port, "/models/kinds.js")[0] == 200 and raw(a_port, "/favicon.png")[1].get("Content-Type") == "image/png", (code, hd.get("Content-Type")))
        code, hd, body = raw(a_port, "/remote-client.html")
        check("...Remote Recording's device settings page too (in a rig's card), only in its own page's frame",
              code == 200 and b"<h1>Device settings</h1>" in body and "frame-ancestors 'self'" in (hd.get("Content-Security-Policy") or "")
              and hd.get("X-Frame-Options") == "SAMEORIGIN" and all(raw(a_port, "/" + f)[0] == 200 for f in PAGE if f.endswith(".js")), (code, dict(hd)))
        others = [raw(a_port, p)[0] for p in ("/ht_cluster.py", "/README.md", "/../README.md", "/%2e%2e/README.md", "/node/ht_cluster.py", "/index.js")]
        check("...but nothing else", all(c == 404 for c in others), others)
        check("A page asked for under another name is refused", raw(a_port, "/", {"Host": "evil.example:47830"})[0] == 403)
        check("...and only fetched (a POST to it is refused)", raw(a_port, "/", method="POST", data=b"x")[0] == 405)
        check("The API still wants the app's header (sent by the page itself)", raw(a_port, "/api/node")[0] == 403)
        code, d = ask(a_port, "GET", "/api/peers")
        check("The Pi lists the other Pis it sees", code == 200 and [p["ip"] for p in d.get("peers", [])] == ["127.0.0.1:%d" % b_port], d)

        # Passed on to another Pi (X-HT-Cluster-To)
        code, d = ask(a_port, "GET", "/api/node", headers={"X-HT-Cluster-To": "127.0.0.1:%d" % b_port})
        check("A request for another Pi is passed on to it", code == 200 and d.get("name") == "beta", (code, d.get("name")))
        code, d = ask(a_port, "GET", "/api/node", headers={"X-HT-Cluster-To": "127.0.0.1:%d" % a_port})
        check("...one naming the Pi itself is answered there", code == 200 and d.get("name") == "alpha", (code, d.get("name")))
        code, _ = ask(a_port, "POST", "/api/settings", {"module": "health", "key": "power", "value": "battery"}, headers={"X-HT-Cluster-To": "127.0.0.1:%d" % b_port})
        b_power = next((s.get("value") for s in module(b_port, "health").get("settings", []) if s["key"] == "power"), None)
        a_power = next((s.get("value") for s in module(a_port, "health").get("settings", []) if s["key"] == "power"), None)
        check("...a change too (its body passed on as it is), made there and not here", code == 200 and b_power == "battery" and a_power != "battery", (code, b_power, a_power))
        refused = [ask(a_port, "GET", "/api/node", headers={"X-HT-Cluster-To": t})[0] for t in ("8.8.8.8", "example.com", "100.64.0.1", "127.0.0.1:0")]
        check("...but never anywhere that isn't a Pi of the cluster", all(c == 403 for c in refused), refused)
        code, d = ask(a_port, "GET", "/api/node", headers={"X-HT-Cluster-To": "127.0.0.1:%d" % free_port()})
        check("...and a Pi that doesn't answer is said to", code == 502 and "No answer" in d.get("error", ""), (code, d))

        # A rig's device settings page (in its card, in a browser): its requests to Hand Tracker on a device, through the
        # device's service (modules/rig.py route_page)
        app = {"X-HT-Cluster": "1"}
        page = lambda path: "/api/rig/page?path=" + urllib.parse.quote(path, safe="")
        code, hd, body = raw(a_port, page("/api/state"), app)
        check("A rig's device settings page reads Hand Tracker's state through the device's service, marked as Hand Tracker's answer",
              code == 200 and hd.get("X-HT-Rig") == "1" and bool(json.loads(body).get("cameras")), (code, dict(hd), body[:200]))
        code, hd, body = raw(b_port, page("/api/state"), {**app, "X-HT-Cluster-To": "127.0.0.1:%d" % a_port})
        check("...through another device too (passed on, its mark with it)", code == 200 and hd.get("X-HT-Rig") == "1" and bool(json.loads(body).get("cameras")),
              (code, dict(hd)))
        code, hd, body = raw(a_port, page("/api/take?f=take%201.mp4&at=0"), app)
        check("...a take's piece, byte for byte", code == 200 and body == TAKE_PIECE and hd.get("Content-Type") == "video/mp4", (code, dict(hd), len(body)))
        sent = {"action": "sentry", "sentry": {"armed": HT["armed"]}}
        code, hd, body = raw(a_port, page("/api/command"), {**app, "Content-Type": "application/json"}, "POST", json.dumps(sent).encode())
        check("...and sends it a command", code == 200 and hd.get("X-HT-Rig") == "1" and HT["commands"][-1] == sent, (code, body, HT["commands"][-1:]))
        refused = [raw(a_port, page(p), app)[0] for p in ("/api/model/start", "/api/state/../x", "/api/take?f=../../etc/passwd&at=0", "http://evil.example/api/state")]
        refused.append(raw(a_port, page("/api/state"), {**app, "Content-Type": "application/json"}, "POST", b"{}")[0])
        check("...but nothing the page doesn't ask (a 3D model's build, a made-up path, a state that's sent)", all(c == 400 for c in refused), refused)
        check("...and not without the app's header", raw(a_port, page("/api/state"))[0] == 403)
        code, hd, body = raw(a_port, page("/api/state"), {**app, "X-HT-Cluster-To": "127.0.0.1:%d" % b_port})
        check("A device whose Hand Tracker doesn't answer says so, not as Hand Tracker's answer",
              code == 502 and not hd.get("X-HT-Rig") and "isn't answering" in json.loads(body).get("error", ""), (code, dict(hd), body[:200]))
        ask(a_port, "POST", "/api/settings", {"module": "rig", "on": False})
        code, hd, body = raw(a_port, page("/api/state"), app)
        check("...as does one whose camera rig module is off", code == 409 and not hd.get("X-HT-Rig") and "off" in json.loads(body).get("error", ""), (code, body[:200]))
        ask(a_port, "POST", "/api/settings", {"module": "rig", "on": True})

        # One-time download links
        for p in ("/api/download", "http://evil.example/api/node", "/api/x/../../etc/passwd", "/api/node\r\nX: y", "relative"):
            code, _ = ask(a_port, "POST", "/api/ticket", {"path": p})
            if code != 400:
                break
        check("A download link is only made for one of the service's own requests", code == 400, (p, code))
        code, _ = ask(a_port, "POST", "/api/ticket", {"path": "/api/jobs/zip-file?job=x&whole=1", "to": "8.8.8.8"})
        check("...on a Pi of the cluster", code == 403, code)
        code, d = ask(a_port, "POST", "/api/ticket", {"path": "/api/jobs/zip-file?job=nothing&whole=1", "to": "127.0.0.1:%d" % b_port})
        url = d.get("url", "")
        first = raw(a_port, url)
        second = raw(a_port, url)
        check("A link is followed without the app's header (the request it stands for is made: here, a job that isn't there)",
              code == 200 and url.startswith("/api/download?ticket=") and first[0] == 404 and b"No such" in first[2], (code, d, first[0], first[2][:100]))
        check("...once only", second[0] == 410, second[0])
        check("...and a made-up one goes nowhere", raw(a_port, "/api/download?ticket=madeup")[0] == 410 and raw(a_port, "/api/download")[0] == 410)
    finally:
        for p in (a, b):
            p.terminate()
            p.wait(10)


def main():
    tmp = tempfile.mkdtemp(prefix="ht-cluster-test-")
    with open(os.path.join(tmp, "fake-helper.py"), "w") as f:
        f.write(FAKE_HELPER)
    with open(os.path.join(tmp, "installed.json"), "w") as f:
        json.dump({"commit": OLD, "installedAt": time.time() - 86400}, f)
    _, gh = serve(FakeGitHub)
    _, ht = serve(FakeHT)
    HT["recording"] = True
    node, port = start_node(tmp, gh, ht)
    try:
        # Who may ask
        code, _ = ask(port, headers={"X-HT-Cluster": "0"})
        check("A request without the app's header is refused", code == 403, code)
        code, _ = ask(port, headers={"Host": "evil.example:47830"})
        check("A request naming another host is refused", code == 403, code)
        code, _ = ask(port, "POST", "/api/settings", None, {"Content-Type": "text/plain"})
        check("A change that isn't JSON is refused", code in (400, 415), code)
        code, d = ask(port)
        names = [m["name"] for m in d.get("modules", [])]
        check("It describes itself with its modules in order", code == 200 and names[:4] == ["health", "wifi", "rig", "updates"], names)

        # Switches and settings
        ask(port, "POST", "/api/settings", {"module": "health", "on": False})
        check("A module turned off says so", module(port, "health").get("on") is False)
        code, _ = ask(port, "POST", "/api/action", {"module": "health", "action": "x"})
        check("An off module's buttons are refused", code == 409, code)
        ask(port, "POST", "/api/settings", {"module": "health", "on": True})
        ask(port, "POST", "/api/settings", {"module": "health", "key": "power", "value": "battery"})
        h = wait_for(lambda: (module(port, "health").get("status") or {}).get("power", {}).get("source") == "battery" and module(port, "health"))
        check("Power set to battery for this Pi", bool(h), module(port, "health"))
        code, _ = ask(port, "POST", "/api/settings", {"module": "health", "key": "power", "value": "nuclear"})
        check("A setting can't take a value it doesn't offer", code == 400, code)
        rig = wait_for(lambda: (module(port, "rig").get("status") or {}).get("app") == "running" and module(port, "rig"))
        check("The rig module sees Hand Tracker recording, its camera and Sentry",
              bool(rig) and rig["status"].get("recording") and rig["status"].get("sentry") and len(rig["status"].get("cameras", [])) == 1,
              rig and rig.get("status"))
        check("...and its room as Hand Tracker works it out: free space and the time of takes it leaves (a warning when that's low)",
              bool(rig) and "about 40 minutes of takes" in (rig["status"].get("space") or "") and any("Little room left" in w for w in rig["status"].get("warnings") or []),
              rig and rig.get("status"))

        # Hand Tracker's update waits while it records, then goes in
        waiting = wait_for(lambda: (module(port, "updates").get("status") or {}).get("handTracker", {}).get("state") == "Waiting: recording", 20)
        check("A new Hand Tracker waits while it's recording", bool(waiting), (module(port, "updates").get("status") or {}).get("handTracker"))
        check("Nothing was installed while it recorded", "install-hand-tracker" not in helper_log(tmp), helper_log(tmp))
        summary = (module(port, "updates").get("status") or {}).get("summary") or ""
        check("...and its summary says how many commits behind Hand Tracker is (GitHub's compare)", "waiting: recording (3 commits behind)" in summary, summary)
        HT["recording"] = False
        ask(port, "POST", "/api/action", {"module": "updates", "action": "check"})
        done = wait_for(lambda: (module(port, "updates").get("status") or {}).get("handTracker", {}).get("state") == "Up to date", 60)
        check("Once it stopped recording, Hand Tracker updated", bool(done) and "install-hand-tracker" in helper_log(tmp),
              ((module(port, "updates").get("status") or {}).get("handTracker"), helper_log(tmp)))
        actions = [c.get("action") for c in HT["commands"]]
        check("Hand Tracker was restarted, then Sentry turned back on", actions[-2:] == ["restartApp", "sentry"] and HT["armed"], HT["commands"])
        _, d = ask(port)
        texts = " | ".join(e["text"] for e in d.get("events", []))
        check("Its events say so", "Hand Tracker updated to bbbbbbb" in texts and "Sentry turned back on" in texts, texts)

        # Raspberry Pi OS
        os_state = wait_for(lambda: (module(port, "updates").get("status") or {}).get("os", {}).get("rebootNeeded"), 30)
        warns = (module(port, "updates").get("status") or {}).get("warnings") or []
        check("OS updates went in, and it asks for a restart", bool(os_state) and any("Restart this device" in w for w in warns) and "os-upgrade" in helper_log(tmp), warns)
        HT["recording"] = True
        code, d = ask(port, "POST", "/api/action", {"module": "updates", "action": "reboot"})
        check("Restart this Pi is refused while recording", code == 409, (code, d))
        HT["recording"] = False
        code, d = ask(port, "POST", "/api/action", {"module": "updates", "action": "reboot"})
        check("Restart this Pi asks the root helper", code == 200 and "reboot" in helper_log(tmp), (code, d))
        check("GitHub was asked again with the release's ETag (free when unchanged)", GH["requests"].count("/repos/%s/releases/tags/latest-build" % REPO) >= 2)
    finally:
        node.terminate()
        node.wait(10)

    # The service updating itself (with Hand Tracker out of date too: that's left to the new one)
    with open(os.path.join(tmp, "installed.json"), "w") as f:
        json.dump({"commit": OLD, "installedAt": time.time() - 86400}, f)
    open(os.path.join(tmp, "helper.log"), "w").close()
    node2, port2 = start_node(tmp, gh, ht, version=OLD)
    try:
        code = node2.wait(30)
        out = node2.stdout.read()
        check("An old service updates itself, then ends for systemd to restart it", code == 0 and "update-cluster" in helper_log(tmp), (code, out[-500:]))
        check("...without starting Hand Tracker's update as it ends", "install-hand-tracker" not in helper_log(tmp), helper_log(tmp))
    except subprocess.TimeoutExpired:
        node2.terminate()
        check("An old service updates itself, then ends for systemd to restart it", False, "still running")

    # The service follows main's newest commit, not the latest build (the user, 2026-12-17: "Can you make cluster
    # refresh updates faster?" -> "Also drop the 30-min wait")
    GH["main"] = MAIN
    open(os.path.join(tmp, "helper.log"), "w").close()
    node3, _ = start_node(tmp, gh, ht, version=NEW, extra={"HT_TEST_MAIN": MAIN})
    try:
        code = node3.wait(30)
        check("A service on the latest build still updates itself when main has a newer commit (no build waited for)",
              code == 0 and "update-cluster" in helper_log(tmp), (code, node3.stdout.read()[-500:]))
        check("...read from GitHub's git server (as git ls-remote reads it), not its API",
              "/%s.git/info/refs?service=git-upload-pack" % REPO in GH["requests"])
    except subprocess.TimeoutExpired:
        node3.terminate()
        check("A service on the latest build still updates itself when main has a newer commit (no build waited for)", False, "still running")
    GH["main"] = None
    open(os.path.join(tmp, "helper.log"), "w").close()
    node4, port4 = start_node(tmp, gh, ht, version=NEW)
    try:
        st = wait_for(lambda: ((module(port4, "updates").get("status") or {}).get("cluster") or {}).get("state") == "Up to date"
                      and (module(port4, "updates").get("status") or {}).get("main", {}).get("error") and module(port4, "updates"), 30) or {}
        check("...and when GitHub's git server can't be read, the latest build is what it follows (no update, no harm)",
              bool(st) and "update-cluster" not in helper_log(tmp), (st.get("status") if st else None, helper_log(tmp)))
    finally:
        node4.terminate()
        node4.wait(10)
    GH["main"] = NEW

    # The Pi fixes
    check_fixes(tmp, gh, ht)

    # The Cluster page in a browser
    check_page(tmp, gh, ht)

    # Use from hand-tracker.com: its own HTTPS address
    check_web(tmp, gh, ht)

    # Hand Tracker's apps on this device: the missing ones put in
    check_installs(tmp, gh, ht)

    # The real root helper's downloads (as a user other than root: pointed at the stand-in GitHub)
    loader = importlib.machinery.SourceFileLoader("ht_cluster_root", os.path.join(NODE, "ht-cluster-root"))
    spec = importlib.util.spec_from_loader("ht_cluster_root", loader)
    helper = importlib.util.module_from_spec(spec)
    os.environ.update(HT_CLUSTER_GITHUB_API=gh, HT_CLUSTER_GITHUB_RAW=gh + "/raw", HT_CLUSTER_GITHUB_GIT=gh, HT_CLUSTER_ROOT_DIR=os.path.join(tmp, "root"))
    loader.exec_module(helper)
    try:
        helper.wifi_band("ac")
        refused = False
    except helper.Failed:
        refused = True
    check("The root helper's wifi-band takes one word, a band it knows (a or bg), and refuses another",
          helper.JOBS["wifi-band"][1] == 1 and refused, helper.JOBS.get("wifi-band"))
    asked, real, helper.run = [], helper.run, lambda cmd, timeout, *a, **k: asked.append(cmd) or steps.pop(0)
    said = []
    for last in (0, 4):  # (put back on its old band, or not there either)
        steps = [(0, "a\n36\n", ""), (0, "", ""), (0, "Hand Tracker hotspot\n", ""), (4, "", "Error: it timed out"), (0, "", ""), (last, "", "Error: it timed out")]
        try:
            helper.wifi_band("bg")
        except helper.Failed as e:
            said.append(str(e))
    helper.run = real
    check("...one that doesn't start on its new band: back on the old one, or said that it isn't on there either",
          said == ["it didn't start on 2.4 GHz (Error: it timed out): back on 5 GHz",
                   "it didn't start on 2.4 GHz (Error: it timed out): nor on 5 GHz again just now (its keeper goes on trying)"], said)
    helper.AGAIN = (0.01, 0.01)
    tried = []
    for wrong in ([], [503, "halfway"], [429, 502], [404], [503, 503, 503, 503], ["halfway"] * 4):
        GH["wrong"], n = list(wrong), len(GH["requests"])
        try:
            got = json.loads(helper.fetch(gh + "/repos/%s/compare/%s...%s" % (REPO, OLD, NEW)))["ahead_by"]
        except OSError as e:
            got = getattr(e, "code", None) or str(e)
        tried.append((got, len(GH["requests"]) - n))
        GH["wrong"] = []
    check("A file of an update that doesn't come, or stops halfway, is asked for again (three times in all); one that isn't there isn't",
          tried == [(3, 1), (3, 3), (3, 3), (404, 1), (503, 3), ("it stopped halfway (IncompleteRead)", 3)], tried)
    GH["wrong"] = [503]
    check("...main's newest commit too", helper.main_head() == NEW, GH["requests"][-2:])
    GH["wrong"], n = ["halfway"], len(GH["requests"])
    try:
        got = helper.main_head()
    except helper.Failed as e:
        got = str(e)
    check("...and when that stops halfway", (got, len(GH["requests"]) - n) == (NEW, 2), (got, len(GH["requests"]) - n))
    before = helper.hotspot_names()
    os.makedirs(os.path.dirname(helper.at(helper.LEASES)), exist_ok=True)
    with open(helper.at(helper.LEASES), "w") as f:
        f.write("1798000000 02:00:00:00:00:11 10.42.0.23 Kates-iPhone 01:02:00:00:00:00:11\n1798000000 02:00:00:00:0A:22 10.42.0.24 * *\n"
                "1798000000 02:00:00:00:00:13 10.42.0.25 <b>x</b> *\nnot a line\n")
    check("The root helper's hotspot-names gives the names devices on its own network gave (none before there are any)",
          before == {"names": {}} and helper.hotspot_names() == {"names": {"02:00:00:00:00:11": "Kates-iPhone", "02:00:00:00:00:13": "bxb"}}
          and helper.JOBS["hotspot-names"][1] == 0, (before, helper.hotspot_names()))
    dest = os.path.join(tmp, "x.deb")
    helper.download(gh + "/dl/hand-tracker_1.1.0_arm64.deb", dest, len(DEB), hashlib.sha256(DEB).hexdigest())
    check("A download that matches GitHub's size and SHA-256 is kept", os.path.exists(dest))
    for what, size, sha in (("size", len(DEB) + 1, None), ("SHA-256", len(DEB), "0" * 64)):
        try:
            helper.download(gh + "/dl/hand-tracker_1.1.0_arm64.deb", dest + what, size, sha)
            check("A download with the wrong %s is thrown away" % what, False, "kept")
        except helper.Failed:
            check("A download with the wrong %s is thrown away" % what, not os.path.exists(dest + what) and not os.path.exists(dest + what + ".part"))
    # The Cluster page's files: the same list in the service and its root helper; fetched for a version
    # put in by the helper from before (any system: no folder switch)
    spec = importlib.util.spec_from_file_location("ht_cluster_service", os.path.join(NODE, "ht_cluster.py"))
    service = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(service)
    check("The service and its root helper list the same page files", tuple(service.PAGE_FILES) == tuple(helper.PAGE) == PAGE, (service.PAGE_FILES, helper.PAGE))
    cur_dir = os.path.join(tmp, "root", "opt", "ht-cluster", "current")
    os.makedirs(cur_dir, exist_ok=True)
    with open(os.path.join(cur_dir, "VERSION"), "w") as f:
        f.write(NEW + "\n")
    got = helper.fetch_page()
    same = True
    for p in PAGE:
        with open(os.path.join(HERE, "..", *p.split("/")), "rb") as a:
            try:
                with open(os.path.join(cur_dir, "web", *p.split("/")), "rb") as b:
                    same = same and a.read() == b.read()
            except OSError:
                same = False
    check("A version without the page's files gets them from GitHub for its own commit, checked", got.get("files") == len(PAGE) and same, got)
    check("...once (asked again: nothing to do)", helper.fetch_page().get("unchanged") is True)
    with open(os.path.join(cur_dir, "VERSION"), "w") as f:
        f.write("local\n")
    shutil.rmtree(os.path.join(cur_dir, "web"))
    try:
        helper.fetch_page()
        check("A copy put in by hand (no commit to fetch them for) says so", False, "it fetched something")
    except helper.Missing:
        check("A copy put in by hand (no commit to fetch them for) says so", True)
    shutil.rmtree(os.path.join(tmp, "root", "opt"))
    for name, why in (("rm-rf", "No fix called"), ("wifi-watchdog", "hasn't got the fixes")):
        try:
            helper.fix_install(name)
            check("fix-install refuses %s" % name, False, "it went ahead")
        except helper.Failed as e:
            check("fix-install refuses %s (%s)" % (name, "not a fix" if name == "rm-rf" else "not in this version"), why in str(e), e)
    if os.name == "posix":
        os.makedirs(os.path.join(tmp, "root", "usr", "local", "sbin"), exist_ok=True)
        got = helper.update_cluster()
        cur = os.path.join(tmp, "root", "opt", "ht-cluster", "current")
        ok = got.get("commit") == NEW and open(os.path.join(cur, "VERSION")).read().strip() == NEW and os.path.exists(os.path.join(cur, "modules", "rig.py"))
        check("update-cluster puts the build's files in and switches to them", ok, got)
        check("...and only cluster/node's (nothing outside it)", not os.path.exists(os.path.join(tmp, "root", "evil")) and not os.path.exists(os.path.join(cur, "README.md")))
        same = True
        for f in FIX_SCRIPTS:
            with open(os.path.join(HERE, "..", "pi", f + ".sh"), "rb") as a:
                try:
                    with open(os.path.join(cur, "fixes", f + ".sh"), "rb") as b:
                        same = same and a.read() == b.read()
                except OSError:
                    same = False
        check("...with the Pi fixes from pi/, in fixes/ (and none of pi/'s other scripts)", same and not os.path.exists(os.path.join(cur, "fixes", "hotspot-setup.sh")))
        page_same = True
        for p in PAGE:
            with open(os.path.join(HERE, "..", *p.split("/")), "rb") as a:
                try:
                    with open(os.path.join(cur, "web", *p.split("/")), "rb") as b:
                        page_same = page_same and a.read() == b.read()
                except OSError:
                    page_same = False
        check("...and the Cluster page's files in web/ (and none of the top folder's others)", page_same and not os.path.exists(os.path.join(cur, "web", "index.html")))
        check("...and installs its new self", os.path.exists(os.path.join(tmp, "root", "usr", "local", "sbin", "ht-cluster-root")))
        try:
            helper.fix_install("wifi-watchdog")
            check("A fix's script that stops says why", False, "it went in")
        except helper.Failed as e:  # (run here by a user other than root: the script itself asks for sudo)
            check("A fix's script that stops says why", "sudo" in str(e), e)
        shutil.rmtree(os.path.join(cur, "fixes"))
        path, sha = helper.fix_script("tailscale-watchdog")
        with open(os.path.join(HERE, "..", "pi", "tailscale-watchdog.sh"), "rb") as a:
            want = a.read()
        check("A version without its fixes gets them from GitHub for its own commit, checked",
              open(path, "rb").read() == want and sha == hashlib.sha256(want).hexdigest() and all(os.path.exists(os.path.join(cur, "fixes", f + ".sh")) for f in FIX_SCRIPTS))
        check("Asked again: nothing to do", helper.update_cluster().get("unchanged") is True)
        check_refused(helper, os.path.join(tmp, "root", "opt", "ht-cluster"), lambda: open(os.path.join(cur, "VERSION")).read().strip())
        shutil.rmtree(os.path.join(tmp, "root", "opt"))
        GH["tamper"] = True
        try:
            helper.update_cluster()
            check("A file that isn't what GitHub lists stops the update", False, "it went in")
        except helper.Failed as e:
            check("A file that isn't what GitHub lists stops the update", "didn't come out" in str(e), e)
    else:
        print("SKIP  update-cluster's folder switch (symbolic links: Linux and Macs)")


    # A Windows PC in the cluster (the user, 2026-11-22: "this PC joins as a member"), simulated: its modules
    GH["tamper"] = False
    p, port = start_node(tmp, gh, ht, extra={"HT_CLUSTER_PLATFORM": "windows"})
    try:
        _, d = ask(port)
        mods = {m["name"]: m for m in d.get("modules", [])}
        check("A Windows PC's service has the modules but the Pi fixes", "fixes" not in mods and {"health", "rig", "updates", "jobs", "apps"} <= set(mods), sorted(mods))
        js = (mods.get("jobs") or {}).get("settings", [])
        pr = next((s for s in js if s["key"] == "priority"), {})
        check("...its jobs' priority a choice of its own (Low to High; Below normal at first), not the Pis' high-priority switch",
              [s["key"] for s in js] == ["take", "priority", "withCameras", "onBattery", "home"] and pr.get("value") == "belowNormal"
              and [c[0] for c in pr.get("choices", [])] == ["low", "belowNormal", "normal", "aboveNormal", "high"], js)
        code, _ = ask(port, "POST", "/api/settings", {"module": "jobs", "key": "priority", "value": "aboveNormal"})
        code2, _ = ask(port, "POST", "/api/settings", {"module": "jobs", "key": "priority", "value": "realtime"})
        check("...which takes any of them, and nothing else", code == 200 and code2 == 400
              and next((s["value"] for s in module(port, "jobs")["settings"] if s["key"] == "priority"), None) == "aboveNormal", (code, code2))
        up = mods.get("updates") or {}
        check("...only its own service updated by itself (not Hand Tracker or the system), their buttons hidden",
              [s["key"] for s in up.get("settings", [])] == ["cluster"]
              and all(a["hidden"] for a in up.get("actions", []) if a["name"] in ("updateHandTracker", "updateOS", "reboot"))
              and (up.get("status") or {}).get("summary", "").startswith("This service:"), up)
        st = (mods.get("apps") or {}).get("status") or {}
        check("...and no Transmission until its Linux for it is set up", st.get("canRun") is False and "isn't set up" in st.get("summary", ""), st)
    finally:
        p.terminate()
        p.wait(10)

    # The root helper's Windows part: the service's own update into versions/<commit>, named in current.txt
    if os.name == "nt":
        win_install = os.path.join(tmp, "win-install")
        os.environ.update(HT_CLUSTER_WINDOWS="1", HT_CLUSTER_INSTALL=win_install)
        wl = importlib.machinery.SourceFileLoader("ht_cluster_root_win", os.path.join(NODE, "ht-cluster-root"))
        winhelper = importlib.util.module_from_spec(importlib.util.spec_from_loader("ht_cluster_root_win", wl))
        wl.exec_module(winhelper)
        for k in ("HT_CLUSTER_WINDOWS", "HT_CLUSTER_INSTALL"):
            os.environ.pop(k, None)
        before, older = "0" * 40, "1" * 40
        for v in (before, older):
            os.makedirs(os.path.join(win_install, "versions", v))
        with open(os.path.join(win_install, "current.txt"), "w") as fh:
            fh.write(before + "\n")
        got = winhelper.update_cluster()
        cur = os.path.join(win_install, "versions", NEW)
        with open(os.path.join(win_install, "current.txt")) as fh:
            named = fh.read().strip()
        check("On a Windows PC, update-cluster puts the build's files in versions/<commit> and names it in current.txt",
              got.get("commit") == NEW and named == NEW and os.path.exists(os.path.join(cur, "windows", "launcher.py"))
              and os.path.exists(os.path.join(cur, "winsys.py")) and os.path.exists(os.path.join(cur, "web", "cluster.html")), (got, named))
        check("...keeping the one before, and only that", sorted(os.listdir(os.path.join(win_install, "versions"))) == sorted([before, NEW]),
              os.listdir(os.path.join(win_install, "versions")))
        check("...asked again: nothing to do", winhelper.update_cluster().get("unchanged") is True)
        check_refused(winhelper, win_install, lambda: open(os.path.join(win_install, "current.txt")).read().strip())
        shutil.rmtree(os.path.join(cur, "web"))
        check("...its page's files fetched again for that commit when they're missing", winhelper.fetch_page().get("files") == len(PAGE))
        # (after a start: its files checked against GitHub's list for its commit, a damaged or missing one put back)
        with open(os.path.join(cur, "modules", "rig.py"), "rb") as fh:
            rig_was = fh.read()
        with open(os.path.join(cur, "modules", "rig.py"), "wb") as fh:
            fh.write(rig_was[:100])  # (cut short, as by a power cut)
        os.remove(os.path.join(cur, "winsys.py"))
        got = winhelper.verify_cluster()
        with open(os.path.join(cur, "modules", "rig.py"), "rb") as fh:
            back = fh.read() == rig_was
        check("verify-cluster: a file cut short and one missing are put back as GitHub lists them, the rest left as they are",
              sorted(got.get("repaired") or []) == ["modules/rig.py", "winsys.py"] and back and os.path.exists(os.path.join(cur, "winsys.py"))
              and got.get("checked", 0) > 20, got)
        check("...and asked again: nothing to put back", winhelper.verify_cluster().get("repaired") == [])
        r = subprocess.run([sys.executable, os.path.join(NODE, "ht-cluster-root"), "reboot"], capture_output=True, text=True,
                           env=dict(os.environ, HT_CLUSTER_WINDOWS="1", HT_CLUSTER_INSTALL=win_install))
        check("...and does nothing else there (restarting the PC, say)", r.returncode == 1 and "Not on Windows" in r.stdout, r.stdout)

        # Its launcher: the version current.txt names, as a Windows PC's, started again when it ends; one launcher at a time
        lt = os.path.join(tmp, "launcher-test")
        os.makedirs(os.path.join(lt, "versions", "dev", "windows"))
        for where in (os.path.join(lt, "launcher.py"), os.path.join(lt, "versions", "dev", "windows", "launcher.py")):
            shutil.copyfile(os.path.join(NODE, "windows", "launcher.py"), where)
        with open(os.path.join(lt, "versions", "dev", "ht_cluster.py"), "w") as fh:
            fh.write("import os, time\nwith open(os.path.join(os.environ['HT_CLUSTER_INSTALL'], 'runs.txt'), 'a') as f:\n"
                     "    f.write(os.environ['HT_CLUSTER_PLATFORM'] + ' ' + os.environ['HT_CLUSTER_STATE'] + '\\n')\ntime.sleep(0.5)\n")
        with open(os.path.join(lt, "current.txt"), "w") as fh:
            fh.write("dev\n")
        runs = os.path.join(lt, "runs.txt")
        lp = subprocess.Popen([sys.executable, os.path.join(lt, "launcher.py")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            twice = wait_for(lambda: os.path.exists(runs) and len(open(runs).read().splitlines()) >= 2, 25)
            second = subprocess.run([sys.executable, os.path.join(lt, "launcher.py")], capture_output=True, timeout=20)
            lines = open(runs).read().splitlines() if os.path.exists(runs) else []
            check("The launcher starts the service as a Windows PC's, with its state in its folder, and again when it ends",
                  bool(twice) and all(l == "windows " + os.path.join(lt, "state") for l in lines), lines)
            check("...one launcher at a time (a second ends at once)", second.returncode == 0 and lp.poll() is None, second.returncode)
        finally:
            lp.kill()
            lp.wait(10)
    else:
        print("SKIP  the root helper's Windows part and the launcher (Windows)")

    check_health_units()
    check_update_trial_units()
    check_ftp_share_units()
    check_wifi_units()
    check_waiting_units()
    check_wifi_watchdog_units()
    check_start_join_units()
    check_hotspot_keeper_units()
    check_hotspot_installer()
    check_hotspot_keeper_relayed()
    shutil.rmtree(tmp, ignore_errors=True)
    print("%d/%d checks passed." % (sum(results), len(results)))
    return 0 if all(results) else 1


def check_refused(helper, install, in_use):
    """update-cluster takes main's newest commit itself (nothing from the service), and puts a version in use only if
    its service starts (--selftest): one that doesn't, or a main GitHub doesn't say, leaves the one in use as it is."""
    GH["main"] = BROKEN
    try:
        helper.update_cluster()
        check("update-cluster refuses a version whose service doesn't start (a module with a mistake)", False, "it went in")
    except helper.Failed as e:
        left = sorted(n for n in os.listdir(os.path.join(install, "versions")) if n.startswith(BROKEN))
        check("update-cluster refuses a version whose service doesn't start (a module with a mistake): the one in use kept",
              "didn't start here" in str(e) and "health.py" in str(e) and in_use() == NEW and not left, (str(e), in_use(), left))
    GH["main"] = None
    try:
        helper.update_cluster()
        check("...and one GitHub's git server doesn't say: nothing changed", False, "it went ahead")
    except helper.Failed as e:
        check("...and one GitHub's git server doesn't say: nothing changed", "main's newest commit" in str(e) and in_use() == NEW, (str(e), in_use()))
    GH["main"] = NEW


def check_update_trial_units():
    """updates.py's choice of the Pi that tries a new build first, and the others following (the user, 2026-11-22:
    an idle Pi, no cameras; the others 30 minutes after its check passed, at once since 2026-12-17: "Also drop the
    30-min wait"), with stand-in Pis."""
    spec = importlib.util.spec_from_file_location("updates_unit", os.path.join(NODE, "modules", "updates.py"))
    U = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(U)

    class Mem(dict):
        def save(self):
            pass

    class Node:
        simulate = True

        def __init__(self, name, peers=(), version=OLD):
            self.name, self.version, self.peers, self.mem, self.events = name, version, list(peers), Mem(), []
            self.modules = {}

        def memory(self, module):
            return self.mem

        def cluster(self, fresh=False):
            return [{"name": n, "node": {"modules": [{"name": "updates", "on": True, "status": st}]}} for n, st in self.peers]

        def setting(self, module, key):
            return True

        def event(self, module, text, bad=False):
            self.events.append(text)

    old = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 10 * 86400))
    new = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 600))
    rel = {"commit": NEW, "at": new}
    U.recording = lambda node: getattr(node, "rec", False)

    # GitHub's API asked for the latest build only when the latest build's tag (GitHub's git server, every minute) is
    # a commit not seen yet, else once an hour; every 10 minutes while the git server can't be read (the user,
    # 2026-12-17: "Can you make cluster refresh updates faster?": phones every 10 minutes, the API's 60 an hour shared)
    now = time.time()
    seen = {"release": {"commit": NEW}, "mainCheckedAt": now - 30, "buildTag": NEW}
    due = lambda m, ago: U.release_due(dict(m, checkedAt=now - ago), now)
    check("The latest build's tag unchanged: GitHub's API not asked again for an hour",
          not due(seen, 600) and not due(seen, 3500) and due(seen, 3700))
    moved = dict(seen, buildTag="e" * 40)
    check("...a new build's tag: asked at once (2 minutes after the last ask at most)", due(moved, 130) and not due(moved, 60))
    check("...a new build being put out (no tag yet): not asked (the build before is still the latest)",
          not due(dict(seen, buildTag=""), 600) and due(dict(seen, buildTag=""), 3700))
    check("...GitHub's git server not read: every 10 minutes, as before",
          due(dict(seen, mainError="Couldn't reach"), 700) and not due(dict(seen, mainError="Couldn't reach"), 500)
          and due({"release": {"commit": NEW}}, 700) and not due({"release": {"commit": NEW}}, 500))
    check("...GitHub's API failing: a new build asked for every 10 minutes, not every 2",
          not due(dict(moved, checkError="GitHub answered 403"), 300) and due(dict(moved, checkError="GitHub answered 403"), 700))
    U._state["idle"] = True
    a = Node("alpha", [("beta", {"idle": True})])
    go_a = U.plan(a, rel)
    b = Node("beta", [("alpha", {"idle": True})])
    go_b = U.plan(b, rel)
    check("A new build: of two idle Pis, the first by name tries it first (and says so); the other waits for it",
          go_a == (True, None) and a.mem["trial"]["state"] == "updating" and go_b[0] is False and "alpha tries it first" in go_b[1], (go_a, go_b))
    b.peers = [("alpha", {"idle": True, "trial": dict(a.mem["trial"])})]
    U._state["idle"] = True
    check("...while it's trying, the other doesn't go first itself", U.plan(b, rel)[1] == "alpha tries it first", U.plan(b, rel))
    b.peers = [("alpha", {"trial": {"commit": NEW, "state": "passed", "at": time.time() - 1}})]
    check("...once its check passed, the others put it in at once (no 30 minutes' wait)", U.plan(b, rel) == (True, None), U.plan(b, rel))
    b.peers = [("alpha", {"trial": {"commit": NEW, "state": "failed", "at": time.time() - 3 * 3600, "error": "Hand Tracker didn't answer"}})]
    nope = U.plan(b, rel)
    check("...if its check failed, the others don't put it in by themselves", nope[0] is False and "check of this build failed" in nope[1], nope)
    U._state["idle"] = False
    c = Node("gamma", [("alpha", {"idle": False}), ("pc", {"idle": True, "windows": True})])
    young = U.plan(c, rel)
    check("No idle Pi (a Windows PC never goes first): a new build waits", young[0] is False and "idle device" in young[1] and "trial" not in c.mem, young)
    aged = U.plan(c, {"commit": NEW, "at": old})
    c.rec = True
    rec = U.plan(c, {"commit": NEW, "at": old})
    check("...an older one goes in on a Pi that isn't recording, not on one that is", aged == (True, None) and rec[0] is False, (aged, rec))

    # The first Pi's check: once both parts are in, passed; a module that didn't start fails it
    U.needs = lambda node, r: False
    U.rig = lambda node: None
    a.modules = {"health": types.SimpleNamespace(name="health", error=None)}
    a.version = NEW
    a.mem["trial"] = {"commit": NEW, "state": "updating", "at": time.time()}
    U.trial_progress(a, rel)
    passed = dict(a.mem["trial"])
    a.mem["trial"] = {"commit": NEW, "state": "updating", "at": time.time()}
    a.modules["jobs"] = types.SimpleNamespace(name="jobs", error="ImportError")
    U.trial_progress(a, rel)
    check("The first Pi checks the build once it's in: passed; a module of the service that didn't start fails it",
          passed["state"] == "passed" and a.mem["trial"]["state"] == "failed" and "jobs" in a.mem["trial"]["error"], (passed, a.mem["trial"]))

    # This service doesn't wait for a first Pi's try (the user, 2026-11-25: "Service never waits"); Hand Tracker does
    calls = []
    U.WINDOWS = False
    U.verify = U.check_release = U.note_behind = U.check_os = U.idle = lambda node: False
    U.update_os = lambda node, asked=None: None
    U.ht_outdated = lambda node, r: True
    U.plan = lambda node, r: (False, "no idle device has tried it first yet")
    U.update_cluster = lambda node, asked=None: calls.append("cluster") or node.version != NEW
    U.update_hand_tracker = lambda node, asked=None: calls.append("handTracker")
    d = Node("delta")
    d.mem.update(release=rel, checkedAt=time.time(), os={"checkedAt": time.time()})
    U.tick(d)
    first = list(calls)
    d.version = NEW
    U.tick(d)
    check("A new build: this service goes in at once though no Pi has tried it first; Hand Tracker still waits for that",
          first == ["cluster"] and calls == ["cluster", "cluster"] and U._state["handTracker"].startswith("Waiting:"), (calls, U._state["handTracker"]))


def check_ftp_share_units():
    """ftp.py's switches (the user, 2026-11-25: "New buttons"): the phones see the folders they share, and the root
    helper shares them over NFS (not one /etc/exports or Transmission's share has already); switched off, unshared."""
    spec = importlib.util.spec_from_file_location("ftp_unit", os.path.join(NODE, "modules", "ftp.py"))
    F = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(F)

    class Node:
        def __init__(self, on, simulate=True):
            self.on, self.simulate, self.files, self.calls, self.events, self.answer = dict(on), simulate, {}, [], [], {"ok": True}

        def setting(self, module, key):
            return self.on.get(key, False)

        def read(self, path, default=None):
            return self.files.get(path, default)

        def root(self, *words, timeout=None):
            self.calls.append(words)
            return self.answer

        def event(self, module, text, bad=False):
            self.events.append(text)

    home = tempfile.mkdtemp()
    saved = {k: os.environ.get(k) for k in ("HT_CLUSTER_SIM_HOME", "HT_CLUSTER_FTP_FOLDERS", "HT_CLUSTER_FTP_HOME")}
    try:
        for name in ("Downloads", "Videos", "Music"):
            os.makedirs(os.path.join(home, name))
        os.environ["HT_CLUSTER_SIM_HOME"] = home
        os.environ.pop("HT_CLUSTER_FTP_FOLDERS", None)
        os.environ.pop("HT_CLUSTER_FTP_HOME", None)
        shown = F.shared_folders(Node({"shareDownloads": True, "shareVideos": True, "sharePictures": True}))  # (no Pictures there)
        check("The phones' FTP link shows the folders its switches share (those there)",
              shown == [os.path.join(home, "Downloads"), os.path.join(home, "Videos")], shown)
        # your whole home without what's hidden (the user, 2026-11-25: "exclude hidden folders from the whole home share",
        # hidden files too; over NFS "Each visible folder")
        for name in (".ssh", "Weird (name)"):
            os.makedirs(os.path.join(home, name))
        with open(os.path.join(home, "notes.txt"), "w") as f:
            f.write("notes")
        nfs = F.nfs_wanted(Node({"shareHome": True, "shareDownloads": True}))
        check("Your whole home over NFS: each folder in it that isn't hidden (and the root helper can name), once",
              nfs == [(n, os.path.join(home, n)) for n in ("Downloads", "Music", "Videos")], nfs)
        real = lambda *p: os.path.realpath(os.path.join(home, *p))
        whole, part = [home], [os.path.join(home, "Downloads")]
        hid = [F.hidden_in(real(*p), whole, home) for p in ((".ssh",), (".ssh", "id_ed25519"), ("Downloads", ".partial"), (".bashrc",))]
        shown_ok = [F.hidden_in(real(*p), whole, home) for p in (("Downloads",), ("notes.txt",), ())]
        check("...over FTP nothing hidden in it is reachable (folders or files, at any depth); the rest is",
              hid == [True] * 4 and shown_ok == [False] * 3 and F.hidden_in(real("Downloads", ".partial"), part, home) is False, (hid, shown_ok))
        names = [".ssh", "Downloads", ".bashrc", "notes.txt"]
        check("...or listed; with only Downloads shared, its own hidden files stay as they were",
              F.visible(names, real(), whole, home) == ["Downloads", "notes.txt"] and F.visible(names, real("Downloads"), part, home) == names,
              F.visible(names, real(), whole, home))
        F.wanted = lambda node: [(k, "/home/alex/" + k) for k in ("Downloads", "Videos") if node.on.get("share" + k)]
        p = Node({"shareDownloads": True, "shareVideos": True}, simulate=False)
        p.files["/etc/exports"] = "/home/alex/Videos 100.64.0.0/10(rw)\n"
        F.sync_shares(p)
        first = list(p.calls)
        p.files[F.SHARES] = '# Cluster\n"/home/alex/Downloads" 100.64.0.0/10(rw,sync)\n'
        F.sync_shares(p)
        check("...and the root helper shares them over NFS, not one /etc/exports has already; once done, not again",
              first == [("share-folders", "Downloads")] and len(p.calls) == 1, p.calls)
        p.on["shareDownloads"] = False
        F.sync_shares(p)
        check("...switched off: not shared any more", p.calls[-1:] == [("share-folders",)], p.calls)
        q = Node({"shareDownloads": True}, simulate=False)
        q.answer = {"ok": False, "error": "apt is busy"}
        F._share.update(failed=None, at=0, error=None)
        F.sync_shares(q)
        F.sync_shares(q)
        waited = len(q.calls)
        F._share["at"] -= F.SHARE_RETRY_S + 1
        F.sync_shares(q)
        check("...one that didn't go in: said, and tried again after a while (not at every tick)",
              waited == 1 and len(q.calls) == 2 and "apt is busy" in (F._share["error"] or "") and any("didn't get shared" in e for e in q.events),
              (q.calls, F._share, q.events))
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(home, ignore_errors=True)


def check_health_units():
    """health.py on its own (the user, 2026-11-22): its starts and why, and a Pi on battery at 10% saving its
    recording and then shutting down. With a stand-in node (simulated readings, set through the environment)."""
    spec = importlib.util.spec_from_file_location("health_unit", os.path.join(NODE, "modules", "health.py"))
    H = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(H)

    class Mem(dict):
        def save(self):
            pass

    class Rig:
        def __init__(self):
            self.recording, self.asked = False, []

        def busy(self, node):
            return self.recording

        def ht(self, node, method, path, body=None, timeout=6):
            self.asked.append(body)
            if body == {"action": "stop"}:
                threading.Timer(0.5, lambda: setattr(self, "recording", False)).start()  # (saved half a second later)
            return 200, {"ok": True}

    class Node:
        simulate = True

        def __init__(self):
            self.mem, self.events, self.jobs, self.rig = Mem(), [], [], Rig()
            self.settings = {"power": "auto", "lowBattery": True}
            self.modules = {"rig": types.SimpleNamespace(mod=self.rig)}

        def memory(self, name):
            return self.mem

        def setting(self, module, key):
            return self.settings.get(key)

        def event(self, module, text, bad=False):
            self.events.append((text, bad))

        def root(self, action, *words, timeout=0):
            self.jobs.append(action)
            return {"ok": True}

    saved = {k: os.environ.get(k) for k in ("HT_CLUSTER_SIM_BOOT_ID", "HT_CLUSTER_SIM_RSTS", "HT_CLUSTER_SIM_SHUTDOWN", "HT_CLUSTER_SIM_BATTERY", "HT_CLUSTER_SIM_UPTIME")}
    try:
        n = Node()
        os.environ["HT_CLUSTER_SIM_UPTIME"] = "600"

        def start(bid, rsts=None):
            os.environ["HT_CLUSTER_SIM_BOOT_ID"] = bid
            if rsts is None:
                os.environ.pop("HT_CLUSTER_SIM_RSTS", None)
            else:
                os.environ["HT_CLUSTER_SIM_RSTS"] = rsts
            H.readings(n)
            H.boot_tick(n)
        start("b1")
        os.environ["HT_CLUSTER_SIM_SHUTDOWN"] = "restart"
        H.stopping(n)
        os.environ.pop("HT_CLUSTER_SIM_SHUTDOWN")
        start("b2", "0x1020")  # (power-on flags too: the note wins)
        start("b3", "0x1020")  # (no note, from power-on)
        start("b4", "0x20")  # (no note, a warm start)
        causes = [b["cause"] for b in n.mem["boots"]]
        check("Its starts: the first, then after a restart (its note), a power cut (power-on, no note) and a freeze (a warm start, no note)",
              causes == ["first", "restart", "power", "froze"], causes)
        st = H.status(n)
        check("...newest first in its status, with when it was last heard from, and an unexpected one in the last day a warning",
              [b["cause"] for b in st["boots"]] == ["froze", "power", "restart", "first"] and st["boots"][0]["lastSeen"] and
              any("froze" in w for w in st["warnings"]), (st["boots"], st["warnings"]))
        check("...said in its events when it wasn't expected", [bad for text, bad in n.events] == [True, True] and "power was cut" in n.events[0][0], n.events)

        # Low battery: 9% on battery, recording -> stopped, saved, then shut down
        n2 = Node()
        n2.rig.recording = True
        os.environ["HT_CLUSTER_SIM_BATTERY"] = "9"
        for _ in range(2):
            H.readings(n2)
            H.battery_guard(n2)
        done = wait_for(lambda: "poweroff" in n2.jobs, 15)
        check("On battery at 9%: the recording stopped and saved, then the Pi shut down",
              bool(done) and n2.rig.asked == [{"action": "stop"}] and not n2.rig.recording and any("saved" in t for t, _ in n2.events), (n2.jobs, n2.rig.asked, n2.events))
        H._guard.update(doing=False, low=0)
        for label, setup in (("charging", lambda n: None), ("in its first 3 minutes", lambda n: os.environ.update(HT_CLUSTER_SIM_UPTIME="60")),
                             ("its switch off", lambda n: n.settings.update(lowBattery=False)), ("at 11%", lambda n: os.environ.update(HT_CLUSTER_SIM_BATTERY="11"))):
            n3 = Node()
            os.environ.update(HT_CLUSTER_SIM_BATTERY="9", HT_CLUSTER_SIM_UPTIME="600")
            setup(n3)
            orig = H.simulated
            if label == "charging":
                H.simulated = lambda: dict(orig(), pisugar={"level": 9, "plugged": True, "charging": True})
            try:
                for _ in range(3):
                    H.readings(n3)
                    H.battery_guard(n3)
            finally:
                H.simulated = orig
            time.sleep(0.2)
            check("...but not %s" % label, not n3.jobs and not H._guard["doing"], (n3.jobs, H._guard))
            H._guard.update(doing=False, low=0)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def check_waiting_units():
    """Fixes and updates while the root helper is at another one: asked for again at the next look (it was noted as a
    failure: not for an hour). And a fix whose putting in stopped halfway, with some of its files there: tried again, or
    taken off as it's switched off, not taken as one put in by hand."""
    def loaded(name):
        spec = importlib.util.spec_from_file_location(name + "_unit", os.path.join(NODE, "modules", name + ".py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        return m

    class Mem(dict):
        def save(self):
            pass

    class Node:
        simulate, version, name = True, OLD, "test"

        def __init__(self, *answers):
            self.answers, self.jobs, self.events, self.on, self.mem, self.modules = list(answers), [], [], True, Mem(), {}

        def root(self, action, *words, timeout=0):
            self.jobs.append(action)
            return self.answers.pop(0)

        def memory(self, name):
            return self.mem

        def setting(self, module, key):
            return self.on

        def change(self, body):
            self.on = body["value"]

        def event(self, module, text, bad=False):
            self.events.append(text)

        def restart_soon(self):
            self.jobs.append("restart")
    busy, done, failed = {"ok": False, "busy": True, "error": "Another update is going on; try again in a while."}, {"ok": True, "sha256": "new"}, {"ok": False, "error": "systemctl: no"}
    F = loaded("fixes")
    here = [False]
    F.is_in, F.script_sha, F.recording = lambda node, marks: here[0], lambda node, name: "new", lambda node: False

    def look(node, then=None):
        F.one(node, node.mem, "wifiWatchdog", "wifi-watchdog", "Wi-Fi recovery", [], False)
        here[0] = here[0] if then is None else then
        return F._state["wifi-watchdog"]
    node = Node(busy, busy, done)
    got = [look(node), look(node), look(node, then=True), look(node)]
    check("A fix waits while another update is going on, and goes in at the next look (not an hour later)",
          got == [F.BUSY, F.BUSY, "On", "On"] and node.jobs == ["fix-install"] * 3 and node.events == ["Wi-Fi recovery put in."] and not node.mem.get("failed"),
          (got, node.jobs, node.events, node.mem))
    here[0] = False
    node = Node(failed, done)
    got = [look(node, then=True), look(node)]
    node.mem["failed"]["wifi-watchdog"]["at"] -= F.RETRY_AFTER
    got.append(look(node))
    check("One whose putting in stopped halfway isn't taken as put in by hand: tried again", node.jobs == ["fix-install"] * 2 and
          got == ["Didn't go in: systemctl: no", "Didn't go in: systemctl: no (tries again later)", "On"], (got, node.jobs))
    here[0] = False
    node = Node(failed, done)
    got = [look(node, then=True)]
    node.on = False
    got += [look(node, then=False), look(node)]
    check("...or taken off as it's switched off (its switch stays off)", node.jobs == ["fix-install", "fix-remove"] and got[1:] == ["Off", "Off"] and node.on is False,
          (got, node.jobs, node.on))
    here[0], node = True, Node()
    node.on = False
    check("...one put in by hand still is: its switch on, nothing run", look(node) == "On" and node.on is True and node.jobs == [], (node.on, node.jobs))
    here[0], node = False, Node(busy)
    F._asked.clear()
    F.one(node, node.mem, "wifiWatchdog", "wifi-watchdog", "Wi-Fi recovery", [], True)
    check("...\"Try the fixes again\" pressed while another update is going on: tried again once it's over", F._asked == {"retry": True}, F._asked)

    U = loaded("updates")
    node = Node(busy, busy, {"ok": True, "commit": NEW})
    node.mem["main"] = NEW
    U.service_target = lambda mem: NEW
    got = []
    for asked in (None, {"force": False}, None):
        got.append((U.update_cluster(node, asked), U._state["cluster"], dict(U._want)))
        U._want.clear()
    check("The service's update waits while another is going on, a button's request kept; then it goes in",
          got == [(None, U.BUSY, {}), (None, U.BUSY, {"cluster": {"force": False}}), (True, "Restarting with %s…" % NEW[:7], {})]
          and node.jobs == ["update-cluster"] * 3 + ["restart"] and not node.mem.get("failed"), (got, node.jobs, node.mem.get("failed")))
    got = []
    for version in (OLD, NEW):
        node = Node({"ok": True, "commit": NEW, "unchanged": True})
        node.version = version
        got.append((bool(U.update_cluster(node, {})), U._state["cluster"], node.jobs))
    check("...its newest there already, but an older one still running (its restart never came): restarted with it",
          got == [(True, "Restarting with %s…" % NEW[:7], ["update-cluster", "restart"]), (False, "Up to date", ["update-cluster"])], got)
    node, U.start_key = Node(busy, {"ok": True, "repaired": []}), lambda node: "this start"
    got = [(U.verify(node), (node.mem.get("verified") or {}).get("start")) for _ in range(2)]
    check("...its files are looked through at the next look, when another update is going on", got == [(False, None), (False, "this start")], got)

    class Rig:
        def installed(self, node, fresh=False):
            return {"commit": OLD}

        def before_update(self, node):
            return None

        def restart_after(self, node, before):
            return "It's off."
    node, U.rig, U.WINDOWS, U.recording = Node(busy, busy, {"ok": True, "commit": NEW}), lambda node: Rig(), False, lambda node: False
    node.mem["release"] = {"commit": NEW, "deb": {"updated": "2026-12-23T12:00:00Z"}}
    got = []
    for asked in (None, {"force": True}, None):
        U.update_hand_tracker(node, asked)
        got.append((U._state["handTracker"], dict(U._want)))
        U._want.clear()
    check("...Hand Tracker's update waits its turn too, said once, a button's request kept",
          got == [(U.BUSY, {}), (U.BUSY, {"handTracker": {"force": True}}), ("Up to date", {})] and len(node.events) == 2 and not node.mem.get("failed"),
          (got, node.events, node.mem.get("failed")))
    node = Node(busy, busy, {"ok": True, "upgraded": 2})
    node.mem["os"] = {"upgradable": 2, "checkedAt": 5}
    U.WINDOWS, U.recording = False, lambda node: False
    got = []
    for _ in range(3):
        U.update_os(node)
        got.append(U._state["os"])
    check("...the system's updates too, said once", got == [U.BUSY, U.BUSY, "Up to date"] and len(node.events) == 2 and not node.mem.get("failed"), (got, node.events))
    node = Node(busy, {"ok": True, "upgradable": 0})
    node.mem["os"] = {"checkedAt": 5}
    U.check_os(node)
    first = node.mem["os"]["checkedAt"]
    U.check_os(node)
    check("...and the look for them is made again soon", first == 5 and node.mem["os"]["checkedAt"] > 5, node.mem["os"])


def check_wifi_units():
    """wifi.py on its own (the user, 2026-12-21, of pi as a travel router: its own network's band "a choice between both",
    "In the Cluster app"): what it shows, the switch starting as the hotspot has it, a change made there moving the hotspot
    (the root helper's wifi-band), one made by something else taken as it is, and a move that failed put back. With a
    stand-in node and readings (HT_CLUSTER_SIM_WIFI). Health's reading of the Wi-Fi the device gets out through too."""
    spec = importlib.util.spec_from_file_location("wifi_unit", os.path.join(NODE, "modules", "wifi.py"))
    W = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(W)

    class Mem(dict):
        def save(self):
            pass

    class Node:
        simulate = True

        def __init__(self):
            self.mem, self.events, self.jobs, self.settings, self.answer = Mem(), [], [], {}, {"ok": True}

        def memory(self, name):
            return self.mem

        def setting(self, module, key):
            return self.settings.get(key, "bg")

        def change(self, body):
            self.settings[body["key"]] = body["value"]

        def event(self, module, text, bad=False):
            self.events.append((text, bad))

        def root(self, action, *words, timeout=0):
            self.jobs.append(" ".join((action,) + words))
            if self.answer.get("ok"):
                world["own"]["band"], world["own"]["channel"] = words[0], W.CHANNEL[words[0]]
            return self.answer

    folder = tempfile.mkdtemp(prefix="ht-wifi-")
    atexit.register(shutil.rmtree, folder, ignore_errors=True)
    sim = os.path.join(folder, "wifi.json")
    world = {"travel": True, "own": {"ssid": "HandTracker-Pi", "band": "a", "channel": 36, "on": True, "devices": 2},
             "uplink": {"iface": "wlx001122334455", "ssid": "Home", "mhz": 5785, "dbm": -61, "adapter": True}}

    def put():
        with open(sim, "w") as f:
            json.dump(world, f)

    saved = os.environ.get("HT_CLUSTER_SIM_WIFI")
    os.environ["HT_CLUSTER_SIM_WIFI"] = sim
    try:
        n = Node()
        put()
        W.tick(n)
        st = W.status(n)
        check("Wi-Fi: a travel router shows the house's network on the adapter and its own network beside it",
              st["summary"] == "On Home on the USB adapter (5 GHz, -61 dBm) · Own network HandTracker-Pi: on, 2 devices on it (5 GHz, channel 36)"
              and not st.get("warnings"), st)
        check("...its band switch starts as the hotspot has it (5 GHz), nothing changed", n.settings.get("band") == "a" and not n.jobs, (n.settings, n.jobs))
        n.settings["band"] = "bg"   # (the switch, in the app)
        put()
        W.tick(n)
        check("...a change in the app moves its own network (the root helper's wifi-band bg)", n.jobs == ["wifi-band bg"]
              and any("HandTracker-Pi is on 2.4 GHz, channel 6 now" in t for t, _ in n.events), (n.jobs, n.events))
        put()
        W.tick(n)
        check("...and only once", n.jobs == ["wifi-band bg"], n.jobs)
        world["own"].update(band="a", channel=36)   # (moved by something else: hotspot-setup.sh --travel, say)
        put()
        W.tick(n)
        check("...one moved by something else is taken as it is (the switch follows, nothing moved back)",
              n.settings["band"] == "a" and n.jobs == ["wifi-band bg"], (n.settings, n.jobs))
        n.answer = {"ok": False, "error": "it didn't start on 2.4 GHz (no channel): back on 5 GHz"}
        n.settings["band"] = "bg"
        W.tick(n)
        check("...a move that failed: said, and the switch back as the hotspot is", n.settings["band"] == "a" and n.jobs[-1] == "wifi-band bg"
              and any(bad and "couldn't move to 2.4 GHz" in t for t, bad in n.events), (n.settings, n.events))
        world["uplink"] = None
        put()
        W.tick(n)
        st = W.status(n)
        check("...the adapter off a network: said, as a warning", st["summary"].startswith("On no network · Own network")
              and "isn't on a network" in " ".join(st.get("warnings", [])), st)
        world.update(travel=False, own={"ssid": "HandTracker-pie", "band": "bg", "channel": 6, "on": False, "devices": None},
                     uplink={"iface": "wlan0", "ssid": "Home", "mhz": 2437, "dbm": -50, "adapter": False})
        n2 = Node()
        put()
        W.tick(n2)
        st = W.status(n2)
        check("...a Pi without an adapter: its Wi-Fi's network, its own network off, kept on 2.4 GHz",
              st["summary"] == "On Home (2.4 GHz, -50 dBm) · Own network HandTracker-pie: off (2.4 GHz, channel 6)"
              and n2.settings.get("band", "bg") == "bg" and not n2.jobs, (st, n2.settings, n2.jobs))
        world.update(own=None)
        put()
        W.tick(n2)
        check("...and one without a hotspot says so", "no network of its own" in W.status(n2)["summary"] and not n2.jobs, W.status(n2))
    finally:
        if saved is None:
            os.environ.pop("HT_CLUSTER_SIM_WIFI", None)
        else:
            os.environ["HT_CLUSTER_SIM_WIFI"] = saved
    check_hotspot_turtle(W, Node, sim)
    link = "Connected to 02:00:00:00:00:01 (on wlan1)\n\tSSID: Home\n\tfreq: 5785.0\n\tRX: 1 bytes\n\tsignal: -70 dBm\n"
    check("...iw's link read", W.parse_link(link) == {"ssid": "Home", "mhz": 5785, "dbm": -70} and W.parse_link("Not connected.") is None,
          W.parse_link(link))
    check("...nmcli's named fields read (a setting the connection hasn't left out)",
          W.parse_fields("802-11-wireless.ssid:HandTracker-Pi\n802-11-wireless.band:bg\n") == {"802-11-wireless.ssid": "HandTracker-Pi", "802-11-wireless.band": "bg"})
    spec = importlib.util.spec_from_file_location("health_wifi_unit", os.path.join(NODE, "modules", "health.py"))
    H = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(H)
    wireless = ("Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n"
                " face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\n"
                " wlan0: 0000    0.    0.  -256        0      0      0      0      0        0\n"
                " wlx001122334455: 0000   40.  -70.  -256        0      0      0     20   1201        0\n")
    route = ("Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"
             "wlan0\t00002A0A\t00000000\t0001\t0\t0\t600\t00FFFFFF\t0\t0\t0\n"
             "wlx001122334455\t00000000\t0101A8C0\t0003\t0\t0\t600\t00000000\t0\t0\t0\n")
    check("Health: the Wi-Fi the device gets out through (a travel router's adapter, not its own network's wlan0)",
          H.parse_wireless(wireless, H.default_iface(route)) == {"iface": "wlx001122334455", "dbm": -70}
          and H.parse_wireless(wireless) == {"iface": "wlan0", "dbm": 0} and H.default_iface("Iface\n") is None,
          (H.default_iface(route), H.parse_wireless(wireless, H.default_iface(route))))


def git_bash():
    """bash, for the checks that run one of the scripts' own (on Windows, Git's); None where there is none."""
    if os.name == "nt":
        return next((b for b in (r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files (x86)\Git\bin\bash.exe") if os.path.exists(b)), None)
    return shutil.which("bash")


def check_start_join_units():
    """pi/wifi-autoconnect.sh's own program: the network last used joined at a start when the Wi-Fi isn't on one, but not
    when it's on already, on another Wi-Fi (a travel router's adapter: joined again there, it was off it for a moment at
    each start); and pi/tailscale-watchdog.sh's look: a message Tailscale's server passes on isn't Tailscale offline."""
    pi = os.path.join(HERE, "..", "pi")
    with open(os.path.join(pi, "tailscale-watchdog.sh"), encoding="utf-8") as f:
        look = f.read().split("verdict=$(printf '%s' \"$json\" | python3 -c '\n", 1)[1].split("\n')\n", 1)[0]

    def verdict(health, online=True):
        d = {"BackendState": "Running", "Self": {"Online": online}, "Health": health}
        return subprocess.run([sys.executable, "-c", look], input=json.dumps(d), capture_output=True, text=True, timeout=60).stdout.strip()
    got = [verdict(None), verdict(["The coordination server is reporting a health issue: something of its own"]),
           verdict(["Unable to connect to the Tailscale coordination server to synchronize the state of your tailnet."])[:4], verdict([], False)]
    check("Tailscale recovery: a message Tailscale's server passes on isn't Tailscale offline; not reaching the server is",
          got == ["ok", "ok", "bad ", "bad this Pi not online"], got)
    bash = git_bash()
    if not bash:
        print("SKIP  the start-up join's checks (no bash)")
        return
    with open(os.path.join(pi, "wifi-autoconnect.sh"), encoding="utf-8") as f:
        program = f.read().split("cat > \"$CHECK.new\" <<'EOF'\n", 1)[1].split("\nEOF\n", 1)[0]
    stand_in = r"""
exec 3>&1   # (the program throws away what nmcli says)
sleep() { :; }; logger() { :; }; timeout() { shift; "$@"; }
nmcli() {
  case "$*" in
    "-t -f UUID,TYPE,TIMESTAMP connection show") printf '%s\n' u-lan:802-3-ethernet:9 u-old:802-11-wireless:5 u-home:802-11-wireless:7 u-spot:802-11-wireless:8 ;;
    "-g 802-11-wireless.mode connection show u-spot") echo ap ;;
    "-g 802-11-wireless.mode connection show "*) echo infrastructure ;;
    "-g connection.autoconnect connection show u-home") echo yes ;;
    "-g connection.id connection show u-home") echo Home ;;
    "-t -f TYPE,STATE device") printf '%s\n' "$STATES" ;;
    "-t -f UUID connection show --active") echo "$ACTIVE" ;;
    *) echo "DID $*" >&3 ;;
  esac
}
"""

    def start(states, active):
        text = stand_in + "STATES=%s ACTIVE=%s\nset -- now\n" % (shlex.quote(states), active) + program + "\n"
        p = subprocess.run([bash], input=text.encode("utf-8"), capture_output=True, timeout=60)   # (bytes: no \r\n on Windows)
        return (p.stdout + p.stderr).decode("utf-8", "replace").splitlines()
    idle = "wifi:disconnected\nethernet:unavailable"
    check("Wi-Fi at each start: the network last used joined when the Wi-Fi isn't on one", start(idle, "u-lan") == ["DID connection up u-home"], start(idle, "u-lan"))
    check("...not when it's on already on another Wi-Fi (a travel router's adapter), nor when the Wi-Fi is on one",
          start("wifi:connected\n" + idle, "u-home") == start("wifi:connected", "u-old") == [], (start("wifi:connected\n" + idle, "u-home"), start("wifi:connected", "u-old")))


# The hotspot keeper's checks (bash): each part run by check_hotspot_keeper_units on its own, after KEEPER_HEAD, with its
# own folder, where fns.sh holds the keeper's parts below as pi/hotspot-setup.sh writes them; what they call
# (journalctl, nmcli, the adapter's USB port, ...) stood in for here.
KEEPER_PARTS = ("state", "age", "how_long", "known", "usable_on", "on_band", "seen_on", "join_net", "settled", "join_known",
                "last_join", "moved_off", "gave_up", "asked_again", "replug", "been_on", "since_replug", "stuck_handshakes",
                "unanswered", "asking", "house", "keep_to", "sees", "five_off", "five_pause", "to_two", "to_either", "at_house",
                "hold_two", "joining", "other_band", "apart", "keep_five", "travel")
KEEPER_HEAD = r"""#!/bin/bash
D=$1
ok() { if [ "$1" = "$2" ]; then echo "PASS  $3"; else echo "FAIL  $3 (got: $1 / wanted: $2)"; fi; }
source "$D/fns.sh"
A_SINCE=$D/a-since; A_LOOKED=$D/a-looked; UPLINK=$D/uplink; REPLUGGED=$D/replugged; OUT=$D/out; IF=wlan0; CON="Hand Tracker hotspot"
FIVE=$D/five; FIVE_TRIED=$D/five-tried; FIVE_OFF=$D/five-off; ASKED=$D/asked; APART=$D/apart; APART_OFF=$D/apart-off
ITS_TRIED=$D/its-tried; TOOK=$D/took-over
printf -v now '%(%s)T' -1
ago() { touch -d "@$(( now - $1 ))" "$2"; }
log() { echo "LOG $*" >> "$OUT"; }
sleep() { :; }
"""
# ... a stand-in router and the adapter on it: the bands that answer (answers: a for 5 GHz, bg for 2.4 GHz), what the
# adapter sees (scan), its saved network there (band, dhcp), kept in files (join_net joins beside itself). A join on a
# band that doesn't answer is one line in the kernel's log.
KEEPER_ROUTER = r"""
W=$D/world; KLOG=$D/klog; mkdir -p "$W"; printf 'Home\n' > "$FIVE"
put() { local k; for k; do printf '%s' "${k#*=}" > "$W/${k%%=*}"; done; }
get() { V=""; [ ! -e "$W/$1" ] || IFS= read -r -d '' V < "$W/$1"; }
say() { get "$1"; printf '%s\n' "$V"; }
up() {
  local band; get band; band=$V
  echo "UP ${band:-either}" >> "$OUT"
  case "$band" in a) set -- a ;; bg) set -- bg ;; *) set -- a bg ;; esac
  get no; [ -z "$V" ] || return 4
  get lost; [ "$band ${V:-0}" = "bg 0" ] || [ "$band" != bg ] || { put lost=$(( V - 1 )); set -- lost; }
  get answers
  for band; do
    case " $V " in *" $band "*)
      if [ "$band" = a ]; then put freq=5180; else put freq=2437; fi
      put state=100; echo "wlx0: associated" >> "$KLOG"; return 0 ;;
    esac
    echo "wlx0: authentication with aa:bb timed out" >> "$KLOG"
  done
  get fails; put "state=${V:-30}"; get slow
  [ "$V" = no ] || command sleep "$V"   # (NetworkManager trying on for its 25 s; longer here where it's to be given up, however busy this computer is)
  return 4
}
iw() { say ssid | sed 's/^/\tSSID: /'; say freq | sed 's/^/\tfreq: /; s/$/.0/'; }
nmcli() {
  case "$*" in
    "-g GENERAL.STATE device show wlx0") get state; echo "$V (a state)" ;;
    "-g GENERAL.CON-UUID device show wlx0") echo u-home ;;
    "-g connection.id connection show uuid u-home") echo "Home 4" ;;
    "-g ipv4.dhcp-timeout connection show uuid u-home") say dhcp ;;
    "-g connection.timestamp connection show uuid u-home") say worked ;;
    "-g 802-11-wireless.band connection show uuid u-home") say band ;;
    "-t -f AUTOCONNECT-PRIORITY,TIMESTAMP,UUID,TYPE connection show")
      printf '%s\n' "0:1790000000:u-old:802-11-wireless" "100:0:u-cafe:802-11-wireless" "0:1790000009:u-home:802-11-wireless" "0:0:u-lan:802-3-ethernet" ;;
    "-e no -g 802-11-wireless.ssid connection show uuid u-home"|"-e no -g 802-11-wireless.ssid connection show uuid u-old") echo Home ;;
    "-e no -g 802-11-wireless.ssid connection show uuid u-cafe") echo Cafe ;;
    "-g 802-11-wireless.band connection show uuid u-cafe") echo a ;;
    "-g 802-11-wireless.mode connection show uuid u-home") echo infrastructure ;;
    "-g 802-11-wireless.mode connection show uuid u-spot") echo ap ;;
    "-g connection.interface-name connection show u-home") get tied; echo "${V:-wlx0}" ;;
    "-g connection.interface-name connection show u-old"|"-g connection.interface-name connection show u-cafe") echo wlan0 ;;   # (wlan0's own: never changed)
    "connection modify uuid u-home ipv4.dhcp-timeout 180") put dhcp=180; echo "DHCP 180" >> "$OUT" ;;
    "connection modify uuid u-home 802-11-wireless.band"*) get full; [ "$V" != yes ] || return 1; put "band=$6"; echo "BAND ${6:-either}" >> "$OUT" ;;
    "-t -f UUID,DEVICE connection show --active") say active ;;
    "device wifi rescan ifname wlx0") echo RESCAN >> "$OUT" ;;
    "-t -e no -f SSID,FREQ device wifi list ifname wlx0 --rescan no") say scan ;;
    "-t -e no -f SIGNAL,SSID,FREQ device wifi list ifname wlx0 --rescan no") get signal; say scan | sed "s/^/$V:/" ;;
    "--wait 60 connection up uuid u-home ifname wlx0"|"--wait 45 connection up uuid u-home ifname wlx0") up ;;
    *) echo "UNEXPECTED nmcli $*" >> "$OUT" ;;
  esac
}
wpa_cli() {
  case "$*" in
    "-i wlx0 status") get wpa; [ "$V" = none ] || printf 'freq=2412\nid=0\nwpa_state=COMPLETED\n' ;;
    "-i wlx0 set_network 0 freq_list 2412 2417 2422 2427 2432 2437 2442 2447 2452 2457 2462 2467 2472 2484") echo HELD >> "$OUT"; get wpa; echo "${V:-OK}" ;;
    *) echo "UNEXPECTED wpa_cli $*" >> "$OUT" ;;
  esac
}
journalctl() { case " $* " in *" -k "*) tac "$KLOG" ;; *) echo "wlx0: CTRL-EVENT-CONNECTED - Connection to aa:bb completed" ;; esac; }
last_join() { say last; }; gave_up() { get gave; [ "$V" = yes ]; }   # (their own checks: "handshakes, moves, USB")
relayed() { say relayed; }   # (the devices in the house Tailscale reaches by a relay: check_hotspot_keeper_relayed)
found() { local w; get freq; w=found; [ "$V" = 5180 ] || w=found2; get $w; case " $V " in *" $2 "*) return 0 ;; esac; return 1; }
world() { # as it was (on 5 GHz, everything answering), then what's different
  rm -f "$FIVE_TRIED" "$FIVE_OFF" "$APART" "$APART_OFF" "$ITS_TRIED" "$ASKED".*; echo "wlx0: associated" > "$KLOG"
  put ssid=Home freq=5180 band=a dhcp=180 "scan=Home:2437 MHz
Home:5180 MHz
Cafe:2412 MHz" "answers=a bg" slow=no fails= full= active= tied= next= state=100 signal=70 relayed= found= found2= last=u-home gave= lost= no= wpa= worked=$(( now - 60 )) "$@"
}
five() { : > "$OUT"; keep_five wlx0; }   # (in this shell: what it changes stays changed)
did() { local l; DID=""; while IFS= read -r l; do case "$l" in LOG\ *) ;; *) DID="$DID$l," ;; esac; done < "$OUT"; }
is() { local k; IS=""; for k; do get "$k"; IS="$IS $V"; done; }
says() { grep -cF -- "$1" "$OUT"; }
"""
KEEPER_CHECKS = (("handshakes, moves, USB", r"""
FAILED='wlx0: WPA: 4-Way Handshake failed - pre-shared key may be incorrect'
# --- the handshakes turned away (stuck_handshakes)
journalctl() { case " $* " in *" -b "*) printf '%s\n' "$JB" ;; *) printf '%s\n' "$JS" ;; esac; }
echo $(( now - 60 )) > "$A_SINCE"
JB="wlx0: CTRL-EVENT-CONNECTED - Connection to aa:bb completed"
JS=$(printf '%s\n' "$FAILED" "wlx0: CTRL-EVENT-DISCONNECTED bssid=aa:bb reason=2" "$FAILED" "wlan0: WPA: 4-Way Handshake failed - x")
ok "$(stuck_handshakes wlx0)" 2 "The hotspot keeper counts a travel router's adapter's handshakes the router turned away since it went off a network (not wlan0's)"
JB="wlan0: CTRL-EVENT-CONNECTED - Connection to aa:bb completed"
ok "$(stuck_handshakes wlx0)" 0 "...none when it hasn't been on a network since the Pi started (a changed password, say)"
# --- ... counted from when it went off a network, or was last taken off USB and put back, if that was since (since_replug)
JB="wlx0: CTRL-EVENT-CONNECTED - Connection to aa:bb completed"
journalctl() { local a; for a; do case "$a" in @*) echo "${a#@}" > "$D/from" ;; esac; done; printf '%s\n' "$JB"; }
from() { echo "$now" > "$D/from"; "$@" >/dev/null; echo $(( now - $(cat "$D/from") )); }
rm -f "$REPLUGGED"; P="$(from stuck_handshakes wlx0) $(from unanswered wlx0)"
ago 20 "$REPLUGGED"; ok "$P $(from stuck_handshakes wlx0) $(from unanswered wlx0)" "60 900 20 20" "...what went wrong before it was last taken off its USB port and put back not counted (nor joins with no answer from then)"
# --- its joins without an answer (unanswered), by the kernel's words
journalctl() { printf '%s\n' "$JK" | tac; }
K1="wlx0: authenticate with aa:bb (local address=cc:dd)
wlx0: send auth to aa:bb (try 3/3)
wlx0: authentication with aa:bb timed out"
K2="wlx0: authenticate with aa:bb (local address=cc:dd)
wlx0: authenticated
wlx0: associate with aa:bb (try 3/3)
wlx0: association with aa:bb timed out"
K3="wlx0: authenticate with aa:bb (local address=cc:dd)
wlx0: authenticated
wlx0: associate with aa:bb (try 3/3)
wlx0: RX AssocResp from aa:bb (capab=0x411 status=30 aid=26)
wlx0: aa:bb rejected association temporarily; comeback duration 292 TU (299 ms)
wlx0: association with aa:bb timed out"
JK=$(printf '%s\n' "$K1" "wlx0: associated" "$K1" "wlan0: authentication with aa:bb timed out" "$K2")
ok "$(unanswered wlx0)" 2 "...its joins without an answer counted since it was last on an access point (not wlan0's)"
JK=$K3; P=$(unanswered wlx0); JK=$(printf '%s\n' "$K1" "$K3"); P="$P $(unanswered wlx0)"; JK=$(printf '%s\n' "$K3" "$K2")
ok "$P $(unanswered wlx0)" "0 1 1" "...not one the router asked to come back in a moment, holding its join from before: that's an answer"
# --- how long it has been asking for its address (asking), by NetworkManager's log
# (a computer only just started, as GitHub's can be, hasn't been on for 95 seconds: half the time it has, then)
read -r up _ < /proc/uptime; up=${up%.*}; onfor=$(( up > 100 ? 95 : up / 2 ))
line() { printf '[%12s.123456] pi NetworkManager[812]: <info>  [1703.1] device (%s): state change: %s\n' "$(( up - $1 ))" "$2" "$3"; }
journalctl() { printf '%s\n' "$JL"; }
JL=$(line 5 wlan0 "disconnected -> prepare (reason 'none')"; line "$onfor" wlx0 "config -> ip-config (reason 'none')"; line $(( onfor + 1 )) wlx0 "prepare -> config (reason 'none')")
n=$(asking wlx0); ok "$(( n >= onfor && n < onfor + 120 ))" 1 "...how long it has been asking for its address, by NetworkManager's log"
JL=$(line 3 wlx0 "ip-config -> failed (reason 'ip-config-unavailable')"; line "$onfor" wlx0 "config -> ip-config (reason 'none')"); P=$(asking wlx0); JL=
ok "$P $(asking wlx0)" "0 0" "...not once that's over, or before it does"
# --- a time kept in a file (how_long)
rm -f "$D/t"; P="$(how_long "$D/t")"; : > "$D/t"; P="$P $(how_long "$D/t")"; echo $(( now - 70 )) > "$D/t"
ok "$P $(how_long "$D/t")" "0 0 70" "...a time not written down yet, or an empty file: from now"
# --- moved off by the router (moved_off): only that Wi-Fi's own failed move
J40=""; JR=""
journalctl() { case " $* " in *" -r "*) printf '%s\n' "$JR" ;; *) printf '%s\n' "$J40" ;; esac; }
nmcli() { echo infrastructure; }
GAVE_UP="<info>  [1.0] device (wlx0): state change: need-auth -> failed (reason 'no-secrets', managed-type: 'full')"
J40=$(printf '%s\n' "wlan0: WPA: IE in 3/4 msg does not match with IE in Beacon/ProbeResp (src=aa:bb)" "$GAVE_UP")
JR="<info>  [0.5] device (wlx0): Activation: starting connection 'Home' (b92f9414-625b-45ca-a176-6cd400ad68bb)"
moved_off wlx0 >/dev/null; ok "$?" 1 "...the adapter turned away while wlan0's move failed: not taken for the adapter's move"
J40=$(printf '%s\n' "wlx0: WPA: IE in 3/4 msg does not match with IE in Beacon/ProbeResp (src=aa:bb)" "$GAVE_UP")
ok "$(moved_off wlx0)" b92f9414-625b-45ca-a176-6cd400ad68bb "...its own failed move: the network it was on, to join again at once"
J40=$(printf '%s\n' "wlan0: WPA: IE in 3/4 msg does not match with IE in Beacon/ProbeResp (src=aa:bb)" "<info>  [1.0] device (wlan0): state change: config -> need-auth (reason 'supplicant-disconnect', managed-type: 'full')")
moved_off >/dev/null; ok "$?" 2 "...wlan0's own, NetworkManager not given up on it yet: waited for"
# --- NetworkManager giving up for want of a password at once (gave_up)
J40=$(printf '%s\n' "<info>  [0.6] device (wlx0): state change: config -> need-auth (reason 'supplicant-disconnect', managed-type: 'full')" "$GAVE_UP" "<info>  [1.1] device (wlx0): state change: failed -> disconnected (reason 'none', managed-type: 'full')" "<info>  [1.2] device (wlan0): state change: prepare -> config (reason 'none', managed-type: 'full')")
gave_up wlx0; ok "$?" 0 "...NetworkManager giving up on a network at once for want of its password: seen"
J40="$J40"$'\n'"<info>  [2.0] device (wlx0): state change: disconnected -> prepare (reason 'none', managed-type: 'full')"
gave_up wlx0; ok "$?" 1 "...not once it's joining one again"
gave_up wlan0; ok "$?" 1 "...nor for another Wi-Fi"
# --- the saved networks (known)
nmcli() { printf '%s\n' "u1:802-11-wireless:Home" "u2:802-11-wireless:Home" "u3:802-11-wireless:Hand Tracker hotspot" "u4:802-3-ethernet:Wired" "u5:802-11-wireless:A: b"; }
ok "$(known | tr '\n' ' ')" "u1 u2 u5 " "...the networks it knows by their uuids: two of one name are two, the hotspot's own left out"
unset -f journalctl nmcli
# --- taken off its USB port and put back (replug)
mkdir -p "$D/usb/2-1.4/2-1.4-1.0"; echo 1 > "$D/usb/2-1.4/authorized"
readlink() { echo "$D/usb/2-1.4/2-1.4-1.0"; }
rm -f "$REPLUGGED" "$OUT"
replug wlx0 0 300 "had its handshake with the router turned away again and again"; ok "$?" 0 "...an adapter taken off its USB port and put back when it hasn't been lately"
ok "$(cat "$D/usb/2-1.4/authorized")" 1 "...its port on again after"
ok "$(grep -c "had its handshake with the router turned away again and again: taken off its USB port and put back" "$OUT")" 1 "...said why"
replug wlx0 0 300 "x"; ok "$?" 1 "...not again within five minutes"
ago 360 "$REPLUGGED"; replug wlx0 0 300 "x"; ok "$?" 0 "...again after five"
ago 360 "$REPLUGGED"; replug wlx0 12; ok "$?" 1 "...the one after ten minutes off still at most every half hour"
rm -f "$REPLUGGED" "$OUT"; replug wlx0 12; ok "$(grep -c "has been off a network for 12 minutes: taken off its USB port and put back" "$OUT")" 1 "...and said as before"
state() { echo "$ST"; }; P=""; rm -f "$REPLUGGED"
for ST in 70 80 90 100; do replug wlx0 0 300 "x"; P="$P$? "; done
ok "$P$([ -e "$REPLUGGED" ] || echo left)" "1 1 1 1 left" "...not while it's getting its address, or once it's on a network after all"
"""), ("5 GHz", KEEPER_ROUTER + r"""
# --- the house's network kept to 5 GHz on the adapter (keep_five), even saved again from the desktop's menu
world band= dhcp=0
five; did; ok "$DID" "DHCP 180,BAND a," "The hotspot keeper keeps the house's network to 5 GHz on the adapter while it's there, saved again from the desktop's menu (three minutes for its address too; no new join)"
five; did; ok "$DID" "" "...and leaves it be once it is"
put freq=2437 band=; five; did; is freq; ok "$DID$IS" "RESCAN,BAND a,UP a, 5180" "...on 2.4 GHz, the adapter seeing it on 5 GHz: kept to 5 GHz and joined again there"
ok "$(says 'LOG the adapter is on Home 4 on 2.4 GHz: joining it again on 5 GHz')" 1 "...said"
put freq=2437 band=; five; did; ok "$DID" "" "...looked for at most every ten minutes"
ago 700 "$FIVE_TRIED"; put "scan=Home:2437 MHz"; five; did; ok "$DID" "RESCAN," "...not when the adapter doesn't see it on 5 GHz"
world ssid=Cafe freq=2412 band=; five; did; ok "$DID" "" "...another network than the house's left as it is"
world band= tied=wlan0; five; did; ok "$DID" "" "...nor one that's wlan0's own by now, the adapter still on it (a travel router set up again)"
world freq=2437 band= full=yes; five; did; ok "$DID" "RESCAN," "...not joined again for nothing where that can't be saved (no room left, say)"
# --- 5 GHz not answering (pi, 2026-12-23): 2.4 GHz meanwhile
world freq=2437 band=bg answers=bg slow=60; T0=$SECONDS; five; T1=$(( SECONDS - T0 )); did; is freq
ok "$DID$IS" "RESCAN,BAND a,UP a,BAND bg,UP bg, 2437" "...no answer on 5 GHz: back on 2.4 GHz, and kept there"
ok "$(( T1 < 50 ))" 1 "...at the first join without an answer, not after NetworkManager's 25 s"
ok "$(says "LOG the adapter couldn't join Home 4 on 5 GHz: joining Home 4 on 2.4 GHz (5 GHz tried again in 30 minutes)")" 1 "...said, with when 5 GHz is tried again"
put slow=no; rm -f "$FIVE_TRIED"; ago 1700 "$FIVE_OFF"; five; did; ok "$DID" "" "...5 GHz let be for half an hour"
world freq=2437 band=bg answers=; five; did
ok "$DID" "RESCAN,BAND a,UP a,BAND bg,UP bg,UP bg,BAND either,UP either," "...on neither band: on either from then on, whichever comes back"
"""), ("5 GHz let be", KEEPER_ROUTER + r"""
world freq=2437 band=bg answers=bg; echo 1 > "$FIVE_OFF"; P=""
for t in 1800 3600 7200 14400; do
  ago $(( t - 60 )) "$FIVE_OFF"; five; did; P="$P$DID"
  ago $(( t + 60 )) "$FIVE_OFF"; rm -f "$FIVE_TRIED"; five; P="$P$(sed -n 's/.*tried again in \([0-9]*\) minutes.*/\1/p' "$OUT") "
done
ok "$P" "60 120 240 240 " "...after each failed try let be for longer: an hour, two, and four each time from then on"
rm -f "$FIVE_TRIED"; ago 14500 "$FIVE_OFF"; put "answers=a bg"; five; did; is freq band; ok "$DID$IS" "RESCAN,BAND a,UP a, 5180 a" "...answering again: on 5 GHz again, and kept there"
ago 17900 "$FIVE_OFF"; five; read -r n < "$FIVE_OFF"; ok "$n" 5 "...the failures remembered for an hour more"
ago 18100 "$FIVE_OFF"; five; ok "$([ -e "$FIVE_OFF" ] || echo gone)" gone "...then forgotten: half an hour the next time"
# --- joined on 2.4 GHz at once, off the network (to_two), and where the band it's kept to isn't there (other_band)
two() { : > "$OUT"; to_two wlx0 Home "why"; R=$?; did; }
other() { : > "$OUT"; other_band wlx0; R=$?; did; }
world band=a answers=bg state=30; two; is freq band; ok "$R $DID$IS" "0 BAND bg,UP bg, 2437 bg" "...off the network, no answer on 5 GHz: joined on 2.4 GHz, and kept there (only the adapter's own saved network, not wlan0's)"
two; ok "$R $DID" "1 " "...kept to 2.4 GHz already: nothing to do"
world band=a answers=bg lost=1 state=30; two; is freq band; ok "$R $DID$IS" "0 BAND bg,UP bg,UP bg, 2437 bg" "...no answer to its first join on 2.4 GHz: once more (one can get lost on the way)"
sleep() { [ "$1" != 1 ] || command sleep 0.3; }
world band=a answers=bg lost=1 slow=60 state=30; echo "wlx0: authentication with aa:bb timed out" >> "$KLOG"; t=$SECONDS; two; t=$(( SECONDS - t )); is freq band
ok "$R $DID$IS $(( t < 50 ))" "0 BAND bg,UP bg,UP bg, 2437 bg 1" "...at once, NetworkManager's 25 s not waited for, and by that join's own answer, not those before it"
sleep() { :; }
world band=a answers= state=30; two; is band; ok "$R $DID$IS" "1 BAND bg,UP bg,UP bg,BAND either, " "...no answer on 2.4 GHz to either: on either band from then on"
world band=a no=yes state=30; two; ok "$R $DID" "1 BAND bg,UP bg,BAND either," "...not taken for another reason: not once more"
# --- on it on 2.4 GHz, left on either band: held there (hold_two)
hold() { : > "$OUT"; hold_two wlx0; did; }
world freq=2437 band=; hold; is freq band; ok "$DID$IS" "HELD,BAND bg, 2437 bg" "...on 2.4 GHz with its network on either band: kept to 2.4 GHz, wpa_supplicant told without letting go of it (it went back to a silent 5 GHz by itself: pi off for 28 s of every 72)"
hold; ok "$DID" "" "...once"
world freq=2437 band= wpa=FAIL; hold; is freq band; P="$DID$IS"; world freq=2437 band= wpa=none; hold; ok "$P $DID" "HELD,BAND bg,UP bg, 2437 bg BAND bg,UP bg," "...joined again on 2.4 GHz where wpa_supplicant can't be told"
world freq=2437 band= full=yes; hold; ok "$DID" "HELD," "...a disk that's full: wpa_supplicant told, and not joined again at every look"
world band=; hold; P=$DID; world freq=2437 band= ssid=Cafe; hold; ok "$P$DID" "" "...not on 5 GHz, nor on another network than the house's"
world band=a answers=bg state=30 "scan=Home:2437 MHz"; other; ok "$R $DID" "0 BAND bg,UP bg," "...no 5 GHz to be seen, 2.4 GHz there: joined on that"
world band=bg answers=a state=30 "scan=Home:5180 MHz"; other; is freq band; ok "$R $DID$IS" "0 BAND either,UP either, 5180 " "...kept to 2.4 GHz, and that gone, 5 GHz there: joined on that"
world band=a state=30 "scan=Cafe:2412 MHz"; other; ok "$R $DID" "1 " "...not away from the house, with neither seen"
world band=a answers=bg state=30 "scan=Cafe:2412 MHz
Home:2437 MHz"; printf 'Cafe\nHome\n' > "$FIVE"; other; ok "$R $DID" "0 BAND bg,UP bg," "...of two networks kept to 5 GHz, each tried"
printf 'Home\n' > "$FIVE"
# --- which network the adapter was joining, kept to that band (joining); joined on either again (to_either)
world band=a; ok "$(joining wlx0 a) $(joining wlx0 bg)" "Home " "...a join without an answer: the house's network, when that's what it was joining, kept to 5 GHz"
world band=bg; ok "$(joining wlx0 a) $(joining wlx0 bg)" " Home" "...or to 2.4 GHz for now"
world last=u-cafe; ok "$(joining wlx0 a)" "" "...not another network, kept to 5 GHz"
either() { : > "$OUT"; to_either wlx0 Home "why"; R=$?; did; }
world band=bg answers=a state=30; either; is freq band; ok "$R $DID$IS" "0 BAND either,UP either, 5180 " "...no answer on 2.4 GHz, kept to that for now: joined on either band"
either; ok "$R $DID" "1 " "...on either already: nothing to do"
"""), ("apart", KEEPER_ROUTER + r"""
# --- a device in the house that isn't found on 5 GHz any more, reached by a relay (apart)
looks() { local n=$1 s; while [ "$n" -gt 0 ]; do five; n=$(( n - 1 )); [ ! -e "$APART" ] || { read -r s < "$APART"; echo $(( s - 85 )) > "$APART"; }; done; }   # (85 s apart)
world "relayed=192.168.7.20" found2=192.168.7.20
looks 3; did; ok "$DID" "" "The hotspot keeper leaves 5 GHz as it is when a device in the house isn't found there, reached by a relay, for less than four minutes"
put found=192.168.7.20; five; put found=; looks 3; did; ok "$DID" "" "...nor when it was found at one of its looks"
five; did; is freq; read -r n < "$FIVE_OFF"; ok "$DID$IS $n" "RESCAN,BAND bg,UP bg, 2437 1" "...after four minutes of it: on 2.4 GHz, where it's found again"
ok "$(says "LOG a device in the house doesn't find the adapter (wlx0) on 5 GHz any more, and goes round by a relay: joining Home 4 on 2.4 GHz")" 1 "...said"
world "relayed=192.168.7.20" signal=30; looks 4; did; is freq; ok "$DID$IS" "RESCAN, 5180" "...not where 2.4 GHz is too weak"
world "relayed=192.168.7.20"; looks 4; is freq; ok "$(says "LOG it isn't found on 2.4 GHz either")$IS" "1 2437" "...not found there either: said"
five; did; is freq; ok "$DID$IS" "RESCAN,BAND a,UP a, 5180" "...so back on 5 GHz at the next look"
looks 4; did; ok "$DID" "" "...and let be, for half a day"
ago 43300 "$APART_OFF"; looks 4; is freq; ok "$IS" " 2437" "...then looked at again"
world "relayed=192.168.7.20"; echo $(( now - 5000 )) > "$APART"; ago 200 "$APART"; five; did; ok "$DID" "" "...looks too far apart don't count as one after the other"
"""), ("password, look", KEEPER_ROUTER + r"""
# --- a password asked for again (asked_again)
sleep() { [ "$1" = 3 ] || return 0; get after; [ -z "$V" ] || put "state=$V"; }
again() { : > "$OUT"; asked_again wlx0; R=$?; did; }
world state=60 after=50; again; ok "$R $DID" "1 " "The hotspot keeper lets a join ask for its password for a moment, as each does"
world state=60 after=; again; is state; ok "$R $DID$IS" "0 UP a, 100" "...NetworkManager waiting for one that has worked today: joined again at once (it gives up after two minutes otherwise)"
world state=60 worked=0; again; ok "$R $DID" "1 " "...not a new network's"
world state=60 worked=$(( now - 90000 )); again; ok "$R $DID" "1 " "...nor one that hasn't worked for a day"
world state=60 answers=; P=""; for _ in 1 2 3 4; do put state=60; again; P="$P$R $DID"; done
ok "$P" "4 UP a,4 UP a,4 UP a,1 " "...three times at most (changed after all, say: its question left open)"
world state=30 gave=yes; again; is state; ok "$R $DID$IS" "0 UP a, 100" "...given up on at once, not asked: joined again at once too"
world state=30; again; ok "$R $DID" "1 " "...off a network for another reason: not this"
world state=60 last=u-spot; again; ok "$R $DID" "1 " "...nor the hotspot's own"
sleep() { :; }
# --- one of the networks it knows joined (join_known): by their uuids
joined() { : > "$OUT"; join_known wlx0; R=$?; did; }
known() { printf '%s\n' u-old u-cafe u-home; }
router=$(declare -f nmcli); eval "router_${router#*nmcli}"   # (as above, and what join_known asks of a uuid alone)
nmcli() {
  case "$*" in
    "-e no -g 802-11-wireless.ssid connection show u-home"|"-e no -g 802-11-wireless.ssid connection show u-old") echo Home ;;
    "-e no -g 802-11-wireless.ssid connection show u-cafe") echo Cafe ;;
    "-g 802-11-wireless.band connection show u-home") say band ;;
    "-g 802-11-wireless.band connection show u-"*|"-g match.interface-name connection show u-cafe"|"-g connection.interface-name connection show u-cafe") ;;
    "-g connection.id connection show u-home") echo "Home 4" ;;
    *) router_ "$@" ;;
  esac
}
world state=30 "scan=Home:5180 MHz"; joined; ok "$R $DID" "0 RESCAN,UP a," "...the one in range joined on the adapter, not wlan0's of the same name"
world state=30 "scan=Home:2437 MHz"; joined; ok "$R $DID" "1 RESCAN," "...none of them on the band it's kept to: none joined"
sleep() { [ "$1" = 1 ] || return 0; get next; [ -z "$V" ] || put "state=$V"; }
world state=50 next=70 "scan=Home:5180 MHz"; joined; ok "$R $DID" "0 RESCAN," "...NetworkManager joining one meanwhile: left to finish"
world state=50 next=60 "scan=Home:5180 MHz"; joined; ok "$R $DID" "0 RESCAN,UP a," "...once it asks for its password instead: joined here"
world state=50 next=60 answers= fails=60 "scan=Home:5180 MHz"; joined; ok "$R $DID" "1 RESCAN,UP a," "...and not taken for joining when it asks again (the hotspot stayed off for minutes)"
sleep() { [ "$1" != 1 ] || command sleep 0.3; }
world state=30 answers= fails=60 slow=60 "scan=Home:5180 MHz"; t=$SECONDS; joined; t=$(( SECONDS - t )); ok "$R $DID $(( t < 50 ))" "1 RESCAN,UP a, 1" "...given up as soon as NetworkManager waits for someone to type the password, not a minute later"
world state=30 answers= fails=50 slow=20 "scan=Home:5180 MHz"; t=$SECONDS; joined; t=$(( SECONDS - t )); ok "$R $DID $(( t > 17 ))" "0 RESCAN,UP a, 1" "...one still at it waited for"
sleep() { :; }
world state=30 answers= fails=70 "scan=Home:5180 MHz"; joined; ok "$R $DID" "0 RESCAN,UP a," "...one slow to give an address: left to finish too"
world state=30 answers= fails=60 "scan=Home:5180 MHz"; joined; ok "$R $DID" "1 RESCAN,UP a," "...one waiting for someone to type its password: not (the hotspot never came on)"
world state=30 active=u-home:wlan0 "scan=Home:5180 MHz"; P=""
for t in 60 1700 1900; do joined; P="$P$R $DID "; put state=30; ago "$t" "$ITS_TRIED"; done; joined
ok "$P$R $DID" "0 RESCAN,UP a, 1 RESCAN, 1 RESCAN, 0 RESCAN,UP a," "...one saved for either Wi-Fi that wlan0 is on: taken off it for the adapter at most every half hour"
unset -f iw nmcli journalctl
# --- the keeper's look at a travel router (travel)
state() { echo "$ST"; }
moved_off() { return 1; }; asked_again() { return "$ASKS"; }; been_on() { return 0; }
stuck_handshakes() { echo "$STUCK"; }; unanswered() { echo "$SILENT"; }; asking() { echo "$ASKING"; }
to_two() { echo "TWO $3" >> "$OUT"; return "$TWO"; }; to_either() { echo "EITHER $3" >> "$OUT"; return "$TWO"; }
other_band() { echo OTHER >> "$OUT"; return 1; }
joining() { [ "$HOUSE" = "$2" ] && echo Home; }; sees() { [ "$SEES" = "$3" ]; }
SILENT=0 ASKING=0 ASKS=1 TWO=1 HOUSE=a SEES= HOT=0 WLAN0=1
replug() { echo "REPLUG $3 $4" >> "$OUT"; return "${RC:-0}"; }
join_known() { echo "JOIN $*" >> "$OUT"; return 1; }
active() { return "$HOT"; }; on_network() { return "$WLAN0"; }; hotspot_mode() { return 1; }; hotspot_on() { echo HOTSPOT_ON >> "$OUT"; }; reload_if_stuck() { :; }
nmcli() { echo "NMCLI $*" >> "$OUT"; }
keep_five() { echo "FIVE $1" >> "$OUT"; }; hold_two() { echo "$ST" >> "$D/held"; }
run() { rm -f "$OUT"; touch "$OUT"; travel wlx0; echo $?; }
echo $(( now - 40 )) > "$A_SINCE"; touch "$UPLINK" "$A_LOOKED"
ST=30 STUCK=2 RC=0; r=$(run); ok "$r $(grep -c '^REPLUG 300 had its handshake' "$OUT")" "0 1" "...two turned away while it's the way out: taken off its USB port and put back, nothing more"
rm -f "$UPLINK"; r=$(run); ok "$r $(grep -c '^REPLUG 300' "$OUT")" "1 1" "...two turned away while wlan0 is the way out: put back, and wlan0 looked after as usual"
touch "$UPLINK"; ST=30 STUCK=1; r=$(run); ok "$r $(grep -c '^REPLUG' "$OUT")" "0 0" "...one turned away: not yet (its three minutes first)"
ST=30 STUCK=3 RC=1; r=$(run); ok "$r $(grep -c '^REPLUG' "$OUT")" "0 1" "...put back too lately: on as before (its three minutes)"
ST=50 STUCK=0 RC=0; r=$(run); ok "$r $(grep -c '^REPLUG' "$OUT")" "0 0" "...NetworkManager joining it: left to it"
ST=100; r=$(run); ok "$r $(grep -c '^FIVE wlx0$' "$OUT")" "0 1" "...on a network: the way out, its house's network kept to 5 GHz (keep_five)"
echo $(( now - 5 )) > "$A_SINCE"
ST=50 SILENT=1 TWO=0; r=$(run); ok "$r $(cat "$OUT")" "0 TWO the router doesn't answer the adapter (wlx0) on 5 GHz" "...a join with no answer at all: on 2.4 GHz at once, NetworkManager's own tries on 5 GHz not waited for, wlan0 and the hotspot left as they are"
ST=60 ASKS=0; r=$(run); ok "$r $(cat "$OUT")" "0 TWO the router doesn't answer the adapter (wlx0) on 5 GHz" "...that first, when NetworkManager asks for its password after it"
ST=50 ASKS=1 HOUSE=; r=$(run); ok "$r $(cat "$OUT")" "0 " "...another network than the house's (away from it, say): not that"
HOUSE=bg SEES=a; r=$(run); ok "$r $(cat "$OUT")" "0 EITHER the router doesn't answer the adapter (wlx0) on 2.4 GHz" "...kept to 2.4 GHz for now, and no answer there: on either band, where it's seen on 5 GHz"
SEES=; r=$(run); ok "$r $(cat "$OUT")" "0 " "...not where it isn't"
echo $(( now - 170 )) > "$A_SINCE"
ST=70 SILENT=0 ASKING=60 HOUSE=a; r=$(run); ok "$r $(cat "$OUT")" "0 " "...waiting for its address: left to it, however long it was off its network before that"
ASKING=95; r=$(run); ok "$r $(cat "$OUT")" "0 TWO the adapter (wlx0) gets no address on 5 GHz" "...none after a minute and a half: on 2.4 GHz"
HOUSE=bg SEES=a; r=$(run); ok "$r $(cat "$OUT")" "0 EITHER the adapter (wlx0) gets no address on 2.4 GHz" "...none there either: on either band"
echo $(( now - 5 )) > "$A_SINCE"; HOUSE=a SEES= ASKING=0
ST=30 SILENT=3 TWO=1; r=$(run); ok "$r $(grep -c '^REPLUG' "$OUT")" "0 0" "...no answer on 2.4 GHz either: its next tries first"
SILENT=4; r=$(run); ok "$r $(grep -c '^REPLUG 300 got no answer to its last 4 joins' "$OUT")" "0 1" "...four with no answer: taken off its USB port and put back"
SILENT=0; echo $(( now - 45 )) > "$A_SINCE"; ago 70 "$A_LOOKED"; r=$(run); ok "$r $(tr '\n' ',' < "$OUT")" "0 JOIN wlx0,OTHER," "...none of the networks it knows joined after half a minute: the house's on its other band, if it's seen there"
echo $(( now - 200 )) > "$A_SINCE"; r=$(run); ok "$r $(grep -cE '^(NMCLI connection down|HOTSPOT_ON)' "$OUT") $([ -e "$UPLINK" ] || echo gone)" "0 2 gone" "...off for three minutes: wlan0 the way out, as before"
# --- wlan0 the way out in its place: until the adapter has been on a network for a minute
ST=100 HOT=1 WLAN0=0; rm -f "$D/held"; r=$(run); ok "$r $(cat "$OUT" "$D/held") $([ -e "$UPLINK" ] || echo not yet)" "1 100 not yet" "...the adapter on a network again, wlan0 on one too: a minute on its own first (one that drops off again at once had the Pi offline three minutes more), held on its band meanwhile"
ST=30; r=$(run); ok "$r $([ -e "$TOOK" ] && [ ! -s "$TOOK" ] && echo afresh)" "1 afresh" "...off it again meanwhile: its minute starts over"
echo $(( now - 65 )) > "$TOOK"
ST=100; r=$(run); ok "$r $(grep -c '^HOTSPOT_ON' "$OUT") $([ -s "$UPLINK" ] && echo out) $([ -e "$TOOK" ] || echo gone)" "0 1 out gone" "...after that minute: the way out again, the hotspot beside it"
: > "$TOOK"; WLAN0=1; r=$(run); ok "$r $(grep -c '^HOTSPOT_ON' "$OUT")" "0 1" "...at once when wlan0 is on none"
keep_five() { ST=30; }; WLAN0=0; r=$(run); ok "$r $(grep -c '^HOTSPOT_ON' "$OUT")" "1 0" "...off its network by then (its try at 5 GHz, and the way back, failed): wlan0 left on its own"
keep_five() { :; }; STUCK=0 SILENT=0 ASKING=0 HOUSE=; rm -f "$D/held"; for ST in 30 50 60 70 100; do r=$(run); done
ok "$(tr '\n' ' ' < "$D/held")" "70 100 " "...held on its band as soon as it's on an access point, its address come or not"
"""),
                 ("a look", r"""
# --- wlan0's own look, with what it finds stood in for: its state (S), its link (LINK), the hotspot (HOT, PHONES), a known
# network in range (SEEN) and taking it (TAKES), its password asked for and given again (AGAIN)
TRAVEL=$D/travel; SINCE=$D/since; LOOKED=$D/looked; IN_RANGE=0
adapter() { return 1; }; travel() { echo TRAVEL >> "$OUT"; }; known() { echo u-home; }; moved_off() { return 1; }
hotspot_mode() { [ -n "$MODE" ]; }; on_network() { [ -n "$LINK" ]; }; active() { [ -n "$HOT" ]; }
hotspot_on() { echo "HOTSPOT $1" >> "$OUT"; }; iw() { [ -z "$PHONES" ] || echo "Station aa:bb"; }
asked_again() { echo ASKED >> "$OUT"; [ -n "$AGAIN" ]; }
join_known() { echo JOIN >> "$OUT"; IN_RANGE=${SEEN:-0}; [ -n "$TAKES" ]; }
nmcli() { case "$*" in "-g GENERAL.STATE device show wlan0") echo "$S (a state)" ;; "connection down Hand Tracker hotspot") echo DOWN >> "$OUT" ;; *) echo "UNEXPECTED nmcli $*" >> "$OUT" ;; esac; }
look() { # how long without a network (none: with one until now), how often its password was asked for, what's different, then how it's run
  local off=$1 asked=$2; shift 2
  local S=30 LINK="" HOT="" PHONES="" SEEN="" TAKES="" AGAIN="" MODE="" how=check
  while [ $# -gt 0 ]; do case "$1" in *=*) local "$1" ;; *) how=$1 ;; esac; shift; done
  rm -f "$SINCE" "$ASKED.wlan0" "$LOOKED"; : > "$OUT"; ago 200 "$LOOKED"
  [ "$off" = none ] || echo $(( now - off )) > "$SINCE"
  [ "$asked" = 0 ] || echo "$asked" > "$ASKED.wlan0"
  ( set -- "$how"; source "$D/main.sh" )
  R=$(tr '\n' ',' < "$OUT"); L=none; [ ! -s "$SINCE" ] || L=$(( now - $(cat "$SINCE") )); [ ! -e "$ASKED.wlan0" ] || L="$L asked"
}
look 90 2 S=100 LINK=yes; ok "$R $L" " none" "The hotspot keeper's look: wlan0 on a network: nothing done, and it counts from nothing again"
look none 0 S=60; ok "$R $L" "ASKED, 0" "...its password asked for: given again, and its time without a network counts from there"
look none 0 S=60 AGAIN=yes; ok "$R $L" "ASKED, none" "...on it again so: counts from nothing"
look 100 3 S=60; ok "$R $L" "ASKED, 100 asked" "...asked for more often than that: whoever types it at the desktop let be"
look 10 0; ok "$R" "ASKED," "...without a network for less than half a minute: waits"
look 40 0 SEEN=1 TAKES=yes; ok "$R $L" "ASKED,JOIN, none" "...a known one in range joined after that"
look 40 0; ok "$R" "ASKED,JOIN,HOTSPOT no network," "...none in range: the hotspot"
look 160 0 SEEN=1; ok "$R" "ASKED,JOIN,LOG a network it knows is in range but didn't take it: trying again," "...one in range that doesn't take it: tried again for three minutes"
look 185 0 SEEN=1; ok "$R" "ASKED,JOIN,HOTSPOT no network," "...then the hotspot"
look 160 3 SEEN=1; ok "$R" "ASKED,JOIN,HOTSPOT the network it knows here wants another password," "...its password asked for three times, and waited for: the hotspot then (a desktop's next two minutes went by first)"
look 60 3 SEEN=1; ok "$R" "ASKED,JOIN,LOG a network it knows is in range but didn't take it: trying again," "...not before that"
look none 0 SEEN=1 now; ok "$R" "ASKED,JOIN,HOTSPOT no network," "...the hotspot asked for now: at once"
look 40 0 S=50 SEEN=1; ok "$R" "" "...NetworkManager joining one: left to it"
look none 0 S=100 HOT=yes PHONES=yes; ok "$R" "" "...the hotspot on with a phone on it: stays"
look none 0 S=100 HOT=yes; ok "$R" "DOWN,JOIN,HOTSPOT no known network in range," "...nobody on it: a known network looked for, and on again when there's none"
look none 1 S=100 HOT=yes SEEN=1; ok "$R $L" "DOWN,JOIN,LOG a network it knows is in range but didn't take it: trying again, 0 asked" "...one there that doesn't take it: tried for three minutes from then"
look none 3 S=100 HOT=yes SEEN=1; ok "$R" "DOWN,JOIN,HOTSPOT the network it knows here wants another password," "...one that wants another password: on again at once"
look none 0 S=100 HOT=yes MODE=yes; ok "$R" "" "...in hotspot mode it stays on"
look 40 0 MODE=yes SEEN=1; ok "$R" "HOTSPOT hotspot mode," "...and comes on, whatever's in range"
"""))


def keeper_script():
    """The hotspot keeper as pi/hotspot-setup.sh writes it."""
    with open(os.path.join(HERE, "..", "pi", "hotspot-setup.sh"), encoding="utf-8") as f:
        return f.read().replace("\r\n", "\n").split("<<'SCRIPT'\n", 1)[1].split("\nSCRIPT\n", 1)[0] + "\n"


def check_hotspot_keeper_relayed():
    """The hotspot keeper's RELAYED (its Python): of the user's devices, the ones in this house and in use that Tailscale
    reaches only by a relay, told by the addresses Tailscale knows them at (pi, 2026-12-23 16:25: the router's 5 GHz not
    passing on what its devices look for each other with)."""
    code = keeper_script().split("RELAYED='\n", 1)[1].split("\n'\n", 1)[0]
    house, other = "1.2.3.4:41641", "5.6.7.8:41641"   # (made up; addresses kept for examples aren't "global")
    peers = {   # what Tailscale says of each, and its addresses
        "relayed": (dict(Online=True, Active=True, CurAddr=""), [house, "192.168.7.20:41641", "10.42.0.1:41641", "[fe80::1]:41641"]),
        "direct": (dict(Online=True, Active=True, CurAddr="192.168.7.21:41641"), [house, "192.168.7.21:41641"]),
        "elsewhere": (dict(Online=True, Active=True, CurAddr=""), [other, "192.168.7.22:41641"]),
        "idle": (dict(Online=True, Active=False, CurAddr=""), [house, "192.168.7.23:41641"]),
        "off": (dict(Online=False, Active=False, CurAddr=""), [house, "192.168.7.24:41641"]),
        "new": (dict(Online=True, Active=True, CurAddr=""), None)}

    def ask(addrs, here="192.168.7.50/24", peers=peers):
        status = {"Self": {"Addrs": addrs}, "Peer": {"nodekey:" + k: dict(p, PublicKey="nodekey:" + k) for k, (p, _) in peers.items()} or None}
        netmap = {"Peers": [{"Key": "nodekey:" + k, "Endpoints": e} for k, (_, e) in peers.items()] or None}
        p = subprocess.run([sys.executable, "-c", code, here], input=json.dumps(status, indent=2) + "\n" + json.dumps(netmap) + "\n",
                           capture_output=True, text=True, timeout=60)
        return p.stdout.split(), p.stderr[-300:]
    own = [house, "192.168.7.50:41641", "[2001:db8::5]:41641"]
    check("The hotspot keeper finds the devices in the house that Tailscale reaches only by a relay", ask(own) == (["192.168.7.20"], ""), ask(own))
    check("...none on another network, where it doesn't know its own address outside, or with no devices",
          ask(own, "192.168.8.50/24") == ask(None) == ask(own, peers={}) == ([], ""), (ask(own, "192.168.8.50/24"), ask(None), ask(own, peers={})))


def check_hotspot_keeper_units():
    """pi/hotspot-setup.sh's keeper (its bash: KEEPER_CHECKS above) as a travel router's USB Wi-Fi adapter gets stuck
    (pi's RTL8822BU, 2026-12-21 17:34: after missed beacons, every handshake turned away for 12 minutes, until it was taken
    off its USB port and put back at ten minutes, and on the network 10 s later): taken off it and put back after two
    turned away, at most every five minutes, only when it has been on a network since the Pi started; the one at ten
    minutes off as before; and only a Wi-Fi's own failed band move taken for its (moved_off). And as the router's 5 GHz
    stops answering (2026-12-23 16:46) or passing on what its devices look for each other with (16:25): on 2.4 GHz
    meanwhile, 5 GHz tried again after longer and longer. Where bash is (on Windows, Git's), with GNU's stat and touch
    (not a Mac's)."""
    if sys.platform == "darwin":
        print("SKIP  the hotspot keeper's checks (GNU stat and touch)")
        return
    bash = git_bash()
    if not bash:
        print("SKIP  the hotspot keeper's checks (no bash)")
        return
    script = keeper_script()
    lines = script.split("\n")
    parts = []
    for name in KEEPER_PARTS:
        start = next(i for i, l in enumerate(lines) if l.startswith(name + "() {"))
        end = start if re.search(r"}\s*(#.*)?$", lines[start]) else next(i for i in range(start + 1, len(lines)) if lines[i] == "}")
        parts.extend(lines[start:end + 1])
    main = 'A=""\n' + script.split('\nA=""\n', 1)[1]   # (what it does at each look, after its parts)
    tmp = tempfile.mkdtemp(prefix="ht-keeper-")

    def part(n):
        folder = os.path.join(tmp, str(n))
        os.mkdir(folder)
        for name, text in (("fns.sh", "\n".join(parts) + "\n"), ("t.sh", KEEPER_HEAD + KEEPER_CHECKS[n][1]), ("keeper.sh", script),
                           ("main.sh", main)):
            with open(os.path.join(folder, name), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        d = folder.replace("\\", "/")
        # (a minute or so on Windows, where each program bash starts takes its time; ten times that on a PC being scanned)
        return subprocess.run([bash, d + "/t.sh", d], capture_output=True, text=True, timeout=900)
    try:
        with concurrent.futures.ThreadPoolExecutor(len(KEEPER_CHECKS)) as pool:
            ran = list(pool.map(part, range(len(KEEPER_CHECKS))))
        whole = subprocess.run([bash, "-n", tmp.replace("\\", "/") + "/0/keeper.sh"], capture_output=True, text=True, timeout=60)
        check("The hotspot keeper reads right as a whole (bash -n)", whole.returncode == 0, whole.stderr[-400:])
        for (name, text), p in zip(KEEPER_CHECKS, ran):
            said = [l for l in p.stdout.splitlines() if l.startswith(("PASS  ", "FAIL  "))]
            check("The hotspot keeper's checks ran (bash: %s)" % name, p.returncode == 0 and not p.stderr and
                  len(said) == len(re.findall(r"(?:^|; )ok ", text, re.M)), (len(said), (p.stderr or p.stdout)[-400:]))
            for l in said:
                name, _, detail = l[6:].partition(" (got: ")
                check(name, l.startswith("PASS"), detail[:-1])
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def check_hotspot_installer():
    """pi/hotspot-setup.sh itself: the saved networks its keeper changes too (kept to 5 GHz, or to 2.4 GHz for now) changed
    with the keeper's looks held back (a rehearsal, 2026-12-23: `--travel` on a Pi that was a travel router already, and the
    look started as the hotspot went off kept a network to 5 GHz that had just become wlan0's own); and the house's network
    on either band again once nothing looks after it. The latter where bash is (on Windows, Git's)."""
    with open(os.path.join(HERE, "..", "pi", "hotspot-setup.sh"), encoding="utf-8") as f:
        before, rest = f.read().replace("\r\n", "\n").split("<<'SCRIPT'\n", 1)
    start, _, rest = rest.split("\nSCRIPT\n", 1)[1].partition("\nhold_keeper\n")
    held, _, end = rest.partition("\nlet_keeper\n")
    changes = [len(re.findall(r"nmcli (?:--wait \d+ )?connection (?:modify|add|delete|clone|up|down)\b", t)) for t in (start, held, end)]
    looks = [("hand-tracker-hotspot.timer" in t, '"$BIN" now' in t) for t in (start, held, end)]
    check("Setting up the hotspot changes the saved networks with its keeper held back, which looks again only after that",
          changes[0] == changes[2] == 0 < changes[1] and looks == [(False, False), (False, False), (True, True)], (changes, looks))
    gone = before.split('= "--remove" ]; then\n', 1)[1].split("\nfi\n", 1)[0]
    at = [gone.find(w) for w in ("systemctl disable --now", "hold_keeper", "free_five", "nmcli connection delete")]
    check("...and so does taking it away", -1 not in at and at == sorted(at), at)
    bash = git_bash()
    if not bash:
        print("SKIP  the house's network freed as the hotspot's keeper goes (no bash)")
        return
    t = "free_five() {\n" + before.split("\nfree_five() {\n", 1)[1].split("\n}\n", 1)[0] + "\n}\n" + r"""
FIVE=$1/five; printf 'Home\n' > "$FIVE"
T='u-two||wlx*|bg|Home
u-either|||a|Home
u-low|||bg|Home
u-five||wlx*|a|Home
u-own|wlan0||a|Home
u-cafe||wlx*|bg|Cafe
u-free||||Home'
field() { printf '%s\n' "$T" | awk -F'|' -v u="$1" -v n="$2" '$1 == u { print $n }'; }
nmcli() {
  local u=${!#}
  case "$*" in
    "-t -f UUID,TYPE connection show") printf '%s\n' "$T" | sed 's/|.*/:802-11-wireless/'; echo u-lan:802-3-ethernet ;;
    "-g connection.interface-name,match.interface-name connection show "*) field "$u" 2; field "$u" 3 ;;
    "-g 802-11-wireless.band connection show "*) field "$u" 4 ;;
    "-e no -g 802-11-wireless.ssid connection show "*) field "$u" 5 ;;
    "connection modify "*" 802-11-wireless.band ") echo "FREED $3" ;;
    *) echo "UNEXPECTED nmcli $*" ;;
  esac
}
free_five; : > "$FIVE"; echo "with none written down:"; free_five
"""
    tmp = tempfile.mkdtemp(prefix="ht-installer-")
    try:
        with open(os.path.join(tmp, "t.sh"), "w", encoding="utf-8", newline="\n") as f:
            f.write(t)
        d = tmp.replace("\\", "/")
        p = subprocess.run([bash, d + "/t.sh", d], capture_output=True, text=True, timeout=300)
        check("...the house's network is on either band again, where the keeper kept it to one on the adapter (no other network, and not wlan0's own)",
              p.stdout.splitlines() == ["FREED u-two", "FREED u-either", "FREED u-low", "with none written down:"] and not p.stderr, (p.stdout, p.stderr[-300:]))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def check_hotspot_turtle(W, Node, sim):
    """wifi.py's Transmission turtle (the user, 2026-12-22: "Can you have it so that when someone joins pis hotspot it turns
    on turtle mode for transmission?" -> "Turn off again (Recommended)", "make a toggle to ignore a device"): on as a
    device joins the device's own network, off a minute after the last one's left, never one turned on by someone else,
    left off where it's turned off by hand, an ignored device not counted. With a stand-in Transmission."""
    class Transmission:  # (what modules/apps.py says of the cluster's)
        def __init__(self):
            self.on, self.answers, self.hand, self.seconds, self.told, self.home = False, True, {"at": 0, "on": None}, 99999, [], True

        def is_home(self, node):
            return self.home

        def turtle_on(self, node):
            return self.on if self.answers else None

        def turtle_by_hand(self):
            return self.hand

        def tr_seconds(self, node):
            return self.seconds

        def set_turtle(self, node, on):
            self.on = on
            self.told.append(on)

    class Pi(Node):
        def __init__(self, tr):
            Node.__init__(self)
            self.settings.update(band="a", turtle=True)
            self.modules = {"apps": types.SimpleNamespace(mod=tr)}
            self.names = {"02:00:00:00:00:11": "Kates-iPhone"}

        def root(self, action, *words, timeout=0):
            self.jobs.append(action)
            return {"ok": True, "names": self.names} if action == "hotspot-names" else {"ok": False, "error": action}

    KATE, TV = {"mac": "02:00:00:00:00:11", "s": 4}, {"mac": "02:00:00:00:0a:22", "s": 7200}

    def look(node, *there, later=0):  # (who's on it now, `later` seconds on)
        W._turtle["last"] -= later
        with open(sim, "w") as f:
            json.dump({"travel": True, "uplink": None, "own": {"ssid": "HandTracker-Pi", "band": "a", "channel": 36, "on": True,
                                                               "devices": len(there), "stations": list(there)}}, f)
        W.tick(node)
        return node.memory("wifi").get("turtle")

    def fresh():
        W._now.update(reading=None, at=0)
        W._turtle.update(last=0, on=0)
        W._names.clear()
        tr = Transmission()
        return tr, Pi(tr)

    saved = os.environ.get("HT_CLUSTER_SIM_WIFI")
    os.environ["HT_CLUSTER_SIM_WIFI"] = sim
    try:
        tr, pi = fresh()
        nobody = (look(pi), list(tr.told), W.status(pi).get("onIt"))
        joined = (look(pi, KATE), tr.on, [t for t, _ in pi.events], W.turtle_why(pi))
        st = W.status(pi)
        look(pi, KATE)
        check("Someone joining its own network turns Transmission's turtle on, once, and says who (the name it gave, from the root helper)",
              nobody == (None, [], []) and joined == ("ours", True, ["Transmission's turtle on: Kates-iPhone on HandTracker-Pi."], "a device is on HandTracker-Pi")
              and tr.told == [True] and pi.jobs == ["hotspot-names"] and [(p["name"], p["s"], p["ignored"]) for p in st["onIt"]] == [("Kates-iPhone", 4, False)]
              and st["turtle"] == "ours", (nobody, joined, tr.told, pi.jobs, st))
        check("...its address isn't given out, only a short code for it", KATE["mac"] not in json.dumps(st) and bool(re.fullmatch(r"[0-9a-f]{12}", st["onIt"][0]["id"])), st)
        asleep = (look(pi), tr.on, look(pi, later=30), tr.on)
        back = (look(pi, KATE), look(pi, later=30), list(tr.told))
        gone = (look(pi, later=31), tr.on, pi.events[-1][0], W.turtle_why(pi))
        check("...off again a minute after the last one's left; one gone for less (a phone asleep) changes nothing",
              asleep == ("ours", True, "ours", True) and back == ("ours", "ours", [True]) and gone == (None, False, "Transmission's turtle off: nobody's on HandTracker-Pi now.", None),
              (asleep, back, gone))

        tr, pi = fresh()
        tr.on = True   # (Jellyfin's turtle, or one turned on by hand)
        theirs = (look(pi, KATE), look(pi, later=99), list(tr.told), tr.on)
        look(pi, KATE)
        tr.on = False  # (Jellyfin's done, someone's still there)
        after = (look(pi, KATE), tr.on, look(pi, later=99), tr.on)
        check("...one that was on already isn't turned off as they leave; once it goes off with someone still there, it's on for them",
              theirs == ("theirs", None, [], True) and after == ("ours", True, None, False), (theirs, after, tr.told))

        tr, pi = fresh()
        look(pi, KATE)
        tr.on, tr.hand = False, {"at": time.time(), "on": False}   # (the page's Turtle off)
        hand = (look(pi, KATE), look(pi, KATE), look(pi, later=30), look(pi, KATE), tr.on, look(pi, later=99), look(pi, KATE), tr.on)
        tr.on = False   # (Transmission's own window: it's been running all along)
        window = (look(pi, KATE), tr.on)
        look(pi, later=99), look(pi, KATE)
        tr.on, tr.seconds = False, 0   # (Transmission started again, without it)
        time.sleep(0.05)   # (later than the look before it: Windows' clock moves in steps of 16 ms)
        again = (look(pi, KATE), tr.on)
        check("...turned off by hand while they're there: left off till they've all left, then on for the next; one Transmission lost as it started again is put back",
              hand == ("manual", "manual", "manual", "manual", False, None, "ours", True) and window == ("manual", False) and again == ("ours", True), (hand, window, again))

        tr, pi = fresh()
        look(pi, KATE, TV)
        first = {p["name"]: p for p in W.status(pi)["onIt"]}
        said = [W.act_ignore(pi, {"id": first["Kates-iPhone"]["id"], "on": True})]
        one = (look(pi, KATE, TV), tr.on)
        said.append(W.act_ignore(pi, {"id": first["Device …0a:22"]["id"], "on": True}))
        both = (look(pi, KATE, TV), tr.on, pi.events[-1][0])
        away = (look(pi, TV), [(p["name"], p["ignored"], bool(p.get("away"))) for p in W.status(pi)["onIt"]])
        kept = json.dumps(pi.mem["ignored"])
        said.append(W.act_ignore(pi, {"id": first["Device …0a:22"]["id"], "on": False}))
        counts = (look(pi, TV), tr.on, len(pi.mem["ignored"]))
        no = W.act_ignore(pi, {"id": "somebody", "on": True})
        check("A device ignored doesn't count: the turtle stays for the others, goes off at once when all there are ignored, and comes back when one counts again",
              one == ("ours", True) and both == (None, False, "Transmission's turtle off: who's on HandTracker-Pi is ignored.") and counts == ("ours", True, 1)
              and all(a["ok"] for a in said) and no["ok"] is False, (one, both, counts, said, no))
        check("...it's kept by its short code and name, listed while it's away too", away == (None, [("Device …0a:22", True, False), ("Kates-iPhone", True, True)])
              and KATE["mac"] not in kept and TV["mac"] not in kept, (away, kept))

        tr, pi = fresh()
        pi.names[TV["mac"]] = "Kates-iPhone"
        look(pi, KATE, TV)
        same = [p["name"] for p in W.status(pi)["onIt"]]
        look(pi, TV)
        alone = [p["name"] for p in W.status(pi)["onIt"]]
        check("...two that gave the same name (every iPhone says \"iPhone\") told apart by the end of their addresses",
              same == ["Kates-iPhone …00:11", "Kates-iPhone …0a:22"] and alone == ["Kates-iPhone"], (same, alone))

        tr, pi = fresh()
        tr.answers = False
        silent = (look(pi, KATE), list(tr.told))
        tr.answers = True
        answered = (look(pi, KATE), tr.on)
        W._now.update(reading=None, at=0)
        W._turtle.update(last=0, on=0)   # (this service started again, everyone gone meanwhile)
        restarted = (look(pi), tr.on)
        look(pi, KATE)
        pi.settings["turtle"] = False
        switched = (look(pi, KATE), tr.on, "onIt" in W.status(pi))
        pi.settings["turtle"] = True
        look(pi, KATE)
        W.off(pi)
        off = (pi.mem.get("turtle"), tr.on)
        tr.home = False
        elsewhere = (look(pi, KATE), tr.on, "onIt" in W.status(pi))
        check("...Transmission not answering: tried again; turned off after a restart of this service, with its switch, and with the module; only where Transmission's kept",
              silent == (None, []) and answered == ("ours", True) and restarted == (None, False) and switched == (None, False, False) and off == (None, False)
              and elsewhere == (None, False, False), (silent, answered, restarted, switched, off, elsewhere))
    finally:
        if saved is None:
            os.environ.pop("HT_CLUSTER_SIM_WIFI", None)
        else:
            os.environ["HT_CLUSTER_SIM_WIFI"] = saved
    dump = ("Station 02:00:00:00:00:11 (on wlan0)\n\tinactive time:\t20 ms\n\tauthorized:\tyes\n\tconnected time:\t345 seconds\n"
            "Station 02:00:00:00:00:12 (on wlan0)\n\tauthorized:\tno\n\tconnected time:\t1 seconds\n")
    check("...iw's list of who's on it read, without one that hasn't given the password", W.parse_stations(dump) == [{"mac": "02:00:00:00:00:11", "s": 345}]
          and W.parse_stations("") == [], W.parse_stations(dump))


def check_wifi_watchdog_units():
    """pi/wifi-watchdog.sh's look (its Python, with its pretend Pi: WIFI_WATCHDOG_FAKE) as a travel router's USB Wi-Fi
    adapter is the way out (pi/hotspot-setup.sh --travel; the user, 2026-12-21: "1 and 2"): the adapter looked after in
    wlan0's place, off a network left to the hotspot's keeper, a silent network's adapter taken off its USB port and put
    back, never a restart for it; and wlan0's driver still reloaded as before. (Elsewhere than Linux, fcntl and syslog
    stood in for.)"""
    tmp = tempfile.mkdtemp(prefix="ht-wd-")
    with open(os.path.join(HERE, "..", "pi", "wifi-watchdog.sh"), encoding="utf-8") as f:
        script = f.read()
    code = script.split("cat > \"$CHECK.new\" <<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
    with open(os.path.join(tmp, "wd.py"), "w", encoding="utf-8") as f:
        f.write(code + "\n")
    stubs = os.path.join(tmp, "stubs")
    os.makedirs(stubs)
    if os.name == "nt":
        with open(os.path.join(stubs, "fcntl.py"), "w") as f:
            f.write("LOCK_EX = 2\nLOCK_NB = 4\n\n\ndef flock(*a):\n    pass\n")
        with open(os.path.join(stubs, "syslog.py"), "w") as f:
            f.write("LOG_NOTICE = 5\n\n\ndef openlog(*a):\n    pass\n\n\ndef syslog(*a):\n    pass\n")
    path = os.path.join(tmp, "world.json")

    def world(w):
        with open(path, "w") as f:
            json.dump(w, f)

    def look(n=1, every=60, **change):
        errors = []
        for _ in range(n):
            with open(path) as f:
                w = json.load(f)
            w.update(change)
            w["now"] = w.get("now", 1.8e9) + every
            world(w)
            env = dict(os.environ, WIFI_WATCHDOG_FAKE=path, WIFI_WATCHDOG_RUN=os.path.join(tmp, "run"),
                       WIFI_WATCHDOG_KEEP=os.path.join(tmp, "keep"), PYTHONPATH=stubs)
            p = subprocess.run([sys.executable, os.path.join(tmp, "wd.py")], env=env, capture_output=True, text=True, timeout=60)
            if p.returncode or p.stderr.strip():
                errors.append(p.stderr[-300:])
        with open(path) as f:
            w = json.load(f)
        w["errors"] = errors
        return w

    def fresh():
        for d in ("run", "keep"):
            shutil.rmtree(os.path.join(tmp, d), ignore_errors=True)

    world({"network": None, "why": "disconnected", "kernel": ["brcmfmac: brcmf_escan_timeout: timer expired"]})
    look(1)
    w = look(2, kernel=["brcmfmac: PSM's watchdog has fired"])
    check("Wi-Fi recovery: wlan0 off a network with its chip in trouble has its driver reloaded, as before",
          w.get("did") == ["reload"] and not w["errors"], (w.get("did"), w["errors"]))
    fresh()
    usb = dict(uplink="wlx001122334455", usb="/sys/bus/usb/devices/4-1", driver="rtw88_8822bu")
    world(dict(usb, network="Home", gateway=["192.168.1.254", True], neighbour=None))
    w = look(1)
    check("...a travel router's adapter the way out: looked after in wlan0's place (said)",
          any("Looking after wlx001122334455 now" in x for x in w.get("said", [])) and not w["errors"], (w.get("said"), w["errors"]))
    w = look(3, network=None, why="disconnected", kernel=["rtw88_8822bu 4-1:1.0: read register 0x10 failed with -71"])
    check("...the adapter off a network, with USB errors: left to the hotspot's keeper (falls back to wlan0)", not w.get("did"), w.get("did"))
    w = look(3, network="Home", gateway=["192.168.1.254", False], neighbour=None, kernel=[])
    check("...on a network whose router and all else stay silent: taken off its USB port and put back, not a driver reload",
          w.get("did") == ["replug"], (w.get("did"), w.get("said")))
    w = look(12, network=None, kernel=["usb 4-1: USB disconnect, device number 3"])
    said = [x for x in w.get("said", []) if "USB Wi-Fi adapter" in x]
    check("...and never a restart of the Pi for it (nor one promised)", "restart" not in w.get("did", []) and said
          and not any("restarted once" in x for x in said), (w.get("did"), w.get("said", [])[-3:]))
    w = look(1, uplink="wlan0", usb=None, driver="brcmfmac", network="Home", gateway=["192.168.1.254", True])
    check("...back on wlan0 (the keeper fell back): said, its counts afresh", any("Looking after wlan0 now" in x for x in w.get("said", [])),
          w.get("said", [])[-2:])

    # The adapter frozen on its network (pi's RTL8822BU, 2026-12-21 18:18 and 18:40: "connected", nothing through, its
    # USB reads and writes timing out; the user: "Fix both"): off its USB port and back within about two minutes.
    frozen = dict(usb, network="Home", gateway=["192.168.1.254", None, False], neighbour=None, inet4=False, inet6=False)

    def frozen_world(**change):
        fresh()
        world(dict(frozen, **change))

    frozen_world()
    w = look(1)
    check("Wi-Fi recovery: a travel router's adapter on a network that passes nothing (router, network, internet): not yet at the first look",
          not w.get("did") and not w["errors"], (w.get("did"), w["errors"]))
    w = look(1)
    check("...taken off its USB port and put back at the second, said, the keeper's stamp set (so it doesn't as well)",
          w.get("did") == ["replug"] and w.get("replugged") == w["now"]
          and any("nothing has got through the adapter" in x and "Taking it off its USB port" in x for x in w.get("said", [])),
          (w.get("did"), w.get("said", [])[-2:]))
    frozen_world(kernel=["rtw88_8822bu 4-1:1.0: rtw_usb_reg_sec: reg 0x4e0, usb write 1 fail, status: -110"])
    w = look(1)
    check("...not sooner for its driver's USB timeouts (\"status: -110\": pi's writes those while it works too)",
          not w.get("did"), w.get("did"))
    w = look(1, kernel=["rtw88_8822bu 4-1:1.0: failed to get tx report from firmware"])
    check("...and its driver's lines meanwhile (\"status: -110\", \"failed to get tx report\") taken for trouble, the last said with the replug",
          w.get("did") == ["replug"] and any("failed to get tx report from firmware" in x for x in w.get("said", [])),
          (w.get("did"), w.get("said", [])[-1:]))
    fresh()
    world(dict(usb, network="Home", gateway=["192.168.1.254", True], neighbour=None, rx=1))
    look(1)
    for n in range(2, 6):
        w = look(1, rx=n, kernel=["rtw88_8822bu 4-1:1.0: rtw_usb_reg_sec: reg 0x4e0, usb write 1 fail, status: -110"])
    check("...the adapter working (things received, its router answering) with those lines: left alone",
          not w.get("did") and not w["errors"], (w.get("did"), w.get("said", [])[-2:], w["errors"]))
    frozen_world(replugged=1.8e9 - 60)
    w = look(4)
    said = [x for x in w.get("said", []) if "again once five minutes have passed" in x]
    check("...not within five minutes of the keeper taking it off USB (said once), then it is",
          w.get("did") == ["replug"] and len(said) == 1 and w.get("replugged") == w["now"], (w.get("did"), said))
    frozen_world(neighbour="192.168.1.70")
    w = look(3)
    check("...not when something else on its network answers (its router's to blame: the IPv6 fallback instead)",
          "replug" not in w.get("did", []) and "ipv6 on u-home" in w.get("did", []), w.get("did"))
    frozen_world(inet4=True)
    w = look(3)
    check("...nor when the internet gets through (its router only ignores pings)", not w.get("did"), w.get("did"))
    frozen_world(uplink="wlan0", usb=None, driver="brcmfmac")
    w = look(3)
    check("...and wlan0 in the same state isn't taken for an adapter (no replug)", "replug" not in w.get("did", []), w.get("did"))
    # On a network it receives nothing on, its driver in trouble, though the router answers: the same limits
    fresh()
    trouble = dict(kernel=["rtw88_8822bu 4-1:1.0: failed to get tx report from firmware"])
    world(dict(usb, network="Home", gateway=["192.168.1.254", True], neighbour=None, rx=1))
    look(1, **trouble)
    for _ in range(3):
        w = look(1, **trouble)
    check("...one that receives nothing, its driver in trouble: put back once, the keeper's stamp set for that too",
          w.get("did") == ["replug"] and w.get("replugged") in (w["now"], w["now"] - 60) and not w["errors"],
          (w.get("did"), w.get("replugged", 0) - w["now"], w["errors"]))
    fresh()
    world(dict(usb, network="Home", gateway=["192.168.1.254", True], neighbour=None, rx=1, replugged=1.8e9 + 60))
    looks = []
    for _ in range(7):
        looks.append(len(look(1, **trouble).get("did") or []))
    check("...not within five minutes of the keeper taking it off USB", looks == [0, 0, 0, 0, 0, 1, 1], looks)

    # On a network whose router answers but passes nothing on: joined again after a minute, ten minutes later, ...
    # though that itself has the Wi-Fi off it a moment (pi, 2026-12-23 04:46 and 04:48: again after two minutes).
    out = dict(network="Home", uuid="u-home", gateway=["192.168.1.254", True], inet4=False, tailscale=False)

    def joined(w):
        return [x for x in w.get("did", []) if x.startswith("rejoin ")]
    fresh()
    world(out)
    n = [len(joined(look(1))), len(joined(look(1)))]
    look(1, network=None, why="connecting (configuring)")
    n.append(len(joined(look(5, network="Home"))))
    n.append(len(joined(look(6))))
    check("Wi-Fi recovery: nothing through a router that answers: the network joined again after a minute, then after ten, "
          "not sooner for being off it as it's joined", n == [0, 1, 1, 2], n)
    w = look(1, gateway=["192.168.1.254", True, False], inet4=True)
    said = [x for x in w.get("said", []) if "gets through Home's router again" in x]
    n = [len(joined(look(1, gateway=["192.168.1.254", True], inet4=False))), len(joined(look(1)))]
    check("...over once things get through, of a router that answers no pings too: the next time after a minute again",
          len(said) == 1 and n == [2, 3], (said, n))
    for every in (60, 15):  # (a full look, and a quick one)
        fresh()
        world(out)
        look(6)
        n = [len(joined(look(1, every, network=None, why="disconnected"))), len(joined(look(1, network="Home"))), len(joined(look(1)))]
        check("...off it by itself some minutes after (its router restarting, say): the next time after a minute again too (%s look)"
              % ("full" if every == 60 else "quick"), n == [1, 1, 2], n)
    fresh()
    world(out)
    look(2)
    w = look(2, network="Cafe", uuid="u-cafe")
    check("...another network's own count", joined(w) == ["rejoin u-home", "rejoin u-cafe"], joined(w))
    fresh()
    world(dict(out, rejoined=None))
    w = look(3)
    check("...not joined again after all (the keeper at it meanwhile): looked at again at the next look, not ten minutes later",
          len(joined(w)) == 2 and sum("wasn't joined again after all" in x for x in w.get("said", [])) == 2, (joined(w), w.get("said", [])[-1:]))
    w = look(5)
    check("...the keeper at it five times in a row (stuck): not waited for any longer, and ten minutes till the next",
          joined(w)[2:] == ["rejoin u-home"] * 3 + ["rejoin u-home anyway"], joined(w))
    fresh()
    world(out)
    look(2)
    w = look(12, rejoined=None)
    check("...the same later on, once it has been joined again: at each look from when it's due", len(joined(w)) == 1 + 3 and not w["errors"],
          (joined(w), w["errors"]))
    n = len(joined(look(1, rejoined=True)))
    check("...and once it could be, half an hour till the next", (n, len(joined(look(28))), len(joined(look(3)))) == (5, 5, 6), n)

    # What it asks of the Pi itself
    proc = os.path.join(tmp, "proc")
    for pid, comm, cmdline in (("10", b"\x81\x8d\xff", b"x\0"), ("11", b"bash", b"bash\0"), ("12", b"unattended-upgr", b"/usr/bin/python3\0/usr/share/unattended-upgrades/unattended-upgrade-shutdown\0--wait-for-signal\0")):
        os.makedirs(os.path.join(proc, pid))
        for name, data in (("comm", comm + b"\n"), ("cmdline", cmdline)):
            with open(os.path.join(proc, pid, name), "wb") as f:
                f.write(data)
    with open(os.path.join(tmp, "probe.py"), "w", encoding="utf-8") as f:
        f.write(WATCHDOG_PROBE)
    p = subprocess.run([sys.executable, os.path.join(tmp, "probe.py"), proc], capture_output=True, text=True, timeout=60,
                       env=dict(os.environ, PYTHONPATH=stubs + os.pathsep + tmp))
    try:
        got = json.loads(p.stdout)
    except ValueError:
        got = {}
    check("Wi-Fi recovery: packages being installed told from unattended-upgrades' helper that always runs (and a program with an odd name)",
          got.get("installing") == ["", "unattended-upgr"], got.get("installing") or p.stderr[-400:])
    check("...a message Tailscale's server passes on isn't Tailscale offline; not reaching the server is",
          got.get("tailscale") == [True, True, False, False, None], got.get("tailscale"))
    check("...a network joined again holding the keeper's lock: not without it, nor once it's on another or things get through",
          got.get("rejoin") == [[True, 1], [None, 0], [None, 0], [None, 0], [True, 1], [True, 1], [None, 0]], got.get("rejoin"))
    shutil.rmtree(tmp, ignore_errors=True)


# (run beside the watchdog's own Python, wd.py, with what it asks the Pi stood in for)
WATCHDOG_PROBE = r"""
import io, json, os, sys
import wd
proc, out = sys.argv[1], {}
out["installing"] = [wd.installing(proc)]
os.makedirs(os.path.join(proc, "13"))
for name, data in (("comm", b"unattended-upgr\n"), ("cmdline", b"/usr/bin/python3\0/usr/bin/unattended-upgrade\0")):
    with open(os.path.join(proc, "13", name), "wb") as f:
        f.write(data)
out["installing"].append(wd.installing(proc))
def says(health, state="Running", online=True):
    wd.run = lambda cmd, timeout: json.dumps({"BackendState": state, "Self": {"Online": online}, "Health": health})
    return wd.Pi().tailscale_online()
out["tailscale"] = [says(None), says(["The coordination server is reporting a health issue: logged out elsewhere"]),
                    says(["Unable to connect to the Tailscale coordination server to synchronize the state of your tailnet."]),
                    says([], online=False), says([], state="Stopped")]
def rejoin(held, uuid="u-home", through=False, anyway=False):
    done, left = [], [held]
    def flock(*a):
        left[0] -= 1
        if left[0] >= 0:
            raise BlockingIOError()
    wd.fcntl.flock = flock
    wd.open = lambda *a: io.StringIO()
    wd.time.sleep = lambda s: None
    wd.run = lambda cmd, timeout: done.append(cmd) or ""
    pi = wd.Pi()
    pi.con_uuid, pi.internet = lambda: uuid, lambda six: through
    return [pi.rejoin("u-home", anyway), len(done)]
out["rejoin"] = [rejoin(0), rejoin(1000), rejoin(3, uuid="u-cafe"), rejoin(3, through=True), rejoin(3),
                 rejoin(1000, anyway=True), rejoin(1000, through=True, anyway=True)]
print(json.dumps(out))
"""


if __name__ == "__main__":
    sys.exit(main())
