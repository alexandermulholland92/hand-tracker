#!/bin/bash
# wifi-watchdog.sh — the Wi-Fi chip's driver reloaded when the chip locks up, and the Pi restarted when
# that doesn't bring it back (pi, 2026-11-18: at 06:35 its chip's firmware stopped answering: "PSM's
# watchdog has fired!" every few seconds, its scans timing out; pi was off the network until it was
# restarted at 09:25). Run it once:
#     sudo bash wifi-watchdog.sh            # set up
#     sudo bash wifi-watchdog.sh --test     # set up, then reload the driver once, 20 s later, to see the
#                                           # Wi-Fi come back (off for about half a minute)
#     sudo bash wifi-watchdog.sh --remove   # take it away
#
# A timer looks every 15 s, from 3 minutes after the Pi starts: once a minute at all of what follows, in
# between only at whether anything gets through the router (below). When wlan0 has been off a network for
# 3 looks in a row and, in at least 2 of them, the chip's driver (brcmfmac) wrote that the chip is in
# trouble (PSM's watchdog, scans timing out or suppressed, a firmware trap, the bus down, or wlan0 gone),
# or wlan0 is on a network whose router hasn't answered in any of them (it passes nothing: pi, 2026-11-26,
# from 10 minutes after a restart, its chip in trouble only 9 minutes later) and nothing else on that
# network answers either, the driver is taken out and put back: the chip's firmware is loaded afresh, and
# NetworkManager joins the network again. A router that stops answering while other devices on its network
# still do has stopped by itself (the router at home hangs at times: pi, 2026-11-27 07:54, its Wi-Fi then
# reloaded for nothing and the Pi restarted): the Wi-Fi is left alone then. If the chip is still in trouble
# 10 looks after a reload, the Pi is restarted, but not while Hand Tracker records (a take, or a clip:
# Sentry mode's, the baby monitor's; pi, 2026-11-27 08:07, cut a Sentry clip short) or saves a take, or
# packages are being installed (it waits for those), not when
# the Pi has another way out (a cable), and at most once an hour and three times a day (in between, the
# driver is reloaded again every half hour). Off a network with nothing wrong with the chip (out of
# range, the router off, the hotspot on), it does nothing.
#
# IPv6 when the router's IPv4 stops: while wlan0 is on a network whose router passes nothing over IPv4
# for 2 looks (no answer to a ping, and the internet doesn't answer over IPv4 either), IPv6 is switched on
# in that saved network, when it's off there only because network-tuning.sh took it off (the router at
# home hangs that way: pi, 2026-12-01 13:20, its IPv4 answering nothing for over half an hour while its
# IPv6 still worked, and pi cut off from Tailscale all that time). The Pi stays online over IPv6:
# Tailscale through its relays (its own packets are kept off IPv6 meanwhile: direct over IPv6, its tunnel
# has worked only one way here), the router's IPv6 DNS asked first. The same when NetworkManager joins a
# network twice in 10 minutes and gets no address (its router's DHCP not answering): its next join is over
# IPv6. IPv6 goes off again once IPv4 works for 3 looks in a row (with no IPv4 address at all, the network
# is joined again every 20 minutes to ask for one), or when nothing gets through over IPv6 either for 3
# looks (then it isn't tried again for half an hour). While the Pi gets through over IPv6, a silent router
# isn't a reason to reload the driver.
#
# The network joined again when nothing gets through its router: while wlan0 is on a network whose router
# answers its pings, but nothing gets through to the internet over IPv4 (port 443 of 1.1.1.1 or 8.8.8.8)
# and Tailscale (where it's here and on) doesn't reach its servers either, for a minute (looked at every
# 15 s), the network is joined again (pi, 2026-12-16 23:07 to 12-17 01:09 and 12-17 07:43 to 09:00: its
# router answered all along and pings to the internet went through, but nothing over TCP or UDP did;
# joining the network again brought it all back within seconds; besides those, 7 such drops of 1 to 5
# minutes in a day, and many shorter ones, which ended by themselves within the minute). Not while Hand Tracker records or saves a take or packages are being
# installed (it waits for those). When that doesn't help (the router's own internet out), the network is
# joined again 10 minutes later, then half an hour later, then every hour, until the internet gets through.
#
# A travel router (pi/hotspot-setup.sh --travel: a USB Wi-Fi adapter the way out, wlan0 the hotspot beside
# it): while the hotspot's keeper has the adapter as the way out, all of the above looks after the adapter
# instead of wlan0, but for two things: the adapter off a network is the keeper's to see to (it joins it
# again, on the router's 2.4 GHz where its 5 GHz doesn't answer; falls back to wlan0 after 3 minutes; and
# takes an adapter that's stuck off its USB port and puts it back), and in place of its driver being
# reloaded, the adapter is taken off its USB port and put back (on a network whose router and everything
# else on it stay silent), at most every 5 minutes. The Pi isn't restarted for it.
# Everything it does goes to the journal:
#     journalctl -t hand-tracker-wifi-watchdog
#     hand-tracker-wifi-watchdog status        (what it has seen)
set -euo pipefail

CHECK=/usr/local/sbin/hand-tracker-wifi-watchdog
UNIT=/etc/systemd/system/hand-tracker-wifi-watchdog

if [ "$(id -u)" != 0 ]; then
  echo "Run it with sudo: sudo bash $0" >&2
  exit 1
fi

if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now hand-tracker-wifi-watchdog.timer >/dev/null 2>&1 || true
  # (IPv6 switched on for a network while its router's IPv4 was out: off again, as network tuning has it)
  FALLBACK=/var/lib/hand-tracker-wifi-watchdog/ipv6-fallback
  if [ -f "$FALLBACK" ]; then
    uuid=$(head -n 1 "$FALLBACK")
    if [ -n "$uuid" ] && [ -e /etc/NetworkManager/dispatcher.d/91-hand-tracker-wlan0-ipv6 ]; then
      nmcli connection modify "$uuid" ipv6.method disabled ipv6.dns-priority 0 >/dev/null 2>&1 || true
      nmcli -t -f UUID,DEVICE connection show --active 2>/dev/null | grep -qxF "$uuid:wlan0" && nmcli device reapply wlan0 >/dev/null 2>&1 || true
    fi
  fi
  nft delete table inet hand_tracker_v6_fallback >/dev/null 2>&1 || true
  rm -f "$UNIT.timer" "$UNIT.service" "$CHECK"
  rm -rf /run/hand-tracker-wifi-watchdog /var/lib/hand-tracker-wifi-watchdog
  systemctl daemon-reload
  echo "Removed."
  exit 0
fi

for tool in python3 nmcli journalctl rmmod modprobe; do
  command -v "$tool" >/dev/null || { echo "This needs $tool, which isn't here." >&2; exit 1; }
done
if ! grep -q '^brcmfmac ' /proc/modules; then
  echo "This Pi's Wi-Fi driver isn't brcmfmac (the Raspberry Pi's own chip): the watchdog only knows that one." >&2
  exit 1
fi

# (Written beside the one in use, and put in its place only when it's whole.)
cat > "$CHECK.new" <<'PY'
#!/usr/bin/python3
# hand-tracker-wifi-watchdog (from pi/wifi-watchdog.sh): one look at the Wi-Fi, every 15 s (its timer): all of
# it once a minute (look), in between only whether anything gets through the router (quick).
#   hand-tracker-wifi-watchdog              one look
#   hand-tracker-wifi-watchdog status       what it has seen and done
#   hand-tracker-wifi-watchdog reload-now   the driver reloaded now, to see the Wi-Fi come back (a test)
# wlan0 counts as on a network when NetworkManager has it on one (the hotspot only with a phone on it)
# and it receives something, or nothing says the chip is in trouble, and its router answers (a ping, or
# at least the ARP it sends then; one that can't be told either way counts as answering), or another device
# on its network does (then it's the router that has stopped, not wlan0), or it gets through over IPv6 while
# its router's IPv4 is out (IPv6 switched on for that: the IPv6 fallback, FALLBACK). The chip counts as in
# trouble when its driver (brcmfmac) writes one of TROUBLE's lines to the kernel's log, or wlan0 disappears.
# On a network whose router answers but passes nothing on (no internet over IPv4, Tailscale offline), the
# network is joined again after NO_NET seconds (no_way_out; looked at every QUICK seconds). A travel router's
# USB Wi-Fi adapter on a network that passes nothing at all (its router silent, nothing else on its network
# answering, no internet) is stuck: taken off its USB port and put back after FROZEN looks (adapter_frozen).
import collections, fcntl, json, os, re, socket, subprocess, sys, syslog, time, urllib.request

