"""
ftp.py - Cluster module, on a Pi or a Windows PC: an FTP link to its shared folders for the cluster's phones (the user,
2026-11-23/25: phones "mount them as an ftp link built into the app"; the Cluster app on a phone opens it) and its
computers (the user, 2026-12-02: "allow computers to run the ftp as well", both ways: a Windows PC of the cluster
shares its folders as a Pi does, and the Cluster app on a computer opens them as a phone's does).

What it shares: the folders this Pi shares on the network already (its NFS exports, /etc/exports: those the PC has
as drives), and those its switches share (your whole home, Downloads, Videos, ...: the user, 2026-11-25, "New
buttons"; the root helper shares them over NFS too, to Tailscale's addresses only, for the PC's drives), each at the
top by its name. With your whole home shared, nothing in it whose name starts with a dot is shown or reachable (the
user, 2026-11-25: "exclude hidden folders from the whole home share", hidden files too); over NFS, which can't leave
folders out of a share, it goes as each folder in it that isn't hidden ("Each visible folder"). Who: only over Tailscale, and only a phone of the cluster, logging in with
its name and its own key (the one it gave this Pi: ht_cluster.py's take_phone; it changes only if the phone's app is
put in again). What a phone can do there: list, fetch, send files and make folders; not delete or rename anything.
FTP itself is plain text, but over Tailscale it's encrypted on the way.

A computer's Cluster app logs in another way: it asks this device for a login (GET /api/ftp/login, which only this
account's own devices may ask, as everything of the service's) and gets one for its own Tailscale address only, for
LOGIN_S; with it, the same as a phone.

On a phone (the user, 2026-12-02: "can ftp work for phones too?", phones sharing their folders, Android and iPhone):
the same server in the Cluster app's own Python (pyftpdlib comes with the app), sharing what its switches say: on
Android the phone's whole storage, Downloads, its photos and videos (DCIM, Pictures, Movies), Hand Tracker's takes,
Music and Documents (once Android's All files access is on for the app); on an iPhone the Cluster app's own folder
(in the Files app), only while the app is open. A phone can't take other phones' keys, so everyone logs in to a phone
with a login it gives (GET /api/ftp/login, asked through a Pi: the Pi says whose request it passes on,
X-HT-Cluster-From).

On a Windows PC: no NFS (its switches' folders are shared over FTP only), its top folder's links are junctions (which
need no administrator), and hidden there also means Windows' hidden or system files (AppData, say).

pyftpdlib runs it (MIT, about 0.2 MB): "Get the FTP server" puts it in, this device's own choice: on a Pi Debian's
python3-pyftpdlib (the root helper), on a Windows PC pyftpdlib from PyPI into the service's own Python (with the two
small packages a newer Python needs for it); until then it says so.
"""

import os
import re
import secrets
import stat
import sys
import threading
import time

TITLE = "FTP link (phones and computers)"
ORDER = 62
ON = True
EVERY = 10
PLATFORMS = ("linux", "windows", "android", "ios")
PORT = 2121
PASSIVE = (2122, 2141)  # (a link's data on one of these)
PERMS = "elrawm"  # list folders and files, fetch, append, send, make folders (no delete, rename or changing modes)
ROOT_NAME = "ftp-root"  # (in the state folder: a link to each shared folder, which pyftpdlib serves)
SHARE = [("shareHome", "~", "your whole home folder"), ("shareDownloads", "Downloads", "Downloads"), ("shareVideos", "Videos", "Videos"),
         ("shareMusic", "Music", "Music"), ("sharePictures", "Pictures", "Pictures"), ("shareDocuments", "Documents", "Documents")]
# (a phone's own: what's in its storage; "@takes" for Hand Tracker's takes, wherever the app says they are)
PHONE_SHARE = {
    "android": [("shareRoot", "~", "the phone's whole storage"), ("shareDownloads", ["Download"], "Downloads"),
                ("sharePhotos", ["DCIM", "Pictures", "Movies"], "photos and videos (DCIM, Pictures, Movies)"),
                ("shareTakes", "@takes", "Hand Tracker's takes"), ("shareMusic", ["Music"], "Music"), ("shareDocuments", ["Documents"], "Documents")],
    "ios": [("shareFiles", "~", "this app's own folder (in the Files app)")],
}
PLATFORM = os.environ.get("HT_CLUSTER_PLATFORM") or ""
if PLATFORM in PHONE_SHARE:
    SHARE = PHONE_SHARE[PLATFORM]
