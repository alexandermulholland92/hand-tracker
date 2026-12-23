"""
downloads.py - Cluster module: torrents downloaded by any computer in the cluster, each on its own disk with a
Transmission of its own, copied as they go to the Pi that keeps Transmission's files (the home, pi) (the user, 2026-11-24:
"decentralize the transmission downloads from pi so any device can download and seed from that device and send it
to pi").

Their choices:
- Which computers: the Pis and the Windows PC (in its own Linux, Cluster-Linux), each on its own disk; and the phones
  in the cluster (the user, 2026-11-25: "both": a phone downloads for the cluster as a computer does, with the Cluster
  app's own Transmission, while it's charging unless "Download on battery" is on; and has an FTP link to pi's folders).
- Where a new download goes, chosen each time it's added: pi (the cluster's Transmission, as before), a computer by
  name, or "the computer with the most free network": the least busy network right now (what its own Wi-Fi or
  Ethernet received and sent over the last minute), among those free and with room on their disk for it (pi too:
  then it goes straight into the cluster's Transmission; networks within 50 KB/s of pi's count as as free, and pi
  is chosen then, as nothing has to be copied).
- Once it's on pi, chosen each time too: the computer keeps seeding it (pi has its own copy, which it doesn't seed),
  or pi takes over (pi's Transmission checks its copy and seeds it; once it has all of it, the computer's copy is
  deleted). A torrent kept seeding can be handed to pi later.
- pi's own torrents (the 51 it had) stay on pi, in the cluster's Transmission.
- One torrent split between computers (the user: "By files and pieces"): its files shared out (each computer's
  Transmission downloads only its own), or a big file shared out by pieces (libtorrent on each computer, as
  Transmission can't choose pieces; pieces.py beside this service), each part copied to pi and joined there.
- A torrent the cluster's Transmission has begun, split between computers too (the user, 2026-11-28: "is there a way
  to set already downloading torrents to be split by pieces between computers?" -> "yes build it"): pi's Transmission
  pauses it and keeps what it has; only the pieces it's still missing (of the files it wants) are shared out, by
  pieces (each part a list of pieces: STATE/want.txt for pieces.py and the phones' own libtorrent), each part copied
  into its own files on pi, then its Transmission checks them and goes on (seeding it once it has all of it).
- pi takes a share of a split too, either kind (the user, 2026-11-30: "when you split a download in transmission that
  pi is included as an option" -> both, "Automatically"): whenever it's free with room (for its share, and all of the
  download, which ends up on it), as the other computers do, with its own Transmission or pieces.py, in its own
  downloads folder; its part is then put in place on it as theirs are copied there (in turn), nothing sent.

How:
- Each computer with this module on runs a Transmission of its own for these (its address 127.0.0.1:9094, peers on
  51415), its downloads in a folder of its own (a Pi: ~/ht-cluster-downloads; the PC: %USERPROFILE%/Cluster/
  downloads), each torrent in a folder of its own there; started while it has any, stopped 5 minutes after the last.
  It says how it's doing to the home every 5 s (free or not, its room, how busy its network is, its torrents); the
  home answers with what it should have (each torrent, which of its files, paused or not, its turn to copy) and what
  to remove.
- Not while a computer records ("Download while its cameras run" off), is too hot or short of memory, or is on
  battery ("Download on battery" off; never under 30 %): its torrents wait, paused, meanwhile.
- Copying to pi: one computer at a time (pi's Wi-Fi), in short turns, each part in turn (the user, 2026-12-14: "copies
  pieces to pi from other computers as soon as they're downloaded" -> every split, "One at a time"; and "make a
  download that isn't split on another computer also copy as it goes"): the pieces it has finished that pi hasn't, as
  they're finished, while it still downloads; in 4 MB pieces, each tried again after a stall; a turn that stops goes
  on from where it got to. pi checks each piece against the torrent once all of it is there, and asks again later for
  one that came wrong. Files arrive as <name>.part, renamed once every part is there. pi never overwrites a file it
  has: that download fails instead, saying so. Paced (the user, 2026-12-16: "make the copies to pi warmup slowly
  instead of max speed and have the transfer rotation wait longer between copy swtiches" -> "1 minute", "5 minute
  turns, 10 second pause"): a computer's turn goes on for up to 5 minutes where another is waiting (else as long as it
  has pieces to send), then 10 s with none; each turn begins at 256 KB/s, twice that every 15 s, full speed after a
  minute. While pi's Transmission's turtle is on (Jellyfin playing: the turtle service turns it on), nothing is copied
  (the user: "Hold cluster work during play").
- Downloads on other computers, split or not, keep to pi's Transmission's presets (the user, 2026-12-16: "All split
  downloads should follow turtle mode and the other preset settings, such as seeding amount and peer limit" -> "One
  shared total"; 2026-12-17, those whole on one other computer too: "Yes add them to the shared limits too"): pi's
  Transmission and every part on every other computer together within its speed limits (the turtle's while it's on),
  its peers in all (each split's per-torrent peers shared between its computers), and its queues (how many download,
  and seed, at once: one waiting its place is paused on its computers, still copying what it has); uTP as pi's.
- Each download on other computers asks its trackers for more peers on its own button, and with "Ask for more peers"
  for every torrent (the user, 2026-12-16); each computer asks for its part.
- Its own Transmission's peers are kept few (40 in all, 20 a torrent, 2 downloading at once), as the router hung at
  200 (2026-11-20); uTP, DHT and local peer discovery off, as on pi; and no write cache (each piece on its disk as
  it's finished, to be copied then).
"""

import base64
import bisect
import collections
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

TITLE = "Downloads"
ORDER = 55
ON = True
EVERY = 5
WINDOWS = os.environ.get("HT_CLUSTER_PLATFORM") == "windows"
PHONE = os.environ.get("HT_CLUSTER_PLATFORM") in ("android", "ios")  # (the Cluster app on a phone: its own Transmission)
PLATFORMS = ("linux", "windows", "android", "ios")
SETTINGS = [
    {"key": "battery", "title": "Download on battery", "default": False},
    {"key": "recording", "title": "Download while its cameras run", "default": False},
    # (the user, 2026-12-14: "have a checkbox to allow downloads on low storage" -> a setting of each device's, and
    # "Both": it keeps only 1 GB free, and in a split, one short of room takes a share that fills it to that)
    {"key": "lowRoom", "title": "Allow downloads on low storage", "default": False},
]
OWN_PORT = 9094
OWN_PEER_PORT = 51415
PIECES_PORT = 51416  # (pieces.py's, libtorrent's own: the first part by pieces here; another at once, the next port up)
FRESH_S = 30  # (the home) a computer heard from this lately can be given a download, or its turn to copy
TURN_STALE_S = 90  # a computer copying says so this often (each piece) or loses its turn
STOP_IDLE_S = 300  # its own Transmission stopped this long after it last had a torrent
PIECE = 4 << 20
MAX_PIECE = 8 << 20
PIECE_TRIES = 6
PIECE_WAITS = (5, 10, 20, 30, 30)
RESERVE_MIN = 4 << 30  # room left on a computer's disk beyond a download: 4 GB, or a tenth of the disk
RESERVE_SHARE = 0.10  # (not on a phone: 4 GB there, the user's choice, 2026-11-25, as a tenth of a phone was most of its free room)
LOW_RESERVE = 10 ** 9  # (a computer allowed downloads on low storage: 1 GB kept free)
UNKNOWN_SIZE = 8 << 30  # (a magnet link's size before its file list comes: room for this much asked for)
# (no limit to how many computers a download is split between: the user, 2026-12-14, "there shouldnt be a limit")
HELP_LEFT_S = 120  # (a part with more than this left at its speed: one done with its own share takes over some of it)
HELP_WATCH_S = 30  # (once its speed has been seen this long)
HELPS = 1  # (what a computer says it can do: its part's pieces or files changed as it runs, its word saying which it's on)
HOT_C = 80
LOW_BATTERY = 30
MIN_MEMORY = 300 << 20
NET_WINDOW_S = 60
UNSPLIT_WAIT_S = 120  # (a split stopped) a computer whose word lists no pieces by then: only its whole files are copied
TIE_BYTES = 50000  # networks this close (bytes/s) count as as busy: the home first (nothing to copy), then the less busy
# how often a computer says how it's doing (its tick's every EVERY s; woken at once by a nudge): every 3 s, and a tap on
# the page told to the computers it concerns at once (the user, 2026-12-17, "Can you make cluster refresh updates
# faster?" -> "Taps and every 3 seconds")
BEAT_S = 3
# (a split's pieces copied to the home as they're finished, not once its part is: the user, 2026-12-14, "Can you have it
# so that a split download copies pieces to pi from other computers as soon as they're downloaded?" -> "Every split",
# and "One at a time": in short turns, each computer sending what it has finished since its last)
TURN_BYTES = 64 << 20  # a batch of a turn: what a computer has finished that the home hasn't, up to this much
# (paced, 2026-12-16: see above)
TURN_S = 300  # a computer's turn: batch after batch, this long at most where another computer is waiting
TURN_GAP_S = 10  # between one turn and the next: nothing copied
WARM_S = 60  # (a computer) each turn begins at WARM_START bytes a second, twice that every WARM_S / 4: full speed after WARM_S
WARM_START = 256 << 10
# (a computer, once warm) a piece holds about CHUNK_S seconds' worth at the speed its pieces have been going, MIN_CHUNK
# to MAX_PIECE: few answers waited for (the user, 2026-12-17: "why can't copies to pi go above 1.8mb?" -> "yes go ahead")
CHUNK_S = 5
MIN_CHUNK = 1 << 20
# (the home) the most the other computers copy to it a second, as the app offers (the user, 2026-12-17: "set max copy
# to pi speed with a dropdown menu listing different speeds" -> "Both lists together", "No limit" first): bytes
COPY_CAPS = [256 << 10, 512 << 10, 1 << 20, 2 << 20, 4 << 20, 5 << 20, 8 << 20, 10 << 20]
CHECK_WAIT_S = 30  # a piece that came wrong (read before its computer's Transmission wrote it out) is sent again after this,
CHECK_TRIES = 4  # at most so many times: then it's kept as it came (the home's Transmission checks it as it takes it over)
COPY_V = 2  # (what a computer says it copies by: 2, turns told apart by their number, the next given with the last piece)
OLD_COPY = False  # (the checks: a computer as one from before 2026-12-14 copies)
# (downloads on other computers, split or not, within pi's Transmission's presets, 2026-12-16/17: see above)
PRESETS_EVERY_S = 5  # (the home) pi's Transmission's presets and use read again this often
PRESETS_KEEP_S = 600  # (pi's Transmission not answering: its presets as last read kept this long)
SPEED_FLOOR = 1000  # a running split part's least share of a speed limit (bytes a second), or 2% of the limit
PEER_FLOOR = 2  # its least share of peers
HUNGRY = 0.7  # a part using this much of its share wants more; one using less, what it uses and half again
ASK_S = 120  # (the home) "Ask for more peers": its computers told so for this long (each asks once)
if os.environ.get("HT_CLUSTER_SIM_FAST"):  # (the checks)
    TURN_STALE_S, STOP_IDLE_S, NET_WINDOW_S, FRESH_S = 15, 20, 6, 15
    PIECE_WAITS = (1, 1, 1, 1, 1)
    EVERY, BEAT_S = 1, 1.5
    TURN_BYTES, CHECK_WAIT_S = 600000, 2
    TURN_S, TURN_GAP_S, WARM_S, PRESETS_EVERY_S = 4, 0.3, 0.4, 1
    OLD_COPY = bool(os.environ.get("HT_CLUSTER_SIM_OLD_COPY"))
HASH = re.compile(r"^[0-9a-f]{40}$")
ID = re.compile(r"^d[0-9a-f]{10}$")
PHYSICAL = re.compile(r"^(wlan|wlp|wl|eth|enp|eno|ens|enx|end)\w*$")

_lock = threading.RLock()
_beats = {}  # (the home) computer -> its last word
_reports = {}  # (the home) computer -> {(hash, a part by pieces or not): its torrent as it said} (rep_of)
# (the home) whose turn it is to copy: (download id, part); when it was told; when its turn began; no turn before rest
_turn = {"holder": None, "beat": 0.0, "told": None, "since": 0.0, "rest": 0.0}
_presets = {"at": 0.0, "ok": False}  # (the home) pi's Transmission's presets and use, as last read (read_presets)
_limits = {}  # (the home) (download id, part) -> what that part keeps to: {"down", "up": bytes a second or None, "peers", "utp"}
_limits_were = {}  # (the home) the same, as last worked out (what each was given, against what it uses)
_queued = {}  # (the home) downloads on other computers waiting their place in pi's queues (paused there) -> "download" or "seed"
_asks = {}  # (the home) download id -> when its trackers were last asked for more peers (its computers each ask once)
_saved = [0.0]  # (the home) when the list of downloads was last written out as pieces came (take_piece)
_seen = {}  # (the home) (download id, part) -> which pieces its computer had at its word before last, and at its last (bytes)
_needs = {}  # (the home) (download id, part, its priorities' version, ...) -> the pieces it copies (a number, a bit each)
_hashes = {}  # (the home) download id -> its pieces' SHA-1s (20 bytes each), from its torrent file
_wrong = {}  # (the home) download id -> {piece: [times it came wrong, when last]}
_starts = {}  # (the home) (download id, its number of files) -> where each file begins among the torrent's bytes
_checking = {}  # (the home) downloads with pieces being checked just now: id -> how many checks
_checks = collections.deque()  # (the home) pieces waiting to be checked (check_later): (node, entry, todo)
_checker = {"thread": None}
_home_cap = {"bps": None}  # (the home) its Copies at most (COPY_CAPS; None: no limit), as its list keeps it
_writing = {}  # (the home) downloads with a piece being written just now: id -> how many
_finishing = set()  # (the home) downloads being joined or handed to pi just now
_rates = {}  # (the home) (download id, part) -> [its speed while it downloads (bytes a second, smoothed), since when]
_dev = {"home": None, "homeAt": 0, "beat": 0, "lastHad": 0.0, "starting": False, "error": None, "answer": None,
        "pieces": None, "piecesAt": 0, "sets": False, "asked": {}, "utp": None}
_copy = {"thread": None, "what": None, "error": None, "rate": 0, "stop": False}
_net = collections.deque(maxlen=64)  # (t, rx, tx, mbit)
_sid = {}
_procs = {}  # (a computer) download id -> pieces.py's process
_ports = {}  # (a computer) download id -> its pieces.py's port


def phonesys():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if here not in sys.path:
        sys.path.insert(0, here)
    import phonesys as p

    return p


# ----- where things are -----
def apps_mod(node):
    m = node.modules.get("apps")
    return m.mod if m else None


def is_home(node):
    a = apps_mod(node)
    return bool(a and a.is_home(node))


def install_dir(node):
    return os.path.dirname(node.state_dir)


def downloads_dir(node):
    d = os.environ.get("HT_CLUSTER_OWN_DOWNLOADS") if node.simulate else None
    if d:
        return d
    if PHONE:
        return os.path.join(install_dir(node), "cluster-downloads")
    if WINDOWS:
        return os.path.join(install_dir(node), "downloads")
    return os.path.join(os.path.expanduser("~"), "ht-cluster-downloads")


def config_dir(node):
    d = os.environ.get("HT_CLUSTER_OWN_TR_CONFIG") if node.simulate else None
    if d:
        return d
    if PHONE:
        return os.path.join(node.state_dir, "own-transmission")
    if WINDOWS:
        return os.path.join(install_dir(node), "own-transmission")
    return os.path.join(os.path.expanduser("~"), ".local", "share", "ht-cluster", "own-transmission")


def own_port(node):
    return int(os.environ.get("HT_CLUSTER_OWN_TR_PORT", OWN_PORT)) if node.simulate else OWN_PORT


def meta_dir(node):
    return os.path.join(node.state_dir, "downloads")


def to_linux(node, p):
    """A path as its own Transmission sees it (the PC's: in its Linux, /mnt/c/...)."""
    if WINDOWS and not node.simulate:
        drive, rest = os.path.splitdrive(os.path.abspath(p))
        return "/mnt/%s%s" % (drive[:1].lower(), rest.replace("\\", "/"))
    return p


def from_linux(node, p):
    if WINDOWS and not node.simulate:
        m = re.match(r"^/mnt/([a-z])(/.*)?$", p or "")
        if m:
            return "%s:%s" % (m.group(1).upper(), (m.group(2) or "/").replace("/", "\\"))
    return p


def local_name(node, rel):
    """A torrent's file (its name as Transmission keeps it, under the download's folder) as this computer opens it. On
    the PC its Linux wrote it on Windows' drive, which keeps the characters Windows doesn't allow in names as others
    (U+F000 and up), so they're read so."""
    parts = rel.split("/")
    if WINDOWS and not node.simulate:
        parts = ["".join(chr(0xF000 + ord(c)) if c in '<>:"\\|?*' or ord(c) < 32 else c for c in p) for p in parts]
    return os.path.join(*parts)


# ----- torrents' own files -----
def bdecode(data):
    """A bencoded value -> (it, with byte strings as they are; the top dictionary's "info" value's span)."""
    pos = 0
    span = [None]

    def val(depth):
        nonlocal pos
        c = data[pos:pos + 1]
        if c == b"i":
            end = data.index(b"e", pos)
            n = int(data[pos + 1:end])
            pos = end + 1
            return n
        if c in (b"l", b"d"):
            pos += 1
            out = [] if c == b"l" else {}
            while data[pos:pos + 1] != b"e":
                if pos >= len(data):
                    raise ValueError("cut short")
                if c == b"l":
                    out.append(val(depth + 1))
                else:
                    k = val(depth + 1)
                    start = pos
                    v = val(depth + 1)
                    if depth == 0 and k == b"info":
                        span[0] = (start, pos)
                    out[k] = v
            pos += 1
            return out
        if c.isdigit():
            colon = data.index(b":", pos)
            n = int(data[pos:colon])
            pos = colon + 1 + n
            if pos > len(data):
                raise ValueError("cut short")
            return data[colon + 1:pos]
        raise ValueError("not a torrent")

    v = val(0)
    return v, span[0]


def text(b):
    return b.decode("utf-8", "replace") if isinstance(b, bytes) else str(b)


def safe_rel(rel):
    parts = rel.split("/")
    return bool(rel) and all(p and p not in (".", "..") and "\x00" not in p and "\\" not in p for p in parts) and len(rel) < 4000


def parse_meta(data):
    """A .torrent file's bytes -> {hash, name, files: [[its name under the folder, bytes]], pieceLength, pieces, size,
    padded, pads (its padding files' indexes: BEP 47's, a v2 hybrid's)}; ValueError if it isn't one this can take."""
    top, span = bdecode(data)
    if not isinstance(top, dict) or not isinstance(top.get(b"info"), dict) or not span:
        raise ValueError("That isn't a .torrent file.")
    info = top[b"info"]
    name = text(info.get(b"name.utf-8") or info.get(b"name") or b"")
    pl = int(info.get(b"piece length") or 0)
    pieces = info.get(b"pieces") or b""
    if not name or pl <= 0 or not pieces or len(pieces) % 20:
        raise ValueError("That torrent has no pieces this can read (a v2-only torrent?).")
    pads = []
    if isinstance(info.get(b"files"), list):
        files = []
        for f in info[b"files"]:
            path = f.get(b"path.utf-8") or f.get(b"path") or []
            rel = "/".join([name] + [text(p) for p in path])
            if b"p" in (f.get(b"attr") or b""):
                pads.append(len(files))
            files.append([rel, int(f.get(b"length") or 0)])
    else:
        files = [[name, int(info.get(b"length") or 0)]]
    for rel, _ in files:
        if not safe_rel(rel):
            raise ValueError("That torrent has a file name this won't write: %s" % rel[:80])
    return {"hash": hashlib.sha1(data[span[0]:span[1]]).hexdigest(), "name": name, "files": files, "pieceLength": pl,
            "pieces": len(pieces) // 20, "size": sum(f[1] for f in files), "padded": bool(pads), "pads": pads}


def parse_magnet(m):
    """A magnet link -> (its info hash, as 40 hex digits, its name or None); ValueError if it hasn't one."""
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(m).query)
    for xt in q.get("xt", []):
        if xt.lower().startswith("urn:btih:"):
            h = xt[9:]
            if len(h) == 32:
                try:
                    h = base64.b32decode(h.upper()).hex()
                except (ValueError, TypeError):
                    continue
            h = h.lower()
            if HASH.match(h):
                return h, (q.get("dn") or [None])[0]
    raise ValueError("That magnet link has no torrent's hash in it.")


# ----- its own Transmission's requests -----
def rpc(port, method, args=None, timeout=10):
    url = "http://127.0.0.1:%d/transmission/rpc" % port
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


def own(node, method, args=None, timeout=10):
    return rpc(own_port(node), method, args, timeout)


# (no write cache in its own Transmission: each piece on its disk as it's finished, where a split's are copied to the home
# then. Transmission keeps blocks in its memory (4 MB) and writes finished pieces out only every 6 minutes or as it
# needs room, so a piece read just after it was finished could read as zeros, 2026-12-14)
NO_CACHE = {"cache-size-mb": 0}


def own_no_cache(node):
    """Its own Transmission running from before (settings written before 2026-12-14) told so too, once."""
    if _dev.get("noCache"):
        return
    try:
        own(node, "session-set", NO_CACHE, timeout=5)
        _dev["noCache"] = True
    except (RuntimeError, OSError):
        pass


FIELDS = ["id", "hashString", "name", "percentDone", "status", "rateDownload", "rateUpload", "eta", "sizeWhenDone", "leftUntilDone",
          "peersConnected", "errorString", "metadataPercentComplete", "torrentFile", "wanted", "priorities", "uploadedEver", "downloadedEver",
          "downloadLimited", "downloadLimit", "uploadLimited", "uploadLimit", "peer-limit"]
OWN_PEERS = 20  # (its own Transmission's peers a torrent, where the home sets none)


# ----- this computer: free, room, network -----
def ready(node):
    """Whether this computer can run a Transmission of its own: a Pi with Transmission installed, the PC with its Linux
    set up, a phone always (the Cluster app's own, libtransmission in it: start_own asks the app)."""
    if node.simulate:
        return not os.environ.get("HT_CLUSTER_SIM_NO_OWN_TR")
    if PHONE:  # (looked for /usr/bin/transmission-daemon before, so a phone said "no Transmission here": the user, 2026-11-25)
        return True
    if WINDOWS:
        a = apps_mod(node)
        return bool(a and a.wsl_ready(node))
    return os.path.exists("/usr/bin/transmission-daemon")


def free(node):
    """(True, "") or (False, why not now)."""
    rig = node.modules.get("rig")
    if not node.setting("downloads", "recording") and rig and hasattr(rig.mod, "busy") and node.is_on("rig") and rig.mod.busy(node):
        return False, "recording"
    h = node.status_of("health") if node.modules.get("health") else {}
    if (h.get("tempC") or 0) >= HOT_C:
        return False, "too hot"
    mem = h.get("memory") or {}
    if mem.get("available") is not None and mem["available"] < MIN_MEMORY:
        return False, "short of memory"
    p = h.get("power") or {}
    if p.get("source") == "battery" and not p.get("charging"):
        if not node.setting("downloads", "battery"):
            return False, "on battery"
        if p.get("level") is not None and p["level"] < LOW_BATTERY:
            return False, "battery low"
    return True, ""


def room(node, path=None):
    """(free bytes, bytes kept free beyond any download) on the disk path is on (its downloads folder). 1 GB kept free
    where downloads on low storage are allowed (its setting)."""
    low = bool(node.setting("downloads", "lowRoom"))
    if node.simulate and os.environ.get("HT_CLUSTER_SIM_ROOM"):
        n = int(os.environ["HT_CLUSTER_SIM_ROOM"])
        try:  # (the checks: a computer's room changed as it runs)
            with open(os.path.join(node.state_dir, "sim-room"), "r", encoding="utf-8") as f:
                n = int(f.read().strip())
        except (OSError, ValueError):
            pass
        return n, LOW_RESERVE if low else RESERVE_MIN
    p = path or downloads_dir(node)
    while p and not os.path.exists(p):
        up = os.path.dirname(p)
        if up == p:
            break
        p = up
    try:
        u = shutil.disk_usage(p or "/")
    except OSError:
        return 0, LOW_RESERVE if low else RESERVE_MIN
    return u.free, LOW_RESERVE if low else RESERVE_MIN if PHONE else max(RESERVE_MIN, int(u.total * RESERVE_SHARE))


def net_counters(node):
    if PHONE:  # (a phone: what Android counts, all its networks; its Wi-Fi's speed)
        n = phonesys().call("net")
        return (int(n["rx"]), int(n["tx"]), n.get("mbit")) if n.get("ok") and n.get("rx") is not None and n.get("rx") >= 0 else None
    if WINDOWS:
        try:
            sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
            import winsys
            n = winsys.net_bytes()
        except Exception:
            return None
        return (n["rx"], n["tx"], n.get("mbit")) if n else None
    try:
        with open("/proc/net/dev", "r", encoding="utf-8") as f:
            lines = f.read().splitlines()[2:]
    except OSError:
        return None
    rx = tx = 0
    for line in lines:
        name, _, rest = line.partition(":")
        if PHYSICAL.match(name.strip()):
            f = rest.split()
            rx += int(f[0])
            tx += int(f[8])
    return rx, tx, None


def sample_net(node):
    c = net_counters(node) if not node.simulate else None
    if c:
        if _net and (c[0] < _net[-1][1] or c[1] < _net[-1][2]):
            _net.clear()  # (counters started again)
        _net.append((time.time(), c[0], c[1], c[2]))