IF = "wlan0"       # the Wi-Fi it looks after: wlan0, or a travel router's USB Wi-Fi adapter while that's the way out (uplink())
USB = None         # ... that adapter's USB device in /sys (its port: taken off and put back in place of a driver reload)
DRIVER = "brcmfmac"
HOTSPOT = "Hand Tracker hotspot"   # (hotspot-setup.sh's connection)
UPLINK = "/run/hand-tracker-hotspot.travel"   # (hotspot-setup.sh's keeper: the adapter, its USB device, its driver)
RUN = os.environ.get("WIFI_WATCHDOG_RUN", "/run/hand-tracker-wifi-watchdog")       # this start's looks
KEEP = os.environ.get("WIFI_WATCHDOG_KEEP", "/var/lib/hand-tracker-wifi-watchdog")  # its restarts
BAD = 3            # looks in a row off a network ...
TROUBLED = 2       # ... in at least this many of which the chip was in trouble (or the router silent in all): the driver reloaded
AFTER = 10         # looks after a reload with the chip still in trouble (2 of them): the Pi restarted
AGAIN = 30         # when it can't restart: the driver reloaded again this many looks later
GAP = 3600         # at most one restart an hour ...
A_DAY = 3          # ... and three a day
TROUBLE = re.compile(r"PSM's watchdog has fired|escan_timeout|[Ss]canning suppressed|firmware trap|"
                     r"[Ff]irmware has halted|bus is down|\(-110\)|status -110")
# ... and a USB Wi-Fi adapter's (its driver's or its USB port's lines: USB errors, its firmware stuck; pi's
# RTL8822BU, 2026-12-21: "rtw_usb_reg_sec: reg 0x4e0, usb write 1 fail, status: -110", "failed to get tx
# report from firmware")
USB_TROUBLE = re.compile(r"failed with -\d+|error -\d+|status:? -\d+|\(-\d+\)|USB disconnect|reset [\w-]+ USB device|"
                         r"firmware failed|failed to (?:download|send h2c|leave lps|poll|get tx report)|timed out to flush")
# A clip Hand Tracker is recording, its file open while it's written (electron/main.js's CLIP_PART)
CLIP = re.compile(r"/\.recording-[\w-]{1,40}\.(mp4|webm)\.part$")
# The IPv6 fallback: IPv6 switched on in a saved network while its router passes nothing over IPv4
TUNING = "/etc/NetworkManager/dispatcher.d/91-hand-tracker-wlan0-ipv6"   # (network-tuning.sh's: IPv6 off on wlan0)
FALLBACK = os.path.join(KEEP, "ipv6-fallback")   # (its UUID, when, its name: network-tuning.sh's dispatcher reads it too)
NFT = "hand_tracker_v6_fallback"                 # (the table keeping Tailscale's own packets off IPv6 meanwhile)
V4 = ("1.1.1.1", "8.8.8.8")                      # (the internet over IPv4: either's port 443 answering ...)
V6 = ("2606:4700:4700::1111", "2001:4860:4860::8888")   # (... and over IPv6)
V4_OUT = 2         # looks in a row with nothing through the router over IPv4: IPv6 switched on
V4_BACK = 3        # looks in a row with IPv4 working again: IPv6 off again
V6_DEAD = 3        # looks with nothing through over IPv6 either: IPv6 off again ...
V6_PAUSE = 1800    # ... and not tried again for half an hour
NO_ADDRESS = 2     # joins of a network in 10 minutes that got no address (its DHCP not answering): IPv6 for its next
REJOIN = 20        # looks over IPv6 with no IPv4 address at all: the network joined again, to ask for one
LOOK = 60          # seconds between the full looks (all of the above counts these looks) ...
QUICK = 15         # ... and between the quick ones (only whether anything gets through the router: the timer's)
NO_NET = 60        # seconds on a network whose router answers but passes nothing on: the network joined again ...
NO_NET_GAP = (600, 1800, 3600)   # ... and when that didn't help, again 10 minutes later, then half an hour, then hourly
FROZEN = 2         # looks in a row with a travel router's adapter on a network that passes nothing: off its USB port and back ...
REPLUG_GAP = 300   # ... at most every five minutes (the hotspot's keeper's replugs counted too: REPLUGGED)
REPLUGGED = "/run/hand-tracker-hotspot.replugged"   # (hotspot-setup.sh's keeper's: when the adapter was last taken off USB)
FROZEN_KEYS = ("frozen", "frozenWait", "frozenLine")


def run(cmd, timeout):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p.stdout if p.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def clip_open(proc="/proc"):
    """A clip Hand Tracker is recording (Sentry mode's, the baby monitor's, a take's camera's): its file's
    name, or "" (each process's open files looked at)."""
    for pid in os.listdir(proc):
        if not pid.isdigit():
            continue
        fds = os.path.join(proc, pid, "fd")
        try:
            names = os.listdir(fds)
        except OSError:
            continue
        for fd in names:
            try:
                target = os.readlink(os.path.join(fds, fd))
            except OSError:
                continue
            if CLIP.search(target):
                return os.path.basename(target)
    return ""


def installing(proc="/proc"):
    """The program installing packages now (its name), or "". (unattended-upgrades' helper that only waits for a
    shutdown always runs where that's installed, and its name's first 15 letters, all that's kept there, are the
    same as the one installing: told apart by its command line.)"""
    for pid in os.listdir(proc):
        if not pid.isdigit():
            continue
        try:
            with open(os.path.join(proc, pid, "comm"), errors="replace") as f:   # (a program can give itself any name)
                name = f.read().strip()
            if name == "unattended-upgr":
                with open(os.path.join(proc, pid, "cmdline"), "rb") as f:
                    if b"unattended-upgrade-shutdown" in f.read():
                        continue
        except OSError:
            continue
        if name in ("dpkg", "apt", "apt-get", "unattended-upgr"):
            return name
    return ""


def uplink(path=UPLINK):
    """The Wi-Fi the Pi gets out through: (name, its USB device, its driver). A travel router's adapter while
    the hotspot's keeper has it as the way out (its file, written while the adapter was there: the adapter
    looked after even when it's gone off USB for a moment), else wlan0 (None, brcmfmac)."""
    try:
        with open(path) as f:
            lines = [l.strip() for l in f.read().splitlines()] + ["", "", ""]
    except OSError:
        return "wlan0", None, "brcmfmac"
    name, usb, driver = lines[:3]
    if not re.fullmatch(r"wl[\w.-]{1,13}", name) or name == "wlan0":
        return "wlan0", None, "brcmfmac"
    return name, (usb if usb.startswith("/sys/") else None), (driver if re.fullmatch(r"[\w-]{1,40}", driver) else "")