HOME_LABEL = {"android": "Phone storage", "ios": "Cluster files"}  # (its whole storage, or the app's folder, at the top)
SETTINGS = [{"key": k, "title": "Share %s" % words, "default": False} for k, _, words in SHARE]
SHARES = "/etc/exports.d/ht-cluster-shares.exports"  # (the root helper's share-folders: the switches' folders)
OTHERS = ("/etc/exports", "/etc/exports.d/ht-cluster.exports")  # (yours, and Transmission's: not shared twice)
SHARE_RETRY_S = 600  # (a share that didn't go in, tried again after this)
FOLDER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.+-]{0,59}$")  # (the root helper's own check: names it shares)
NFS_MAX = 40  # (the root helper takes at most this many)
LOGIN_S = 12 * 3600  # (a computer's login: for its own address, this long after it last asked)
PYFTPDLIB = "pyftpdlib==2.2.0"  # (a Windows PC's, from PyPI: the one the checks use)

_state = {"server": None, "error": None, "folders": [], "at": 0, "have": None, "haveAt": 0, "home": None}
_share = {"failed": None, "at": 0, "error": None, "capped": False}
_lock = threading.Lock()
_logins = {}  # a computer's Tailscale address -> {"key", "until"}


def available(node):
    """Whether pyftpdlib's here (looked at once a minute)."""
    if _state["have"] is not None and time.time() - _state["haveAt"] < 60:
        return _state["have"]
    try:
        import pyftpdlib  # noqa: F401

        ok = True
    except ImportError:
        ok = False
    _state.update(have=ok, haveAt=time.time())
    return ok


def exported(node, path):
    """The folders an NFS exports file shares: [path]."""
    out = []
    for line in (node.read(path, "") or "").splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        m = re.match(r'^"([^"]+)"|^(\S+)', line)
        p = (m.group(1) or m.group(2)) if m else ""
        p = p.rstrip("/") or p
        if p.startswith("/") and p not in out:
            out.append(p)
    return out


def is_phone(node):
    return bool(getattr(node, "phone", False))


def home_dir(node):
    sim = (os.environ.get("HT_CLUSTER_FTP_HOME") or os.environ.get("HT_CLUSTER_SIM_HOME")) if node.simulate else None
    if not sim and is_phone(node):  # (Android's storage, or the iPhone app's own folder: as the app says)
        sim = os.environ.get("HT_CLUSTER_PHONE_STORAGE") or os.environ.get("HT_CLUSTER_PHONE_FILES")
    return os.path.normpath(sim or os.path.expanduser("~"))


def label(node, f):
    """A shared folder's name at the top: its own, or on a phone "Phone storage" / "Cluster files" for its whole."""
    if is_phone(node) and os.path.normcase(os.path.normpath(f)) == os.path.normcase(home_dir(node)):
        return HOME_LABEL.get(PLATFORM) or "Phone storage"
    return os.path.basename(f.rstrip("/\\")) or f


def wanted(node):
    """The folders its switches share, those there: [(name: "~" for your whole home, path)]."""
    home, out = home_dir(node), []
    for key, names, _ in SHARE:
        if not node.setting("ftp", key):
            continue
        if names == "@takes":  # (a phone's Hand Tracker takes: where the app says they are)
            t = os.environ.get("HT_CLUSTER_PHONE_RECORDINGS") or ""
            pairs = [(os.path.basename(t.rstrip("/")) or "Hand Tracker", t)] if t else []
        else:
            pairs = [(n, home if n == "~" else os.path.join(home, n)) for n in ([names] if isinstance(names, str) else names)]
        for name, p in pairs:
            if os.path.isdir(p) and not os.path.islink(p) and p not in [x[1] for x in out]:
                out.append((name, p))
    return out


def nfs_wanted(node):
    """What its switches share over NFS: [(folder name in your home, path)], your whole home as each folder in it that
    isn't hidden (NFS can't leave folders out of a share); names the root helper can share."""
    out = []
    for name, p in wanted(node):
        if name != "~":
            subs = [name]
        else:
            try:
                subs = sorted(e.name for e in os.scandir(p) if not e.name.startswith(".") and e.is_dir(follow_symlinks=False))
            except OSError:
                subs = []
        for n in subs:
            q = p if name != "~" else os.path.join(p, n)
            if FOLDER.match(n) and q not in [x[1] for x in out]:
                out.append((n, q))
    return out


def same(a):
    """A path to compare (resolved; on Windows without regard to case)."""
    return os.path.normcase(os.path.realpath(a))