def net_busy(node):
    """Bytes a second its own network moved (received and sent) over the last minute, and its link (Mbit/s) if known."""
    if node.simulate:
        return int(os.environ.get("HT_CLUSTER_SIM_NET") or 0), None
    now = time.time()
    pts = [p for p in _net if now - p[0] <= NET_WINDOW_S + 6]
    if len(pts) < 2 or pts[-1][0] - pts[0][0] < 4:
        return None, None
    a, b = pts[0], pts[-1]
    return int((b[1] - a[1] + b[2] - a[2]) / (b[0] - a[0])), b[3]


# ----- this computer: its own Transmission -----
def write_settings(node):
    """Its own Transmission's settings, before it starts (it writes them itself as it stops)."""
    d = config_dir(node)
    os.makedirs(d, exist_ok=True)
    os.makedirs(downloads_dir(node), exist_ok=True)
    path = os.path.join(d, "settings.json")
    try:
        with open(path, "r", encoding="utf-8") as f:
            s = json.load(f)
    except (OSError, ValueError):
        s = {}
    for k, v in (("peer-limit-global", 40), ("peer-limit-per-torrent", 20), ("download-queue-enabled", True), ("download-queue-size", 2)):
        s.setdefault(k, v)
    s.update({"rpc-enabled": True, "rpc-port": own_port(node), "rpc-bind-address": "0.0.0.0" if WINDOWS else "127.0.0.1",
              "rpc-whitelist-enabled": True, "rpc-whitelist": "127.0.0.1,::1", "rpc-authentication-required": False,
              "rpc-host-whitelist-enabled": False, "download-dir": to_linux(node, downloads_dir(node)), "incomplete-dir-enabled": False,
              "rename-partial-files": True, "peer-port": OWN_PEER_PORT, "peer-port-random-on-start": False, "utp-enabled": False,
              "dht-enabled": False, "lpd-enabled": False, "pex-enabled": True, "seed-queue-enabled": False, "ratio-limit-enabled": False,
              "idle-seeding-limit-enabled": False, "start-added-torrents": True, "umask": "022", "watch-dir-enabled": False,
              "preallocation": 0 if WINDOWS else 1, "cache-size-mb": NO_CACHE["cache-size-mb"]})
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(s, f, indent=4, sort_keys=True)
    os.replace(path + ".new", path)


def own_running(node):
    if node.simulate:
        return os.path.exists(os.path.join(node.state_dir, "own-tr-running"))
    if PHONE:
        return bool(phonesys().call("transmission-running").get("running"))
    if WINDOWS:
        return wsl_own_running(node)
    code, out, _ = node.run(["systemctl", "is-active", "ht-cluster-own-transmission"], 10)
    return out.strip() == "active"


def start_own(node):
    if _dev["starting"]:
        return
    _dev["starting"] = True

    def go():
        try:
            write_settings(node)
            if WINDOWS and not node.simulate:
                why = start_wsl_own(node)
                a = {"ok": not why, "error": why}
            elif PHONE and not node.simulate:  # (the app's own: libtransmission in it)
                a = phonesys().call("transmission-start", {"config": config_dir(node)})
            else:
                a = node.root("own-transmission-start", timeout=120)
            if not a.get("ok"):
                _dev["error"] = "Its own Transmission didn't start: %s" % a.get("error")
                node.event("downloads", _dev["error"], bad=True)
                return
            for _ in range(60):  # (answering)
                try:
                    own(node, "session-get", {"fields": ["version"]}, timeout=3)
                    break
                except (RuntimeError, OSError):
                    time.sleep(1)
            _dev["error"] = None
            _dev["lastHad"] = time.time()
            node.event("downloads", "This computer's own Transmission started (for the cluster's downloads).")
        finally:
            _dev["starting"] = False
    threading.Thread(target=go, daemon=True).start()


def stop_own(node, why):
    if WINDOWS and not node.simulate:
        stop_wsl_own(node)
    elif PHONE and not node.simulate:
        phonesys().call("transmission-stop")
    else:
        node.root("own-transmission-stop", timeout=180)
    node.event("downloads", "This computer's own Transmission stopped (%s)." % why)


# (the PC: its own Transmission in Cluster-Linux, through windows/transmission.sh as apps.py runs the cluster's)
def wsl_pid_file(node):
    return os.path.join(node.state_dir, "own-transmission-wsl.pid")


def wsl_own_running(node):
    p = _dev.get("proc")
    if p is not None and p.poll() is None:
        return True
    try:
        with open(wsl_pid_file(node), "r", encoding="utf-8") as f:
            pid = int(f.read().split()[0])
    except (OSError, ValueError, IndexError):
        return False
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    import winsys
    if os.path.getmtime(wsl_pid_file(node)) < time.time() - winsys.uptime() or (winsys.exe_of(pid) or "").lower() != "wsl.exe":
        try:
            os.remove(wsl_pid_file(node))
        except OSError:
            pass
        return False
    return True


def start_wsl_own(node):
    a = apps_mod(node)
    log = os.path.join(node.state_dir, "own-transmission-wsl.log")
    try:
        if os.path.getsize(log) > 1 << 20:
            os.replace(log, log + ".1")
    except OSError:
        pass
    with open(log, "ab") as f:
        f.write(("%s starting\n" % time.strftime("%Y-%m-%d %H:%M:%S")).encode())
        f.flush()
        p = subprocess.Popen(a.wsl_cmd(node, ["own-start", to_linux(node, config_dir(node))]), stdout=f, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, env=dict(os.environ, WSL_UTF8="1"), creationflags=0x08000000 | 0x00000200)
    _dev["proc"] = p
    with open(wsl_pid_file(node), "w", encoding="utf-8") as f:
        f.write("%d\n" % p.pid)
    for _ in range(90):
        if p.poll() is not None:
            return "it ended at once: %s" % a.last_said(log)
        try:
            with open(log, "rb") as f:
                if b"transmission.sh: own running" in f.read()[-4000:]:
                    return None
        except OSError:
            pass
        time.sleep(1)
    return "it didn't start within 90 s: %s" % a.last_said(log)


def stop_wsl_own(node):
    a = apps_mod(node)
    a.wsl_call(node, ["own-stop"], 180)
    p = _dev.get("proc")
    if p is not None:
        try:
            p.wait(30)
        except subprocess.TimeoutExpired:
            p.kill()
        _dev["proc"] = None
    try:
        os.remove(wsl_pid_file(node))
    except OSError:
        pass


# ----- this computer: its part of the cluster's downloads -----
def find_home(node):
    now = time.time()
    if _dev["home"] and now - _dev["homeAt"] < 120:
        return _dev["home"]
    a = apps_mod(node)
    home = a.find_home(node) if a else apps_home(node)
    if home:
        _dev.update(home=home, homeAt=now)
    return home


def apps_home(node):
    """The Pi that keeps Transmission's files, as apps.py finds it (for a phone, which doesn't run that module)."""
    for fresh in (False, True):
        for p in node.cluster(fresh=fresh):
            a = next((m for m in p["node"].get("modules", []) if m["name"] == "apps"), None)
            if a and a.get("on") and (a.get("status") or {}).get("home"):
                return {"name": p["name"], "target": p["target"]}
    return None


def own_torrents(node, fields=FIELDS):
    try:
        return own(node, "torrent-get", {"fields": fields}, timeout=15).get("torrents") or []
    except (RuntimeError, OSError):
        return None


def wanted_files(w, n):
    """The files (of n) its own Transmission should download: those this computer was given, but for those not
    downloaded (their priority Don't download)."""
    files = w.get("files")
    mine = set(range(n)) if files is None else set(files) if isinstance(files, list) else set()
    return mine - set(w.get("skip") or [])


def wanted_ok(w, t):
    """Whether its own Transmission downloads just the files this computer was given."""
    files = w.get("files")
    flags = [bool(x) for x in (t.get("wanted") or [])]
    if files is None and not w.get("skip"):
        return all(flags)
    if not isinstance(files, (list, type(None))) or not flags:
        return False
    mine = wanted_files(w, len(flags))
    return all(f == (i in mine) for i, f in enumerate(flags))


def report(t, w, done=None, bits=None):
    """Its torrent as the home hears it (done: how far each of its files has got, where the home asked; bits: which
    pieces it has, where its split was stopped). ver: the version of its files it was told, which its Transmission
    downloads (wantedOk)."""
    out = {"hash": t["hashString"].lower(), "name": t.get("name"), "pct": t.get("percentDone") or 0, "status": t.get("status"),
           "down": t.get("rateDownload") or 0, "up": t.get("rateUpload") or 0, "eta": t.get("eta"), "size": t.get("sizeWhenDone") or 0,
           "left": t.get("leftUntilDone"), "peers": t.get("peersConnected"), "error": t.get("errorString") or "",
           "meta": t.get("metadataPercentComplete"), "upEver": t.get("uploadedEver") or 0, "downEver": t.get("downloadedEver") or 0,
           "wantedOk": wanted_ok(w, t) if w else None, "ver": int((w or {}).get("ver") or 0)}
    if done is not None:
        out["fileDone"] = done
    if bits is not None:
        out["bits"] = bits
    return out


def device_tick(node):
    now = time.time()
    if now - _dev["beat"] < BEAT_S:
        return
    _dev["beat"] = now
    home = find_home(node)
    if not home:
        return
    if home["name"] == node.name and not is_home(node):  # (it was the home a moment ago: found again)
        _dev["home"] = None
        return
    running = own_running(node)
    if running:
        own_no_cache(node)
    else:
        _dev["noCache"] = False
    torrents = own_torrents(node) if running else []
    if torrents is None:
        torrents, running = [], False
    last = _dev["answer"] or {}
    # (its Transmission's torrents and its parts by pieces apart: one computer may have both of one download, its
    # Transmission's copy stopped to copy what it has, and a part by pieces of the rest of it, 2026-12-16)
    wants = {w["hash"]: w for w in last.get("want") or [] if w.get("hash") and not w.get("pieces")}
    piece_wants = {w["hash"]: w for w in last.get("want") or [] if w.get("hash") and w.get("pieces")}
    ok, why = free(node)
    _dev["free"] = (ok, why)
    have_room, reserve = room(node)
    busy, mbit = net_busy(node)
    # (how far each file has got, for the torrents whose files are looked at in the app just now; and which pieces it
    # has, for each it's downloading: those finished are copied to the home as they are)
    done, bits = {}, {}
    asked = [h for h, w in wants.items() if (w.get("stats") or w.get("bits")) and any(t["hashString"].lower() == h for t in torrents)]
    if asked:
        try:
            fields = ["hashString"] + (["fileStats"] if any(wants[h].get("stats") for h in asked) else []) + \
                (["pieces"] if any(wants[h].get("bits") for h in asked) else [])
            for t in own(node, "torrent-get", {"ids": asked, "fields": fields}, timeout=15).get("torrents") or []:
                h = t["hashString"].lower()
                if (wants.get(h) or {}).get("stats"):
                    done[h] = [int(s.get("bytesCompleted") or 0) for s in t.get("fileStats") or []]
                if (wants.get(h) or {}).get("bits") and isinstance(t.get("pieces"), str):
                    bits[h] = t["pieces"]
        except (RuntimeError, OSError):
            pass
    words = {"worker": node.name, "ready": ready(node), "free": ok, "why": why, "room": have_room, "reserve": reserve, "net": busy,
             "mbit": mbit, "pieces": pieces_ready(node), "sets": piece_sets(node), "running": running, "error": _dev["error"],
             "lowRoom": bool(node.setting("downloads", "lowRoom")), "helps": HELPS,
             "torrents": [report(t, wants.get(t["hashString"].lower()), done.get(t["hashString"].lower()), bits.get(t["hashString"].lower())) for t in torrents],
             "copying": {"what": _copy["what"], "rate": _copy["rate"], "error": _copy["error"]} if _copy["what"] or _copy["error"] else None}
    if not OLD_COPY:
        words["copyV"] = COPY_V
    words["torrents"] += pieces_reports(node, piece_wants)
    # (what the home asked for at its last word: each new torrent's own file, its files as Transmission names them)
    meta, files = {}, {}
    for h in last.get("needMeta") or []:
        t = next((x for x in torrents if x["hashString"].lower() == h), None)
        if t and (t.get("metadataPercentComplete") or 0) >= 1 and t.get("torrentFile"):
            try:
                with open(from_linux(node, t["torrentFile"]), "rb") as f:
                    meta[h] = base64.b64encode(f.read()).decode()
            except OSError:
                pass
    need_files = [h for h in last.get("needFiles") or [] if any(x["hashString"].lower() == h for x in torrents)]
    if need_files:
        got = own(node, "torrent-get", {"ids": need_files, "fields": ["hashString", "files", "metadataPercentComplete"]}, timeout=20).get("torrents") or []
        for t in got:
            if (t.get("metadataPercentComplete") or 0) >= 1:
                files[t["hashString"].lower()] = [[f["name"], f["length"]] for f in t.get("files") or []]
    words.update(meta=meta, files=files)
    if home["name"] == node.name:  # (the home's own share of a split: its word taken here, as another computer's is)
        code, a = 200, take_word(node, words)
    else:
        code, a = node.ask(home["target"], "POST", "/api/action", {"module": "downloads", "action": "beat", "args": words}, timeout=20)
    if code != 200 or not isinstance(a, dict) or not a.get("ok"):
        if code == 400 or code == 404:  # (the home moved, or isn't running this yet)
            _dev["home"] = None
        return
    _dev["answer"] = a
    reconcile(node, home, a, torrents, running, ok)


def reconcile(node, home, a, torrents, running, ok):
    wants = [w for w in a.get("want") or [] if w.get("hash") and ID.match(str(w.get("id") or ""))]
    drops = [d for d in a.get("drop") or [] if HASH.match(str(d.get("hash") or ""))]
    have = {t["hashString"].lower(): t for t in torrents}
    tr_wants = [w for w in wants if not w.get("pieces")]
    if not running:
        _dev["utp"] = None  # (its Transmission starts with uTP off: set again once it runs)
    if tr_wants or any(d["hash"] in have and (d.get("what") or "all") in ("tr", "all") for d in drops):
        _dev["lastHad"] = time.time()
        if not running:
            if ready(node):
                start_own(node)
            return
    # (uTP as pi's Transmission has it, for a download's part, split or not: the home says so with its limits, 2026-12-16/17)
    utp = next((w["limits"]["utp"] for w in tr_wants if isinstance(w.get("limits"), dict) and isinstance(w["limits"].get("utp"), bool)), None)
    if utp is not None and utp != _dev["utp"]:
        try:
            own(node, "session-set", {"utp-enabled": utp}, timeout=5)
            _dev["utp"] = utp
        except (RuntimeError, OSError):
            pass
    for w in tr_wants:
        t = have.get(w["hash"])
        try:
            if not t:
                add_own(node, w, ok)
                continue
            if (t.get("metadataPercentComplete") or 0) >= 1:
                files = w.get("files")
                n = len(t.get("wanted") or [])
                if files == "none":
                    if any(t.get("wanted") or []):
                        own(node, "torrent-set", {"ids": [t["id"]], "files-unwanted": []})  # (an empty list: every file)
                elif not wanted_ok(w, t) and n:
                    want = wanted_files(w, n)
                    args = {"ids": [t["id"]]}
                    if want:  # (none: not sent, as an empty list is every file to Transmission)
                        args["files-wanted"] = sorted(want)
                    left = sorted(set(range(n)) - want)
                    if left:
                        args["files-unwanted"] = left
                    own(node, "torrent-set", args)
                if files != "none" and n:
                    set_own_priorities(node, w, t, n)
            stopped = t.get("status") == 0
            if (w.get("paused") or not ok) and not stopped:
                own(node, "torrent-stop", {"ids": [t["id"]]})
            elif not (w.get("paused") or not ok) and stopped:
                own(node, "torrent-start", {"ids": [t["id"]]})
            own_limits(node, w, t)
            key = "%s/%s" % (w["id"], w.get("part"))
            if w.get("announce") and _dev["asked"].get(key) != w["announce"]:  # ("Ask for more peers", once each time)
                _dev["asked"][key] = w["announce"]
                if not (w.get("paused") or not ok):
                    own(node, "torrent-reannounce", {"ids": [t["id"]]})
        except (RuntimeError, OSError) as e:
            _dev["error"] = "Its own Transmission: %s" % e
    for d in drops:
        what = d.get("what") or "all"
        if what in ("tr", "all"):
            t = have.get(d["hash"])
            if t:
                try:
                    own(node, "torrent-remove", {"ids": [t["id"]], "delete-local-data": bool(d.get("deleteData"))})
                except (RuntimeError, OSError):
                    continue
            if d.get("deleteData") and ID.match(str(d.get("id") or "")):
                shutil.rmtree(os.path.join(downloads_dir(node), d["id"]), ignore_errors=True)
        if what in ("pieces", "all") and ID.match(str(d.get("id") or "")):
            stop_pieces(node, d["id"], d.get("deleteData"))
    pieces_reconcile(node, home, [w for w in wants if w.get("pieces")], ok)
    go = next((w for w in wants if (w.get("copy") or {}).get("go")), None)
    if go and ok and not (_copy["thread"] and _copy["thread"].is_alive()):
        _copy.update(what=go["name"], error=None, rate=0, stop=False)
        _copy["thread"] = threading.Thread(target=copy_part, args=(node, home, go), daemon=True)
        _copy["thread"].start()
    elif not ok and _copy["thread"] and _copy["thread"].is_alive():
        _copy["stop"] = True
    if running and not tr_wants and not torrents and time.time() - _dev["lastHad"] > STOP_IDLE_S:
        stop_own(node, "no downloads for a while")


def own_limits(node, w, t):
    """Its own Transmission's torrent kept to what the home says: a download's part, within pi's Transmission's presets
    (its speeds, its peers; the user, 2026-12-16: "One shared total"); none said, no speed limit and its peers as ever."""
    lim = w.get("limits") if isinstance(w.get("limits"), dict) else {}
    want = {"downloadLimited": isinstance(lim.get("down"), (int, float)), "uploadLimited": isinstance(lim.get("up"), (int, float)),
            "peer-limit": max(1, int(lim.get("peers") or OWN_PEERS))}
    if want["downloadLimited"]:  # (in its speed units: kB, 1000 bytes)
        want["downloadLimit"] = max(1, int(round(lim["down"] / 1000.0)))
    if want["uploadLimited"]:
        want["uploadLimit"] = max(1, int(round(lim["up"] / 1000.0)))
    if all(t.get(k) == v for k, v in want.items()):
        return
    own(node, "torrent-set", dict(want, ids=[t["id"]]))


def set_own_priorities(node, w, t, n):
    """Its own Transmission's priorities for this computer's files of a torrent, as the home says (high, low; the rest
    normal), where they aren't so already."""
    want = {i: 1 for i in w.get("high") or []}
    want.update({i: -1 for i in w.get("low") or []})
    files = w.get("files")
    mine = [i for i in (range(n) if files is None else files if isinstance(files, list) else []) if i < n]
    now = t.get("priorities") or []
    if all((now[i] if i < len(now) else 0) == want.get(i, 0) for i in mine):
        return
    args = {"ids": [t["id"]]}
    for level, v in (("high", 1), ("low", -1), ("normal", 0)):
        these = [i for i in mine if want.get(i, 0) == v]
        if these:  # (an empty list is every file, to Transmission: not sent)
            args["priority-" + level] = these
    own(node, "torrent-set", args)


def add_own(node, w, ok):
    folder = os.path.join(downloads_dir(node), w["id"])
    os.makedirs(folder, exist_ok=True)
    args = {"download-dir": to_linux(node, folder), "paused": bool(w.get("paused") or not ok)}
    if w.get("meta"):
        args["metainfo"] = w["meta"]
        n = w.get("fileCount")
        if n and (isinstance(w.get("files"), list) or w.get("skip")):
            left = sorted(set(range(n)) - wanted_files(w, n))
            if left:
                args["files-unwanted"] = left
    elif w.get("magnet"):
        args["filename"] = w["magnet"]
    else:
        return
    got = own(node, "torrent-add", args, timeout=30)
    t = got.get("torrent-added") or got.get("torrent-duplicate") or {}
    node.event("downloads", "Downloading %s here, for the cluster." % (t.get("name") or w.get("name") or "a torrent"))


def read_part(node, base, rel, at, n, old=False):
    """n bytes of one of its part's files, from at: the file as its Transmission or libtorrent has it (<name>.part while
    it isn't all there, renamed as it's finished: either, looked for as it's read). What isn't on its disk yet reads as
    zeros (Transmission keeps pieces it has just finished in its memory a while): the home finds that piece wrong and
    asks for it again later."""
    path = os.path.join(base, local_name(node, rel))
    for p in (path, path + ".part", path):  # (renamed just as it was looked for: tried again)
        try:
            with open(p, "rb") as f:
                f.seek(at)
                data = f.read(n)
        except FileNotFoundError:
            continue
        if len(data) != n and old:
            raise RuntimeError("%s is shorter than it should be" % rel)
        return data + b"\0" * (n - len(data))
    raise RuntimeError("%s isn't here" % rel)


def copy_part(node, home, w):
    """This computer's part of a download, copied to the home in its turns: each the pieces it has finished that the
    home hasn't (their ranges of its files, as the home says), a piece at a time, from where the home says it got to (it
    says where to go on from after each; with the last, the next turn's where this computer's is next too). The home's
    own part is put in place so too, written straight into its files here. Each turn begins slowly (warm_rate: the user,
    2026-12-16, "make the copies to pi warmup slowly instead of max speed" -> "1 minute"), but for the home's own part,
    which crosses no network; keeps to the most the home says a second (cap_wait); and goes over one connection kept open,
    its pieces about CHUNK_S seconds' worth once warm (chunk_size: a new connection each piece began slowly again, and
    each small piece waited for its answer)."""
    keep = {}
    try:
        c = w["copy"]
        base = os.path.join(downloads_dir(node), w["id"]) if not w.get("pieces") else pieces_dir(node, w["id"])
        since, moved = time.time(), 0
        local = home["name"] == node.name
        pace = {"cap": cap_of(c), "free": 0.0, "speed": None}
        while c:
            ranges, names, k = c["ranges"], c["names"], None if OLD_COPY else c.get("k")
            r, at = c["from"]
            c = None
            while r < len(ranges):
                if _copy["stop"]:
                    return
                i, s, e = ranges[r]
                n = max(0, min(PIECE if local else chunk_size(time.time() - since, pace), e - s - at))
                data = read_part(node, base, names[str(i)], s + at, n, OLD_COPY) if n else b""
                q = "id=%s&part=%d&r=%d&at=%d" % (w["id"], int(w["part"]), r, at) + ("&b=%d" % k if k is not None else "")
                code, ans = None, None
                began = time.time()
                for t in range(PIECE_TRIES):
                    if home["name"] == node.name:  # (the home's own part: nothing sent)
                        code, ans = take_piece(node, w["id"], int(w["part"]), r, at, data, k)
                    else:
                        code, ans = node.ask(home["target"], "PUT", "/api/downloads/piece?" + q, data=data, timeout=120, keep=keep)
                    if code is not None and code < 500:
                        break
                    time.sleep(PIECE_WAITS[min(t, len(PIECE_WAITS) - 1)])
                took = time.time() - began
                if not isinstance(ans, dict) or not isinstance(ans.get("next"), list):
                    raise RuntimeError("%s didn't take it: %s" % (home["name"], (ans or {}).get("error") if isinstance(ans, dict) else ans))
                if code != 200 and ans.get("stop"):
                    raise RuntimeError(ans.get("error") or "stopped")
                r, at = ans["next"]
                more = ans.get("more")
                c = more if not OLD_COPY and isinstance(more, dict) and isinstance(more.get("ranges"), list) and isinstance(more.get("from"), list) \
                    and isinstance(more.get("names"), dict) else None
                if "cap" in ans:  # (the home's Copies at most, changed meanwhile)
                    pace["cap"] = cap_of(ans)
                moved += len(data)
                _copy["rate"] = int(moved / max(0.5, time.time() - since))
                if not local:
                    if len(data) >= 256 << 10 and took > 0:  # (how fast its pieces go: what the next one holds)
                        v = len(data) / took
                        pace["speed"] = v if pace["speed"] is None else 0.5 * pace["speed"] + 0.5 * v
                    warm_wait(since, moved)
                    cap_wait(pace, len(data), began)
    except (OSError, RuntimeError, ValueError, KeyError, TypeError) as e:
        _copy["error"] = "Copying %s to %s: %s" % (w.get("name"), home["name"], e)
        node.event("downloads", _copy["error"], bad=True)
    finally:
        close = getattr(node, "close_kept", None)
        if close:
            close(keep)
        _copy.update(what=None, rate=0)
        if not OLD_COPY:
            beat_soon(node)  # (its turn's over: the home hears so now, and whose is next)


WARM_K = 4.0 * math.log(2) / WARM_S  # (warm_rate's growth: twice as fast every WARM_S / 4)


def warm_rate(t):
    """How fast a turn copies t seconds into it: WARM_START bytes a second, twice that every WARM_S / 4 (256 KB/s, 512
    after 15 s, 1 MB/s after 30 s, 2 MB/s after 45 s); None (as fast as it goes) after WARM_S."""
    return None if t >= WARM_S else WARM_START * math.exp(WARM_K * t)


def warm_bytes(t):
    """What a turn may have sent t seconds into it, at warm_rate (its integral); no limit after WARM_S."""
    return float("inf") if t >= WARM_S else WARM_START * (math.exp(WARM_K * t) - 1) / WARM_K


def warm_chunk(t):
    """How much a turn sends at once t seconds into it: half a second's worth at warm_rate (64 KB at least), a whole
    PIECE once it's warm."""
    v = warm_rate(t)
    return PIECE if v is None else int(min(PIECE, max(64 << 10, v * 0.5)))