class Pi:
    """This Pi."""

    def now(self):
        return time.time()

    def exists(self):
        return os.path.isdir("/sys/class/net/" + IF)

    def rx(self):
        try:
            with open("/sys/class/net/%s/statistics/rx_packets" % IF) as f:
                return int(f.read())
        except (OSError, ValueError):
            return None

    def network(self):
        """The network wlan0 is on (its NetworkManager connection), or None and why not."""
        if not self.exists():
            return None, IF + " is gone"
        lines = (run(["nmcli", "-g", "GENERAL.STATE,GENERAL.CONNECTION", "device", "show", IF], 20) or "").splitlines()
        state = lines[0] if lines else ""
        con = lines[1] if len(lines) > 1 else ""
        if not state.startswith("100"):
            return None, state or "NetworkManager didn't answer"
        if con == HOTSPOT:
            phones = (run(["iw", "dev", IF, "station", "dump"], 10) or "").count("Station ")
            if not phones:
                return None, "the hotspot is on"
            return "the hotspot (%d phone%s on it)" % (phones, "" if phones == 1 else "s"), ""
        return con or "a network", ""

    def gateway(self):
        """wlan0's router (its default route's), whether it answers (True or False, or None when that can't be
        told) and whether it answered a ping: (address, answers, pinged), (None, None, False) with no router on
        wlan0."""
        m = re.search(r"\bvia (\S+)", run(["ip", "-4", "route", "show", "default", "dev", IF], 10) or "")
        if not m:
            return None, None, False
        gw = m.group(1)
        if run(["ping", "-n", "-q", "-c", "3", "-i", "0.3", "-W", "1", "-I", IF, gw], 10) is not None:
            return gw, True, True
        neigh = run(["ip", "neigh", "show", gw, "dev", IF], 10) or ""
        if re.search(r"\bREACHABLE\b", neigh):
            return gw, True, False   # (it answers ARP, only not pings)
        if re.search(r"\b(FAILED|INCOMPLETE)\b", neigh) or not neigh.strip():
            return gw, False, False
        return gw, None, False

    def con_uuid(self):
        """The saved network NetworkManager has wlan0 on, or is joining (its UUID), or ""."""
        for line in (run(["nmcli", "-t", "-f", "UUID,DEVICE", "connection", "show", "--active"], 20) or "").splitlines():
            uuid, _, dev = line.partition(":")
            if dev == IF:
                return uuid
        return ""

    def con_name(self, uuid):
        return (run(["nmcli", "-g", "connection.id", "connection", "show", uuid], 20) or "").strip() or uuid

    def ipv6_method(self, uuid):
        """That saved network's IPv6 (its ipv6.method: "disabled", "auto", ...), or "" when it can't be told."""
        return (run(["nmcli", "-g", "ipv6.method", "connection", "show", uuid], 20) or "").strip()

    def tuned(self):
        """Whether network-tuning.sh takes IPv6 off the saved Wi-Fi networks here (its dispatcher is in)."""
        return os.path.exists(TUNING)

    def set_ipv6(self, uuid, on):
        """IPv6 switched on (its DNS asked first) or off in that saved network, and wlan0 given the change at
        once if it's on that network (reapplied: it stays on it). Whether that worked."""
        if run(["nmcli", "connection", "modify", uuid, "ipv6.method", "auto" if on else "disabled",
                "ipv6.dns-priority", "50" if on else "0"], 30) is None:
            return False
        if self.con_uuid() == uuid:
            run(["nmcli", "device", "reapply", IF], 30)
        return True

    def internet(self, six):
        """Whether the internet answers over wlan0 by IPv6 (six) or IPv4: port 443 of either of two well-known
        addresses, 3 s each."""
        for host in (V6 if six else V4):
            s = socket.socket(socket.AF_INET6 if six else socket.AF_INET, socket.SOCK_STREAM)
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, IF.encode())
                s.settimeout(3)
                s.connect((host, 443))
                return True
            except OSError:
                pass
            finally:
                s.close()
        return False

    def tailscale_online(self):
        """Whether Tailscale reaches its servers (True or False: as hand-tracker-tailscale-watchdog tells it), or
        None when it isn't here, is switched off (tailscale down) or doesn't answer."""
        out = run(["tailscale", "status", "--json"], 15)
        try:
            d = json.loads(out or "")
        except ValueError:
            return None
        state = d.get("BackendState") if isinstance(d, dict) else None
        if state in (None, "Stopped", "NoState", "NeedsLogin", "NeedsMachineAuth"):
            return None
        # (what its server passes on, "The coordination server is reporting a health issue: ...", came through it)
        health = " ".join(h for h in (str(h).lower() for h in (d.get("Health") or []))
                          if "coordination server is reporting" not in h)
        return (state == "Running" and bool((d.get("Self") or {}).get("Online")) and
                not any(w in health for w in ("coordination server", "logged out", "home derp", "not connected")))

    def tailscale_off_ipv6(self, on):
        """Tailscale's own packets kept off IPv6 on wlan0 (on), or let through again: direct over IPv6, its
        tunnel has worked only one way here (pie, 2026-10: "tailscale ping" answered, SSH timed out), so it
        goes through its relays meanwhile (by TCP, over IPv6 too). Whether it's as asked."""
        if not on:
            run(["nft", "delete", "table", "inet", NFT], 10)
            return True
        port = 41641   # (tailscaled's own, unless /etc/default/tailscaled says another)
        try:
            with open("/etc/default/tailscaled") as f:
                m = re.search(r"^\s*PORT=[\"']?(\d+)", f.read(), re.M)
            if m:
                port = int(m.group(1))
        except OSError:
            pass
        if not 0 < port < 65536:
            return False   # (a port of its own choosing each start: nothing to keep off)
        rules = ("table inet {t}\ndelete table inet {t}\ntable inet {t} {{\n"
                 "  chain tsout {{\n"
                 "    type filter hook output priority 0; policy accept;\n"
                 "    oifname \"{i}\" meta nfproto ipv6 udp sport {p} drop\n"
                 "  }}\n"
                 "  chain tsin {{\n"
                 "    type filter hook input priority 0; policy accept;\n"
                 "    iifname \"{i}\" meta nfproto ipv6 udp dport {p} drop\n"
                 "  }}\n"
                 "}}\n").format(t=NFT, i=IF, p=port)
        try:
            return subprocess.run(["nft", "-f", "-"], input=rules, capture_output=True, text=True,
                                  timeout=10).returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def rejoin(self, uuid, anyway=False):
        """wlan0 joins that saved network again (holding the hotspot's keeper's lock, as it does when it joins
        one). Whether it's on it then; None when it wasn't joined again after all: the keeper was at it for a minute
        (anyway: joined all the same then), or had it on another network, or things got through again, meanwhile."""
        try:
            lock = open("/run/hand-tracker-hotspot.lock", "a")
        except OSError:
            lock = None
        try:
            waited = 0
            while lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if waited >= 60:
                        if anyway:
                            break
                        return None
                    waited += 1
                    time.sleep(1)
            if waited and (self.con_uuid() != uuid or self.internet(False)):
                return None
            return run(["nmcli", "--wait", "45", "connection", "up", uuid, "ifname", IF], 60) is not None
        finally:
            if lock:
                lock.close()

    def joins(self, cursor):
        """What NetworkManager wrote about wlan0's joins since cursor (the last look): ("start", UUID) when it
        starts joining a saved network, ("no address", None) when that failed for want of an address (its
        router's DHCP not answering), in order; and the new cursor."""
        base = ["journalctl", "-u", "NetworkManager", "-q", "--no-pager", "-o", "cat", "--show-cursor"]
        out = run(base + (["--after-cursor", cursor] if cursor else ["--since", "-2min"]), 30) or ""
        if not cursor and "-- cursor: " not in out:
            out = "\n".join(l for l in (run(base + ["-n", "1"], 30) or "").splitlines() if l.startswith("-- cursor: "))
        events, new = [], cursor
        for line in out.splitlines():
            if line.startswith("-- cursor: "):
                new = line[len("-- cursor: "):].strip()
                continue
            m = re.search(r"device \(%s\): Activation: starting connection '.*' \(([0-9A-Fa-f-]{36})\)" % IF, line)
            if m:
                events.append(("start", m.group(1).lower()))
            elif re.search(r"device \(%s\): state change: ip-config -> failed \(reason 'ip-config-unavailable'" % IF, line):
                events.append(("no address", None))
        return events, new

    def neighbour(self, gw):
        """Another device on wlan0's network that answers (its address), or None: one wlan0 has lately
        swapped packets with (REACHABLE), or one that answers a ping now."""
        near = []
        for line in (run(["ip", "-4", "neigh", "show", "dev", IF], 10) or "").splitlines():
            parts = line.split()
            if not parts or parts[0] == gw or "lladdr" not in parts:
                continue
            if re.search(r"\bREACHABLE\b", line):
                return parts[0]
            if re.search(r"\b(STALE|DELAY|PROBE)\b", line):
                near.append(parts[0])
        for ip in near[:4]:
            if run(["ping", "-n", "-q", "-c", "2", "-i", "0.3", "-W", "1", "-I", IF, ip], 10) is not None:
                return ip
        return None

    def kernel(self, cursor):
        """The driver's lines in the kernel's log since cursor (the last look), and the new cursor: brcmfmac's for
        wlan0; for a travel router's adapter, its driver's, its USB port's and its own."""
        base = ["journalctl", "-k", "-q", "--no-pager", "-o", "cat", "--show-cursor"]
        out = run(base + (["--after-cursor", cursor] if cursor else ["--since", "-2min"]), 30) or ""
        if not cursor and "-- cursor: " not in out:
            out = "\n".join(l for l in (run(base + ["-n", "1"], 30) or "").splitlines() if l.startswith("-- cursor: "))
        if USB:
            port = os.path.basename(USB)
            tags = [t for t in (DRIVER and DRIVER + " ", "usb %s:" % port, IF + ":") if t]
        else:
            tags = ["brcmf"]
        lines, new = [], cursor
        for line in out.splitlines():
            if line.startswith("-- cursor: "):
                new = line[len("-- cursor: "):].strip()
            elif any(t in line for t in tags):
                lines.append(line.strip())
        return lines, new

    def busy(self):
        """Why a restart should wait just now ("" when it needn't)."""
        name = installing()
        if name:
            return "packages are being installed (%s)" % name
        # A clip being recorded (Sentry mode's, the baby monitor's, a take's): a restart would cut it short
        clip = clip_open()
        if clip:
            return "Hand Tracker is recording a clip (%s)" % clip
        # Hand Tracker's remote recording, asked over this Pi's own Tailscale address (as the Cluster
        # asks it; that stays on this Pi, network or not)
        words = (run(["ip", "-4", "-o", "addr", "show", "dev", "tailscale0"], 10) or "").split()
        ip = next((w.split("/")[0] for w in words if w.startswith("100.")), None)
        if ip:
            try:
                with urllib.request.urlopen("http://%s:47821/api/state" % ip, timeout=5) as r:
                    st = json.loads(r.read().decode("utf-8") or "{}")
                if st.get("recording"):
                    return "Hand Tracker is recording"
                if st.get("saving"):
                    return "Hand Tracker is saving a take"
            except (OSError, ValueError):
                pass
        return ""

    def other_way_out(self):
        """Another way out than wlan0 (a default route over a cable, say), or None."""
        for line in (run(["ip", "-4", "route", "show", "default"], 10) or "").splitlines():
            m = re.search(r"\bdev (\S+)", line)
            if m and m.group(1) != IF:
                try:
                    with open("/sys/class/net/%s/carrier" % m.group(1)) as f:
                        if f.read().strip() == "1":
                            return m.group(1)
                except OSError:
                    pass
        return None

    def reload(self):
        """The chip's driver taken out and put back (its firmware loaded afresh): (done, how it went). A travel
        router's adapter: taken off its USB port and put back instead (as if plugged in again)."""
        t0 = time.time()
        if USB:
            auth = os.path.join(USB, "authorized")
            if not os.path.exists(auth):
                return False, "the adapter isn't on its USB port (%s) any more" % os.path.basename(USB)
            try:
                for v in ("0", "1"):
                    with open(auth, "w") as f:
                        f.write(v)
                    if v == "0":
                        time.sleep(2)
            except OSError as e:
                return False, "its USB port wouldn't (%s)" % e
            for _ in range(30):
                if self.exists():
                    return True, "%s back after %d s (taken off its USB port and put back)" % (IF, time.time() - t0)
                time.sleep(1)
            return False, IF + " didn't come back after it was taken off its USB port and put back"
        with open("/proc/modules") as f:
            mods = [l.split()[0] for l in f]
        out = [m for m in mods if m.startswith("brcmfmac_")] + [m for m in mods if m == "brcmfmac"]
        if not out:
            return False, "its driver (brcmfmac) isn't loaded"
        for cmd in (["rmmod"] + out, ["modprobe", "brcmfmac"]):
            p = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
            try:
                err = p.communicate(timeout=60)[1].strip()
            except subprocess.TimeoutExpired:
                # (stuck in the kernel: it can't be stopped, and only a restart helps)
                return False, "'%s' was still going after a minute" % " ".join(cmd)
            if p.returncode:
                return False, "'%s': %s" % (" ".join(cmd), err.splitlines()[-1] if err else "failed")
        for _ in range(30):
            if self.exists():
                return True, "%s back after %d s" % (IF, time.time() - t0)
            time.sleep(1)
        return False, IF + " didn't come back"

    def replugged(self):
        """When the adapter was last taken off its USB port and put back (by this or the hotspot's keeper), or 0."""
        try:
            return os.stat(REPLUGGED).st_mtime
        except OSError:
            return 0

    def mark_replugged(self):
        try:
            with open(REPLUGGED, "a"):
                pass
            os.utime(REPLUGGED)
        except OSError:
            pass

    def restart(self):
        subprocess.Popen(["systemctl", "reboot"])

    def say(self, msg):
        syslog.openlog("hand-tracker-wifi-watchdog")
        syslog.syslog(syslog.LOG_NOTICE, msg)
        print(msg)

    def wait(self, s):
        time.sleep(s)


