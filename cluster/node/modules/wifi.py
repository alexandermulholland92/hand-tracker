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

Transmission's turtle while a device is on the own network (the user, 2026-12-22: "Can you have it so that when someone
joins pis hotspot it turns on turtle mode for transmission?" -> "Turn off again (Recommended)" when the last one leaves;
which devices: "make a toggle to ignore a device"). On the device that keeps the cluster's Transmission: its turtle goes
on within seconds of a device joining, and off a minute after the last one has left (a phone asleep drops off and comes
back), if it was this that turned it on: one turned on by hand, or by the Jellyfin turtle, stays, and once that one's
off it's turned on here while someone's still there. Turned off by hand while they're there: left off till they've all
left. An ignored device doesn't count; it's kept by a short code made from its address, with the name it gave.

  status: {"summary", "uplink": {"iface", "ssid", "mhz", "dbm", "adapter"} | None,
           "own": {"ssid", "band", "channel", "on", "devices"} | None, "warnings"?,
           "onIt"?: [{"id", "name", "s" (seconds on it), "ignored", "away"?}], "turtle"?: "ours" | "theirs" | "manual" | None}
"""

import hashlib
import json
import os
import re
import shutil
import threading
import time

TITLE = "Wi-Fi"
ORDER = 15
ON = True
EVERY = 5      # (who's on its own network, for Transmission's turtle)
FULL_S = 30    # (the rest: its networks and the band)
LEFT_S = 60    # (the turtle goes off this long after the last device has left)
PLATFORMS = ("linux",)  # (NetworkManager's: a Raspberry Pi's)

HOTSPOT = "Hand Tracker hotspot"   # (pi/hotspot-setup.sh's connection)
OWN_IF = "wlan0"                   # (the device's own Wi-Fi: its hotspot's)
UPLINK = "/run/hand-tracker-hotspot.travel"   # (the hotspot's keeper: a travel router's adapter while it's the way out)
TRAVEL = "/etc/hand-tracker/travel-router"
BANDS = [["a", "5 GHz"], ["bg", "2.4 GHz"]]
CHANNEL = {"a": 36, "bg": 6}
SETTINGS = [{"key": "band", "title": "Own network's band", "default": "bg", "choices": BANDS},
            {"key": "turtle", "title": "Transmission's turtle while a device is on its own network", "default": True}]

_lock = threading.Lock()
_now = {"reading": None, "at": 0, "doing": None}
_turtle = {"last": 0, "on": 0}   # (when a device that counts was last on it, and when the turtle was last seen on meanwhile)
_names = {}                      # (a device's address -> [the name it gave or None, times asked])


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


def parse_stations(text):
    """`iw dev X station dump` -> [{"mac", "s": seconds it's been on}]; not one still at the door (a wrong password)."""
    out = []
    for part in re.split(r"^Station ", text or "", flags=re.M)[1:]:
        mac = re.match(r"[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}", part)
        if not mac or re.search(r"^\s*authorized:\s*no\b", part, re.M):
            continue
        s = re.search(r"^\s*connected time:\s*(\d+)", part, re.M)
        out.append({"mac": mac.group(0).lower(), "s": int(s.group(1)) if s else None})
    return out


def who_is_on(node):
    """The devices on its own network now, or None (couldn't be read)."""
    code, said, _ = node.run([iw(), "dev", OWN_IF, "station", "dump"], 10)
    return parse_stations(said) if code == 0 else None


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
        stations = who_is_on(node) if on else None
        band = got.get("802-11-wireless.band", "").strip()
        ch = got.get("802-11-wireless.channel", "").strip()
        out["own"] = {"ssid": got["802-11-wireless.ssid"], "band": band if band in CHANNEL else "bg",
                      "channel": int(ch) if ch.isdigit() and ch != "0" else None, "on": on, "devices": None if stations is None else len(stations), "stations": stations}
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
        r = _now["reading"]
        own = (r or {}).get("own")
        moved = own and node.memory("wifi").get("applied") not in (None, node.setting("wifi", "band"))
        if r is None or node.simulate or moved or time.time() - _now["at"] >= FULL_S:
            look(node)
        elif own and own.get("on"):  # (between those, only who's on it)
            stations = who_is_on(node)
            own.update(stations=stations, devices=None if stations is None else len(stations))
        turtle(node)


def off(node):
    """The module turned off: a turtle turned on here goes off with it."""
    if node.memory("wifi").get("turtle"):
        with _lock:
            turtle(node, going=True)


def look(node):
    """Its networks read, and its own network moved to the band chosen here."""
    now = read_now(node)
    _now.update(reading=now, at=time.time())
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


# ----- Transmission's turtle while a device is on its own network -----
def apps_mod(node):
    m = (getattr(node, "modules", None) or {}).get("apps")
    return m.mod if m else None


def follows(node):
    """Whether Transmission's turtle goes by who's on this device's own network: its switch on, and the cluster's
    Transmission kept here."""
    A = apps_mod(node)
    return bool(A and node.setting("wifi", "turtle") and A.is_home(node))


def code_of(mac):
    """A device's short code: what the page and the list of ignored ones know it by (its address stays here)."""
    return hashlib.sha256(mac.lower().encode()).hexdigest()[:12]


def labels(stations):
    """{a device's address: what to call it}: the name it gave, else the end of its address; both where two of them gave
    the same one (every iPhone says "iPhone")."""
    names = {s["mac"]: s.get("name") or _names.get(s["mac"], [None])[0] for s in stations or []}
    gave = list(names.values())
    return {m: ("%s …%s" % (n or "Device", m[-5:]) if not n or gave.count(n) > 1 else n) for m, n in names.items()}


def name_them(node, stations):
    """The names the devices on it gave as they joined (its DHCP leases, which the root helper reads): asked for as one
    joins, a few times at most (its lease comes a moment after it)."""
    new = [s["mac"] for s in stations if not s.get("name") and not _names.get(s["mac"], [None, 0])[0] and _names.get(s["mac"], [None, 0])[1] < 4]
    if not new:
        return
    answer = node.root("hotspot-names", timeout=20)
    names = answer.get("names") if isinstance(answer.get("names"), dict) else {}
    for mac in new:
        _names[mac] = [str(names.get(mac) or "")[:40] or None, _names.get(mac, [None, 0])[1] + 1]


def turtle(node, going=False):
    """Transmission's turtle turned on while a device is on its own network, and off again once the last one's left (see
    the top). mem["turtle"]: "ours" (turned on here), "theirs" (on already as one joined), "manual" (turned off by hand
    since), or none; kept through this service's restarts, so it's turned off after one too."""
    mem, A, now = node.memory("wifi"), apps_mod(node), time.time()
    own = (_now["reading"] or {}).get("own") or {}
    if own.get("on") and own.get("stations") is None and not going:
        return  # (who's on it couldn't be read: left as it is)
    stations = own.get("stations") or [] if own.get("on") else []
    follow = not going and follows(node)
    if follow and stations:
        name_them(node, stations)
    ignored = mem.get("ignored") or {}
    counted = [s for s in stations if code_of(s["mac"]) not in ignored] if follow else []
    if counted:
        _turtle["last"] = now
    state = mem.get("turtle")
    if not A or not (counted or state):
        return
    is_on = A.turtle_on(node)
    if is_on is None:
        return  # (Transmission isn't answering: at the next look)
    ssid, new = own.get("ssid") or "its own network", state
    try:
        if counted:
            if is_on:
                new = state or "theirs"
            elif state != "manual":
                hand = A.turtle_by_hand()
                if state and hand["on"] is False and hand["at"] >= _turtle["on"]:
                    new = "manual"
                elif state == "ours" and _turtle["on"] and A.tr_seconds(node) >= now - _turtle["on"]:
                    new = "manual"  # (Transmission has been running all along: turned off in its own window or page)
                else:
                    A.set_turtle(node, True)
                    new = is_on = "ours"
                    called = labels(stations)
                    names = [called[s["mac"]] for s in counted]
                    node.event("wifi", "Transmission's turtle on: %s%s on %s." % (", ".join(names[:3]), " and %d more" % (len(names) - 3) if len(names) > 3 else "", ssid))
            if is_on:
                _turtle["on"] = now
        elif follow and now - _turtle["last"] < LEFT_S:
            return  # (a phone asleep comes back within moments: neither off for it, nor on again where it was turned off by hand)
        else:
            if state == "ours" and is_on:
                A.set_turtle(node, False)
                node.event("wifi", "Transmission's turtle off: %s." % ("its switch is off" if not follow else "who's on %s is ignored" % ssid if stations else "nobody's on %s now" % ssid))
            new = None
    except (RuntimeError, OSError, ValueError):
        return
    if new != state:
        mem["turtle"] = new
        mem.save()


def turtle_why(node):
    """Why its Transmission's turtle is on, when it's for who's on its own network (downloads.py says why copying waits)."""
    own = (_now["reading"] or {}).get("own") or {}
    return "a device is on %s" % (own.get("ssid") or "its own network") if node.memory("wifi").get("turtle") == "ours" else None


def act_ignore(node, args):
    """A device on its own network ignored from now on (it doesn't turn Transmission's turtle on), or counted again."""
    mem, did, on = node.memory("wifi"), str(args.get("id") or ""), bool(args.get("on"))
    ignored = dict(mem.get("ignored") or {})
    own = (_now["reading"] or {}).get("own") or {}
    name = next((n for m, n in labels(own.get("stations")).items() if code_of(m) == did), None) or ignored.get(did)
    if not name:
        return {"ok": False, "error": "That device isn't on its network any more."}
    if on:
        ignored[did] = name
        _turtle["last"] = 0  # (off at once, not a minute later: it hasn't left, it's ignored)
    else:
        ignored.pop(did, None)
    mem["ignored"] = ignored
    mem.save()
    return {"ok": True, "message": "%s is ignored: it doesn't turn Transmission's turtle on." % name if on else
                                   "%s counts again: Transmission's turtle is on while it's here." % name}


ACTIONS = {"ignore": {"run": act_ignore, "hidden": True}}


def people(node, own):
    """Who's on its own network, for the page, then the ignored ones that aren't just now."""
    ignored = node.memory("wifi").get("ignored") or {}
    stations = own.get("stations") or [] if own.get("on") else []
    called = labels(stations)
    here = [{"id": code_of(s["mac"]), "name": called[s["mac"]], "s": s.get("s"), "ignored": code_of(s["mac"]) in ignored} for s in stations]
    ids = {p["id"] for p in here}
    return here + [{"id": k, "name": v, "ignored": True, "away": True} for k, v in sorted(ignored.items(), key=lambda x: x[1].lower()) if k not in ids]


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
    out = {"summary": " · ".join(parts), "uplink": up, "own": {k: v for k, v in own.items() if k != "stations"} if own else None}
    if own and follows(node):
        out.update(onIt=people(node, own), turtle=node.memory("wifi").get("turtle"))
    if _now["doing"]:
        out["summary"] += " · " + _now["doing"]
    if warn:
        out["warnings"] = warn
    return out