def chunk_size(t, pace):
    """How much a turn's piece holds t seconds into it: half a second's worth while it warms up (warm_chunk); then about
    CHUNK_S seconds' worth at the speed its pieces have been going (pace["speed"]), MIN_CHUNK to MAX_PIECE (the most a
    home takes, one from before too); and never more than a second's worth of the home's most (pace["cap"]), so a turn
    kept to it goes evenly."""
    if warm_rate(t) is not None:
        n = warm_chunk(t)
    else:
        n = min(MAX_PIECE, max(MIN_CHUNK, (pace.get("speed") or 0) * CHUNK_S))
    if pace.get("cap"):
        n = min(n, max(64 << 10, pace["cap"]))
    return int(n)


def cap_of(d):
    """The most a second a turn's word from the home says (bytes), or None (no limit, or a home from before)."""
    v = d.get("cap") if isinstance(d, dict) else None
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else None


def cap_wait(pace, n, began):
    """Keeps a turn to the home's most a second (pace["cap"], bytes; None: no limit): a piece of n bytes takes at least
    n / cap seconds, from when it began or when the one before may have ended, if later (told to stop: at once)."""
    cap = pace.get("cap")
    if not cap:
        pace["free"] = 0.0
        return
    pace["free"] = max(pace.get("free") or 0.0, began) + n / float(cap)
    while not _copy["stop"]:
        left = pace["free"] - time.time()
        if left <= 0:
            return
        time.sleep(min(1.0, left))


def warm_wait(since, moved):
    """Waits, in a turn's first WARM_S, till what it has sent (moved, since its turn began) is within warm_bytes (told to
    stop: at once)."""
    while not _copy["stop"]:
        t = time.time() - since
        if t >= WARM_S or warm_bytes(t) >= moved:
            return
        until = math.log(1 + moved * WARM_K / WARM_START) / WARM_K  # (when it may have sent that much)
        time.sleep(min(1.0, max(0.01, until - t)))


def beat_soon(node):
    """Its word said now, not at its next time (its turn to copy just ended, or the home says one has come)."""
    _dev["beat"] = 0
    m = (getattr(node, "modules", None) or {}).get("downloads")
    if m is not None:
        m.wake.set()


def act_nudge(node, args):
    """(a computer) The home says its turn to copy has come, or something changed on the page: its word said at once,
    and so it hears what (what to copy, a download paused, its files' priorities...)."""
    if not OLD_COPY:
        beat_soon(node)
    return {"ok": True}


# ----- this computer: a part of a big file, by pieces (pieces.py, with libtorrent) -----
def pieces_dir(node, did):
    return os.path.join(downloads_dir(node), did + ".p")


def pieces_ready(node):
    """Whether libtorrent's here, for pieces.py (looked at once an hour)."""
    now = time.time()
    if _dev["pieces"] is not None and now - _dev["piecesAt"] < 3600:
        return _dev["pieces"]
    sets = None  # (whether its parts take a list of pieces: pieces.py beside this does; a phone's app says)
    if node.simulate:
        ok = bool(os.environ.get("HT_CLUSTER_SIM_PIECES"))
    elif PHONE:  # (the app's own libtorrent, 2026-11-25: PiecesNative / ClusterPieces)
        a = phonesys().call("pieces-available")
        ok, sets = bool(a.get("available")), bool(a.get("sets"))
    elif WINDOWS:
        ok = os.path.exists(os.path.join(node.state_dir, "libtorrent-ok"))
    else:
        ok = node.run(["python3", "-c", "import libtorrent"], 30)[0] == 0
    _dev.update(pieces=ok, piecesAt=now, sets=ok if sets is None else ok and sets)
    return ok


def piece_sets(node):
    """Whether its parts by pieces can be a list of pieces (STATE/want.txt), as splitting a torrent the cluster's
    Transmission has begun needs: its pieces scattered through it (pieces.py since 2026-11-28; a phone's app as updated)."""
    return pieces_ready(node) and bool(_dev["sets"])


class PhonePart:
    """A part by pieces the app's own libtorrent runs (a phone: PhoneNative's / ClusterMember.swift's "pieces-start"),
    seen as pieces.py's process is: poll() None while it runs, wait(), kill(); named by its state folder."""

    def __init__(self, state):
        self.state = state

    def poll(self):
        return None if phonesys().call("pieces-running", {"state": self.state}).get("running") else 0

    def wait(self, timeout=None):
        until = time.time() + (timeout or 0)
        while self.poll() is None:
            if timeout is not None and time.time() > until:
                raise subprocess.TimeoutExpired("pieces", timeout)
            time.sleep(1)
        return 0

    def kill(self):
        phonesys().call("pieces-stop", {"state": self.state})


def pieces_cmd(node, args):
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    script = os.path.join(here, "pieces.py")
    if node.simulate:  # (the checks: their stand-in for it)
        return [sys.executable, os.environ.get("HT_CLUSTER_SIM_PIECES_SCRIPT") or script] + args
    if WINDOWS:
        a = apps_mod(node)
        return [a.wsl_exe(), "-d", a.WSL_DISTRO, "-u", "root", "--exec", "setpriv", "--reuid=1000", "--regid=1000", "--clear-groups",
                "nice", "-n", "10", "python3", to_linux(node, script)] + [to_linux(node, x) if os.path.isabs(x) else x for x in args]
    return ["nice", "-n", "10", "python3", script] + args


