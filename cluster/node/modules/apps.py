"""
apps.py - Cluster module: apps the cluster runs on whichever Pi is free. The first is Transmission.

Transmission's torrents, settings and files stay on one Pi, its home: the Pi with "Transmission's
files and settings are here" on (pi). It runs on whichever Pi is free and allowed to ("Can run
Transmission"), the home first. A Pi stops being free if it's recording, too hot, short of memory,
or its battery is low. When it isn't free, or goes quiet, Transmission moves on.
- On another Pi: the home's folders are mounted (an NFS share, Tailscale's addresses only; the root
  helper's nfs-share) and put back at their own paths for Transmission alone, so every torrent keeps
  its folder.
- On a Windows PC: in a Linux of its own under WSL (Cluster-Linux), the home's folders mounted at their
  own paths there through this service's NFS relay (see "a Windows PC" below).
- Its old address: the home still answers on Transmission's old address (port 9092, the window
  app's, from Tailscale and the home network) and passes it on to wherever Transmission runs, so the
  Jellyfin turtle, Hand Tracker's turtle and the web page keep working.
- Its speed limits: kept on the Wi-Fi by Linux on whichever Pi runs it (this Transmission goes over
  its own).
- Moving the window app's torrents in (Move pi's torrents in): its torrents, their progress and its
  settings are copied over and its own copies put aside, so the window app, if opened again, starts
  empty. Give them back undoes it.
- New downloads: they go wherever they're asked to in your home; a folder that isn't shared yet is
  shared then.
- Each torrent's traffic: the home reads every torrent's speeds every 10 s (the last hour kept as they
  are) and keeps a reading a minute (that minute's average) for 7 days, in its state folder
  (transmission-traffic.jsonl: a line a minute, only the torrents that moved), for the app's graph of
  it over 1 h, 24 h or 7 days.
- Peers and the queue: asking a torrent's trackers (or every torrent's) for more peers, how many peers
  Transmission takes, how many torrents download and seed at once, and a waiting torrent's place in
  the queue.
"""

import collections
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request

TITLE = "Apps"
ORDER = 50
ON = True
EVERY = 5
# A Windows PC in the cluster: Transmission runs there in a Linux of its own under WSL (its folders at the same
# paths as on the Pis), once that's set up (wsl_ready: setup.py --linux); until then it can't run there. It
# never keeps Transmission's files (they stay on a Pi).
WINDOWS = os.environ.get("HT_CLUSTER_PLATFORM") == "windows"
SETTINGS = [
    {"key": "transmission", "title": "Can run Transmission", "default": True},
] + ([] if WINDOWS else [{"key": "home", "title": "Transmission's files and settings are here", "default": False}])
ASIDE = "moved-to-cluster"  # (in the window app's folder: its own copies of the torrents, put aside when they move here)
OLD_ASIDE = "moved-to-pi-cluster"  # (its name before the rename, 2026-11-25: the home names it again)
TR_PORT = 9093  # the cluster's Transmission's own address (on the Pi running it)
OLD_PORT = 9092  # on its home: the window app's old address, passed on to it
LEASE_S = 60  # a Pi running it says so at least this often, or it's taken as gone
FENCE_S = 45  # a Pi that can't reach the home this long stops it by itself (before the home starts it elsewhere)
BEAT_S = 10
FOLDERS_S = 60  # (the home) how often the folders torrents save into are looked at: new ones shared, gone ones not
HOT_C = 80
LOW_BATTERY = 30
MIN_MEMORY = 300 << 20
if os.environ.get("HT_CLUSTER_SIM_FAST"):  # (the checks: its waits shorter)
    LEASE_S, FENCE_S, BEAT_S, FOLDERS_S = 12, 8, 2, 3
ALLOWED = [ipaddress.ip_network(n) for n in ("127.0.0.0/8", "::1/128", "100.64.0.0/10", "fd7a:115c:a1e0::/48", "192.168.1.0/24")]
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,59}$")

_lock = threading.RLock()
_settings_lock = threading.Lock()  # (Transmission's settings file, written by one at a time: act_limits)
_beats = {}  # (on the home) Pi -> its last word: {at, running, free, why, canRun, target, cpu}
_run = {"contact": 0, "beat": 0, "names": None, "where": None, "starting": False, "caps": None, "error": None, "home": None}
_fwd = {"server": None, "target": None, "error": None}
_stats = {"at": 0}  # (the home) Transmission's numbers, as its tick last read them
_sid = {}

# Each torrent's traffic (the home): a reading of every torrent's speeds every SAMPLE_S, the last hour of
# them kept as they are; and a reading a minute (that minute's average) for 7 days, on its disk.
SAMPLE_S, MINUTE_S = 10, 60
if os.environ.get("HT_CLUSTER_SIM_FAST"):  # (the checks: minutes of 3 s)
    SAMPLE_S, MINUTE_S = 1, 3