def is_hidden(path, name):
    """Its name starts with a dot, or (on Windows) Windows keeps it hidden or as the system's."""
    if name.startswith("."):
        return True
    if os.name != "nt":
        return False
    try:
        return bool(os.lstat(path).st_file_attributes & (stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM))
    except FileNotFoundError:
        return False  # (one about to be made: a file sent, a new folder)
    except (OSError, AttributeError):
        return True  # (one it can't look at isn't shown)


def hidden_in(real, folders, home):
    """Whether a path (resolved) is, or is in, something hidden in your home, with your whole home among the shared
    folders."""
    home = os.path.realpath(home)
    if same(home) not in [same(f) for f in folders]:
        return False
    base = home.rstrip(os.sep) + os.sep
    if not os.path.normcase(real).startswith(os.path.normcase(base)):
        return False
    path = home
    for part in real[len(base):].split(os.sep):
        if part:
            path = os.path.join(path, part)
            if is_hidden(path, part):
                return True
    return False


def visible(names, real, folders, home):
    """A folder's names as the phones see them: with your whole home shared, those in it not hidden."""
    h = same(home)
    r = os.path.normcase(real)
    if h in [same(f) for f in folders] and (r == h or r.startswith(h.rstrip(os.sep) + os.sep)):
        return [n for n in names if not is_hidden(os.path.join(real, n), n)]
    return names


def shared_folders(node):
    """This Pi's NFS exports in /etc/exports (the folders it shares on the network: those the PC has as drives), and
    those its switches share: [path] (simulated: HT_CLUSTER_FTP_FOLDERS for the exports)."""
    if node.simulate:
        out = [p for p in (os.environ.get("HT_CLUSTER_FTP_FOLDERS") or "").split(os.pathsep) if p and os.path.isdir(p)]
    elif getattr(node, "windows", False) or is_phone(node):  # (no NFS: only its switches' folders)
        out = []
    else:
        out = [p for p in exported(node, "/etc/exports") if os.path.isdir(p)]
    for _, p in wanted(node):
        if p not in out:
            out.append(p)
    return out


def sync_shares(node):
    """The switches' folders shared over NFS too (the root helper, to Tailscale's addresses only), but not those
    /etc/exports or Transmission's share has already; one that didn't go in is tried again after SHARE_RETRY_S."""
    if node.simulate or getattr(node, "windows", False) or is_phone(node):  # (a Windows PC, a phone: over FTP only)
        return
    others = set(p for f in OTHERS for p in exported(node, f))
    need = [(n, p) for n, p in nfs_wanted(node) if p not in others]
    _share["capped"] = len(need) > NFS_MAX
    need = need[:NFS_MAX]
    if sorted(p for _, p in need) == sorted(exported(node, SHARES)):
        _share.update(failed=None, error=None)
        return
    key = "|".join(n for n, _ in need)
    if _share["failed"] == key and time.time() - _share["at"] < SHARE_RETRY_S:
        return
    a = node.root("share-folders", *[n for n, _ in need], timeout=1800)
    _share.update(at=time.time(), failed=None if a.get("ok") else key, error=None if a.get("ok") else a.get("error") or "it didn't go in")
    if not a.get("ok"):
        node.event("ftp", "The folders didn't get shared over the network: %s" % _share["error"], bad=True)
    elif need:
        node.event("ftp", "Shared over the network (NFS, to Tailscale's addresses only): %s." % ", ".join(n for n, _ in need))
    else:
        node.event("ftp", "Its switches share no folders over the network now.")


def is_link(p):
    """One of the top folder's links: a symbolic link, or on Windows a junction."""
    if os.path.islink(p):
        return True
    try:  # (os.path.isjunction only from Python 3.12)
        return os.name == "nt" and os.lstat(p).st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT
    except (OSError, AttributeError):
        return False


def link_to(p):
    """Where a link leads (as written; Windows' \\?\ left off), to compare."""
    try:
        t = os.readlink(p)
    except OSError:
        return None
    if t.startswith("\\\\?\\"):
        t = t[4:]
    return os.path.normcase(os.path.normpath(t))


def make_link(target, p):
    if os.name == "nt":  # (a junction: no administrator needed, as a symbolic link would be)
        import _winapi

        _winapi.CreateJunction(target, p)
    else:
        os.symlink(target, p)


