#!/usr/bin/env python3
"""
pieces.py - one computer's part of a big torrent, by pieces, for Cluster's downloads (modules/downloads.py; the
user, 2026-11-24: "can you split up single torrents between multiple devices?" -> "By files and pieces").
Transmission can't download chosen pieces, so this does it with libtorrent (Debian's python3-libtorrent): only the
pieces from FIRST up to (not including) END, into FOLDER (each file where the torrent puts it), seeding them while
it runs. Where STATE/want.txt lists runs of pieces ("first end" a line: the pieces a torrent pi's Transmission began
is missing, 2026-11-28), only those of them; it's read again as it changes (another computer done with its own share
takes over some of this one's, or this one some of another's: the user, 2026-12-14, "allow computers to keep
downloading the others shares if it finishes and the others still are too slow"), with its "ver N" line said back in
its status, so the home knows which list its word is about. STATE/prio.txt, read again as it changes, gives pieces a
priority of their own ("first end level" a line, libtorrent's: 7 high, 1 low, 0 not downloaded, the rest normal;
each file's priority, 2026-11-30). It says how it's going in STATE/status.json every 2 s (with "bits": which pieces it
has, a bitfield in base64; "wantBytes" and "left": the bytes of its pieces, and of those it hasn't got yet; "busy": the
pieces it has part of just now), and does what STATE/control.json says:
{"paused": true} pauses it, {"stop": true} ends it (its progress kept in STATE/resume.dat, so it goes on from there
next time); "down" and "up" (bytes a second), "peers" and "utp", where it says them, are what it keeps to (a split's
part within pi's Transmission's presets, 2026-12-16: the user, "All split downloads should follow turtle mode and the
other preset settings"), and "announce" (a time) asks its trackers for more peers once each time it changes ("Ask for
more peers"). Its peers are kept few (40), with uTP, DHT and local peer discovery off, as on the cluster's Transmission,
where control.json doesn't say otherwise.
It listens on the address this computer reaches the internet from as well as on 0.0.0.0 (looked at again each
minute): libtorrent 2.0 on pi turned 0.0.0.0 into only its loopback and Tailscale addresses, never its Wi-Fi's, so
its trackers and peers were never reached and its part never began (the user, 2026-12-13: "when split, Pi never
starts downloading"). It asks every tracker the torrent lists at once, not one at a time: Game of Thrones' first ones
don't answer any more, and libtorrent, waiting on each in turn, found no peers in 75 s, where asking them all found
200 in 8 s (the user, 2026-12-14: "when i tried splitting between this computer, pie, and pi none started downloading").
One for the same part still running (the PC's service started again leaves its parts running, 2026-12-14: two then
downloaded into the same files) is stopped first: told to (it saves where it got to), then made to; STATE/pid says
which is the part's now, and one that finds it isn't stops.

  python3 pieces.py TORRENT FOLDER FIRST END STATE [--port N]
"""

import base64
import json
import os
import signal
import socket
import sys
import time

import libtorrent as lt

SAVE_EVERY_S = 300


def write_json(path, data):
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(path + ".new", path)


def read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_resume(ses, h, path, wait=10):
    """Its progress written down (libtorrent says it in an alert: waited for, up to wait seconds)."""
    if not h.is_valid() or not h.status().has_metadata:
        return
    h.save_resume_data(lt.save_resume_flags_t.flush_disk_cache)
    until = time.time() + wait
    while time.time() < until:
        ses.wait_for_alert(500)
        for a in ses.pop_alerts():
            if isinstance(a, lt.save_resume_data_alert):
                with open(path + ".new", "wb") as f:
                    f.write(lt.write_resume_data_buf(a.params))
                os.replace(path + ".new", path)
                return
            if isinstance(a, lt.save_resume_data_failed_alert):
                return