HOUR_S, DAY_S, KEEP_S = 3600, 86400, 7 * 86400
WEEK_BUCKET_S = 10 * MINUTE_S  # (7 days: sent as 10-minute averages, ~1,000 points, enough for a graph)
TRIM_EVERY = 6 * 3600
_tlock = threading.Lock()
_traffic = {"recent": collections.deque(maxlen=HOUR_S // SAMPLE_S + 10), "minute": None, "last": 0, "trimmed": 0}
HASH = re.compile(r"^[0-9a-fA-F]{12,40}$")
# How many download, seed and connect at once: the app's names -> (Transmission's, lowest, highest; None: on/off)
LIMITS = {
    "downloadQueue": ("download-queue-enabled", None, None),
    "downloadQueueSize": ("download-queue-size", 1, 50),
    "seedQueue": ("seed-queue-enabled", None, None),
    "seedQueueSize": ("seed-queue-size", 1, 100),
    "peerLimit": ("peer-limit-global", 10, 1000),
    "peerLimitPerTorrent": ("peer-limit-per-torrent", 2, 300),
    "utp": ("utp-enabled", None, None),  # (off: peers over TCP only, as on pi since 2026-11-20: its router copes worst with UDP)
}


# ----- where things are -----
def home_dir():
    return os.environ.get("HT_CLUSTER_SIM_HOME") or os.path.expanduser("~")


def config_dir(node):
    d = os.environ.get("HT_CLUSTER_TR_CONFIG") if node.simulate else None
    return d or os.path.join(home_dir(), ".local", "share", "ht-cluster", "transmission")


def gtk_dir(node):
    d = os.environ.get("HT_CLUSTER_SIM_GTK") if node.simulate else None
    return d or os.path.join(home_dir(), ".config", "transmission")


def tr_port(node):
    return int(os.environ.get("HT_CLUSTER_TR_PORT", TR_PORT)) if node.simulate else TR_PORT


def old_port(node):
    return int(os.environ.get("HT_CLUSTER_TR_OLD_PORT", OLD_PORT)) if node.simulate else OLD_PORT


def is_home(node):
    return not WINDOWS and bool(node.setting("apps", "home"))


def top_of(path):
    """A path's folder right under your home ("Videos" for ~/Videos/shows/x), or None (not in your home)."""
    home = os.path.realpath(home_dir())
    p = os.path.realpath(path) if not path.startswith(home) else os.path.normpath(path)
    if not p.startswith(home.rstrip(os.sep) + os.sep):
        return None
    first = p[len(home.rstrip(os.sep)) + 1:].split(os.sep)[0]
    return first if NAME.match(first) else None


# ----- Transmission's own requests -----
def rpc(host, port, method, args=None, timeout=10):
    url = "http://%s:%d/transmission/rpc" % (host, port)
    body = json.dumps({"method": method, "arguments": args or {}}).encode()
    for _ in range(2):
        req = urllib.request.Request(url, body, {"Content-Type": "application/json", "X-Transmission-Session-Id": _sid.get(url, "")})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                a = json.loads(r.read().decode("utf-8"))
            if a.get("result") != "success":
                raise RuntimeError(a.get("result") or "it said no")
            return a.get("arguments") or {}
        except urllib.error.HTTPError as e:
            if e.code != 409:
                raise RuntimeError("Transmission answered %d" % e.code)
            _sid[url] = e.headers.get("X-Transmission-Session-Id", "")
    raise RuntimeError("Transmission didn't take its session")


def where_it_runs(node):
    """(host, port) of the cluster's Transmission, from its home: here, or the Pi running it."""
    m = node.memory("apps")
    runner = m.get("runner")
    if not runner:
        return None
    if runner == node.name:
        return ("127.0.0.1", tr_port(node))
    b = _beats.get(runner) or {}
    host = (b.get("target") or "").split(":")[0]
    return (host, b.get("trPort") or TR_PORT) if host else None


def ask_tr(node, method, args=None, timeout=10):
    at = where_it_runs(node)
    if not at:
        raise RuntimeError("Transmission isn't running anywhere just now")
    return rpc(at[0], at[1], method, args, timeout)


# ----- this Pi -----
def wsl_ready(node):
    """A Windows PC's Linux for Transmission is set up: Cluster-Linux is one of WSL's Linuxes (setup.py --linux
    makes it). Looked at once a minute, in the registry (WSL isn't started for it)."""
    if node.simulate:
        return bool(os.environ.get("HT_CLUSTER_SIM_WSL"))
    now = time.time()
    if _wsl["ready"] is None or now - _wsl["readyAt"] > 60:
        try:
            _wsl["ready"] = WSL_DISTRO in winsys().wsl_distros()
        except Exception:  # (no registry key: no WSL at all)
            _wsl["ready"] = False
        _wsl["readyAt"] = now
    return _wsl["ready"]


def can_run(node):
    """Its "Can run Transmission" on, and (a Windows PC) its Linux for it set up."""
    return bool(node.setting("apps", "transmission")) and (not WINDOWS or wsl_ready(node))


def unit_active(node):
    if node.simulate:
        return os.path.exists(os.path.join(node.state_dir, "tr-running"))
    if WINDOWS:
        return wsl_running(node)
    code, out, _ = node.run(["systemctl", "is-active", "ht-cluster-transmission"], 10)
    return out.strip() == "active"


def free(node):
    """Whether this Pi is free to run Transmission: (True, "") or (False, why)."""
    # (recording keeps it off a Pi, but not off its home: its files are there, so another Pi running
    # it would still send everything through the home's Wi-Fi)
    rig = node.modules.get("rig")
    if not is_home(node) and rig and hasattr(rig.mod, "busy") and rig.mod.busy(node):
        return False, "recording"
    h = node.status_of("health") if node.modules.get("health") else {}
    if (h.get("tempC") or 0) >= HOT_C:
        return False, "too hot"
    mem = h.get("memory") or {}
    if mem.get("available") is not None and mem["available"] < MIN_MEMORY:
        return False, "short of memory"
    p = h.get("power") or {}
    if p.get("source") == "battery" and p.get("level") is not None and p["level"] < LOW_BATTERY and not p.get("charging"):
        return False, "battery low"
    return True, ""


# ----- moving the window app's torrents in, and back -----
def bdecode_destination(data):
    """A Transmission .resume file's "destination" (its torrent's folder), read from its bencoding."""
    m = re.search(rb"11:destination(\d+):", data)
    if not m:
        return None
    n = int(m.group(1))
    start = m.end()
    return data[start:start + n].decode("utf-8", "replace")


def act_migrate(node, args):
    if not is_home(node):
        return {"ok": False, "error": "This isn't the device that keeps Transmission's files (its switch under ⚙)."}
    mem = node.memory("apps")
    if mem.get("migrated"):
        return {"ok": False, "error": "Its torrents are in the cluster's Transmission already."}
    g, c = gtk_dir(node), config_dir(node)
    if not os.path.isdir(os.path.join(g, "torrents")):
        return {"ok": False, "error": "No Transmission window app's torrents here (%s)." % g}
    try:
        with open(os.path.join(g, "settings.json"), "r", encoding="utf-8") as f:
            settings = json.load(f)
    except (OSError, ValueError):
        settings = {}
    places = set()
    for name in os.listdir(os.path.join(g, "resume")) if os.path.isdir(os.path.join(g, "resume")) else []:
        try:
            with open(os.path.join(g, "resume", name), "rb") as f:
                d = bdecode_destination(f.read())
            if d:
                places.add(d)
        except OSError:
            pass
    places.add(settings.get("download-dir") or os.path.join(home_dir(), "Downloads"))
    names = sorted({top_of(p) for p in places if top_of(p)})
    outside = sorted(p for p in places if not top_of(p))
    # The window app, ended as its own way (it writes each torrent's progress first).
    pids = [p for p in node.run(["pgrep", "-x", "transmission-gt"], 10)[1].split()] if not node.simulate else []
    for pid in pids:
        try:
            os.kill(int(pid), signal.SIGTERM)
        except (OSError, ValueError):
            pass
    until = time.time() + 60
    while pids and time.time() < until and node.run(["pgrep", "-x", "transmission-gt"], 10)[0] == 0:
        time.sleep(1)
    if pids and node.run(["pgrep", "-x", "transmission-gt"], 10)[0] == 0:
        return {"ok": False, "error": "The Transmission window app didn't close; close it, then try again."}
    os.makedirs(c, exist_ok=True)
    for part in ("torrents", "resume", "blocklists"):
        src = os.path.join(g, part)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(c, part), dirs_exist_ok=True)
    for part in ("dht.dat", "bandwidth-groups.json", "stats.json", "queue.json"):
        if os.path.exists(os.path.join(g, part)):
            shutil.copyfile(os.path.join(g, part), os.path.join(c, part))
    s = dict(settings)
    s.update({"rpc-enabled": True, "rpc-port": tr_port(node), "rpc-bind-address": "0.0.0.0",
              "rpc-whitelist-enabled": True, "rpc-whitelist": "127.0.0.1,::1,100.*.*.*,192.168.1.*",
              "rpc-authentication-required": False, "umask": settings.get("umask", "022")})
    with open(os.path.join(c, "settings.json"), "w", encoding="utf-8") as f:
        json.dump(s, f, indent=4)
    # The window app's own copies put aside (its settings stay: pi/download-cap.sh reads its port there).
    aside = os.path.join(g, ASIDE)
    os.makedirs(aside, exist_ok=True)
    for part in ("torrents", "resume", "queue.json"):
        if os.path.exists(os.path.join(g, part)):
            shutil.move(os.path.join(g, part), os.path.join(aside, part))
    with open(os.path.join(aside, "README.txt"), "w", encoding="utf-8") as f:
        f.write("These torrents moved into Cluster's Transmission (%s) on %s.\n"
                "Cluster's app: Give them back to the window app moves them back here.\n" % (c, time.strftime("%Y-%m-%d %H:%M")))
    n = len(os.listdir(os.path.join(c, "torrents")))
    mem.update(migrated=True, names=names, outside=outside, runner=None, handing=None, prefer=None)
    mem.save()
    answer = node.root("nfs-share", *names, timeout=1800) if names else {"ok": True}
    note = "" if answer.get("ok") else " (sharing its folders didn't work yet: %s; it runs here meanwhile)" % answer.get("error")
    node.event("apps", "Transmission moved into the cluster: %d torrents, each in its own folder%s." % (n, note))
    _wake(node)
    return {"ok": True, "message": "Moved %d torrents in. Transmission starts on a free device in a moment." % n}


def act_give_back(node, args):
    """Undo: the torrents (with their progress now) back to the window app; the cluster's stops."""
    if not is_home(node):
        return {"ok": False, "error": "This isn't the device that keeps Transmission's files."}
    mem = node.memory("apps")
    if not mem.get("migrated"):
        return {"ok": False, "error": "Nothing to give back."}
    mem.update(migrated=False, handing={"from": mem.get("runner") or "", "at": time.time()}, runner=None, prefer=None)
    mem.save()
    deadline = time.time() + 90
    while time.time() < deadline and any(b.get("running") and time.time() - b.get("at", 0) < 30 for b in _beats.values()):
        time.sleep(2)
    g, c = gtk_dir(node), config_dir(node)
    for part in ("torrents", "resume"):
        if os.path.isdir(os.path.join(c, part)):
            shutil.copytree(os.path.join(c, part), os.path.join(g, part), dirs_exist_ok=True)
    node.root("nfs-unshare", timeout=600)
    _stop_forwarder()
    node.event("apps", "Transmission's torrents went back to the window app; open it to go on.")
    return {"ok": True, "message": "Given back: open Transmission's window app on %s to go on." % node.name}


# ----- the home: who runs it -----
def choose(node, mem):
    now = time.time()
    ok = lambda n: n in _beats and now - _beats[n]["at"] < LEASE_S and _beats[n]["canRun"] and _beats[n]["free"]
    if mem.get("outside"):  # (a torrent saving outside your home: only here)
        return node.name if ok(node.name) else None
    prefer = mem.get("prefer")
    if prefer and ok(prefer):
        return prefer
    if ok(node.name):
        return node.name
    rest = sorted((n for n in _beats if ok(n)), key=lambda n: (_beats[n].get("cpu") or 0))
    return rest[0] if rest else None


def home_tick(node):
    mem = node.memory("apps")
    if not mem.get("migrated"):
        return
    # (the window app's copies put aside before the rename, 2026-11-25: under the new name)
    old = os.path.join(gtk_dir(node), OLD_ASIDE)
    if os.path.isdir(old) and not os.path.lexists(os.path.join(gtk_dir(node), ASIDE)):
        try:
            os.rename(old, os.path.join(gtk_dir(node), ASIDE))
        except OSError:
            pass
    now = time.time()
    with _lock:
        runner, handing = mem.get("runner"), mem.get("handing")
        b = _beats.get(runner) if runner else None
        if runner and (not b or now - b["at"] > LEASE_S):
            handing, runner = {"from": runner, "at": now}, None
            node.event("apps", "Transmission's device went quiet: it moves on.")
        elif runner and (not b["canRun"] or not b["free"] or (mem.get("prefer") and mem["prefer"] != runner and choose(node, mem) == mem["prefer"])):
            handing, runner = {"from": runner, "at": now}, None
        if handing:
            hb = _beats.get(handing["from"]) or {}
            stopped = hb.get("at", 0) > handing["at"] and not hb.get("running")
            quiet = now - hb.get("at", 0) > FENCE_S + 15
            if stopped or quiet or not handing["from"]:
                handing = None
        if not runner and not handing:
            runner = choose(node, mem)
            if runner:
                node.event("apps", "Transmission runs on %s now." % runner)
        if (runner, handing) != (mem.get("runner"), mem.get("handing")):
            mem.update(runner=runner, handing=handing)
            mem.save()
    _keep_forwarder(node)
    try:
        st = ask_tr(node, "session-stats", timeout=3)
        s = ask_tr(node, "session-get", {"fields": ["alt-speed-enabled"] + [v[0] for v in LIMITS.values()]}, timeout=3)
        # (everUp/everDown: all it has sent and received since it was set up, removed torrents too, for its all-time
        # ratio; the user, 2026-12-22: "Make transmission show the total ratio as well as the ratio for each torrent")
        ever = st.get("cumulative-stats") or {}
        _stats.update(at=time.time(), torrents=st.get("torrentCount"), down=st.get("downloadSpeed"), up=st.get("uploadSpeed"), turtle=bool(s.get("alt-speed-enabled")),
                      session={k: s.get(v[0]) for k, v in LIMITS.items() if s.get(v[0]) is not None},
                      everUp=ever.get("uploadedBytes"), everDown=ever.get("downloadedBytes"))
    except (RuntimeError, OSError):
        pass
    sample_traffic(node)
    # New folders torrents save into (added from its web page, say): shared too, once they're there. And a shared
    # folder that isn't there any more not shared (whether or not it's up).
    if now - mem.get("foldersAt", 0) > FOLDERS_S and runner:
        mem["foldersAt"] = now
        drop_gone(node, mem)
        try:
            dirs = {t.get("downloadDir") for t in ask_tr(node, "torrent-get", {"fields": ["downloadDir"]}).get("torrents", [])}
            new = sorted(n for n in {top_of(d) for d in dirs if d and top_of(d)} - set(mem.get("names") or []) if is_folder(n))
            outside = sorted(d for d in dirs if d and not top_of(d))
            if new:
                share(node, sorted(set(mem.get("names") or []) | set(new)))
            if outside != mem.get("outside", []):
                mem["outside"] = outside
            mem.save()
        except (RuntimeError, OSError):
            pass


# ----- each torrent's traffic (the home) -----
def traffic_file(node):
    return os.path.join(node.state_dir, "transmission-traffic.jsonl")


def sample_traffic(node):
    """A reading of every torrent's speeds (only the moving ones kept), every SAMPLE_S; each minute's average
    written to its file as the next minute starts. No reading (Transmission moving, say): a gap."""
    now = time.time()
    if now - _traffic["last"] < SAMPLE_S - 0.5:
        return
    _traffic["last"] = now
    try:
        got = ask_tr(node, "torrent-get", {"fields": ["hashString", "rateDownload", "rateUpload"]}, timeout=5).get("torrents", [])
    except (RuntimeError, OSError):
        return
    moving = {}
    for t in got:
        d, u = int(t.get("rateDownload") or 0), int(t.get("rateUpload") or 0)
        if (d or u) and HASH.match(str(t.get("hashString") or "")):
            moving[t["hashString"][:12].lower()] = (d, u)
    start = now - now % MINUTE_S
    with _tlock:
        _traffic["recent"].append((now, moving))
        m = _traffic["minute"]
        if m and m["t"] != start:
            line = {"t": int(m["t"]), "r": {k: [round(s[0] / m["n"]), round(s[1] / m["n"])] for k, s in m["sum"].items()}}
            try:
                with open(traffic_file(node), "a", encoding="utf-8") as f:
                    f.write(json.dumps(line, separators=(",", ":")) + "\n")
            except OSError:
                pass
            m = None
        if not m:
            m = _traffic["minute"] = {"t": start, "n": 0, "sum": {}}
        m["n"] += 1
        for k, (d, u) in moving.items():
            s = m["sum"].setdefault(k, [0, 0])
            s[0] += d
            s[1] += u
        if now - _traffic["trimmed"] > TRIM_EVERY:
            _traffic["trimmed"] = now
            trim_traffic(node, now)


def trim_traffic(node, now):
    """The file without its minutes older than 7 days (under _tlock)."""
    path = traffic_file(node)
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.readlines()
    except OSError:
        return
    keep = [l for l in lines if minute_of(l) is not None and minute_of(l) >= now - KEEP_S]
    if len(keep) == len(lines):
        return
    try:
        with open(path + ".new", "w", encoding="utf-8") as f:
            f.writelines(keep)
        os.replace(path + ".new", path)
    except OSError:
        pass


def minute_of(line):
    """A line's minute ({"t":…,…}), read without parsing all of it."""
    try:
        return int(line[5:line.index(",")])
    except ValueError:
        return None


def minutes(node, key, frm, to):
    """One torrent's readings a minute from frm to to: [[ms, down, up], …], 0 where it didn't move; none
    where nothing was read (a gap)."""
    out = []
    try:
        with open(traffic_file(node), "r", encoding="utf-8") as f:
            for line in f:
                t = minute_of(line)
                if t is None or t < frm or t > to:
                    continue
                d, u = 0, 0
                if '"%s"' % key in line:
                    try:
                        d, u = json.loads(line)["r"][key]
                    except (ValueError, KeyError, TypeError):
                        continue
                out.append([t * 1000, d, u])
    except OSError:
        pass
    with _tlock:
        m = _traffic["minute"]
        if m and m["n"] and frm <= m["t"] <= to:  # (the minute going on, so far)
            s = m["sum"].get(key) or [0, 0]
            out.append([int(m["t"]) * 1000, round(s[0] / m["n"]), round(s[1] / m["n"])])
    return out


def act_traffic(node, args):
    """A torrent's speeds over the last hour (a reading every 10 s), 24 hours (a minute) or 7 days (10-minute
    averages of the minutes): {"points": [[ms, down, up], …], "every": seconds}."""
    h, span = str(args.get("hash") or ""), args.get("span") or "1h"
    if not HASH.match(h):
        return {"ok": False, "error": "Which torrent?"}
    if span not in ("1h", "24h", "7d"):
        return {"ok": False, "error": "A span of 1h, 24h or 7d."}
    key, now = h[:12].lower(), time.time()
    if span == "1h":
        with _tlock:
            pts = [[int(t * 1000), *(r.get(key) or (0, 0))] for t, r in _traffic["recent"] if t >= now - HOUR_S]
        first = pts[0][0] / 1000 if pts else now
        # (before this service's own readings, after a restart: the minutes on its disk)
        return {"ok": True, "span": span, "every": SAMPLE_S, "points": minutes(node, key, now - HOUR_S, first - MINUTE_S) + pts}
    if span == "24h":
        return {"ok": True, "span": span, "every": MINUTE_S, "points": minutes(node, key, now - DAY_S, now)}
    buckets = collections.OrderedDict()
    for t, d, u in minutes(node, key, now - KEEP_S, now):
        b = buckets.setdefault(t // 1000 // WEEK_BUCKET_S * WEEK_BUCKET_S, [0, 0, 0])
        b[0] += d
        b[1] += u
        b[2] += 1
    return {"ok": True, "span": span, "every": WEEK_BUCKET_S,
            "points": [[t * 1000, round(d / n), round(u / n)] for t, (d, u, n) in buckets.items()]}


def share(node, names, say=True):
    mem = node.memory("apps")
    answer = node.root("nfs-share", *names, timeout=1800)
    if answer.get("ok"):
        mem["names"] = answer.get("shared") or names
        mem.save()
        if say:
            node.event("apps", "Shared for Transmission: %s." % ", ".join("~/" + n for n in mem["names"]))
    return answer


def is_folder(name):
    """A folder in your home that can be shared (not a link: the root helper's nfs-share takes no others)."""
    p = os.path.join(home_dir(), name)
    return os.path.isdir(p) and not os.path.islink(p)


def drop_gone(node, mem):
    """(the home) Shared folders that aren't in your home any more (deleted: ~/videos, an empty one the user had
    deleted, 2026-12-17: "remove pi:videos from its network and transmission sharing and just leave pi:Videos")
    taken out of Transmission's share, and so off the network (and the PC's drive of it). Left in, Transmission
    wouldn't start (the root helper shares only folders that are there: on 2026-12-16 it didn't for two minutes,
    until that folder was made again). The Pi running it carries on as it is (runner_tick: nothing new to reach)."""
    names = list(mem.get("names") or [])
    gone = [n for n in names if not is_folder(n)]
    if not gone:
        return
    a = share(node, [n for n in names if n not in gone], say=False)
    if a.get("ok"):
        node.event("apps", "%s %s shared for Transmission any more: no longer in your home." %
                   (", ".join("~/" + n for n in gone), "isn't" if len(gone) == 1 else "aren't"))


def act_lease(node, args):
    """A Pi's word (every BEAT_S): whether it runs Transmission, whether it's free -> run it or not."""
    if not is_home(node):
        return {"ok": False, "error": "%s doesn't keep Transmission's files." % node.name}
    worker = str(args.get("worker") or "")
    if not worker:
        return {"ok": False, "error": "Who's asking?"}
    with _lock:
        _beats[worker] = {"at": time.time(), "running": bool(args.get("running")), "free": bool(args.get("free")), "why": args.get("why") or "",
                          "canRun": bool(args.get("canRun")), "target": str(args.get("target") or ""), "cpu": args.get("cpu"),
                          "trPort": int(args.get("trPort") or TR_PORT)}
        mem = node.memory("apps")
        run = bool(mem.get("migrated")) and mem.get("runner") == worker and not mem.get("handing")
        where = "local" if worker == node.name else (node.target() or "").split(":")[0]
    # (homeDir: where its folders are here, for a Windows PC's Linux to mount them at the same paths)
    return {"ok": True, "run": run, "where": where, "names": mem.get("names") or [], "homeDir": os.path.normpath(home_dir())}


# ----- every Pi: running it when the home says so -----
def find_home(node):
    if is_home(node):
        return {"name": node.name, "target": node.target()}
    for fresh in (False, True):
        for p in node.cluster(fresh=fresh):
            a = next((m for m in p["node"].get("modules", []) if m["name"] == "apps"), None)
            if a and a.get("on") and (a.get("status") or {}).get("home"):
                return {"name": p["name"], "target": p["target"]}
    return None


def runner_tick(node):
    now = time.time()
    if now - _run["beat"] < BEAT_S:
        return
    slept = WINDOWS and not node.simulate and _run["beat"] and now - _run["beat"] > LEASE_S
    _run["beat"] = now
    running = unit_active(node)
    if slept and running:
        # (a Windows PC that was asleep: the home may have started Transmission elsewhere meanwhile, so it stops
        # here before it saves anything; the home hands it back if it hadn't moved)
        stop_here(node, "this PC was asleep")
        running = False
    home = _run["home"] if _run["home"] and now - _run["contact"] < 120 else find_home(node)
    if not home:
        if running and now - _run["contact"] > FENCE_S:
            stop_here(node, "can't reach the device with Transmission's files")
        return
    _run["home"] = home
    ok, why = free(node)
    h = node.status_of("health") if node.modules.get("health") else {}
    words = {"worker": node.name, "running": running, "free": ok, "why": why, "canRun": can_run(node),
             "target": node.target() or "", "cpu": h.get("cpu"), "trPort": tr_port(node)}
    if home["name"] == node.name:
        code, a = 200, act_lease(node, words)
    else:
        code, a = node.ask(home["target"], "POST", "/api/action", {"module": "apps", "action": "lease", "args": words}, timeout=15)
    if code != 200 or not isinstance(a, dict) or not a.get("ok"):
        if running and now - _run["contact"] > FENCE_S:
            stop_here(node, "can't reach %s, which has Transmission's files" % home["name"])
        return
    _run["contact"] = now
    if a.get("homeDir"):
        _run["homeDir"] = a["homeDir"]
    if a.get("run"):
        if running and _run["names"] is None and not _run["starting"] and kept(node, a["where"], a.get("names") or []):
            # (running already: this service restarted, an update say, and left it going. Started again, it
            # would ask every torrent's trackers and peers at once, which twice set pi's router off)
            _run.update(names=a.get("names") or [], where=a["where"], error=None)
            mem = node.memory("apps")
            if mem.get("started") is None:  # (the note the version before didn't write)
                mem["started"] = {"where": a["where"], "names": list(a.get("names") or [])}
                mem.save()
            node.event("apps", "Transmission kept running through this service's restart.")
            keep_caps(node)
        elif (running and not _run["starting"] and _run["names"] is not None and a.get("where") == _run["where"] and
              a.get("names") != _run["names"] and (a.get("where") == "local" or set(a.get("names") or []) <= set(_run["names"]))):
            # (its shared folders changed, but there's nothing new for it to reach: it runs on the home, where they all
            # are, or one is no longer shared (gone from the home: drop_gone). So it carries on as it is: started
            # again, it would ask every torrent's trackers and peers at once, which twice set pi's router off)
            _run["names"] = list(a.get("names") or [])
            mem = node.memory("apps")
            if isinstance(mem.get("started"), dict):
                mem["started"]["names"] = list(_run["names"])
                mem.save()
            keep_caps(node)
        elif not running or a.get("names") != _run["names"] or a.get("where") != _run["where"]:
            start_here(node, a["where"], a.get("names") or [])
        else:
            keep_caps(node)
            unstick(node)
            ask_in_turn(node)
    elif running:
        stop_here(node, "%s asked it to stop" % home["name"])


# Transmission stuck after the Wi-Fi drops (the user, 2026-12-09, pi: "transmission stopped downloading but is
# still uploading"): pi's Wi-Fi dropped again and again for 15 minutes and, once back, Transmission's trackers
# still all said "Could not connect to tracker" (all UDP ones), so its downloads found no peers, while the peers
# already connected to its finished torrents kept taking from it; pi itself reached them fine, and a restart put
# it right at once. So: when every downloading torrent has had no peer and none of their trackers has answered
# for STUCK_S, and the internet is there, Transmission is started again (no more than once an hour: a restart
# asks every tracker and peer at once, which has set pi's router off before; after GIVE_UP restarts that didn't
# help, it leaves it until something downloads again).
STUCK_S, CHECK_S, RESTART_GAP_S, GIVE_UP = 20 * 60, 60, 3600, 3
if os.environ.get("HT_CLUSTER_SIM_FAST"):
    STUCK_S, CHECK_S, RESTART_GAP_S = 6, 1, 20
_stuck = {"since": None, "checked": 0, "restarted": None, "tries": 0}


def internet_up():
    for host in ("1.1.1.1", "8.8.8.8"):
        try:
            socket.create_connection((host, 443), 5).close()
            return True
        except OSError:
            pass
    return False


def stuck_now(torrents):
    """Whether these torrents (Transmission's torrent-get: status, peersConnected, rateDownload, trackerStats) look
    cut off: some are downloading, none has a peer or gets anything, and not one of their trackers' last asks went
    through (a torrent nobody shares still gets its trackers' answer: no peers)."""
    down = [t for t in torrents if t.get("status") == 4]
    if not down or any(t.get("peersConnected") or t.get("rateDownload") for t in down):
        return False
    asked = [s for t in down for s in t.get("trackerStats") or [] if s.get("lastAnnounceTime")]
    return bool(asked) and not any(s.get("lastAnnounceSucceeded") for s in asked)


def unstick(node, now=None, read=None, online=None):
    now = time.time() if now is None else now
    if now - _stuck["checked"] < CHECK_S or _run["starting"]:
        return
    _stuck["checked"] = now
    try:
        torrents = (read or (lambda: rpc("127.0.0.1", tr_port(node), "torrent-get", {"fields": ["status", "peersConnected", "rateDownload", "trackerStats"]}, timeout=10).get("torrents") or []))()
    except (RuntimeError, OSError, ValueError):
        return
    if not stuck_now(torrents):
        if any(t.get("rateDownload") for t in torrents):
            _stuck["tries"] = 0  # (downloading again: a later stick gets its restarts again)
        _stuck["since"] = None
        return
    if _stuck["since"] is None:
        _stuck["since"] = now
    if now - _stuck["since"] < STUCK_S or _stuck["restarted"] is not None and now - _stuck["restarted"] < RESTART_GAP_S or _stuck["tries"] >= GIVE_UP:
        return
    if not (online or internet_up)():
        return  # (the internet itself is away: nothing a restart mends)
    _stuck.update(restarted=now, tries=_stuck["tries"] + 1, since=None)
    node.event("apps", "Transmission's downloads had no peers and its trackers didn't answer for %d minutes though the internet was there: started again." % (STUCK_S // 60))
    start_here(node, _run["where"] or "local", _run["names"] or [])


# Its torrents' trackers asked one torrent after another (the user, 2027-01-01, pi: "can you fix the pauses?").
# Transmission's queue starts seeding torrents ten at a time, and ten more every half hour (the first ones "stalled" by
# then); each asks its trackers as it starts, and again about every half hour. So more and more of them asked at the
# same moment: that evening, with Transmission started on pi at 19:47, the router got slow within seconds of every half
# hour's mark for another computer too, for a minute or two, 12 times of 12, and pi's tunnel dropped at 7 of them. (What
# it is that the router minds isn't known: at the mark that was measured, pi sent only about a quarter more packets.) So,
# once after each start, with the time spread evenly over ASK_S: the torrents still waiting to seed are started one by
# one (only while fewer than the queue's size are sending something, which is what its size is for), then the ones it had
# started itself are asked again one by one. Their next asks come as far apart. Downloads, and torrents that are paused,
# are left alone.
ASK_S, ASK_GAP_S, ASK_AFTER_S = 28 * 60, 60, 60  # (done before the first ones would ask again by themselves, all at once)
_turn = {"of": None, "left": [], "gap": 0, "next": 0}


def ask_in_turn(node, now=None, ask=None):
    now = time.time() if now is None else now
    mem = node.memory("apps")
    started = mem.get("started")
    if not isinstance(started, dict) or started.get("inTurn") or _run["starting"]:
        return
    at = started.get("at") or 0  # (0: started by a version that didn't write it)
    if now - at < ASK_AFTER_S:  # (it has read its torrents by then)
        return
    ask = ask or (lambda method, args: rpc("127.0.0.1", tr_port(node), method, args, timeout=10))
    try:
        if _turn["of"] != at:
            got = ask("torrent-get", {"fields": ["hashString", "status", "queuePosition"]}).get("torrents") or []
            left = [t["hashString"] for s in (5, 6) for t in sorted((t for t in got if t.get("status") == s), key=lambda t: t.get("queuePosition") or 0)]
            _turn.update(of=at, left=left, gap=min(ASK_GAP_S, ASK_S / max(1, len(left))), next=now)
        while _turn["left"] and now >= _turn["next"]:
            got = ask("torrent-get", {"fields": ["hashString", "status", "peersGettingFromUs"]}).get("torrents") or []
            h = _turn["left"][0]
            status = next((t.get("status") for t in got if t.get("hashString") == h), None)
            if status == 5:
                s = ask("session-get", {"fields": ["seed-queue-enabled", "seed-queue-size"]})
                if s.get("seed-queue-enabled") and sum(1 for t in got if t.get("status") == 6 and t.get("peersGettingFromUs")) >= (s.get("seed-queue-size") or 1):
                    _turn["next"] = now + _turn["gap"]
                    return
                ask("torrent-start-now", {"ids": [h]})
            elif status == 6:
                ask("torrent-reannounce", {"ids": [h]})
            _turn["left"].pop(0)
            if status in (5, 6):  # (one paused or removed since takes no turn)
                _turn["next"] = max(_turn["next"] + _turn["gap"], now - _turn["gap"])
    except (RuntimeError, OSError, ValueError):
        return
    if not _turn["left"]:
        started["inTurn"] = True  # (kept through this service's restarts; gone with the next start's note)
        mem.save()


def kept(node, where, names):
    """Whether the Transmission running here is the one this service started before it restarted, with these
    files: its note says so, or, with no note (started by a version that didn't write one), it's this Pi's own
    files (only another Pi's are bound in, so nothing else can differ)."""
    started = node.memory("apps").get("started")
    if started is None:
        return where == "local"
    return started.get("where") == where and sorted(started.get("names") or []) == sorted(names)


def start_here(node, where, names):
    if _run["starting"]:
        return
    _run["starting"] = True

    def go():
        try:
            if WINDOWS and not node.simulate:
                why, relay = start_wsl(node, where, names)
                if why:
                    _run["error"] = "Transmission didn't start: %s" % why
                    node.event("apps", _run["error"], bad=True)
                    return
                _run.update(names=names, where=where, error=None, caps=None)
                mem = node.memory("apps")
                mem["started"] = {"where": where, "names": list(names), "relay": relay, "at": time.time()}  # (kept through this service's restarts)
                mem.save()
                node.event("apps", "Transmission started here, in this PC's Linux (its files from %s)." % where)
                return
            if not node.simulate and not os.path.exists("/usr/bin/transmission-daemon") or not node.simulate and not shutil.which("mount.nfs4"):
                a = node.root("install-transmission", timeout=1800)
                if not a.get("ok"):
                    _run["error"] = "Transmission didn't install: %s" % a.get("error")
                    return
            a = node.root("transmission-start", where, *names, timeout=600)
            if a.get("ok"):
                _run.update(names=names, where=where, error=None, caps=None)
                mem = node.memory("apps")
                mem["started"] = {"where": where, "names": list(names), "at": time.time()}  # (kept through this service's restarts)
                mem.save()
                node.event("apps", "Transmission started here%s." % ("" if where == "local" else " (its files from " + where + ")"))
            else:
                _run["error"] = "Transmission didn't start: %s" % a.get("error")
                node.event("apps", _run["error"], bad=True)
        finally:
            _run["starting"] = False
    threading.Thread(target=go, daemon=True).start()


def stop_here(node, why):
    a = {"ok": stop_wsl(node)} if WINDOWS and not node.simulate else node.root("transmission-stop", timeout=300)
    _run.update(names=None, where=None, caps=None)
    mem = node.memory("apps")
    if mem.pop("started", None) is not None:
        mem.save()
    node.event("apps", "Transmission stopped here: %s." % why, bad=not a.get("ok"))


def keep_caps(node):
    """Its own download and upload limits (the turtle's when on), kept on the Wi-Fi by Linux."""
    if WINDOWS and not node.simulate:  # (a Windows PC: Transmission's own limits only; its relay and address kept up)
        keep_wsl_links(node)
        return
    try:
        s = rpc("127.0.0.1", tr_port(node), "session-get", {"fields": ["alt-speed-enabled", "alt-speed-down", "alt-speed-up",
                                                                         "speed-limit-down", "speed-limit-down-enabled", "speed-limit-up", "speed-limit-up-enabled"]}, timeout=5)
    except (RuntimeError, OSError):
        return
    def lim(way):
        if s.get("alt-speed-enabled"):
            return str(max(1, int(s.get("alt-speed-" + way) or 1)))
        if s.get("speed-limit-%s-enabled" % way):
            return str(max(1, int(s.get("speed-limit-" + way) or 1)))
        return "none"
    caps = (lim("down"), lim("up"))
    if caps != _run["caps"]:
        a = node.root("transmission-cap", *caps, timeout=60)
        if a.get("ok"):
            _run["caps"] = caps


# ----- a Windows PC: Transmission in its own Linux (WSL) -----
# Cluster-Linux (setup.py --linux: Debian 13 with the Pis' transmission-daemon and the NFS client) runs
# windows/transmission.sh as root through wsl.exe: the home's folders mounted at their own paths, then Transmission,
# in the foreground for as long as it runs (wsl.exe running it keeps that Linux up, and goes on through this
# service's own restarts). Two things on Windows' side, in this service:
# - the NFS relay: WSL's connections reach the home from ports above 1023 (WSL's network changes them), which the
#   home's share turns away ("secure"); the relay, on Windows' side of WSL's network and for that Linux alone,
#   passes them on from ports below 1024 (any program may use those on Windows).
# - Transmission's address: WSL passes this PC's 127.0.0.1:9093 on to it; the home reaches it at this PC's
#   Tailscale address, passed on to that.
# Its speed limits are Transmission's own here (no nft).
WSL_DISTRO = "Cluster-Linux"
NFS_RELAY_PORT = 47832  # (on Windows' side of WSL's network only)
TR_CONFIG_REL = ".local/share/ht-cluster/transmission"  # (ht-cluster-root's TR_CONFIG, in the home's home)
CREATE_NO_WINDOW, CREATE_NEW_PROCESS_GROUP = 0x08000000, 0x00000200
_wsl = {"proc": None, "ready": None, "readyAt": 0}
_links = {"relay": None, "relayKey": None, "tr": None, "trKey": None}


def winsys():
    import winsys as w  # (cluster/node/winsys.py: Windows only)
    return w


def wsl_exe():
    return os.path.join(os.environ.get("SystemRoot") or r"C:\Windows", "System32", "wsl.exe")


def wsl_path(p):
    """A Windows path as WSL's Linux sees it (C:\\Users\\... -> /mnt/c/Users/...)."""
    drive, rest = os.path.splitdrive(os.path.abspath(p))
    return "/mnt/%s%s" % (drive[:1].lower(), rest.replace("\\", "/"))


def wsl_script(node):
    """windows/transmission.sh as that Linux reads it: a copy with Linux's line ends, in the state folder."""
    src = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "windows", "transmission.sh")
    with open(src, "rb") as f:
        data = f.read().replace(b"\r\n", b"\n")
    dst = os.path.join(node.state_dir, "transmission-wsl.sh")
    try:
        with open(dst, "rb") as f:
            same = f.read() == data
    except OSError:
        same = False
    if not same:
        with open(dst + ".new", "wb") as f:
            f.write(data)
        os.replace(dst + ".new", dst)
    return wsl_path(dst)


def wsl_cmd(node, words):
    return [wsl_exe(), "-d", WSL_DISTRO, "-u", "root", "--exec", "/bin/sh", wsl_script(node)] + [str(w) for w in words]


def wsl_call(node, words, timeout=60):
    """transmission.sh <words> in Cluster-Linux, as root: (exit code, what it said)."""
    code, out, err = node.run(wsl_cmd(node, words), timeout, dict(os.environ, WSL_UTF8="1"))
    return code, (out + "\n" + err).replace("\x00", "").strip()


def wsl_pid_file(node):
    return os.path.join(node.state_dir, "transmission-wsl.pid")


def wsl_running(node):
    """Transmission's wsl.exe (started by this service, or by it before a restart) is still going."""
    p = _wsl["proc"]
    if p is not None:
        if p.poll() is None:
            return True
        _wsl["proc"] = None
    path = wsl_pid_file(node)
    try:
        with open(path, "r", encoding="utf-8") as f:
            pid = int(f.read().split()[0])
        since = os.path.getmtime(path)
    except (OSError, ValueError, IndexError):
        return False
    w = winsys()
    if since < time.time() - w.uptime() or (w.exe_of(pid) or "").lower() != "wsl.exe":  # (Windows started since, or it ended)
        try:
            os.remove(path)
        except OSError:
            pass
        return False
    return True


def _ipv4(s):
    try:
        return ipaddress.ip_address(s).version == 4
    except ValueError:
        return False


def home_folder(node):
    """The home's own home folder (its lease answer says; a home from before that: its folders action)."""
    if _run.get("homeDir"):
        return _run["homeDir"]
    home = _run.get("home") or {}
    if home.get("target"):
        code, a = node.ask(home["target"], "POST", "/api/action", {"module": "apps", "action": "folders", "args": {}}, timeout=15)
        if code == 200 and isinstance(a, dict) and a.get("ok") and a.get("home"):
            _run["homeDir"] = a["home"]
    return _run.get("homeDir")


def _reserved_connect(host, port):
    """A connection to host:port from a port below 1024 (the home's NFS share takes only those)."""
    for local in range(1023, 599, -1):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("0.0.0.0", local))
        except OSError:
            s.close()
            continue
        try:
            s.settimeout(15)
            s.connect((host, port))
            s.settimeout(None)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            return s
        except OSError as e:
            s.close()
            if getattr(e, "winerror", None) in (10048, 10013, 10049):  # (that port taken just then, for this address: the next one)
                continue
            raise
    raise OSError("no port below 1024 free here")


def _serve_relay(server, peer, upstream):
    while _links["relay"] is server:
        try:
            conn, addr = server.accept()
        except OSError:
            break
        if addr[0] != peer:  # (that Linux alone)
            conn.close()
            continue
        try:
            up = _reserved_connect(*upstream)
        except OSError:
            conn.close()
            continue
        threading.Thread(target=_pipe, args=(conn, up), daemon=True).start()
        threading.Thread(target=_pipe, args=(up, conn), daemon=True).start()


def _serve_tr(server, target):
    while _links["tr"] is server:
        try:
            conn, addr = server.accept()
        except OSError:
            break
        if not _allowed(addr[0]):
            conn.close()
            continue
        try:
            up = socket.create_connection(target, timeout=10)
            up.settimeout(None)
        except OSError:
            conn.close()
            continue
        threading.Thread(target=_pipe, args=(conn, up), daemon=True).start()
        threading.Thread(target=_pipe, args=(up, conn), daemon=True).start()


def _listen(addr):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(addr)
    s.listen(32)
    return s


def keep_relay(gw, vm, home_ip):
    """The NFS relay: on gw (Windows' side of WSL's network), for vm (that Linux) alone, to the home's NFS. -> None,
    or why it couldn't."""
    key = (gw, vm, home_ip)
    if _links["relay"] and _links["relayKey"] == key:
        return None
    _close("relay")
    try:
        s = _listen((gw, NFS_RELAY_PORT))
    except OSError as e:
        return "Its relay for the home's folders couldn't listen on %s:%d: %s" % (gw, NFS_RELAY_PORT, e)
    _links.update(relay=s, relayKey=key)
    threading.Thread(target=_serve_relay, args=(s, vm, (home_ip, 2049)), daemon=True).start()
    return None


def keep_tr_link(node):
    """Transmission's address at this PC's Tailscale address (for the home and the app), passed on to WSL's."""
    ip = (node.target() or "").split(":")[0]
    if not _ipv4(ip):
        return
    key = (ip, tr_port(node))
    if _links["tr"] and _links["trKey"] == key:
        return
    _close("tr")
    try:
        s = _listen(key)
    except OSError:
        return
    _links.update(tr=s, trKey=key)
    threading.Thread(target=_serve_tr, args=(s, ("127.0.0.1", tr_port(node))), daemon=True).start()


def _close(which):
    s = _links[which]
    _links[which] = None
    _links[which + "Key"] = None
    if s:
        try:
            s.close()
        except OSError:
            pass


def keep_wsl_links(node):
    """While Transmission runs here: its relay and its address kept up (again after this service restarted)."""
    r = (node.memory("apps").get("started") or {}).get("relay") or {}
    if r.get("gw") and r.get("vm") and r.get("home"):
        keep_relay(r["gw"], r["vm"], r["home"])
    keep_tr_link(node)


def wsl_log(node):
    path = os.path.join(node.state_dir, "transmission-wsl.log")
    try:
        if os.path.getsize(path) > 1 << 20:
            os.replace(path, path + ".1")
    except OSError:
        pass
    return path


def last_said(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            lines = [l.strip() for l in f.read().replace("\x00", "").splitlines() if l.strip()]
        return lines[-1][:300] if lines else "nothing said"
    except OSError:
        return "nothing said"


def start_wsl(node, where, names):
    """Transmission started in this PC's Linux, the home's folders from where: -> (None, the relay's addresses), or
    (why not, None)."""
    if not _ipv4(where or ""):
        return "this PC doesn't keep Transmission's files", None
    home = home_folder(node)
    if not home or not home.startswith("/home/"):
        return "couldn't learn where the home keeps its folders", None
    stop_wsl(node, quiet=True)
    code, out = wsl_call(node, ["net"], 120)
    parts = out.split()
    if code != 0 or len(parts) < 2 or not _ipv4(parts[0]) or not _ipv4(parts[1]):
        return "this PC's Linux didn't start (%s)" % (out.splitlines()[-1][:200] if out else code), None
    gw, vm = parts[0], parts[1]
    why = keep_relay(gw, vm, where)
    if why:
        return why, None
    log = wsl_log(node)
    with open(log, "ab") as f:
        f.write(("%s starting, its folders from %s: %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), where, ", ".join(names))).encode("utf-8"))
        f.flush()
        since = f.tell()
        p = subprocess.Popen(wsl_cmd(node, ["start", gw, NFS_RELAY_PORT, home, TR_CONFIG_REL] + list(names)), stdout=f, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, env=dict(os.environ, WSL_UTF8="1"), creationflags=CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
    _wsl["proc"] = p
    with open(wsl_pid_file(node), "w", encoding="utf-8") as f:
        f.write("%d\n" % p.pid)
    # (started once its folders are mounted and Transmission launched, as on a Pi: not waiting for it to answer,
    # which over a slow Wi-Fi can take minutes, reading every torrent's progress from the home)
    deadline = time.time() + 600
    while time.time() < deadline:
        if p.poll() is not None:
            _close("relay")
            return "it ended at once: %s" % last_said(log), None
        try:
            with open(log, "rb") as f:
                f.seek(since)
                if b"transmission.sh: running" in f.read():
                    break
        except OSError:
            pass
        time.sleep(2)
    else:
        stop_wsl(node, quiet=True)
        return "its folders weren't mounted within 10 minutes: %s" % last_said(log), None
    keep_tr_link(node)
    return None, {"gw": gw, "vm": vm, "home": where}


def stop_wsl(node, quiet=False):
    """Transmission here stopped (it saves its torrents' progress first: up to 2 minutes), its folders let go, and
    its relay and address closed. -> whether it stopped cleanly."""
    ok = True
    if wsl_running(node) or not quiet:
        code, out = wsl_call(node, ["stop"], 180)
        ok = code == 0
    p = _wsl["proc"]
    if p is not None:
        try:
            p.wait(30)
        except subprocess.TimeoutExpired:
            p.kill()
            ok = False
        _wsl["proc"] = None
    elif wsl_running(node):  # (started by this service before it restarted)
        try:
            with open(wsl_pid_file(node), "r", encoding="utf-8") as f:
                pid = int(f.read().split()[0])
            for _ in range(30):
                if (winsys().exe_of(pid) or "").lower() != "wsl.exe":
                    break
                time.sleep(1)
            else:
                winsys().stop(pid)
                ok = False
        except (OSError, ValueError, IndexError):
            pass
    try:
        os.remove(wsl_pid_file(node))
    except OSError:
        pass
    _close("tr")
    _close("relay")
    return ok


# ----- the home: its old address, passed on -----
def _allowed(addr):
    try:
        ip = ipaddress.ip_address(addr.split("%")[0])
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        return any(ip in n for n in ALLOWED if n.version == ip.version)
    except ValueError:
        return False


def _pipe(a, b):
    try:
        while True:
            data = a.recv(65536)
            if not data:
                break
            b.sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def _serve_forwarder(node, server):
    while _fwd["server"] is server:
        try:
            conn, addr = server.accept()
        except OSError:
            break
        target = _fwd["target"]
        if not target or not _allowed(addr[0]):
            conn.close()
            continue
        try:
            up = socket.create_connection(target, timeout=10)
            up.settimeout(None)
        except OSError:
            conn.close()
            continue
        threading.Thread(target=_pipe, args=(conn, up), daemon=True).start()
        threading.Thread(target=_pipe, args=(up, conn), daemon=True).start()


def _keep_forwarder(node):
    _fwd["target"] = where_it_runs(node)
    if _fwd["server"] or not _fwd["target"]:
        return
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("127.0.0.1" if node.simulate else "0.0.0.0", old_port(node)))
        s.listen(32)
    except OSError as e:
        _fwd["error"] = "Its old address (port %d) is taken: is the Transmission window app open?" % old_port(node)
        return
    _fwd.update(server=s, error=None)
    threading.Thread(target=_serve_forwarder, args=(node, s), daemon=True).start()


def _stop_forwarder():
    s = _fwd["server"]
    _fwd["server"] = None
    if s:
        try:
            s.close()
        except OSError:
            pass


def _wake(node):
    m = node.modules.get("apps")
    if m:
        m.wake.set()


def tick(node):
    # (this Pi's own word first: the home weighs itself with the others when it chooses)
    if can_run(node) or unit_active(node) or _run["names"] is not None:
        runner_tick(node)
    if is_home(node):
        home_tick(node)


# ----- the app's buttons -----
def act_move(node, args):
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    to = args.get("to") or None
    mem = node.memory("apps")
    mem["prefer"] = to
    mem.save()
    _wake(node)
    return {"ok": True, "message": ("Moving Transmission to %s (once it's free)." % to) if to else "Transmission goes wherever's free."}


_hand = {"at": 0, "on": None}  # (the turtle's button: when it was last pressed, and which way)


def set_turtle(node, on):
    """The cluster's Transmission's turtle on or off; its status here says so at once, not at the next look."""
    ask_tr(node, "session-set", {"alt-speed-enabled": bool(on)})
    _stats["turtle"] = bool(on)


def act_turtle(node, args):
    try:
        set_turtle(node, args.get("on"))
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    _hand.update(at=time.time(), on=bool(args.get("on")))
    return {"ok": True, "message": "Turtle %s." % ("on" if args.get("on") else "off")}


# (for modules/wifi.py: the turtle on while a device is on this device's own network)
def turtle_on(node):
    """The cluster's Transmission's turtle: on, off, or None (not answering, or running nowhere just now)."""
    try:
        return bool(ask_tr(node, "session-get", {"fields": ["alt-speed-enabled"]}, timeout=5).get("alt-speed-enabled"))
    except (RuntimeError, OSError, ValueError):
        return None


def turtle_by_hand():
    """The turtle's button on the page: {"at": when it was last pressed, "on": which way}."""
    return dict(_hand)


def tr_seconds(node):
    """How long the cluster's Transmission has been running, in seconds."""
    return float((ask_tr(node, "session-stats", {}, timeout=5).get("current-stats") or {}).get("secondsActive") or 0)


def act_torrents(node, args):
    """Every torrent, for the page. Its amount sent (sentEver) and its ratio (uploadRatio: that over its size) count what
    the computers that downloaded it, or a part of it, sent too, besides the cluster's Transmission (downloads.py's
    sent_elsewhere; the user, 2026-12-23: "Yes add the amount shared" -> "Count all computers"); uploadedEver is its
    Transmission's own."""
    try:
        t = ask_tr(node, "torrent-get", {"fields": ["id", "name", "percentDone", "status", "rateDownload", "rateUpload", "downloadDir", "errorString", "eta", "totalSize",
                                                    "hashString", "downloadedEver", "uploadedEver", "queuePosition", "peersConnected", "addedDate",
                                                    "metadataPercentComplete", "uploadRatio", "sizeWhenDone"]})
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    dl = node.modules.get("downloads")
    others = dl.mod.sent_elsewhere(node) if dl and dl.mod.is_home(node) else {}
    for x in t.get("torrents", []):
        also = others.get(str(x.get("hashString") or "").lower(), 0)
        x["sentEver"] = (x.get("uploadedEver") or 0) + also
        if also and (x.get("sizeWhenDone") or 0) > 0:
            x["uploadRatio"] = x["sentEver"] / float(x["sizeWhenDone"])
    return {"ok": True, "torrents": t.get("torrents", [])}


def act_reannounce(node, args):
    """Its trackers asked for more peers now: these torrents', or every torrent's (Transmission asks those it
    may: a tracker is asked at most once a minute or so). Downloads on other computers too, each computer asking for
    its part (downloads.py): every one, or those of these torrents (one the cluster's Transmission began, split between
    computers just now) (the user, 2026-12-16: "also respond when you tap "Ask tracker for peers" for all downloads")."""
    ids = [int(i) for i in (args.get("ids") or []) if str(i).isdigit()]
    try:
        ask_tr(node, "torrent-reannounce", {"ids": ids} if ids else {})
        hashes = None
        if ids:
            got = ask_tr(node, "torrent-get", {"ids": ids, "fields": ["hashString"]}).get("torrents") or []
            hashes = {str(t.get("hashString") or "").lower() for t in got}
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    dl = node.modules.get("downloads")
    n = dl.mod.ask_peers(node, hashes) if dl and hasattr(dl.mod, "ask_peers") and dl.mod.is_home(node) else 0
    elsewhere = " and %d download%s on other computers" % (n, "" if n == 1 else "s") if n and not ids else ""
    return {"ok": True, "message": "Asked the trackers for more peers%s%s." % ("" if ids else " for every torrent", elsewhere)}


def act_queue(node, args):
    """A waiting torrent's place among the others waiting the same way (to download, or to seed): top, up,
    down or bottom."""
    move = args.get("move")
    tid = args.get("id")
    if move not in ("top", "up", "down", "bottom") or not str(tid).isdigit():
        return {"ok": False, "error": "Which torrent, and where to?"}
    tid = int(tid)
    try:
        if move in ("top", "bottom"):
            ask_tr(node, "queue-move-" + move, {"ids": [tid]})
        else:
            got = ask_tr(node, "torrent-get", {"fields": ["id", "status", "queuePosition"]}).get("torrents", [])
            me = next((t for t in got if t.get("id") == tid), None)
            if not me:
                return {"ok": False, "error": "That torrent isn't there any more."}
            same = sorted((t for t in got if t.get("status") == me.get("status")), key=lambda t: t.get("queuePosition") or 0)
            i = next(i for i, t in enumerate(same) if t.get("id") == tid)
            j = i - 1 if move == "up" else i + 1
            if 0 <= j < len(same):  # (in Transmission's queue, the place of the one it goes past: the rest move along)
                ask_tr(node, "torrent-set", {"ids": [tid], "queuePosition": same[j].get("queuePosition") or 0})
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "message": {"top": "Moved to the top of the queue.", "up": "Moved up the queue.", "down": "Moved down the queue.",
                                    "bottom": "Moved to the bottom of the queue."}[move]}


def act_limits(node, args):
    """How many torrents download and seed at once (a queue each, on or off) and how many peers Transmission
    takes, in all and for each torrent: set now, and in its settings (kept wherever it runs next)."""
    change = {}
    for k, (name, lo, hi) in LIMITS.items():
        if k not in args:
            continue
        if lo is None:
            change[name] = bool(args[k])
            continue
        try:
            v = int(args[k])
        except (TypeError, ValueError):
            return {"ok": False, "error": "That isn't a number."}
        if not lo <= v <= hi:
            return {"ok": False, "error": "Between %d and %d." % (lo, hi)}
        change[name] = v
    if not change:
        return {"ok": False, "error": "Nothing to change."}
    try:
        ask_tr(node, "session-set", change)
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    # (its settings file too, as Transmission writes it when it stops: kept if it stops another way. One change at a
    # time: two at the same moment wrote it over each other, and what was left couldn't be read any more, 2026-12-31)
    path = os.path.join(config_dir(node), "settings.json")
    with _settings_lock:
        try:
            with open(path, "r", encoding="utf-8") as f:
                s = json.load(f)
            s.update(change)
            with open(path + ".new", "w", encoding="utf-8") as f:
                json.dump(s, f, indent=4, sort_keys=True)
            os.replace(path + ".new", path)
        except (OSError, ValueError):
            pass
    _wake(node)  # (read again now)
    said = []
    if "download-queue-enabled" in change or "download-queue-size" in change:
        said.append("downloads: %s" % ("as many as want to at once" if change.get("download-queue-enabled") is False else
                                       "at most %s at once" % change.get("download-queue-size", (_stats.get("session") or {}).get("downloadQueueSize", "?"))))
    if "seed-queue-enabled" in change or "seed-queue-size" in change:
        said.append("seeding: %s" % ("every finished torrent" if change.get("seed-queue-enabled") is False else
                                     "at most %s at once" % change.get("seed-queue-size", (_stats.get("session") or {}).get("seedQueueSize", "?"))))
    if "peer-limit-global" in change:
        said.append("at most %d peers in all" % change["peer-limit-global"])
    if "peer-limit-per-torrent" in change:
        said.append("at most %d peers for each torrent" % change["peer-limit-per-torrent"])
    if "utp-enabled" in change:
        said.append("uTP on" if change["utp-enabled"] else "uTP off (peers over TCP only)")
    return {"ok": True, "message": "Transmission: %s." % ", ".join(said)}


def act_torrent(node, args):
    do = {"start": "torrent-start", "stop": "torrent-stop", "remove": "torrent-remove"}.get(args.get("do"))
    ids = [int(i) for i in (args.get("ids") or []) if str(i).isdigit()]
    if not do or not ids:
        return {"ok": False, "error": "Which torrents, and what?"}
    try:
        ask_tr(node, do, {"ids": ids, **({"delete-local-data": False} if do == "torrent-remove" else {})})
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "message": "Done."}


# A torrent's files and their priorities (the user, 2026-11-30: "view the files in a torrent and change their priority
# levels"; their answers: High, Normal and Low, plus Don't download; one flat list, each file set on its own, and all of
# them at once). Transmission's priorities: 1 high, 0 normal, -1 low; a file not wanted isn't downloaded.
LEVELS = ("high", "normal", "low", "skip")


def torrent_ref(args):
    """The torrent asked about: its hash (as Transmission takes it for an id), else its number."""
    h = str(args.get("hash") or "").lower()
    if re.match(r"^[0-9a-f]{40}$", h):
        return h
    return int(args["id"]) if str(args.get("id") or "").isdigit() else None


def act_files(node, args):
    """-> {files: [{i, name, size, done, level}]}: a torrent's files, each by its path in the torrent."""
    ref = torrent_ref(args)
    if ref is None:
        return {"ok": False, "error": "Which torrent?"}
    try:
        got = ask_tr(node, "torrent-get", {"ids": [ref], "fields": ["id", "hashString", "name", "files", "fileStats", "metadataPercentComplete"]}, timeout=15)
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    t = (got.get("torrents") or [None])[0]
    if not t:
        return {"ok": False, "error": "That torrent isn't there any more."}
    files, stats = t.get("files") or [], t.get("fileStats") or []
    out = []
    for i, f in enumerate(files):
        s = stats[i] if i < len(stats) else {}
        out.append({"i": i, "name": f.get("name") or "", "size": f.get("length") or 0, "done": f.get("bytesCompleted") or 0,
                    "level": "skip" if s.get("wanted") is False else {1: "high", -1: "low"}.get(s.get("priority"), "normal")})
    # (a torrent split between computers just now: the computers' parts are told too, downloads.py; a file whose part is
    # copied here already, or being copied, stays as it is)
    dl = node.modules.get("downloads")
    h = str(t.get("hashString") or "").lower()
    if dl and hasattr(dl.mod, "split_of") and dl.mod.split_of(node, h):
        fixed = dl.mod.fixed_tr(node, h)
        for f in out:
            f["fixed"] = f["i"] in fixed
        return {"ok": True, "files": out, "name": t.get("name"), "split": True}
    return {"ok": True, "files": out, "name": t.get("name"), "meta": (t.get("metadataPercentComplete") or 0) >= 1}


def act_file_priority(node, args):
    """Files of a torrent given a priority: files (their numbers, or "all") and level (high, normal, low or skip: not
    downloaded). Where the torrent's split between computers just now, the computers' parts are told too."""
    ref = torrent_ref(args)
    level = args.get("level")
    files = args.get("files")
    if ref is None or level not in LEVELS:
        return {"ok": False, "error": "Which torrent, and which priority?"}
    if files != "all" and not (isinstance(files, list) and files and all(isinstance(i, int) and i >= 0 for i in files)):
        return {"ok": False, "error": "Which files?"}
    dl = node.modules.get("downloads")
    if dl and hasattr(dl.mod, "split_of") and isinstance(ref, str) and dl.mod.split_of(node, ref):
        return dl.mod.act_file_priority(node, {"hash": ref, "files": files, "level": level, "tr": True})
    which = [] if files == "all" else sorted(set(files))  # (Transmission: an empty list is every file)
    change = {"ids": [ref], "files-unwanted": which} if level == "skip" else {"ids": [ref], "files-wanted": which, "priority-" + level: which}
    try:
        ask_tr(node, "torrent-set", change)
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    n = "every file" if files == "all" else "%d file%s" % (len(which), "" if len(which) == 1 else "s")
    return {"ok": True, "message": "%s: %s." % (n[0].upper() + n[1:], "not downloaded" if level == "skip" else level + " priority")}


def act_folders(node, args):
    """Folders in your home, for choosing where a new download goes."""
    home = os.path.normpath(home_dir())
    path = os.path.normpath(str(args.get("path") or home))
    if not (path == home or path.startswith(home.rstrip(os.sep) + os.sep)) or not os.path.isdir(path):
        return {"ok": False, "error": "Only folders in your home."}
    try:
        # (not the cluster's downloads' own folder: the home's share of a split is downloaded there, downloads.py)
        subs = sorted(e.name for e in os.scandir(path) if e.is_dir() and not e.name.startswith(".") and not (path == home and e.name == "ht-cluster-downloads"))
    except OSError as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "path": path, "home": home, "parent": os.path.dirname(path) if path != home else None, "folders": subs[:500]}


def act_add(node, args):
    """A new download (a magnet link, or a .torrent file's bytes in base64) into a folder of your choice."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    mem = node.memory("apps")
    # (none chosen: Transmission's usual folder. normpath("") is ".", which was taken for the service's own folder and
    # refused: adding one without choosing a folder said "Choose a folder in your home", 2026-12-13)
    folder = os.path.normpath(str(args["folder"])) if str(args.get("folder") or "").strip() else None
    top = top_of(folder) if folder else None
    if folder and not top:
        return {"ok": False, "error": "Choose a folder in your home on %s." % node.name}
    if folder:
        os.makedirs(folder, exist_ok=True)
    if top and top not in (mem.get("names") or []):
        a = share(node, sorted(set(mem.get("names") or []) | {top}))
        if not a.get("ok"):
            return {"ok": False, "error": "Couldn't share ~/%s: %s" % (top, a.get("error"))}
        time.sleep(BEAT_S + 2)  # (a Pi running it with the home's files from afar starts again with it)
    add = {"paused": False}
    if args.get("magnet"):
        if not str(args["magnet"]).startswith("magnet:"):
            return {"ok": False, "error": "That isn't a magnet link."}
        add["filename"] = str(args["magnet"])
    elif args.get("torrent"):
        add["metainfo"] = str(args["torrent"])
    else:
        return {"ok": False, "error": "A magnet link or a .torrent file?"}
    if folder:
        add["download-dir"] = folder
    try:
        got = ask_tr(node, "torrent-add", add, timeout=30)
    except (RuntimeError, OSError) as e:
        return {"ok": False, "error": str(e)}
    t = got.get("torrent-added") or got.get("torrent-duplicate") or {}
    return {"ok": True, "message": "Added %s%s." % (t.get("name") or "it", (" into " + folder) if folder else "")}


ACTIONS = {
    "migrate": {"title": "Move pi's Transmission torrents in", "run": act_migrate, "hidden": True},
    "giveBack": {"title": "Give the torrents back to the window app", "run": act_give_back, "hidden": True},
    "lease": {"run": act_lease, "hidden": True},
    "move": {"run": act_move, "hidden": True},
    "turtle": {"run": act_turtle, "hidden": True},
    "torrents": {"run": act_torrents, "hidden": True},
    "torrent": {"run": act_torrent, "hidden": True},
    "traffic": {"run": act_traffic, "hidden": True},
    "reannounce": {"run": act_reannounce, "hidden": True},
    "queue": {"run": act_queue, "hidden": True},
    "limits": {"run": act_limits, "hidden": True},
    "folders": {"run": act_folders, "hidden": True},
    "add": {"run": act_add, "hidden": True},
    "files": {"run": act_files, "hidden": True},
    "filePriority": {"run": act_file_priority, "hidden": True},
}


def ratio_words(up, down):
    """What's been sent over what's been received, written as Transmission writes a ratio (cut, not rounded: two
    places below 10, one below 100, whole numbers above); ∞ for something sent with nothing received; None while
    nothing's been either."""
    if not isinstance(up, (int, float)) or not isinstance(down, (int, float)) or up < 0 or down < 0:
        return None
    if not down:
        return "∞" if up else None
    r = up / float(down)
    if r < 10:
        return "%.2f" % (int(r * 100 + 1e-9) / 100.0)
    if r < 100:
        return "%.1f" % (int(r * 10 + 1e-9) / 10.0)
    return "%d" % int(r)


def status(node):
    ok, why = free(node)
    here = unit_active(node)
    out = {"home": is_home(node), "canRun": can_run(node), "free": ok, "why": why, "runningHere": here,
           "error": _run["error"]}
    parts = []
    if here:
        parts.append("Transmission runs here")
    elif out["canRun"]:
        parts.append("Can run Transmission" + ("" if ok else " (not now: %s)" % why))
    elif WINDOWS and node.setting("apps", "transmission"):
        parts.append("Doesn't run Transmission yet (its Linux for it isn't set up on this PC: setup.py --linux)")
    else:
        parts.append("Doesn't run Transmission (its switch is off)")
    warn = [_run["error"]] if _run["error"] else []
    if out["home"]:
        mem = node.memory("apps")
        out.update(migrated=bool(mem.get("migrated")), runner=mem.get("runner"), prefer=mem.get("prefer"), shared=mem.get("names") or [],
                   moving=bool(mem.get("handing")), outside=mem.get("outside") or [])
        if not mem.get("migrated"):
            parts.append("keeps Transmission's files; its torrents aren't moved in yet")
        else:
            if mem.get("runner") and not mem.get("handing") and time.time() - _stats["at"] < 30:
                ratio = ratio_words(_stats.get("everUp"), _stats.get("everDown"))
                out.update(torrents=_stats.get("torrents"), down=_stats.get("down"), up=_stats.get("up"), turtle=_stats.get("turtle"),
                           session=_stats.get("session") or {}, everUp=_stats.get("everUp"), everDown=_stats.get("everDown"), ratio=ratio)
                kb = lambda b: "%.1f MB/s" % (b / 1e6) if b >= 1e6 else "%d KB/s" % round(b / 1e3)
                parts.append("Transmission on %s · %d torrents · ↓ %s ↑ %s%s%s" % (mem.get("runner"), _stats.get("torrents") or 0, kb(_stats.get("down") or 0),
                                                                                    kb(_stats.get("up") or 0), " · all-time ratio %s" % ratio if ratio else "",
                                                                                    " · turtle on" if _stats.get("turtle") else ""))
            else:
                parts.append("Transmission: moving to another device" if mem.get("handing") else "Transmission: starting on %s" % mem.get("runner") if mem.get("runner") else "Transmission: waiting for a free device")
            if _fwd["error"]:
                warn.append(_fwd["error"])
            if mem.get("outside"):
                warn.append("%d torrent folder%s outside your home: Transmission stays on %s" % (len(mem["outside"]), "" if len(mem["outside"]) == 1 else "s", node.name))
    out["summary"] = " · ".join(parts)
    out["warnings"] = warn
    return out