def root_dir(node, folders):
    """The FTP's top folder: a link to each shared folder, by its name (made again as they change)."""
    root = os.path.join(node.state_dir, ROOT_NAME)
    os.makedirs(root, exist_ok=True)
    want, names = {}, set()
    for f in folders:
        name = label(node, f) or "root"
        base, n = name, 2
        while name.lower() in names:
            name, n = "%s %d" % (base, n), n + 1
        names.add(name.lower())
        want[name] = f
    for name in os.listdir(root):
        p = os.path.join(root, name)
        if is_link(p) and (name not in want or link_to(p) != os.path.normcase(os.path.normpath(want[name]))):
            if os.path.islink(p):
                os.remove(p)
            else:
                os.rmdir(p)  # (a junction: only itself goes, never what it leads to)
    for name, f in want.items():
        p = os.path.join(root, name)
        if not os.path.lexists(p):
            make_link(f, p)
    return root


def make_server(node, root, folders):
    from pyftpdlib.authorizers import AuthenticationFailed, DummyAuthorizer
    from pyftpdlib.filesystems import AbstractedFS
    from pyftpdlib.handlers import FTPHandler
    from pyftpdlib.servers import ThreadedFTPServer

    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if here not in sys.path:
        sys.path.insert(0, here)
    import ht_cluster
    import hmac

    home = home_dir(node)

    class Phones(DummyAuthorizer):
        """A phone of the cluster, by its name and its own key (those it gave this device); or a computer's Cluster
        app, as "computer" with the login this device gave its address (route_login)."""

        def validate_authentication(self, username, password, handler):
            if username == "computer":
                ip = str(ht_cluster._ip(handler.remote_ip) or "")
                with _lock:
                    got = _logins.get(ip)
                if got and got["until"] > time.time() and hmac.compare_digest(str(password).encode(), got["key"].encode()):
                    return
                raise AuthenticationFailed("Not a computer of this cluster (or its login ran out: ask again).")
            phones = node.config.get("phones") or {}
            for addr, p in phones.items():
                if (isinstance(p, dict) and p.get("name") == username and p.get("key")
                        and hmac.compare_digest(str(password).encode(), str(p["key"]).encode())):
                    return
            raise AuthenticationFailed("Not a phone of this cluster.")

        def get_home_dir(self, username):
            return root

        def has_user(self, username):
            return True

        def has_perm(self, username, perm, path=None):
            return perm in PERMS

        def get_perms(self, username):
            return PERMS

        def get_msg_login(self, username):
            return "This device's shared folders."

        def get_msg_quit(self, username):
            return "Bye."

    class Shared(AbstractedFS):
        """Its top folder, and inside the shared folders its links lead to (nothing else)."""

        def validpath(self, path):
            real = os.path.realpath(path)
            if same(real) == same(root):
                return True
            folders = list(_state["folders"])  # (as they are now: the switches change them)
            if hidden_in(real, folders, home):
                return False
            r = os.path.normcase(real)
            allowed = [same(f) for f in folders]
            return any(r == a or r.startswith(a.rstrip(os.sep) + os.sep) for a in allowed)

        def listdir(self, path):
            return visible(os.listdir(path), os.path.realpath(path), list(_state["folders"]), home)

        listdirinfo = listdir

    class Handler(FTPHandler):
        authorizer = Phones()
        abstracted_fs = Shared
        passive_ports = range(PASSIVE[0], PASSIVE[1])
        banner = "Cluster: this device's shared folders, for the cluster's phones and computers."

        def on_connect(self):
            # (only over Tailscale: this account's own devices)
            if not (node.simulate or ht_cluster.is_tailscale(self.remote_ip)):
                self.close()

    # (a Pi: every address, IPv4 too; on Windows "::" takes IPv6 only, so there its IPv4 ones, Tailscale's among them)
    where = "127.0.0.1" if node.simulate else "0.0.0.0" if getattr(node, "windows", False) or is_phone(node) else "::"
    return ThreadedFTPServer((where, ftp_port(node)), Handler)


def ftp_port(node):
    return int(os.environ.get("HT_CLUSTER_FTP_PORT") or PORT) if node.simulate else PORT