def pieces_state(node, did):
    try:
        with open(os.path.join(pieces_dir(node, did), ".pieces", "status.json"), "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def pieces_eta(st):
    """A part by pieces' time left (seconds), from the bytes it has left (pieces.py says) at its speed now; -1 while it
    can't tell (as Transmission's eta: a part with none said "under a minute left" all along, 2026-12-13)."""
    if st.get("done"):
        return 0
    left, down = st.get("left"), st.get("down") or 0
    return int(left / down) if isinstance(left, (int, float)) and down > 0 else -1


def pieces_reports(node, wants):
    """Its parts by pieces as the home hears them: how far, its bytes ("size": its pieces', "left": those it hasn't got;
    left 0 only once it has them all), which list of pieces it's on ("ver": as its want.txt said), the pieces it has
    and has part of ("bits", "busy")."""
    out = []
    for w in wants.values():
        if not w.get("pieces"):
            continue
        st = pieces_state(node, w["id"])
        if st:
            left = st.get("left") if isinstance(st.get("left"), (int, float)) and st.get("left") > 0 else None
            out.append({"hash": w["hash"], "name": w.get("name"), "pct": st.get("have", 0) / float(max(1, st.get("of") or 1)), "status": 6 if st.get("done") else 4,
                        "down": st.get("down") or 0, "up": st.get("up") or 0, "eta": pieces_eta(st), "size": int(st.get("wantBytes") or 0),
                        "left": 0 if st.get("done") else left, "peers": st.get("peers"), "error": st.get("error") or "", "meta": 1,
                        "upEver": st.get("upEver") or 0, "downEver": st.get("downEver") or 0, "wantedOk": True, "pieces": True,
                        "ver": int(st.get("ver") or 0), "alive": bool(_procs.get(w["id"]) and _procs[w["id"]].poll() is None)})
            # (which pieces it has, as a bitfield in base64, for how far each file has got: asked for while they're looked at)
            if (w.get("stats") or w.get("bits")) and isinstance(st.get("bits"), str):
                out[-1]["bits"] = st["bits"]
            if isinstance(st.get("busy"), list):
                out[-1]["busy"] = [int(k) for k in st["busy"][:200] if isinstance(k, int)]
    return out


def put_text(path, text):
    """A small file the part reads (control.json, prio.txt, want.txt) made to say text, if it doesn't already (empty
    text: no file): through path.new, else straight into it. On Windows a file the part's libtorrent in WSL has open
    just then can't be replaced (PermissionError), which stopped all of this computer's downloads' work for that
    round; it's tried again next round instead. -> whether it says it now."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            if f.read() == text and text:
                return True
    except OSError:
        if not text:
            return True
    if not text:
        try:
            os.remove(path)
            return True
        except OSError:
            return not os.path.exists(path)
    for _ in range(3):
        try:
            with open(path + ".new", "w", encoding="utf-8") as f:
                f.write(text)
            os.replace(path + ".new", path)
            return True
        except OSError:
            time.sleep(0.2)
    try:
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return True
    except OSError:
        return False


def pieces_reconcile(node, home, wants, ok):
    for w in wants:
        p = _procs.get(w["id"])
        alive = p is not None and p.poll() is None
        d = pieces_dir(node, w["id"])
        ctl = os.path.join(d, ".pieces")
        os.makedirs(ctl, exist_ok=True)
        # (paused or not; a part kept within pi's Transmission's presets: its speeds (bytes a second), peers and
        # uTP, 2026-12-16; and "Ask for more peers": when, its trackers asked once each time it changes)
        said = {"paused": bool(w.get("paused") or not ok)}
        lim = w.get("limits") if isinstance(w.get("limits"), dict) else {}
        for k in ("down", "up", "peers"):
            if isinstance(lim.get(k), (int, float)):
                said[k] = int(lim[k])
        if isinstance(lim.get("utp"), bool):
            said["utp"] = lim["utp"]
        if isinstance(w.get("announce"), (int, float)):
            said["announce"] = w["announce"]
        put_text(os.path.join(ctl, "control.json"), json.dumps(said))
        # (its pieces' priorities, where they aren't normal: "first end level" a line, read again by the part as it changes;
        # level 0, a piece only in files not downloaded, isn't fetched)
        put_text(os.path.join(ctl, "prio.txt"), "".join("%d %d %d\n" % (int(a), int(b), int(v)) for a, b, v in w.get("prio") or []))
        # (a list of pieces: those a torrent pi began is missing, or as pieces moved to or from another computer; else
        # FIRST to END. Read again by the part as it changes, its version said back, 2026-12-14)
        want = "".join("%d %d\n" % (int(a), int(b)) for a, b in w.get("want") or []) + ("ver %d\n" % int(w["ver"]) if w.get("ver") else "")
        if alive:
            put_text(os.path.join(ctl, "want.txt"), want)
            continue
        if not pieces_ready(node):
            continue
        tfile = os.path.join(ctl, "it.torrent")
        if w.get("meta"):
            with open(tfile, "wb") as f:
                f.write(base64.b64decode(w["meta"]))
        if not os.path.exists(tfile):
            continue  # (its file comes at the home's next word)
        put_text(os.path.join(ctl, "want.txt"), want)
        lo, hi = w["pieces"]
        taken = {_ports.get(k) for k, q in _procs.items() if k != w["id"] and q.poll() is None}
        _ports[w["id"]] = next(port for port in range(PIECES_PORT, PIECES_PORT + 64) if port not in taken)
        if PHONE and not node.simulate:  # (the app's own libtorrent runs it, as pieces.py would: the same files)
            a = phonesys().call("pieces-start", {"torrent": tfile, "folder": d, "first": int(lo), "end": int(hi), "state": ctl, "port": _ports[w["id"]]})
            if not a.get("ok"):
                _dev["error"] = "Its part by pieces didn't start: %s" % a.get("error")
                continue
            _procs[w["id"]] = PhonePart(ctl)
        else:
            log = open(os.path.join(ctl, "log.txt"), "ab")
            _procs[w["id"]] = subprocess.Popen(pieces_cmd(node, [tfile, d, str(int(lo)), str(int(hi)), ctl, "--port", str(_ports[w["id"]])]),
                                               stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                               creationflags=0x08000000 if os.name == "nt" else 0)
            log.close()
        _dev["lastHad"] = time.time()
    keep = {w["id"] for w in wants}
    for did in [k for k in _procs if k not in keep]:
        stop_pieces(node, did, False)


def stop_pieces(node, did, delete):
    p = _procs.pop(did, None) if did else None
    _ports.pop(did, None)
    ctl = os.path.join(pieces_dir(node, did), ".pieces") if did and ID.match(did) else None
    if ctl and os.path.isdir(ctl):  # (told to stop even where this service didn't start it: one from before it began again)
        put_text(os.path.join(ctl, "control.json"), json.dumps({"stop": True}))
    if p is not None and p.poll() is None:
        try:
            p.wait(30)
        except subprocess.TimeoutExpired:
            p.kill()
    elif p is None and ctl and delete:  # (one still running from before: given its next look at control.json first)
        try:
            if time.time() - os.path.getmtime(os.path.join(ctl, "status.json")) < 10:
                time.sleep(3)
        except OSError:
            pass
    if delete and did and ID.match(did):
        shutil.rmtree(pieces_dir(node, did), ignore_errors=True)


# ----- the home: the list of downloads on other computers -----
def book(node):
    mem = node.memory("downloads")
    if not isinstance(mem.get("list"), list):
        mem["list"] = []
    if not isinstance(mem.get("drops"), list):
        mem["drops"] = []
    if mem.get("copyV") != COPY_V:  # (its parts from before 2026-12-14: what each had copied, as pieces)
        with _lock:
            if mem.get("copyV") != COPY_V:
                for e in mem["list"]:
                    for idx, p in enumerate(e.get("parts") or []):
                        upgrade_part(e, idx, p)
                mem["copyV"] = COPY_V
                mem.save()
    return mem


def entry_of(mem, did):
    return next((e for e in mem["list"] if e["id"] == did), None)


def meta_path(node, did):
    return os.path.join(meta_dir(node), did + ".torrent")


def meta_b64(node, did):
    try:
        with open(meta_path(node, did), "rb") as f:
            return base64.b64encode(f.read()).decode()
    except OSError:
        return None


# ----- each file's priority (the user, 2026-11-30: "view the files in a torrent and change their priority levels";
# their answers: High, Normal and Low, plus Don't download; for downloads on other computers too, "each file's
# priority sent to the device downloading it") -----
LEVEL_PIECE = {"high": 7, "normal": 4, "low": 1, "skip": 0}  # (as libtorrent's piece priorities: 0 isn't downloaded)
WATCH_S = 30  # (a download's files looked at lately: its computers say how far each file has got)
_watch = {}  # (the home) download id -> when its files were last looked at
_levels_cache = {}  # (the home) (download id, part, its priorities' version, its pieces' version) -> that part's pieces' runs


def levels_of(e):
    """A download's files' priorities where they aren't normal: {file: "high" | "low" | "skip"}."""
    out = {}
    for k, v in (e.get("prio") or {}).items():
        if str(k).isdigit() and v in ("high", "low", "skip"):
            out[int(k)] = v
    return out


def skipped(e):
    return {i for i, v in levels_of(e).items() if v == "skip"}


def part_ranges(e, p):
    """What a part copies: its ranges as they were when its copying began (so a priority changed after can't move
    where it's got to), else as they are now."""
    return p["ranges"] if p.get("ranges") is not None else ranges_of(e, p)


def part_pieces(e, p):
    """A part by pieces: its pieces, as runs [first, end)."""
    return [list(r) for r in (p.get("want") or [p["pieces"]])]


def file_spans(e):
    """Each file's first byte in the torrent, and the pieces it's in: [(start, first piece, last piece)]."""
    pl, pos, out = e["pieceLength"], 0, []
    for _, ln in e["files"]:
        out.append((pos, pos // pl, (pos + ln - 1) // pl if ln else pos // pl - 1))
        pos += ln
    return out


def piece_levels(e, idx, p):
    """A part by pieces: its pieces' priorities where they aren't normal, as runs [first, end, level] (libtorrent's: 7
    high, 1 low, 0 not downloaded), each piece taking its files' highest; [] where all are normal."""
    lv = levels_of(e)
    if not lv or not e.get("files"):
        return []
    key = (e["id"], idx, e.get("prioVer", 0), p.get("ver", 0))
    if key in _levels_cache:
        return _levels_cache[key]
    pads = set(e.get("pads") or [])
    best = {}  # piece -> its highest file's level (only the pieces of files that aren't normal)
    spans = file_spans(e)
    for i, (_, a, b) in enumerate(spans):
        if i not in pads and b >= a and i in lv:
            v = LEVEL_PIECE[lv[i]]
            for k in range(a, b + 1):
                best[k] = max(best.get(k, -1), v)
    # (a piece one of those shares with a normal file: normal at least; only a file's first and last pieces are shared)
    for i, (_, a, b) in enumerate(spans):
        if i not in pads and b >= a and i not in lv:
            for k in (a, b):
                if k in best:
                    best[k] = max(best[k], 4)
    runs = []
    for lo, hi in part_pieces(e, p):
        for k in range(lo, hi):
            v = best.get(k, 4)
            if v == 4:
                continue
            if runs and runs[-1][1] == k and runs[-1][2] == v:
                runs[-1][1] = k + 1
            else:
                runs.append([k, k + 1, v])
    if len(_levels_cache) > 200:
        _levels_cache.clear()
    _levels_cache[key] = runs
    return runs


def file_lists(e, p):
    """A part's files by priority, where they aren't normal: {"skip": [...], "high": [...], "low": [...]}."""
    lv = levels_of(e)
    idx = p.get("files")
    mine = range(len(e.get("files") or [])) if idx is None else idx if isinstance(idx, list) else []
    out = {"skip": [], "high": [], "low": []}
    for i in mine:
        if lv.get(i) in out:
            out[lv[i]].append(i)
    return out


def ranges_of(e, p):
    """A part's ranges of the download's files: [[file, from, to]] (bytes in that file), in order. Never a padding
    file's (a v2 hybrid's: only zeros, which libtorrent doesn't even write; the home makes them as it finishes), nor
    one of a file not downloaded (its priority Don't download)."""
    files = e.get("files") or []
    pads = set(e.get("pads") or []) | skipped(e)
    if p.get("pieces"):
        pl = e["pieceLength"]
        starts, pos = [], 0
        for _, ln in files:
            starts.append(pos)
            pos += ln
        out = []
        for lo, hi in p.get("want") or [p["pieces"]]:  # (a list of pieces: what a torrent pi began is missing)
            b0, b1 = lo * pl, min(hi * pl, e["size"])
            i = max(0, bisect.bisect_right(starts, b0) - 1)
            while i < len(files) and starts[i] < b1:
                s, t = max(b0, starts[i]), min(b1, starts[i] + files[i][1])
                if s < t and i not in pads:
                    if out and out[-1][0] == i and out[-1][2] == s - starts[i]:  # (two runs of pieces one after the other)
                        out[-1][2] = t - starts[i]
                    else:
                        out.append([i, s - starts[i], t - starts[i]])
                i += 1
        return out
    idx = p.get("files")
    return [[i, 0, files[i][1]] for i in (idx if isinstance(idx, list) else range(len(files))) if i not in pads]


def part_size(e, p):
    return sum(t - s for _, s, t in part_ranges(e, p)) if e.get("files") else 0


def have_ranges(e, rs, bits):
    """A part's ranges [[file, from, to]] cut down to the pieces it has (bits: which, the first piece the top bit, as
    Transmission's "pieces" and pieces.py's "bits"): what of its share it can copy, when its split is stopped. A piece
    shared with another computer's file is copied by each for its own file, if each has it."""
    pl = e["pieceLength"]
    starts, pos = [], 0
    for _, ln in e["files"]:
        starts.append(pos)
        pos += ln
    has = lambda k: k >> 3 < len(bits) and bits[k >> 3] & (0x80 >> (k & 7))
    out = []
    for i, s, t in rs:
        a, b = starts[i] + s, starts[i] + t
        k = a // pl
        while k * pl < b:
            if not has(k):
                k += 1
                continue
            j = k
            while (j + 1) * pl < b and has(j + 1):
                j += 1
            x, y = max(a, k * pl), min(b, (j + 1) * pl)
            if x < y:
                out.append([i, x - starts[i], y - starts[i]])
            k = j + 1
    return out


# ----- a split's pieces copied to the home as they're finished, in short turns (2026-12-14) -----
# Sets of pieces as a number, a bit each, the first piece its top bit (a bitfield read as one number): what a part
# copies, what the home has of it, what its computer has.
def mask_of(bits, n):
    """A bitfield (bytes, the first piece the top bit, as Transmission's "pieces") -> a number of n bits."""
    nb = (n + 7) // 8
    b = bytes(bits[:nb])
    return int.from_bytes(b + b"\0" * (nb - len(b)), "big") >> (nb * 8 - n)


def bits_of(m, n):
    nb = (n + 7) // 8
    return ((m & ((1 << n) - 1)) << (nb * 8 - n)).to_bytes(nb, "big")


def bit(k, n):
    return 1 << (n - 1 - k)


def has(m, k, n):
    return (m >> (n - 1 - k)) & 1


def runs_mask(runs, n):
    """Runs of pieces [first, end) -> such a number."""
    b = bytearray((n + 7) // 8)
    for lo, hi in runs:
        lo, hi = max(0, int(lo)), min(n, int(hi))
        a, z = (lo + 7) >> 3, hi >> 3  # (whole bytes)
        ks = range(lo, hi) if a >= z else list(range(lo, a * 8)) + list(range(z * 8, hi))
        if a < z:
            b[a:z] = b"\xff" * (z - a)
        for k in ks:
            b[k >> 3] |= 0x80 >> (k & 7)
    return mask_of(b, n)


def mask_pieces(m, n):
    """The pieces in such a number, the first first."""
    while m:
        top = m.bit_length()
        q = ((~m) & ((1 << top) - 1)).bit_length()  # (this run of them ends there: its first piece's not in it)
        for k in range(n - top, n - q):
            yield k
        m &= (1 << q) - 1


def count_of(m):
    return bin(m).count("1")


def need_of(e, idx, p):
    """What a part copies: (its pieces, as a number; its ranges as spans of the torrent's bytes, [(from, to, file, its
    from in that file)] in order), kept while its priorities are as they were."""
    key = (e["id"], idx, p.get("device"), e.get("prioVer", 0), p.get("ranges") is not None, len(e.get("files") or []), p.get("ver", 0))
    got = _needs.get(key)
    if got is None:
        pl, starts = e["pieceLength"], starts_of(e)
        spans = sorted((starts[i] + s, starts[i] + t, i, s) for i, s, t in part_ranges(e, p) if t > s)
        runs = []
        for a, b, _, _ in spans:
            lo, hi = a // pl, (b - 1) // pl + 1
            if runs and lo <= runs[-1][1]:
                runs[-1][1] = max(runs[-1][1], hi)
            else:
                runs.append([lo, hi])
        if len(_needs) > 400:
            _needs.clear()
        got = _needs[key] = (runs_mask(runs, e["pieces"]), spans)
    return got


def portions(e, spans, k):
    """Piece k's bytes among a part's spans: [[file, from, to]] (in that file), in order."""
    pl = e["pieceLength"]
    a, b = k * pl, min((k + 1) * pl, e["size"])
    j = max(0, bisect.bisect_right(spans, (a, float("inf"))) - 1)
    out = []
    while j < len(spans) and spans[j][0] < b:
        x, y, i, s = spans[j]
        lo, hi = max(a, x), min(b, y)
        if lo < hi:
            out.append([i, s + lo - x, s + hi - x])
        j += 1
    return out


def got_of(e, p):
    """The pieces of a part the home has (its bytes of them), as a number."""
    try:
        return mask_of(base64.b64decode(p.get("got") or ""), e["pieces"])
    except (ValueError, TypeError):
        return 0


def set_got(e, p, m):
    p["got"] = base64.b64encode(bits_of(m, e["pieces"])).decode()


def regot(e, p, files):
    """A part given more files as it runs (taken over from a slow one, or downloaded after all): the pieces of theirs
    the home has of it so far had only its other files' bytes in them (a piece two files share), so they're copied again,
    all of its share of each; else the new files' bytes in them never came (2026-12-14)."""
    if not e.get("pieces") or not e.get("pieceLength") or not p.get("got"):
        return
    n, pl, starts, g = e["pieces"], e["pieceLength"], starts_of(e), got_of(e, p)
    for i in files:
        ln = e["files"][i][1]
        if ln:
            for k in range(starts[i] // pl, (starts[i] + ln - 1) // pl + 1):
                g &= ~bit(k, n)
    set_got(e, p, g)


def ready_of(e, idx, p, now):
    """The pieces a part's computer has finished that the home hasn't got: what its next turn copies. Those it said it
    had at its last two words (so on its disk a while: Transmission keeps a piece it has just finished in its memory),
    all of them once it's downloaded; from a computer that doesn't say which it has (from before 2026-12-13), none till
    then. One that came wrong lately waits a while (CHECK_WAIT_S, twice as long each time it has)."""
    if not e.get("files") or not e.get("pieces") or p["state"] not in ("downloading", "downloaded"):
        return 0
    n = e["pieces"]
    left = need_of(e, idx, p)[0] & ~got_of(e, p)
    if left and p["state"] != "downloaded":
        seen = _seen.get((e["id"], idx))
        left = left & mask_of(seen[0], n) & mask_of(seen[1], n) if seen and seen[0] is not None else 0
    for k, (times, at) in (_wrong.get(e["id"]) or {}).items():
        if left and now - at < CHECK_WAIT_S * 2 ** min(times - 1, 6) and k < n and has(left, k, n):
            left &= ~bit(k, n)
    return left


def start_batch(e, idx, p, now):
    """A part's next turn: the first of the pieces it has ready (ready_of), up to TURN_BYTES (one at least), as ranges of
    its files, with where each piece's bytes end among them (the home has the piece once that much has come)."""
    m = ready_of(e, idx, p, now)
    if not m:
        return False
    n = e["pieces"]
    spans = need_of(e, idx, p)[1]
    ranges, ends, total, empty = [], [], 0, 0
    for k in mask_pieces(m, n):
        por = portions(e, spans, k)
        size = sum(t - s for _, s, t in por)
        if not size:  # (none of its bytes are this part's after all: nothing to copy)
            empty |= bit(k, n)
            continue
        if ranges and total + size > TURN_BYTES:
            break
        for i, s, t in por:
            if ranges and ranges[-1][0] == i and ranges[-1][2] == s:
                ranges[-1][2] = t
            else:
                ranges.append([i, s, t])
        total += size
        ends.append([k, total])
    if empty:
        set_got(e, p, got_of(e, p) | empty)
    if not ranges:
        return False
    p["turns"] = p.get("turns", 0) + 1
    p["batch"] = {"k": p["turns"], "ranges": ranges, "ends": ends, "size": total, "pos": 0, "marked": 0}
    p["copied"] = [0, 0]
    return True


def copy_of(e, p):
    """What a computer's told to copy in its turn (as wants_for and take_piece's next say it)."""
    bt = p["batch"]
    return {"go": True, "k": bt["k"], "from": p["copied"], "ranges": bt["ranges"], "names": {str(i): e["files"][i][0] for i, _, _ in bt["ranges"]},
            "cap": _home_cap["bps"]}


def can_start(p, b):
    """Whether a part's next turn may begin: at once on a computer that tells turns apart (COPY_V); on one from before,
    once its word since its last turn ended says it isn't copying (lest the last piece of that turn, sent again as its
    answer was lost, be taken as the new one's)."""
    if (b.get("copyV") or 0) >= COPY_V:
        return True
    return b.get("at", 0) > (p.get("lastBatch") or {}).get("at", 0) and not (b.get("copying") or {}).get("what")


def settle(node, e, idx, p):
    """A part downloaded whose pieces the home all has: copied (not while a piece of its download is being checked: it may
    have come wrong)."""
    if p["state"] != "downloaded" or p.get("batch") or not e.get("pieces") or _checking.get(e["id"]) or need_of(e, idx, p)[0] & ~got_of(e, p):
        return False
    p["state"] = "copied"
    node.event("downloads", "%s: %s." % (e["name"], "its own part is in place" if p["device"] == node.name else
                                         "%s's part copied to %s" % (p["device"], node.name)))
    return True


def nudge(node, name):
    """A computer told its turn to copy has come (its word asked for now, not at its next: turns are short)."""
    if name == node.name:
        beat_soon(node)
        return

    def go():
        try:
            t = next((c["target"] for c in node.cluster() if c["name"] == name), None)
            if t:  # (one from before 2026-12-14 says it can't do that: it hears at its next word)
                node.ask(t, "POST", "/api/action", {"module": "downloads", "action": "nudge", "args": {}}, timeout=5)
        except Exception:
            pass
    threading.Thread(target=go, daemon=True).start()


def piece_hashes(node, e):
    """A download's pieces' SHA-1s (20 bytes each), from its torrent file."""
    h = _hashes.get(e["id"])
    if h is None:
        try:
            with open(meta_path(node, e["id"]), "rb") as f:
                h = bdecode(f.read())[0][b"info"][b"pieces"]
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            h = b""
        _hashes[e["id"]] = h if isinstance(h, bytes) else b""
    return _hashes[e["id"]]


def piece_here(e, k):
    """Piece k's bytes on the home, if each part with some of it has sent them: [[file, from, to, padding]] in order, to
    check it by; else None (not all here yet, or it has bytes no part copies: a file not downloaded, or a part's
    computer that didn't have it when its split was stopped; it can't be checked, so it's kept as it came)."""
    n, pl, files = e["pieces"], e["pieceLength"], e["files"]
    a, b = k * pl, min((k + 1) * pl, e["size"])
    pads = set(e.get("pads") or [])
    covered = set()
    for j, q in enumerate(e["parts"]):
        need, spans = need_of(e, j, q)
        if has(need, k, n):
            if not has(got_of(e, q), k, n):
                return None
            covered.update((i, s, t) for i, s, t in portions(e, spans, k))
    starts = starts_of(e)
    out = []
    i = max(0, bisect.bisect_right(starts, a) - 1)
    while i < len(files) and starts[i] < b:
        pos, ln = starts[i], files[i][1]
        s, t = max(a, pos), min(b, pos + ln)
        if s < t:
            if i in pads:
                out.append([i, s - pos, t - pos, True])
            else:
                at = s - pos
                for x, y in sorted((x, y) for f, x, y in covered if f == i):  # (its bytes of this piece all sent, by one part or several)
                    if x <= at < y:
                        at = y
                if at < t - pos:
                    return None
                out.append([i, s - pos, t - pos, False])
        i += 1
    return out


def starts_of(e):
    """Where each of a download's files begins among the torrent's bytes."""
    key = (e["id"], len(e["files"]))
    got = _starts.get(key)
    if got is None:
        got, pos = [], 0
        for _, ln in e["files"]:
            got.append(pos)
            pos += ln
        if len(_starts) > 100:
            _starts.clear()
        _starts[key] = got
    return got


def check_pieces(node, e, todo):
    """(Out of the lock) pieces all on the home now ([(piece, piece_here's)]), each read back from where it was written
    and checked against the torrent's SHA-1 for it -> those that came wrong."""
    hashes = piece_hashes(node, e)
    wrong = []
    for k, por in todo:
        if len(hashes) < (k + 1) * 20:
            continue
        sha = hashlib.sha1()
        try:
            for i, s, t, pad in por:
                if pad:
                    sha.update(b"\0" * (t - s))
                    continue
                with open(part_path(e, i), "rb") as f:
                    f.seek(s)
                    data = f.read(t - s)
                sha.update(data + b"\0" * (t - s - len(data)))
        except OSError:
            wrong.append(k)
            continue
        if sha.digest() != hashes[k * 20:(k + 1) * 20]:
            wrong.append(k)
    return wrong


def came_wrong(node, e, wrong, now):
    """Pieces found wrong: each part's bytes of them taken off what the home has, to be sent again a while later; one
    wrong CHECK_TRIES times is kept as it came (the home's Transmission checks it as it takes it over, and gets it)."""
    n = e["pieces"]
    seen = _wrong.setdefault(e["id"], {})
    for k in wrong:
        times = seen.get(k, [0, 0])[0] + 1
        seen[k] = [times, now]
        if times >= CHECK_TRIES:
            node.event("downloads", "%s: piece %d came wrong %d times; kept as it is, for %s's Transmission to get again." % (e["name"], k + 1, times, node.name), bad=True)
            continue
        for j, q in enumerate(e["parts"]):
            need, spans = need_of(e, j, q)
            g = got_of(e, q)
            if has(need, k, n) and has(g, k, n):
                set_got(e, q, g & ~bit(k, n))
                q["copiedBytes"] = max(0, (q.get("copiedBytes") or 0) - sum(t - s for _, s, t in portions(e, spans, k)))
                q["wrong"] = q.get("wrong", 0) + 1
                if q["state"] == "copied":
                    q["state"] = "downloaded"


def upgrade_part(e, idx, p):
    """A part from before 2026-12-14 (copied whole, in one turn): what it had copied, as the pieces the home has."""
    if p.get("state") == "copying":
        p["state"] = "downloaded"
    if "got" in p or not e.get("files") or not e.get("pieces"):
        return
    rs = p.get("ranges") if p.get("ranges") is not None else ranges_of(e, p)
    if not (e.get("tr") or {}).get("unsplit"):
        p.pop("ranges", None)  # (what it copies is as its files' priorities are now; only a stopped split's is what it has)
    need, spans = need_of(e, idx, p)
    r, at = (p.get("copied") or [0, 0])[:2]
    if p["state"] == "copied" or r >= len(rs):
        set_got(e, p, need if p["state"] == "copied" or rs else 0)
    elif r or at:
        starts = starts_of(e)
        frontier, g = starts[rs[r][0]] + rs[r][1] + at, 0
        for k in mask_pieces(need, e["pieces"]):
            por = portions(e, spans, k)
            if por and starts[por[-1][0]] + por[-1][2] <= frontier:
                g |= bit(k, e["pieces"])
        set_got(e, p, g)
    p["copied"] = [0, 0]


def fixed_file(e, i):
    """Whether file i's priority stays as it is: a part with it is all on the home (one copying it in turns may change:
    what's copied of it stays, and is checked by the piece, wherever its turns have got to)."""
    return any(p["state"] == "copied" for p in covering(e, i))


def fresh(name, now=None):
    b = _beats.get(name)
    return bool(b) and (now or time.time()) - b["at"] < FRESH_S


def candidates(node, size, exclude=()):
    """The computers a download may go to now, the freest network first: [(name, why not, or "")]. With room for size
    (bytes) beyond what each keeps free. The home itself is one (its own Transmission, the cluster's)."""
    now = time.time()
    out = []
    for name, b in list(_beats.items()):  # (a computer's word may come in meanwhile; the home's own, below)
        if name in exclude or name == node.name or now - b["at"] >= FRESH_S:
            continue
        why = "" if b.get("ready") else "no Transmission of its own"
        if not why and not b.get("free"):
            why = b.get("why") or "busy"
        if not why and (b.get("room") or 0) < size + (b.get("reserve") or RESERVE_MIN):
            why = "%s of room" % gb(b.get("room") or 0)
        out.append((name, why, b.get("net"), b.get("room") or 0))
    if node.name not in exclude:  # (the home: its Transmission's folder, its own network)
        have, reserve = room(node, apps_mod(node).home_dir() if apps_mod(node) else None)
        busy, _ = net_busy(node)
        out.append((node.name, "" if have >= size + reserve else "%s of room" % gb(have), busy, have))
    usable = [c for c in out if not c[1]]
    net = lambda c: c[2] if c[2] is not None else 10 ** 9
    usable.sort(key=lambda c: (net(c) // TIE_BYTES, c[0] != node.name, net(c), -c[3]))
    return usable, [c for c in out if c[1]]


def disk_of(path):
    """The disk a path is on (its nearest folder there is), or None."""
    p = path
    while p and not os.path.exists(p):
        up = os.path.dirname(p)
        if up == p:
            break
        p = up
    try:
        return os.stat(p or "/").st_dev
    except OSError:
        return None


def home_takes(node, pieces=False, sets=False):
    """"" when the home can take a share of a split now, as another computer can, or why not: its own word of late (its
    own share's side, as any computer's: its own Transmission, free or not, libtorrent)."""
    b = _beats.get(node.name)
    if not b or time.time() - b["at"] >= FRESH_S:
        return "not ready yet"
    if not b.get("ready"):
        return "no Transmission of its own"
    if not b.get("free"):
        return b.get("why") or "busy"
    if pieces and not b.get("pieces"):
        return "no libtorrent"
    if sets and not b.get("sets"):
        return "its libtorrent takes no list of pieces yet"
    return ""


def home_cap(node, whole):
    """(the bytes the home can take as its share of a split, in its own downloads folder, with room for all of the
    download too: where it goes, every part ends up there; on one disk or two, and why not where it can't take any)."""
    A = apps_mod(node)
    where = A.home_dir() if A else None
    have, reserve = room(node, where)
    if disk_of(downloads_dir(node)) == disk_of(where):
        cap = have - whole - reserve
        return cap, "" if cap > 0 else "%s of room" % gb(have)
    if have < whole + reserve:
        return 0, "%s of room" % gb(have)
    b = _beats.get(node.name) or {}
    cap = (b.get("room") or 0) - (b.get("reserve") or RESERVE_MIN)
    return cap, "" if cap > 0 else "%s of room" % gb(b.get("room") or 0)


def shares_for(size, members):
    """A download's size shared out between computers [(name, its room for it beyond what it keeps free, low)]: as much
    each; one allowed downloads on low storage (low) that hasn't room for that much takes what it has room for (down to
    the 1 GB it keeps free), and the others share the rest (the user, 2026-12-14: "Both"). One not allowed that hasn't
    room for its share is left out, and the rest shared again. -> ({name: its share, bytes}, {name left out: why})."""
    out, short = {}, {}
    pick = list(members)
    while pick:
        rest, fixed, open_ = float(size), {}, list(pick)
        while open_:
            each = rest / len(open_)
            low = [m for m in open_ if m[2] and m[1] < each]
            if not low:
                break
            for m in low:
                fixed[m[0]] = max(0, m[1])
                rest -= fixed[m[0]]
                open_.remove(m)
        each = rest / len(open_) if open_ else 0
        tight = [m for m in open_ if m[1] < each]
        if not tight:
            out = dict(fixed)
            out.update({m[0]: each for m in open_})
            if not open_ and rest > 0:  # (each allowed low storage, all of them full: it doesn't all fit)
                out["?"] = rest
            return out, short
        for m in tight:
            short[m[0]] = "%s of room for a %s share" % (gb(max(0, m[1])), sized(each))
        pick = [m for m in pick if m not in tight]
    return out, short


def split_between(node, size, whole, pieces=False, sets=False, only=None):
    """The computers a download is split between, as many as can (the user, 2026-12-14: "there shouldnt be a limit"):
    the freest networks first, each free with room for its share of size (libtorrent on each for a split by pieces;
    that takes a list of pieces, for sets); the home among them whenever it can take a share (the user, 2026-11-30:
    "when you split a download in transmission that pi is included as an option" -> "Automatically": whenever it's free
    with room, so it's never left out for another; all of the download ends up on it, so room for whole too). Only
    those in only, where it says (the user's ticks, 2026-12-14). -> ([their names], {each left out: why}, {each one's
    share: bytes; "?": what doesn't fit, where none has room for it}, {each one's room for it})."""
    usable, not_now = candidates(node, 0)
    reasons = {c[0]: c[1] for c in not_now if c[0] != node.name}
    now = time.time()
    for name, b in list(_beats.items()):  # (one not heard from lately: off, or its Downloads off)
        if name != node.name and now - b["at"] >= FRESH_S:
            reasons[name] = "not answering"
    pieces = pieces or sets
    members = []
    mine = home_takes(node, pieces, sets)
    if not mine:
        cap, mine = home_cap(node, whole)
        if not mine:
            members.append((node.name, cap, bool(node.setting("downloads", "lowRoom"))))
    if mine:
        reasons[node.name] = mine
    for c in usable:
        if c[0] == node.name:
            continue
        b = _beats.get(c[0]) or {}
        cap = (b.get("room") or 0) - (b.get("reserve") or RESERVE_MIN)
        why = "no libtorrent" if pieces and not b.get("pieces") else \
            "its libtorrent takes no list of pieces yet (its Cluster app needs an update)" if sets and not b.get("sets") else \
            "%s of room" % gb(b.get("room") or 0) if cap <= 0 else ""
        if why:
            reasons[c[0]] = why
        else:
            members.append((c[0], cap, bool(b.get("lowRoom"))))
    caps = {m[0]: m[1] for m in members}
    if only is not None:
        members = [m for m in members if m[0] in only]
    shares, short = shares_for(size, members) if len(members) >= 2 else ({m[0]: float(size) for m in members}, {})
    reasons.update(short)
    return [m[0] for m in members if m[0] in shares], reasons, shares, caps


def counts_for(n, names, shares, unit):
    """n things (pieces, about unit bytes each) shared out as shares say -> {name: how many}: one with less than the
    others (allowed low storage, short of room) as many as its share holds, rounded down; the rest as many to each of
    the others."""
    top = max(shares.get(x, 0) for x in names)
    low = [x for x in names if shares.get(x, 0) < top - 1]
    cnt, used = {}, 0
    for x in low:
        cnt[x] = max(0, min(n - used, int(shares.get(x, 0) // max(1, unit))))
        used += cnt[x]
    others = [x for x in names if x not in low]
    rest = n - used
    for j, x in enumerate(others):
        cnt[x] = (j + 1) * rest // len(others) - j * rest // len(others)
    return cnt


def even(shares, names):
    """Whether every one of names has as much (within a byte), as when none is short of room."""
    v = [shares.get(n, 0) for n in names]
    return not v or max(v) - min(v) <= 1


def gb(n):
    return "%.1f GB" % (n / 1e9)


def sized(n):
    return gb(n) if n >= 1e9 else "%d MB" % round(n / 1e6) if n >= 1e6 else "%d KB" % round(n / 1e3)


def new_id():
    return "d" + uuid.uuid4().hex[:10]


def chosen(args):
    """The computers ticked to split a download between (the user, 2026-12-14: "have it have a checkbox for each
    computer that you want to download on"), or None: as many as can."""
    c = args.get("computers")
    return [str(n) for n in c if isinstance(n, str) and n] if isinstance(c, list) else None


def act_add(node, args):
    """A new download: where ("home": its own Transmission, a computer's name, or "freest"), split (None, "files" or
    "pieces"), after ("home": the home takes it over, or "keep"), and a magnet link or a .torrent file's bytes (base64),
    into a folder on the home."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    A = apps_mod(node)
    where = str(args.get("where") or "home")
    split = args.get("split") or None
    after = args.get("after") if args.get("after") in ("home", "keep") else "home"
    if split not in (None, "files", "pieces"):
        return {"ok": False, "error": "Split it by files, or by pieces?"}
    folder = os.path.normpath(str(args.get("folder") or os.path.join(A.home_dir(), "Downloads")))
    if not A.top_of(folder):
        return {"ok": False, "error": "Choose a folder in your home on %s." % node.name}
    meta = None
    try:
        if args.get("torrent"):
            raw = base64.b64decode(str(args["torrent"]))
            meta = parse_meta(raw)
            h, name = meta["hash"], meta["name"]
        elif str(args.get("magnet") or "").startswith("magnet:"):
            h, name = parse_magnet(str(args["magnet"]))
        else:
            return {"ok": False, "error": "A magnet link or a .torrent file?"}
    except (ValueError, TypeError) as e:
        return {"ok": False, "error": str(e)}
    mem = book(node)
    with _lock:
        if any(e["hash"] == h for e in mem["list"]):
            return {"ok": False, "error": "That one's already downloading on the cluster's computers."}
    try:
        if any(str(t.get("hashString") or "").lower() == h for t in A.ask_tr(node, "torrent-get", {"fields": ["hashString"]}, timeout=10).get("torrents", [])):
            return {"ok": False, "error": "The cluster's Transmission has that one already."}
    except (RuntimeError, OSError):
        pass
    size = meta["size"] if meta else UNKNOWN_SIZE
    if meta and os.path.exists(os.path.join(folder, meta["files"][0][0].split("/")[0])):
        return {"ok": False, "error": "%s already has %s in that folder." % (node.name, meta["files"][0][0].split("/")[0])}
    usable, not_now = candidates(node, size if not split else 0)
    if where == "freest":
        if not usable:
            return {"ok": False, "error": "No computer is free with room for it now%s." % (
                " (" + "; ".join("%s: %s" % (c[0], c[1]) for c in not_now) + ")" if not_now else "")}
        if not split and usable[0][0] == node.name:
            a = A.act_add(node, args)
            if a.get("ok"):
                a["message"] = a["message"].rstrip(".") + " (on %s: its network was the least busy)." % node.name
            return a
    if where in ("home", node.name):
        return A.act_add(node, args)
    shares = caps = None
    if split:
        only = chosen(args)
        names, reasons, shares, caps = split_between(node, size, size, pieces=split == "pieces", only=only)
        if "?" in shares:
            return {"ok": False, "error": "It doesn't fit: %s more room is needed on %s." % (sized(shares["?"]), ", ".join(names))}
        if len(names) < 2:
            why = "libtorrent on at least two computers" if split == "pieces" else "two computers free with room"
            left = "; ".join("%s: %s" % (n, reasons[n]) for n in (only or reasons) if n in reasons)
            return {"ok": False, "error": "Splitting it needs %s; now: %s%s." % (why, ", ".join(names) or "none", " (%s)" % left if left else "")}
    elif where == "freest":
        names = [next(c[0] for c in usable if c[0] != node.name)] if any(c[0] != node.name for c in usable) else []
    else:
        b = _beats.get(where)
        if not b or not fresh(where):
            return {"ok": False, "error": "%s isn't answering (its Downloads may be off)." % where}
        if not b.get("ready"):
            return {"ok": False, "error": "%s has no Transmission of its own yet." % where}
        if (b.get("room") or 0) < size + (b.get("reserve") or RESERVE_MIN):
            return {"ok": False, "error": "%s has only %s of room." % (where, gb(b.get("room") or 0))}
        names = [where]
    if not names:
        return {"ok": False, "error": "No computer is free with room for it now."}
    did = new_id()
    os.makedirs(meta_dir(node), exist_ok=True)
    e = {"id": did, "hash": h, "name": name or "a magnet link", "magnet": None if meta else str(args["magnet"]), "meta": bool(meta),
         "folder": folder, "after": after, "where": where, "split": split, "state": "downloading", "error": None, "created": time.time(),
         "paused": False, "parts": []}
    if meta:
        with open(meta_path(node, did), "wb") as f:
            f.write(raw)
        e.update(files=meta["files"], pieceLength=meta["pieceLength"], pieces=meta["pieces"], size=meta["size"], pads=meta["pads"])
    if split and not meta:
        e["state"] = "metadata"
        e["parts"] = [{"device": names[0], "files": "none", "state": "downloading", "copied": [0, 0], "copiedBytes": 0}]
        e["splitOver"] = names
    elif split:
        e["parts"] = split_parts(e, names, split, shares, caps)
    else:
        e["parts"] = [{"device": names[0], "files": None, "state": "downloading", "copied": [0, 0], "copiedBytes": 0}]
    with _lock:
        mem["list"].append(e)
        mem.save()
    on = ", ".join(p["device"] for p in e["parts"]) if not e.get("splitOver") else ", ".join(e["splitOver"])
    node.event("downloads", "%s: downloading on %s, copied as it goes to %s." % (e["name"], on, folder))
    return {"ok": True, "id": did, "message": "Added %s: %s %s%s, copied to %s as it goes." % (
        e["name"], "split between" if split else "downloading on", on, " (its network was the least busy)" if where == "freest" and not split else "",
        node.name)}


def split_parts(e, names, how, shares=None, caps=None):
    """A download's parts, one a computer: its files (the biggest first, each to the one furthest short of its share
    so far, with room for it), or its pieces (as many to each; as its share says, where they aren't all as much: one
    allowed low storage takes what it has room for). shares: {name: bytes} (None: as much each); caps: {name: its
    room for it}."""
    files = e["files"]
    pads = set(e.get("pads") or [])
    if how == "files":
        if len(files) - len(pads) < 2:
            how = "pieces"
        else:
            real = [i for i in range(len(files)) if i not in pads]
            total = float(sum(files[i][1] for i in real)) or 1.0
            given = float(sum((shares or {}).get(n, 0) for n in names))
            target = {n: (shares[n] * total / given if shares and given else total / len(names)) for n in names}
            load = {n: 0 for n in names}
            mine = {n: [] for n in names}
            for i in sorted(real, key=lambda i: -files[i][1]):
                fits = [n for n in names if not caps or caps.get(n) is None or load[n] + files[i][1] <= caps[n]] or names
                n = max(fits, key=lambda n: (target[n] - load[n], -names.index(n)))
                mine[n].append(i)
                load[n] += files[i][1]
            return [{"device": n, "files": sorted(mine[n]), "state": "downloading", "copied": [0, 0], "copiedBytes": 0} for n in names if mine[n]]
    total = e["pieces"]
    if not shares or even(shares, names):
        step = -(-total // len(names))
        bounds = [min(total, k * step) for k in range(len(names))] + [total]
    else:
        cnt = counts_for(total, names, shares, e.get("pieceLength") or 1)
        bounds = [0]
        for n in names:
            bounds.append(bounds[-1] + cnt[n])
    return [{"device": n, "pieces": [bounds[k], bounds[k + 1]], "state": "downloading", "copied": [0, 0], "copiedBytes": 0}
            for k, n in enumerate(names) if bounds[k] < bounds[k + 1]]


def take_meta(node, mem, worker, h, b64):
    e = next((x for x in mem["list"] if x["hash"] == h and not x.get("meta")), None)
    if not e:
        return
    try:
        raw = base64.b64decode(b64)
        meta = parse_meta(raw)
    except (ValueError, TypeError):
        return
    if meta["hash"] != h:
        return
    os.makedirs(meta_dir(node), exist_ok=True)
    with open(meta_path(node, e["id"]), "wb") as f:
        f.write(raw)
    e.update(meta=True, magnet=None, name=meta["name"], files=meta["files"], pieceLength=meta["pieceLength"], pieces=meta["pieces"], size=meta["size"],
             pads=meta["pads"])
    top = meta["files"][0][0].split("/")[0]
    if os.path.exists(os.path.join(e["folder"], top)):
        fail(node, e, "%s already has %s in %s: not overwritten." % (node.name, top, e["folder"]))
        return
    if e["state"] == "metadata":
        how = e["split"]
        first = e["parts"][0]["device"]
        # (its size known now: shared out again between those it was to be split between, as their room says)
        names, _, shares, caps = split_between(node, e["size"], e["size"], pieces=how == "pieces", only=e.get("splitOver") or [first])
        if first not in names or "?" in shares:
            names = [first] + [n for n in names if n != first]
            shares = caps = None
        parts = split_parts(e, names, how, shares, caps)
        if how == "pieces" and first not in [p["device"] for p in parts]:
            parts = split_parts(e, [first], "files")
        if how == "pieces":  # (the first computer's Transmission had it for its file list: given up, pieces.py takes over)
            add_drop(mem, first, h, e["id"], True, "tr")
        e["parts"] = parts
        e["state"] = "downloading"
        node.event("downloads", "%s: split between %s." % (e["name"], ", ".join(p["device"] for p in parts)))


def add_drop(mem, device, h, did, delete, what="all"):
    """A computer told to remove a torrent: its Transmission's copy ("tr"), its part by pieces ("pieces"), or both."""
    mem["drops"] = [d for d in mem["drops"] if not (d["device"] == device and d["hash"] == h and d.get("what", "all") == what)]
    mem["drops"].append({"device": device, "hash": h, "id": did, "deleteData": bool(delete), "what": what, "at": time.time()})


def dropping(mem, device, h, pieces):
    """Whether a computer's being told to remove that part of a torrent (so it isn't asked to have it too)."""
    return any(d["device"] == device and d["hash"] == h and d.get("what", "all") in ("all", "pieces" if pieces else "tr") for d in mem["drops"])


def fail(node, e, why):
    e.update(state="failed", error=why)
    node.event("downloads", "%s: %s" % (e["name"], why), bad=True)


def act_beat(node, args):
    """A computer's word (every 5 s): how it is and its torrents -> what it should have, what to remove, and what the
    home still needs from it (a torrent's own file, its files' names)."""
    if not is_home(node):
        return {"ok": False, "error": "%s doesn't keep Transmission's files." % node.name}
    worker = str(args.get("worker") or "")
    if not worker or worker == node.name:  # (the home's own word is taken in it: device_tick)
        return {"ok": False, "error": "Who's asking?"}
    return take_word(node, args)


def take_word(node, args):
    """A computer's word, or the home's own (for its share of a split), taken: see act_beat."""
    worker = str(args.get("worker") or "")
    now = time.time()
    with _lock:
        mem = book(node)
        _beats[worker] = {"at": now, **{k: args.get(k) for k in ("ready", "free", "why", "room", "reserve", "net", "mbit", "pieces", "sets", "running", "error", "copying",
                                                                 "copyV", "lowRoom", "helps")}}
        said = [r for r in args.get("torrents") or [] if isinstance(r, dict) and HASH.match(str(r.get("hash") or ""))]
        reps = {(r["hash"], bool(r.get("pieces"))): r for r in said}  # (see rep_of)
        has_tr = {r["hash"] for r in said if not r.get("pieces")}
        has_pieces = {r["hash"] for r in said if r.get("pieces")}
        _reports[worker] = reps
        note_sent(mem, worker, said)
        changed = False
        # (which pieces it has of each part of a split, at this word and the one before: copied once in both)
        for e in mem["list"]:
            if e["state"] != "downloading":
                continue
            for idx, p in enumerate(e["parts"]):
                r = rep_of(reps, e, p) if p["device"] == worker else None
                if r and isinstance(r.get("bits"), str):
                    try:
                        b = base64.b64decode(r["bits"])
                    except (ValueError, TypeError):
                        continue
                    before = _seen.get((e["id"], idx))
                    _seen[(e["id"], idx)] = (before[1] if before else None, b)
        # (its turn to copy, told, but it isn't copying: given to the next. It failed, or never heard)
        h = _turn["holder"]
        if h and _turn["told"] and now - _turn["told"] > 0.5:
            e = entry_of(mem, h[0])
            p = e["parts"][h[1]] if e and h[1] < len(e["parts"]) else None
            if p and p["device"] == worker and (args.get("copying") or {}).get("what") != e["name"]:
                _turn.update(holder=None, told=None)
        for h, b64 in (args.get("meta") or {}).items():
            take_meta(node, mem, worker, str(h).lower(), b64)
            changed = True
        for h, files in (args.get("files") or {}).items():
            e = next((x for x in mem["list"] if x["hash"] == str(h).lower()), None)
            if e and not e.get("named") and isinstance(files, list) and e.get("files") and len(files) == len(e["files"]) \
                    and all(isinstance(f, list) and len(f) == 2 and safe_rel(str(f[0])) and int(f[1]) == e["files"][i][1] for i, f in enumerate(files)):
                e["files"] = [[str(f[0]), int(f[1])] for f in files]  # (as its Transmission names them: pi's will look for those)
                e["named"] = True
                changed = True
        for e in mem["list"]:
            for idx, p in enumerate(e["parts"]):
                if p["device"] != worker or p["state"] != "downloading" or e["state"] != "downloading":
                    continue
                r = rep_of(reps, e, p)
                # (its word about the pieces or files it has now: not those it had before some moved to or from another)
                r = r if r and int(r.get("ver") or 0) == int(p.get("ver") or 0) else None
                # (its speed, while it downloads, and since when: for which one's too slow. Not while it waits its place in
                # pi's queues: paused then)
                if r and not e.get("paused") and e["id"] not in _queued and args.get("free"):
                    old, down = _rates.get((e["id"], idx)), float(r.get("down") or 0)
                    _rates[(e["id"], idx)] = [down, now] if old is None else [old[0] * 0.8 + down * 0.2, old[1]]
                if r and r.get("meta") == 1 and r.get("left") == 0 and r.get("wantedOk") and (r.get("size") or r.get("pieces")):
                    p["state"] = "downloaded"
                    changed = True
                    continue
                since = (e.get("tr") or {}).get("unsplit")
                if since and r and now - since >= 2 * BEAT_S:
                    # (its split stopped: what it has of its share copied, as it says which pieces it has (once it's
                    # stopped); a computer whose word has no list of them, from before this, its whole files only)
                    bits = None
                    if isinstance(r.get("bits"), str):
                        try:
                            bits = base64.b64decode(r["bits"])
                        except (ValueError, TypeError):
                            bits = None
                    if bits is not None:
                        p["ranges"] = have_ranges(e, ranges_of(e, p), bits)
                    elif now - since >= UNSPLIT_WAIT_S:
                        done = r.get("fileDone") if isinstance(r.get("fileDone"), list) and not p.get("pieces") else []
                        p["ranges"] = [[i, a, b] for i, a, b in ranges_of(e, p) if i < len(done) and done[i] >= e["files"][i][1]]
                    else:
                        continue
                    p["state"] = "downloaded"
                    changed = True
                    node.event("downloads", "%s: %s has %s more of its share to copy to %s." % (
                        e["name"], p["device"], sized(max(0, part_size(e, p) - (p.get("copiedBytes") or 0))), node.name))
        before = len(mem["drops"])
        gone = lambda d: not ((d.get("what", "all") in ("tr", "all") and d["hash"] in has_tr) or (d.get("what", "all") in ("pieces", "all") and d["hash"] in has_pieces))
        mem["drops"] = [d for d in mem["drops"] if not (d["device"] == worker and gone(d) and now - d["at"] > 30) and now - d["at"] < 7 * 86400]
        changed |= len(mem["drops"]) != before
        changed |= grant(node, mem, now, asking=worker)
        if changed:
            mem.save()
        want = wants_for(node, mem, worker, reps)
        drop = [{"hash": d["hash"], "id": d.get("id"), "deleteData": d["deleteData"], "what": d.get("what", "all")} for d in mem["drops"] if d["device"] == worker]
        need_meta = [e["hash"] for e in mem["list"] if not e.get("meta") and any(p["device"] == worker for p in e["parts"]) and (e["hash"], False) in reps]
        need_files = [e["hash"] for e in mem["list"] if e.get("meta") and not e.get("named") and (e["hash"], False) in reps
                      and any(p["device"] == worker and not p.get("pieces") for p in e["parts"])]
    return {"ok": True, "want": want, "drop": drop, "needMeta": need_meta, "needFiles": need_files}


def rep_of(reps, e, p):
    """A computer's word about its part of a download, of its words by torrent (reps, as _reports keeps them: by hash and
    whether it's a part by pieces): its Transmission's torrent, or its part by pieces. One computer may have both of one
    download (its Transmission's copy stopped to copy what it has, and a part by pieces of the rest: split_other)."""
    return reps.get((e["hash"], bool(p.get("pieces"))))


SENT_KEPT = 1000  # (the torrents whose computers' amounts sent are kept: the newest)


def note_sent(mem, worker, said):
    """What a computer has sent of each torrent in the list, by its word, kept under the torrent's hash: after its part
    is done, moved to another computer or removed, and after the download itself, so that a torrent's amount sent and its
    ratio count every computer that had a part of it (sent_elsewhere; the user, 2026-12-23: "Yes add the amount shared"
    -> "Count all computers"). Each count is [before, now]: one that began again (its part removed, then given again) adds
    to what it had sent before; one only a little lower than it was (its part started again from what it last saved) is
    the same one. Saved with the list, which every end of a part changes."""
    listed = {e["hash"] for e in mem["list"]}
    for r in said:
        up = r.get("upEver")
        if r["hash"] not in listed or not isinstance(up, (int, float)) or up <= 0:
            continue  # (0: nothing sent yet, or a part just started that hasn't said)
        c = mem.setdefault("sent", {}).setdefault(r["hash"], {}).setdefault(worker + ("/pieces" if r.get("pieces") else ""), [0, 0])
        if up < c[1] / 2:
            c[0] += c[1]
            c[1] = up
        else:
            c[1] = max(c[1], up)
    while len(mem.get("sent") or {}) > SENT_KEPT:
        del mem["sent"][next(iter(mem["sent"]))]


def sent_elsewhere(node):
    """What the computers that downloaded each torrent, or a part of it, have sent of it, besides the cluster's
    Transmission (the home's own share of a split is one of them): {hash: bytes}."""
    with _lock:
        return {h: sum(before + now for before, now in by.values()) for h, by in (book(node).get("sent") or {}).items()}


def wants_for(node, mem, worker, reps):
    out = []
    for e in mem["list"]:
        if e["state"] == "failed":
            continue
        for idx, p in enumerate(e["parts"]):
            if p["device"] != worker or dropping(mem, worker, e["hash"], bool(p.get("pieces"))):
                continue
            w = {"id": e["id"], "part": idx, "hash": e["hash"], "name": e["name"], "paused": bool(e.get("paused")),
                 "files": p.get("files"), "fileCount": len(e["files"]) if e.get("files") else None, "pieces": p.get("pieces"), "want": p.get("want")}
            if p.get("ver"):  # (its pieces or files changed as it ran: which version, said back in its word)
                w["ver"] = p["ver"]
            if e.get("split") == "files" and p["state"] == "downloading" and any(q["state"] in ("downloaded", "copied") for q in e["parts"]):
                w["stats"] = True  # (how far each of its files has got: which it hasn't begun, for another done with its own share)
            # (its files' priorities: by file for its own Transmission, by piece for a part by pieces; and how far each
            # file has got, asked for while its files are looked at in the app)
            if p.get("pieces"):
                w["prio"] = piece_levels(e, idx, p)
            elif e.get("files"):
                w.update(file_lists(e, p))
            if time.time() - _watch.get(e["id"], 0) < WATCH_S:
                w["stats"] = True
            if p["state"] == "downloading" and e.get("files"):  # (which pieces it has, said, to copy each once it's finished: a split's or not)
                w["bits"] = True
                if ((_beats.get(worker) or {}).get("copyV") or 0) < COPY_V:
                    w["stats"] = True  # (a computer from before 2026-12-14 says which only with how far each file has got)
            if (e.get("tr") or {}).get("unsplit"):  # (its split stopped: no more downloading; which pieces it has, said)
                w.update(paused=True, stats=True, bits=True)
            # (a part, split or not: within pi's Transmission's presets, or paused while it waits its place in its queues; its
            # Transmission's copy stopped as the rest was split between computers: paused for good. Copying goes on)
            if _limits.get((e["id"], idx)):
                w["limits"] = _limits[(e["id"], idx)]
            if e["id"] in _queued or p.get("stopped"):
                w["paused"] = True
            if time.time() - _asks.get(e["id"], 0) < ASK_S:  # ("Ask for more peers": each asks once)
                w["announce"] = _asks[e["id"]]
            if not rep_of(reps, e, p):  # (it hasn't got it yet: the torrent's own file, or its magnet link)
                w["meta"] = meta_b64(node, e["id"]) if e.get("meta") else None
                w["magnet"] = None if e.get("meta") else e.get("magnet")
            if _turn["holder"] == [e["id"], idx] and p.get("batch"):
                w["copy"] = copy_of(e, p)
                _turn["told"] = _turn["told"] or time.time()
            out.append(w)
    return out


def grant(node, mem, now, asking=None):
    """Whose turn it is to copy to the home: one computer at a time, in short turns (what it has finished that the home
    hasn't, up to TURN_BYTES: start_batch), each part in turn (the one whose last turn was longest ago first, of any
    download; the download added first first among those that haven't had one), as its pieces are finished: a split's
    or a download on one computer (the user, 2026-12-14: "make a download that isn't split on another computer also copy
    as it goes"). The computer given a turn is told at once (but asking: it hears in the answer it's waiting for). A
    turn goes on batch after batch (take_piece: keep_turn) up to TURN_S where another is waiting; then none for
    TURN_GAP_S (the user, 2026-12-16: "5 minute turns, 10 second pause"); none while copying's held (held: Jellyfin
    playing). -> whether anything changed (a turn given, a part all copied)."""
    changed = False
    h = _turn["holder"]
    hold = held(node)
    if h:
        e = entry_of(mem, h[0])
        p = e["parts"][h[1]] if e and h[1] < len(e["parts"]) else None
        if not p or not p.get("batch") or e["state"] != "downloading" or now - _turn["beat"] > TURN_STALE_S \
                or not (_beats.get(p["device"]) or {}).get("free") or (e.get("paused") and not e.get("pauseCopy")) or hold:
            end_turn(node, now)
    waiting = []
    for e in mem["list"]:
        if e["state"] != "downloading" or not e.get("files") or not e.get("pieces"):
            continue
        for idx, p in enumerate(e["parts"]):
            changed |= settle(node, e, idx, p)
            # (a download paused: its copying too, unless it was paused to go on copying)
            if _turn["holder"] or (e.get("paused") and not e.get("pauseCopy")) or p["state"] not in ("downloading", "downloaded"):
                continue
            b = _beats.get(p["device"]) or {}
            if not (fresh(p["device"], now) and b.get("free")):
                continue
            waiting.append((p.get("turnAt", 0), e.get("created", 0), idx, e, p, b))
    if not _turn["holder"] and not hold and now >= _turn.get("rest", 0):
        for _, _, idx, e, p, b in sorted(waiting, key=lambda w: w[:3]):
            if p.get("batch") or (can_start(p, b) and start_batch(e, idx, p, now)):
                p["turnAt"] = now
                _turn.update(holder=[e["id"], idx], beat=now, told=None, since=now)
                changed = True
                if p["device"] != asking:
                    nudge(node, p["device"])
                break
    return changed


def end_turn(node, now):
    """(the home) The turn to copy over: the next not before TURN_GAP_S (the user, 2026-12-16: "10 second pause"), the
    module woken then to give it."""
    _turn.update(holder=None, told=None, rest=now + TURN_GAP_S)
    m = (getattr(node, "modules", None) or {}).get("downloads")
    if m is not None and TURN_GAP_S > 0:
        t = threading.Timer(TURN_GAP_S + 0.05, m.wake.set)
        t.daemon = True
        t.start()


def held(node):
    """(the home) Why copying to it waits just now, else "": its Transmission's turtle is on (the turtle service turns it
    on while Jellyfin plays, modules/wifi.py while a device is on its own network; or it was turned on by hand) (the
    user, 2026-12-16: "Hold cluster work during play")."""
    P = _presets
    if not (P.get("ok") and P.get("turtle") and time.time() - P["at"] < PRESETS_KEEP_S):
        return ""
    w = (getattr(node, "modules", None) or {}).get("wifi")
    return "its Transmission's turtle is on (%s)" % ((w and w.mod.turtle_why(node)) or "Jellyfin playing")


def others_waiting(node, mem, now, hid):
    """(the home) Whether a part other than hid (the turn's holder: [download id, part]) has pieces ready to copy, its
    computer free (looked at once in 2 s at most)."""
    if _turn.get("othersFor") == hid and now - _turn.get("othersAt", 0) < 2:
        return _turn["others"]
    out = False
    for e in mem["list"]:
        if out or e["state"] != "downloading" or not e.get("files") or not e.get("pieces") or (e.get("paused") and not e.get("pauseCopy")):
            continue
        for idx, p in enumerate(e["parts"]):
            if [e["id"], idx] == hid or p["state"] not in ("downloading", "downloaded"):
                continue
            b = _beats.get(p["device"]) or {}
            if fresh(p["device"], now) and b.get("free") and (p.get("batch") or ready_of(e, idx, p, now)):
                out = True
                break
    _turn.update(othersFor=hid, othersAt=now, others=out)
    return out


def cut_turn(node, mem, hid, now):
    """(the home) Why a turn ends at once (at the piece just sent, its batch not done; the rest of it comes in a later
    turn), else "": copying's held, or the turn's had TURN_S and another is waiting."""
    why = held(node)
    if why:
        return why
    if now - _turn.get("since", now) >= TURN_S and others_waiting(node, mem, now, hid):
        return "another computer's turn"
    return ""


def keep_turn(node, mem, e, idx, p, now):
    """(the home) A batch done: the same computer's turn goes on with its next (what it has finished since), but where
    its turn has had TURN_S and another is waiting (cut_turn), or it can't. -> whether it goes on."""
    if cut_turn(node, mem, [e["id"], idx], now) or (e.get("paused") and not e.get("pauseCopy")):
        return False
    b = _beats.get(p["device"]) or {}
    if not (fresh(p["device"], now) and b.get("free")) or not can_start(p, b) or not start_batch(e, idx, p, now):
        return False
    _turn.update(beat=now, told=None)
    return True


def dest_of(e, i):
    return os.path.join(e["folder"], *e["files"][i][0].split("/"))


def part_path(e, i):
    """Where a piece of file i is written on the home: its <file>.part (finish joins them). For a torrent the cluster's
    Transmission began, the file its Transmission keeps: <name>.part while it's partial (as Transmission names it, unless
    told not to), in its folder for unfinished files first, where it has one."""
    tr = e.get("tr")
    if not tr:
        return dest_of(e, i) + ".part"
    rel = tr["names"][i]
    places = [d for d in (tr.get("incomplete"), e["folder"]) if d]
    for d in places:
        for name in (rel + ".part", rel):
            p = os.path.join(d, *name.split("/"))
            if os.path.exists(p):
                return p
    return os.path.join(places[0], *(rel + (".part" if tr.get("suffix", True) else "")).split("/"))


def route_piece(node, h, q):
    """A piece of a computer's part of a download (PUT ?id=&part=&r=&at=): written where it goes (take_piece)."""
    data = node.body_bytes(h, MAX_PIECE)
    if data is None:
        return node.send(h, 413, {"error": "Too big a piece."})
    try:
        did, idx, r, at = str(q.get("id") or ""), int(q.get("part") or 0), int(q.get("r") or 0), int(q.get("at") or 0)
        k = int(q["b"]) if str(q.get("b") or "").strip() else None  # (its turn's number: a computer from before 2026-12-14 doesn't say)
    except ValueError:
        return node.send(h, 400, {"error": "Which piece?"})
    code, ans = take_piece(node, did, idx, r, at, data, k)
    return node.send(h, code, ans)


def take_piece(node, did, idx, r, at, data, k=None):
    """A piece of a part of a download (sent by its computer, or the home's own put in place) in its turn, written where
    it goes, in its file's .part (or its Transmission's own file); each of the download's pieces all here then checked
    (check_pieces). k: the turn's number (None from a computer from before 2026-12-14). -> (status, {"next": [range,
    at]}: where to go on from; a piece that came before, its answer lost, just says so. With a turn's last piece,
    "more": the next turn's, where it's this part's again)."""
    with _lock:
        mem = book(node) if is_home(node) else None
        e = entry_of(mem, did) if mem else None
        if not e or idx >= len(e["parts"]) or e["state"] != "downloading":
            return 409, {"error": "That download isn't being copied here.", "next": [0, 0], "stop": True}
        p = e["parts"][idx]
        bt, last = p.get("batch"), p.get("lastBatch") or {}
        mine = _turn["holder"] == [did, idx]
        if last and ((k is not None and k == last.get("k") and not (bt and bt["k"] == k)) or
                     (k is None and [r, at] == last.get("end") and not (mine and bt and [r, at] == p["copied"]))):
            return 200, {"ok": True, "next": [last["n"], 0], "cap": _home_cap["bps"], **more_of(e, idx, p, k)}  # (its turn's last piece, sent again: here)
        if not mine or not bt:
            return 409, {"error": "It isn't that computer's turn to copy.", "next": p["copied"], "stop": True}
        if k is not None and k != bt["k"]:
            return 409, {"error": "That turn is over.", "next": p["copied"], "stop": True}
        if [r, at] != p["copied"]:
            return 409, {"error": "Out of turn", "next": p["copied"]}
        rs = bt["ranges"]
        if r >= len(rs):
            return 409, {"error": "It's all here.", "next": p["copied"], "stop": True}
        i, s, t = rs[r]
        if at + len(data) > t - s:
            return 400, {"error": "Past the end of its file."}
        _turn["beat"] = time.time()
        _writing[did] = _writing.get(did, 0) + 1  # (Remove waits for it, then deletes the files)
    path = part_path(e, i)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd = os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, "O_BINARY", 0), 0o644)
        try:
            os.lseek(fd, s + at, 0)
            view = memoryview(data)
            while view:
                n = os.write(fd, view)
                view = view[n:]
        finally:
            os.close(fd)
    except OSError as ex:
        return 507, {"error": "Couldn't write it: %s" % ex, "next": [r, at]}
    finally:
        with _lock:
            _writing[did] -= 1
            if not _writing[did]:
                del _writing[did]
    with _lock:
        if p.get("batch") is not bt or p["copied"] != [r, at]:  # (removed, or its turn over, meanwhile)
            return 409, {"error": "That turn is over.", "next": p["copied"], "stop": True}
        sent = [r, at]
        at += len(data)
        while r < len(rs) and at >= rs[r][2] - rs[r][1]:
            r, at = r + 1, 0
        p["copied"] = [r, at]
        p["copiedBytes"] = (p.get("copiedBytes") or 0) + len(data)
        bt["pos"] += len(data)
        n, done = e["pieces"], []
        while bt["marked"] < len(bt["ends"]) and bt["ends"][bt["marked"]][1] <= bt["pos"]:
            done.append(bt["ends"][bt["marked"]][0])  # (a piece whose bytes of this part are all here now)
            bt["marked"] += 1
        if done:
            g = got_of(e, p)
            for q in done:
                g |= bit(q, n)
            set_got(e, p, g)
        now = time.time()
        end = r >= len(rs)
        # (its turn ends here, its batch not done, where copying's held or another's waiting after TURN_S: the rest of
        # it, whole pieces, comes in a later turn)
        cut = "" if end else cut_turn(node, mem, [did, idx], now)
        if end or cut:
            p["lastBatch"] = {"k": bt["k"], "n": len(rs), "end": sent, "at": now}
            p["batch"] = None
            p["copied"] = [0, 0]
            # (its turn goes on with what it has finished since, where it may (keep_turn); else it's over, the next
            # after a pause)
            if not (end and k is not None and keep_turn(node, mem, e, idx, p, now)):
                end_turn(node, now)
        todo = [(q, por) for q, por in ((q, piece_here(e, q)) for q in done) if por]
        if todo:
            _checking[did] = _checking.get(did, 0) + 1
            check_later(node, e, todo)
        # (the list of downloads written out at a batch's end, and every 5 s between: not with each piece, 200 KB and
        # more each time; what isn't is only copied again)
        if end or cut or now - _saved[0] >= 5:
            _saved[0] = now
            mem.save()
        end = end or bool(cut)
    with _lock:
        now = time.time()
        if end:
            settle(node, e, idx, p)  # (not while its pieces are being checked: grant settles it once they are)
            grant(node, mem, now, asking=p["device"] if k is not None else None)
            mem.save()
        return 200, {"ok": True, "next": [len(rs), 0] if end else [r, at], "cap": _home_cap["bps"], **(more_of(e, idx, p, k) if end else {})}


def check_later(node, e, todo):
    """(the home, in _lock; _checking counted already) Pieces all here now, checked by a thread of their own while the
    next piece comes in, not before the computer sending them hears where to go on from (the user, 2026-12-17: "yes go
    ahead"); one that came wrong is sent again in a later turn, as before (came_wrong)."""
    _checks.append((node, e, todo))
    t = _checker["thread"]
    if t is None or not t.is_alive():
        t = threading.Thread(target=checker, daemon=True, name="piece-checks")
        _checker["thread"] = t
        t.start()


def checker():
    while True:
        with _lock:
            if not _checks:
                _checker["thread"] = None
                return
            node, e, todo = _checks.popleft()
        try:
            wrong = check_pieces(node, e, todo)
        except Exception:  # (whatever it was: counted done, lest Remove and settle wait for it for ever)
            wrong = []
        with _lock:
            did = e["id"]
            _checking[did] = _checking.get(did, 1) - 1
            if _checking[did] <= 0:
                del _checking[did]
            if wrong:
                came_wrong(node, e, wrong, time.time())
                book(node).save()


# ----- downloads on other computers within pi's Transmission's presets (the user, 2026-12-16: "All split downloads
# should follow turtle mode and the other preset settings, such as seeding amount and peer limit" -> "One shared total";
# 2026-12-17, those whole on one other computer too: "Yes add them to the shared limits too") -----
PRESET_FIELDS = ["alt-speed-enabled", "alt-speed-down", "alt-speed-up", "speed-limit-down-enabled", "speed-limit-down", "speed-limit-up-enabled",
                 "speed-limit-up", "peer-limit-global", "peer-limit-per-torrent", "download-queue-enabled", "download-queue-size",
                 "seed-queue-enabled", "seed-queue-size", "queue-stalled-enabled", "utp-enabled", "units"]


def read_presets(node):
    """(the home) Its Transmission's presets (the turtle, its speed limits, peers, queues, uTP), and what its own torrents
    use of them now (their speeds, peers, how many download and seed), for downloads on other computers to keep within:
    plan_presets."""
    A = apps_mod(node) if getattr(node, "modules", None) is not None else None
    if not A:
        return
    try:
        s = A.ask_tr(node, "session-get", {"fields": PRESET_FIELDS}, timeout=5) or {}
        ts = A.ask_tr(node, "torrent-get", {"fields": ["status", "isStalled", "peersConnected", "rateDownload", "rateUpload"]}, timeout=10).get("torrents") or []
    except (RuntimeError, OSError):
        return
    unit = int(((s.get("units") or {}).get("speed-bytes")) or 1000)  # (its speeds in kB a second: 1000 bytes, or as it says)
    kb = lambda key: max(0, int(s.get(key) or 0)) * unit
    turtle = bool(s.get("alt-speed-enabled"))
    stalled = s.get("queue-stalled-enabled") is not False  # (a stalled torrent doesn't count in its queues, where it says so)
    counts = lambda status: sum(1 for t in ts if t.get("status") == status and not (stalled and t.get("isStalled")))
    with _lock:
        _presets.update(at=time.time(), ok=True, turtle=turtle,
                        down=kb("alt-speed-down") if turtle else kb("speed-limit-down") if s.get("speed-limit-down-enabled") else None,
                        up=kb("alt-speed-up") if turtle else kb("speed-limit-up") if s.get("speed-limit-up-enabled") else None,
                        peers=max(1, int(s.get("peer-limit-global") or 200)), perTorrent=max(1, int(s.get("peer-limit-per-torrent") or 50)),
                        dlQueue=int(s.get("download-queue-size") or 0) if s.get("download-queue-enabled") else None,
                        seedQueue=int(s.get("seed-queue-size") or 0) if s.get("seed-queue-enabled") else None, utp=bool(s.get("utp-enabled")),
                        useDown=sum(int(t.get("rateDownload") or 0) for t in ts), useUp=sum(int(t.get("rateUpload") or 0) for t in ts),
                        usePeers=sum(int(t.get("peersConnected") or 0) for t in ts), downloading=counts(4), seeding=counts(6))


def is_split(e):
    """Whether a download is split between computers (by files or pieces, as it was added, or split after)."""
    return bool(e.get("split")) or len(e.get("parts") or []) > 1


def share_out(cap, used, wants):
    """A speed limit (cap, bytes a second; None: none) less what pi's own torrents use of it now (used), shared between
    split parts by what each would use (wants: [(key, bytes a second)]): those that would use less than an even share
    get that, the rest share what's left evenly; none less than SPEED_FLOOR (or 2% of cap). -> {key: bytes a second, or
    None}."""
    if cap is None:
        return {k: None for k, _ in wants}
    floor = max(SPEED_FLOOR, int(cap * 0.02))
    left, out = float(max(0, cap - used)), {}
    todo = sorted(wants, key=lambda w: w[1])
    while todo:
        each = left / len(todo)
        k, v = todo[0]
        if v > each:
            out.update((k, max(floor, int(each))) for k, _ in todo)
            break
        out[k] = max(floor, int(v))
        left -= v
        todo.pop(0)
    return out


def would_use(rate, given):
    """What a part would use of a speed: where it uses most of what it was given (HUNGRY), or was given none yet, more
    (as much as there is); else what it uses and half again (32 KB/s more, so it can grow)."""
    rate = float(rate or 0)
    return float("inf") if given is None or rate >= given * HUNGRY else rate * 1.5 + 32000


def plan_presets(node, mem, now):
    """(the home) What each download's parts on other computers (split or not: the user, 2026-12-17, "Yes add them to
    the shared limits too") keep to now, as one shared total with its Transmission's own torrents (the user,
    2026-12-16: "One shared total"): its queues first (how many download at once, then how many seed (the user: "How
    many seed at once"), downloads on other computers after its own, the first added first: one waiting its place is
    paused on its computers (_queued), what they've finished still copied here); then its speed limits (the turtle's
    while it's on) and its peers in all, less what its own torrents use now, shared out between the parts running by
    what each uses (share_out); a torrent's peers shared between the computers of a split; uTP as it has it."""
    P = _presets
    was = dict(_queued)
    _queued.clear()
    _limits.clear()
    if not P.get("ok") or now - P["at"] > PRESETS_KEEP_S:  # (its Transmission not heard from: no limits but its own)
        return
    dl_free = None if P["dlQueue"] is None else P["dlQueue"] - P["downloading"]
    seed_free = None if P["seedQueue"] is None else P["seedQueue"] - P["seeding"]
    running = []
    for e in sorted(mem["list"], key=lambda e: e.get("created", 0)):
        # (every one in its book is on other computers: one on pi alone is its Transmission's own)
        if e["state"] not in ("downloading", "metadata", "seeding") or e.get("paused") or (e.get("tr") or {}).get("unsplit") or e["id"] in _finishing:
            continue
        downloading = e["state"] != "seeding" and any(p["state"] == "downloading" and not p.get("stopped") for p in e["parts"])
        if downloading:
            if dl_free is not None and dl_free <= 0:
                _queued[e["id"]] = "download"
                continue
            dl_free = None if dl_free is None else dl_free - 1
        else:  # (each of its parts has all it downloads: seeding them, as its Transmission counts a torrent)
            if seed_free is not None and seed_free <= 0:
                _queued[e["id"]] = "seed"
                continue
            seed_free = None if seed_free is None else seed_free - 1
        running += [(e, idx, p) for idx, p in enumerate(e["parts"]) if not p.get("stopped")]
    for did, why in _queued.items():
        if was.get(did) != why:
            e = entry_of(mem, did)
            n = P["dlQueue"] if why == "download" else P["seedQueue"]
            node.event("downloads", "%s waits its place: %s's Transmission %s at most %d at once (downloads on other computers among them)." % (
                e["name"], node.name, "downloads" if why == "download" else "seeds", n))
    if not running:
        return
    # (peers: a torrent's shared between a split's computers; in all, what its own torrents don't use, shared so)
    count = collections.Counter(e["id"] for e, _, _ in running)
    peers = {(e["id"], idx): max(PEER_FLOOR, P["perTorrent"] // count[e["id"]]) for e, idx, _ in running}
    budget, asked = max(0, P["peers"] - P["usePeers"]), sum(peers.values())
    if asked > budget:
        peers = {k: max(PEER_FLOOR, int(v * budget / asked)) for k, v in peers.items()}
    said = lambda e, p: rep_of(_reports.get(p["device"]) or {}, e, p) or {}
    last = lambda e, idx, k: (_limits_were.get((e["id"], idx)) or {}).get(k)
    downs = share_out(P["down"], P["useDown"], [((e["id"], idx), would_use(said(e, p).get("down"), last(e, idx, "down"))) for e, idx, p in running])
    ups = share_out(P["up"], P["useUp"], [((e["id"], idx), would_use(said(e, p).get("up"), last(e, idx, "up"))) for e, idx, p in running])
    for e, idx, _ in running:
        key = (e["id"], idx)
        _limits[key] = {"down": downs[key], "up": ups[key], "peers": peers[key], "utp": P["utp"]}
    _limits_were.clear()
    _limits_were.update(_limits)


def more_of(e, idx, p, k):
    """The next turn, given with the last piece of one, where it's this part's again (to a computer that tells turns
    apart: one from before hears at its next word)."""
    if k is None or not p.get("batch") or _turn["holder"] != [e["id"], idx]:
        return {}
    _turn["told"] = _turn["told"] or time.time()
    return {"more": copy_of(e, p)}


def home_tick(node):
    mem = book(node)
    now = time.time()
    _home_cap["bps"] = mem.get("copyCap") if mem.get("copyCap") in COPY_CAPS else None
    if now - _presets.get("tried", 0) >= PRESETS_EVERY_S:  # (not while holding the lock: its Transmission may be slow to answer)
        _presets["tried"] = now
        read_presets(node)
    with _lock:
        plan_presets(node, mem, time.time())
        if help_out(node, mem, now) | grant(node, mem, now):
            mem.save()
        ids = {e["id"] for e in mem["list"]}  # (what's kept of downloads gone)
        for key in [x for x in _seen if x[0] not in ids]:
            del _seen[key]
        for d in [x for x in list(_wrong) + list(_hashes) if x not in ids]:
            _wrong.pop(d, None)
            _hashes.pop(d, None)
        # (all here: each part copied, but for one with nothing to copy: its files all not downloaded. Not a magnet link
        # whose list of files hasn't come yet: none to copy, it was taken as all here, and finish failed on it each tick
        # (KeyError), while Remove and Pause said "It's being handed to pi just now", 2026-12-13)
        here = lambda e: e.get("files") and e["parts"] and all(p["state"] == "copied" or (not p.get("batch") and not part_ranges(e, p)) for p in e["parts"])
        todo = [e for e in mem["list"] if e["id"] not in _finishing and ((e["state"] == "downloading" and here(e)) or e["state"] == "checking")]
        for e in todo:
            _finishing.add(e["id"])
    for e in todo:
        threading.Thread(target=finish, args=(node, e), daemon=True).start()


def can_help(name, now, pieces):
    """Whether a computer can take part in one helping another: heard from lately, free, and able to have its part's
    pieces or files changed as it runs (HELPS; a part by pieces, with libtorrent that takes a list of them)."""
    b = _beats.get(name) or {}
    return fresh(name, now) and bool(b.get("free")) and (b.get("helps") or 0) >= 1 and (not pieces or bool(b.get("sets")))


def piece_bytes(e, k):
    pl = e["pieceLength"]
    return min(pl, e["size"] - k * pl)


def help_out(node, mem, now):
    """A computer done with its share of a split (downloaded or copied) takes over part of what one still downloading
    has left, where that one has more than HELP_LEFT_S left at its speed: pieces it hasn't begun (a split by pieces) or
    whole files it hasn't begun (by files), as much as makes them finish about together (what's left divided by their
    speeds), so nothing is downloaded twice (the user, 2026-12-14: "allow computers to keep downloading the others
    shares if it finishes and the others still are too slow" -> "Take over part of it", "Over 2 minutes left", "By
    pieces and by files"). Each part's pieces or files have a version ("ver"), said back by its computer: a part is
    downloaded only once its computer says so of its pieces or files as they are now. -> whether anything changed."""
    changed = False
    too_slow, watch = HELP_LEFT_S, HELP_WATCH_S
    if node.simulate:  # (the checks: sooner, as STATE/sim-help says: "left watch")
        try:
            with open(os.path.join(node.state_dir, "sim-help"), "r", encoding="utf-8") as f:
                too_slow, watch = (float(x) for x in f.read().split()[:2])
        except (OSError, ValueError):
            pass
    for e in mem["list"]:
        if e["state"] != "downloading" or e["id"] in _finishing or e.get("paused") or e["id"] in _queued or (e.get("tr") or {}).get("unsplit") \
                or not e.get("files") or not e.get("pieces") or len(e["parts"]) < 2:
            continue
        pieces = e.get("split") == "pieces"
        if not pieces and e.get("split") != "files":
            continue
        said = lambda p: rep_of(_reports.get(p["device"]) or {}, e, p)
        same = lambda p, r: r and int(r.get("ver") or 0) == int(p.get("ver") or 0)
        helpers = [(idx, p) for idx, p in enumerate(e["parts"]) if p["state"] in ("downloaded", "copied") and not p.get("ranges")
                   and bool(p.get("pieces")) == pieces and can_help(p["device"], now, pieces)]
        donors = []
        for idx, p in enumerate(e["parts"]):
            r = said(p)
            if p["state"] != "downloading" or bool(p.get("pieces")) != pieces or not same(p, r) or not can_help(p["device"], now, pieces):
                continue
            left = r.get("left")
            rate, since = _rates.get((e["id"], idx)) or (0, now)
            if isinstance(left, (int, float)) and left > 0 and now - since >= watch and (rate <= 0 or left / rate > too_slow):
                donors.append((left / rate if rate > 0 else float("inf"), idx, p, r, left, rate))
        for _, didx, dp, r, left, rd in sorted(donors, key=lambda d: -d[0]):
            if not helpers:
                break
            hidx, hp = helpers.pop(0)
            b = _beats.get(hp["device"]) or {}
            cap = (b.get("room") or 0) - (b.get("reserve") or RESERVE_MIN)
            rh = (_rates.get((e["id"], hidx)) or [0])[0] or rd or 1.0
            rd = rd or 1e-3
            moved, size = (take_pieces if pieces else take_files)(e, dp, r, left, rd, rh, cap)
            if not moved:
                helpers.insert(0, (hidx, hp))
                continue
            if pieces:
                mine = set(mask_pieces(runs_mask(part_pieces(e, dp), e["pieces"]), e["pieces"])) - set(moved)
                theirs = set(mask_pieces(runs_mask(part_pieces(e, hp), e["pieces"]), e["pieces"])) | set(moved)
                for p, ks in ((dp, mine), (hp, theirs)):
                    ks = sorted(ks)
                    p.update(want=to_runs(ks), pieces=[ks[0], ks[-1] + 1])
            else:
                dp["files"] = sorted(set(dp["files"]) - set(moved))
                hp["files"] = sorted(set(hp["files"]) | set(moved))
                regot(e, hp, moved)
            for p in (dp, hp):
                p["ver"] = int(p.get("ver") or 0) + 1
            hp["state"] = "downloading"
            took, gave = hp.setdefault("took", {}), dp.setdefault("gave", {})
            took[dp["device"]] = int(took.get(dp["device"], 0) + size)
            gave[hp["device"]] = int(gave.get(hp["device"], 0) + size)
            _rates.pop((e["id"], hidx), None)
            node.event("downloads", "%s: %s takes over %s of %s's share (%s; %s left there, at %s/s)." % (
                e["name"], hp["device"], sized(size), dp["device"], "%d piece%s" % (len(moved), "" if len(moved) == 1 else "s") if pieces else
                "%d file%s" % (len(moved), "" if len(moved) == 1 else "s"), sized(left), sized(rd)))
            changed = True
    return changed


def take_pieces(e, p, r, left, rd, rh, cap):
    """Pieces a helper takes over of a part by pieces that's too slow: those it hasn't got, hasn't begun (busy) and the
    home hasn't, nor any not downloaded (Don't download), from the end of its list; as many bytes as its speed's share
    of what's left, at most cap (the helper's room); never all (it keeps one at least). -> (pieces, bytes)."""
    n = e["pieces"]
    seen = _seen.get((e["id"], e["parts"].index(p)))
    if not seen or seen[1] is None:
        return [], 0
    have = mask_of(seen[1], n)
    busy = {int(k) for k in r.get("busy") or [] if isinstance(k, int)}
    skip = {k for a, b, v in piece_levels(e, e["parts"].index(p), p) if v == 0 for k in range(a, b)}
    gone = got_of(e, p)
    mine = list(mask_pieces(runs_mask(part_pieces(e, p), n), n))
    free = [k for k in mine if not has(have, k, n) and not has(gone, k, n) and k not in busy and k not in skip]
    want = min(left * rh / (rh + rd), cap)
    out, size = [], 0
    for k in reversed(free):
        if size >= want or len(out) >= len(mine) - 1:
            break
        s = piece_bytes(e, k)
        if size + s > cap:
            break
        out.append(k)
        size += s
    return sorted(out), size


def take_files(e, p, r, left, rd, rh, cap):
    """Whole files a helper takes over of a part by files that's too slow: those it hasn't begun (none of them here
    yet), nor any not downloaded, the biggest first where moving it makes the two finish sooner, at most cap (the
    helper's room); never all (it keeps one at least). -> (files, bytes)."""
    done = r.get("fileDone")
    if not isinstance(done, list) or not isinstance(p.get("files"), list):
        return [], 0
    pads = set(e.get("pads") or []) | skipped(e)
    free = sorted((i for i in p["files"] if i not in pads and i < len(done) and not done[i] and e["files"][i][1]), key=lambda i: -e["files"][i][1])
    keep = len([i for i in p["files"] if i not in pads])
    out, size = [], 0
    for i in free:
        s = e["files"][i][1]
        if len(out) >= keep - 1 or size + s > cap:
            continue
        if max((left - size - s) / rd, (size + s) / rh) < max((left - size) / rd, size / rh):
            out.append(i)
            size += s
    return sorted(out), size


def finish(node, e):
    """A download all here: its files' .part names dropped, then pi takes it over (its Transmission checks it and
    seeds it; the computers' copies go once it has all of it), or it's left to the computers to seed."""
    mem = book(node)
    try:
        if e.get("tr"):  # (a torrent the cluster's Transmission began: handed back to it, not joined here)
            hand_back(node, mem, e)
            return
        if e["state"] == "downloading":
            pads = set(e.get("pads") or [])
            skip = skipped(e)  # (files not downloaded: left out, as Transmission leaves them)
            for i, (rel, ln) in enumerate(e["files"]):
                final = dest_of(e, i)
                part = final + ".part"
                if i in skip and i not in pads:
                    continue
                if i in pads:  # (a padding file: zeros, made here, as pi's Transmission reads it; one there already kept)
                    if not os.path.exists(final):
                        os.makedirs(os.path.dirname(part), exist_ok=True)
                        with open(part, "wb") as f:
                            f.truncate(ln)
                    continue
                if os.path.exists(final):
                    with _lock:
                        fail(node, e, "%s already has %s: not overwritten (it's left as %s.part)." % (node.name, rel, os.path.basename(final)))
                        mem.save()
                    return
                if not os.path.exists(part):
                    if ln:
                        with _lock:
                            fail(node, e, "%s never came." % rel)
                            mem.save()
                        return
                    os.makedirs(os.path.dirname(part), exist_ok=True)
                    open(part, "wb").close()
                elif os.path.getsize(part) != ln:
                    with open(part, "r+b") as f:  # (pieces never sent: a file shorter than it is)
                        f.truncate(ln)
            for i in range(len(e["files"])):
                if (i not in pads and i not in skip) or (i in pads and os.path.exists(dest_of(e, i) + ".part")):
                    os.replace(dest_of(e, i) + ".part", dest_of(e, i))
            with _lock:
                e["state"] = "checking" if e["after"] == "home" else "seeding"
                mem.save()
            node.event("downloads", "%s is on %s now%s." % (e["name"], node.name, ", for its Transmission to check and seed" if e["after"] == "home" else
                                                               " (%s keeps seeding it)" % ", ".join(p["device"] for p in e["parts"])))
        if e["state"] == "checking":
            take_over(node, mem, e)
    except (OSError, RuntimeError) as ex:
        with _lock:
            e["error"] = str(ex)
            mem.save()
    finally:
        _finishing.discard(e["id"])


def tell_tr_levels(node, e):
    """A download's files' priorities (and those not downloaded) given to the cluster's Transmission's copy of it, each
    file found there by its name (Transmission may leave a v2 hybrid's padding files out of its list)."""
    lv = levels_of(e)
    if not lv:
        return
    A = apps_mod(node)
    got = A.ask_tr(node, "torrent-get", {"ids": [e["hash"]], "fields": ["files"]}, timeout=15).get("torrents") or []
    if not got:
        return
    names = [str(f.get("name") or "") for f in got[0].get("files") or []]
    where = {n: k for k, n in enumerate(names)}
    lists = {"skip": [], "high": [], "low": []}
    for i, v in lv.items():
        k = where.get(e["files"][i][0]) if i < len(e["files"]) else None
        if k is None and len(names) == len(e["files"]):
            k = i
        if k is not None:
            lists[v].append(k)
    set_tr_files(node, e["hash"], lists)


def set_tr_files(node, h, lists):
    """The cluster's Transmission's torrent h: its files (Transmission's numbers) by priority, {level: [file]}; only
    lists with files in them are sent (an empty one is every file, to Transmission)."""
    args = {"ids": [h]}
    for level, files in lists.items():
        if not files:
            continue
        if level == "skip":
            args["files-unwanted"] = sorted(files)
        else:
            args.setdefault("files-wanted", [])
            args["files-wanted"] = sorted(set(args["files-wanted"]) | set(files))
            args["priority-" + level] = sorted(files)
    if len(args) > 1:
        apps_mod(node).ask_tr(node, "torrent-set", args)


def take_over(node, mem, e):
    """pi's Transmission given it (its copy checked first), and the computers told to drop theirs once it has all."""
    A = apps_mod(node)
    if not e.get("given"):
        top = A.top_of(e["folder"])
        amem = node.memory("apps")
        if top and top not in (amem.get("names") or []):
            A.share(node, sorted(set(amem.get("names") or []) | {top}))
        b64 = meta_b64(node, e["id"])
        if not b64:
            raise RuntimeError("its own torrent file is missing here")
        got = A.ask_tr(node, "torrent-add", {"metainfo": b64, "download-dir": e["folder"], "paused": True}, timeout=30)
        t = got.get("torrent-added") or got.get("torrent-duplicate") or {}
        tell_tr_levels(node, e)  # (its files' priorities, those not downloaded too, as they were set here)
        A.ask_tr(node, "torrent-verify", {"ids": [e["hash"]]})
        A.ask_tr(node, "torrent-start", {"ids": [e["hash"]]})
        with _lock:
            e["given"] = True
            mem.save()
        node.event("downloads", "%s: %s's Transmission checks its copy, then seeds it." % (e["name"], node.name))
    got = A.ask_tr(node, "torrent-get", {"ids": [e["hash"]], "fields": ["percentDone", "status", "recheckProgress"]}, timeout=15).get("torrents") or []
    if not got:
        with _lock:
            e["given"] = False  # (not there: given again)
            mem.save()
        return
    t = got[0]
    e["check"] = {"pct": t.get("percentDone"), "status": t.get("status"), "recheck": t.get("recheckProgress")}
    if t.get("status") not in (1, 2) and (t.get("percentDone") or 0) >= 1:
        with _lock:
            for p in e["parts"]:
                add_drop(mem, p["device"], e["hash"], e["id"], True)
            mem["list"] = [x for x in mem["list"] if x["id"] != e["id"]]
            mem.save()
        try:
            os.remove(meta_path(node, e["id"]))
        except OSError:
            pass
        node.event("downloads", "%s: %s seeds it now; the copies on %s are deleted." % (e["name"], node.name, ", ".join(p["device"] for p in e["parts"])))


def hand_back(node, mem, e):
    """A torrent the cluster's Transmission began, the pieces it was missing copied into its files: any padding files
    it lists but hasn't got made (zeros), then its Transmission checks its files and goes on (seeding it once it has
    all of it); once it has checked them, the computers' parts are deleted."""
    A = apps_mod(node)
    if not e.get("given"):
        for i in e.get("pads") or []:
            if e["tr"]["names"][i] is None:  # (a padding file its Transmission doesn't list: not made)
                continue
            p = part_path(e, i)
            if not os.path.exists(p):
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "wb") as f:
                    f.truncate(e["files"][i][1])
        A.ask_tr(node, "torrent-verify", {"ids": [e["hash"]]})
        if not (e["tr"].get("unsplit") and e.get("paused")):  # (a stopped split paused just now: left paused there)
            A.ask_tr(node, "torrent-start", {"ids": [e["hash"]]})
        with _lock:
            e.update(given=True, givenAt=time.time(), state="checking")
            mem.save()
        node.event("downloads", "%s: %s; its Transmission checks them and goes on." % (
            e["name"], "what its computers had is copied to %s" % node.name if e["tr"].get("unsplit") else "the pieces %s was missing are here" % node.name))
        return
    got = A.ask_tr(node, "torrent-get", {"ids": [e["hash"]], "fields": ["percentDone", "status", "recheckProgress", "files"]}, timeout=15).get("torrents") or []
    t = got[0] if got else {}
    e["check"] = {"pct": t.get("percentDone"), "status": t.get("status"), "recheck": t.get("recheckProgress")}
    if got and (t.get("status") in (1, 2) or time.time() - (e.get("givenAt") or 0) < 3):
        return  # (still checking: looked at again at the next tick)
    try:  # (its Transmission started again since it was told to check them: pi lost power, say. Its check was lost, and
        # what it has is what it had before: told to check them again, 2026-12-14: one read 7% and its parts were deleted)
        up = (A.ask_tr(node, "session-stats", {}, timeout=10).get("current-stats") or {}).get("secondsActive") if got else None
    except (RuntimeError, OSError):
        up = None
    if isinstance(up, (int, float)) and time.time() - up > (e.get("givenAt") or 0) + 5:
        with _lock:
            e["given"] = False
            mem.save()
        node.event("downloads", "%s: %s's Transmission started again before it had checked them: checked again." % (e["name"], node.name))
        return
    if got:  # (each file it has all of, by its own name: Transmission drops .part as it gets a file's last piece, not on a check)
        tfiles = t.get("files") or []
        listed = [i for i, name in enumerate(e["tr"]["names"]) if name is not None]
        for k, i in enumerate(listed[:len(tfiles)]):
            if tfiles[k].get("bytesCompleted") == tfiles[k].get("length"):
                p = part_path(e, i)
                if p.endswith(".part") and os.path.exists(p) and not os.path.exists(p[:-5]):
                    try:
                        os.replace(p, p[:-5])
                    except OSError as ex:
                        node.event("downloads", "%s: %s kept its .part name: %s" % (e["name"], e["tr"]["names"][i], ex), bad=True)
    with _lock:
        for p in e["parts"]:
            add_drop(mem, p["device"], e["hash"], e["id"], True)
        mem["list"] = [x for x in mem["list"] if x["id"] != e["id"]]
        mem.save()
    try:
        os.remove(meta_path(node, e["id"]))
    except OSError:
        pass
    pct = t.get("percentDone") or 0
    now = ("its Transmission has all of it now and seeds it" if pct >= 1 else
           "its Transmission has %d%% of it now and downloads the rest itself" % int(pct * 100)) if got else "it's no longer in its Transmission"
    node.event("downloads", "%s: %s; the parts on %s are deleted." % (e["name"], now, ", ".join(p["device"] for p in e["parts"])))


# ----- a download's files and their priorities (the user, 2026-11-30: "view the files in a torrent and change their
# priority levels"; downloads on other computers too, "each file's priority sent to the device downloading it") -----
def split_of(node, h):
    """The download a torrent the cluster's Transmission began is split into just now, or None."""
    if not is_home(node) or not HASH.match(h or ""):
        return None
    with _lock:
        return next((e for e in book(node)["list"] if e["hash"] == h and e.get("tr")), None)


def fixed_tr(node, h):
    """A torrent split just now (one the cluster's Transmission began): its files, by its Transmission's numbers, whose
    parts are all copied to the home already (their priorities stay)."""
    with _lock:
        e = next((x for x in book(node)["list"] if x["hash"] == h and x.get("tr")), None)
        if not e:
            return set()
        listed = [i for i, nm in enumerate(e["tr"].get("names") or []) if nm is not None]
        return {k for k, i in enumerate(listed) if fixed_file(e, i)}


def covering(e, i):
    """The parts file i is in: by its files, or by its pieces."""
    out, span = [], None
    for p in e["parts"]:
        if p.get("pieces"):
            if span is None:
                span = file_spans(e)[i]
            _, a, b = span
            if b >= a and any(lo <= b and a < hi for lo, hi in part_pieces(e, p)):
                out.append(p)
        elif p.get("files") is None or (isinstance(p.get("files"), list) and i in p["files"]):
            out.append(p)
    return out


def files_done(e):
    """How far each file has got, in bytes: None where its computer hasn't said yet (asked while they're looked at)."""
    files = e.get("files") or []
    n = len(files)
    if e["state"] in ("seeding", "checking"):
        return [ln for _, ln in files]
    done, unknown, starts = [0] * n, set(), None

    def files_in(b0, b1):
        j = max(0, bisect.bisect_right(starts, b0) - 1)
        while j < n and starts[j] < b1:
            yield j, max(b0, starts[j]), min(b1, starts[j] + files[j][1])
            j += 1
    for p in e["parts"]:
        r = rep_of(_reports.get(p["device"]) or {}, e, p) or {}
        finished = p["state"] in ("downloaded", "copied")
        if p.get("pieces"):
            if starts is None:
                starts = [s for s, _, _ in file_spans(e)]
            pl, size, bits = e["pieceLength"], e["size"], None
            if not finished and r.get("bits"):
                try:
                    bits = base64.b64decode(r["bits"])
                except (ValueError, TypeError):
                    bits = None
            for lo, hi in part_pieces(e, p):
                if not finished and bits is None:
                    unknown.update(j for j, s, t in files_in(lo * pl, min(hi * pl, size)) if s < t)
                    continue
                for k in range(lo, hi):
                    if finished or (k >> 3 < len(bits) and bits[k >> 3] & (0x80 >> (k & 7))):
                        for j, s, t in files_in(k * pl, min((k + 1) * pl, size)):
                            if s < t:
                                done[j] += t - s
        else:
            idx = p.get("files")
            fd = r.get("fileDone") if isinstance(r.get("fileDone"), list) and len(r["fileDone"]) == n else None
            for i in (range(n) if idx is None else idx if isinstance(idx, list) else []):
                if finished:
                    done[i] = files[i][1]
                elif fd is not None:
                    done[i] = int(fd[i] or 0)
                else:
                    unknown.add(i)
    return [None if i in unknown else min(done[i], files[i][1]) for i in range(n)]


def act_files(node, args):
    """-> {files: [{i, name, size, done, level, fixed}]}: a download's files (not its padding files) by their paths, with
    how far each has got (done None: its computer hasn't said yet; asked now, for a while) and its priority (fixed: its
    part is all copied to the home already, so it stays as it is)."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    with _lock:
        e = entry_of(book(node), str(args.get("id") or ""))
        if not e:
            return {"ok": False, "error": "No such download."}
        _watch[e["id"]] = time.time()
        files = e.get("files") or []
        if not files:
            return {"ok": True, "files": [], "note": "Its list of files comes once a computer has it."}
        lv, done, pads = levels_of(e), files_done(e), set(e.get("pads") or [])
        over = e["state"] not in ("downloading", "metadata")
        out = [{"i": i, "name": name, "size": ln, "done": done[i], "level": lv.get(i, "normal"),
                "fixed": over or fixed_file(e, i)}
               for i, (name, ln) in enumerate(files) if i not in pads]
    return {"ok": True, "files": out, "name": e["name"]}


def act_file_priority(node, args):
    """Files of a download given a priority: files (their numbers, or "all") and level (high, normal, low, or skip: not
    downloaded), sent to the computers downloading them at their next word. Not a file whose part is all copied to the
    home already: those stay as they are. A torrent the cluster's Transmission began (hash): its
    Transmission is told too, and keeps them as it goes on."""
    level, files = args.get("level"), args.get("files")
    if level not in LEVEL_PIECE:
        return {"ok": False, "error": "Which priority?"}
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    with _lock:
        mem = book(node)
        h = str(args.get("hash") or "").lower()
        e = entry_of(mem, str(args.get("id") or "")) or next((x for x in mem["list"] if h and x["hash"] == h and x.get("tr")), None)
        if not e:
            return {"ok": False, "error": "No such download."}
        if not e.get("files"):
            return {"ok": False, "error": "Its list of files hasn't come yet."}
        if e["state"] not in ("downloading", "metadata"):
            return {"ok": False, "error": "It's all downloaded already."}
        n, pads = len(e["files"]), set(e.get("pads") or [])
        asked = [i for i in range(n) if i not in pads] if files == "all" else files
        if args.get("tr") and e.get("tr") and isinstance(asked, list) and files != "all":
            # (numbered as its Transmission lists them, from its card in the Transmission list)
            listed = [i for i, nm in enumerate(e["tr"].get("names") or []) if nm is not None]
            asked = [listed[k] if isinstance(k, int) and 0 <= k < len(listed) else -1 for k in asked]
        if not isinstance(asked, list) or not asked or not all(isinstance(i, int) and 0 <= i < n and i not in pads for i in asked):
            return {"ok": False, "error": "Which files?"}
        fixed = [i for i in asked if fixed_file(e, i)]
        these = sorted(set(asked) - set(fixed))
        if not these:
            return {"ok": False, "error": "Copied to %s already, so as %s." % (node.name, "they are" if len(fixed) > 1 else "it is")}
        prio = dict(e.get("prio") or {})
        again = {i for i in these if prio.get(str(i)) == "skip"} if level != "skip" else set()
        for i in these:
            if level == "normal":
                prio.pop(str(i), None)
            else:
                prio[str(i)] = level
        e["prio"] = prio
        e["prioVer"] = e.get("prioVer", 0) + 1
        # (a file downloaded after all: a part that had all its others waits for it now)
        for i in again:
            for p in covering(e, i):
                regot(e, p, [i])
                if p["state"] == "downloaded":
                    p["state"] = "downloading"
        mem.save()
        tr = e.get("tr")
        names = list((tr or {}).get("names") or [])
    if tr:  # (its Transmission's own numbers: it may leave a v2 hybrid's padding files out of its list)
        listed = [i for i, nm in enumerate(names) if nm is not None]
        try:
            set_tr_files(node, e["hash"], {level: [listed.index(i) for i in these if i in listed]})
        except (RuntimeError, OSError) as ex:
            return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    what = "Every file" if files == "all" and not fixed else "%d file%s" % (len(these), "" if len(these) == 1 else "s")
    kept = "; %d copied to %s already stay%s as %s" % (len(fixed), node.name, "s" if len(fixed) == 1 else "", "it was" if len(fixed) == 1 else "they were") if fixed else ""
    return {"ok": True, "message": "%s: %s%s." % (what, "not downloaded" if level == "skip" else level + " priority", kept)}


# ----- the app's buttons (on the home) -----
def part_got(p, r, size):
    """How much of a part its computer has downloaded (bytes): all of it once it's downloaded; else as its word says,
    its bytes left of its pieces or files (else how far it is)."""
    if p["state"] in ("downloaded", "copied"):
        return size
    rs, rl = r.get("size"), r.get("left")
    if isinstance(rs, (int, float)) and rs > 0 and isinstance(rl, (int, float)) and 0 <= rl <= rs:
        return int(size * (rs - rl) / float(rs))
    return int(size * max(0.0, min(1.0, float(r.get("pct") or 0))))


def wanted_bytes(e):
    """A download's size, of the files it downloads (not those set to Don't download, nor padding files); None while
    its list of files hasn't come."""
    if not e.get("files"):
        return None
    leave = set(e.get("pads") or []) | skipped(e)
    return sum(ln for i, (_, ln) in enumerate(e["files"]) if i not in leave)


def act_list(node, args):
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    now = time.time()
    with _lock:
        mem = book(node)
        out, sent = [], sent_elsewhere(node)
        for e in mem["list"]:
            parts, done, total, got = [], 0, 0, 0
            for idx, p in enumerate(e["parts"]):
                r = rep_of(_reports.get(p["device"]) or {}, e, p) or {}
                b = _beats.get(p["device"]) or {}
                size = part_size(e, p)
                total += size
                pct = 1.0 if p["state"] in ("downloaded", "copied") else float(r.get("pct") or 0)
                done += pct * size
                if e.get("files") and p["state"] != "copied" and not size and not part_ranges(e, p):
                    pct = 1.0  # (nothing to download here: its files all not downloaded)
                mine = part_got(p, r, size)
                got += mine
                turn = _turn["holder"] == [e["id"], idx] and bool(p.get("batch"))
                # (upEver: what its computer has sent of it, for the download's ratio on its card)
                parts.append({"device": p["device"], "state": p["state"], "pct": pct, "down": r.get("down") or 0, "up": r.get("up") or 0,
                              "upEver": r.get("upEver") or 0, "empty": bool(e.get("files")) and not part_ranges(e, p),
                              "peers": r.get("peers"), "eta": r.get("eta"), "error": r.get("error") or "", "size": size, "got": mine,
                              "copied": size if p["state"] == "copied" else min(size, p.get("copiedBytes") or 0), "turn": turn, "wrong": p.get("wrong", 0),
                              "heard": bool(b) and now - b["at"] < FRESH_S, "free": b.get("free"), "why": b.get("why") or "",
                              "files": len(p["files"]) if isinstance(p.get("files"), list) else None, "pieces": p.get("pieces"),
                              "count": sum(hi - lo for lo, hi in p["want"]) if p.get("want") else None,
                              "copyRate": (b.get("copying") or {}).get("rate") if turn else None, "took": p.get("took"), "gave": p.get("gave"),
                              # (its Transmission's copy stopped as the rest was split; what it keeps to, within pi's presets)
                              "stopped": bool(p.get("stopped")), "limits": _limits.get((e["id"], idx))})
            frac = (done / total) if total else 0.0
            had = (e.get("tr") or {}).get("had")  # (a torrent the cluster's Transmission began: what it had, then its parts)
            unsplit = bool((e.get("tr") or {}).get("unsplit"))
            if unsplit:  # (a split stopped: how far what its computers have is copied)
                frac = sum(p["copied"] for p in parts) / float(total) if total else 0.0
            # (what all its computers have downloaded so far, of the files it downloads: the user, 2026-12-14, "show
            # progress for total downloaded and the size of the torrent. Something like 57 megabytes out of 2 gigabytes")
            tr = e.get("tr") or {}
            want = tr.get("want") if tr.get("want") is not None else wanted_bytes(e)
            if want is not None and tr.get("left") is not None:
                got += max(0, want - tr["left"])  # (what its Transmission had when it was split)
            out.append({"id": e["id"], "hash": e["hash"], "name": e["name"], "state": e["state"], "error": e.get("error"), "after": e["after"],
                        "split": e.get("split"), "folder": e["folder"], "paused": bool(e.get("paused")), "pauseCopy": bool(e.get("pauseCopy")),
                        "created": e["created"], "size": e.get("size"), "pct": had + (1 - had) * frac if had is not None else frac,
                        "copied": sum(p["copied"] for p in parts), "got": min(got, want) if want is not None else got, "want": want,
                        "parts": parts, "check": e.get("check"), "fromTr": bool(e.get("tr")), "had": had, "unsplit": unsplit,
                        "queued": _queued.get(e["id"]), "canSplit": can_split_more(e), "canKeep": can_keep(e),
                        # (all its computers have sent of it, those whose parts are done or moved too: note_sent)
                        "sent": sent.get(e["hash"], 0)})
        computers = [{"name": n, "ready": b.get("ready"), "free": b.get("free"), "why": b.get("why") or "", "room": b.get("room"),
                      "reserve": b.get("reserve"), "net": b.get("net"), "pieces": b.get("pieces"), "sets": b.get("sets"), "heard": now - b["at"] < FRESH_S,
                      "lowRoom": bool(b.get("lowRoom")), "helps": b.get("helps") or 0}
                     for n, b in sorted(_beats.items()) if n != node.name]
        busy, _ = net_busy(node)
        have, reserve = room(node, apps_mod(node).home_dir())
        mine = _beats.get(node.name) or {}  # (its own share of a split's side: as another computer's word)
        computers.append({"name": node.name, "home": True, "ready": True, "free": True, "why": "", "room": have, "reserve": reserve, "net": busy, "heard": True,
                          "lowRoom": bool(node.setting("downloads", "lowRoom")), "helps": HELPS,
                          "share": {"ready": mine.get("ready"), "free": mine.get("free"), "why": mine.get("why") or "", "pieces": mine.get("pieces"),
                                    "sets": mine.get("sets"), "heard": bool(mine) and now - mine["at"] < FRESH_S}})
        P = _presets
        presets = {"turtle": bool(P.get("turtle")), "dlQueue": P.get("dlQueue"), "seedQueue": P.get("seedQueue")} if P.get("ok") else None
    return {"ok": True, "downloads": out, "computers": computers, "hold": held(node), "presets": presets}


def act_split_plan(node, args):
    """Who a download would be split between, for the app's checkboxes (the user, 2026-12-14: "have it have a checkbox
    for each computer that you want to download on" -> on 'Split between computers' and on Add a download): each
    computer, the home too; whether it can take a share, and why not (busy, not answering, no libtorrent, no room);
    each one ticked (computers; none said: every one that can), its share as they're ticked, or why it's left out
    (short of room for its share, not allowed downloads on low storage). Of a torrent the cluster's Transmission has
    (hash: what it's missing), a torrent file (torrent, base64) or a magnet link (its size not known yet), split by how
    ("files" or "pieces"); or of a download on one other computer (id: the pieces it hasn't got, 2026-12-16)."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    how = args.get("how") if args.get("how") in ("files", "pieces") else "pieces"
    sets, size, known, whole, on = False, UNKNOWN_SIZE, False, None, None
    try:
        if args.get("id"):
            with _lock:
                e = entry_of(book(node), str(args["id"]))
                if not e or not can_split_more(e):
                    return {"ok": False, "error": "It can't be split now."}
                got = missing_of(e)
                on, whole = e["parts"][0]["device"], wanted_bytes(e) or e["size"]
            if not got:
                return {"ok": False, "error": "%s hasn't said which pieces it has yet." % on}
            size, known, sets, how = got[2], True, True, "pieces"
        elif HASH.match(str(args.get("hash") or "")):
            got = apps_mod(node).ask_tr(node, "torrent-get", {"ids": [str(args["hash"])], "fields": ["hashString", "leftUntilDone"]}, timeout=15).get("torrents") or []
            if not got:
                return {"ok": False, "error": "The cluster's Transmission hasn't got that torrent."}
            size, known, sets, how = int(got[0].get("leftUntilDone") or 0), True, True, "pieces"
        elif args.get("torrent"):
            meta = parse_meta(base64.b64decode(str(args["torrent"])))
            size, known = meta["size"], True
        elif args.get("magnet") and not str(args["magnet"]).startswith("magnet:"):
            return {"ok": False, "error": "A torrent, a magnet link or a .torrent file?"}
        # (none given yet, as on Add a download before one's chosen: as a magnet link, which computers can take a share)
    except (ValueError, TypeError) as ex:
        return {"ok": False, "error": str(ex)}
    except (RuntimeError, OSError) as ex:
        return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    only = chosen(args)
    with _lock:
        names, reasons, shares, caps = split_between(node, size, whole or size, pieces=how == "pieces", sets=sets, only=only)
        everyone = [node.name] + sorted(n for n in _beats if n != node.name)
        out = []
        for n in everyone:
            b = _beats.get(n) or {}
            low = bool(node.setting("downloads", "lowRoom")) if n == node.name else bool(b.get("lowRoom"))
            can = n in caps
            ticked = can and (only is None or n in only)
            out.append({"name": n, "home": n == node.name, "can": can, "ticked": ticked, "why": "" if can else reasons.get(n, "not answering"),
                        "share": int(shares[n]) if n in shares else None, "out": reasons.get(n, "") if ticked and n not in names else "",
                        "low": low, "room": int(caps[n]) if can else None})
    # (two computers at least; for a download on one other computer, one besides it: it stops, and copies what it has)
    return {"ok": True, "computers": out, "size": size if known else None, "short": int(shares["?"]) if "?" in shares else 0, "how": how,
            "enough": (any(n != on for n in names) if on else len(names) >= 2) and "?" not in shares}


def act_pause(node, args):
    """A download paused, or going on. Paused, its computers stop downloading it, and stop copying it to the home too
    unless copy says to go on with that (the user, 2026-12-14: "when you hit pause have an option to keep copying from
    the split computers" -> "All of them": any download on other computers, split or not)."""
    with _lock:
        mem = book(node)
        e = entry_of(mem, str(args.get("id") or ""))
        if not e:
            return {"ok": False, "error": "No such download."}
        e["paused"] = bool(args.get("paused"))
        e["pauseCopy"] = bool(e["paused"] and args.get("copy"))
        h = _turn["holder"]
        if e["paused"] and not e["pauseCopy"] and h and h[0] == e["id"]:  # (its turn to copy ends at its next piece)
            _turn.update(holder=None, told=None)
        mem.save()
    return {"ok": True, "message": "%s %s." % (e["name"], "going on" if not e["paused"] else
                                               "paused; what its computers have finished is still copied to %s" % node.name if e["pauseCopy"] else
                                               "paused, its copying too")}


def act_after(node, args):
    """Once it's on pi: pi takes over, or its computers keep seeding it (changed any time before pi took it; a download
    kept seeding is handed to pi so)."""
    after = args.get("after")
    if after not in ("home", "keep"):
        return {"ok": False, "error": "pi takes over, or the computer keeps seeding it?"}
    with _lock:
        mem = book(node)
        e = entry_of(mem, str(args.get("id") or ""))
        if not e:
            return {"ok": False, "error": "No such download."}
        if e.get("tr"):
            return {"ok": False, "error": "It goes back to %s's Transmission once its pieces are here." % node.name}
        e["after"] = after
        if e["state"] == "seeding" and after == "home":
            e["state"] = "checking"
        mem.save()
    return {"ok": True, "message": "%s: %s." % (e["name"], "%s takes it over once it's there" % node.name if after == "home" else "its computers keep seeding it")}


def act_remove(node, args):
    """A download taken off the cluster's computers (their copies deleted); pi's copy stays if it's all there."""
    with _lock:
        mem = book(node)
        e = entry_of(mem, str(args.get("id") or ""))
        if not e:
            return {"ok": False, "error": "No such download."}
        if e["id"] in _finishing:
            return {"ok": False, "error": "It's being handed to %s just now: try again in a moment." % node.name}
        for p in e["parts"]:
            add_drop(mem, p["device"], e["hash"], e["id"], True)
            p["batch"] = None  # (a turn going on stops at its next piece)
        mem["list"] = [x for x in mem["list"] if x["id"] != e["id"]]
        if _turn["holder"] and _turn["holder"][0] == e["id"]:
            _turn.update(holder=None, told=None)
        mem.save()
    until = time.time() + 30
    # (a piece being written into its files just now, or read back to be checked: done first. A file still open there
    # can't be deleted on Windows, and what was copied of it stayed, 2026-12-14)
    while (_writing.get(e["id"]) or _checking.get(e["id"])) and time.time() < until:
        time.sleep(0.05)
    try:
        os.remove(meta_path(node, e["id"]))
    except OSError:
        pass
    who = ", ".join(sorted({p["device"] for p in e["parts"]}))
    if e.get("tr"):  # (a torrent the cluster's Transmission began: its own files stay, with what was copied into them)
        unsplit = e["tr"].get("unsplit")  # (or a split stopped: what was copied so far stays, its Transmission gets the rest)
        going = not e.get("paused") if unsplit else e["tr"].get("wasRunning")
        trouble = ""
        if not e.get("given"):
            try:
                A = apps_mod(node)
                A.ask_tr(node, "torrent-verify", {"ids": [e["hash"]]})
                if going:
                    A.ask_tr(node, "torrent-start", {"ids": [e["hash"]]})
            except (RuntimeError, OSError) as ex:
                trouble = " (its Transmission didn't answer: %s)" % ex
        if unsplit:
            return {"ok": True, "message": "Stopped copying %s: what's copied to %s so far is kept, the rest on %s is deleted; %s's Transmission checks what it "
                                           "has and %s%s." % (e["name"], node.name, who, node.name, "downloads the rest" if going or e.get("given") else
                                                              "stays paused, as it was", trouble)}
        return {"ok": True, "message": "Stopped splitting %s: the parts on %s are deleted; %s's Transmission checks what it has (the pieces copied so far "
                                       "too) and %s%s." % (e["name"], who, node.name, "goes on by itself" if going or e.get("given") else
                                                           "stays paused, as it was", trouble)}
    if e["state"] in ("downloading", "metadata") and e.get("files"):
        for i in range(len(e["files"])):
            try:
                os.remove(dest_of(e, i) + ".part")
            except OSError:
                pass
    return {"ok": True, "message": "Removed %s from the cluster's computers%s." % (
        e["name"], "; %s keeps its copy" % node.name if e["state"] in ("seeding", "checking") else "")}


def to_runs(pieces):
    """Piece numbers, in order -> [[first, end]]: the runs of them one after another."""
    runs = []
    for k in pieces:
        if runs and runs[-1][1] == k:
            runs[-1][1] = k + 1
        else:
            runs.append([k, k + 1])
    return runs


def tr_files(files, pads, tfiles, flags):
    """A torrent's files (its torrent file's: [[name, length]]) as the cluster's Transmission lists them (tfiles, by
    name: it may have renamed them; and it may leave a v2 hybrid's padding files out, which then aren't made) ->
    (names, wanted): each one's name there (None: a padding file it doesn't list) and whether it wants it; None if they
    don't match."""
    real = [i for i in range(len(files)) if i not in pads]
    index = list(range(len(files))) if len(tfiles) == len(files) else real if len(tfiles) == len(real) else None
    if index is None:
        return None
    names, wanted = [None] * len(files), [False] * len(files)
    for k, i in enumerate(index):
        f = tfiles[k]
        if int(f.get("length") or 0) != files[i][1] or not safe_rel(str(f.get("name") or "")):
            return None
        names[i] = str(f["name"])
        wanted[i] = bool(flags[k]) if k < len(flags) else True
    return names, wanted


def act_unsplit(node, args):
    """A download split between computers as it was added, given to the cluster's Transmission instead (the user,
    2026-12-13: "you can't unsplit a torrent after you've selected to share it between computers", and for one split as
    it was added: "Copy first, then pi"). Its Transmission gets it, paused; the computers stop downloading it and say
    which pieces they have, and each copies those of its share into the files its Transmission keeps here, one at a time
    as ever; then its Transmission checks them and downloads the rest (as a split of a torrent it began is handed back:
    hand_back). Nothing they downloaded is lost. One still getting its list of files (a magnet link) goes to its
    Transmission at once."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    A = apps_mod(node)
    did = str(args.get("id") or "")
    with _lock:
        mem = book(node)
        e = entry_of(mem, did)
        if not e:
            return {"ok": False, "error": "No such download."}
        if e["state"] not in ("downloading", "metadata"):
            return {"ok": False, "error": "It isn't downloading on the computers now."}
        if e["id"] in _finishing:
            return {"ok": False, "error": "It's being handed to %s just now: try again in a moment." % node.name}
        who = ", ".join(sorted({p["device"] for p in e["parts"]}))
        if e.get("tr"):
            # (a torrent its Transmission began, split: it has it, paused. The computers stop downloading it and copy the
            # pieces they have into its files, one at a time; then it checks them and downloads the rest (the user,
            # 2026-12-14: "when you hit stop splitting, don't delete what's there, just have it finish copying" ->
            # "Copy them, then pi goes on"). Their parts are deleted once copied)
            if e["tr"].get("unsplit"):
                return {"ok": False, "error": "Its split is stopped already: what its computers have is being copied to %s." % node.name}
            e["tr"]["unsplit"] = time.time()
            mem.save()
            node.event("downloads", "%s: no longer split; %s stop downloading it and copy what they have to %s." % (e["name"], who, node.name))
            return {"ok": True, "message": "%s isn't split any more: %s stop downloading it and copy the pieces they have to %s, one at a time; then "
                                           "%s's Transmission checks them and downloads the rest." % (e["name"], who, node.name, node.name)}
        state, magnet, folder, h = e["state"], e.get("magnet"), e["folder"], e["hash"]
    try:
        top = A.top_of(folder)  # (the folder shared with the computer the cluster's Transmission runs on, as take_over does)
        amem = node.memory("apps")
        if top and top not in (amem.get("names") or []):
            A.share(node, sorted(set(amem.get("names") or []) | {top}))
        if state == "metadata":  # (its list of files not here yet: nothing to copy, its Transmission gets it all)
            if not magnet:
                return {"ok": False, "error": "It's still getting its list of files: try again in a moment."}
            A.ask_tr(node, "torrent-add", {"filename": magnet, "download-dir": folder, "paused": bool(e.get("paused"))}, timeout=30)
        else:
            b64 = meta_b64(node, did)
            if not b64:
                return {"ok": False, "error": "Its own torrent file is missing here."}
            added = bool((A.ask_tr(node, "torrent-add", {"metainfo": b64, "download-dir": folder, "paused": True}, timeout=30) or {}).get("torrent-added"))
            tell_tr_levels(node, e)  # (its files' priorities, those not downloaded too, as they were set here)
            got = A.ask_tr(node, "torrent-get", {"ids": [h], "fields": ["hashString", "files", "wanted", "status"]}, timeout=15).get("torrents") or []
            t = next((x for x in got if str(x.get("hashString") or "").lower() == h), None)
            session = A.ask_tr(node, "session-get", {"fields": ["incomplete-dir", "incomplete-dir-enabled", "rename-partial-files"]}, timeout=10) or {}
            if not t:
                return {"ok": False, "error": "The cluster's Transmission didn't take it."}
            if t.get("status") != 0:  # (it had it already, going: paused while what the computers have is copied into it)
                A.ask_tr(node, "torrent-stop", {"ids": [h]})
    except (RuntimeError, OSError) as ex:
        return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    with _lock:
        mem = book(node)
        e = entry_of(mem, did)
        if not e or e.get("tr") or e["state"] != state:
            return {"ok": False, "error": "It changed meanwhile: try again."}
        if state == "metadata":
            for p in e["parts"]:
                add_drop(mem, p["device"], h, did, True)
            mem["list"] = [x for x in mem["list"] if x["id"] != did]
            if _turn["holder"] and _turn["holder"][0] == did:
                _turn["holder"] = None
            mem.save()
        else:
            named = tr_files(e["files"], set(e.get("pads") or []), t.get("files") or [], t.get("wanted") or [])
            if named is None:
                return {"ok": False, "error": "Its files in the cluster's Transmission aren't as its torrent file lists them."}
            inc = from_linux(node, session.get("incomplete-dir") or "") if session.get("incomplete-dir-enabled") and session.get("incomplete-dir") else None
            # (was: what this changed, for Keep splitting to put back: act_keep_split)
            e["tr"] = {"names": named[0], "incomplete": inc, "suffix": session.get("rename-partial-files") is not False, "wasRunning": True,
                       "had": None, "missing": None, "unsplit": time.time(), "was": {"after": e["after"], "added": added}}
            e["after"] = "home"
            mem.save()
    if state == "metadata":
        try:
            os.remove(meta_path(node, did))
        except OSError:
            pass
        node.event("downloads", "%s: no longer split; %s's Transmission gets its list of files and downloads it." % (e["name"], node.name))
        return {"ok": True, "message": "%s isn't split any more: %s's Transmission gets its list of files and downloads it; %s's copy is deleted." % (
            e["name"], node.name, who)}
    node.event("downloads", "%s: no longer split; %s stop downloading it and copy what they have to %s." % (e["name"], who, node.name))
    return {"ok": True, "message": "%s isn't split any more: %s stop downloading it and copy the pieces they have to %s, one at a time; then %s's "
                                   "Transmission checks them and downloads the rest." % (e["name"], who, node.name, node.name)}


def act_keep_split(node, args):
    """A stopped split going on after all, while its computers still copy what they have (the user, 2026-12-22: "First
    add the option to keep splitting after you select stop splitting"): each has the rest of its own share to download
    again, as before it was stopped; what was copied meanwhile stays, and isn't copied twice. One split as it was added
    is taken out of the cluster's Transmission again, where stopping it had put it (its files stay: they're the ones its
    pieces are copied into without it too), and who seeds it in the end is as it was. One its Transmission began or had
    before, or keeps in other files (its folder for unfinished ones), stays there, paused till its pieces are here."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    did = str(args.get("id") or "")
    with _lock:
        e = entry_of(book(node), did)
        if not e:
            return {"ok": False, "error": "No such download."}
        tr = e.get("tr") or {}
        if not tr.get("unsplit"):
            return {"ok": False, "error": "Its split isn't stopped."}
        if not can_keep(e):
            return {"ok": False, "error": "What its computers had is all on %s now, for its Transmission to check. Once it has, Split between computers, on its "
                                          "card in the list, splits the rest again." % node.name}
        h, stopped_at, was = e["hash"], tr["unsplit"], tr.get("was") or {}
        out = tr.get("had") is None and all(part_path(e, i) == dest_of(e, i) + ".part" for i, nm in enumerate(tr["names"]) if nm is not None)
        _finishing.add(did)  # (held: not handed back, stopped or removed meanwhile)
    try:
        if out:
            A, added = apps_mod(node), was.get("added")
            # (there already as it was stopped: from before, or put there by this same stop, refused halfway the first time
            # (its Transmission slow to answer) and pressed again; a stop from before 2026-12-22 doesn't say. Told apart
            # by when it was added)
            if not added:
                t = (A.ask_tr(node, "torrent-get", {"ids": [h], "fields": ["hashString", "addedDate"]}, timeout=15).get("torrents") or [None])[0]
                added = t is None or abs((t.get("addedDate") or 0) - stopped_at) < 120
            if added:
                A.ask_tr(node, "torrent-remove", {"ids": [h], "delete-local-data": False}, timeout=30)
            out = added
        with _lock:
            mem = book(node)
            if out:
                del e["tr"]
                e["after"] = was.get("after") or "home"
            else:
                for k in ("unsplit", "was"):
                    e["tr"].pop(k, None)
            for idx, p in enumerate(e["parts"]):
                if p.get("ranges") is not None and not p.get("stopped"):  # (cut down to what it had: all of its share again)
                    del p["ranges"]
                    p["state"] = "downloading"
                if p["state"] == "downloading":
                    _rates.pop((did, idx), None)  # (its speed watched from now: another doesn't take over some of it as it starts again)
            for key in [k for k in _needs if k[0] == did]:  # (what each copies, worked out again; stopped again later, from what it has then)
                del _needs[key]
            mem.save()
            going = sorted({p["device"] for p in e["parts"] if p["state"] == "downloading"})
            paused = bool(e.get("paused"))
    except (RuntimeError, OSError) as ex:
        return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    finally:
        _finishing.discard(did)
    does = "its computers have all of it already, only the copying is left" if not going else \
        "%s %s" % (", ".join(going), "goes on downloading its share" if len(going) == 1 else "go on downloading their shares")
    node.event("downloads", "%s: split again; %s." % (e["name"], does))
    return {"ok": True, "message": "%s is split again: %s%s." % (e["name"], does, " once it's resumed (it's paused)" if paused and going else "")}


def can_keep(e):
    """Whether a stopped split can go on after all (act_keep_split): what its computers had isn't all handed to the
    cluster's Transmission yet."""
    return bool((e.get("tr") or {}).get("unsplit")) and e["state"] == "downloading" and not e.get("given") and e["id"] not in _finishing


def act_split(node, args):
    """A torrent the cluster's Transmission has begun, split between computers by pieces (the user, 2026-11-28: "is there
    a way to set already downloading torrents to be split by pieces between computers?" -> "yes build it"). Its
    Transmission pauses it and keeps what it has; the pieces it's still missing (of the files it wants) are shared out,
    about as many to each computer free with libtorrent that takes a list of pieces (two at least, as a split by pieces
    needs), each part copied into its files here in turn, then its Transmission checks them and goes on."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    if args.get("id"):  # (a download on one other computer: split_other)
        return split_other(node, args)
    A = apps_mod(node)
    h = str(args.get("hash") or "").lower()
    if not HASH.match(h):
        return {"ok": False, "error": "Which torrent?"}
    mem = book(node)
    with _lock:
        if any(e["hash"] == h for e in mem["list"]):
            return {"ok": False, "error": "It's on the cluster's computers already."}
    fields = ["hashString", "name", "status", "percentDone", "leftUntilDone", "metadataPercentComplete", "pieceCount", "pieceSize",
              "files", "wanted", "downloadDir", "torrentFile"]
    try:
        got = A.ask_tr(node, "torrent-get", {"ids": [h], "fields": fields}, timeout=15).get("torrents") or []
    except (RuntimeError, OSError) as ex:
        return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    t = next((x for x in got if str(x.get("hashString") or "").lower() == h), None)
    if not t:
        return {"ok": False, "error": "The cluster's Transmission hasn't got that torrent."}
    if (t.get("metadataPercentComplete") or 0) < 1:
        return {"ok": False, "error": "It hasn't got its list of files yet: try again once it has."}
    if not t.get("leftUntilDone"):
        return {"ok": False, "error": "%s has all of it already." % node.name}
    try:
        with open(from_linux(node, t.get("torrentFile") or ""), "rb") as f:
            raw = f.read()
        meta = parse_meta(raw)
    except (OSError, ValueError, TypeError) as ex:
        return {"ok": False, "error": "Its torrent file couldn't be read here: %s" % ex}
    if meta["hash"] != h or meta["pieceLength"] != t.get("pieceSize") or meta["pieces"] != t.get("pieceCount"):
        return {"ok": False, "error": "Its torrent file isn't the one its Transmission has."}
    # Its files as its Transmission names them (which may have been renamed there), and which it wants
    pads = set(meta["pads"])
    named = tr_files(meta["files"], pads, t.get("files") or [], t.get("wanted") or [])
    if named is None:
        return {"ok": False, "error": "Its files aren't as its torrent file lists them."}
    names, wanted = named
    # The computers: free, with room for their share, and libtorrent that takes a list of pieces (the home too, its
    # share put in place in its files here, as theirs are copied into them)
    left = int(t.get("leftUntilDone") or 0)
    only = chosen(args)
    able, reasons, shares, _ = split_between(node, left, left, sets=True, only=only)
    if "?" in shares:
        return {"ok": False, "error": "It doesn't fit: %s more room is needed on %s." % (sized(shares["?"]), ", ".join(able))}
    if len(able) < 2:
        said = sorted(["%s: ready" % n for n in able] + ["%s: %s" % (n, r) for n, r in reasons.items() if only is None or n in only])
        return {"ok": False, "error": "Splitting it needs two computers free with libtorrent that takes a list of pieces; %s." % (
            "; ".join(said) if said else "no other computer is answering")}
    # Paused, so its pieces stay as they are, and they're read again
    was_running = t.get("status") != 0
    try:
        A.ask_tr(node, "torrent-stop", {"ids": [h]})
        now = None
        for _ in range(20):
            got = A.ask_tr(node, "torrent-get", {"ids": [h], "fields": ["status", "pieces", "percentDone"]}, timeout=15).get("torrents") or []
            now = got[0] if got else None
            if not now or now.get("status") == 0:
                break
            time.sleep(0.25)
        session = A.ask_tr(node, "session-get", {"fields": ["incomplete-dir", "incomplete-dir-enabled", "rename-partial-files"]}, timeout=10) or {}
    except (RuntimeError, OSError) as ex:
        return {"ok": False, "error": "The cluster's Transmission: %s" % ex}
    if not now:
        return {"ok": False, "error": "It went from the cluster's Transmission."}
    bits = base64.b64decode(now.get("pieces") or "")
    n, pl = meta["pieces"], meta["pieceLength"]
    need, pos = bytearray(n), 0
    for i, (_, ln) in enumerate(meta["files"]):
        if ln and wanted[i] and i not in pads:
            for k in range(pos // pl, (pos + ln - 1) // pl + 1):
                need[k] = 1
        pos += ln
    missing = [k for k in range(n) if need[k] and not (k >> 3 < len(bits) and bits[k >> 3] & (0x80 >> (k & 7)))]
    if not missing:
        if was_running:
            A.ask_tr(node, "torrent-start", {"ids": [h]})
        return {"ok": False, "error": "%s has every piece of the files it wants already." % node.name}
    parts, at = [], 0
    cnt = counts_for(len(missing), able, shares, pl)  # (as many to each; one allowed low storage short of room, what fits)
    for name in able:
        mine = missing[at:at + cnt[name]]
        at += cnt[name]
        if mine:
            parts.append({"device": name, "pieces": [mine[0], mine[-1] + 1], "want": to_runs(mine), "state": "downloading", "copied": [0, 0],
                          "copiedBytes": 0})
    did = new_id()
    os.makedirs(meta_dir(node), exist_ok=True)
    with open(meta_path(node, did), "wb") as f:
        f.write(raw)
    inc = from_linux(node, session.get("incomplete-dir") or "") if session.get("incomplete-dir-enabled") and session.get("incomplete-dir") else None
    e = {"id": did, "hash": h, "name": t.get("name") or meta["name"], "magnet": None, "meta": True, "folder": from_linux(node, t.get("downloadDir") or ""),
         "after": "home", "where": "split", "split": "pieces", "state": "downloading", "error": None, "created": time.time(), "paused": False,
         "parts": parts, "files": meta["files"], "pieceLength": pl, "pieces": n, "size": meta["size"], "pads": meta["pads"],
         "tr": {"names": names, "incomplete": inc, "suffix": session.get("rename-partial-files") is not False, "wasRunning": was_running,
                "had": float(now.get("percentDone") or 0), "missing": len(missing), "left": left,
                "want": sum(ln for i, (_, ln) in enumerate(meta["files"]) if wanted[i] and i not in pads)}}
    with _lock:
        mem["list"].append(e)
        mem.save()
    on = ", ".join(p["device"] for p in parts)
    node.event("downloads", "%s: split between %s (the %d pieces %s's Transmission was missing)." % (e["name"], on, len(missing), node.name))
    return {"ok": True, "id": did, "message": "%s: %s's Transmission paused it (it had %d%%); the %d piece%s it's missing are split between %s, then "
                                             "copied into its files here, where its Transmission checks them and goes on." % (
                                                 e["name"], node.name, int(e["tr"]["had"] * 100), len(missing), "" if len(missing) == 1 else "s", on)}


def can_split_more(e):
    """Whether a download on one other computer (not split) can be split between computers now (the user, 2026-12-16:
    "Update the Cluster app so Transmission torrents downloading on another computer still have the option to split"):
    downloading there with its list of files known, not paused nor a split stopped."""
    p = e["parts"][0] if len(e.get("parts") or []) == 1 else None
    return bool(p and not is_split(e) and not e.get("tr") and e["state"] == "downloading" and e.get("files") and e.get("pieces")
                and p["state"] == "downloading" and not p.get("pieces") and not p.get("stopped") and not e.get("paused"))


def missing_of(e):
    """(the home) A download on one computer: the pieces of the files it downloads it hasn't got, as its last word said
    (a list), what it has (a bitfield) and their bytes; None till it has said."""
    seen = _seen.get((e["id"], 0))
    if not seen or seen[1] is None:
        return None
    n = e["pieces"]
    missing = list(mask_pieces(need_of(e, 0, e["parts"][0])[0] & ~mask_of(seen[1], n), n))
    return missing, seen[1], sum(piece_bytes(e, k) for k in missing)


def split_other(node, args):
    """A download on one other computer (not split), split between computers by pieces (the user, 2026-12-16: "Update the
    Cluster app so Transmission torrents downloading on another computer still have the option to split"): its computer's
    Transmission stops it and copies what it has to the home, in its turns as ever; the pieces it hasn't got (of the files
    downloaded) are shared out between the computers ticked (it too, with libtorrent, where ticked), about as many to
    each, as a torrent the cluster's Transmission began is (act_split), each copied to the home as it's finished; joined
    there as any split is. Nothing it downloaded is lost."""
    did = str(args.get("id") or "")
    with _lock:
        mem = book(node)
        e = entry_of(mem, did)
        if not e:
            return {"ok": False, "error": "No such download."}
        if not can_split_more(e):
            return {"ok": False, "error": "It can't be split now: only a download on one computer, downloading there, its list of files come, not paused."}
        got = missing_of(e)
        device = e["parts"][0]["device"]
        if not got:
            return {"ok": False, "error": "%s hasn't said which pieces it has yet: try again in a moment." % device}
        missing, have, left = got
        if not missing:
            return {"ok": False, "error": "%s has every piece of it already: it's being copied to %s." % (device, node.name)}
    only = chosen(args)
    able, reasons, shares, _ = split_between(node, left, wanted_bytes(e) or e["size"], sets=True, only=only)
    if "?" in shares:
        return {"ok": False, "error": "It doesn't fit: %s more room is needed on %s." % (sized(shares["?"]), ", ".join(able))}
    if not [n for n in able if n != device]:
        said = sorted(["%s: ready" % n for n in able] + ["%s: %s" % (n, r) for n, r in reasons.items() if (only is None or n in only) and n != device])
        return {"ok": False, "error": "Splitting it needs another computer free with libtorrent that takes a list of pieces; %s." % (
            "; ".join(said) if said else "no other computer is answering")}
    with _lock:
        mem = book(node)
        e = entry_of(mem, did)
        got = missing_of(e) if e and can_split_more(e) else None
        if not got or not got[0]:
            return {"ok": False, "error": "It changed meanwhile: try again."}
        missing, have, _ = got  # (as its computer says now: what it finished meanwhile stays its own)
        p0 = e["parts"][0]
        pl, parts, at = e["pieceLength"], [], 0
        cnt = counts_for(len(missing), able, shares, pl)  # (as many to each; one allowed low storage short of room, what fits)
        for name in able:
            mine = missing[at:at + cnt[name]]
            at += cnt[name]
            if mine:
                parts.append({"device": name, "pieces": [mine[0], mine[-1] + 1], "want": to_runs(mine), "state": "downloading", "copied": [0, 0],
                              "copiedBytes": 0})
        # (its computer's Transmission stops it: what it has is its part now, copied in its turns as ever)
        p0.update(ranges=have_ranges(e, ranges_of(e, p0), have), state="downloaded", stopped=True, ver=int(p0.get("ver") or 0) + 1)
        e["parts"] = [p0] + parts
        e.update(split="pieces", where="split")
        _rates.pop((e["id"], 0), None)
        mem.save()
    on = ", ".join(p["device"] for p in parts)
    node.event("downloads", "%s: split between %s (the %d pieces %s hadn't got); %s copies what it has." % (e["name"], on, len(missing), device, device))
    return {"ok": True, "id": did, "message": "%s: %s stops downloading it and copies the pieces it has to %s; the %d piece%s it hadn't got are split "
                                             "between %s, each copied to %s as it's downloaded." % (
                                                 e["name"], device, node.name, len(missing), "" if len(missing) == 1 else "s", on, node.name)}


def ask_peers(node, hashes=None, did=None):
    """(the home) Downloads on other computers: their trackers asked for more peers now, by each computer for its part
    (the user, 2026-12-16: "Downloads that are split or on another computer should be able to ask the tracker for peers
    on their own, and also respond when you tap "Ask tracker for peers" for all downloads"). did: one; hashes: those (of
    the torrents of pi's Transmission asked); neither: every one. -> how many."""
    now = time.time()
    with _lock:
        mem = book(node)
        these = [e for e in mem["list"] if e["state"] in ("downloading", "metadata", "seeding") and
                 (e["id"] == did if did else e["hash"] in hashes if hashes is not None else True)]
        for e in these:
            _asks[e["id"]] = now
        names = {p["device"] for e in these for p in e["parts"]}
    for name in names:  # (each told now, not at its next word)
        nudge(node, name)
    return len(these)


def speed_words(v):
    return ("%g MB" % (v / float(1 << 20))) if v >= 1 << 20 else "%d KB" % (v >> 10)


def act_copy_cap(node, args):
    """(the home) The most the other computers copy to it a second (the user, 2026-12-17: "make a setting in clusters top
    transmission settings to set max copy to pi speed with a dropdown menu listing different speeds to choose from"):
    bps, one of COPY_CAPS, or None: no limit. A turn going on keeps to it from its next piece (cap_wait)."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps the list of downloads."}
    v = args.get("bps")
    if v is not None and (isinstance(v, bool) or not isinstance(v, (int, float)) or int(v) not in COPY_CAPS):
        return {"ok": False, "error": "That isn't one of the speeds offered."}
    v = None if v is None else int(v)
    with _lock:
        mem = book(node)
        mem["copyCap"] = v
        _home_cap["bps"] = v
        mem.save()
    said = "Copies to %s: %s." % (node.name, "no limit" if v is None else "at most %s a second" % speed_words(v))
    node.event("downloads", said)
    return {"ok": True, "message": said, "copyCap": v}


def act_reannounce(node, args):
    """(the home) A download on other computers: its trackers asked for more peers now, by each of its computers."""
    if not is_home(node):
        return {"ok": False, "error": "Ask the device that keeps Transmission's files."}
    n = ask_peers(node, did=str(args.get("id") or "")) if args.get("id") else ask_peers(node)
    if not n:
        return {"ok": False, "error": "It isn't downloading or seeding on other computers now."}
    return {"ok": True, "message": "Its computers ask its trackers for more peers now." if args.get("id") else
            "The computers ask the trackers for more peers for %d download%s now." % (n, "" if n == 1 else "s")}


def act_get_transmission(node, args):
    """Transmission put on this Pi (Debian's transmission-daemon, by the root helper), so it can take its share of the
    cluster's downloads (the user, 2026-11-25: "New buttons"; a phone's app has its own, a PC's is in its Linux)."""
    if node.simulate:
        return {"ok": False, "error": "Not while simulated."}
    if PHONE or WINDOWS:
        return {"ok": False, "error": "Not on %s: %s." % (node.name, "its app has Transmission built in" if PHONE else "setup.py --linux sets up its Linux for it")}
    a = node.root("install-transmission", timeout=1800)
    return {"ok": True, "message": "Transmission is on %s now: it can take its share of downloads." % node.name} if a.get("ok") else {"ok": False, "error": a.get("error")}


def act_get_libtorrent(node, args):
    """libtorrent put on this computer (a Pi: Debian's python3-libtorrent; the PC: in its Linux, with python3), for
    downloads split by pieces."""
    if node.simulate:
        return {"ok": False, "error": "Not while simulated."}
    if PHONE:  # (built into the Cluster app: nothing to get)
        if phonesys().call("pieces-available").get("available"):
            _dev["piecesAt"] = 0
            return {"ok": True, "message": "libtorrent is built into %s's Cluster app." % node.name}
        return {"ok": False, "error": "This phone's Cluster app has no libtorrent of its own yet: update the app."}
    if WINDOWS:
        code, out = apps_mod(node).wsl_call(node, ["install-libtorrent"], 1800)
        a = {"ok": code == 0, "error": out.splitlines()[-1] if out else str(code)}
        if a["ok"]:
            with open(os.path.join(node.state_dir, "libtorrent-ok"), "w", encoding="utf-8") as f:
                f.write(time.strftime("%Y-%m-%d %H:%M:%S\n"))
    else:
        a = node.root("install-libtorrent", timeout=1800)
    _dev["pieces"] = None
    return {"ok": True, "message": "libtorrent is on %s now." % node.name} if a.get("ok") else {"ok": False, "error": a.get("error")}


ACTIONS = {
    "beat": {"run": act_beat, "hidden": True},
    "nudge": {"run": act_nudge, "hidden": True},
    "add": {"run": act_add, "hidden": True},
    "list": {"run": act_list, "hidden": True},
    "pause": {"run": act_pause, "hidden": True},
    "after": {"run": act_after, "hidden": True},
    "remove": {"run": act_remove, "hidden": True},
    "split": {"run": act_split, "hidden": True},
    "splitPlan": {"run": act_split_plan, "hidden": True},
    "unsplit": {"run": act_unsplit, "hidden": True},
    "keepSplit": {"run": act_keep_split, "hidden": True},
    "reannounce": {"run": act_reannounce, "hidden": True},
    "copyCap": {"run": act_copy_cap, "hidden": True},
    "files": {"run": act_files, "hidden": True},
    "filePriority": {"run": act_file_priority, "hidden": True},
    "getTransmission": {"title": "Get Transmission (to take part in downloads)", "run": act_get_transmission,
                        "confirm": "Download and install Transmission here (Debian's transmission-daemon, a few MB)?", "hidden": PHONE or WINDOWS},
    "getLibtorrent": {"title": "Get libtorrent (to split a big file by pieces)", "run": act_get_libtorrent,
                      "confirm": "Download and install libtorrent here (a few MB from Debian)?", "hidden": PHONE},  # (a phone's app has it built in)
}
ROUTES = {"PUT /api/downloads/piece": route_piece}


def told_at_once(run):
    """(the home) A change made on the page reaches the computers at once, not at their next word: each computer with a
    part of a download (before the change and after it) nudged, so says its word now and hears what changed."""
    def go(node, args):
        home = is_home(node)
        before = part_devices(node) if home else set()
        answer = run(node, args)
        if home and isinstance(answer, dict) and answer.get("ok"):
            for name in sorted(before | part_devices(node)):
                nudge(node, name)
        return answer
    return go


def part_devices(node):
    with _lock:
        return {p["device"] for e in book(node)["list"] for p in e.get("parts") or [] if p.get("device")}


for _name in ("add", "pause", "after", "remove", "split", "unsplit", "keepSplit", "copyCap", "filePriority"):
    ACTIONS[_name]["run"] = told_at_once(ACTIONS[_name]["run"])


def tick(node):
    sample_net(node)
    if is_home(node):
        home_tick(node)
    device_tick(node)  # (the home's too: its own share of a split)


def status(node):
    ok, why = _dev.get("free") or (True, "")
    have, reserve = room(node)
    busy, mbit = net_busy(node)
    out = {"ready": ready(node), "free": ok, "why": why, "room": have, "reserve": reserve, "net": busy, "mbit": mbit,
           "home": is_home(node), "pieces": _dev["pieces"], "error": _dev["error"], "copying": _copy["what"]}
    parts = []
    if out["home"]:
        mem = book(node)
        out["copyCap"] = mem.get("copyCap") if mem.get("copyCap") in COPY_CAPS else None  # (its Copies at most: the app's menu)
        n = len(mem["list"])
        copying = next((e["name"] for e in mem["list"] if _turn["holder"] and e["id"] == _turn["holder"][0]), None)
        parts.append("Keeps the list of downloads on other computers: %d%s" % (n, " (copying %s here)" % copying if copying else ""))
        mine = len((_dev["answer"] or {}).get("want") or [])
        if mine:
            parts.append("its own share of %d of them here%s" % (mine, "" if ok else " (paused: %s)" % why))
    elif not out["ready"]:
        parts.append("Can't download here yet: %s" % ("its Linux for it isn't set up (setup.py --linux)" if WINDOWS else "no Transmission here (Get Transmission puts it in)"))
    else:
        rep = (_dev["answer"] or {}).get("want") or []
        parts.append("Downloads here: %d torrent%s" % (len(rep), "" if len(rep) == 1 else "s") + ("" if ok else " (paused: %s)" % why))
        parts.append("%s of room" % gb(max(0, have - reserve)))
    if busy is not None:
        parts.append("network %s" % ("%.1f MB/s" % (busy / 1e6) if busy >= 1e6 else "%d KB/s" % round(busy / 1e3)))
    if _copy["what"]:
        parts.append("copying %s to %s%s" % (_copy["what"], (_dev["home"] or {}).get("name") or "its home",
                                             " (%.1f MB/s)" % (_copy["rate"] / 1e6) if _copy["rate"] else ""))
    out["summary"] = " · ".join(parts)
    out["warnings"] = [w for w in (_dev["error"], _copy["error"]) if w]
    return out
