#!/usr/bin/env python3
"""
test_phones.py - checks phones as members of the cluster (the user, 2026-11-23: "Have phone's able to join the cluster
as a member too"), on any computer:  python3 cluster/test_phones.py

Simulated here: "pi", which keeps the job list (and takes no jobs itself), an Android phone "OnePlus" and an iPhone
"iPhone", each running Cluster's service as the Cluster app does (HT_CLUSTER_PLATFORM=android / ios), their
readings and their app's ffmpeg simulated (phonesys.py: this computer's ffmpeg). Checked:
- each phone gives pi its own key; pi reaches it with that key, and passes the page's requests on to it; a request
  without the key, or with another, is refused; pi takes only a real key;
- a phone runs only the modules made for phones (health, jobs, downloads), its health its own (its battery, plugged in
  or not);
- a conversion job: the Android phone takes pi's video, converts it with its app's ffmpeg (its progress as ffmpeg's
  -progress says it) and sends it back;
- a run job's Python script, run in the phone's own Python (a phone can't start another);
- the iPhone takes no commands (it can't run any), the Android phone does;
- a Pi asked to stop notes it (health: a clean restart), through the service itself (node.notify_stop);
- the FTP link to pi's shared folders (modules/ftp.py): the phone logs in with its name and its own key, sees the
  shared folder at the top, fetches and sends files there, can't delete or go outside it; another key is refused.
  This needs pyftpdlib (HT_TEST_PYFTPDLIB: a folder with it, else one this Python has); otherwise it's skipped.
ffmpeg: HT_TEST_FFMPEG, else the one on the path, else node_modules/ffmpeg-static's.
"""

import ftplib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
NODE = os.path.join(HERE, "node")
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print("%s  %s%s" % ("PASS" if ok else "FAIL", name, "" if ok else "  (%s)" % str(detail)[:700]), flush=True)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def find_ffmpeg():
    for p in (os.environ.get("HT_TEST_FFMPEG"), shutil.which("ffmpeg"),
              os.path.join(HERE, "..", "node_modules", "ffmpeg-static", "ffmpeg.exe" if os.name == "nt" else "ffmpeg")):
        if p and os.path.exists(p):
            return os.path.abspath(p)
    return None


def ask(port, method, path, body=None, headers=None, data=None):
    h = {"X-HT-Cluster": "1", "Host": "127.0.0.1:%d" % port}
    h.update(headers or {})
    payload = None
    if body is not None:
        payload = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    elif data is not None:
        payload = data
        h["Content-Type"] = "application/octet-stream"
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=payload, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
            return r.status, (json.loads(raw or b"{}") if r.headers.get("Content-Type", "").startswith("application/json") else raw)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"{}")
        except ValueError:
            return e.code, raw


def wait_for(fn, seconds=60):
    until = time.time() + seconds
    while time.time() < until:
        try:
            v = fn()
            if v:
                return v
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        time.sleep(0.5)
    return None


def module(d, name):
    return next((m for m in (d or {}).get("modules", []) if m["name"] == name), None) if isinstance(d, dict) else None