def route_login(node, h, query):
    """A computer's Cluster app: a login to this device's FTP link, for its own address only (GET /api/ftp/login: as
    every request, only from this account's own devices). The same one again while it lasts, for LOGIN_S more."""
    if not available(node) or not _state["server"]:
        return node.send(h, 409, {"error": "%s's FTP link isn't on (Get the FTP server, under FTP link)." % node.name})
    import ht_cluster

    ip = str(ht_cluster._ip(h.client_address[0]) or "")
    if is_phone(node):  # (asked through a Pi, which says whose request it is: only a Pi with this phone's key gets here)
        ip = str(ht_cluster._ip(h.headers.get("X-HT-Cluster-From") or "") or ip)
    if not ip:
        return node.send(h, 400, {"error": "No address to give a login for."})
    now = time.time()
    with _lock:
        for a in [a for a, l in _logins.items() if l["until"] < now]:
            del _logins[a]
        got = _logins.get(ip) or {"key": secrets.token_urlsafe(32)}
        got["until"] = now + LOGIN_S
        _logins[ip] = got
    return node.send(h, 200, {"user": "computer", "key": got["key"], "port": ftp_port(node)})


def tick(node):
    sync_shares(node)  # (for the PC's drives too: whether or not the FTP server's here)
    if not available(node):
        return
    folders = shared_folders(node)
    with _lock:
        if folders != _state["folders"] or not _state["server"]:
            _state["folders"] = folders
            try:
                root = root_dir(node, folders)
                if not _state["server"]:
                    server = make_server(node, root, folders)
                    threading.Thread(target=server.serve_forever, kwargs={"handle_exit": False}, daemon=True, name="ftp").start()
                    _state.update(server=server, error=None)
                    node.event("ftp", "The FTP link to this device's shared folders is on (port %d), for the phones and computers." % PORT)
            except Exception as e:  # (said in its status, tried again at the next tick)
                _state["error"] = str(e)[:300]


def stopping(node):
    s = _state["server"]
    if s:
        try:
            s.close_all()
        except Exception:
            pass


def status(node):
    if not available(node):
        if is_phone(node):
            return {"summary": "This app's build has no FTP server (a newer one has)", "ready": False}
        return {"summary": "Its FTP server isn't here yet: Get the FTP server puts it in (%s, about 0.2 MB)" % ("pyftpdlib, from PyPI" if getattr(node, "windows", False) else "Debian's"),
                "ready": False, "missing": True,
                "warnings": ["Sharing over the network didn't work: %s" % _share["error"]] if _share["error"] else []}
    if _state["error"]:
        return {"summary": "The FTP link didn't start", "warnings": [_state["error"]], "ready": False}
    folders = _state["folders"]
    warnings = ["Sharing over the network didn't work: %s" % _share["error"]] if _share["error"] else []
    if _share["capped"]:
        warnings.append("Only the first %d folders of your home are shared over the network (NFS)" % NFS_MAX)
    if PLATFORM == "android" and is_phone(node) and any(node.setting("ftp", k) for k, _, _ in SHARE):
        try:
            os.listdir(home_dir(node))
        except OSError:
            warnings.append("Cluster can't read this phone's files yet: turn on All files access for it (Allow, under This phone in the cluster)")
    if not folders:
        return {"summary": "On, but this device shares no folders yet (its ⚙ settings, under FTP link, can share some)",
                "ready": True, "port": PORT, "folders": [], "warnings": warnings}
    names = [label(node, f) for f in folders]
    return {"summary": "Phones and computers see %s over FTP (port %d)" % (", ".join(names), PORT), "ready": True, "port": PORT, "folders": names, "warnings": warnings}


def act_get(node, args):
    """pyftpdlib put on this device, for the FTP link: a Pi's Debian's (the root helper); a Windows PC's from PyPI,
    into the service's own Python (as the user: no administrator)."""
    if node.simulate:
        return {"ok": False, "error": "Not while simulated."}
    if getattr(node, "windows", False):
        py = sys.executable
        if os.path.basename(py).lower() == "pythonw.exe":
            py = os.path.join(os.path.dirname(py), "python.exe")
        code, out, err = node.run([py, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", PYFTPDLIB], timeout=900)
        _state["have"] = None
        if code != 0:
            why = (err or out or "pip didn't run").strip().splitlines()
            return {"ok": False, "error": (why[-1] if why else "pip didn't run")[:300]}
        return {"ok": True, "message": "The FTP server is on %s now." % node.name}
    a = node.root("install-pyftpdlib", timeout=1800)
    _state["have"] = None
    return {"ok": True, "message": "The FTP server is on %s now." % node.name} if a.get("ok") else {"ok": False, "error": a.get("error")}


ACTIONS = {
    "getFtp": {"title": "Get the FTP server (for the phones' and computers' link)", "run": act_get,
               "confirm": "Download and install the FTP server here (pyftpdlib, about 0.2 MB)?"},
}

ROUTES = {"GET /api/ftp/login": route_login}