class Fake(Pi):
    """A pretend Pi for the checks (WIFI_WATCHDOG_FAKE=world.json): what a look sees comes from the
    file, and what it does is added to the file's "did" and "said"."""

    def __init__(self, path):
        self.path = path
        with open(path) as f:
            self.w = json.load(f)

    def _keep(self):
        with open(self.path, "w") as f:
            json.dump(self.w, f)

    def now(self):
        return self.w.get("now", 1.8e9)

    def exists(self):
        return self.w.get("exists", True)

    def rx(self):
        return self.w.get("rx")

    def network(self):
        if not self.exists():
            return None, IF + " is gone"
        return (self.w["network"], "") if self.w.get("network") else (None, self.w.get("why", "disconnected"))

    def gateway(self):
        g = self.w.get("gateway")   # ([address, answers (True, False or None), pinged (answers is True if left out)])
        return (g[0], g[1], g[2] if len(g) > 2 else g[1] is True) if g else (None, None, False)

    def con_uuid(self):
        return self.w.get("uuid", "u-home") if self.w.get("network") else self.w.get("joining", "")

    def con_name(self, uuid):
        return self.w.get("names", {}).get(uuid, uuid)

    def ipv6_method(self, uuid):
        return self.w.get("ipv6", {}).get(uuid, "disabled")

    def tuned(self):
        return self.w.get("tuned", True)

    def set_ipv6(self, uuid, on):
        self.w.setdefault("ipv6", {})[uuid] = "auto" if on else "disabled"
        self.w.setdefault("did", []).append("ipv6 %s %s" % ("on" if on else "off", uuid))
        self._keep()
        return self.w.get("nmcli", True)

    def internet(self, six):
        return self.w.get("inet6" if six else "inet4", not six)   # (unless said: IPv4 gets through, IPv6 doesn't)

    def tailscale_online(self):
        return self.w.get("tailscale")   # (True, False, or None: not here, unless said)

    def tailscale_off_ipv6(self, on):
        if self.w.get("tsOff", False) != on:   # (only a change noted)
            self.w["tsOff"] = on
            self.w.setdefault("did", []).append("tailscale %s ipv6" % ("off" if on else "back on"))
            self._keep()
        return True

    def rejoin(self, uuid, anyway=False):
        self.w.setdefault("did", []).append("rejoin " + uuid + (" anyway" if anyway else ""))
        self._keep()
        return True if anyway else self.w.get("rejoined", True)

    def joins(self, cursor):
        events, self.w["joins"] = self.w.get("joins", []), []   # (each seen once)
        self._keep()
        return [tuple(e) for e in events], str(int(cursor or 0) + 1)

    def neighbour(self, gw):
        return self.w.get("neighbour")   # (another device on the network that answers, or None)

    def kernel(self, cursor):
        lines, self.w["kernel"] = self.w.get("kernel", []), []   # (each line seen once)
        self._keep()
        return lines, str(int(cursor or 0) + 1)

    def busy(self):
        return self.w.get("busy", "")

    def other_way_out(self):
        return self.w.get("other")

    def reload(self):
        self.w.setdefault("did", []).append("replug" if USB else "reload")
        self._keep()
        ok, how = self.w.get("reload", [True, "%s back after 3 s" % IF])
        return ok, how

    def replugged(self):
        return self.w.get("replugged", 0)

    def mark_replugged(self):
        self.w["replugged"] = self.now()
        self._keep()

    def restart(self):
        self.w.setdefault("did", []).append("restart")
        self._keep()

    def say(self, msg):
        self.w.setdefault("said", []).append(msg)
        self._keep()

    def wait(self, s):
        self.w["now"] = self.now() + s