def unit_checks(tmp):
    """In this Python: a Pi asked to stop (systemd's TERM) notes it through the service, as health's boots say."""
    saved = {k: os.environ.get(k) for k in ("HT_CLUSTER_SIM_BOOT_ID", "HT_CLUSTER_SIM_SHUTDOWN", "HT_CLUSTER_PLATFORM")}
    os.environ.pop("HT_CLUSTER_PLATFORM", None)
    os.environ["HT_CLUSTER_SIM_BOOT_ID"] = "boot-one"
    sys.path.insert(0, NODE)
    try:
        import ht_cluster

        n = ht_cluster.Node(simulate=True, state_dir=os.path.join(tmp, "unit-state"))
        H = n.modules["health"].mod
        H.boot_tick(n)
        os.environ["HT_CLUSTER_SIM_SHUTDOWN"] = "restart"
        error = None
        try:
            n.notify_stop()
        except Exception as e:
            error = repr(e)
        boots = n.memory("health").get("boots") or []
        check("A Pi asked to stop notes it through the service (health: a clean restart; node.stopping is the threads' Event)",
              error is None and boots and boots[-1].get("ended") == "restart" and hasattr(n.stopping, "is_set"), (error, boots))
        # (2026-11-25, the user's phone: "Can't download here yet: no Transmission here", and pi couldn't reach it)
        r = subprocess.run([sys.executable, "-c", "import importlib.util, os, sys; sys.path.insert(0, sys.argv[1]); "
                            "os.environ['HT_CLUSTER_PLATFORM'] = 'android'\n"
                            "def load(n):\n"
                            "    s = importlib.util.spec_from_file_location(n, os.path.join(sys.argv[1], 'modules', n + '.py')); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); return m\n"
                            "d, j = load('downloads'), load('jobs')\n"
                            "print(d.ready(type('N', (), {'simulate': False})()), d.ACTIONS['getLibtorrent'].get('hidden'), j.password_set(None), "
                            "d.room(type('N', (), {'simulate': False, 'state_dir': os.path.join(sys.argv[2], 'state'), 'setting': lambda self, *a: None})())[1] == 4 << 30, "
                            "d.ACTIONS['getTransmission'].get('hidden'))", NODE, tmp],
                           capture_output=True, text=True, timeout=60)
        check("A phone (not simulated) can download: its app's own Transmission, not a Pi's transmission-daemon",
              r.stdout.split()[:1] == ["True"], (r.stdout + r.stderr)[-300:])
        # (2026-11-25: "LE2127: [Errno 2] No such file or directory: 'sudo'": what needs a Pi's root helper isn't offered)
        check("A phone isn't offered what needs a root helper (Get libtorrent and Get Transmission hidden, no cluster password)",
              r.stdout.split()[1:3] == ["True", "False"] and r.stdout.split()[4:5] == ["True"], (r.stdout + r.stderr)[-300:])
        # (2026-11-25, the user: "Change it to 4 gb", phones only: a tenth of the OnePlus was more than its free room)
        check("A phone keeps 4 GB free beyond its downloads (not a tenth of its storage, as Pis and PCs do)",
              r.stdout.split()[3:4] == ["True"], (r.stdout + r.stderr)[-300:])
        asked = []

        class FakeNode:
            name = "OnePlus"

            def ask(self, target, method, path, timeout=8, **kw):
                asked.append(target)
                return 200, {"peers": [{"name": "PC", "ip": "100.101.44.120", "online": True}]}

        real = socket.getaddrinfo
        saved_env = {k: os.environ.get(k) for k in ("HT_CLUSTER_SEEDS", "HT_CLUSTER_TS_IP")}
        os.environ.update(HT_CLUSTER_SEEDS="pi", HT_CLUSTER_TS_IP="100.111.136.82")
        ht_cluster.socket.getaddrinfo = lambda host, *a, **k: ([(2, 1, 6, "", ("100.104.174.49", 0))] if host == "pi" else real(host, *a, **k))
        try:
            peers = ht_cluster.PhoneTailscale(FakeNode()).peers()
        finally:
            ht_cluster.socket.getaddrinfo = real
            for k, v in saved_env.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        check("A phone that knows a Pi by name (\"pi\") tells it its key too: the name's Tailscale address is among its Pis",
              any(p["ip"] == "100.104.174.49" for p in peers) and asked == ["pi"], (asked, peers))
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def main():
    ff = find_ffmpeg()
    if not ff:
        print("ffmpeg is needed (HT_TEST_FFMPEG=…)")
        return 1
    tmp = tempfile.mkdtemp(prefix="ht-phones-test-")
    unit_checks(tmp)
    folder = os.path.join(tmp, "pi-folder")
    os.makedirs(folder)
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=3", "-pix_fmt", "yuv420p",
                    os.path.join(folder, "walk.mp4")], check=True)
    with open(os.path.join(tmp, "hello.py"), "w", encoding="utf-8") as f:
        f.write("import os, sys\nprint('hello from', os.environ.get('MEMBER'), 'with', sys.argv[1:])\nsys.exit(0)\n")
    pi, phone, iphone = free_port(), free_port(), free_port()
    procs = []
    shared = os.path.join(tmp, "shared")
    os.makedirs(shared)
    with open(os.path.join(shared, "film.txt"), "w", encoding="utf-8") as f:
        f.write("a film")
    os.makedirs(os.path.join(shared, ".secret"))  # (pi's whole home, below: what's hidden in it isn't shown or reachable)
    for p in (".hidden.txt", os.path.join(".secret", "key.txt")):
        with open(os.path.join(shared, p), "w", encoding="utf-8") as f:
            f.write("hidden")
    ftp_lib = os.environ.get("HT_TEST_PYFTPDLIB") or ""
    try:
        if not ftp_lib:
            import pyftpdlib  # noqa: F401
        have_ftp = True
    except ImportError:
        have_ftp = False
    ftp_port, phone_ftp = free_port(), free_port()
    phone_home = os.path.join(tmp, "phone-storage")  # (the Android phone's storage: its shared folders, the user, 2026-12-02)
    for d in ("Download", "DCIM", "Music", "Documents", "Android"):
        os.makedirs(os.path.join(phone_home, d))
    with open(os.path.join(phone_home, "Download", "song.txt"), "w", encoding="utf-8") as f:
        f.write("from the phone's Downloads")

    def start(name, port, peers, extra):
        env = dict(os.environ, HT_CLUSTER_SIM_NAME=name, HT_CLUSTER_SIM_PEERS=",".join("127.0.0.1:%d" % p for p in peers),
                   HT_CLUSTER_STATE=os.path.join(tmp, name + "-state"), HT_CLUSTER_JOBS_DIR=os.path.join(tmp, name + "-jobs"),
                   HT_CLUSTER_FFMPEG=ff, PYTHONDONTWRITEBYTECODE="1", **extra)
        for k in ("HT_CLUSTER_PLATFORM", "HT_CLUSTER_NAME", "HT_CLUSTER_SEEDS", "HT_CLUSTER_PHONE_SIM", "HT_CLUSTER_PHONE_SH"):
            if k not in extra:
                env.pop(k, None)
        p = subprocess.Popen([sys.executable, os.path.join(NODE, "ht_cluster.py"), "--simulate", "--port", str(port)], env=env,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        procs.append((name, p))
        return p

    sh = shutil.which("sh") or shutil.which("bash")

    def phone_env(platform, name, battery):
        return {"HT_CLUSTER_PLATFORM": platform, "HT_CLUSTER_NAME": name, "HT_CLUSTER_SEEDS": "127.0.0.1:%d" % pi, "HT_CLUSTER_PHONE_SIM": battery,
                **({"HT_CLUSTER_PHONE_SH": sh} if sh else {})}

    via = lambda port: {"X-HT-Cluster-To": "127.0.0.1:%d" % port}
    try:
        start("pi", pi, [phone, iphone], {"HT_CLUSTER_FTP_FOLDERS": shared, "HT_CLUSTER_FTP_PORT": str(ftp_port), "HT_CLUSTER_FTP_HOME": shared,
                                          **({"PYTHONPATH": ftp_lib + os.pathsep + os.environ.get("PYTHONPATH", "")} if ftp_lib else {})})
        wait_for(lambda: ask(pi, "GET", "/api/node")[0] == 200, 20)
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "home", "value": True})
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "take", "value": False})
        ftp_env = lambda port: ({"HT_CLUSTER_FTP_PORT": str(port), **({"PYTHONPATH": ftp_lib + os.pathsep + os.environ.get("PYTHONPATH", "")} if ftp_lib else {})}
                                if have_ftp else {})
        start("OnePlus", phone, [pi], {**phone_env("android", "OnePlus", "80,charging"), **ftp_env(phone_ftp), "HT_CLUSTER_FTP_HOME": phone_home})
        start("iPhone", iphone, [pi], {**phone_env("ios", "iPhone", "55"), **ftp_env(free_port())})

        # each phone's key: given to pi, which reaches it with it
        node = wait_for(lambda: (lambda c, d: d if c == 200 and d.get("name") == "OnePlus" else None)(*ask(pi, "GET", "/api/node", headers=via(phone))), 40)
        check("A phone gives pi its key, and pi reaches it with it (passing the page's request on)", bool(node) and node.get("platform") == "android", node)
        code, d = ask(phone, "GET", "/api/node")
        code2, d2 = ask(phone, "GET", "/api/node", headers={"X-HT-Cluster-Key": "x" * 43})
        code3, d3 = ask(pi, "POST", "/api/phone", {"key": "short"})
        check("A request to a phone without its key, or with another, is refused; pi takes only a real key", code == 403 and code2 == 403 and code3 == 400, (code, code2, code3))
        mods = sorted(m["name"] for m in (node or {}).get("modules", []))
        check("A phone runs only the modules made for phones (health, jobs, downloads, its FTP link)", mods == ["downloads", "ftp", "health", "jobs"], mods)
        isets = [s["key"] for s in (module(wait_for(lambda: (lambda c, d: d if c == 200 and d.get("name") == "iPhone" else None)(*ask(pi, "GET", "/api/node", headers=via(iphone))), 40), "ftp") or {}).get("settings", [])]
        asets = [s["key"] for s in (module(node, "ftp") or {}).get("settings", [])]
        check("...its FTP link's switches: Android's storage, Downloads, photos, takes, Music, Documents; the iPhone's own folder; each off",
              asets == ["shareRoot", "shareDownloads", "sharePhotos", "shareTakes", "shareMusic", "shareDocuments"] and isets == ["shareFiles"]
              and not any(s.get("value") for s in (module(node, "ftp") or {}).get("settings", [])), (asets, isets))
        dl = (module(node, "downloads") or {}).get("status") or {}
        check("...its downloads too: its own Transmission (the app's), no splitting by pieces (no libtorrent there)", bool(module(node, "downloads")) and dl.get("pieces") in (False, None), dl)
        st = (module(node, "health") or {}).get("status") or {}
        check("Its health is the phone's own: plugged in and charging, its battery, memory, Wi-Fi and storage; no shutting down at 10%",
              "Charging (battery 80%)" in (st.get("summary") or "") and st.get("power", {}).get("source") == "wall" and (module(node, "health") or {}).get("settings") == [],
              st.get("summary"))
        inode = wait_for(lambda: (lambda c, d: d if c == 200 and d.get("name") == "iPhone" else None)(*ask(pi, "GET", "/api/node", headers=via(iphone))), 40)
        ist = (module(inode, "health") or {}).get("status") or {}
        check("The iPhone's too: on its battery (55%)", bool(inode) and inode.get("platform") == "ios" and "Battery 55%" in (ist.get("summary") or ""), ist.get("summary"))

        # a conversion: the Android phone takes pi's video, converts it with its app's ffmpeg, sends it back
        ask(iphone, "GET", "/api/node")  # (nothing: the iPhone's jobs switched off below, so the conversion is the Android phone's)
        args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p", "-an"]
        code, made = ask(pi, "POST", "/api/action", {"module": "jobs", "action": "create", "args": {
            "kind": "convert", "title": "On a phone", "params": {"format": "mp4", "ext": "mp4", "suffix": "-phone", "args": args}, "folder": folder}})
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "take", "value": False}, headers=via(iphone))
        check("A conversion job is made on pi", code == 200 and made.get("ok"), made)
        jid = made.get("job")
        job = lambda: (lambda c, a: a.get("job") if c == 200 else None)(*ask(pi, "POST", "/api/action", {"module": "jobs", "action": "items", "args": {"job": jid}}))
        done = wait_for(lambda: (job() or {}).get("state") in ("done", "failed") and job(), 150)
        items = (done or {}).get("items", [])
        check("...done by the Android phone, with its app's ffmpeg", (done or {}).get("state") == "done" and len(items) == 1 and items[0].get("worker") == "OnePlus", done)
        code, res = ask(pi, "POST", "/api/action", {"module": "jobs", "action": "results", "args": {"job": jid}})
        names = [f["path"] for f in (res or {}).get("files", [])]
        code, data = ask(pi, "GET", "/api/jobs/result-file?job=%s&path=walk-phone.mp4&at=0" % jid)
        check("...its result back on pi, an MP4", names == ["walk-phone.mp4"] and isinstance(data, bytes) and data[4:8] == b"ftyp", (names, data[:12] if isinstance(data, bytes) else data))

        # a run job's Python script, in the phone's own Python
        with open(os.path.join(tmp, "hello.py"), "rb") as f:
            script = f.read()
        code, up = ask(pi, "POST", "/api/action", {"module": "jobs", "action": "create", "args": {
            "kind": "run", "title": "Hello", "params": {"how": "each", "members": ["OnePlus"], "script": {"upload": "hello.py"}, "needs": "python3"}}})
        rid = up.get("job") if isinstance(up, dict) else None
        if rid:
            ask(pi, "PUT", "/api/jobs/upload?job=%s&name=hello.py&at=0&last=1" % rid, data=script)
            ask(pi, "POST", "/api/action", {"module": "jobs", "action": "start", "args": {"job": rid}})
        rjob = lambda: (lambda c, a: a.get("job") if c == 200 else None)(*ask(pi, "POST", "/api/action", {"module": "jobs", "action": "items", "args": {"job": rid}}))
        rdone = wait_for(lambda: (rjob() or {}).get("state") in ("done", "failed") and rjob(), 120) if rid else None
        log = b""
        if rdone and rdone.get("state") == "done":
            code, res = ask(pi, "POST", "/api/action", {"module": "jobs", "action": "results", "args": {"job": rid}})
            logs = [f["path"] for f in (res or {}).get("files", []) if f["path"].endswith("log.txt")]
            if logs:
                code, log = ask(pi, "GET", "/api/jobs/result-file?job=%s&path=%s&at=0" % (rid, urllib.request.quote(logs[0])))
        check("A run job's Python script runs in the phone's own Python (what it printed in its log)",
              bool(rdone) and rdone.get("state") == "done" and b"hello from OnePlus" in (log if isinstance(log, bytes) else b""), (up, rdone, log[:300] if isinstance(log, bytes) else log))

        # the FTP link to pi's shared folders: the phone logs in with its own key
        if have_ftp:
            with open(os.path.join(tmp, "OnePlus-state", "phone-key"), encoding="utf-8") as f:
                key = f.read().strip()
            out = {}
            ftp = None
            for _ in range(30):
                try:
                    ftp = ftplib.FTP()
                    ftp.connect("127.0.0.1", ftp_port, timeout=10)
                    break
                except OSError:
                    ftp = None
                    time.sleep(1)
            try:
                ftp.login("OnePlus", key)
                out["top"] = sorted(ftp.nlst("/"))
                ftp.cwd("/shared")
                got = io.BytesIO()
                ftp.retrbinary("RETR film.txt", got.write)
                out["fetched"] = got.getvalue()
                ftp.storbinary("STOR sent.txt", io.BytesIO(b"from the phone"))
                out["sent"] = open(os.path.join(shared, "sent.txt"), "rb").read() if os.path.exists(os.path.join(shared, "sent.txt")) else None
                out["list"] = sorted(ftp.nlst())
                for what, fn in (("getHidden", lambda: ftp.retrbinary("RETR .hidden.txt", io.BytesIO().write)),
                                 ("cdHidden", lambda: ftp.cwd("/shared/.secret")),
                                 ("putHidden", lambda: ftp.storbinary("STOR .evil", io.BytesIO(b"x")))):
                    try:
                        fn()
                        out[what] = "let"
                    except ftplib.error_perm:
                        out[what] = "refused"
                try:
                    ftp.delete("film.txt")
                    out["deleted"] = True
                except ftplib.error_perm:
                    out["deleted"] = False
                try:
                    ftp.cwd("/../..")
                    out["outside"] = ftp.pwd()
                except ftplib.error_perm:
                    out["outside"] = "refused"
                ftp.quit()
            except Exception as e:
                out["error"] = repr(e)
            try:
                bad = ftplib.FTP()
                bad.connect("127.0.0.1", ftp_port, timeout=10)
                bad.login("OnePlus", "x" * 43)
                out["badKey"] = "let in"
            except ftplib.error_perm:
                out["badKey"] = "refused"
            except Exception as e:
                out["badKey"] = repr(e)
            check("The FTP link to pi's shared folders: the phone logs in with its own key, sees the shared folder, fetches and sends files; no deleting, nothing outside; another key refused",
                  not out.get("error") and out.get("top") == ["shared"] and out.get("fetched") == b"a film" and out.get("sent") == b"from the phone"
                  and out.get("deleted") is False and out.get("outside") in ("/", "refused") and os.path.exists(os.path.join(shared, "film.txt")) and out.get("badKey") == "refused", out)
            check("...with it as pi's whole home, nothing hidden in it is listed, fetched, opened or sent there",
                  out.get("list") == ["film.txt", "sent.txt"] and [out.get(k) for k in ("getHidden", "cdHidden", "putHidden")] == ["refused"] * 3
                  and not os.path.exists(os.path.join(shared, ".evil")), out)
            # a computer's Cluster app (electron/cluster-ftp.js): a login asked of pi itself, for its own address only
            comp = {}
            code, login = ask(pi, "GET", "/api/ftp/login")
            comp["login"] = (code, sorted(login) if isinstance(login, dict) else login)
            try:
                c = ftplib.FTP()
                c.connect("127.0.0.1", ftp_port, timeout=10)
                c.login("computer", login.get("key") if isinstance(login, dict) else "")
                comp["top"] = sorted(c.nlst("/"))
                c.quit()
            except Exception as e:
                comp["error"] = repr(e)
            code2, again = ask(pi, "GET", "/api/ftp/login")
            comp["same"] = code2 == 200 and isinstance(again, dict) and isinstance(login, dict) and again.get("key") == login.get("key")
            for user, word in (("computer", "x" * 43), ("OnePlus", login.get("key") if isinstance(login, dict) else "")):
                try:
                    c = ftplib.FTP()
                    c.connect("127.0.0.1", ftp_port, timeout=10)
                    c.login(user, word)
                    comp[user] = "let in"
                except ftplib.error_perm:
                    comp[user] = "refused"
            check("A computer's Cluster app: pi gives it a login (asked of pi), with which it sees the shared folder; the same one asked again; another key, or its key as a phone's, refused",
                  code == 200 and isinstance(login, dict) and login.get("user") == "computer" and not comp.get("error") and comp.get("top") == ["shared"]
                  and comp["same"] and comp.get("computer") == "refused" and comp.get("OnePlus") == "refused", comp)
            # a phone's own shared folders (the user, 2026-12-02: "can ftp work for phones too?"): its switches, and a login
            # it gives, asked through pi (only pi has the phone's key), for the asker's address
            ph = {}
            for k in ("shareDownloads", "sharePhotos"):
                ask(pi, "POST", "/api/settings", {"module": "ftp", "key": k, "value": True}, headers=via(phone))
            ph["direct"] = ask(phone, "GET", "/api/ftp/login")[0]
            lc, plogin = wait_for(lambda: (lambda c, d: (c, d) if c == 200 else None)(*ask(pi, "GET", "/api/ftp/login", headers=via(phone))), 30) or (0, {})
            ph["login"] = lc

            def phone_ftp_try(user, word):
                c = ftplib.FTP()
                c.connect("127.0.0.1", phone_ftp, timeout=10)
                c.login(user, word)
                return c

            try:
                c = wait_for(lambda: (lambda c: c if sorted(c.nlst("/")) == ["DCIM", "Download"] else c.quit() and None)(phone_ftp_try("computer", plogin.get("key", ""))), 20)
                ph["top"] = sorted(c.nlst("/")) if c else None
                if c:
                    got = io.BytesIO()
                    c.retrbinary("RETR /Download/song.txt", got.write)
                    ph["fetched"] = got.getvalue()
                    c.storbinary("STOR /DCIM/sent.jpg", io.BytesIO(b"to the phone"))
                    try:
                        c.cwd("/Android")
                        ph["android"] = "opened"
                    except ftplib.error_perm:
                        ph["android"] = "refused"
                    c.quit()
            except Exception as e:
                ph["error"] = repr(e)
            for user, word in (("computer", "x" * 43), ("OnePlus", key)):
                try:
                    phone_ftp_try(user, word).quit()
                    ph[user] = "let in"
                except ftplib.error_perm:
                    ph[user] = "refused"
            ask(pi, "POST", "/api/settings", {"module": "ftp", "key": "shareRoot", "value": True}, headers=via(phone))
            fst = wait_for(lambda: (lambda st: st if "Phone storage" in (st.get("folders") or []) else None)(
                (module((lambda c, d: d if c == 200 else {})(*ask(pi, "GET", "/api/node", headers=via(phone))), "ftp") or {}).get("status") or {}), 20)
            ph["folders"] = (fst or {}).get("folders")
            check("A phone shares its folders over FTP: the switches' folders only (Downloads, DCIM), with a login asked through pi (not of the phone itself); fetched from, sent to; other keys refused",
                  ph["direct"] == 403 and ph["login"] == 200 and not ph.get("error") and ph.get("top") == ["DCIM", "Download"] and ph.get("fetched") == b"from the phone's Downloads"
                  and os.path.exists(os.path.join(phone_home, "DCIM", "sent.jpg")) and ph.get("android") == "refused" and ph.get("computer") == "refused" and ph.get("OnePlus") == "refused", ph)
            check("...its whole storage too, shown as Phone storage", ph["folders"] == ["Phone storage", "Download", "DCIM"] or (ph["folders"] or [None])[0] == "Phone storage", ph["folders"])
        else:
            print("SKIP  the FTP link (no pyftpdlib: HT_TEST_PYFTPDLIB)")

        # which kinds each phone takes: a command, with only the iPhone taking jobs, waits; the Android phone takes it
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "take", "value": False}, headers=via(phone))
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "take", "value": True}, headers=via(iphone))
        code, made = ask(pi, "POST", "/api/action", {"module": "jobs", "action": "create", "args": {
            "kind": "command", "title": "A command", "params": {"command": "echo phone > {out}/it.txt"}, "folder": folder}})
        cid = made.get("job") if isinstance(made, dict) else None
        cjob = lambda: (lambda c, a: a.get("job") if c == 200 else None)(*ask(pi, "POST", "/api/action", {"module": "jobs", "action": "items", "args": {"job": cid}}))
        time.sleep(10)
        waiting = [i.get("state") for i in (cjob() or {}).get("items", [])]
        ask(pi, "POST", "/api/settings", {"module": "jobs", "key": "take", "value": True}, headers=via(phone))
        taken = wait_for(lambda: [i for i in (cjob() or {}).get("items", []) if i.get("worker")], 60)
        check("A command waits while only the iPhone takes jobs (it can't run commands); the Android phone takes it",
              waiting and all(s == "waiting" for s in waiting) and taken and all(i["worker"] == "OnePlus" for i in taken), (waiting, taken))
    finally:
        for name, p in procs:
            p.kill()
        for name, p in procs:
            try:
                out = p.communicate(timeout=5)[0]
            except Exception:
                out = ""
            if any(not r for r in results):
                print("--- %s ---\n%s" % (name, out[-2500:]))
        shutil.rmtree(tmp, ignore_errors=True)
    print("%d/%d passed" % (sum(results), len(results)))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
