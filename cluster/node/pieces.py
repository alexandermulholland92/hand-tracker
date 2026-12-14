#!/usr/bin/env python3
"""
pieces.py - one computer's part of a big torrent, by pieces, for Cluster's downloads (modules/downloads.py; the
user, 2026-11-24: "can you split up single torrents between multiple devices?" -> "By files and pieces").
Transmission can't download chosen pieces, so this does it with libtorrent (Debian's python3-libtorrent): only the
pieces from FIRST up to (not including) END, into FOLDER (each file where the torrent puts it), seeding them while
it runs. Where STATE/want.txt lists runs of pieces ("first end" a line: the pieces a torrent pi's Transmission began
is missing, 2026-11-28), only those of them. STATE/prio.txt, read again as it changes, gives pieces a priority of
their own ("first end level" a line, libtorrent's: 7 high, 1 low, 0 not downloaded, the rest normal; each file's
priority, 2026-11-30). It says how it's going in STATE/status.json every 2 s (with "bits": which pieces it has, a
bitfield in base64), and does what STATE/control.json says:
{"paused": true} pauses it, {"stop": true} ends it (its progress kept in STATE/resume.dat, so it goes on from there
next time). Its peers are kept few (40), with uTP, DHT and local peer discovery off, as on the cluster's Transmission.
It listens on the address this computer reaches the internet from as well as on 0.0.0.0 (looked at again each
minute): libtorrent 2.0 on pi turned 0.0.0.0 into only its loopback and Tailscale addresses, never its Wi-Fi's, so
its trackers and peers were never reached and its part never began (the user, 2026-12-13: "when split, Pi never
starts downloading").

  python3 pieces.py TORRENT FOLDER FIRST END STATE [--port N]
"""

import base64
import json
import os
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


def read_want(path, first, end):
    """STATE/want.txt's runs of pieces ("first end" a line), within FIRST to END -> the pieces in them; None if it
    has none (then every piece from FIRST to END)."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.read().split("\n")
    except OSError:
        return None
    out = set()
    for line in lines:
        bits = line.split()
        if len(bits) == 2 and all(b.isdigit() for b in bits):
            out.update(range(max(first, int(bits[0])), min(end, int(bits[1]))))
    return out if out else None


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
    ip = outward()
    ses = lt.session({"listen_interfaces": listen_on(port, ip), "enable_dht": False, "enable_lsd": False, "enable_upnp": True,
                      "enable_natpmp": True, "enable_incoming_utp": False, "enable_outgoing_utp": False, "connections_limit": 40,
                      "user_agent": "Cluster pieces/1", "alert_mask": lt.alert.category_t.error_notification | lt.alert.category_t.storage_notification |
                      lt.alert.category_t.status_notification})
    ip_at = time.time()
    ti = lt.torrent_info(torrent)
    n = ti.num_pieces()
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
    want = read_want(os.path.join(state, "want.txt"), first, end)
    part = [i for i in range(n) if first <= i < end and (want is None or i in want)]
    prio_file = os.path.join(state, "prio.txt")

    def priorities():
        """Each piece's priority: its part's normal (4), but as prio.txt says; the others not downloaded (0)."""
        levels = read_prio(prio_file, n)
        out = [0] * n
        for i in part:
            out[i] = levels.get(i, 4)
        return out
    mine = priorities()
    prio_at = os.path.getmtime(prio_file) if os.path.exists(prio_file) else None
    atp.piece_priorities = mine
    atp.flags &= ~lt.torrent_flags.auto_managed
    atp.flags &= ~lt.torrent_flags.paused
    h = ses.add_torrent(atp)
    h.prioritize_pieces(mine)
    saved = time.time()
    paused = False
    try:
        while True:
            ctl = read_json(control_file)
            if ctl.get("stop"):
                break
            if bool(ctl.get("paused")) != paused:
                paused = bool(ctl.get("paused"))
                h.pause() if paused else h.resume()
            now_at = os.path.getmtime(prio_file) if os.path.exists(prio_file) else None
            if now_at != prio_at:  # (its files' priorities changed)
                prio_at = now_at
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
            have = sum(1 for i in chosen if i < len(got) and got[i])
            left = sum(ti.piece_size(i) for i in chosen if not (i < len(got) and got[i]))  # (bytes: for the time it has left)
            error = s.errc.message() if s.errc and s.errc.value() else ""
            write_json(status_file, {"have": have, "of": len(chosen), "done": bool(chosen) and have == len(chosen), "down": s.download_rate,
                                     "up": s.upload_rate, "peers": s.num_peers, "state": str(s.state).split(".")[-1], "paused": paused,
                                     "error": error, "upEver": s.all_time_upload, "downEver": s.all_time_download, "at": time.time(),
                                     "left": left, "bits": bitfield(got) if got else ""})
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