def minutes(n):
    return "%d minute%s" % (n, "" if n == 1 else "s")


def how_long(secs):
    """secs as said: "45 seconds", "1 minute", "12 minutes"."""
    return "%d seconds" % secs if secs < 60 else minutes(int(secs // 60))


def load():
    try:
        with open(os.path.join(RUN, "state.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save(s):
    os.makedirs(RUN, mode=0o755, exist_ok=True)
    tmp = os.path.join(RUN, "state.json.new")
    with open(tmp, "w") as f:
        json.dump(s, f, indent=1)
    os.chmod(tmp, 0o644)
    os.replace(tmp, os.path.join(RUN, "state.json"))


def restarts(pi):
    """When it restarted the Pi in the last day."""
    try:
        with open(os.path.join(KEEP, "restarts")) as f:
            t = [float(x) for x in f.read().split()]
    except (OSError, ValueError):
        t = []
    return [min(x, pi.now()) for x in t if pi.now() - x < 86400]


def blocked(pi):
    """Why the Pi can't be restarted now ("" when it can)."""
    if USB:
        return "its way out is a USB Wi-Fi adapter (%s), which the hotspot's keeper falls back from to wlan0" % IF
    other = pi.other_way_out()
    if other:
        return "it has another way out (%s), so its Wi-Fi isn't worth a restart" % other
    t = restarts(pi)
    if t and pi.now() - max(t) < GAP:
        return "it was restarted for this %s ago (at most once an hour)" % minutes(int((pi.now() - max(t)) // 60))
    if len(t) >= A_DAY:
        return "it has been restarted for this %d times today already" % len(t)
    return pi.busy()


def replugged_lately(pi):
    """Whether a travel router's adapter was off its USB port less than REPLUG_GAP ago (by the hotspot's keeper too)."""
    return bool(USB) and pi.now() - pi.replugged() < REPLUG_GAP


def reload(pi, s):
    if USB:
        pi.mark_replugged()   # (first: the keeper doesn't take it off USB as well meanwhile)
    ok, how = pi.reload()
    _, s["cursor"] = pi.kernel(s.get("cursor"))   # (the reload's own lines aren't trouble)
    s.update(reloaded=pi.now(), sinceReload=0, afterTrouble=0, reloads=s.get("reloads", 0) + 1)
    s.pop("waiting", None)
    if ok:
        s.pop("reloadFailed", None)
        pi.say("The Wi-Fi driver is reloaded: %s." % how)
    else:
        s["reloadFailed"] = how
        pi.say("Reloading the Wi-Fi driver didn't work: %s." % how)
        s.update(sinceReload=AFTER, afterTrouble=TROUBLED)   # (straight on to a restart)
        restart_or_wait(pi, s)


def restart_or_wait(pi, s):
    why = blocked(pi)
    if not why:
        t = restarts(pi) + [pi.now()]
        os.makedirs(KEEP, exist_ok=True)
        with open(os.path.join(KEEP, "restarts"), "w") as f:
            f.write("\n".join("%d" % x for x in t) + "\n")
        if s.get("reloadFailed"):
            pi.say("Restarting the Pi: reloading its Wi-Fi driver didn't work (%s)." % s["reloadFailed"])
        else:
            pi.say("Restarting the Pi: its Wi-Fi chip is still in trouble %s after the driver was reloaded (%s)."
                   % (minutes(s["sinceReload"]), s.get("lastTrouble") or "?"))
        s["restarting"] = pi.now()
        pi.restart()
        return
    if s.get("waiting") != why:
        s["waiting"] = why
        pi.say("The Wi-Fi chip is still in trouble, but the Pi isn't restarted now: %s. Meanwhile its driver is reloaded again every half hour.%s"
               % (why, "" if "another way out" in why or "restarted for this" in why or "USB Wi-Fi adapter" in why
                     else " The Pi is restarted once that's over."))
    if s["sinceReload"] >= AFTER + AGAIN and not replugged_lately(pi):
        pi.say("Reloading the Wi-Fi driver again (the Pi isn't restarted: %s)." % why)
        reload(pi, s)


def fallback_on():
    """The saved network IPv6 is switched on for while its router's IPv4 is out: (its UUID, since when, its
    name), or None."""
    try:
        with open(FALLBACK) as f:
            parts = f.read().split("\n")
    except OSError:
        return None
    uuid = parts[0].strip()
    if not uuid:
        return None
    try:
        since = float(parts[1])
    except (IndexError, ValueError):
        since = time.time()
    return uuid, since, (parts[2].strip() if len(parts) > 2 else "") or uuid


def v6_start(pi, s, uuid, name, why):
    """IPv6 switched on for that saved network (the fallback); whether it is."""
    os.makedirs(KEEP, exist_ok=True)
    tmp = FALLBACK + ".new"
    with open(tmp, "w") as f:   # (first: network tuning's dispatcher then leaves its IPv6 on at a join)
        f.write("%s\n%d\n%s\n" % (uuid, pi.now(), name))
    os.replace(tmp, FALLBACK)
    if not pi.set_ipv6(uuid, True):
        os.remove(FALLBACK)
        s["v6failed"] = pi.now()
        pi.say("%s, but IPv6 couldn't be switched on for %s (nmcli refused)." % (why, name))
        return False
    off = pi.tailscale_off_ipv6(True)
    s["v6"] = {"looks": 0, "back": 0, "dead": 0, "noV4": 0, "worked": False}
    pi.say("%s: IPv6 switched on for %s, to stay online over IPv6 while that lasts%s." % (
        why, name, " (Tailscale through its relays)" if off else " (Tailscale's own packets couldn't be kept off IPv6)"))
    return True


def v6_end(pi, s, fb, why):
    """The fallback over: IPv6 off again in its network (when network tuning is still there to want it off)."""
    uuid, since, name = fb
    tuned = pi.tuned()
    if tuned:
        pi.set_ipv6(uuid, False)
    pi.tailscale_off_ipv6(False)
    try:
        os.remove(FALLBACK)
    except OSError:
        pass
    s.pop("v6", None)
    took = minutes(max(0, int((pi.now() - since) // 60)))
    pi.say(("%s: IPv6 off again for %s (it was on for %s)." if tuned else
            "%s: the IPv6 fallback for %s is over (it was on for %s), its IPv6 left as it is.") % (why, name, took))


def paused(pi, s):
    return bool(s.get("v6failed")) and pi.now() - s["v6failed"] < V6_PAUSE


def note_joins(pi, s):
    """NetworkManager's joins since the last look: the ones that got no address, by network, kept 10 minutes."""
    events, s["nmCursor"] = pi.joins(s.get("nmCursor"))
    for kind, uuid in events:
        if kind == "start":
            s["joining"] = uuid
        elif kind == "no address" and s.get("joining"):
            s.setdefault("noAddress", []).append([s["joining"], pi.now()])
    s["noAddress"] = [x for x in s.get("noAddress", []) if pi.now() - x[1] < 600]


def v6_on_network(pi, s, name, gw, pinged):
    """The IPv6 fallback while wlan0 is on a network (not the hotspot): switched on when its router has passed
    nothing over IPv4 for V4_OUT looks, kept while IPv6 gets through, off again when IPv4 is back or IPv6
    doesn't help. True when wlan0 gets through over IPv6 while its router's IPv4 is out (nothing to reload)."""
    uuid = pi.con_uuid()
    fb = fallback_on()
    if fb and uuid and fb[0] != uuid:
        v6_end(pi, s, fb, "On another network now (%s)" % name)
        fb = None
    if not fb:
        out = bool(gw) and not pinged and not pi.internet(False)
        s["v4out"] = s.get("v4out", 0) + 1 if out else 0
        if not out:
            if s.pop("v6own", None):
                pi.say("Its router (%s) passes things over IPv4 again." % gw)
            return False
        method = pi.ipv6_method(uuid) if uuid else ""
        if method and method not in ("disabled", "ignore"):
            # (IPv6 is on in this network already, by network tuning's leave or without it: what gets through)
            six = pi.internet(True)
            if six and not s.get("v6own"):
                s["v6own"] = True
                pi.say("Its router (%s) passes nothing over IPv4, but %s gets through over IPv6: the Wi-Fi is left alone."
                       % (gw, name))
            return six
        if s["v4out"] < V4_OUT or method != "disabled" or not pi.tuned() or paused(pi, s):
            return False
        if v6_start(pi, s, uuid, name, "On %s, its router (%s) has passed nothing over IPv4 for %s (no answer to a "
                    "ping, no internet over IPv4)" % (name, gw, minutes(s["v4out"]))):
            s["v4out"] = 0
        return False   # (IPv6 takes a moment: seen at the next look)
    uuid = fb[0]   # (the same network, or nmcli didn't say)
    v = s.setdefault("v6", {"looks": 0, "back": 0, "dead": 0, "noV4": 0, "worked": False})
    v["looks"] += 1
    if pi.ipv6_method(uuid) == "disabled":
        # (taken off under it: network tuning put in again, or an older one's dispatcher at a join)
        pi.set_ipv6(uuid, True)
    pi.tailscale_off_ipv6(True)   # (after a restart the table is gone)
    v["back"] = v["back"] + 1 if gw and pinged and pi.internet(False) else 0
    if v["back"] >= V4_BACK:
        v6_end(pi, s, fb, "IPv4 works again through its router (%s) for %s" % (gw, minutes(v["back"])))
        return False
    if pi.internet(True):
        v["dead"] = 0
        if not v["worked"]:
            v["worked"] = True
            pi.say("Online over IPv6 on %s (its router's IPv4 still passes nothing)." % name)
        if gw:
            v["noV4"] = 0
        else:
            v["noV4"] += 1
            if v["noV4"] >= REJOIN and not pi.busy():
                v["noV4"] = 0
                pi.say("Still no IPv4 address on %s after %s over IPv6: joining it again, to ask its router for one."
                       % (name, minutes(REJOIN)))
                pi.rejoin(uuid)
        return True
    v["dead"] += 1
    if v["dead"] >= V6_DEAD:
        s["v6failed"] = pi.now()
        v6_end(pi, s, fb, "Nothing gets through over IPv6 either, for %s" % minutes(v["dead"]))
    return False


def v6_off_network(pi, s):
    """The IPv6 fallback while wlan0 is off a network: NetworkManager joining one NO_ADDRESS times in 10 minutes
    and getting no address (its router's DHCP not answering) switches IPv6 on for it, so its next join is over
    IPv6; off again if its joins still get no address."""
    fb = fallback_on()
    if fb:
        if sum(1 for u, t in s.get("noAddress", []) if u == fb[0] and t > fb[1]) >= NO_ADDRESS:
            s["v6failed"] = pi.now()
            v6_end(pi, s, fb, "Joining %s still gets no address with IPv6 on" % fb[2])
        return
    for uuid, n in collections.Counter(u for u, _ in s.get("noAddress", [])).most_common():
        if n < NO_ADDRESS or paused(pi, s) or not pi.tuned():
            return
        if pi.ipv6_method(uuid) != "disabled":
            continue
        name = pi.con_name(uuid)
        if v6_start(pi, s, uuid, name, "NetworkManager joined %s %d times in 10 minutes but got no address (its "
                    "router's DHCP not answering)" % (name, n)):
            s["noAddress"] = []
        return


def net_again(pi, s, name):
    """Whether the internet gets through (over IPv4, or Tailscale reaching its servers): what no_way_out counts is
    over then, said when the network was joined again for it."""
    if not (pi.internet(False) or pi.tailscale_online() is True):
        return False
    n = s.pop("noNet", None)
    if n and n.get("rejoins") and n.get("name", name) == name:
        pi.say("The internet gets through %s's router again, %s after it stopped (the network joined again %d time%s)."
               % (name, minutes(max(1, int((pi.now() - n["since"]) // 60))), n["rejoins"],
                  "" if n["rejoins"] == 1 else "s"))
    return True


def forget_no_net(pi, s, off=False):
    """The minute no_way_out counts let go of (off a network, say, or its router silent). But not once the network has
    been joined again for it: that has the Wi-Fi off it for a moment, and the next time waits its turn (NO_NET_GAP)
    until the internet gets through again (pi, 2026-12-23 04:46 and 04:48: joined again after two minutes, not ten),
    or the Wi-Fi goes off the network by itself, more than three minutes after (its router restarting, say)."""
    n = s.get("noNet") or {}
    if not n.get("rejoins") or (off and pi.now() - n["at"] > 180):
        s.pop("noNet", None)


def no_way_out(pi, s, name, gw):
    """wlan0 on a network whose router answers its pings, but nothing gets through to the internet over IPv4
    and Tailscale (where it's here and on) doesn't reach its servers: the network joined again once that has
    lasted NO_NET seconds (looked at every QUICK s: the user, 2026-12-17, "Make it catch shorter drops too"; pi, 2026-12-16 23:07 to 12-17 01:09 and 12-17 07:43 to 09:00: its router answered all along and
    pings to the internet went through, but nothing over TCP or UDP did, and Tailscale was out; joining the
    network again brought it all back within seconds). Not while Hand Tracker records or saves a take or
    packages are being installed (it waits for those). When that doesn't help, joined again after
    NO_NET_GAP (10 minutes, half an hour, then hourly)."""
    if net_again(pi, s, name):
        return
    n = s.get("noNet")
    if not n or n.get("name", name) != name:   # (another network than the one counted: its own minute)
        n = s["noNet"] = {"since": pi.now(), "looks": 0, "rejoins": 0, "name": name}
    n["looks"] += 1
    if pi.now() - n["since"] < NO_NET - 3:
        return   # (3 s to spare: the timer's looks come a little early or late)
    if n["rejoins"] and pi.now() - n["at"] < NO_NET_GAP[min(n["rejoins"], len(NO_NET_GAP)) - 1] - 5:
        return
    why = pi.busy()
    if why:
        if n.get("waiting") != why:
            n["waiting"] = why
            pi.say("On %s, nothing has got through its router (%s) to the internet for %s, but the network isn't "
                   "joined again now: %s." % (name, gw, how_long(pi.now() - n["since"]), why))
        return
    n.pop("waiting", None)
    uuid = pi.con_uuid()
    if not uuid:
        return
    last = n.get("at")
    n["rejoins"] += 1
    n["at"] = pi.now()
    pi.say("On %s, its router (%s) answers, but nothing has got through it to the internet for %s (Tailscale "
           "offline too): joining %s again%s." % (name, gw, how_long(pi.now() - n["since"]), name,
                                                  "" if n["rejoins"] == 1 else " (time %d)" % n["rejoins"]))
    done = pi.rejoin(uuid, n.get("held", 0) >= 5)   # (the keeper at it five times in a row: stuck, not waited for)
    n["held"] = n.get("held", 0) + 1 if done is None else 0
    if done is None:
        n["rejoins"] -= 1   # (looked at afresh next time)
        n["at"] = last
        pi.say("%s wasn't joined again after all: the hotspot's keeper was joining a network, or things got through "
               "again, meanwhile." % name)
    elif not done:
        pi.say("Joining %s again didn't work (NetworkManager refused, or took over a minute)." % name)


def adapter_frozen(pi, s, name, gw, pinged, trouble):
    """A travel router's USB Wi-Fi adapter on a network that passes nothing: its router silent to pings, nothing
    else on its network answering, nothing through to the internet over IPv4 or IPv6. That's the adapter stuck,
    not the network (pi's RTL8822BU, 2026-12-21 18:18 and 18:40: "connected" for 9 and 14 minutes with nothing
    through, its USB reads and writes timing out in the kernel's log and the Jellyfin tunnel down, until the
    router turned it away and the hotspot's keeper took it off its USB port; the user: "Fix both"). Taken off
    its USB port and put back after FROZEN looks in a row (not sooner for its driver's USB timeouts: pi's
    writes those now and then while it works), at most every REPLUG_GAP (the keeper's replugs counted too).
    "replugged" when it was now, "frozen" while it's counted or waits (nothing else to do for it then: the
    IPv6 fallback wouldn't help), "" when it isn't stuck."""
    if not gw or pinged or fallback_on() or pi.internet(False) or pi.internet(True) or pi.neighbour(gw):
        # (through, or something on its network answers: the router's to blame then, the IPv6 fallback's case)
        for k in FROZEN_KEYS:
            s.pop(k, None)
        return ""
    s["frozen"] = s.get("frozen", 0) + 1
    if trouble:
        s["frozenLine"] = trouble[-1][-120:]   # (its driver's last trouble meanwhile: said with the replug)
    if s["frozen"] < FROZEN:
        return "frozen"
    since = pi.now() - pi.replugged()
    if since < REPLUG_GAP:
        if not s.get("frozenWait"):
            s["frozenWait"] = True
            pi.say("On %s, nothing gets through the adapter (%s), but it was taken off its USB port and put back %s "
                   "ago: again once five minutes have passed." % (name, IF, how_long(since)))
        return "frozen"
    pi.say("On %s, nothing has got through the adapter (%s) for %s: its router (%s) doesn't answer, nor anything "
           "else on its network, nor the internet%s. Taking it off its USB port and putting it back."
           % (name, IF, minutes(s["frozen"]), gw,
              " (its driver: \"%s\")" % s["frozenLine"] if s.get("frozenLine") else ""))
    for k in FROZEN_KEYS:
        s.pop(k, None)
    reload(pi, s)
    return "replugged"


def quick(pi, s):
    """A look between the minute's ones (every QUICK s): only whether anything gets through wlan0's router to
    the internet (no_way_out), so a network whose router stops passing things on is joined again after
    NO_NET seconds; everything else waits for the next full look."""
    if "noNet" not in s and pi.internet(False):
        return   # (the internet answers: nothing more to look at)
    name, _ = pi.network()
    if not name or name.startswith("the hotspot") or fallback_on():
        # (off a network, on the hotspot, or the IPv6 fallback on: the full looks' cases)
        forget_no_net(pi, s, not name or name.startswith("the hotspot"))
        return
    if s.get("routerOnly"):
        return   # (its router has stopped by itself: the full looks watch for it to answer again)
    gw, answers, pinged = pi.gateway()
    if gw and answers and pinged:
        no_way_out(pi, s, name, gw)


def look(pi, s):
    s["full"] = pi.now()
    s["looks"] = s.get("looks", 0) + 1
    lines, s["cursor"] = pi.kernel(s.get("cursor"))
    trouble = [l for l in lines if (USB_TROUBLE if USB else TROUBLE).search(l)]
    here = pi.exists()
    if here:
        s["seen"] = True
    elif s.get("seen"):
        trouble.append(IF + " is gone")
    rx = pi.rx()
    moving = rx is not None and s.get("rx") is not None and rx != s["rx"]
    s["rx"] = rx
    name, why = pi.network()
    note_joins(pi, s)
    fb = fallback_on()
    if fb and not pi.tuned():
        v6_end(pi, s, fb, "Network tuning is gone (the network's IPv6 is its own again)")
    silent = False
    stuck = ""
    if name and not name.startswith("the hotspot"):
        gw, answers, pinged = pi.gateway()
        stuck = adapter_frozen(pi, s, name, gw, pinged, trouble) if USB else ""
        if stuck:
            forget_no_net(pi, s)
            why = ("nothing got through the adapter: taken off its USB port and put back" if stuck == "replugged" else
                   "nothing gets through the adapter, nor does anything else on its network answer")
        elif v6_on_network(pi, s, name, gw, pinged):
            forget_no_net(pi, s)   # (through over IPv6 while its router's IPv4 is out: nothing to reload)
        elif answers is False:
            forget_no_net(pi, s)
            other = pi.neighbour(gw)
            if other:
                # (wlan0 reaches its network: the router has stopped by itself, and reloading wlan0 wouldn't help)
                if s.get("routerOnly") != gw:
                    pi.say("Its router (%s) doesn't answer, but %s on its network does: the router has stopped, not "
                           "this Pi's Wi-Fi, which is left alone." % (gw, other))
                s["routerOnly"] = gw
            else:
                silent = True
                why = "its router (%s) doesn't answer, nor anything else on its network" % gw
        else:
            if answers and s.get("routerOnly"):
                pi.say("Its router (%s) answers again." % gw)
                s.pop("routerOnly", None)
            if gw and pinged and not fallback_on():
                no_way_out(pi, s, name, gw)   # (its router answers: does anything get through it?)
            else:
                forget_no_net(pi, s)
                if s.get("noNet"):
                    net_again(pi, s, name)   # (one that answers no pings)
    else:
        forget_no_net(pi, s, True)
        for k in FROZEN_KEYS:
            s.pop(k, None)
        if not name:
            v6_off_network(pi, s)
    on = bool(name) and (moving or not trouble) and not silent and not stuck
    s["last"] = {"at": pi.now(), "on": name if on else None, "trouble": len(trouble),
                 "why": "" if on else (why or "nothing received, with the chip in trouble")}
    if trouble:
        s["lastTrouble"] = trouble[-1][-160:]
        s["troubleLines"] = s.get("troubleLines", 0) + len(trouble)
    if stuck:
        return   # (adapter_frozen sees to it; after a replug, the next look sees how that went)
    if on:
        if s.get("reloaded") is not None:
            pi.say("Back on %s, %s after the Wi-Fi driver was reloaded." % (name, minutes(s.get("sinceReload", 0) + 1)))
        for k in ("bad", "troubled", "silent", "reloaded", "sinceReload", "afterTrouble", "waiting"):
            s.pop(k, None)
        return
    s["bad"] = s.get("bad", 0) + 1
    if s.get("reloaded") is None:
        s["troubled"] = (s.get("troubled", []) + [len(trouble)])[-BAD:]
        s["silent"] = (s.get("silent", []) + [1 if silent else 0])[-BAD:]
        if replugged_lately(pi):
            pass   # (given its five minutes first)
        elif s["bad"] >= BAD and sum(1 for n in s["troubled"] if n) >= TROUBLED and not (USB and not name):
            # (a travel router's adapter off a network: the hotspot's keeper's to see to, not this)
            pi.say("Off the network for %s (%s), the Wi-Fi chip in trouble (%d of its driver's lines, the last \"%s\"): reloading its driver."
                   % (minutes(s["bad"]), why or "nothing received", sum(s["troubled"]), s.get("lastTrouble")))
            reload(pi, s)
        elif s["bad"] >= BAD and len(s["silent"]) >= BAD and all(s["silent"]):
            pi.say("On %s, but nothing gets through for %s (%s): reloading the Wi-Fi driver." % (name, minutes(s["bad"]), why))
            reload(pi, s)
        return
    s["sinceReload"] = s.get("sinceReload", 0) + 1
    s["afterTrouble"] = s.get("afterTrouble", 0) + (1 if trouble else 0)
    if s["sinceReload"] < AFTER:
        return
    if s["afterTrouble"] < TROUBLED and here:
        # (the chip seems all right now: whatever keeps wlan0 off a network, it isn't the chip)
        pi.say("Still off the network %s after the Wi-Fi driver was reloaded (%s), but the chip seems all right now: not restarting."
               % (minutes(s["sinceReload"]), why))
        for k in ("bad", "troubled", "silent", "reloaded", "sinceReload", "afterTrouble", "waiting"):
            s.pop(k, None)
        return
    restart_or_wait(pi, s)


def reload_now(pi, s):
    if pi.exists():
        s["seen"] = True
    pi.say("Reloading the Wi-Fi driver now, as asked (a test).")
    if USB:
        pi.mark_replugged()
    ok, how = pi.reload()
    _, s["cursor"] = pi.kernel(s.get("cursor"))
    if not ok:
        pi.say("Reloading the Wi-Fi driver didn't work: %s." % how)
        return 1
    pi.say("The Wi-Fi driver is reloaded: %s." % how)
    t0 = pi.now()
    while pi.now() - t0 < 120:
        name, _ = pi.network()
        if name:
            pi.say("Back on %s %d s after the reload." % (name, pi.now() - t0))
            return 0
        pi.wait(2)
    pi.say("Not back on a network 2 minutes after the reload.")
    return 1


def status(pi, s):
    last = s.get("last") or {}
    print("Looking after: %s" % (IF + (" (a travel router's USB Wi-Fi adapter, %s)" % (DRIVER or "?") if USB else "")))
    print("Looks this start: %d%s" % (s.get("looks", 0), ", the last at " + time.strftime("%H:%M:%S", time.localtime(last["at"])) if last else ""))
    if last:
        print("Then: " + ("on " + last["on"] if last.get("on") else "off a network (%s)" % last.get("why")))
    print("Off a network: %d looks in a row" % s.get("bad", 0))
    print("Driver reloads this start: %d%s" % (s.get("reloads", 0), " (the last %s ago)" % minutes(int((pi.now() - s["reloaded"]) // 60)) if s.get("reloaded") else ""))
    print("The chip's trouble lines this start: %d%s" % (s.get("troubleLines", 0), " (the last: %s)" % s["lastTrouble"] if s.get("lastTrouble") else ""))
    t = restarts(pi)
    print("Restarts for it in the last day: %d" % len(t) + "".join(" " + time.strftime("%m-%d %H:%M", time.localtime(x)) for x in t))
    if s.get("waiting"):
        print("Waiting to restart: " + s["waiting"])
    fb = fallback_on()
    print("IPv6 fallback: " + ("on for %s since %s (its router's IPv4 out)" % (fb[2], time.strftime("%m-%d %H:%M", time.localtime(fb[1])))
                               if fb else "off"))
    if s.get("frozen"):
        print("Nothing through the adapter, nor anything on its network answering: %d look%s in a row"
              % (s["frozen"], "" if s["frozen"] == 1 else "s"))
    n = s.get("noNet")
    if n:
        print("Nothing through its router to the internet for %s (since %s): the network joined again %d time%s"
              % (how_long(pi.now() - n.get("since", pi.now())), time.strftime("%m-%d %H:%M", time.localtime(n.get("since", 0))),
                 n.get("rejoins", 0), "" if n.get("rejoins") == 1 else "s"))


def main():
    global IF, USB, DRIVER
    what = sys.argv[1] if len(sys.argv) > 1 else "look"
    pi = Fake(os.environ["WIFI_WATCHDOG_FAKE"]) if os.environ.get("WIFI_WATCHDOG_FAKE") else Pi()
    if isinstance(pi, Fake):
        IF, USB, DRIVER = pi.w.get("uplink", "wlan0"), pi.w.get("usb"), pi.w.get("driver", "brcmfmac")
    else:
        IF, USB, DRIVER = uplink()
    if what == "status":
        status(pi, load())
        return 0
    if what not in ("look", "reload-now"):
        print(__doc__ or "hand-tracker-wifi-watchdog [status|reload-now]")
        return 2
    os.makedirs(RUN, mode=0o755, exist_ok=True)
    with open(os.path.join(RUN, "lock"), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | (fcntl.LOCK_NB if what == "look" else 0))
        except BlockingIOError:
            return 0   # (a reload is going on: the next look)
        s = load()
        if s.get("if", "wlan0") != IF:
            for k in ("bad", "troubled", "silent", "reloaded", "sinceReload", "afterTrouble", "waiting", "noNet",
                      "routerOnly", "v4out", "v6own", "seen", "rx", "reloadFailed") + FROZEN_KEYS:
                s.pop(k, None)
            pi.say("Looking after %s now (%s)." % (IF, "a travel router's USB Wi-Fi adapter, the way out" if USB
                                                   else "the hotspot's keeper has no adapter as the way out"))
            s["if"] = IF
        if s.get("restarting"):
            if pi.now() - s["restarting"] < 900:
                return 0   # (the Pi is being restarted)
            pi.say("The Pi wasn't restarted (asked %s ago): looking again." % minutes(int((pi.now() - s["restarting"]) // 60)))
            s.pop("restarting")
        if what == "reload-now":
            code = reload_now(pi, s)
        elif pi.now() - s.get("full", 0) >= LOOK - 5:
            code = look(pi, s) or 0
        else:
            code = quick(pi, s) or 0
        save(s)
        return code


if __name__ == "__main__":
    sys.exit(main())
PY
if ! python3 -I -c 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")' "$CHECK.new"; then
  rm -f "$CHECK.new"
  echo "This copy of wifi-watchdog.sh is damaged: nothing is changed." >&2
  exit 1
fi
chmod 755 "$CHECK.new"
mv -f "$CHECK.new" "$CHECK"

cat > "$UNIT.service" <<EOF
[Unit]
Description=Hand Tracker: the Wi-Fi chip's driver reloaded when the chip locks up (the Pi restarted if that doesn't help)
After=NetworkManager.service

[Service]
Type=oneshot
ExecStart=$CHECK
TimeoutStartSec=5min
# (its own start and finish every 15 s left out of the journal: what it does is said at notice)
LogLevelMax=notice
EOF

cat > "$UNIT.timer" <<EOF
[Unit]
Description=Hand Tracker: look at the Wi-Fi every 15 s

[Timer]
OnBootSec=3min
OnUnitActiveSec=15s
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now hand-tracker-wifi-watchdog.timer
systemctl restart hand-tracker-wifi-watchdog.timer   # (a timer already going keeps its old times until then)
echo "Set up: the Wi-Fi is looked at every 15 s (journalctl -t hand-tracker-wifi-watchdog for what it does)."

if [ "${1:-}" = "--test" ]; then
  systemd-run --quiet --unit="hand-tracker-wifi-watchdog-test-$(date +%s)" --on-active=20s --timer-property=AccuracySec=1s "$CHECK" reload-now
  echo "In 20 seconds the Wi-Fi driver is reloaded once, as a test: this Pi drops off the Wi-Fi for about half a minute,"
  echo "then joins again. To see how it went: journalctl -t hand-tracker-wifi-watchdog"
fi
