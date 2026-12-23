#!/usr/bin/env python3
"""
test_downloads.py - checks Cluster's downloads on other computers (cluster/node/modules/downloads.py) on any computer:
  python3 cluster/test_downloads.py

Three computers are simulated: "pi" (it keeps the cluster's Transmission's files: the home), "pie" and "rhubarb", each
with a stand-in Hand Tracker (so it can be "recording"). Stand-in Transmissions (the cluster's on pi, and each other
computer's own) download from a stand-in swarm (a folder with each test torrent's files) at a steady pace, and a
stand-in pieces.py does a part by pieces the same way. Checked:
- each computer saying how it is (free, room, network), and the home listing them;
- a download on "the computer with the most free network": that computer's own Transmission started for it, the
  download copied to pi, pi's Transmission checking it and seeding it, the computer's copy deleted;
- a torrent split by files between two computers, copied one at a time, joined on pi (an empty file too), the
  computers keeping on seeding it; then handed to pi;
- a magnet link split by files (its file list fetched first, on one computer);
- a big file split by pieces (pieces.py on each), its parts written into one file on pi;
- a torrent the cluster's Transmission has begun, split between computers by the pieces it's missing (each part a list
  of pieces: those pi has, and those only in a file it doesn't want, left out), copied into its own files on pi, then
  its Transmission checks them and goes on;
- pi taking a share of each split too (the user, 2026-11-30: "when you split a download in transmission that pi is
  included as an option"): with its own Transmission or pieces.py, its part put in place on it; none while it records;
- a torrent's files and their priorities (2026-11-30: "view the files in a torrent and change their priority levels"):
  the cluster's Transmission's (a split one's sent to its parts too), and a download's on other computers, sent to the
  devices downloading them (their own Transmissions' priorities, their parts' pieces'), how far each file has got, and a
  file not downloaded left out on pi, which takes it over with the same priorities;
- pausing and going on; a computer that's recording waits; a download removed (the copies deleted);
- what's refused (the same torrent twice, a folder outside the home, a name pi already has, a piece out of turn);
- pi itself chosen when its own network's the least busy (straight into its Transmission);
- a split stopped partway (the user, 2026-12-13: "you can't unsplit a torrent after you've selected to share it
  between computers" -> "Copy first, then pi"), by pieces and by files: the computers stop downloading it and copy the
  pieces they have into pi's Transmission's files, which checks them and downloads the rest; a magnet link still
  getting its list of files, straight to pi's Transmission; and a part by pieces' time left (it said "under a minute"
  all along);
- a stopped split kept on with after all (the user, 2026-12-22: "First add the option to keep splitting after you select
  stop splitting"): each computer goes on with its own share, what was copied meanwhile isn't copied again.
"""

import base64
import hashlib
import http.server
import json
import os
import random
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
T0 = time.time()


