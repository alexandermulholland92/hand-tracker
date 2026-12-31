#!/usr/bin/env python3
"""
test_apps.py - checks Cluster's Transmission (cluster/node/modules/apps.py) on any computer:  python3 cluster/test_apps.py

Two Pis are simulated here: "pi", which keeps Transmission's files, and "pie". Each has a stand-in
Hand Tracker (so it can be "recording"), and there's a stand-in Transmission (its RPC, keeping its
torrents in its settings folder, which both Pis see as the NFS share would let them) and a stand-in
root helper. Checked:
- the window app's torrents moved in, each keeping its folder, and their folders shared;
- Transmission started on pi (its home, free) and reachable on its old address;
- the turtle;
- each torrent's totals, peers and place in the queue, and its speeds over time (the last hour's
  readings, and the minutes kept on the home's disk); asking for more peers, moving a waiting torrent
  in the queue, and how many download, seed and connect at once;
- moved to pie while pi records, and back to pi when asked to and free again;
- a new download into a folder of your choice (shared then);
- pie stopping it by itself when it can't reach pi;
- the torrents given back.
"""

import http.server
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NODE = os.path.join(HERE, "node")
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print("%s  %s%s" % ("PASS" if ok else "FAIL", name, "" if ok else "  (%s)" % str(detail)[:600]), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


FAKE_TRANSMISSION = r'''
import base64, hashlib, http.server, json, os, sys, threading, time
port, config, who = int(sys.argv[1]), sys.argv[2], sys.argv[3]
STATE = os.path.join(config, "fake-state.json")
lock = threading.Lock()
LIMIT_KEYS = ("download-queue-enabled", "download-queue-size", "seed-queue-enabled", "seed-queue-size", "peer-limit-global", "peer-limit-per-torrent", "utp-enabled")
def again(fn):
    # (its file held by something else for a moment, as a virus scanner does on Windows: tried again, not taken for an
    # empty Transmission, 2026-12-22)
    for k in range(60):
        try:
            return fn()
        except (OSError, ValueError):
            if k == 59: raise
            time.sleep(0.05)
def load():
    if not os.path.exists(STATE):
        return {"alt": False, "added": []}
    def read():
        with open(STATE) as f:
            return json.load(f)
    return again(read)
def save(s):
    def write():
        with open(STATE, "w") as f:
            json.dump(s, f)
    again(write)
def bdec(b, i=0):
    """The bencoded value at b[i:] -> (it, where it ends)."""
    c = b[i:i + 1]
    if c == b"i":
        j = b.index(b"e", i)
        return int(b[i + 1:j]), j + 1
    if c in (b"l", b"d"):
        out, i = [], i + 1
        while b[i:i + 1] != b"e":
            v, i = bdec(b, i)
            out.append(v)
        return (dict(zip(out[::2], out[1::2])) if c == b"d" else out), i + 1
    j = b.index(b":", i)
    n = int(b[i:j])
    return b[j + 1:j + 1 + n], j + 1 + n
def read_torrent(raw):
    """A .torrent file's bytes -> its hash, its name and its files."""
    at = raw.index(b"4:info") + 6
    info, end = bdec(raw, at)
    name = info[b"name"].decode()
    files = [[name + "/" + "/".join(p.decode() for p in f[b"path"]), f[b"length"]] for f in info[b"files"]] if b"files" in info else [[name, info.get(b"length", 0)]]
    return {"hash": hashlib.sha1(raw[at:end]).hexdigest(), "name": name, "files": files}
def torrents():
    out = []
    rd = os.path.join(config, "resume")
    for i, n in enumerate(sorted(os.listdir(rd)) if os.path.isdir(rd) else []):
        data = open(os.path.join(rd, n), "rb").read()
        k = data.find(b"11:destination")
        rest = data[k + 14:]
        ln = int(rest.split(b":")[0])
        dest = rest[len(str(ln)) + 1:len(str(ln)) + 1 + ln].decode()
        # (the first seeds, at 1.5 KB/s; the others wait to download, 47.36% and 99.996% here)
        out.append({"id": i + 1, "name": n[:-7], "downloadDir": dest, "percentDone": [1, 0.4736, 0.99996][i] if i < 3 else 0.5, "status": 6 if i == 0 else 3,
                    "rateDownload": 0, "rateUpload": 1500 if i == 0 else 0})
    s = load()
    for a in s["added"]:
        out.append({"id": a["id"], "hash": a.get("hash"), "name": a["name"], "downloadDir": a["dir"], "percentDone": 0, "status": 0 if a.get("paused") else 4,
                    "rateDownload": 0 if a.get("paused") else 3000, "rateUpload": 0 if a.get("paused") else 100})
    order = queue(s, [t["id"] for t in out])
    for t in out:
        t.update(hashString=t.pop("hash", None) or hashlib.sha1(t["name"].encode()).hexdigest(), downloadedEver=1000000 * t["id"], uploadedEver=500000 * t["id"], sizeWhenDone=10 ** 9,
                 peersConnected=3, queuePosition=order.index(t["id"]), addedDate=1795000000 + 86400 * t["id"])
    return out
def queue(s, ids):
    kept = [i for i in s.get("order") or [] if i in ids]
    return kept + [i for i in ids if i not in kept]
# (each torrent's files: three, the third not wanted at first; those of one added from its own file as that says, all
# wanted; their priorities as set)
SIZES = [1200000, 800000, 4000]
def own_files(s, h):
    return next((a["files"] for a in s["added"] if a.get("hash") == h), None)
def at_first(own):
    return {"wanted": [True] * len(own), "prio": [0] * len(own)} if own else {"wanted": [True, True, False], "prio": [0, 0, 0]}
def files_of(s, t):
    own = own_files(s, t["hashString"])
    f = (s.get("files") or {}).get(t["hashString"]) or at_first(own)
    if own:
        return {"files": [{"name": n, "length": z, "bytesCompleted": 0} for n, z in own],
                "fileStats": [{"bytesCompleted": 0, "wanted": w, "priority": p} for w, p in zip(f["wanted"], f["prio"])]}
    done = [int(SIZES[0] * t["percentDone"]), int(SIZES[1] * t["percentDone"]), 0]
    return {"files": [{"name": t["name"] + "/" + n, "length": z, "bytesCompleted": d} for n, z, d in zip(("one.mkv", "two.mkv", "notes.txt"), SIZES, done)],
            "fileStats": [{"bytesCompleted": d, "wanted": w, "priority": p} for d, w, p in zip(done, f["wanted"], f["prio"])]}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        if self.headers.get("X-Transmission-Session-Id") != "sid":
            self.send_response(409); self.send_header("X-Transmission-Session-Id", "sid"); self.send_header("Content-Length", "0"); self.end_headers(); return
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        m, a = req.get("method"), req.get("arguments") or {}
        with lock:
            s = load()
            if m == "session-get":
                st = json.load(open(os.path.join(config, "settings.json")))
                res = dict(st, **{"alt-speed-enabled": s["alt"], "who": who})
                res.update(s.get("limits") or {})
            elif m == "session-set":
                if "alt-speed-enabled" in a: s["alt"] = bool(a["alt-speed-enabled"])
                for k in LIMIT_KEYS:
                    if k in a: s.setdefault("limits", {})[k] = a[k]
                save(s)
                res = {}
            elif m == "torrent-reannounce":
                s.setdefault("reannounced", []).append(a.get("ids") or "all"); save(s)
                res = {}
            elif m.startswith("queue-move-") or (m == "torrent-set" and "queuePosition" in a):
                order = queue(s, [t["id"] for t in torrents()])
                for i in a.get("ids") or []:
                    k = order.index(i)
                    order.remove(i)
                    where = {"queue-move-top": 0, "queue-move-bottom": len(order), "queue-move-up": max(0, k - 1), "queue-move-down": k + 1}.get(m, a.get("queuePosition"))
                    order.insert(where, i)
                s["order"] = order; save(s)
                res = {}
            elif m == "session-stats":
                # (all it has sent and received since it was set up: 41.25%, which Transmission writes 0.41)
                res = {"torrentCount": len(torrents()), "downloadSpeed": 1000, "uploadSpeed": 500, "who": who,
                       "cumulative-stats": {"uploadedBytes": 4125, "downloadedBytes": 10000, "sessionCount": 3, "secondsActive": 9000},
                       "current-stats": {"uploadedBytes": 100, "downloadedBytes": 200, "sessionCount": 1, "secondsActive": 600}}
            elif m == "torrent-get":
                got = torrents()
                if a.get("ids"):
                    got = [t for t in got if t["id"] in a["ids"] or t["hashString"] in a["ids"]]
                # (each one's ratio only when it's asked for, as Transmission gives only the fields asked for: the
                # first 1.2345, the second 0.049, the third none yet (-1), one added later 0.5)
                ratio = lambda t: {"uploadRatio": {1: 1.2345, 2: 0.049, 3: -1}.get(t["id"], 0.5)} if "uploadRatio" in (a.get("fields") or []) else {}
                res = {"torrents": [dict(t, **files_of(s, t), **ratio(t)) for t in got]}
            elif m == "torrent-set" and any(k.startswith(("files-", "priority-")) for k in a):
                for t in [t for t in torrents() if t["id"] in (a.get("ids") or []) or t["hashString"] in (a.get("ids") or [])]:
                    f = s.setdefault("files", {}).setdefault(t["hashString"], at_first(own_files(s, t["hashString"])))
                    every = range(len(f["wanted"]))
                    for k, v in (("files-wanted", True), ("files-unwanted", False)):
                        for i in (a[k] or every) if k in a else []:
                            f["wanted"][i] = v
                    for k, v in (("priority-high", 1), ("priority-normal", 0), ("priority-low", -1)):
                        for i in (a[k] or every) if k in a else []:
                            f["prio"][i] = v
                save(s)
                res = {}
            elif m == "torrent-add":
                s["seq"] = s.get("seq", 0) + 1
                t = {"id": 99 + s["seq"], "name": a.get("filename", "file")[-12:], "dir": a.get("download-dir"), "paused": bool(a.get("paused"))}
                if a.get("metainfo"):
                    t.update(read_torrent(base64.b64decode(a["metainfo"])))
                s["added"].append(t); save(s)
                res = {"torrent-added": {"name": t["name"], "hashString": t.get("hash")}}
            elif m == "torrent-remove":
                s["added"] = [t for t in s["added"] if t["id"] not in (a.get("ids") or []) and t.get("hash") not in (a.get("ids") or [])]
                for h in a.get("ids") or []:
                    (s.get("files") or {}).pop(h, None)
                save(s)
                res = {}
            else:
                res = {}
        body = json.dumps({"result": "success", "arguments": res}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
'''

FAKE_HELPER = r'''
import json, os, subprocess, sys, time
job, words = sys.argv[1], sys.argv[2:]
state = os.environ["HT_CLUSTER_STATE"]
with open(os.environ["HT_TEST_HELPER_LOG"], "a") as f:
    f.write("%s %s %s\n" % (os.environ.get("HT_CLUSTER_SIM_NAME"), job, " ".join(words)))
marker = os.path.join(state, "tr-running")
if job == "transmission-start":
    if os.path.exists(marker):
        pid = int(open(marker).read())
        try: os.kill(pid, 9)
        except OSError: pass
    p = subprocess.Popen([sys.executable, os.environ["HT_TEST_FAKE_TR"], os.environ["HT_CLUSTER_TR_PORT"], os.environ["HT_CLUSTER_TR_CONFIG"], os.environ["HT_CLUSTER_SIM_NAME"]],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # (as systemd-run: nothing left holding the answer open)
    time.sleep(0.7)
    open(marker, "w").write(str(p.pid))
    print(json.dumps({"ok": True, "started": words[0]}))
elif job == "transmission-stop":
    if os.path.exists(marker):
        try: os.kill(int(open(marker).read()), 9)
        except OSError: pass
        os.remove(marker)
    print(json.dumps({"ok": True}))
elif job == "nfs-share":
    print(json.dumps({"ok": True, "shared": sorted(set(words))}))
elif job == "cluster-password":  # (the run kind's: kept as it is here, a stand-in; the real helper keeps a salted check)
    d = json.loads(sys.stdin.readline() or "{}")
    pw_file = os.path.join(state, "cluster-password.txt")
    have = open(pw_file).read() if os.path.exists(pw_file) else None
    if "check" in d:
        print(json.dumps({"ok": True, "set": have is not None, "right": have == d["check"]}))
    elif have is not None and d.get("old") != have:
        print(json.dumps({"ok": False, "error": "That isn't the cluster password set before on this computer."}))
    elif len(d.get("new") or "") < 8:
        print(json.dumps({"ok": False, "error": "A cluster password needs at least 8 characters."}))
    else:
        open(pw_file, "w").write(d["new"])
        print(json.dumps({"ok": True, "set": True}))
elif job == "run-as-root":
    d = json.loads(sys.stdin.readline() or "{}")
    pw_file = os.path.join(state, "cluster-password.txt")
    if not os.path.exists(pw_file) or open(pw_file).read() != d.get("password"):
        print(json.dumps({"ok": False, "error": "That isn't this Pi's cluster password."}))
    else:
        sys.stdout.flush()
        code = subprocess.call(d["argv"], cwd=d["cwd"], env=dict(os.environ, **(d.get("env") or {})), shell=isinstance(d["argv"], str))
        print(json.dumps({"ok": True, "code": code}))
else:
    print(json.dumps({"ok": True}))
'''


def fake_ht():
    st = {"recording": False}

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            body = json.dumps({"recording": st["recording"], "saving": False, "cameras": [], "sentry": {"armed": False}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return st, "http://127.0.0.1:%d" % srv.server_address[1]


def ask(port, method, path, body=None):
    h = {"X-HT-Cluster": "1", "Host": "127.0.0.1:%d" % port}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")
    except OSError as e:
        return None, {"error": str(e)}


def act(port, action, args=None):
    return ask(port, "POST", "/api/action", {"module": "apps", "action": action, "args": args or {}})


def apps(port):
    code, d = ask(port, "GET", "/api/node")
    return next((m for m in (d or {}).get("modules", []) if m["name"] == "apps"), {}).get("status") or {} if code == 200 else {}


def tr_ask(port, method, args=None):
    url = "http://127.0.0.1:%d/transmission/rpc" % port
    body = json.dumps({"method": method, "arguments": args or {}}).encode()
    sid = ""
    for _ in range(2):
        req = urllib.request.Request(url, body, {"Content-Type": "application/json", "X-Transmission-Session-Id": sid})
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return json.loads(r.read())["arguments"]
        except urllib.error.HTTPError as e:
            if e.code != 409:
                return None
            sid = e.headers.get("X-Transmission-Session-Id", "")
        except OSError:
            return None
    return None


def wait_for(fn, seconds=60):
    until = time.time() + seconds
    while time.time() < until:
        try:
            v = fn()
            if v:
                return v
        except (OSError, ValueError, KeyError, TypeError):
            pass
        time.sleep(0.5)
    return None


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")  # (Windows' console: its speeds' arrows)
    # A ratio written as Transmission writes one: cut, not rounded (two places below 10, one below 100, whole above)
    spec = importlib.util.spec_from_file_location("apps_for_checks", os.path.join(NODE, "modules", "apps.py"))
    A = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(A)
    got = [A.ratio_words(u, d) for u, d in ((4125, 10000), (29, 100), (999, 1000), (12345, 1000), (123456, 1000), (5, 0), (0, 0), (0, 7), (None, 5), (-1, 5))]
    check("A ratio is cut, not rounded, as Transmission writes it; ∞ sent with nothing received; none before either",
          got == ["0.41", "0.29", "0.99", "12.3", "123", "∞", None, "0.00", None, None], got)
    tmp = tempfile.mkdtemp(prefix="ht-apps-test-")
    home = os.path.join(tmp, "home")
    gtk = os.path.join(home, ".config", "transmission")
    config = os.path.join(tmp, "shared-settings")  # (both Pis see it, as over the NFS share)
    for d in (os.path.join(gtk, "torrents"), os.path.join(gtk, "resume"), os.path.join(home, "Videos", "shows"), os.path.join(home, "Videos", "movies"), os.path.join(home, "Downloads")):
        os.makedirs(d)
    for i, sub in enumerate(["Videos/shows", "Videos/shows", "Videos/movies"]):
        dest = os.path.join(home, *sub.split("/")).encode()
        with open(os.path.join(gtk, "resume", "t%d.resume" % i), "wb") as f:
            f.write(b"d11:destination%d:%s5:addedi1ee" % (len(dest), dest))
        open(os.path.join(gtk, "torrents", "t%d.torrent" % i), "wb").write(b"d4:infod4:name2:t%dee" % i)
    json.dump({"download-dir": os.path.join(home, "Downloads"), "rpc-port": 9092, "speed-limit-down": 1000, "speed-limit-down-enabled": True,
               "rpc-whitelist": "127.0.0.1,::1,100.*.*.*,192.168.1.*", "peer-port": 51413}, open(os.path.join(gtk, "settings.json"), "w"))
    with open(os.path.join(tmp, "fake-tr.py"), "w") as f:
        f.write(FAKE_TRANSMISSION)
    with open(os.path.join(tmp, "fake-helper.py"), "w") as f:
        f.write(FAKE_HELPER)
    log = os.path.join(tmp, "helper.log")
    pi_ht, pi_ht_url = fake_ht()
    pie_ht, pie_ht_url = fake_ht()
    pi_port, pie_port, old = free_port(), free_port(), free_port()
    procs = {}

    def start(name, port, peer, ht, tr_port, **extra):
        env = dict(os.environ, HT_CLUSTER_SIM_NAME=name, HT_CLUSTER_SIM_PEERS="127.0.0.1:%d" % peer, HT_CLUSTER_STATE=os.path.join(tmp, name + "-state"),
                   HT_CLUSTER_JOBS_DIR=os.path.join(tmp, name + "-jobs"), HT_CLUSTER_HT_URL=ht, HT_CLUSTER_ROOT_HELPER=os.path.join(tmp, "fake-helper.py"),
                   HT_TEST_HELPER_LOG=log, HT_TEST_FAKE_TR=os.path.join(tmp, "fake-tr.py"), HT_CLUSTER_TR_PORT=str(tr_port), HT_CLUSTER_TR_CONFIG=config,
                   HT_CLUSTER_TR_OLD_PORT=str(old), HT_CLUSTER_SIM_GTK=gtk, HT_CLUSTER_SIM_HOME=home, HT_CLUSTER_SIM_FAST="1", PYTHONDONTWRITEBYTECODE="1", **extra)
        p = subprocess.Popen([sys.executable, os.path.join(NODE, "ht_cluster.py"), "--simulate", "--port", str(port)], env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        procs[name] = p
        wait_for(lambda: ask(port, "GET", "/api/node")[0] == 200, 20)

    pi_tr, pie_tr = free_port(), free_port()
    try:
        start("pi", pi_port, pie_port, pi_ht_url, pi_tr)
        start("pie", pie_port, pi_port, pie_ht_url, pie_tr)
        ask(pi_port, "POST", "/api/settings", {"module": "apps", "key": "home", "value": True})
        st = wait_for(lambda: apps(pi_port).get("home") and apps(pi_port), 10)
        check("pi keeps Transmission's files; nothing moved in yet", st and st.get("migrated") is False, st)

        code, a = act(pi_port, "migrate")
        check("The window app's torrents move in", code == 200 and a.get("ok"), a)
        check("...their files and progress copied, the window app's own put aside",
              len(os.listdir(os.path.join(config, "torrents"))) == 3 and len(os.listdir(os.path.join(config, "resume"))) == 3 and
              not os.path.exists(os.path.join(gtk, "torrents")) and os.path.isdir(os.path.join(gtk, "moved-to-cluster", "torrents")) and
              os.path.exists(os.path.join(gtk, "settings.json")))
        os.rename(os.path.join(gtk, "moved-to-cluster"), os.path.join(gtk, "moved-to-pi-cluster"))
        check("...and copies put aside before the rename (moved-to-pi-cluster) get the new name",
              wait_for(lambda: os.path.isdir(os.path.join(gtk, "moved-to-cluster", "torrents")) and not os.path.exists(os.path.join(gtk, "moved-to-pi-cluster")), 15))
        s = json.load(open(os.path.join(config, "settings.json")))
        check("...its settings kept, on its own address now", s.get("speed-limit-down") == 1000 and s.get("rpc-port") == pi_tr and s.get("download-dir").endswith("Downloads"), s)
        shared = wait_for(lambda: [l for l in open(log).read().splitlines() if " nfs-share " in l], 10)
        check("...and their folders shared (Downloads, Videos)", shared and shared[0].endswith("nfs-share Downloads Videos"), shared)

        on_pi = wait_for(lambda: (apps(pi_port).get("runner") == "pi" and (tr_ask(old, "session-stats") or {}).get("who") == "pi") and True, 30)
        check("Transmission starts on pi (its home, free), and answers on its old address", bool(on_pi), (apps(pi_port), tr_ask(old, "session-stats")))
        torrents = (tr_ask(old, "torrent-get") or {}).get("torrents") or []
        check("...every torrent in its own folder", sorted(t["downloadDir"].replace(home, "~").replace(os.sep, "/") for t in torrents) ==
              ["~/Videos/movies", "~/Videos/shows", "~/Videos/shows"], torrents)

        code, a = act(pi_port, "turtle", {"on": True})
        tur = wait_for(lambda: apps(pi_port).get("turtle") is True, 20)
        check("The turtle goes on", code == 200 and tur, (a, apps(pi_port)))

        # Each torrent: its totals, peers and place in the queue; its traffic over time
        code, a = act(pi_port, "torrents")
        ts = {t["id"]: t for t in a.get("torrents", [])}
        check("The torrents come with their totals, peers and place in the queue",
              code == 200 and len(ts) == 3 and all(len(t.get("hashString", "")) == 40 and t.get("downloadedEver") and t.get("uploadedEver") and "queuePosition" in t and "peersConnected" in t
                                                   for t in ts.values()), a)
        # Ratios (the user, 2026-12-22: "Make transmission show the total ratio as well as the ratio for each torrent"
        # -> "Cluster app's Transmission tab", "All-time"): each torrent's as Transmission gives it, and the all-time
        # one (all sent over all received since it was set up) in its summary
        check("...and each its ratio, as Transmission gives it", [ts.get(i, {}).get("uploadRatio") for i in (1, 2, 3)] == [1.2345, 0.049, -1], a)
        # (the user, 2026-12-23: "Yes add the amount shared"; no other computer downloaded these: cluster/test_downloads.py)
        check("...and what it has sent", all(t.get("sentEver") == t.get("uploadedEver") for t in ts.values()), a)
        ever = wait_for(lambda: "all-time ratio 0.41" in apps(pi_port).get("summary", "") and apps(pi_port), 20)
        check("Its summary has the all-time ratio (all sent over all received, cut to two places as Transmission writes it)",
              bool(ever) and ever.get("ratio") == "0.41" and ever.get("everUp") == 4125 and ever.get("everDown") == 10000, apps(pi_port))
        seed = ts.get(1) or {}
        traffic = lambda span: act(pi_port, "traffic", {"hash": seed.get("hashString", ""), "span": span})[1]
        hour = wait_for(lambda: [p for p in traffic("1h").get("points", []) if p[2] == 1500], 20)
        check("Its speeds are read every few seconds: the last hour's", bool(hour), traffic("1h"))
        day = wait_for(lambda: [p for p in traffic("24h").get("points", []) if p[2] == 1500 and p[1] == 0], 20)
        check("...a reading a minute (the minute's average) for 24 hours", bool(day), traffic("24h"))
        week = traffic("7d")
        check("...and for 7 days, in fewer points", week.get("ok") and week.get("points") and len(week["points"]) <= len(traffic("24h")["points"]), week)
        kept = os.path.join(tmp, "pi-state", "transmission-traffic.jsonl")
        lines = wait_for(lambda: os.path.exists(kept) and len(open(kept).read().splitlines()) >= 2 and open(kept).read().splitlines(), 20) or []
        check("...kept on the home's disk, a line a minute, only the torrents that moved", lines and all(json.loads(l)["r"].keys() <= {seed["hashString"][:12]} for l in lines), lines[-3:])
        code, other = act(pi_port, "traffic", {"hash": ts[2]["hashString"], "span": "1h"})
        check("A torrent that doesn't move reads 0, not nothing", code == 200 and other["points"] and all(p[1] == 0 and p[2] == 0 for p in other["points"]), other)
        code, bad = act(pi_port, "traffic", {"hash": "nope", "span": "1h"})
        code2, bad2 = act(pi_port, "traffic", {"hash": seed["hashString"], "span": "1y"})
        check("...and a torrent or span it doesn't know is refused", code != 200 and code2 != 200, (bad, bad2))

        fake = lambda: json.load(open(os.path.join(config, "fake-state.json")))
        code, a = act(pi_port, "reannounce", {"ids": [2]})
        code2, a2 = act(pi_port, "reannounce", {})
        check("Asking for more peers: one torrent's trackers, or every torrent's", code == 200 and code2 == 200 and fake().get("reannounced") == [[2], "all"], (a, a2, fake()))

        order = lambda: [t["id"] for t in sorted(act(pi_port, "torrents")[1]["torrents"], key=lambda t: t["queuePosition"])]
        before = order()
        code, a = act(pi_port, "queue", {"id": 3, "move": "up"})
        after = order()
        check("A waiting torrent moved up: past the one waiting before it", code == 200 and after.index(3) < after.index(2) and before.index(3) > before.index(2), (before, after, a))
        act(pi_port, "queue", {"id": 3, "move": "bottom"})
        act(pi_port, "queue", {"id": 2, "move": "top"})
        check("...to the bottom, and to the top", order()[-1] == 3 and order()[0] == 2, order())
        code, a = act(pi_port, "queue", {"id": 2, "move": "sideways"})
        check("...but not anywhere else", code != 200, a)

        code, a = act(pi_port, "limits", {"downloadQueue": True, "downloadQueueSize": 2, "seedQueue": True, "seedQueueSize": 5, "peerLimit": 80, "peerLimitPerTorrent": 25})
        session = wait_for(lambda: apps(pi_port).get("session", {}).get("downloadQueueSize") == 2 and apps(pi_port)["session"], 20)
        check("How many download, seed and connect at once: set, and read back", code == 200 and session and session.get("seedQueue") is True and session.get("seedQueueSize") == 5 and
              session.get("peerLimit") == 80 and session.get("peerLimitPerTorrent") == 25, (a, session))
        saved = json.load(open(os.path.join(config, "settings.json")))
        check("...and kept in its settings, for wherever it runs next", saved.get("download-queue-size") == 2 and saved.get("peer-limit-global") == 80, saved)
        check("...said in words", "at most 2 at once" in a.get("message", "") and "80 peers" in a.get("message", ""), a)
        # Four changed at the same moment (2026-12-31: written over each other, its settings were left broken).
        broken = []
        for n in (*range(1, 20), 0):
            at_once = [threading.Thread(target=act, args=(pi_port, "limits", {k: v + n}))
                       for k, v in (("downloadQueueSize", 2), ("seedQueueSize", 5), ("peerLimit", 80), ("peerLimitPerTorrent", 25))]
            for t in at_once:
                t.start()
            for t in at_once:
                t.join()
            try:
                saved = json.load(open(os.path.join(config, "settings.json")))
            except ValueError as e:
                broken.append(str(e))
        kept = [saved.get(k) for k in ("download-queue-size", "seed-queue-size", "peer-limit-global", "peer-limit-per-torrent")]
        check("...and four of them changed at the same moment, again and again: its settings stay whole, with all four", not broken and kept == [2, 5, 80, 25], (broken[:3], kept))
        code, a = act(pi_port, "limits", {"peerLimit": 5000})
        code2, a2 = act(pi_port, "limits", {"downloadQueueSize": "lots"})
        check("...but not beyond what makes sense", code != 200 and code2 != 200, (a, a2))
        code, a = act(pi_port, "limits", {"utp": False})
        utp = wait_for(lambda: apps(pi_port).get("session", {}).get("utp") is False, 20)
        check("uTP off (peers over TCP only): set, read back, kept in its settings, said",
              code == 200 and utp and json.load(open(os.path.join(config, "settings.json"))).get("utp-enabled") is False and "uTP off" in a.get("message", ""), (a, apps(pi_port).get("session")))

        # pi's service restarting (an update, say) leaves its Transmission running: started again, it would ask
        # every torrent's trackers and peers at once (pi's router went down after that, 2026-11-20)
        marker = os.path.join(tmp, "pi-state", "tr-running")
        starts = lambda: len([l for l in open(log).read().splitlines() if l.startswith("pi transmission-start")])
        for note in (True, False):  # (then as from the version before, which kept no note of it)
            n0, pid0 = starts(), open(marker).read()
            procs["pi"].terminate()
            procs["pi"].wait(10)
            if not note:
                mem_file = os.path.join(tmp, "pi-state", "apps.json")
                m = json.load(open(mem_file))
                had = m.pop("started", None)
                json.dump(m, open(mem_file, "w"))
            start("pi", pi_port, pie_port, pi_ht_url, pi_tr)
            said = wait_for(lambda: any("kept running" in e.get("text", "") for e in ask(pi_port, "GET", "/api/node")[1].get("events", [])[-5:]), 30)
            time.sleep(6)  # (a few more of its words with itself)
            check("pi's service restarting leaves Transmission running, not started again" + ("" if note else ", with no note from the version before"),
                  said and starts() == n0 and os.path.exists(marker) and open(marker).read() == pid0 and apps(pi_port).get("runner") == "pi" and
                  (tr_ask(old, "session-stats") or {}).get("who") == "pi" and (note or had), (starts(), n0, apps(pi_port)))

        pi_ht["recording"] = True
        time.sleep(6)
        check("pi recording keeps it on pi (its files are there either way)", apps(pi_port).get("runner") == "pi", apps(pi_port))
        pi_ht["recording"] = False
        ask(pi_port, "POST", "/api/settings", {"module": "apps", "key": "transmission", "value": False})
        moved = wait_for(lambda: apps(pi_port).get("runner") == "pie" and (tr_ask(old, "session-stats") or {}).get("who") == "pie", 60)
        check("pi's switch off: Transmission moves to pie (still on pi's old address)", bool(moved), (apps(pi_port), tr_ask(old, "session-stats")))
        check("...and isn't running on pi any more", not os.path.exists(os.path.join(tmp, "pi-state", "tr-running")))
        caps = wait_for(lambda: [l for l in open(log).read().splitlines() if l.startswith("pie transmission-cap")], 20)
        check("...its speed limits kept on pie's Wi-Fi (the turtle's now)", caps and caps[-1].endswith("transmission-cap 50 50") or caps and "transmission-cap" in caps[-1], caps)
        start_line = [l for l in open(log).read().splitlines() if l.startswith("pie transmission-start")]
        check("...with pi's shared folders", start_line and start_line[-1].endswith("Downloads Videos") and " 127.0.0.1 " in start_line[-1], start_line)
        since = time.time() * 1000
        read = wait_for(lambda: [p for p in traffic("1h").get("points", []) if p[0] > since + 1000 and p[2] == 1500], 20)
        check("...and pi, its home, still reads each torrent's speeds (from pie)", bool(read), traffic("1h")["points"][-3:])

        code, a = act(pi_port, "move", {"to": "pi"})
        time.sleep(4)
        check("Moving it to pi waits while pi's switch is off", apps(pi_port).get("runner") == "pie", apps(pi_port))
        ask(pi_port, "POST", "/api/settings", {"module": "apps", "key": "transmission", "value": True})
        back = wait_for(lambda: apps(pi_port).get("runner") == "pi" and (tr_ask(old, "session-stats") or {}).get("who") == "pi", 60)
        check("...and goes once it's on again", bool(back), apps(pi_port))
        pie_ht["recording"] = True
        time.sleep(7)  # (pie says so at its next word)
        code, a = act(pi_port, "move", {"to": "pie"})
        time.sleep(6)
        st = apps(pi_port)
        check("A Pi that's recording doesn't take it (pie)", st.get("runner") == "pi" and not st.get("moving"), st)
        pie_ht["recording"] = False
        act(pi_port, "move", {"to": None})
        wait_for(lambda: (tr_ask(old, "session-stats") or {}).get("who") == "pi", 30)

        code, folders = act(pi_port, "folders", {"path": home})
        check("Folders of your home to save a new download in", code == 200 and "Videos" in folders.get("folders", []), folders)
        code, a = act(pi_port, "add", {"magnet": "magnet:?xt=urn:btih:abc", "folder": os.path.join(home, "Music", "new")})
        shared = [l for l in open(log).read().splitlines() if " nfs-share " in l]
        added = [t for t in (tr_ask(old, "torrent-get") or {}).get("torrents", []) if t["id"] >= 100]
        check("A new download into a folder you choose: that folder shared, the download there", code == 200 and shared[-1].endswith("Downloads Music Videos") and
              added and added[0]["downloadDir"] == os.path.join(home, "Music", "new"), (a, shared[-1:], added))
        code, a = act(pi_port, "add", {"magnet": "magnet:?xt=urn:btih:abc", "folder": tmp})
        check("...but not outside your home", code != 200 and "home" in a.get("error", ""), a)
        # (none chosen: Transmission's usual folder, as the page says; not the service's own folder, refused)
        code, a = act(pi_port, "add", {"magnet": "magnet:?xt=urn:btih:usual"})
        added = [t for t in (tr_ask(old, "torrent-get") or {}).get("torrents", []) if t["id"] >= 100]
        check("...and with no folder chosen, into Transmission's usual one", code == 200 and a.get("ok") and len(added) == 2 and added[-1]["downloadDir"] is None,
              (a, added))

        # A shared folder deleted (the user, 2026-12-17: "remove pi:videos from its network and transmission sharing";
        # an empty ~/videos, deleted): out of Transmission's share, and Transmission carries on as it is
        last_share = lambda: ([l for l in open(log).read().splitlines() if " nfs-share " in l] or [""])[-1]
        n1, pid1 = starts(), open(marker).read()
        code, a = act(pi_port, "add", {"magnet": "magnet:?xt=urn:btih:clips", "folder": os.path.join(home, "Clips", "x")})
        time.sleep(4)
        check("A download into a new folder (~/Clips): shared; Transmission on pi, the home, carries on as it is (its folders are all there)",
              code == 200 and last_share().endswith("nfs-share Clips Downloads Music Videos") and starts() == n1 and open(marker).read() == pid1,
              (a, last_share(), starts(), n1))
        shutil.rmtree(os.path.join(home, "Clips"))
        gone = wait_for(lambda: last_share().endswith("nfs-share Downloads Music Videos"), 20)
        said = wait_for(lambda: any("~/Clips isn't shared for Transmission any more" in e.get("text", "")
                                    for e in ask(pi_port, "GET", "/api/node")[1].get("events", [])[-8:]), 10)
        time.sleep(6)  # (several of the home's looks at its folders, and of pi's words with it)
        check("...deleted: out of Transmission's share (so off the network), said, and Transmission not started again",
              gone and said and starts() == n1 and open(marker).read() == pid1 and (tr_ask(old, "session-stats") or {}).get("who") == "pi",
              (last_share(), starts(), n1))
        check("...nor shared again while a torrent still saves into it and it isn't there", last_share().endswith("nfs-share Downloads Music Videos"), last_share())
        mem_file = os.path.join(tmp, "pi-state", "apps.json")
        m = json.load(open(mem_file))
        check("...and kept so through a restart (its note and its list agree)", m.get("names") == ["Downloads", "Music", "Videos"] and
              (m.get("started") or {}).get("names") == ["Downloads", "Music", "Videos"], m)
        os.makedirs(os.path.join(home, "Clips", "x"))
        check("...shared again once it's back", wait_for(lambda: last_share().endswith("nfs-share Clips Downloads Music Videos"), 20), last_share())
        time.sleep(4)
        check("...and still Transmission not started again", starts() == n1 and open(marker).read() == pid1, (starts(), n1))

        # A Windows PC in the cluster (the user, 2026-11-22: Transmission on this PC "when it's free"), its Linux for it
        # set up (simulated: here it starts the stand-in Transmission as a Pi does)
        pc_port, pc_tr = free_port(), free_port()
        pc_ht, pc_ht_url = fake_ht()
        start("pc", pc_port, pi_port, pc_ht_url, pc_tr, HT_CLUSTER_PLATFORM="windows", HT_CLUSTER_SIM_WSL="1")
        pc_apps = lambda: next((m for m in (ask(pc_port, "GET", "/api/node")[1].get("modules") or []) if m["name"] == "apps"), {})
        m = wait_for(lambda: (pc_apps().get("status") or {}).get("canRun") and pc_apps(), 20) or {}
        check("A Windows PC with its Linux set up can run Transmission, and offers only that switch (never its files' home)",
              (m.get("status") or {}).get("canRun") and [s["key"] for s in m.get("settings") or []] == ["transmission"], m)
        code, a = act(pi_port, "lease", {"worker": "probe", "running": False, "free": False, "canRun": False})
        check("...the home's word says where it keeps its folders (for that Linux to mount them at the same paths)",
              code == 200 and a.get("homeDir") == os.path.normpath(home), a)
        act(pi_port, "move", {"to": "pc"})
        on_pc = wait_for(lambda: apps(pi_port).get("runner") == "pc" and (tr_ask(old, "session-stats") or {}).get("who") == "pc", 60)
        check("Moved to the PC: Transmission runs there, still on pi's old address", bool(on_pc), (apps(pi_port), tr_ask(old, "session-stats")))
        act(pi_port, "move", {"to": "pi"})
        home_again = wait_for(lambda: apps(pi_port).get("runner") == "pi" and (tr_ask(old, "session-stats") or {}).get("who") == "pi" and
                              not os.path.exists(os.path.join(tmp, "pc-state", "tr-running")), 60)
        check("...and back on pi when moved there, stopped on the PC first", bool(home_again), apps(pi_port))
        act(pi_port, "move", {"to": None})
        procs["pc"].terminate()
        procs["pc"].wait(10)

        # pie running it, then pi gone: pie stops it by itself
        act(pi_port, "move", {"to": "pie"})
        on_pie = wait_for(lambda: os.path.exists(os.path.join(tmp, "pie-state", "tr-running")), 60)
        procs["pi"].terminate()
        procs["pi"].wait(10)
        fenced = wait_for(lambda: not os.path.exists(os.path.join(tmp, "pie-state", "tr-running")), 40)
        check("With pi gone, pie stops Transmission by itself", bool(on_pie) and bool(fenced), (on_pie, fenced))
        start("pi", pi_port, pie_port, pi_ht_url, pi_tr)
        again = wait_for(lambda: apps(pi_port).get("runner") in ("pi", "pie") and tr_ask(old, "session-stats"), 60)
        check("pi back: Transmission runs again", bool(again), apps(pi_port))

        code, a = act(pi_port, "giveBack")
        stopped = wait_for(lambda: not os.path.exists(os.path.join(tmp, "pi-state", "tr-running")) and not os.path.exists(os.path.join(tmp, "pie-state", "tr-running")), 40)
        check("Given back: the window app has its torrents again, the cluster's stopped",
              code == 200 and stopped and len(os.listdir(os.path.join(gtk, "torrents"))) == 3 and "nfs-unshare" in open(log).read(), (a, stopped))
    finally:
        for p in procs.values():
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()
        for st in ("pi-state", "pie-state", "pc-state"):
            m = os.path.join(tmp, st, "tr-running")
            if os.path.exists(m):
                try:
                    os.kill(int(open(m).read()), 9)
                except OSError:
                    pass
        if not all(results):
            print("---- the root helper was asked:\n" + "".join(open(log).readlines()[-25:]))
            for name, p in procs.items():
                print("---- %s's log:\n%s" % (name, (p.stdout.read() if p.stdout else "")[-2500:]))
        shutil.rmtree(tmp, ignore_errors=True)
    print("%d/%d checks passed." % (sum(results), len(results)))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