def read_want(path, n):
    """STATE/want.txt's runs of pieces ("first end" a line), within the torrent's n -> (the pieces in them, None if it
    has none: then every piece from FIRST to END; its "ver N" line's N, 0 without one). Where it lists any, it's what
    this part downloads, wherever they are (as the home moves pieces between computers, 2026-12-14)."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.read().split("\n")
    except OSError:
        return None, 0
    out, ver = set(), 0
    for line in lines:
        bits = line.split()
        if len(bits) == 2 and all(b.isdigit() for b in bits):
            out.update(range(max(0, int(bits[0])), min(n, int(bits[1]))))
        elif len(bits) == 2 and bits[0] == "ver" and bits[1].isdigit():
            ver = int(bits[1])
    return (out if out else None), ver


def mtime(path):
    try:
        return os.path.getmtime(path)
    except OSError:
        return None


def busy_pieces(h):
    """The pieces it has part of just now (libtorrent's download queue), at most 200: the home leaves them where they are
    when it moves pieces to another computer, so what's begun isn't downloaded again."""
    try:
        out = []
        for q in h.get_download_queue():
            k = q.get("piece_index") if isinstance(q, dict) else getattr(q, "piece_index", None)
            if k is not None:
                out.append(int(k))
            if len(out) >= 200:
                break
        return out
    except Exception:
        return []


def read_prio(path, n):
    """STATE/prio.txt's runs ("first end level" a line) -> {piece: level 0-7}."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.read().split("\n")
    except OSError:
        return {}
    out = {}
    for line in lines:
        bits = line.split()
        if len(bits) == 3 and all(b.isdigit() for b in bits):
            for k in range(max(0, int(bits[0])), min(n, int(bits[1]))):
                out[k] = min(7, int(bits[2]))
    return out


def outward():
    """The address this computer reaches the internet from (the one its default route goes out of; no packet is
    sent), or None while it has none."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            ip = s.getsockname()[0]
        return None if ip.startswith(("0.", "127.")) else ip
    except OSError:
        return None


def listen_on(port, ip):
    return "0.0.0.0:%d" % port + (",%s:%d" % (ip, port) if ip else "")


def bitfield(pieces):
    """Which pieces it has (libtorrent's list of them) as bits, first piece the top bit, in base64."""
    b = bytearray((len(pieces) + 7) // 8)
    for k, has in enumerate(pieces):
        if has:
            b[k >> 3] |= 0x80 >> (k & 7)
    return base64.b64encode(bytes(b)).decode()


def is_pieces(pid):
    """Whether process pid is a pieces.py, still running."""
    try:
        with open("/proc/%d/cmdline" % pid, "rb") as f:
            return b"pieces.py" in f.read()
    except (OSError, ValueError):
        return False


def owner(state):
    """The process number STATE/pid names (the part's pieces.py now), or None."""
    try:
        with open(os.path.join(state, "pid"), "r", encoding="utf-8") as f:
            return int(f.read().split()[0])
    except (OSError, ValueError, IndexError):
        return None


def same_part(state):
    """Other pieces.py processes running for this part (STATE among their words: one from before STATE/pid was kept,
    too)."""
    me, out = os.getpid(), []
    want = os.path.realpath(state)
    try:
        pids = [int(x) for x in os.listdir("/proc") if x.isdigit()]
    except OSError:
        return out
    for pid in pids:
        if pid == me:
            continue
        try:
            with open("/proc/%d/cmdline" % pid, "rb") as f:
                words = [w.decode("utf-8", "replace") for w in f.read().split(b"\0") if w]
        except OSError:
            continue
        if any(w.endswith("pieces.py") for w in words) and any(os.path.realpath(w) == want for w in words if w.startswith("/")):
            out.append(pid)
    return out


def take_over(state):
    """An older pieces.py for this part, still running, stopped (told to first: it saves where it got to; then made to,
    after 25 s), before this one reads where it got to; then this one named in STATE/pid."""
    old = set(same_part(state))
    named = owner(state)
    if named and named != os.getpid() and is_pieces(named):
        old.add(named)
    for pid in old:
        print("pieces.py: %d still runs this part: stopped first" % pid, flush=True)
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    until = time.time() + 25
    while time.time() < until and any(is_pieces(pid) for pid in old):
        time.sleep(0.25)
    for pid in old:
        if is_pieces(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
            time.sleep(0.5)
    path = os.path.join(state, "pid")
    with open(path + ".new", "w", encoding="utf-8") as f:
        f.write("%d\n" % os.getpid())
    os.replace(path + ".new", path)


def main():
    args = sys.argv[1:]
    port = 51416
    if "--port" in args:
        i = args.index("--port")
        port = int(args[i + 1])
        del args[i:i + 2]
    if len(args) != 5:
        print(__doc__)
        return 2
    torrent, folder, first, end, state = args[0], args[1], int(args[2]), int(args[3]), args[4]
    os.makedirs(folder, exist_ok=True)
    os.makedirs(state, exist_ok=True)
    status_file, control_file, resume_file = (os.path.join(state, n) for n in ("status.json", "control.json", "resume.dat"))
    take_over(state)
    signal.signal(signal.SIGTERM, lambda *a: sys.exit(0))  # (told to stop: where it got to saved first, below)
    ip = outward()
    ses = lt.session({"listen_interfaces": listen_on(port, ip), "enable_dht": False, "enable_lsd": False, "enable_upnp": True,
                      "enable_natpmp": True, "enable_incoming_utp": False, "enable_outgoing_utp": False, "connections_limit": 40,
                      "announce_to_all_tiers": True, "announce_to_all_trackers": True,  # (every tracker at once: see above)
                      "user_agent": "Cluster pieces/1", "alert_mask": lt.alert.category_t.error_notification | lt.alert.category_t.storage_notification |
                      lt.alert.category_t.status_notification})
    ip_at = time.time()
    ti = lt.torrent_info(torrent)
    n = ti.num_pieces()
    pl, last_size = ti.piece_length(), ti.piece_size(n - 1) if n else 0
    first, end = max(0, min(first, n)), max(0, min(end, n))
    atp = lt.add_torrent_params()
    if os.path.exists(resume_file):
        try:
            with open(resume_file, "rb") as f:
                atp = lt.read_resume_data(f.read())
        except Exception:  # (unreadable: checked again from the files instead)
            atp = lt.add_torrent_params()
    atp.ti = ti
    atp.save_path = folder
    want_file = os.path.join(state, "want.txt")

    def part_now():
        """Its pieces (want.txt's, else FIRST to END), and want.txt's version."""
        want, v = read_want(want_file, n)
        return (list(range(first, end)) if want is None else sorted(want)), v
    part, ver = part_now()
    want_at = mtime(want_file)
    prio_file = os.path.join(state, "prio.txt")

    def priorities():
        """Each piece's priority: its part's normal (4), but as prio.txt says; the others not downloaded (0)."""
        levels = read_prio(prio_file, n)
        out = [0] * n
        for i in part:
            out[i] = levels.get(i, 4)
        return out
    mine = priorities()
    prio_at = mtime(prio_file)
    atp.piece_priorities = mine
    atp.flags &= ~lt.torrent_flags.auto_managed
    atp.flags &= ~lt.torrent_flags.paused
    h = ses.add_torrent(atp)
    h.prioritize_pieces(mine)
    saved = time.time()
    paused = False
    kept = None  # (the limits it keeps to now: as control.json said last)
    asked = read_json(control_file).get("announce")  # (asked for more peers before it began: it asks as it starts anyway)
    try:
        while True:
            ctl = read_json(control_file)
            if ctl.get("stop"):
                break
            if owner(state) not in (None, os.getpid()):  # (another took this part over)
                print("pieces.py: %s runs this part now: stopping" % owner(state), flush=True)
                break
            if bool(ctl.get("paused")) != paused:
                paused = bool(ctl.get("paused"))
                h.pause() if paused else h.resume()
            lim = tuple(ctl.get(k) for k in ("down", "up", "peers", "utp"))
            if lim != kept:  # (its speeds, peers and uTP, as the home says: none said, as before)
                kept = lim
                num = lambda v: int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else 0
                ses.apply_settings({"download_rate_limit": num(lim[0]), "upload_rate_limit": num(lim[1]), "connections_limit": num(lim[2]) or 40,
                                    "enable_incoming_utp": lim[3] is True, "enable_outgoing_utp": lim[3] is True})
            if ctl.get("announce") and ctl.get("announce") != asked:  # ("Ask for more peers")
                asked = ctl.get("announce")
                if not paused:
                    h.force_reannounce()
            now_want, now_at = mtime(want_file), mtime(prio_file)
            if now_want != want_at or now_at != prio_at:  # (its list of pieces changed: some moved to or from another
                if now_want != want_at:  # computer; or its files' priorities did)
                    part, ver = part_now()
                want_at, prio_at = now_want, now_at
                mine = priorities()
                h.prioritize_pieces(mine)
            if time.time() - ip_at > 60:  # (its network changed: listened on there too)
                ip_at = time.time()
                now_ip = outward()
                if now_ip != ip:
                    ip = now_ip
                    ses.apply_settings({"listen_interfaces": listen_on(port, ip)})
            chosen = [i for i in part if mine[i]]  # (its pieces still wanted: those of files not downloaded aren't)
            s = h.status()
            # (libtorrent's list of pieces is made afresh each time it's asked for: asked once here, not once a piece,
            # which kept a core busy on a torrent of 27,000 pieces)
            got = list(s.pieces) if s.has_metadata else []
            missing = [i for i in chosen if not (i < len(got) and got[i])]
            have = len(chosen) - len(missing)
            size = lambda ks: len(ks) * pl - (pl - last_size if ks and ks[-1] == n - 1 else 0)  # (bytes: the last piece may be short)
            error = s.errc.message() if s.errc and s.errc.value() else ""
            write_json(status_file, {"have": have, "of": len(chosen), "done": bool(chosen) and have == len(chosen), "down": s.download_rate,
                                     "up": s.upload_rate, "peers": s.num_peers, "state": str(s.state).split(".")[-1], "paused": paused,
                                     "error": error, "upEver": s.all_time_upload, "downEver": s.all_time_download, "at": time.time(),
                                     "left": size(missing), "wantBytes": size(chosen), "ver": ver, "busy": busy_pieces(h),
                                     "bits": bitfield(got) if got else ""})
            for a in ses.pop_alerts():  # (a file it couldn't write, say, or where it listens: in its log)
                if isinstance(a, (lt.file_error_alert, lt.torrent_error_alert, lt.listen_failed_alert, lt.listen_succeeded_alert)):
                    print("pieces.py: %s" % a.message(), flush=True)
            if time.time() - saved > SAVE_EVERY_S:
                save_resume(ses, h, resume_file)
                saved = time.time()
            time.sleep(2)
    finally:
        h.pause()
        save_resume(ses, h, resume_file)
    return 0


if __name__ == "__main__":
    sys.exit(main())
