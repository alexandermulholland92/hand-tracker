"""
wifi.py - Cluster module: this device's Wi-Fi: the network it's on, and the network of its own (pi/hotspot-setup.sh's
hotspot, "HandTracker-<its name>") with its band, 2.4 or 5 GHz, chosen here (the user, 2026-12-21, of pi as a travel
router with a USB Wi-Fi adapter, PiFi's: "a choice between both", "In the Cluster app").

On a travel router (pi/hotspot-setup.sh --travel) the USB Wi-Fi adapter is on the house's network and the device's own
Wi-Fi is its own network beside it all the time, sharing the house's: both shown, and how many devices are on its own.
Elsewhere the device's Wi-Fi is one or the other (on a network, or its own network when it's on none it knows).

The band: 5 GHz (channel 36) or 2.4 GHz (channel 6), kept in the hotspot's own settings, so it stays the same after a
restart and the hotspot's keeper uses it. Each device's own: the switch here starts as its hotspot has it (a Pi set
up before keeps its 2.4 GHz, a travel router starts on 5 GHz), and only a change made here changes the hotspot. While
the own network is on, it's taken up again on its new band (the phones and computers on it are off it for a few
seconds and join it again by themselves); if it doesn't start on the new band, it's put back on the old one. The root
helper changes it (wifi-band).

  status: {"summary", "uplink": {"iface", "ssid", "mhz", "dbm", "adapter"} | None,
           "own": {"ssid", "band", "channel", "on", "devices"} | None, "warnings"?}
"""

import json
import os
import re
import shutil
import threading
import time

TITLE = "Wi-Fi"
ORDER = 15
ON = True
EVERY = 30
PLATFORMS = ("linux",)  # (NetworkManager's: a Raspberry Pi's)

HOTSPOT = "Hand Tracker hotspot"   # (pi/hotspot-setup.sh's connection)
OWN_IF = "wlan0"                   # (the device's own Wi-Fi: its hotspot's)
UPLINK = "/run/hand-tracker-hotspot.travel"   # (the hotspot's keeper: a travel router's adapter while it's the way out)
TRAVEL = "/etc/hand-tracker/travel-router"
BANDS = [["a", "5 GHz"], ["bg", "2.4 GHz"]]
CHANNEL = {"a": 36, "bg": 6}
SETTINGS = [{"key": "band", "title": "Own network's band", "default": "bg", "choices": BANDS}]

_lock = threading.Lock()
_now = {"reading": None, "doing": None}


def iw():
    return shutil.which("iw") or ("/usr/sbin/iw" if os.path.exists("/usr/sbin/iw") else "iw")


def parse_fields(text):
    """`nmcli -e no -t -f a.b,c.d connection show X` -> {"a.b": value, ...} (a setting the connection hasn't is left out)."""
    out = {}
    for line in (text or "").splitlines():
        key, sep, value = line.partition(":")
        if sep:
            out[key] = value
    return out


def parse_link(text):
    """`iw dev X link` -> {"ssid", "mhz", "dbm"} of the network it's on, or None."""
    if not text or "Connected to" not in text:
        return None
    ssid = re.search(r"^\s*SSID: (.*)$", text, re.M)
    mhz = re.search(r"^\s*freq: (\d+)", text, re.M)
    dbm = re.search(r"^\s*signal: (-?\d+)", text, re.M)
    return {"ssid": ssid.group(1) if ssid else None, "mhz": int(mhz.group(1)) if mhz else None,
            "dbm": int(dbm.group(1)) if dbm else None}