def check(name, ok, detail=""):
    results.append(bool(ok))
    print("%s  [%4ds] %s%s" % ("PASS" if ok else "FAIL", time.time() - T0, name, "" if ok else "  (%s)" % str(detail)[:700]), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


# ----- torrents for the checks -----
def bencode(v):
    if isinstance(v, int):
        return b"i%de" % v
    if isinstance(v, str):
        v = v.encode()
    if isinstance(v, bytes):
        return b"%d:%s" % (len(v), v)
    if isinstance(v, list):
        return b"l" + b"".join(bencode(x) for x in v) + b"e"
    return b"d" + b"".join(bencode(k) + bencode(v[k]) for k in sorted(v, key=lambda k: k.encode() if isinstance(k, str) else k)) + b"e"


def content(seed, n):
    # (the same bytes for the same seed each time; quick for big files too)
    return random.Random(seed).randbytes(n)


def make_torrent(swarm, name, files, pl=262144, pads=()):
    """files: [(path under name, or None for a single-file torrent, bytes)] -> (its .torrent, its hash, [[name, length]]).
    pads: which of them are padding files (BEP 47, as a v2 hybrid has: zeros, attr "p")."""
    datas = [b"\0" * n if i in pads else content(name + str(p), n) for i, (p, n) in enumerate(files)]
    blob = b"".join(datas)
    pieces = b"".join(hashlib.sha1(blob[i:i + pl]).digest() for i in range(0, len(blob), pl))
    info = {"name": name, "piece length": pl, "pieces": pieces}
    if files[0][0] is None:
        info["length"] = len(blob)
        rels = [name]
    else:
        info["files"] = [dict({"length": n, "path": p.split("/")}, **({"attr": "p"} if i in pads else {})) for i, (p, n) in enumerate(files)]
        rels = [name + "/" + p for p, _ in files]
    raw = bencode({"announce": "http://tracker.invalid/announce", "info": info})
    h = hashlib.sha1(bencode(info)).hexdigest()
    for rel, d in zip(rels, datas):
        path = os.path.join(swarm, h, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, "wb").write(d)
    open(os.path.join(swarm, h + ".torrent"), "wb").write(raw)
    return raw, h, [[r, len(d)] for r, d in zip(rels, datas)]


BDECODE = r'''
import hashlib
def bdecode(data):
    pos = 0
    span = [None]
    def val(depth):
        nonlocal pos
        c = data[pos:pos + 1]
        if c == b"i":
            end = data.index(b"e", pos); n = int(data[pos + 1:end]); pos = end + 1; return n
        if c in (b"l", b"d"):
            pos += 1
            out = [] if c == b"l" else {}
            while data[pos:pos + 1] != b"e":
                if c == b"l":
                    out.append(val(depth + 1))
                else:
                    k = val(depth + 1); start = pos; v = val(depth + 1)
                    if depth == 0 and k == b"info":
                        span[0] = (start, pos)
                    out[k] = v
            pos += 1
            return out
        colon = data.index(b":", pos); n = int(data[pos:colon]); pos = colon + 1 + n; return data[colon + 1:pos]
    v = val(0)
    return v, span[0]
def parse(raw):
    top, span = bdecode(raw)
    info = top[b"info"]
    name = info[b"name"].decode()
    if b"files" in info:
        files = [[name + "/" + "/".join(p.decode() for p in f[b"path"]), f[b"length"]] for f in info[b"files"]]
    else:
        files = [[name, info[b"length"]]]
    return hashlib.sha1(raw[span[0]:span[1]]).hexdigest(), name, files, info[b"piece length"]
'''

# A stand-in Transmission: torrents from a .torrent's bytes or a magnet link (its file list from the swarm a second
# later), each wanted file "downloaded" from the swarm at RATE (as Transmission does: <name>.part until it's all there),
# the high-priority files first and the low ones last, files wanted or not, paused or not, removed (its files too, if
# asked), and checked against the swarm when asked.
FAKE_TR = BDECODE + r'''
import base64, http.server, json, os, sys, threading, time, urllib.parse
port, config, who, swarm = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
RATE = 800000
STATE = os.path.join(config, "fake-state.json")
lock = threading.Lock()
os.makedirs(os.path.join(config, "torrents"), exist_ok=True)
def load():
    try:
        return json.load(open(STATE))
    except Exception:
        return {"torrents": {}, "next": 1}
def save(s):
    json.dump(s, open(STATE + ".new", "w")); os.replace(STATE + ".new", STATE)
def src(h, rel):
    return os.path.join(swarm, h, *rel.split("/"))
def local(t, rel):
    return os.path.join(t["dir"], *rel.split("/"))
def put(t, i, at, n):
    rel = t["files"][i][0]
    path = local(t, rel) + ".part"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(src(t["hash"], rel), "rb") as f:
        f.seek(at); data = f.read(n)
    with open(path, "r+b" if os.path.exists(path) else "wb") as f:
        f.seek(at); f.write(data)
def write(t, i, at, n):
    # (swarm/cache-<hash>: as Transmission's cache, a piece it says it has is on its disk only a while later; its file's
    # there from the first)
    if os.path.exists(os.path.join(swarm, "cache-" + t["hash"])):
        path = local(t, t["files"][i][0]) + ".part"
        if not os.path.exists(path):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "wb").close()
        t.setdefault("lag", []).append([time.time() + 5, i, at, n])
    else:
        put(t, i, at, n)
def flush(t, i=None):
    """What it holds back written out: what's due, or all of file i's (it writes a file out as it's finished)."""
    keep = []
    for due, j, at, n in t.get("lag") or []:
        if time.time() >= due or j == i:
            put(t, j, at, n)
        else:
            keep.append([due, j, at, n])
    t["lag"] = keep
def complete(t):
    return all(t["done"][i] >= ln for i, (_, ln) in enumerate(t["files"]) if t["wanted"][i])
def bitfield(t):
    """Its pieces (as Transmission's "pieces": base64, the first piece the top bit): those within what it has of each file."""
    pl = t.get("pl") or 0
    if not t["meta"] or not pl:
        return 0, ""
    starts, pos = [], 0
    for _, ln in t["files"]:
        starts.append(pos); pos += ln
    n = (pos + pl - 1) // pl
    bits = bytearray((n + 7) // 8)
    for k in range(n):
        b0, b1 = k * pl, min((k + 1) * pl, pos)
        if all(not (max(b0, starts[i]) < min(b1, starts[i] + ln)) or min(b1, starts[i] + ln) - starts[i] <= t["done"][i] for i, (_, ln) in enumerate(t["files"])):
            bits[k >> 3] |= 0x80 >> (k & 7)
    return n, base64.b64encode(bytes(bits)).decode()
def verified(t, rel, ln):
    """How much of a file from its start is right, as its check finds it: <name>, else <name>.part (what's after the
    first wrong byte downloaded again)."""
    for p in (local(t, rel), local(t, rel) + ".part"):
        if os.path.exists(p):
            have, want = open(p, "rb").read(), open(src(t["hash"], rel), "rb").read()
            k = 0
            while k < ln and have[k:k + 65536] == want[k:k + 65536]:
                k += 65536
            while k < ln and k < len(have) and have[k] == want[k]:
                k += 1
            return min(k, ln)
    return 0
def rate_of(h):
    """Its speed: RATE; slower where the swarm has slow-<hash> (150 KB/s), or slow-<hash>-<computer> (bytes a second, as it
    says: that computer's alone)."""
    mine = os.path.join(swarm, "slow-%s-%s" % (h, who[:-4] if who.endswith("-own") else who))
    if os.path.exists(mine):
        return float(open(mine).read().strip() or 50000)
    return 150000 if os.path.exists(os.path.join(swarm, "slow-" + h)) else RATE
def advance(s):
    now = time.time()
    for h, t in s["torrents"].items():
        dt, t["at"] = now - t.get("at", now), now
        if t.get("checkUntil"):
            if now < t["checkUntil"]:
                continue
            t["checkUntil"] = None
            t["status"] = 0 if t["paused"] else (6 if complete(t) else 4)
        flush(t)
        if not t["meta"]:
            tf = os.path.join(swarm, h + ".torrent")
            if not t["paused"] and now - t["added"] > 1 and os.path.exists(tf):
                raw = open(tf, "rb").read()
                _, name, files, pl = parse(raw)
                open(os.path.join(config, "torrents", h + ".torrent"), "wb").write(raw)
                t.update(meta=True, name=name, files=files, wanted=[True] * len(files), done=[0] * len(files), status=4, pl=pl, prio=[0] * len(files))
            continue
        if t["status"] != 4:
            continue
        budget = int(rate_of(h) * dt)
        prio = t.get("prio") or [0] * len(t["files"])
        for i in sorted(range(len(t["files"])), key=lambda i: (-prio[i], i)):
            rel, ln = t["files"][i]
            if not t["wanted"][i] or t["done"][i] >= ln and os.path.exists(local(t, rel)):
                continue
            n = min(budget, ln - t["done"][i])
            if n > 0:
                write(t, i, t["done"][i], n)
                t["done"][i] += n
                budget -= n
            if t["done"][i] >= ln:
                flush(t, i)
                part = local(t, rel) + ".part"
                if not os.path.exists(part):
                    os.makedirs(os.path.dirname(part), exist_ok=True)
                    open(part, "wb").close()
                os.replace(part, local(t, rel))
            if budget <= 0:
                break
        if complete(t) and all(os.path.exists(local(t, rel)) for i, (rel, _) in enumerate(t["files"]) if t["wanted"][i]):
            t["status"] = 6
def view(t):
    want = [ln for i, (_, ln) in enumerate(t["files"]) if t["wanted"][i]]
    have = sum(min(t["done"][i], ln) for i, (_, ln) in enumerate(t["files"]) if t["wanted"][i])
    size = sum(want)
    n, bits = bitfield(t)
    return {"id": t["id"], "hashString": t["hash"], "name": t["name"], "status": t["status"], "downloadDir": t["dir"],
            "pieceCount": n, "pieceSize": t.get("pl") or 0, "pieces": bits,
            "percentDone": (have / size) if size else (1.0 if t["meta"] else 0.0), "sizeWhenDone": size, "leftUntilDone": size - have,
            "rateDownload": rate_of(t["hash"]) if t["status"] == 4 and t["meta"] else 0, "rateUpload": 1000 if t["status"] == 6 else 0, "eta": -1,
            "peersConnected": 3, "errorString": "", "metadataPercentComplete": 1 if t["meta"] else 0,
            "torrentFile": os.path.join(config, "torrents", t["hash"] + ".torrent") if t["meta"] else "",
            "wanted": [bool(w) for w in t["wanted"]], "files": [{"name": r, "length": ln, "bytesCompleted": t["done"][i]} for i, (r, ln) in enumerate(t["files"])],
            "priorities": list(t.get("prio") or [0] * len(t["files"])),
            "fileStats": [{"bytesCompleted": t["done"][i], "wanted": bool(t["wanted"][i]), "priority": (t.get("prio") or [0] * len(t["files"]))[i]} for i in range(len(t["files"]))],
            "uploadedEver": 5000, "downloadedEver": have, "addedDate": int(t["added"]), "queuePosition": t["id"], "recheckProgress": 0.5 if t.get("checkUntil") else 0}
def pick(s, ids):
    if ids is None:
        return list(s["torrents"].values())
    ids = ids if isinstance(ids, list) else [ids]
    return [t for t in s["torrents"].values() if t["id"] in ids or t["hash"] in ids]
def files_set(t, a):
    n = len(t["files"])
    if "files-wanted" in a:
        for i in (a["files-wanted"] or range(n)):
            t["wanted"][i] = True
    if "files-unwanted" in a:
        for i in (a["files-unwanted"] or range(n)):
            t["wanted"][i] = False
    for level, v in (("priority-high", 1), ("priority-normal", 0), ("priority-low", -1)):
        if level in a:
            t["prio"] = t.get("prio") or [0] * n
            for i in (a[level] or range(n)):
                t["prio"][i] = v
    if t["status"] == 6 and not complete(t):
        t["status"] = 4
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        if self.headers.get("X-Transmission-Session-Id") != "sid":
            self.send_response(409); self.send_header("X-Transmission-Session-Id", "sid"); self.send_header("Content-Length", "0"); self.end_headers(); return
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        m, a = req.get("method"), req.get("arguments") or {}
        res = {}
        with lock:
            s = load()
            advance(s)
            if m == "session-get":
                res = {"version": "fake", "who": who, **s.get("session", {})}
            elif m == "session-set":
                s.setdefault("session", {}).update(a)
            elif m == "session-stats":
                res = {"torrentCount": len(s["torrents"]), "downloadSpeed": 0, "uploadSpeed": 0, "who": who}
            elif m == "torrent-get":
                got = [view(t) for t in pick(s, a.get("ids"))]
                fields = a.get("fields")
                res = {"torrents": [{k: v for k, v in g.items() if not fields or k in fields} for g in got]}
            elif m == "torrent-add":
                if a.get("metainfo"):
                    raw = base64.b64decode(a["metainfo"])
                    h, name, files, pl = parse(raw)
                    meta = True
                else:
                    q = urllib.parse.parse_qs(urllib.parse.urlsplit(a["filename"]).query)
                    h, name, files, meta, raw = q["xt"][0][9:].lower(), (q.get("dn") or ["magnet"])[0], [], False, None
                if h in s["torrents"]:
                    t = s["torrents"][h]
                    res = {"torrent-duplicate": {"id": t["id"], "name": t["name"], "hashString": h}}
                else:
                    if raw:
                        open(os.path.join(config, "torrents", h + ".torrent"), "wb").write(raw)
                    paused = bool(a.get("paused"))
                    t = {"id": s["next"], "hash": h, "name": name, "files": files, "meta": meta, "wanted": [True] * len(files), "done": [0] * len(files),
                         "dir": a.get("download-dir") or config, "paused": paused, "status": 0 if paused else 4, "added": time.time(), "at": time.time(),
                         "pl": pl if meta else 0}
                    files_set(t, a)
                    s["next"] += 1
                    s["torrents"][h] = t
                    res = {"torrent-added": {"id": t["id"], "name": name, "hashString": h}}
            elif m == "torrent-set":
                for t in pick(s, a.get("ids")):
                    files_set(t, a)
            elif m in ("torrent-start", "torrent-stop"):
                for t in pick(s, a.get("ids")):
                    t["paused"] = m == "torrent-stop"
                    if not t.get("checkUntil"):
                        t["status"] = 0 if t["paused"] else (6 if t["meta"] and complete(t) else 4)
            elif m == "torrent-verify":
                for t in pick(s, a.get("ids")):
                    for i, (rel, ln) in enumerate(t["files"]):
                        try:
                            t["done"][i] = verified(t, rel, ln)
                        except OSError:
                            t["done"][i] = 0
                    t["status"] = 2
                    t["checkUntil"] = time.time() + 1
            elif m == "torrent-remove":
                for t in pick(s, a.get("ids")):
                    if a.get("delete-local-data"):
                        for rel, _ in t["files"]:
                            for p in (local(t, rel), local(t, rel) + ".part"):
                                if os.path.exists(p):
                                    os.remove(p)
                    del s["torrents"][t["hash"]]
            save(s)
        body = json.dumps({"result": "success", "arguments": res}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
'''

# The stand-in pieces.py: the pieces from FIRST up to END (only those STATE/want.txt lists, where it lists any; read
# again as it changes, its "ver N" said back, as pieces.py's) "downloaded" from the swarm, a few at a time (the highest
# priority first, as STATE/prio.txt says, read again as it changes: 0 not downloaded), into the files where the torrent
# puts them; then it seeds them until it's stopped. Its status says which pieces it has ("bits"), its pieces' bytes
# and those left ("wantBytes", "left"). Slow where the swarm has slow-<hash> (a piece each time round), or
# slow-<hash>-<computer> (so many bytes a second, as it says: that computer's alone, as the stand-in Transmission's).
FAKE_PIECES = BDECODE + r'''
import base64, json, os, sys, time
args = sys.argv[1:]
if "--port" in args:
    i = args.index("--port"); del args[i:i + 2]
tfile, folder, first, end, state = args[0], args[1], int(args[2]), int(args[3]), args[4]
raw = open(tfile, "rb").read()
h, name, files, pl = parse(raw)
swarm = os.environ["HT_TEST_SWARM"]
total = sum(ln for _, ln in files)
n = (total + pl - 1) // pl
def want():
    try:
        lines = [l.split() for l in open(os.path.join(state, "want.txt")).read().split("\n")]
    except OSError:
        return list(range(first, end)), 0
    ver = next((int(b[1]) for b in lines if len(b) == 2 and b[0] == "ver"), 0)
    listed = sorted({k for b in lines if len(b) == 2 and b[0] != "ver" for k in range(max(int(b[0]), 0), min(int(b[1]), n))})
    return (listed or list(range(first, end))), ver
part, ver = want()
me = os.environ.get("HT_CLUSTER_SIM_NAME") or ""
def levels():
    out = {}
    try:
        for l in open(os.path.join(state, "prio.txt")).read().split("\n"):
            b = l.split()
            if len(b) == 3:
                for k in range(int(b[0]), int(b[1])):
                    out[k] = int(b[2])
    except OSError:
        pass
    return out
def control():
    try:
        return json.load(open(os.path.join(state, "control.json")))
    except Exception:
        return {}
got = set()
def status(chosen, down):
    bits = bytearray((n + 7) // 8)
    for k in got:
        bits[k >> 3] |= 0x80 >> (k & 7)
    have = len([k for k in chosen if k in got])
    size = lambda k: min((k + 1) * pl, total) - k * pl
    left = sum(size(k) for k in chosen if k not in got)
    json.dump({"have": have, "of": len(chosen), "done": bool(chosen) and have == len(chosen), "down": down, "up": 0, "peers": 2, "error": "",
               "upEver": 100 * len(got),  # (100 bytes sent for each piece it has got)
               "left": left, "wantBytes": sum(size(k) for k in chosen), "ver": ver, "busy": [],
               "bits": base64.b64encode(bytes(bits)).decode()}, open(os.path.join(state, "status.json.new"), "w"))
    os.replace(os.path.join(state, "status.json.new"), os.path.join(state, "status.json"))
def put(lo, hi):
    pos = 0
    for rel, ln in files:
        s, e = max(lo, pos), min(hi, pos + ln)
        if s < e:
            path = os.path.join(folder, *rel.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(os.path.join(swarm, h, *rel.split("/")), "rb") as f:
                f.seek(s - pos); data = f.read(e - s)
            with open(path, "r+b" if os.path.exists(path) else "wb") as f:
                f.seek(s - pos); f.write(data)
        pos += ln
last = 0.0
while not control().get("stop"):
    part, ver = want()
    mine = os.path.join(swarm, "slow-%s-%s" % (h, me))
    every = pl / float(open(mine).read().strip() or 50000) if os.path.exists(mine) else 0
    step = 1 if every or os.path.exists(os.path.join(swarm, "slow-" + h)) else max(1, len(part) // 4)
    down = pl / every if every else pl / 0.6 if step == 1 else 500000
    lv = levels()
    chosen = [k for k in part if lv.get(k, 4) > 0]
    if not control().get("paused") and time.time() - last >= every:
        last = time.time()
        for k in sorted((k for k in chosen if k not in got), key=lambda k: (-lv.get(k, 4), k))[:step]:
            put(k * pl, min((k + 1) * pl, total))
            got.add(k)
    status(chosen, down)
    time.sleep(0.6)
'''

FAKE_HELPER = r'''
import json, os, subprocess, sys, time
job, words = sys.argv[1], sys.argv[2:]
state = os.environ["HT_CLUSTER_STATE"]
with open(os.environ["HT_TEST_HELPER_LOG"], "a") as f:
    f.write("%s %s %s\n" % (os.environ.get("HT_CLUSTER_SIM_NAME"), job, " ".join(words)))
def stop(marker):
    if os.path.exists(marker):
        try: os.kill(int(open(marker).read()), 9)
        except OSError: pass
        os.remove(marker)
def launch(marker, port, config, who):
    stop(marker)
    os.makedirs(config, exist_ok=True)
    p = subprocess.Popen([sys.executable, os.environ["HT_TEST_FAKE_TR"], port, config, who, os.environ["HT_TEST_SWARM"]],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(0.7)
    open(marker, "w").write(str(p.pid))
if job == "transmission-start":
    launch(os.path.join(state, "tr-running"), os.environ["HT_CLUSTER_TR_PORT"], os.environ["HT_CLUSTER_TR_CONFIG"], os.environ["HT_CLUSTER_SIM_NAME"])
    print(json.dumps({"ok": True, "started": words[0]}))
elif job == "transmission-stop":
    stop(os.path.join(state, "tr-running"))
    print(json.dumps({"ok": True}))
elif job == "own-transmission-start":
    s = json.load(open(os.path.join(os.environ["HT_CLUSTER_OWN_TR_CONFIG"], "settings.json")))
    launch(os.path.join(state, "own-tr-running"), str(s["rpc-port"]), os.environ["HT_CLUSTER_OWN_TR_CONFIG"], os.environ["HT_CLUSTER_SIM_NAME"] + "-own")
    print(json.dumps({"ok": True, "started": True}))
elif job == "own-transmission-stop":
    stop(os.path.join(state, "own-tr-running"))
    print(json.dumps({"ok": True}))
elif job == "nfs-share":
    print(json.dumps({"ok": True, "shared": sorted(set(words))}))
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


def ask(port, method, path, body=None, data=None):
    h = {"X-HT-Cluster": "1", "Host": "127.0.0.1:%d" % port}
    payload = None
    if body is not None:
        payload = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    elif data is not None:
        payload = data
        h["Content-Type"] = "application/octet-stream"
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=payload, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")
    except OSError as e:
        return None, {"error": str(e)}


def dl(port, action, args=None):
    return ask(port, "POST", "/api/action", {"module": "downloads", "action": action, "args": args or {}})


def module_status(port, name):
    code, d = ask(port, "GET", "/api/node")
    return next((m for m in (d or {}).get("modules", []) if m["name"] == name), {}).get("status") or {} if code == 200 else {}


def tr_ask(port, method, args=None):
    url = "http://127.0.0.1:%d/transmission/rpc" % port
    body = json.dumps({"method": method, "arguments": args or {}}).encode()
    sid = ""
    for _ in range(2):
        req = urllib.request.Request(url, body, {"Content-Type": "application/json", "X-Transmission-Session-Id": sid})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return json.loads(r.read())["arguments"]
        except urllib.error.HTTPError as e:
            if e.code != 409:
                return None
            sid = e.headers.get("X-Transmission-Session-Id", "")
        except OSError:
            return None
    return None


def wait_for(fn, seconds=60, every=0.5):
    until = time.time() + seconds
    while time.time() < until:
        try:
            v = fn()
            if v:
                return v
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            pass
        time.sleep(every)
    return None


def magnet_not_finished():
    """(in this process, the module itself) A magnet link downloading on another computer, its list of files not come
    yet: the home doesn't take it as all here (it did, each tick: finish failed on it, and Remove said "It's being
    handed to pi just now", 2026-12-13)."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, _):
            return self.mem

        def event(self, *a, **k):
            pass

    node, failed, began = Node(), [], []
    e = {"id": "d0123456789", "hash": "c" * 40, "name": "Far Film", "magnet": "magnet:?xt=urn:btih:" + "c" * 40, "meta": False, "folder": HERE,
         "after": "home", "where": "pie", "split": None, "state": "downloading", "error": None, "created": time.time(), "paused": False,
         "parts": [{"device": "pie", "files": None, "state": "downloading", "copied": [0, 0], "copiedBytes": 0}]}
    D.book(node)["list"].append(e)
    hook, finish = threading.excepthook, D.finish
    threading.excepthook = lambda a: failed.append("%s: %s" % (a.exc_type.__name__, a.exc_value))
    D.finish = lambda *a: (began.append(1), finish(*a))
    try:
        for _ in range(3):
            D.home_tick(node)
            time.sleep(0.2)
    finally:
        threading.excepthook, D.finish = hook, finish
        sys.path.pop(0)
    check("A magnet link on another computer, its list of files not come yet: not taken as all here (nor its finishing failing each time)",
          not began and not failed and e["state"] == "downloading", (began, failed, e["state"]))


def old_book_upgraded():
    """(in this process, the module itself) A list kept from before 2026-12-14 (each part copied whole in one turn, where
    it had got to as [range, at] over the ranges it had then): read as the pieces pi has; "copying" as downloaded."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    old = lambda name, state, copied: {"id": "d%010d" % len(name), "hash": "e" * 40, "name": name, "folder": HERE, "after": "home", "split": "files",
                                       "state": "downloading", "created": time.time(), "paused": False, "files": [["Old/a", 250], ["Old/b", 250]],
                                       "pieceLength": 100, "pieces": 5, "size": 500, "pads": [],
                                       "parts": [{"device": "pie", "files": [0, 1], "state": state, "copied": copied, "copiedBytes": 370,
                                                  "ranges": [[0, 0, 250], [1, 0, 250]]}]}
    a, b, c = old("Partway", "copying", [1, 120]), old("Copied", "copied", [2, 0]), old("Downloading", "downloading", [0, 0])

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem({"list": [a, b, c], "drops": []})

        def memory(self, _):
            return self.mem

        def event(self, *x, **k):
            pass

    node = Node()
    try:
        D.book(node)
        got = lambda e: list(D.mask_pieces(D.got_of(e, e["parts"][0]), 5))
        pa = a["parts"][0]
    finally:
        sys.path.pop(0)
    # (Partway had got to 120 bytes into Old/b: bytes 0-370, pieces 0-2 whole)
    check("A list kept from before (each part copied whole, in one turn): what each had copied read as the pieces pi has",
          node.mem.get("copyV") == D.COPY_V and pa["state"] == "downloaded" and got(a) == [0, 1, 2] and pa["copied"] == [0, 0] and "ranges" not in pa
          and got(b) == [0, 1, 2, 3, 4] and b["parts"][0]["state"] == "copied" and got(c) == [], (a, b, c))


def turns_in_a_cycle():
    """(in this process, the module itself) Turns to copy to the home go round every part waiting, of any download: the
    one whose last turn was longest ago first (the user's choice, 2026-12-14: "One at a time": "Each computer sends what
    it has finished since its last turn, then the next one goes"), not one download's parts till it's all copied."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, _):
            return self.mem

        def event(self, *a, **k):
            pass

    node, t0, order = Node(), time.time(), []
    part = lambda device, i: {"device": device, "files": [i], "state": "downloaded", "copied": [0, 0], "copiedBytes": 0}
    a = {"id": "d1111111111", "hash": "a" * 40, "name": "First", "folder": HERE, "after": "home", "split": "files", "state": "downloading",
         "created": t0 - 60, "paused": False, "files": [["First/a1", 300], ["First/a2", 300]], "pieceLength": 100, "pieces": 6, "size": 600,
         "pads": [], "parts": [part("pie", 0), part("rhubarb", 1)]}
    b = {"id": "d2222222222", "hash": "b" * 40, "name": "Second", "folder": HERE, "after": "home", "split": "files", "state": "downloading",
         "created": t0 - 30, "paused": False, "files": [["Second/b1", 300]], "pieceLength": 100, "pieces": 3, "size": 300,
         "pads": [], "parts": [part("pie", 0)]}
    mem = D.book(node)
    mem["list"] += [a, b]
    keep = D.TURN_BYTES, D.nudge, dict(D._beats), dict(D._turn)
    D.TURN_BYTES, D.nudge = 100, lambda *x: None  # (a piece a turn)
    try:
        for k in range(6):
            now = t0 + k
            for n in ("pie", "rhubarb"):
                D._beats[n] = {"at": now, "free": True, "ready": True, "copyV": D.COPY_V}
            D.grant(node, mem, now)
            h = D._turn["holder"]
            if not h:
                break
            e = a if h[0] == a["id"] else b
            p = e["parts"][h[1]]
            order.append((e["name"], p["device"]))
            got = D.got_of(e, p)
            for q, _ in p["batch"]["ends"]:  # (its turn over: its piece here)
                got |= D.bit(q, e["pieces"])
            D.set_got(e, p, got)
            p["batch"] = None
            D._turn.update(holder=None, told=None)
    finally:
        D.TURN_BYTES, D.nudge = keep[0], keep[1]
        D._beats.clear()
        D._beats.update(keep[2])
        D._turn.update(keep[3])
        mem["list"] = [x for x in mem["list"] if x not in (a, b)]
        sys.path.pop(0)
    check("Turns to copy go round every part waiting, of any download (the longest since its last turn first)",
          order[:3] == [("First", "pie"), ("First", "rhubarb"), ("Second", "pie")] and order[3:6] == order[:3], order)


def shares_and_parts():
    """(in this process, the module itself) A split's shares (the user, 2026-12-14: "have a checkbox to allow downloads on
    low storage" -> "Both"): as much each; one allowed low storage that hasn't room for that much takes what it has room
    for, the others the rest; one not allowed, short of room, left out; none with room for the rest: it doesn't fit.
    Then its pieces, or its files, shared out so."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D
    big = 10 ** 10
    try:
        s1, short1 = D.shares_for(3000000, [("pi", big, False), ("pie", 400000, True), ("rhubarb", big, False)])
        s2, short2 = D.shares_for(3000000, [("pi", big, False), ("pie", 400000, False), ("rhubarb", big, False)])
        s3, _ = D.shares_for(3000000, [("pi", big, False), ("pie", big, False), ("rhubarb", big, False)])
        s4, _ = D.shares_for(3000000, [("pi", 500000, True), ("pie", 400000, True)])
        s5, _ = D.shares_for(6000000, [("c%d" % k, big, False) for k in range(6)])  # (no limit to how many: the user, "there shouldnt be a limit")
        e = {"files": [["F/a", 1000000], ["F/b", 900000], ["F/c", 600000], ["F/d", 400000], ["F/e", 100000]], "pads": [], "pieces": 46,
             "pieceLength": 65536, "size": 3000000}
        names, caps = ["pi", "pie", "rhubarb"], {"pi": big, "pie": 400000, "rhubarb": big}
        by_pieces = [(p["device"], p["pieces"]) for p in D.split_parts(e, names, "pieces", s1, caps)]
        by_files = [(p["device"], p["files"]) for p in D.split_parts(e, names, "files", s1, caps)]
        even = [(p["device"], p["pieces"]) for p in D.split_parts(e, names, "pieces", s3, None)]
    finally:
        sys.path.pop(0)
    check("Shares: as much each; one allowed low storage short of room takes what fits (the others the rest); one not allowed, left out; too little room: it doesn't fit",
          s1 == {"pi": 1300000, "pie": 400000, "rhubarb": 1300000} and not short1 and s2 == {"pi": 1500000, "rhubarb": 1500000} and "of room" in short2.get("pie", "")
          and s3 == {"pi": 1000000, "pie": 1000000, "rhubarb": 1000000} and s4.get("?") == 2100000 and len(s5) == 6 and set(s5.values()) == {1000000},
          (s1, short1, s2, short2, s3, s4, s5))
    check("...its pieces (pie 6 of 64 KB: what fits in 400 KB) or its files (the biggest first, to the one furthest short of its share, with room) shared so",
          by_pieces == [("pi", [0, 20]), ("pie", [20, 26]), ("rhubarb", [26, 46])] and by_files == [("pi", [0, 4]), ("pie", [3]), ("rhubarb", [1, 2])]
          and even == [("pi", [0, 16]), ("pie", [16, 32]), ("rhubarb", [32, 46])], (by_pieces, by_files, even))


def pause_copy_turns():
    """(in this process, the module itself) Paused, a download's computers stop copying it to the home too, unless it
    was paused to go on copying (the user, 2026-12-14: "when you hit pause have an option to keep copying from the split
    computers"); a turn going on when it's paused so ends."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, _):
            return self.mem

        def event(self, *a, **k):
            pass

    node, t0 = Node(), time.time()
    e = {"id": "d4444444444", "hash": "4" * 40, "name": "Paused One", "folder": HERE, "after": "home", "split": None, "state": "downloading",
         "created": t0, "paused": True, "files": [["P/a", 300]], "pieceLength": 100, "pieces": 3, "size": 300, "pads": [],
         "parts": [{"device": "pie", "files": None, "state": "downloaded", "copied": [0, 0], "copiedBytes": 0}]}
    mem = D.book(node)
    mem["list"].append(e)
    keep = D.nudge, dict(D._beats), dict(D._turn)
    D.nudge = lambda *x: None
    out = []
    try:
        D._beats["pie"] = {"at": t0, "free": True, "ready": True, "copyV": D.COPY_V}
        D.grant(node, mem, t0)
        out.append(D._turn["holder"])
        e["pauseCopy"] = True
        D.grant(node, mem, t0)
        out.append(D._turn["holder"])
        e["pauseCopy"] = False  # (paused again, its copying too: the turn going on ends)
        D.grant(node, mem, t0)
        out.append(D._turn["holder"])
    finally:
        D.nudge = keep[0]
        D._beats.clear()
        D._beats.update(keep[1])
        D._turn.update(keep[2])
        mem["list"] = [x for x in mem["list"] if x is not e]
        sys.path.pop(0)
    check("Paused: no turn to copy; paused to go on copying: its turn comes; paused again, its copying too: the turn ends",
          out == [None, [e["id"], 0], None], out)



def presets_and_pacing():
    """(in this process, the module itself) The user, 2026-12-16: copies to pi warm up over a minute ("1 minute"); turns
    of 5 minutes where another is waiting, 10 s between ("5 minute turns, 10 second pause"); copying held while
    Jellyfin plays ("Hold cluster work during play": pi's turtle on); downloads on other computers, split or not (the
    user, 2026-12-17: "Yes add them to the shared limits too"), within pi's Transmission's presets as one shared total
    ("One shared total": its queues, "How many seed at once", speeds, the turtle's, peers, uTP);
    "Ask for more peers" for downloads on other computers; a download on one other computer split ("Transmission
    torrents downloading on another computer still have the option to split")."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, _):
            return self.mem

        def event(self, *a, **k):
            pass

    node, now, inf = Node(), time.time(), float("inf")
    # Warm-up: 256 KB/s at first, twice that each quarter of WARM_S, full speed after
    r0, r1 = D.warm_rate(0), D.warm_rate(D.WARM_S / 4)
    warm = (r0 == D.WARM_START and abs(r1 / r0 - 2) < 0.01 and D.warm_rate(D.WARM_S) is None and D.warm_bytes(D.WARM_S) == inf
            and 0 < D.warm_bytes(D.WARM_S / 4) < D.warm_bytes(D.WARM_S / 2) and D.warm_chunk(0) == 128 << 10 and D.warm_chunk(D.WARM_S) == D.PIECE)
    # A speed limit shared out: one using little keeps what it uses, the rest share what's left; never below the floor
    s1 = D.share_out(1000000, 200000, [("a", 100000), ("b", inf), ("c", inf)])
    s2 = D.share_out(None, 0, [("a", 5)])
    s3 = D.share_out(50000, 60000, [("a", inf), ("b", inf)])
    check("Copies warm up (256 KB/s, twice that every 15 s, full after a minute); a speed limit shared out as each would use it, none below the floor",
          warm and s1 == {"a": 100000, "b": 350000, "c": 350000} and s2 == {"a": None} and s3 == {"a": 1000, "b": 1000}, (r0, r1, s1, s2, s3))
    # (2026-12-17: "why can't copies to pi go above 1.8mb?" -> "yes go ahead"; "set max copy to pi speed with a dropdown
    # menu") Once warm, pieces of about CHUNK_S seconds' worth (1 to 8 MB), no more than a second's worth of the home's
    # Copies at most, which a turn keeps to
    sizes = (D.chunk_size(0, {"speed": 50 << 20}), D.chunk_size(D.WARM_S, {"speed": 3 << 20}), D.chunk_size(D.WARM_S, {"speed": 100 << 10}),
             D.chunk_size(D.WARM_S, {"speed": None}), D.chunk_size(D.WARM_S, {"speed": 3 << 20, "cap": 256 << 10}))
    caps = (D.cap_of({"cap": 1 << 20}), D.cap_of({"cap": None}), D.cap_of({}), D.cap_of({"cap": True}), D.cap_of(None))
    pace, t0 = {"cap": 1 << 20, "free": 0.0}, time.time()
    for _ in range(3):
        D.cap_wait(pace, 256 << 10, time.time())
    took = time.time() - t0
    check("Copies once warm: pieces of about 5 s' worth (1 to 8 MB), at most a second's worth of the home's most a second, kept to it",
          sizes == (D.warm_chunk(0), D.MAX_PIECE, D.MIN_CHUNK, D.MIN_CHUNK, 256 << 10) and caps == (1 << 20, None, None, None, None)
          and 0.7 <= took <= 1.3, (sizes, caps, took))
    was = D.is_home
    D.is_home = lambda n: True
    try:
        said = [D.act_copy_cap(node, {"bps": 512 << 10})]
        kept = (D._home_cap["bps"], D.book(node).get("copyCap"))
        said += [D.act_copy_cap(node, {"bps": 3 << 20}), D.act_copy_cap(node, {"bps": "fast"}), D.act_copy_cap(node, {"bps": None})]
        after = (D._home_cap["bps"], D.book(node).get("copyCap"))
    finally:
        D.is_home = was
    check("Copies to pi at most: one of the speeds offered kept (and said), any other refused, no limit again",
          [a.get("ok") for a in said] == [True, False, False, True] and kept == (512 << 10, 512 << 10) and after == (None, None)
          and said[0].get("message") == "Copies to pi: at most 512 KB a second." and said[3].get("message") == "Copies to pi: no limit.", (said, kept, after))

    split = lambda did, created, devices: {
        "id": did, "hash": did[1:].ljust(40, "0")[:40], "name": did, "folder": HERE, "after": "home", "split": "pieces", "state": "downloading",
        "created": created, "paused": False, "files": [[did + "/a", 1000]], "pieceLength": 100, "pieces": 10, "size": 1000, "pads": [],
        "parts": [{"device": d, "pieces": [k * 5, k * 5 + 5], "state": "downloading", "copied": [0, 0], "copiedBytes": 0} for k, d in enumerate(devices)]}
    one = {"id": "d5555555555", "hash": "5" * 40, "name": "On pie", "folder": HERE, "after": "home", "split": None, "state": "downloading",
           "created": now - 45, "paused": False, "files": [["One/a", 1000]], "pieceLength": 100, "pieces": 10, "size": 1000, "pads": [],
           "parts": [{"device": "pie", "files": None, "state": "downloading", "copied": [0, 0], "copiedBytes": 0}]}
    first, second = split("d6666666666", now - 60, ["pie", "rhubarb"]), split("d7777777777", now - 30, ["pie", "rhubarb"])
    mem = D.book(node)
    mem["list"] += [first, second, one]
    names = ("_presets", "_limits", "_limits_were", "_queued", "_asks", "_seen", "_reports", "_beats", "_turn")
    keep = {n: dict(getattr(D, n)) for n in names}
    keep_fns = D.nudge, D.split_between
    D.nudge = lambda *x: None
    out = {}
    try:
        for n in ("pie", "rhubarb"):
            D._beats[n] = {"at": now, "free": True, "ready": True, "copyV": D.COPY_V, "pieces": True, "sets": True}
        # pi's Transmission: the turtle on (50 KB/s each way), 3 download at once (it has 1 going), 50 peers (10 in use), 20 a torrent, uTP on
        D._presets.update(at=now, ok=True, turtle=True, down=50000, up=50000, peers=50, perTorrent=20, dlQueue=3, seedQueue=10, utp=True,
                          useDown=0, useUp=0, usePeers=10, downloading=1, seeding=3)
        D.plan_presets(node, mem, now)
        out["limits"] = {k: dict(v) for k, v in D._limits.items()}
        out["queued"] = dict(D._queued)
        want = {(w["id"], w["part"]): w for w in D.wants_for(node, mem, "pie", {})}
        out["want"] = {k: (w.get("limits"), w["paused"]) for k, w in want.items()}
        out["held"] = D.held(node)
        D._turn.update(holder=[first["id"], 0], since=now - 1, beat=now, told=None, rest=0)
        out["cutHeld"] = D.cut_turn(node, mem, [first["id"], 0], now)
        # The turtle off: a turn goes on past TURN_S only while no other computer has pieces waiting
        D._presets.update(turtle=False, down=None, up=None)
        D._turn.update(since=now - D.TURN_S - 1, othersFor=None)
        out["cutAlone"] = D.cut_turn(node, mem, [first["id"], 0], now)
        first["parts"][1]["batch"] = {"k": 1}
        D._turn.update(othersFor=None)
        out["cutOther"] = D.cut_turn(node, mem, [first["id"], 0], now)
        first["parts"][1]["batch"] = None
        D._turn.update(holder=None, since=now)
        D.end_turn(node, now)
        out["rest"] = D._turn["rest"] - now
        # Ask for more peers: every download on other computers, each of its computers once
        out["asked"] = D.ask_peers(node)
        out["announce"] = {w["id"]: w.get("announce") for w in D.wants_for(node, mem, "rhubarb", {})}
        # A computer's words about its Transmission's copy and its part by pieces of one download, told apart
        reps = {(one["hash"], False): {"pct": 0.5}, (one["hash"], True): {"pct": 0.25}}
        out["reps"] = (D.rep_of(reps, one, one["parts"][0]), D.rep_of(reps, one, {"pieces": [0, 5]}))
        # A download on one other computer split: pie has pieces 0-3, the other 6 shared out; pie's copy stopped, what it has copied
        D._seen[(one["id"], 0)] = (None, bytes([0xF0, 0x00]))
        out["could"] = D.can_split_more(one)
        D.split_between = lambda node, size, whole, pieces=False, sets=False, only=None: (["pi", "rhubarb"], {}, {"pi": size / 2, "rhubarb": size / 2}, {})
        out["split"] = D.split_other(node, {"id": one["id"]})
    finally:
        D.nudge, D.split_between = keep_fns
        for n in names:
            getattr(D, n).clear()
            getattr(D, n).update(keep[n])
        mem["list"] = [x for x in mem["list"] if x not in (first, second, one)]
        sys.path.pop(0)
    k1, k2, k3 = (first["id"], 0), (first["id"], 1), (one["id"], 0)
    check("Downloads on other computers within pi's presets, one shared total, split or not: the first two added run, the next waits its place (3 at once, "
          "1 of pi's own); the turtle's speeds shared between their three parts, a torrent's peers between its computers; uTP as pi has it",
          out["limits"] == {k1: {"down": 16666, "up": 16666, "peers": 10, "utp": True}, k2: {"down": 16666, "up": 16666, "peers": 10, "utp": True},
                            k3: {"down": 16666, "up": 16666, "peers": 20, "utp": True}}
          and out["queued"] == {second["id"]: "download"} and out["want"].get(k1) == (out["limits"][k1], False)
          and out["want"].get((second["id"], 0)) == (None, True) and out["want"].get(k3) == (out["limits"][k3], False), out)
    check("Copying to pi held while its turtle's on (Jellyfin playing); a turn goes on past 5 minutes only with nobody waiting; then 10 s before the next",
          out["held"] != "" and out["cutHeld"] == out["held"] and out["cutAlone"] == "" and out["cutOther"] == "another computer's turn"
          and abs(out["rest"] - D.TURN_GAP_S) < 0.01, out)
    check("Ask for more peers reaches every download on other computers (each computer told once); a computer's two kinds of word about one download told apart",
          out["asked"] == 3 and all(out["announce"].get(x["id"]) for x in (first, second)) and out["reps"] == ({"pct": 0.5}, {"pct": 0.25}), out)
    p0 = one["parts"][0]
    check("A download on one other computer split: its computer stops its copy and copies the pieces it has; the 6 it hadn't got shared out by pieces",
          out["could"] and out["split"].get("ok") and one["split"] == "pieces" and p0["state"] == "downloaded" and p0.get("stopped") and p0["ranges"] == [[0, 0, 400]]
          and [(p["device"], p["pieces"], p["want"]) for p in one["parts"][1:]] == [("pi", [4, 7], [[4, 7]]), ("rhubarb", [7, 10], [[7, 10]])]
          and not D.can_split_more(one), (out, one["parts"]))

def regot_shared_pieces():
    """(in this process, the module itself) A part given another file as it runs (taken over from a slow one, or
    downloaded after all): a piece it shares with one of its own files was copied with only that file's bytes, so it's
    copied again, all of the part's share of it (Slow Season's taken-over file came without its last piece's bytes,
    2026-12-14); its other pieces stay copied."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D
    try:
        # (files of 250, 150, 200 bytes in pieces of 100: piece 2 has both the first's and the second's bytes)
        e = {"id": "d5555555555", "hash": "5" * 40, "files": [["S/a", 250], ["S/b", 150], ["S/c", 200]], "pieceLength": 100, "pieces": 6, "size": 600}
        p = {"device": "pi", "files": [0], "state": "downloaded"}
        D.set_got(e, p, D.runs_mask([[0, 3]], 6))  # (its own file's pieces, 0-2, all copied)
        D.regot(e, p, [1])  # (it takes the second over)
        after = sorted(D.mask_pieces(D.got_of(e, p), 6))
        q = {"device": "pie", "files": [2], "state": "downloading"}
        D.regot(e, q, [1])  # (nothing copied yet: nothing to take back)
    finally:
        sys.path.pop(0)
    check("A part given another file as it runs: the piece it shares with its own copied again; the rest stay copied",
          after == [0, 1] and "got" not in q, (after, q))


def hand_back_after_restart():
    """(in this process, the module itself) Its pieces copied into the files the cluster's Transmission keeps, it was told
    to check them; then it started again (pi lost power, say) before it had: what it has is as before its check (one read
    7% and its parts were deleted, 2026-12-14). Told to check them again; its parts deleted only once it has."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, _):
            return self.mem

        def event(self, *a, **k):
            pass

    asked, up, pct = [], [10], [0.07]

    class TR:
        def ask_tr(self, node, method, args=None, timeout=10):
            asked.append(method)
            if method == "torrent-get":
                return {"torrents": [{"percentDone": pct[0], "status": 0, "recheckProgress": 0, "files": [{"bytesCompleted": int(300 * pct[0]), "length": 300}]}]}
            if method == "session-stats":
                return {"current-stats": {"secondsActive": up[0]}}
            return {}

    node, t0 = Node(), time.time()
    e = {"id": "d5555555555", "hash": "5" * 40, "name": "Twin", "folder": os.path.join(HERE, "no-such-folder"), "after": "home", "split": "pieces",
         "state": "checking", "created": t0, "paused": False, "files": [["Twin/a", 300]], "pieceLength": 100, "pieces": 3, "size": 300, "pads": [],
         "parts": [{"device": "pie", "pieces": [0, 3], "state": "copied", "copied": [0, 0], "copiedBytes": 300}],
         "tr": {"names": ["Twin/a"], "incomplete": None, "suffix": True, "wasRunning": True, "had": 0.0, "missing": 3}, "given": True, "givenAt": t0 - 100}
    mem = D.book(node)
    mem["list"].append(e)
    keep = D.apps_mod
    D.apps_mod = lambda n: TR()
    try:
        D.hand_back(node, mem, e)  # (its Transmission up 10 s, told 100 s ago: it started again since)
        first = (e.get("given"), e in mem["list"], [d for d in mem["drops"] if d["hash"] == e["hash"]])
        del asked[:]
        D.hand_back(node, mem, e)  # (told again)
        again = list(asked)
        up[0], pct[0] = 10 ** 6, 1.0
        e["givenAt"] -= 10  # (its check over)
        D.hand_back(node, mem, e)
        last = (e in mem["list"], [d["device"] for d in mem["drops"] if d["hash"] == e["hash"]])
    finally:
        D.apps_mod = keep
        mem["list"] = [x for x in mem["list"] if x is not e]
        mem["drops"] = [d for d in mem["drops"] if d["hash"] != e["hash"]]
        sys.path.pop(0)
    check("Its Transmission started again before it had checked what was copied into it: told to check again, its parts kept till then",
          first == (False, True, []) and "torrent-verify" in again and "torrent-start" in again and last == (False, ["pie"]), (first, again, last))


def keep_splitting():
    """(in this process, the module itself) A split stopped, then kept on with after all (the user, 2026-12-22: "First add
    the option to keep splitting after you select stop splitting"): each computer has all of its share to download again,
    what was copied stays copied; stopped again later, each copies what it has by then. One split as it was added is out
    of pi's Transmission again (its files left), who seeds it after as it was; one pi's Transmission began, or had before,
    or keeps in other files, stays there. Not once it's being handed back."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        name, simulate, state_dir = "pi", True, "."
        mem = Mem()

        def memory(self, module):
            return self.mem if module == "downloads" else {}

        def event(self, *a, **k):
            pass

        def setting(self, *a):
            return None

    asked, has, incomplete = [], {}, [None]  # (has: pi's Transmission's torrents: hash -> when added)

    class TR:
        def top_of(self, folder):
            return None

        def home_dir(self):
            return folder

        def ask_tr(self, node, method, args=None, timeout=10):
            h = (args.get("ids") or [None])[0]
            asked.append((method, h, args.get("delete-local-data")))
            if method == "torrent-add":
                h = args["metainfo"]  # (meta_b64 below: its hash)
                if h in has:
                    return {"torrent-duplicate": {"hashString": h}}
                has[h] = time.time()
                return {"torrent-added": {"hashString": h}}
            if method == "torrent-get":
                return {"torrents": [{"hashString": h, "addedDate": int(has[h]), "status": 0, "wanted": [True],
                                      "files": [{"name": "Film/a", "length": 1000}]}] if h in has else []}
            if method == "session-get":
                return {"incomplete-dir": incomplete[0], "incomplete-dir-enabled": bool(incomplete[0]), "rename-partial-files": True}
            if method == "torrent-remove":
                has.pop(h, None)
            return {}

    node, now = Node(), time.time()
    folder = tempfile.mkdtemp(prefix="ht-keep-test-")
    mem = D.book(node)

    def add(n, tr=None, after="home"):  # (10 pieces of 100 bytes: pie's 2 to 5, rhubarb's 6 to 9; pi's Transmission has 0 and 1 of one it began)
        e = {"id": "d%010d" % n, "hash": str(n) * 40, "name": "Film %d" % n, "folder": folder, "after": after, "split": "pieces", "state": "downloading", "created": now,
             "paused": False, "files": [["Film/a", 1000]], "pieceLength": 100, "pieces": 10, "size": 1000, "pads": [],
             "parts": [{"device": d, "pieces": [a, b], "want": [[a, b]], "state": "downloading", "copied": [0, 0], "copiedBytes": 0} for d, a, b in (("pie", 2, 6), ("rhubarb", 6, 10))]}
        if tr:
            e["tr"] = tr
        mem["list"].append(e)
        return e

    def word(e, device, pieces, left):  # (a computer's word: the pieces it has of its part; twice, as every few seconds)
        bits = base64.b64encode(D.bits_of(sum(D.bit(k, 10) for k in pieces), 10)).decode()
        for _ in range(2):
            a = D.take_word(node, {"worker": device, "ready": True, "free": True, "pieces": True, "sets": True, "copyV": D.COPY_V, "torrents": [
                {"hash": e["hash"], "pieces": True, "bits": bits, "left": left, "meta": 1, "wantedOk": True, "size": 400, "pct": 1 - left / 400.0, "down": 0}]})
        return next((w for w in a["want"] if w["id"] == e["id"]), {})

    def stop(e):
        a = D.act_unsplit(node, {"id": e["id"]})
        if a.get("ok"):
            e["tr"]["unsplit"] -= 60  # (a while ago: the computers' words since then are of it stopped)
        return a

    def copy_all(e, idx):  # (what a part has to copy now, as copied)
        p = e["parts"][idx]
        D.set_got(e, p, D.got_of(e, p) | D.need_of(e, idx, p)[0])
        D.settle(node, e, idx, p)

    listed = lambda m: sorted(D.mask_pieces(m, 10))
    names = ("_presets", "_limits", "_limits_were", "_queued", "_asks", "_seen", "_reports", "_beats", "_turn", "_rates", "_needs")
    keep = {n: dict(getattr(D, n)) for n in names}
    fns = D.nudge, D.is_home, D.apps_mod, D.meta_b64
    D.nudge, D.is_home, D.apps_mod = lambda *x: None, lambda n: True, lambda n: TR()
    D.meta_b64 = lambda n, did: entry_hash[did]
    entry_hash, out = {}, {}
    try:
        D._turn.update(holder=None, rest=now + 3600)  # (no turns to copy given here: what's copied is set below)
        # One its Transmission began: pie stopped with 2 of its 4 pieces, both copied; rhubarb had all of its share
        e = add(1, {"names": ["Film/a"], "incomplete": None, "suffix": True, "wasRunning": True, "had": 0.2, "missing": 8, "left": 800, "want": 1000})
        has[e["hash"]] = now - 9999
        notyet = D.act_keep_split(node, {"id": e["id"]})
        stop(e)
        word(e, "rhubarb", [6, 7, 8, 9], 0)
        told = word(e, "pie", [2, 3], 200)
        p, q = e["parts"]
        out["stopped"] = (p["state"], p.get("ranges"), q["state"], q.get("ranges"), told.get("paused"), D.can_keep(e), D.act_list(node, {})["downloads"][-1]["canKeep"])
        copy_all(e, 0)
        out["copied"] = (p["state"], listed(D.got_of(e, p)))
        D._rates[(e["id"], 0)] = [5.0, now - 999]
        said = D.act_keep_split(node, {"id": e["id"]})
        out["kept"] = (p["state"], p.get("ranges"), q["state"], listed(D.need_of(e, 0, p)[0]), listed(D.got_of(e, p)), (e["id"], 0) in D._rates, "unsplit" in e["tr"], D.can_keep(e))
        told = word(e, "pie", [2, 3, 4], 100)
        out["on"] = (told.get("paused"), p["state"], listed(D.ready_of(e, 0, p, now)))  # (only the one it finished since)
        # ...stopped again: what it has by then (its need isn't the first stop's)
        stop(e)
        word(e, "pie", [2, 3, 4], 100)
        out["again"] = (p["state"], p.get("ranges"), listed(D.need_of(e, 0, p)[0] & ~D.got_of(e, p)))
        out["began"] = (said, notyet, [a for a in asked if a[0] == "torrent-remove"], e["hash"] in has)
        # One split as it was added, the computers to seed it after: out of pi's Transmission again, its files left
        del asked[:]
        f = add(2, after="keep")
        entry_hash[f["id"]] = f["hash"]
        stop(f)
        word(f, "pie", [2], 300)
        was = (f["after"], f["hash"] in has, f["parts"][0]["state"])
        a = D.act_keep_split(node, {"id": f["id"]})
        out["added"] = (was, a.get("ok"), "tr" in f, f["after"], f["hash"] in has, [x for x in asked if x[0] == "torrent-remove"], [x["state"] for x in f["parts"]])
        # ...one pi's Transmission had before too: left there, paused till its pieces are here
        g = add(3)
        entry_hash[g["id"]] = g["hash"]
        has[g["hash"]] = now - 9999
        stop(g)
        a = D.act_keep_split(node, {"id": g["id"]})
        out["before"] = (a.get("ok"), g.get("tr", {}).get("names"), "unsplit" in g.get("tr", {}), g["hash"] in has)
        # ...the stop refused halfway (pi's Transmission took it, then didn't answer), pressed again: taken out all the same
        k = add(8, after="keep")
        entry_hash[k["id"]] = k["hash"]

        class Slow(TR):
            def ask_tr(self, node, method, args=None, timeout=10):
                if method == "torrent-get":
                    raise OSError("timed out")
                return TR.ask_tr(self, node, method, args, timeout)
        D.apps_mod = lambda n: Slow()
        first = stop(k)
        D.apps_mod = lambda n: TR()
        half = (first.get("ok"), "tr" in k, k["hash"] in has)
        second = stop(k)
        a = D.act_keep_split(node, {"id": k["id"]})
        out["halfway"] = (half, second.get("ok"), a.get("ok"), "tr" in k, k["after"], k["hash"] in has)
        # ...one whose Transmission has a folder for unfinished files: its pieces go there, so it stays with it
        incomplete[0] = os.path.join(folder, "unfinished")
        i = add(4)
        entry_hash[i["id"]] = i["hash"]
        stop(i)
        a = D.act_keep_split(node, {"id": i["id"]})
        out["elsewhere"] = (a.get("ok"), "tr" in i, i["hash"] in has)
        incomplete[0] = None
        # ...stopped before this (nothing said of what the stop changed): by when pi's Transmission got it
        old = []
        for n, ago in ((5, 1), (6, 9999)):
            o = add(n)
            entry_hash[o["id"]] = o["hash"]
            stop(o)
            o["tr"].pop("was")
            has[o["hash"]] = o["tr"]["unsplit"] - ago
            a = D.act_keep_split(node, {"id": o["id"]})
            old.append((a.get("ok"), "tr" in o, o["hash"] in has, o["after"]))
        out["old"] = old
        # Being handed back, or its Transmission checking it: too late; its Transmission not answering: nothing changed
        stop(e)
        D._finishing.add(e["id"])
        late = [D.act_keep_split(node, {"id": e["id"]})]
        D._finishing.discard(e["id"])
        e["state"] = "checking"
        late.append(D.act_keep_split(node, {"id": e["id"]}))
        r = add(7)
        entry_hash[r["id"]] = r["hash"]
        stop(r)
        before = json.dumps(r, sort_keys=True)

        class Down(TR):
            def ask_tr(self, node, method, args=None, timeout=10):
                raise RuntimeError("not answering")
        D.apps_mod = lambda n: Down()
        late.append(D.act_keep_split(node, {"id": r["id"]}))
        out["late"] = ([x.get("ok") for x in late], "Split between computers" in late[0].get("error", ""), json.dumps(r, sort_keys=True) == before, r["id"] in D._finishing)
    finally:
        D.nudge, D.is_home, D.apps_mod, D.meta_b64 = fns
        for n in names:
            getattr(D, n).clear()
            getattr(D, n).update(keep[n])
        D._finishing.clear()
        mem["list"], mem["drops"] = [], []
        sys.path.pop(0)
        shutil.rmtree(folder, ignore_errors=True)
    check("A stopped split kept on with after all: each computer has all of its share to download again, what was copied stays (only what's finished since is copied)",
          out["stopped"] == ("downloaded", [[0, 200, 400]], "downloaded", None, True, True, True) and out["copied"] == ("copied", [2, 3])
          and out["kept"] == ("downloading", None, "downloaded", [2, 3, 4, 5], [2, 3], False, False, False) and out["on"] == (False, "downloading", [4]), out)
    check("...stopped again later: each copies what it has by then; one pi's Transmission began stays in it, paused; refused where it isn't stopped",
          out["again"] == ("downloaded", [[0, 200, 500]], [4]) and out["began"][0].get("ok") and "pie goes on downloading its share" in out["began"][0].get("message", "")
          and out["began"][1].get("ok") is False and out["began"][2:] == ([], True), out)
    check("...one split as it was added: out of pi's Transmission again, its files left there; the computers keep seeding it after, as chosen",
          out["added"] == (("home", True, "downloaded"), True, False, "keep", False, [("torrent-remove", "2" * 40, False)], ["downloading", "downloading"]), out)
    check("...one pi's Transmission had before, or keeps in its folder for unfinished files: stays there; one stopped before this, by when it was added",
          out["before"] == (True, ["Film/a"], False, True) and out["elsewhere"] == (True, True, True)
          and out["old"] == [(True, False, False, "home"), (True, True, True, "home")], out)
    check("...a stop pi's Transmission refused halfway (it had taken it already), pressed again: out of it again all the same",
          out["halfway"] == ((False, False, True), True, True, False, "keep", False), out["halfway"])
    check("...too late once it's handed back (said how to split it again); its Transmission not answering: nothing changed",
          out["late"] == ([False, False, False], True, True, False), out)


def amounts_sent():
    """(in this process, the module itself) What each computer has sent of a torrent, added up (the user, 2026-12-23: "Yes
    add the amount shared" -> "Count all computers"): a count that began again adds to the one before, one only a little
    lower than it was is the same one, and what's kept outlives the part, the download and a restart."""
    sys.path.insert(0, os.path.join(HERE, "node", "modules"))
    import downloads as D

    class Mem(dict):
        def save(self):
            pass

    class Node:
        def __init__(self, was=None):
            self.mem = Mem(was or {})

        def memory(self, module):
            return self.mem

    node, h, other = Node(), "a" * 40, "b" * 40
    mem = D.book(node)
    mem["list"].append({"id": "d1", "hash": h, "parts": []})
    total = lambda n=node, x=h: D.sent_elsewhere(n).get(x, 0)
    seen = [total()]
    for worker, pieces, up in (("pie", False, 100), ("pie", False, 250), ("pie", False, 0), ("pie", False, 40), ("pie", False, 100), ("pie", False, 90),
                               ("pie", True, 1000), ("rhubarb", False, 7), ("rhubarb", False, None)):
        D.note_sent(mem, worker, [{"hash": h, "pieces": pieces, "upEver": up}])
        seen.append(total())
    check("What each computer has sent of a torrent, added up: by its Transmission and by its part by pieces; begun again, added to what it sent before",
          seen == [0, 100, 250, 250, 290, 350, 350, 1350, 1357, 1357], seen)
    D.note_sent(mem, "pie", [{"hash": other, "pieces": False, "upEver": 5000}])
    check("...a torrent that isn't in the list isn't counted", total(x=other) == 0, mem.get("sent"))
    mem["list"].clear()
    again = Node(json.loads(json.dumps(mem)))
    check("...and it's kept once the download is done, and through a restart", total() == 1357 and total(again) == 1357, again.mem)
    for i in range(D.SENT_KEPT + 5):
        x = "%040x" % i
        mem["list"][:] = [{"id": "d2", "hash": x, "parts": []}]
        D.note_sent(mem, "pie", [{"hash": x, "upEver": 1}])
    check("...for the newest %d torrents" % D.SENT_KEPT, len(mem["sent"]) == D.SENT_KEPT and h not in mem["sent"] and x in mem["sent"], len(mem["sent"]))


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    magnet_not_finished()
    turns_in_a_cycle()
    old_book_upgraded()
    shares_and_parts()
    pause_copy_turns()
    presets_and_pacing()
    hand_back_after_restart()
    regot_shared_pieces()
    keep_splitting()
    amounts_sent()
    tmp = tempfile.mkdtemp(prefix="ht-downloads-test-")
    home = os.path.join(tmp, "home")
    gtk = os.path.join(home, ".config", "transmission")
    config = os.path.join(tmp, "cluster-tr")  # (the cluster's Transmission's settings: on pi)
    swarm = os.path.join(tmp, "swarm")
    for d in (os.path.join(gtk, "torrents"), os.path.join(gtk, "resume"), os.path.join(home, "Videos"), os.path.join(home, "Downloads"), swarm):
        os.makedirs(d)
    json.dump({"download-dir": os.path.join(home, "Downloads"), "rpc-port": 9092}, open(os.path.join(gtk, "settings.json"), "w"))
    for name, text in (("fake-tr.py", FAKE_TR), ("fake-helper.py", FAKE_HELPER), ("fake-pieces.py", FAKE_PIECES)):
        with open(os.path.join(tmp, name), "w") as f:
            f.write(text)
    log = os.path.join(tmp, "helper.log")
    open(log, "w").close()
    ports = {n: free_port() for n in ("pi", "pie", "rhubarb")}
    hts = {n: fake_ht() for n in ports}
    pi_tr, old = free_port(), free_port()
    own_ports = {n: free_port() for n in ports}  # (each computer's own Transmission's, the same through a restart: 9094 on a real one)
    procs = {}
    logs = {}  # (each computer's output, read as it comes: unread, a full pipe stops a computer as it says something)
    nets = {"pi": 900000, "pie": 300000, "rhubarb": 5000}

    def start(name, **extra):
        peers = ",".join("127.0.0.1:%d" % p for n, p in ports.items() if n != name)
        env = dict(os.environ, HT_CLUSTER_SIM_NAME=name, HT_CLUSTER_SIM_PEERS=peers, HT_CLUSTER_STATE=os.path.join(tmp, name + "-state"),
                   HT_CLUSTER_JOBS_DIR=os.path.join(tmp, name + "-jobs"), HT_CLUSTER_HT_URL=hts[name][1], HT_CLUSTER_ROOT_HELPER=os.path.join(tmp, "fake-helper.py"),
                   HT_TEST_HELPER_LOG=log, HT_TEST_FAKE_TR=os.path.join(tmp, "fake-tr.py"), HT_TEST_SWARM=swarm, HT_CLUSTER_TR_PORT=str(pi_tr),
                   HT_CLUSTER_TR_CONFIG=config, HT_CLUSTER_TR_OLD_PORT=str(old), HT_CLUSTER_SIM_GTK=gtk, HT_CLUSTER_SIM_HOME=home,
                   HT_CLUSTER_OWN_TR_PORT=str(own_ports[name]), HT_CLUSTER_OWN_TR_CONFIG=os.path.join(tmp, name + "-own"),
                   HT_CLUSTER_OWN_DOWNLOADS=os.path.join(tmp, name + "-downloads"), HT_CLUSTER_SIM_ROOM=str(100 * 10 ** 9),
                   HT_CLUSTER_SIM_NET=str(nets[name]), HT_CLUSTER_SIM_PIECES="1", HT_CLUSTER_SIM_PIECES_SCRIPT=os.path.join(tmp, "fake-pieces.py"),
                   HT_CLUSTER_SIM_FAST="1", PYTHONDONTWRITEBYTECODE="1", **extra)
        p = subprocess.Popen([sys.executable, os.path.join(NODE, "ht_cluster.py"), "--simulate", "--port", str(ports[name])], env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        procs[name] = p
        lines = logs.setdefault(name, [])
        threading.Thread(target=lambda: lines.extend(p.stdout), daemon=True).start()
        wait_for(lambda: ask(ports[name], "GET", "/api/node")[0] == 200, 20)

    pi = ports["pi"]
    listing = lambda: dl(pi, "list")[1]
    entry = lambda did: next((d for d in listing().get("downloads", []) if d["id"] == did), None)
    cluster_has = lambda h: next((t for t in (tr_ask(pi_tr, "torrent-get", {"fields": ["hashString", "percentDone", "status", "downloadDir"]}) or {}).get("torrents", [])
                                  if t["hashString"] == h), None)
    # (a torrent on the page's list: its amount sent and its ratio, every computer's counted; each stand-in Transmission says 5,000)
    on_page = lambda h: next((t for t in ask(pi, "POST", "/api/action", {"module": "apps", "action": "torrents", "args": {}})[1].get("torrents", []) if t["hashString"] == h), {})
    own_port = lambda name: json.load(open(os.path.join(tmp, name + "-own", "settings.json")))["rpc-port"]
    own_has = lambda name, h: next((t for t in (tr_ask(own_port(name), "torrent-get", {}) or {}).get("torrents", []) if t["hashString"] == h), None)
    same = lambda a, b: os.path.exists(a) and os.path.exists(b) and open(a, "rb").read() == open(b, "rb").read()
    movies = os.path.join(home, "Videos", "movies")
    b64 = lambda raw: base64.b64encode(raw).decode()
    try:
        for n in ports:  # (rhubarb copies as a computer from before 2026-12-14: its turns unnumbered, none given with the last piece)
            start(n, **({"HT_CLUSTER_SIM_OLD_COPY": "1"} if n == "rhubarb" else {}))
        ask(pi, "POST", "/api/settings", {"module": "apps", "key": "home", "value": True})
        wait_for(lambda: module_status(pi, "apps").get("home"), 10)
        code, a = ask(pi, "POST", "/api/action", {"module": "apps", "action": "migrate", "args": {}})
        # (whichever Pi is free runs it: pi itself, or pie or rhubarb if their word reached pi first)
        running = wait_for(lambda: module_status(pi, "apps").get("runner") in ports and tr_ask(pi_tr, "session-stats"), 40)
        check("pi keeps the cluster's Transmission's files, and it runs on a free computer", code == 200 and bool(running), (a, module_status(pi, "apps")))

        seen = wait_for(lambda: {c["name"]: c for c in listing().get("computers", []) if c.get("heard")}.keys() >= {"pie", "rhubarb", "pi"} and listing()["computers"], 40) or []
        byname = {c["name"]: c for c in seen}
        check("Each other computer says how it is: ready, free, its room and how busy its network is (the home too)",
              byname.get("rhubarb", {}).get("ready") and byname["rhubarb"].get("free") and byname["rhubarb"].get("net") == 5000 and
              byname.get("pie", {}).get("room") == 100 * 10 ** 9 and byname.get("pi", {}).get("home") and byname["pi"].get("net") == 900000, seen)
        share = wait_for(lambda: next((c for c in listing().get("computers", []) if c.get("home")), {}).get("share", {}).get("heard") and
                         next(c for c in listing()["computers"] if c.get("home")), 20) or {}
        check("...the home listed once, with its own share's side (for splits): ready, free, libtorrent",
              [c["name"] for c in listing().get("computers", [])].count("pi") == 1 and share.get("share", {}).get("ready") and
              share["share"].get("free") and share["share"].get("pieces") and share["share"].get("sets"), share)

        # 1. On the computer with the most free network; then pi takes it over
        raw1, h1, files1 = make_torrent(swarm, "Movie One.mkv", [(None, 2500000)])
        code, a = dl(pi, "add", {"torrent": b64(raw1), "folder": movies, "where": "freest", "after": "home"})
        e1 = entry(a.get("id")) if code == 200 else None
        check("A download on the computer with the most free network goes to rhubarb (its network the least busy)",
              code == 200 and e1 and [p["device"] for p in e1["parts"]] == ["rhubarb"] and "least busy" in a.get("message", ""), a)
        own = wait_for(lambda: os.path.exists(os.path.join(tmp, "rhubarb-state", "own-tr-running")) and own_has("rhubarb", h1), 30)
        s = json.load(open(os.path.join(tmp, "rhubarb-own", "settings.json")))
        check("...rhubarb's own Transmission starts for it (peers on 51415; DHT, uTP and local peers off; few peers), and has it",
              bool(own) and s.get("peer-port") == 51415 and s.get("dht-enabled") is False and s.get("utp-enabled") is False and
              s.get("lpd-enabled") is False and s.get("peer-limit-global") == 40 and s.get("rpc-whitelist") == "127.0.0.1,::1", s)
        states = set()
        gone = wait_for(lambda: (states.add((entry(e1["id"]) or {}).get("state")), entry(e1["id"]) is None)[1], 90)
        t = cluster_has(h1)
        check("...downloaded there, copied to pi, then pi's Transmission checks its copy and seeds it",
              bool(gone) and t and t["percentDone"] == 1 and t["status"] == 6 and t["downloadDir"] == movies and {"downloading", "checking"} <= states, (states, t))
        check("...pi's copy is the torrent's file, byte for byte", same(os.path.join(movies, "Movie One.mkv"), os.path.join(swarm, h1, "Movie One.mkv")))
        deleted = wait_for(lambda: not own_has("rhubarb", h1) and not os.path.exists(os.path.join(tmp, "rhubarb-downloads", e1["id"])), 30)
        check("...and once pi has all of it, rhubarb's copy is deleted", bool(deleted), os.listdir(os.path.join(tmp, "rhubarb-downloads")))
        p1 = on_page(h1)
        check("...what rhubarb sent of it still counted in the torrent's amount sent and its ratio, with what pi's Transmission has",
              p1.get("uploadedEver") == 5000 and p1.get("sentEver") == 10000 and abs((p1.get("uploadRatio") or 0) - 10000 / 2500000.0) < 1e-9, p1)

        # 2. Split by files between the computers, pi too, kept seeding there; then handed to pi
        raw2, h2, files2 = make_torrent(swarm, "Show S01", [("e1.mkv", 1200000), ("e2.mkv", 900000), ("e3.mkv", 700000), ("extras/notes.txt", 0), ("e1.srt", 20000)])
        shows = os.path.join(home, "Videos", "shows")
        code, a = dl(pi, "add", {"torrent": b64(raw2), "folder": shows, "where": "freest", "split": "files", "after": "keep"})
        e2 = entry(a.get("id")) if code == 200 else None
        parts = {p["device"]: p for p in (e2 or {}).get("parts", [])}
        # (pi first, its share whenever it can take one: e1 to pi, e2 to rhubarb, e3 and the two small ones to pie)
        check("Split by files: its files shared out between pi, rhubarb and pie (the biggest first, to the one with less so far)",
              code == 200 and [p["device"] for p in e2["parts"]] == ["pi", "rhubarb", "pie"] and [p["files"] for p in e2["parts"]] == [1, 1, 3], (a, e2))
        most = [0]

        def seeding():
            d = entry(e2["id"]) or {}
            most[0] = max(most[0], sum(1 for p in d.get("parts", []) if p.get("turn")))
            return d.get("state") == "seeding" and d
        d2 = wait_for(seeding, 120, 0.2)
        said2 = [ev.get("text") for ev in (ask(pi, "GET", "/api/node")[1] or {}).get("events", [])]
        check("...downloaded on each (pi's share by its own Transmission, put in place on it), copied to pi one computer at a time, joined there",
              bool(d2) and most[0] <= 1 and "Show S01: its own part is in place." in said2, (d2, most, said2))
        check("...every file on pi as the torrent has it (its empty one too)",
              all(same(os.path.join(shows, *rel.split("/")), os.path.join(swarm, h2, *rel.split("/"))) for rel, _ in files2) and
              os.path.getsize(os.path.join(shows, "Show S01", "extras", "notes.txt")) == 0, os.listdir(os.path.join(shows, "Show S01")))
        time.sleep(3)
        check("...and the three keep seeding their parts (pi's own Transmission its own; pi's copy not in the cluster's Transmission)",
              own_has("rhubarb", h2) and own_has("pie", h2) and own_has("pi", h2) and not cluster_has(h2) and (entry(e2["id"]) or {}).get("state") == "seeding", entry(e2["id"]))
        check("...what the three have sent of it on its card", (entry(e2["id"]) or {}).get("sent") == 15000, entry(e2["id"]))
        code, a = dl(pi, "after", {"id": e2["id"], "after": "home"})
        handed = wait_for(lambda: entry(e2["id"]) is None and (cluster_has(h2) or {}).get("percentDone") == 1, 60)
        p2 = on_page(h2)
        check("...and all of it counted once pi's Transmission has it", p2.get("sentEver") == 20000 and 0 < (p2.get("uploadRatio") or 0) < 0.01, p2)
        dropped = wait_for(lambda: not own_has("rhubarb", h2) and not own_has("pie", h2) and not own_has("pi", h2) and
                           not os.path.exists(os.path.join(tmp, "pi-downloads", e2["id"])), 30)
        check("Handed to pi later: its Transmission checks it and seeds it, then the computers' copies are deleted (pi's own share's too)",
              code == 200 and bool(handed) and bool(dropped), a)

        # 3. A magnet link split by files: its file list first (on one computer), then shared out
        raw3, h3, files3 = make_torrent(swarm, "Album", [("01.flac", 600000), ("02.flac", 500000), ("03.flac", 400000), ("cover.jpg", 90000)])
        music = os.path.join(home, "Music")
        code, a = dl(pi, "add", {"magnet": "magnet:?xt=urn:btih:%s&dn=Album" % h3, "folder": music, "where": "freest", "split": "files", "after": "home"})
        e3 = entry(a.get("id")) if code == 200 else None
        check("A magnet link split by files: its file list fetched first, on one computer (pi's own Transmission)",
              code == 200 and e3 and e3["state"] == "metadata" and [p["device"] for p in e3["parts"]] == ["pi"], (a, e3))
        split3 = wait_for(lambda: (entry(e3["id"]) or {}).get("state") == "downloading" and len(entry(e3["id"])["parts"]) == 3 and entry(e3["id"]), 40)
        done3 = wait_for(lambda: entry(e3["id"]) is None and (cluster_has(h3) or {}).get("percentDone") == 1, 120)
        check("...then shared out between the three, copied, and taken over by pi",
              bool(split3) and bool(done3) and all(same(os.path.join(music, *r.split("/")), os.path.join(swarm, h3, *r.split("/"))) for r, _ in files3), (split3, entry(e3["id"])))

        # 4. A big file split by pieces (pieces.py on each computer)
        raw4, h4, files4 = make_torrent(swarm, "Big Film.mkv", [(None, 3000000)], pl=65536)
        code, a = dl(pi, "add", {"torrent": b64(raw4), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e4 = entry(a.get("id")) if code == 200 else None
        ranges = [(p["device"], p["pieces"]) for p in (e4 or {}).get("parts", [])]
        check("Split by pieces: a third of the pieces each, pi's first (pieces.py on each computer)",
              code == 200 and ranges == [("pi", [0, 16]), ("rhubarb", [16, 32]), ("pie", [32, 46])], (a, e4))
        done4 = wait_for(lambda: entry(e4["id"]) is None and (cluster_has(h4) or {}).get("percentDone") == 1, 120)
        check("...each part written into the one file on pi, which pi's Transmission checks and seeds",
              bool(done4) and same(os.path.join(movies, "Big Film.mkv"), os.path.join(swarm, h4, "Big Film.mkv")), entry(e4["id"]))
        stopped = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-downloads", e4["id"] + ".p")) for n in ("pi", "pie", "rhubarb")), 30)
        check("...and the computers' parts are deleted once pi has it all (pi's own too)", bool(stopped))

        # 4b. A v2 hybrid (padding files, BEP 47) split by pieces: the padding files aren't copied, pi makes them (zeros)
        # (the user, 2026-11-25: "That torrent has padding files (a v2 hybrid): download it whole." was refused before)
        raw7, h7, files7 = make_torrent(swarm, "Hybrid", [("film.mkv", 100000), (".pad/31072", 31072), ("film.srt", 5000)], pl=65536, pads=(1,))
        code, a = dl(pi, "add", {"torrent": b64(raw7), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e7 = entry(a.get("id")) if code == 200 else None
        done7 = wait_for(lambda: entry(e7["id"]) is None and (cluster_has(h7) or {}).get("percentDone") == 1, 120) if e7 else None
        pad7 = os.path.join(movies, "Hybrid", ".pad", "31072")
        check("A v2 hybrid (padding files) split by pieces: its files copied to pi, its padding files made there (zeros)",
              code == 200 and bool(done7) and all(same(os.path.join(movies, *r.split("/")), os.path.join(swarm, h7, *r.split("/"))) for r, _ in files7)
              and os.path.getsize(pad7) == 31072 and open(pad7, "rb").read() == b"\0" * 31072, (a, e7 and entry(e7["id"])))

        # 4e. A split's pieces copied to pi as they're finished (the user, 2026-12-14: "Can you have it so that a split
        # download copies pieces to pi from other computers as soon as they're downloaded?" -> "Every split", "One at a
        # time"): a slow one split by files, each part copied in short turns while it downloads, one computer at a time
        # (rhubarb copying as a computer from before does)
        raw11, h11, files11 = make_torrent(swarm, "Slow Show", [("s1.mkv", 2600000), ("s2.mkv", 2400000), ("s3.mkv", 2200000)])
        open(os.path.join(swarm, "slow-" + h11), "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw11), "folder": shows, "where": "freest", "split": "files", "after": "home"})
        e11 = entry(a.get("id")) if code == 200 else {}
        early11, most11, turns11, trace = set(), [0], set(), []
        evs = lambda: [ev.get("text") or "" for ev in (ask(pi, "GET", "/api/node")[1] or {}).get("events", [])]

        def done_watching(did, h, seen=None):
            t0, last = time.time(), {}

            def look():
                d = entry(did)
                if d:
                    most11[0] = max(most11[0], sum(1 for p in d["parts"] if p.get("turn")))
                    for p in d["parts"]:
                        now = (p["state"], round(p["pct"], 2), p["copied"], bool(p.get("turn")), p.get("wrong", 0))
                        if last.get(p["device"]) != now:  # (what each part did, for a failure's detail)
                            last[p["device"]] = now
                            trace.append((round(time.time() - t0, 1), p["device"]) + now)
                        if p["state"] == "downloading" and p["copied"] > 0:
                            early11.add(p["device"])
                        if p.get("turn"):
                            turns11.add(p["device"])
                        if seen is not None:
                            seen[0] = max(seen[0], sum(q.get("wrong", 0) for q in d["parts"]))
                    return False
                return (cluster_has(h) or {}).get("percentDone") == 1
            return look
        done11 = wait_for(done_watching(e11.get("id"), h11), 180, 0.2) if e11 else None
        # (a turn's a few pieces, over in a moment here: not each seen)
        ok11 = code == 200 and bool(done11) and early11 >= {"pi", "rhubarb", "pie"} and most11[0] <= 1
        if not ok11:
            print("  trace:", trace[-60:], [x for x in evs() if "Slow Show" in x][-12:])
        check("A split's pieces copied to pi as they're finished: each part's while it still downloads, in turns, one computer at a time",
              ok11, (early11, turns11, most11, a, e11))
        check("...then taken over by pi: every file byte for byte",
              bool(done11) and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h11, *r.split("/"))) for r, _ in files11))
        # (each computer's own Transmission writes each piece out as it's finished: no write cache, in its settings and told
        # so where it runs)
        kept = {n: json.load(open(os.path.join(tmp, n + "-own", "settings.json"))).get("cache-size-mb") for n in ports}
        told = {n: (tr_ask(own_port(n), "session-get") or {}).get("cache-size-mb") for n in ports if os.path.exists(os.path.join(tmp, n + "-state", "own-tr-running"))}
        check("...each computer's own Transmission without a write cache (a piece on its disk as it's finished)",
              set(kept.values()) == {0} and told and set(told.values()) == {0}, (kept, told))

        # ...a download on one computer, not split, copied as it goes too (the user, 2026-12-14: "make a download that
        # isn't split on another computer also copy as it goes")
        raw13, h13, _ = make_torrent(swarm, "Slow Film.mkv", [(None, 3000000)])
        open(os.path.join(swarm, "slow-" + h13), "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw13), "folder": movies, "where": "pie", "after": "home"})
        e13 = entry(a.get("id")) if code == 200 else {}
        early11.clear()
        del trace[:]
        done13 = wait_for(done_watching(e13.get("id"), h13), 180, 0.2) if e13 else None
        ok13 = code == 200 and bool(done13) and "pie" in early11 and same(os.path.join(movies, "Slow Film.mkv"), os.path.join(swarm, h13, "Slow Film.mkv"))
        if not ok13:
            print("  trace:", trace[-60:], [x for x in evs() if "Slow Film" in x][-12:])
        check("...a download on one computer, not split, copied to pi as it goes too; then taken over by pi, byte for byte", ok13, (early11, a, e13))

        # ...a piece read before its computer's Transmission wrote it out (Transmission keeps a piece it has just finished
        # in its memory a while): pi finds it wrong (each piece checked against the torrent's), and it's sent again
        raw12, h12, files12 = make_torrent(swarm, "Lagging Show", [("l1.mkv", 1000000), ("l2.mkv", 900000)])
        for marker in ("slow-", "cache-"):
            open(os.path.join(swarm, marker + h12), "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw12), "folder": shows, "where": "freest", "split": "files", "after": "home"})
        e12, wrong12 = (entry(a.get("id")) if code == 200 else {}), [0]
        del trace[:]
        done12 = wait_for(done_watching(e12.get("id"), h12, wrong12), 180, 0.2) if e12 else None
        ok12 = code == 200 and bool(done12) and wrong12[0] > 0 and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h12, *r.split("/"))) for r, _ in files12)
        if not ok12:
            print("  trace:", trace[-60:], [x for x in evs() if "Lagging Show" in x][-12:])
        check("...a piece read before its computer's Transmission had written it out: found wrong on pi, sent again, right in the end",
              ok12, (wrong12, bool(done12), a, e12))

        # 4c. pi recording (not free for downloads, as any computer): a split goes between the others; pi's back after
        hts["pi"][0]["recording"] = True
        home_share = lambda: next((c for c in listing().get("computers", []) if c.get("home")), {}).get("share") or {}
        busy = wait_for(lambda: home_share().get("free") is False and home_share().get("why") == "recording", 30)
        raw9, h9, _ = make_torrent(swarm, "While Recording", [("x.mkv", 300000), ("y.mkv", 200000)])
        code, a = dl(pi, "add", {"torrent": b64(raw9), "folder": movies, "where": "freest", "split": "files", "after": "home"})
        e9 = entry(a.get("id")) if code == 200 else None
        hts["pi"][0]["recording"] = False
        check("While pi records, a split goes between the other computers only",
              bool(busy) and code == 200 and e9 and [p["device"] for p in e9["parts"]] == ["rhubarb", "pie"], (a, e9, home_share()))
        if code == 200:
            dl(pi, "remove", {"id": a.get("id")})
        back = wait_for(lambda: home_share().get("free") is True, 30)
        check("...and is free to take its share again after", bool(back), home_share())

        # 4d. A download's files and their priorities (the user, 2026-11-30: "view the files in a torrent and change their
        # priority levels"; downloads on other computers too, "each file's priority sent to the device downloading it"):
        # split by files, paused at once; one file high, one not downloaded; then it goes on
        raw10, h10, files10 = make_torrent(swarm, "Prio Show", [("p1.mkv", 3000000), ("p2.mkv", 2600000), ("p3.mkv", 2200000), ("p4.srt", 30000)])
        code, a = dl(pi, "add", {"torrent": b64(raw10), "folder": shows, "where": "freest", "split": "files", "after": "home"})
        e10 = entry(a.get("id")) if code == 200 else {}
        dl(pi, "pause", {"id": e10.get("id"), "paused": True})
        code_f, f10 = dl(pi, "files", {"id": e10.get("id")})
        check("A download's files: each by its path, with its size and its priority (Normal at first)",
              code == 200 and code_f == 200 and [f["name"] for f in f10.get("files", [])] == [r for r, _ in files10] and all(f["level"] == "normal" for f in f10["files"])
              and [f["size"] for f in f10["files"]] == [ln for _, ln in files10], f10)
        c1, s1 = dl(pi, "filePriority", {"id": e10.get("id"), "files": [0], "level": "high"})
        c2, s2 = dl(pi, "filePriority", {"id": e10.get("id"), "files": [2], "level": "skip"})
        # (p1 on pi, p2 on rhubarb, p3 and p4 on pie: each device's own Transmission told)
        told = wait_for(lambda: (own_has("pi", h10) or {}).get("priorities") == [1, 0, 0, 0] and (own_has("pie", h10) or {}).get("wanted") == [False, False, False, True], 30)
        check("...one file given High and one Don't download: each device downloading them told (its own Transmission's priority, its file not wanted)",
              c1 == 200 and c2 == 200 and "high priority" in s1.get("message", "") and "not downloaded" in s2.get("message", "") and bool(told),
              (s1, s2, own_has("pi", h10), own_has("pie", h10)))
        dl(pi, "pause", {"id": e10.get("id"), "paused": False})
        progress = wait_for(lambda: any((f.get("done") or 0) > 0 for f in dl(pi, "files", {"id": e10["id"]})[1].get("files", [])), 40)
        check("...how far each file has got, as the devices say it while its files are looked at", bool(progress), dl(pi, "files", {"id": e10.get("id")})[1])
        done10 = wait_for(lambda: entry(e10["id"]) is None and (cluster_has(h10) or {}).get("percentDone") == 1, 120)
        t10 = next((t for t in (tr_ask(pi_tr, "torrent-get", {"fields": ["hashString", "wanted", "priorities"]}) or {}).get("torrents", []) if t["hashString"] == h10), {})
        p3 = os.path.join(shows, "Prio Show", "p3.mkv")
        check("...copied to pi and taken over without it: the others byte for byte, it not there, pi's Transmission with the same priorities",
              bool(done10) and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h10, *r.split("/"))) for r, _ in files10 if not r.endswith("p3.mkv"))
              and not os.path.exists(p3) and not os.path.exists(p3 + ".part") and t10.get("wanted") == [True, True, False, True] and (t10.get("priorities") or [0])[0] == 1,
              (entry(e10.get("id")), t10, os.listdir(os.path.join(shows, "Prio Show")) if os.path.isdir(os.path.join(shows, "Prio Show")) else None))

        # ...and split by pieces: a file not downloaded, another High (each part's pieces given their files' priorities)
        raw11, h11, files11 = make_torrent(swarm, "Prio Film", [("q1.mkv", 900000), ("q2.mkv", 1200000), ("q3.mkv", 800000)], pl=65536)
        code, a = dl(pi, "add", {"torrent": b64(raw11), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e11 = entry(a.get("id")) if code == 200 else {}
        dl(pi, "pause", {"id": e11.get("id"), "paused": True})
        dl(pi, "filePriority", {"id": e11.get("id"), "files": [1], "level": "skip"})
        dl(pi, "filePriority", {"id": e11.get("id"), "files": [2], "level": "high"})

        def levels11():
            out = {}
            for n in ("pi", "pie", "rhubarb"):
                f = os.path.join(tmp, n + "-downloads", e11["id"] + ".p", ".pieces", "prio.txt")
                if os.path.exists(f):
                    for line in open(f).read().split("\n"):
                        b = line.split()
                        if len(b) == 3:
                            out.update({k: int(b[2]) for k in range(int(b[0]), int(b[1]))})
            return out
        # (45 pieces: q2 is in 13 to 32, sharing 13 with q1 (normal) and 32 with q3 (high))
        lv11 = wait_for(lambda: (lambda lv: lv if all(lv.get(k) == 0 for k in range(14, 32)) and all(lv.get(k) == 7 for k in range(32, 45)) and 13 not in lv else None)(levels11()), 30)
        check("Split by pieces: the parts' pieces given their files' priorities (a piece only in the file not downloaded: none; one shared with another file: that one's)",
              code == 200 and bool(lv11), (a, levels11()))
        dl(pi, "pause", {"id": e11.get("id"), "paused": False})
        done11 = wait_for(lambda: entry(e11["id"]) is None and (cluster_has(h11) or {}).get("percentDone") == 1, 120)
        t11 = next((t for t in (tr_ask(pi_tr, "torrent-get", {"fields": ["hashString", "wanted", "priorities"]}) or {}).get("torrents", []) if t["hashString"] == h11), {})
        q2 = os.path.join(movies, "Prio Film", "q2.mkv")
        check("...copied to pi and taken over without it: q1 and q3 byte for byte, q2 not there, pi's Transmission with the same priorities",
              bool(done11) and all(same(os.path.join(movies, "Prio Film", f), os.path.join(swarm, h11, "Prio Film", f)) for f in ("q1.mkv", "q3.mkv"))
              and not os.path.exists(q2) and not os.path.exists(q2 + ".part") and t11.get("wanted") == [True, False, True] and t11.get("priorities") == [0, 0, 1],
              (entry(e11.get("id")), t11))

        # 8. A torrent the cluster's Transmission has begun, split between computers by the pieces it's missing (the
        # user, 2026-11-28: "is there a way to set already downloading torrents to be split by pieces between computers?")
        raw8, h8, files8 = make_torrent(swarm, "Begun", [("a.mkv", 1400000), ("b.mkv", 500000), ("c.mkv", 1800000)], pl=65536)
        tr_ask(pi_tr, "torrent-add", {"metainfo": b64(raw8), "download-dir": movies, "files-unwanted": [1]})
        begun = wait_for(lambda: 0.1 < ((cluster_has(h8) or {}).get("percentDone") or 0) < 0.35, 30, 0.05)
        # (its files on its card in the Transmission list: the cluster's Transmission's own, a file given High there)
        trdo = lambda action, args: ask(pi, "POST", "/api/action", {"module": "apps", "action": action, "args": args})
        ca, fa = trdo("files", {"hash": h8})
        cb, sb = trdo("filePriority", {"hash": h8, "files": [0], "level": "high"})
        tr8 = lambda: next((t for t in (tr_ask(pi_tr, "torrent-get", {"fields": ["hashString", "priorities", "wanted"]}) or {}).get("torrents", []) if t["hashString"] == h8), {})
        check("The cluster's Transmission's torrents: their files listed (one it doesn't want: Don't download), and one given High there",
              ca == 200 and [f["level"] for f in fa.get("files", [])] == ["normal", "skip", "normal"] and [f["name"] for f in fa["files"]] == ["Begun/a.mkv", "Begun/b.mkv", "Begun/c.mkv"]
              and cb == 200 and tr8().get("priorities") == [1, 0, 0], (fa, sb, tr8()))
        code, a = dl(pi, "split", {"hash": h8})
        e8 = entry(a.get("id")) if code == 200 else None
        # (split just now: a priority set on its card goes to the computers' parts too, and its Transmission keeps it)
        cc, sc = trdo("filePriority", {"hash": h8, "files": [2], "level": "low"})
        low8 = wait_for(lambda: dl(pi, "files", {"id": e8["id"]})[1]["files"][2]["level"] == "low" and tr8().get("priorities") == [1, 0, -1] and any(
            any(line.split()[2:] == ["1"] for line in open(f).read().split("\n") if line.strip()) for f in
            (os.path.join(tmp, n + "-downloads", e8["id"] + ".p", ".pieces", "prio.txt") for n in ("pi", "pie", "rhubarb")) if os.path.exists(f)), 30) if e8 else None
        check("...split just now: a file given Low on its card is sent to the computers' parts (their pieces' priorities) and kept by its Transmission",
              cc == 200 and bool(low8), (sc, e8 and dl(pi, "files", {"id": e8["id"]})[1], tr8()))
        t8 = cluster_has(h8) or {}
        parts8 = (e8 or {}).get("parts", [])
        # (57 pieces; 22 to 27 only in b.mkv, which isn't wanted: never asked for; nor the pieces pi has)
        check("A torrent pi's Transmission began, split between computers: paused there, only the pieces it's missing shared out between pi (pieces.py), rhubarb and pie",
              bool(begun) and code == 200 and e8 and e8.get("fromTr") and t8.get("status") == 0 and [p["device"] for p in parts8] == ["pi", "rhubarb", "pie"]
              and 0 < (e8.get("had") or 0) < 0.5 and 20 < sum(p["count"] or 0 for p in parts8) <= 51, (a, e8, t8))
        # (the parts together fewer pieces than from their first to their last: b.mkv's own ones, at least, left out)
        check("...each part a list of pieces: those pi has, and those only in the file it doesn't want, left out",
              bool(parts8) and sum(p["count"] or 0 for p in parts8) < max(p["pieces"][1] for p in parts8) - min(p["pieces"][0] for p in parts8), parts8)
        done8 = wait_for(lambda: entry(e8["id"]) is None and (cluster_has(h8) or {}).get("percentDone") == 1, 120) if e8 else None
        check("...their pieces copied into its own files on pi, then its Transmission checks them and goes on: every file it wants, byte for byte",
              bool(done8) and all(same(os.path.join(movies, "Begun", f), os.path.join(swarm, h8, "Begun", f)) for f in ("a.mkv", "c.mkv")),
              (e8 and entry(e8["id"]), cluster_has(h8)))
        p8 = on_page(h8)
        check("...what the computers' parts sent counted in its amount sent (100 bytes for each piece they got)",
              p8.get("uploadedEver") == 5000 and 5000 + 100 * 20 < (p8.get("sentEver") or 0) and p8["sentEver"] % 100 == 0 and
              abs((p8.get("uploadRatio") or 0) - p8["sentEver"] / float(p8.get("sizeWhenDone") or 1)) < 1e-9, p8)
        gone8 = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-downloads", e8["id"] + ".p")) for n in ("pi", "pie", "rhubarb")), 30) if e8 else None
        code9, a9 = dl(pi, "split", {"hash": h8})
        code10, a10 = dl(pi, "split", {"hash": "0" * 40})
        check("...the computers' parts deleted then; and refused: one pi has all of, one its Transmission hasn't got",
              bool(gone8) and code9 != 200 and "already" in a9.get("error", "") and code10 != 200 and "hasn't got" in a10.get("error", ""), (a9, a10))

        # 9. A split stopped partway (the user, 2026-12-13: "you can't unsplit a torrent after you've selected to share it
        # between computers" -> "Copy first, then pi"): by pieces; its parts' time left first (it said "under a minute"
        # all along, as its computers said none)
        events = lambda: [ev.get("text") or "" for ev in (ask(pi, "GET", "/api/node")[1] or {}).get("events", [])]
        raw12, h12, files12 = make_torrent(swarm, "Unsplit Film.mkv", [(None, 6000000)], pl=65536)
        slow12 = os.path.join(swarm, "slow-" + h12)
        open(slow12, "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw12), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e12 = entry(a.get("id")) if code == 200 else {}
        partway = wait_for(lambda: (lambda d: d if d and len(d["parts"]) == 3 and all(0.1 < p["pct"] < 0.6 for p in d["parts"]) else None)(entry(e12["id"])), 60, 0.2) if e12 else None
        check("A part by pieces says the time it has left (a number of seconds, not none)",
              bool(partway) and all(isinstance(p.get("eta"), (int, float)) and p["eta"] >= 0 for p in partway["parts"]), partway or entry(e12.get("id")))
        # (the user, 2026-12-14: "show progress for total downloaded and the size of the torrent. Something like 57
        # megabytes out of 2 gigabytes"): its card's, and each computer's of its own share
        check("...what all its computers have downloaded so far, of its size; and each computer's, of its share",
              bool(partway) and partway.get("want") == 6000000 and 0 < partway.get("got", 0) < 6000000 and sum(p["size"] for p in partway["parts"]) == 6000000
              and all(0 < p.get("got", 0) < p["size"] for p in partway["parts"]), partway)
        code, a = dl(pi, "unsplit", {"id": e12.get("id")})
        d12, t12 = entry(e12.get("id")) or {}, cluster_has(h12) or {}
        check("Split by pieces, stopped partway: pi's Transmission has it, paused, while the computers copy what they have to it",
              code == 200 and "isn't split any more" in a.get("message", "") and d12.get("unsplit") and t12.get("status") == 0, (a, d12, t12))

        def ctl_paused(n, did):
            try:
                return json.load(open(os.path.join(tmp, n + "-downloads", did + ".p", ".pieces", "control.json"))).get("paused") is True
            except (OSError, ValueError):
                return False
        stopped12 = wait_for(lambda: all(ctl_paused(n, e12["id"]) for n in ("pi", "rhubarb", "pie")), 20)
        told12 = wait_for(lambda: (lambda d: d if d and all(p["state"] != "downloading" for p in d["parts"]) else None)(entry(e12["id"])), 30, 0.3)
        if os.path.exists(slow12):
            os.remove(slow12)  # (the rest at the usual pace, by pi's Transmission)
        has12 = [t for t in events() if t.startswith("Unsplit Film.mkv: ") and "of its share to copy to pi" in t]
        check("...the computers stop downloading it (each part paused), and each says which pieces it has: those of its share, to copy",
              bool(stopped12) and bool(told12) and len(has12) == 3,
              (has12, {n: ctl_paused(n, e12["id"]) for n in ("pi", "rhubarb", "pie")}, bool(told12),
               [(p["device"], p["state"], round(p.get("pct") or 0, 2)) for p in (entry(e12["id"]) or {}).get("parts", [])]))
        most12 = [0]

        def done12():
            d = entry(e12["id"])
            if d:
                most12[0] = max(most12[0], d.get("copied") or 0)
            return d is None and (cluster_has(h12) or {}).get("percentDone") == 1
        fin12 = wait_for(done12, 120, 0.3)
        check("...copied to pi one at a time, into its Transmission's file; then it checks it and downloads the rest: the file byte for byte",
              bool(fin12) and most12[0] > 0 and same(os.path.join(movies, "Unsplit Film.mkv"), os.path.join(swarm, h12, "Unsplit Film.mkv")),
              (most12, entry(e12["id"]), cluster_has(h12)))
        gone12 = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-downloads", e12["id"] + ".p")) for n in ("pi", "pie", "rhubarb")), 30)
        check("...and the computers' parts deleted then", bool(gone12))

        # ...by files (each computer's own Transmission, its files not all there: <name>.part), kept seeding there after
        raw13, h13, files13 = make_torrent(swarm, "Unsplit Show", [("a.mkv", 2400000), ("b.mkv", 2000000), ("c.mkv", 1600000), ("c.srt", 30000)])
        slow13 = os.path.join(swarm, "slow-" + h13)
        open(slow13, "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw13), "folder": shows, "where": "freest", "split": "files", "after": "keep"})
        e13 = entry(a.get("id")) if code == 200 else {}
        partway13 = wait_for(lambda: (lambda d: d if d and len(d["parts"]) == 3 and all(0.05 < p["pct"] < 0.8 for p in d["parts"]) else None)(entry(e13["id"])), 60, 0.2) if e13 else None
        code, a = dl(pi, "unsplit", {"id": e13.get("id")})
        devs13 = [p["device"] for p in (e13 or {}).get("parts", [])]
        paused13 = wait_for(lambda: all((own_has(n, h13) or {}).get("status") == 0 for n in devs13), 20)
        told13 = wait_for(lambda: (lambda d: d if d and all(p["state"] != "downloading" for p in d["parts"]) else None)(entry(e13["id"])), 30, 0.3)
        if os.path.exists(slow13):
            os.remove(slow13)
        has13 = [t for t in events() if t.startswith("Unsplit Show: ") and "of its share to copy to pi" in t]
        check("Split by files, stopped partway: the computers' own Transmissions stop it, and each says which pieces of its files it has",
              bool(partway13) and code == 200 and bool(paused13) and bool(told13) and len(has13) == 3, (a, has13, entry(e13.get("id")), partway13))
        most13 = [0]

        def done13():
            d = entry(e13["id"])
            if d:
                most13[0] = max(most13[0], d.get("copied") or 0)
            return d is None and (cluster_has(h13) or {}).get("percentDone") == 1
        fin13 = wait_for(done13, 120, 0.3)
        check("...those copied to pi (from the files their Transmissions have only part of), then pi's Transmission downloads the rest: every file byte for byte",
              bool(fin13) and most13[0] > 0 and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h13, *r.split("/"))) for r, _ in files13),
              (most13, entry(e13["id"]), cluster_has(h13)))
        dropped13 = wait_for(lambda: not any(own_has(n, h13) for n in devs13) and not any(os.path.exists(os.path.join(tmp, n + "-downloads", e13["id"])) for n in devs13), 30)
        check("...and the computers' copies deleted (it isn't kept seeding there: pi has it)", bool(dropped13))

        # ...one split by files kept on with after all (the user, 2026-12-22: "First add the option to keep splitting after
        # you select stop splitting"): out of pi's Transmission again, its computers go on with their own files and seed
        # them after, as chosen when it was added
        raw23, h23, files23 = make_torrent(swarm, "Kept Show", [("a.mkv", 2400000), ("b.mkv", 2000000), ("c.mkv", 1600000), ("c.srt", 30000)])
        slow23 = os.path.join(swarm, "slow-" + h23)
        open(slow23, "w").close()
        code, a = dl(pi, "add", {"torrent": b64(raw23), "folder": shows, "where": "freest", "split": "files", "after": "keep"})
        e23 = entry(a.get("id")) if code == 200 else {}
        partway23 = wait_for(lambda: (lambda d: d if d and len(d["parts"]) == 3 and all(0.05 < p["pct"] < 0.6 for p in d["parts"]) else None)(entry(e23["id"])), 60, 0.2) if e23 else None
        code, a = dl(pi, "unsplit", {"id": e23.get("id")})
        in23 = cluster_has(h23)
        # (at least one has said what it has, and copies just that)
        cut23 = wait_for(lambda: (lambda d: d if d and d.get("canKeep") and any(p["state"] != "downloading" for p in d["parts"]) else None)(entry(e23["id"])), 30, 0.2) if e23 else None
        code2, a2 = dl(pi, "keepSplit", {"id": e23.get("id")})
        back23, out23 = entry(e23.get("id")) or {}, cluster_has(h23) is None
        if os.path.exists(slow23):
            os.remove(slow23)
        check("Split by files, stopped, then Keep splitting: out of pi's Transmission again, each computer downloading its own files again, its seeding after as chosen",
              bool(partway23) and code == 200 and (in23 or {}).get("status") == 0 and bool(cut23) and code2 == 200 and "is split again" in a2.get("message", "") and out23
              and back23.get("after") == "keep" and not back23.get("unsplit") and not back23.get("fromTr") and not back23.get("canKeep")
              and all(p["state"] == "downloading" for p in back23.get("parts") or [{"state": ""}]), (a, a2, in23, out23, cut23, back23))
        fin23 = wait_for(lambda: (entry(e23["id"]) or {}).get("state") == "seeding", 120, 0.3) if e23 else None
        check("...every file on pi byte for byte then, and its computers keep seeding it",
              bool(fin23) and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h23, *r.split("/"))) for r, _ in files23)
              and all(own_has(p["device"], h23) for p in e23["parts"]) and not cluster_has(h23), entry(e23.get("id")))
        dl(pi, "remove", {"id": e23.get("id")})

        # ...a magnet link still getting its list of files: straight to pi's Transmission
        raw14, h14, files14 = make_torrent(swarm, "Unsplit Album", [("01.flac", 300000), ("02.flac", 200000)])
        held = os.path.join(swarm, h14 + ".torrent")
        os.replace(held, held + ".held")  # (its list of files not to be had yet)
        code, a = dl(pi, "add", {"magnet": "magnet:?xt=urn:btih:%s&dn=Unsplit+Album" % h14, "folder": music, "where": "freest", "split": "files", "after": "home"})
        e14 = entry(a.get("id")) if code == 200 else {}
        first14 = ((e14 or {}).get("parts") or [{}])[0].get("device")
        on14 = wait_for(lambda: own_has(first14, h14), 20) if first14 else None
        code2, a2 = dl(pi, "unsplit", {"id": e14.get("id")})
        os.replace(held + ".held", held)
        got14 = wait_for(lambda: entry(e14["id"]) is None and (cluster_has(h14) or {}).get("percentDone") == 1, 60) if e14 else None
        gone14 = wait_for(lambda: not own_has(first14, h14), 30) if first14 else None
        check("A magnet link split, still getting its list of files, stopped: straight to pi's Transmission (all of it), the computer's copy removed",
              code == 200 and e14.get("state") == "metadata" and bool(on14) and code2 == 200 and bool(got14) and bool(gone14)
              and all(same(os.path.join(music, *r.split("/")), os.path.join(swarm, h14, *r.split("/"))) for r, _ in files14), (a, a2, e14, cluster_has(h14)))

        # 10. Which computers (the user, 2026-12-14: "have it have a checkbox for each computer that you want to download
        # on"): what the checkboxes show (every computer, pi too; each free one ticked; its share as they're ticked), then
        # a split between the ticked ones only
        raw15, h15, files15 = make_torrent(swarm, "Ticked", [("t1.mkv", 700000), ("t2.mkv", 600000), ("t3.mkv", 500000)])
        plan = lambda args: {c["name"]: c for c in dl(pi, "splitPlan", args)[1].get("computers", [])}
        c1, p1 = dl(pi, "splitPlan", {"torrent": b64(raw15), "how": "files"})
        cs1 = {c["name"]: c for c in p1.get("computers", [])}
        cs2 = plan({"torrent": b64(raw15), "how": "files", "computers": ["pie", "rhubarb"]})
        check("The checkboxes: every computer (pi too), each free one ticked, its share as many as are ticked",
              c1 == 200 and set(cs1) == {"pi", "pie", "rhubarb"} and all(c["can"] and c["ticked"] and c["share"] == 600000 for c in cs1.values())
              and p1.get("size") == 1800000 and p1.get("enough") and cs2.get("pi", {}).get("can") and not cs2["pi"]["ticked"] and cs2["pi"]["share"] is None
              and cs2.get("pie", {}).get("share") == 900000, (p1, cs2))
        code, a = dl(pi, "add", {"torrent": b64(raw15), "folder": shows, "where": "freest", "split": "files", "after": "home", "computers": ["pie", "rhubarb"]})
        e15 = entry(a.get("id")) if code == 200 else {}
        raw15b, _, _ = make_torrent(swarm, "One Ticked", [("o1.mkv", 300000), ("o2.mkv", 200000)])
        code2, a2 = dl(pi, "add", {"torrent": b64(raw15b), "folder": shows, "where": "freest", "split": "files", "after": "home", "computers": ["pie"]})
        done15 = wait_for(lambda: entry(e15["id"]) is None and (cluster_has(h15) or {}).get("percentDone") == 1, 120) if e15 else None
        check("...split between the ticked ones only (pie and rhubarb, not pi), then on pi byte for byte; one ticked alone refused",
              code == 200 and sorted(p["device"] for p in e15.get("parts", [])) == ["pie", "rhubarb"] and bool(done15)
              and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h15, *r.split("/"))) for r, _ in files15)
              and code2 != 200 and "two computers" in a2.get("error", ""), (a, e15, a2))

        # 11. Low storage (the user, 2026-12-14: "have a checkbox to allow downloads on low storage" -> "Both", a setting
        # of each device's): pie with just over 1 GB free can't take a share; allowed, it takes what fills it down to
        # 1 GB free, and the others the rest
        with open(os.path.join(tmp, "pie-state", "sim-room"), "w") as f:
            f.write(str(10 ** 9 + 400000))
        raw16, h16, _ = make_torrent(swarm, "Low Room Film.mkv", [(None, 3000000)], pl=65536)
        ask16 = {"torrent": b64(raw16), "how": "pieces"}
        short16 = wait_for(lambda: (lambda c: c if c and not c["can"] else None)(plan(ask16).get("pie")), 20)
        cs16 = ask(ports["pie"], "POST", "/api/settings", {"module": "downloads", "key": "lowRoom", "value": True})[0]
        plan16 = wait_for(lambda: (lambda cs: cs if cs.get("pie", {}).get("can") and cs["pie"].get("low") else None)(plan(ask16)), 20)
        check("Low storage: pie with 1 GB and 400 KB free can't take a share; allowed (its setting), it takes 400 KB (down to 1 GB free), pi and rhubarb the rest",
              bool(short16) and "of room" in short16.get("why", "") and cs16 == 200 and bool(plan16) and plan16["pie"]["share"] == 400000
              and plan16["pi"]["share"] == plan16["rhubarb"]["share"] == 1300000, (short16, plan16))
        code, a = dl(pi, "add", {"torrent": b64(raw16), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e16 = entry(a.get("id")) if code == 200 else {}
        counts16 = {p["device"]: p["pieces"][1] - p["pieces"][0] for p in e16.get("parts", [])}
        done16 = wait_for(lambda: entry(e16["id"]) is None and (cluster_has(h16) or {}).get("percentDone") == 1, 120) if e16 else None
        check("...split so (pie 6 pieces of 64 KB, pi and rhubarb 20 each), then on pi byte for byte",
              code == 200 and counts16 == {"pi": 20, "rhubarb": 20, "pie": 6} and bool(done16)
              and same(os.path.join(movies, "Low Room Film.mkv"), os.path.join(swarm, h16, "Low Room Film.mkv")), (a, counts16))
        os.remove(os.path.join(tmp, "pie-state", "sim-room"))
        ask(ports["pie"], "POST", "/api/settings", {"module": "downloads", "key": "lowRoom", "value": False})

        # 12. Stopping the split of a torrent pi's Transmission began (the user, 2026-12-14: "when you hit stop splitting,
        # don't delete what's there, just have it finish copying" -> "Copy them, then pi goes on")
        raw17, h17, files17 = make_torrent(swarm, "Begun Slowly", [("a.mkv", 2000000), ("b.mkv", 2000000)], pl=65536)
        slow17 = os.path.join(swarm, "slow-" + h17)
        open(slow17, "w").close()
        tr_ask(pi_tr, "torrent-add", {"metainfo": b64(raw17), "download-dir": movies})
        begun17 = wait_for(lambda: 0.02 < ((cluster_has(h17) or {}).get("percentDone") or 0) < 0.3, 30, 0.05)
        code, a = dl(pi, "split", {"hash": h17})
        e17 = entry(a.get("id")) if code == 200 else {}
        partway17 = wait_for(lambda: (lambda d: d if d and all(0.1 < p["pct"] < 0.8 for p in d["parts"]) else None)(entry(e17["id"])), 60, 0.2) if e17 else None
        code2, a2 = dl(pi, "unsplit", {"id": e17.get("id")})
        heard17 = set()  # (pi's last 20 events, read as it goes: a part done with its share just then says nothing)
        told17 = wait_for(lambda: heard17.update(events()) or (lambda d: d if d and all(p["state"] != "downloading" for p in d["parts"]) else None)(entry(e17["id"])),
                          30, 0.3) if e17 else None
        if os.path.exists(slow17):
            os.remove(slow17)
        fin17 = wait_for(lambda: heard17.update(events()) or (entry(e17["id"]) is None and (cluster_has(h17) or {}).get("percentDone") == 1), 120, 0.3) if e17 else None
        gone17 = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-downloads", e17["id"] + ".p")) for n in ("pi", "pie", "rhubarb")), 30) if e17 else None
        has17 = sorted(t for t in heard17 if t.startswith("Begun Slowly: ") and "of its share to copy to pi" in t)
        bytes17 = [same(os.path.join(movies, *r.split("/")), os.path.join(swarm, h17, *r.split("/"))) for r, _ in files17]
        check("A torrent pi's Transmission began, split, then stopped partway: the computers stop and copy what they have to pi, then its Transmission downloads the rest",
              bool(begun17) and code == 200 and bool(partway17) and code2 == 200 and "isn't split any more" in a2.get("message", "") and bool(told17)
              and bool(has17) and bool(fin17) and bool(gone17) and all(bytes17),
              dict(begun=bool(begun17), split=a, partway=bool(partway17), unsplit=a2, told=bool(told17), said=has17, fin=bool(fin17), gone=bool(gone17),
                   same=bytes17, now=e17 and entry(e17["id"]), tr=cluster_has(h17)))

        # ...and one kept on with after all (the user, 2026-12-22): it stays in pi's Transmission, paused, while each
        # computer downloads the rest of its own share
        raw24, h24, files24 = make_torrent(swarm, "Begun Kept", [("a.mkv", 2000000), ("b.mkv", 2000000)], pl=65536)
        slow24 = os.path.join(swarm, "slow-" + h24)
        open(slow24, "w").close()
        tr_ask(pi_tr, "torrent-add", {"metainfo": b64(raw24), "download-dir": movies})
        begun24 = wait_for(lambda: 0.02 < ((cluster_has(h24) or {}).get("percentDone") or 0) < 0.3, 30, 0.05)
        code, a = dl(pi, "split", {"hash": h24})
        e24 = entry(a.get("id")) if code == 200 else {}
        partway24 = wait_for(lambda: (lambda d: d if d and all(0.1 < p["pct"] < 0.6 for p in d["parts"]) else None)(entry(e24["id"])), 60, 0.2) if e24 else None
        code2, a2 = dl(pi, "unsplit", {"id": e24.get("id")})
        cut24 = wait_for(lambda: (lambda d: d if d and d.get("canKeep") and any(p["state"] != "downloading" for p in d["parts"]) else None)(entry(e24["id"])), 30, 0.2) if e24 else None
        code3, a3 = dl(pi, "keepSplit", {"id": e24.get("id")})
        back24, in24 = entry(e24.get("id")) or {}, cluster_has(h24) or {}
        if os.path.exists(slow24):
            os.remove(slow24)
        whole24 = [False]

        def done24():
            d = entry(e24["id"])
            if d and not d.get("unsplit") and all(p["pct"] >= 1 for p in d["parts"]):
                whole24[0] = True  # (each has all of its share: not the rest by pi's Transmission)
            return d is None and (cluster_has(h24) or {}).get("percentDone") == 1
        fin24 = wait_for(done24, 120, 0.2) if e24 else None
        gone24 = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-downloads", e24["id"] + ".p")) for n in ("pi", "pie", "rhubarb")), 30) if e24 else None
        bytes24 = [same(os.path.join(movies, *r.split("/")), os.path.join(swarm, h24, *r.split("/"))) for r, _ in files24]
        check("A torrent pi's Transmission began, split, stopped, then Keep splitting: it waits there, and each computer downloads all of its share after all; then it's whole on pi",
              bool(begun24) and code == 200 and bool(partway24) and code2 == 200 and bool(cut24) and code3 == 200 and "is split again" in a3.get("message", "")
              and back24.get("fromTr") and not back24.get("unsplit") and in24.get("status") == 0 and whole24[0] and bool(fin24) and bool(gone24) and all(bytes24),
              dict(split=a, partway=bool(partway24), unsplit=a2, cut=cut24, keep=a3, back=back24, tr=in24, whole=whole24, fin=bool(fin24), gone=bool(gone24), same=bytes24,
                   now=e24 and entry(e24["id"])))

        # 13. Helping a slow one (the user, 2026-12-14: "allow computers to keep downloading the others shares if it
        # finishes and the others still are too slow" -> "Take over part of it", "Over 2 minutes left" (here: 3 s, its
        # speed seen 4 s first), "By pieces and by files"): rhubarb slow, by pieces
        for n in ports:
            with open(os.path.join(tmp, n + "-state", "sim-help"), "w") as f:
                f.write("3 4")
        raw18, h18, _ = make_torrent(swarm, "Slow Share.mkv", [(None, 3000000)], pl=65536)
        with open(os.path.join(swarm, "slow-%s-rhubarb" % h18), "w") as f:
            f.write("32768")  # (32 KB/s: a piece every 2 s, its 16 pieces 32 s)
        code, a = dl(pi, "add", {"torrent": b64(raw18), "folder": movies, "where": "freest", "split": "pieces", "after": "home"})
        e18, least18, took18, heard18 = (entry(a.get("id")) if code == 200 else {}), [99], set(), set()

        def done18():
            heard18.update(events())
            d = entry(e18["id"])
            if d:
                for p in d["parts"]:
                    if p["device"] == "rhubarb" and p.get("count") is not None:
                        least18[0] = min(least18[0], p["count"])
                    if p.get("took"):
                        took18.add(p["device"])
                return False
            return (cluster_has(h18) or {}).get("percentDone") == 1
        fin18 = wait_for(done18, 120, 0.3) if e18 else None
        said18 = sorted(t for t in heard18 | set(events()) if t.startswith("Slow Share.mkv: ") and "takes over" in t)
        check("Split by pieces, rhubarb slow: one done with its own share takes over pieces rhubarb hasn't begun; then on pi byte for byte",
              code == 200 and bool(said18) and least18[0] < 15 and took18 and "rhubarb" not in took18 and bool(fin18)
              and same(os.path.join(movies, "Slow Share.mkv"), os.path.join(swarm, h18, "Slow Share.mkv")), (said18, least18, took18, a))

        # ...by files: rhubarb's second file, not begun while it's on its first (at 40 KB/s), taken over
        raw19, h19, files19 = make_torrent(swarm, "Slow Season", [("e1.mkv", 600000), ("e2.mkv", 500000), ("e3.mkv", 400000), ("e4.mkv", 300000),
                                                                  ("e5.mkv", 200000), ("e6.mkv", 100000)])
        with open(os.path.join(swarm, "slow-%s-rhubarb" % h19), "w") as f:
            f.write("40000")
        code, a = dl(pi, "add", {"torrent": b64(raw19), "folder": shows, "where": "freest", "split": "files", "after": "home"})
        e19, files_of, heard19 = (entry(a.get("id")) if code == 200 else {}), {}, set()

        def done19():
            heard19.update(events())
            d = entry(e19["id"])
            if d:
                for p in d["parts"]:
                    files_of.setdefault(p["device"], set()).add(p.get("files"))
                return False
            return (cluster_has(h19) or {}).get("percentDone") == 1
        fin19 = wait_for(done19, 120, 0.3) if e19 else None
        said19 = sorted(t for t in heard19 | set(events()) if t.startswith("Slow Season: ") and "takes over" in t)
        check("Split by files, rhubarb slow: a whole file it hasn't begun taken over by one done with its own; every file on pi byte for byte",
              code == 200 and any("1 file" in t and "rhubarb's share" in t for t in said19) and files_of.get("rhubarb", set()) >= {2, 1} and bool(fin19)
              and all(same(os.path.join(shows, *r.split("/")), os.path.join(swarm, h19, *r.split("/"))) for r, _ in files19), (said19, files_of, a))
        for n in ports:
            os.remove(os.path.join(tmp, n + "-state", "sim-help"))

        # 5. Paused, going on, waiting while a computer records, removed
        raw5, h5, files5 = make_torrent(swarm, "Long One.mkv", [(None, 60000000)])
        code, a = dl(pi, "add", {"torrent": b64(raw5), "folder": movies, "where": "pie", "after": "home"})
        e5 = entry(a.get("id")) if code == 200 else None
        going = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 4, 30)
        dl(pi, "pause", {"id": e5["id"], "paused": True})
        paused = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 0, 20)
        dl(pi, "pause", {"id": e5["id"], "paused": False})
        again = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 4, 20)
        check("Chosen by name (pie); paused, and going on again", code == 200 and bool(going) and bool(paused) and bool(again), (a, own_has("pie", h5)))
        # (the user, 2026-12-14: "when you hit pause have an option to keep copying from the split computers" -> "All of
        # them": a download on one computer too)
        cp, ap = dl(pi, "pause", {"id": e5["id"], "paused": True, "copy": True})
        paused2 = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 0 and (entry(e5["id"]) or {}).get("pauseCopy"), 20)
        dl(pi, "pause", {"id": e5["id"], "paused": False})
        again2 = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 4 and not (entry(e5["id"]) or {}).get("pauseCopy"), 20)
        check("...paused to go on copying: it stops downloading there, what it has finished still copied to pi; then going on again",
              cp == 200 and "still copied" in ap.get("message", "") and bool(paused2) and bool(again2), (ap, entry(e5["id"])))
        hts["pie"][0]["recording"] = True
        waits = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 0 and any(p["free"] is False for p in entry(e5["id"])["parts"]), 30)
        hts["pie"][0]["recording"] = False
        on = wait_for(lambda: (own_has("pie", h5) or {}).get("status") == 4, 30)
        check("A computer that's recording pauses its downloads, and goes on after", bool(waits) and bool(on), entry(e5["id"]))
        part5 = os.path.join(movies, "Long One.mkv.part")  # (what pie has copied to pi so far, as it goes)
        had5 = wait_for(lambda: os.path.exists(part5), 30)
        code, a = dl(pi, "remove", {"id": e5["id"]})
        removed = wait_for(lambda: entry(e5["id"]) is None and not own_has("pie", h5) and not os.path.exists(os.path.join(tmp, "pie-downloads", e5["id"])), 30)
        check("Removed: off the list, pie's copy deleted, and what was copied to pi so far", code == 200 and bool(removed) and bool(had5) and not os.path.exists(part5),
              (a, bool(had5), os.path.exists(part5)))

        # 6. What's refused
        raw6, h6, _ = make_torrent(swarm, "Twice.mkv", [(None, 40000000)])
        code, a = dl(pi, "add", {"torrent": b64(raw6), "folder": movies, "where": "rhubarb"})
        code2, a2 = dl(pi, "add", {"torrent": b64(raw6), "folder": movies, "where": "pie"})
        code3, a3 = dl(pi, "add", {"torrent": b64(raw6), "folder": tmp, "where": "pie"})
        code4, a4 = dl(pi, "add", {"torrent": b64(raw1), "folder": movies, "where": "pie"})
        check("Refused: the same torrent twice, a folder outside the home, a torrent pi has already",
              code == 200 and code2 != 200 and "already" in a2.get("error", "") and code3 != 200 and "home" in a3.get("error", "") and
              code4 != 200 and "already" in a4.get("error", ""), (a2, a3, a4))
        code5, a5 = ask(pi, "PUT", "/api/downloads/piece?id=%s&part=0&r=0&at=0" % a.get("id"), data=b"x" * 10)
        check("...and a piece sent out of its computer's turn", code5 == 409 and a5.get("stop") is True, a5)
        dl(pi, "remove", {"id": a.get("id")})

        # 7. pi itself, when its own network's the least busy: straight into its Transmission
        procs["pi"].terminate()
        procs["pi"].wait(10)
        nets["pi"] = 1000
        start("pi")
        raw7, h7, _ = make_torrent(swarm, "Small.mkv", [(None, 300000)])
        ready = wait_for(lambda: {c["name"] for c in listing().get("computers", []) if c.get("heard")} >= {"pie", "rhubarb"}, 30)
        # (where the cluster's Transmission ran on pie, it moves to pi now pi's back: added once it runs there, as an
        # add in that gap finds no Transmission; the check failed that way on a busy PC, 2026-11-25)
        moved = wait_for(lambda: os.path.exists(os.path.join(tmp, "pi-state", "tr-running")) and tr_ask(pi_tr, "session-get") is not None, 60)
        code, a = dl(pi, "add", {"torrent": b64(raw7), "folder": movies, "where": "freest"})
        check("The most free network pi's own: added straight to its Transmission", bool(ready) and bool(moved) and code == 200 and wait_for(lambda: cluster_has(h7), 20) and
              not any(d["hash"] == h7 for d in listing().get("downloads", [])), a)
        idle = wait_for(lambda: not any(os.path.exists(os.path.join(tmp, n + "-state", "own-tr-running")) for n in ("rhubarb", "pi")), 60)
        still = {n: [t.get("name") for t in (tr_ask(own_port(n), "torrent-get", {}) or {}).get("torrents", [])]
                 for n in ("rhubarb", "pi") if os.path.exists(os.path.join(tmp, n + "-state", "own-tr-running"))} if not idle else {}
        check("A computer's own Transmission stops a while after its last download (pi's too)", bool(idle),
              (still, [(d.get("name"), d.get("state"), [(p["device"], p["state"]) for p in d.get("parts", [])]) for d in listing().get("downloads", [])]))
    finally:
        for p in procs.values():
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(10)
                except subprocess.TimeoutExpired:
                    p.kill()
        for n in ports:
            for m in ("tr-running", "own-tr-running"):
                f = os.path.join(tmp, n + "-state", m)
                if os.path.exists(f):
                    try:
                        os.kill(int(open(f).read()), 9)
                    except OSError:
                        pass
        if not all(results):
            print("---- the root helper was asked:\n" + "".join(open(log).readlines()[-20:]))
            for name in procs:
                print("---- %s's log:\n%s" % (name, "".join(logs.get(name, []))[-3000:]))
        time.sleep(0.5)
        shutil.rmtree(tmp, ignore_errors=True)
    print("%d/%d checks passed." % (sum(results), len(results)))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