def read_now(node):
    """What the device's Wi-Fi is doing now: {"uplink", "own", "travel"}."""
    if node.simulate:
        # (the checks: what nmcli and iw would say, standing in)
        path = os.environ.get("HT_CLUSTER_SIM_WIFI")
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (TypeError, OSError, ValueError):
            return {"uplink": None, "own": None, "travel": False}
    out = {"uplink": None, "own": None, "travel": os.path.exists(TRAVEL)}
    code, said, _ = node.run(["nmcli", "-e", "no", "-t", "-f", "802-11-wireless.ssid,802-11-wireless.band,802-11-wireless.channel",
                              "connection", "show", HOTSPOT], 15)
    got = parse_fields(said) if code == 0 else {}
    if got.get("802-11-wireless.ssid"):
        code, act, _ = node.run(["nmcli", "-t", "-f", "NAME,DEVICE", "connection", "show", "--active"], 15)
        on = code == 0 and any(l.rsplit(":", 1)[0] == HOTSPOT for l in act.splitlines())
        devices = None
        if on:
            code, st, _ = node.run([iw(), "dev", OWN_IF, "station", "dump"], 10)
            devices = st.count("Station ") if code == 0 else None
        band = got.get("802-11-wireless.band", "").strip()
        ch = got.get("802-11-wireless.channel", "").strip()
        out["own"] = {"ssid": got["802-11-wireless.ssid"], "band": band if band in CHANNEL else "bg",
                      "channel": int(ch) if ch.isdigit() and ch != "0" else None, "on": on, "devices": devices}
    adapter = (node.read(UPLINK, "") or "").split("\n")[0].strip()
    iface = adapter if re.fullmatch(r"wl[\w.-]{1,13}", adapter) else OWN_IF
    code, link, _ = node.run([iw(), "dev", iface, "link"], 10)
    up = parse_link(link) if code == 0 else None
    if up:
        up.update(iface=iface, adapter=iface != OWN_IF)
        out["uplink"] = up
    return out


def band_words(band, channel=None):
    return "%s GHz%s" % ("5" if band == "a" else "2.4", ", channel %d" % channel if channel else "")


def tick(node):
    with _lock:
        now = read_now(node)
        _now["reading"] = now
        own = now.get("own")
        if not own:
            return
        mem = node.memory("wifi")
        want = node.setting("wifi", "band")
        has = own["band"]
        if mem.get("applied") is None or (want == mem.get("applied") and want != has):
            # (as the hotspot has it: first here, or changed by something else since, as pi/hotspot-setup.sh does)
            mem["applied"] = has
            mem.save()
            if want != has:
                node.change({"module": "wifi", "key": "band", "value": has})
            return
        if want == has or want not in CHANNEL:
            if mem.get("applied") != has:
                mem["applied"] = has
                mem.save()
            return
        # Changed here: the hotspot moved to that band.
        _now["doing"] = "Moving %s to %s…" % (own["ssid"], band_words(want))
        try:
            answer = node.root("wifi-band", want, timeout=180)
        finally:
            _now["doing"] = None
        if answer.get("ok"):
            mem["applied"] = want
            mem.save()
            node.event("wifi", "%s is on %s now%s." % (own["ssid"], band_words(want, CHANNEL[want]),
                                                        " (its devices join it again by themselves)" if own.get("on") else ""))
        else:
            mem["applied"] = has
            mem.save()
            node.change({"module": "wifi", "key": "band", "value": has})
            node.event("wifi", "%s couldn't move to %s: %s" % (own["ssid"], band_words(want), answer.get("error") or "it didn't"), bad=True)
        _now["reading"] = read_now(node)


def status(node):
    now = _now["reading"] or {}
    up, own = now.get("uplink"), now.get("own")
    parts, warn = [], []
    if up:
        where = "%s%s" % (up.get("ssid") or "a network", " on the USB adapter" if up.get("adapter") else "")
        bits = [band_words("a" if (up.get("mhz") or 0) >= 4900 else "bg")] if up.get("mhz") else []
        if up.get("dbm") is not None:
            bits.append("%d dBm" % up["dbm"])
        parts.append("On %s%s" % (where, " (%s)" % ", ".join(bits) if bits else ""))
    elif own and own.get("on"):
        parts.append("On no network")
    if own:
        state = "on" if own.get("on") else "off"
        if own.get("on") and own.get("devices") is not None:
            state += ", %d device%s on it" % (own["devices"], "" if own["devices"] == 1 else "s")
        parts.append("Own network %s: %s (%s)" % (own["ssid"], state, band_words(own["band"], own.get("channel"))))
        if now.get("travel") and not (up and up.get("adapter")):
            warn.append("The USB Wi-Fi adapter isn't on a network: the device's own Wi-Fi is on one itself meanwhile, or its own network")
    elif not up:
        parts.append("No Wi-Fi network")
    if not own:
        parts.append("no network of its own (pi/hotspot-setup.sh sets one up)")
    out = {"summary": " · ".join(parts), "uplink": up, "own": own}
    if _now["doing"]:
        out["summary"] += " · " + _now["doing"]
    if warn:
        out["warnings"] = warn
    return out
