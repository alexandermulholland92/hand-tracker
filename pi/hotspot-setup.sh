#!/bin/bash
# hotspot-setup.sh — gives a Raspberry Pi running Hand Tracker a Wi-Fi hotspot of its own, so a
# phone can reach it (and Remote recording) wherever it is: whenever the Pi isn't on a Wi-Fi
# network it knows, it's the hotspot. Run it once on the Pi:
#     sudo bash hotspot-setup.sh              # set up (again: change the password)
#     sudo bash hotspot-setup.sh --update     # this version of it, keeping its name, password and band
#     sudo bash hotspot-setup.sh --travel     # that, and a travel router from now on (below)
#     sudo bash hotspot-setup.sh --no-travel  # that, and not a travel router any more
#     sudo bash hotspot-setup.sh --remove     # take it all away
#
# The hotspot is "HandTracker-<this Pi's name>", WPA2, with a password you choose (or a random
# one, shown once); the Pi is 10.42.0.1 on it, so Remote recording is http://10.42.0.1:47821
# (phones on the hotspot need no code: the hotspot's password is what keeps others out). It
# shares the Pi's wired internet, when the Pi has some (through Docker's firewall too, where
# Docker is: it drops what the Pi passes on otherwise).
#
# The Pi's Wi-Fi is one or the other: on a network, or the hotspot. (Its chip can't be both at
# once: on a second interface beside a network, the hotspot shows up but no phone can join it.)
# The hotspot comes on once the Pi has been without a network for about half a minute (at boot,
# or out of range) and none it knows can be joined (a network it knows still in range, which it
# dropped off, is joined again first, tried for three minutes; one the router moved it off, by
# steering it to its other band with a move that failed, is joined again at once), on 2.4 GHz
# channel 6 (the Cluster app's Wi-Fi switches it to 5 GHz: channel 36). While no phone is on it,
# every three minutes the Pi
# looks for a network it knows, and joins it if one is in range (the hotspot goes off); while a
# phone is on it, it stays. A phone on the hotspot can have the Pi join a network (Remote
# recording's Wi-Fi), and then reaches it there, or over Tailscale.
#
# A travel router (--travel; the user, 2026-12-21, of pi with a USB Wi-Fi adapter, PiFi's: "1 and
# 2"): a USB Wi-Fi adapter joins the networks, and the Pi's own Wi-Fi is the hotspot beside it all
# the time, sharing the adapter's network with the phones and computers on it (on 5 GHz at first,
# channel 36: "a choice between both", "In the Cluster app"). The adapter is named by its own
# address from its next start (wlx and its MAC: it can't take the name wlan0, whatever comes up
# first), and joins the networks the Pi knows: each gets a copy of its own for the adapter (one
# already given to it by name is used as it is), kept to 5 GHz where the adapter sees it there
# (2.4 GHz left to Bluetooth: the user's choice for the house's network, "5 GHz"; the house's network
# kept so on the adapter even when it's saved again from the desktop's Wi-Fi menu). While the adapter
# is off a network for three minutes, the Pi's own Wi-Fi joins one itself, as without it, and the
# hotspot is back once the adapter is on one again.
set -euo pipefail

IF=wlan0                      # the Pi's Wi-Fi: the hotspot when it isn't on a network
CON="Hand Tracker hotspot"    # its NetworkManager connection
BIN=/usr/local/sbin/hand-tracker-hotspot
UNIT=/etc/systemd/system/hand-tracker-hotspot
DISPATCH=/etc/NetworkManager/dispatcher.d/90-hand-tracker-hotspot
TRAVEL=/etc/hand-tracker/travel-router                     # a travel router (--travel)
FIVE=/etc/hand-tracker/travel-5ghz                         # its house's network(s), kept to 5 GHz on the adapter
LINK=/etc/systemd/network/72-hand-tracker-wifi-adapter.link   # a USB Wi-Fi adapter named by its address
FORWARD=/usr/local/sbin/hand-tracker-forward               # the shared networks through Docker's firewall
DOCKER_DROPIN=/etc/systemd/system/docker.service.d/hand-tracker-forward.conf
OLD_IF=htap0                         # an earlier version's hotspot interface (beside wlan0)
OLD_KEEP=/var/lib/hand-tracker-hotspot   # and the networks it kept to 2.4 GHz for it

if [ "$(id -u)" != 0 ]; then
  echo "Run it with sudo: sudo bash $0" >&2
  exit 1
fi

# What an earlier version left: its hotspot interface, and the networks it kept to their 2.4 GHz
# side (they can use either band again).
undo_earlier() {
  iw dev "$OLD_IF" del 2>/dev/null || true
  if [ -f "$OLD_KEEP/pinned" ]; then
    while read -r uuid; do nmcli connection modify "$uuid" 802-11-wireless.band "" 2>/dev/null || true; done < "$OLD_KEEP/pinned"
  fi
  rm -rf "$OLD_KEEP"
}

if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now hand-tracker-hotspot.timer hand-tracker-hotspot.service 2>/dev/null || true
  nmcli connection delete "$CON" 2>/dev/null || true
  undo_earlier
  rm -f "$BIN" "$UNIT.service" "$UNIT.timer" "$DISPATCH" "$TRAVEL" "$FIVE" "$LINK" "$FORWARD" "$DOCKER_DROPIN" /run/hand-tracker-hotspot.travel
  rmdir /etc/hand-tracker /etc/systemd/system/docker.service.d 2>/dev/null || true
  systemctl daemon-reload
  echo "The hotspot is gone (a USB Wi-Fi adapter keeps its name until it's next plugged in or the Pi restarts)."
  exit 0
fi

for tool in nmcli iw; do
  command -v "$tool" >/dev/null || { echo "This needs $tool (NetworkManager's Wi-Fi), which isn't here." >&2; exit 1; }
done

MODE=""
case "${1:-}" in
  --update|--travel|--no-travel)
    nmcli connection show "$CON" >/dev/null 2>&1 || { echo "There's no hotspot here to update: sudo bash $0 sets one up." >&2; exit 1; }
    UPDATE=1
    MODE=${1#--}
    SSID=$(nmcli -g 802-11-wireless.ssid connection show "$CON")
    ;;
  "")
    SSID="HandTracker-$(hostname)"
    echo "Hotspot: $SSID"
    read -r -s -p "Its password (8 to 63 characters; just Enter for a random one): " PW
    echo
    if [ -z "$PW" ]; then
      PW=$(tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789' </dev/urandom | head -c 12 || true)
      SHOW_PW=1
    fi
    if [ "${#PW}" -lt 8 ] || [ "${#PW}" -gt 63 ]; then
      echo "A Wi-Fi password is 8 to 63 characters." >&2
      exit 1
    fi
    ;;
  *)
    echo "sudo bash $0 [--update | --travel | --no-travel | --remove]" >&2
    exit 2
    ;;
esac

# The script that turns the hotspot on and off.
cat > "$BIN" <<'SCRIPT'
#!/bin/bash
# hand-tracker-hotspot — the Hand Tracker hotspot on wlan0 whenever wlan0 isn't on a network
# (from hotspot-setup.sh). Run at boot, every 30 seconds ("check"), and when wlan0 joins or
# leaves a network.
#   hand-tracker-hotspot         the hotspot on, once wlan0 has been without a network for a while
#                                and no network it knows (in range) can be joined
#   hand-tracker-hotspot now     the hotspot on now, if wlan0 isn't on a network
#   hand-tracker-hotspot check   that, and with no phone on the hotspot, every three minutes, a
#                                network the Pi knows joined if one is in range
# In hotspot mode (remote recording's device settings) the hotspot stays on, whatever's in range.
# As a travel router (hotspot-setup.sh --travel), a USB Wi-Fi adapter is the way out and wlan0 the
# hotspot beside it, sharing the adapter's network: the hotspot comes on once the adapter is on a
# network (wlan0 leaves one of its own then), and stays. While the adapter is off one, the
# networks it knows are tried on it, from half a minute on, each minute; after three minutes wlan0
# joins one itself as above (its hotspot off then, phones on it or not, unless in hotspot mode),
# the adapter tried every three minutes meanwhile, and the hotspot back once it's on one. Its
# driver is reloaded when the hotspot doesn't start three times in a row (at most every half hour:
# the Wi-Fi recovery watches the adapter then, not wlan0).
IF=wlan0
CON="Hand Tracker hotspot"
SINCE=/run/hand-tracker-hotspot.since     # when wlan0 was first seen without a network
LOOKED=/run/hand-tracker-hotspot.looked   # when the hotspot last looked for a known network
TRAVEL=/etc/hand-tracker/travel-router    # a travel router (hotspot-setup.sh --travel)
UPLINK=/run/hand-tracker-hotspot.travel   # the adapter's name while it's the way out and wlan0 the
                                          # hotspot (the Wi-Fi recovery, Hand Tracker and the Cluster read it)
A_SINCE=/run/hand-tracker-hotspot.adapter-since    # when the adapter was first seen off a network
A_LOOKED=/run/hand-tracker-hotspot.adapter-looked  # when the networks it knows were last tried on it
FAILS=/run/hand-tracker-hotspot.fails     # the hotspot not starting, times in a row
RELOADED=/run/hand-tracker-hotspot.reloaded        # when wlan0's driver was last reloaded for that
REPLUGGED=/run/hand-tracker-hotspot.replugged      # when the adapter was last taken off USB and put back
FIVE=/etc/hand-tracker/travel-5ghz                 # the house's network(s), kept to 5 GHz on the adapter
FIVE_TRIED=/run/hand-tracker-hotspot.five-tried    # when the adapter last looked for its house's network on 5 GHz
FIVE_OFF=/run/hand-tracker-hotspot.five-off        # when it last couldn't join it there (5 GHz let be for an hour)
log() { logger -t hand-tracker-hotspot "$*"; }
exec 9>/run/hand-tracker-hotspot.lock
flock 9
now=$(date +%s)

active() { nmcli -t -f NAME connection show --active | grep -qxF "$CON"; }
on_network() { iw dev "$IF" link 2>/dev/null | grep -q freq:; }
state() { nmcli -g GENERAL.STATE device show "$1" 2>/dev/null | cut -d' ' -f1; }
hotspot_mode() { compgen -G "/run/user/*/hand-tracker-hotspot-mode" >/dev/null; }
age() { echo $(( now - $(stat -c %Y "$1" 2>/dev/null || echo 0) )); }
hotspot_on() { # why
  local err
  touch "$LOOKED"
  if err=$(nmcli --wait 20 connection up "$CON" ifname "$IF" 2>&1 >/dev/null); then
    rm -f "$FAILS"
    log "$1: the hotspot is on"
    return 0
  fi
  echo $(( $(cat "$FAILS" 2>/dev/null || echo 0) + 1 )) > "$FAILS"
  log "$1, but the hotspot didn't start${err:+ (${err##*$'\n'})}"
  return 1
}
known() { nmcli -t -e no -f NAME,TYPE connection show | sed -n 's/:802-11-wireless$//p' | grep -vxF "$CON"; }

# Whether a saved network can be joined on that Wi-Fi: one kept to it (its interface name), or to
# names like it (a travel router's adapter's copies: "wlx*"), or to none.
usable_on() { # network, Wi-Fi
  local i m p
  i=$(nmcli -g connection.interface-name connection show "$1" 2>/dev/null)
  if [ -n "$i" ]; then [ "$i" = "$2" ]; return; fi
  m=$(nmcli -g match.interface-name connection show "$1" 2>/dev/null)
  [ -n "$m" ] || return 0
  set -f
  for p in ${m//,/ }; do
    # shellcheck disable=SC2254
    case "$2" in $p) set +f; return 0 ;; esac
  done
  set +f
  return 1
}

# A network this Pi knows, if one's in range, joined on wlan0 (the hotspot is off by now), or on the
# adapter. IN_RANGE=1 once one was seen in range, joined or not. One still joining when nmcli stops
# waiting (its address slow to come: pi, 2026-12-14 15:01, 27 s) is left to finish, as joined: not
# knocked off it for another network or the hotspot.
IN_RANGE=0
join_known() { # [Wi-Fi: wlan0 when not said]
  local dev=${1:-$IF} seen n ssid
  nmcli device wifi rescan ifname "$dev" >/dev/null 2>&1
  sleep 5
  seen=$(nmcli -t -e no -f SSID device wifi list ifname "$dev" --rescan no 2>/dev/null)
  while read -r n; do
    usable_on "$n" "$dev" || continue
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$n" 2>/dev/null)
    if [ -z "$ssid" ] || ! grep -qxF -- "$ssid" <<<"$seen"; then continue; fi
    IN_RANGE=1
    # NetworkManager joining one by itself meanwhile (its own next try): left to finish, not knocked off
    # it (pi's adapter, 2026-12-21 16:39: its try at an address cut short so).
    case "$(nmcli -g GENERAL.STATE device show "$dev" 2>/dev/null)" in
      [4-9]0\ *|100\ *) log "${dev}: NetworkManager is joining one already: left to finish"; return 0 ;;
    esac
    if nmcli --wait 60 connection up "$n" ifname "$dev" >/dev/null 2>&1; then
      if [ "$dev" = "$IF" ]; then log "joined $n: the hotspot is off"; else log "joined $n on the adapter ($dev)"; fi
      return 0
    fi
    case "$(nmcli -g GENERAL.STATE device show "$dev" 2>/dev/null)" in
      [4-9]0\ *|100\ *) log "still joining $n${1:+ on the adapter}: left to finish"; return 0 ;;
    esac
  done < <(known)
  return 1
}

# Moved off by the router: it steered the Wi-Fi to its other band (802.11v), the Wi-Fi chip went by
# itself, and the move failed at the handshake ("IE in 3/4 msg does not match": the router's
# security details differ on its other band, so the handshake is refused, as it should be).
# NetworkManager takes that for a wrong password ("no-secrets") and doesn't join again by itself,
# though the network is fine. The network that Wi-Fi was on (its uuid), when that failure is the
# last thing that happened to it; 2 while NetworkManager hasn't given up on it yet. (pi, 2026-12-15:
# the router steering it about once a minute, and pi off ~45 s of each minute, waiting for a look.)
moved_off() { # [Wi-Fi: wlan0 when not said]
  local dev=${1:-$IF} j last uuid
  j=$(journalctl -q --no-pager -o cat --since "-40 sec" -u NetworkManager -u wpa_supplicant 2>/dev/null)
  grep -qF "$dev: WPA: IE in 3/4 msg does not match" <<<"$j" || return 1
  last=$(grep -F "device ($dev): state change:" <<<"$j" | grep -vF "failed -> disconnected" | tail -n 1)
  case "$last" in
    *"need-auth -> failed (reason 'no-secrets'"*) ;;
    *"-> need-auth "*) return 2 ;;
    *) return 1 ;;
  esac
  uuid=$(journalctl -q --no-pager -o cat -b -r -u NetworkManager 2>/dev/null |
    grep -m 1 -F "device ($dev): Activation: starting connection" |
    sed -n "s/.*(\([0-9a-f-]\{36\}\))$/\1/p")
  [ -n "$uuid" ] && [ "$(nmcli -g 802-11-wireless.mode connection show uuid "$uuid" 2>/dev/null)" != ap ] || return 1
  echo "$uuid"
}

# The USB Wi-Fi adapter (a travel router's way out): a Wi-Fi besides wlan0, on USB.
adapter() {
  local d
  for d in /sys/class/net/*; do
    [ "${d##*/}" != "$IF" ] && [ -e "$d/phy80211" ] || continue
    case "$(readlink -f "$d/device" 2>/dev/null)" in */usb[0-9]*) echo "${d##*/}"; return 0 ;; esac
  done
  return 1
}

# wlan0's driver (brcmfmac) reloaded when the hotspot hasn't started three times in a row, at most
# every half hour: as a travel router, wlan0 is only the hotspot, which the Wi-Fi recovery doesn't
# watch then (it watches the adapter, the way out).
reload_if_stuck() {
  [ "$(cat "$FAILS" 2>/dev/null || echo 0)" -ge 3 ] && [ "$(age "$RELOADED")" -ge 1800 ] || return 0
  touch "$RELOADED"
  rm -f "$FAILS"
  log "the hotspot didn't start 3 times in a row: reloading wlan0's driver (brcmfmac)"
  # shellcheck disable=SC2046
  rmmod $(sed -n 's/^\(brcmfmac_[a-z0-9_]*\) .*/\1/p' /proc/modules) brcmfmac 2>/dev/null
  modprobe brcmfmac || log "wlan0's driver didn't load again"
}

# The adapter taken off its USB port and put back (as if plugged in again: its firmware loaded afresh),
# when it has been off a network for ten minutes, at most every half hour (one whose firmware has stopped
# finds no network: pi's, 2026-12-21 14:43, after USB errors (-71), joined none for 45 minutes).
replug() { # adapter, minutes off[, at most every so many seconds (1800), what happened]
  local port
  [ "$(age "$REPLUGGED")" -ge "${3:-1800}" ] || return 1
  port=$(dirname "$(readlink -f "/sys/class/net/$1/device" 2>/dev/null)")
  [ -w "$port/authorized" ] || return 1
  touch "$REPLUGGED"
  log "the adapter ($1) ${4:-has been off a network for $2 minutes}: taken off its USB port and put back"
  echo 0 > "$port/authorized"
  sleep 2
  echo 1 > "$port/authorized"
}

# The adapter's handshakes with the router that failed since it went off a network ("4-Way Handshake
# failed": the router turned it away), when it has been on a network since the Pi started (the password
# it has works): 0 otherwise (a password changed, say: no use taking it off its USB port for that).
stuck_handshakes() { # adapter
  journalctl -q --no-pager -o cat -b -u wpa_supplicant 2>/dev/null | grep -qF "$1: CTRL-EVENT-CONNECTED" ||
    { echo 0; return; }
  journalctl -q --no-pager -o cat --since "@$(cat "$A_SINCE" 2>/dev/null || echo "$now")" -u wpa_supplicant 2>/dev/null |
    grep -cF "$1: WPA: 4-Way Handshake failed"
}

# The house's network (FIVE: the one travel setup kept to 5 GHz on the adapter) kept so while the adapter
# is on it, even when it was saved again from the desktop's Wi-Fi menu (pi, 2026-12-21 18:32: saved there
# afresh, for that adapter only, on either band and 45 s for an address; the router moved it to 2.4 GHz two
# minutes later; the user: "Fix both"): given three minutes for its address as travel setup gives the
# adapter's networks, kept to 5 GHz while it's there, and on 2.4 GHz joined again on 5 GHz if the adapter
# sees the network there (looked for every ten minutes); if it can't join on 5 GHz, it's on either band
# again, and 5 GHz is let be for an hour.
keep_five() { # adapter
  local a=$1 uuid link ssid freq name band
  [ -s "$FIVE" ] || return 0
  uuid=$(nmcli -g GENERAL.CON-UUID device show "$a" 2>/dev/null)
  link=$(iw dev "$a" link 2>/dev/null)
  ssid=$(sed -n 's/^\s*SSID: //p' <<<"$link")
  freq=$(sed -n 's/^\s*freq: \([0-9]*\).*/\1/p' <<<"$link")
  [ -n "$uuid" ] && [ -n "$ssid" ] && [ -n "$freq" ] && grep -qxF -- "$ssid" "$FIVE" || return 0
  name=$(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null)
  if [ "$(nmcli -g ipv4.dhcp-timeout connection show uuid "$uuid" 2>/dev/null)" != 180 ]; then
    nmcli connection modify uuid "$uuid" ipv4.dhcp-timeout 180 &&
      log "$name, the house's network on the adapter: given three minutes for its address"
  fi
  [ "$(age "$FIVE_OFF")" -ge 3600 ] || return 0
  band=$(nmcli -g 802-11-wireless.band connection show uuid "$uuid" 2>/dev/null)
  if [ "$freq" -ge 4900 ]; then
    [ "$band" = a ] && return 0
    nmcli connection modify uuid "$uuid" 802-11-wireless.band a && log "$name, the house's network on the adapter: kept to 5 GHz"
    return 0
  fi
  [ "$(age "$FIVE_TRIED")" -ge 600 ] || return 0
  touch "$FIVE_TRIED"
  nmcli device wifi rescan ifname "$a" >/dev/null 2>&1
  sleep 5
  nmcli -t -e no -f SSID,FREQ device wifi list ifname "$a" --rescan no 2>/dev/null |
    awk -F: '$NF+0 >= 4900 {NF--; print}' OFS=: | grep -qxF -- "$ssid" || return 0
  [ "$band" = a ] || nmcli connection modify uuid "$uuid" 802-11-wireless.band a
  log "the adapter is on $name on 2.4 GHz: joining it again on 5 GHz"
  nmcli --wait 60 connection up uuid "$uuid" ifname "$a" >/dev/null 2>&1 && return 0
  touch "$FIVE_OFF"
  nmcli connection modify uuid "$uuid" 802-11-wireless.band ""
  log "the adapter couldn't join $name on 5 GHz: on either band again (5 GHz tried again in an hour)"
  nmcli --wait 60 connection up uuid "$uuid" ifname "$a" >/dev/null 2>&1 || true
}

# As a travel router: the adapter's network shared on wlan0's hotspot. 0: done; 1: wlan0 as
# without the adapter (below).
travel() { # adapter
  local a=$1 st off uuid r info
  st=$(state "$a")
  if [ "$st" = 100 ]; then
    rm -f "$A_SINCE"
    # (its name, USB device and driver, for the Wi-Fi recovery: kept while it's gone off USB a moment)
    info=$(printf '%s\n%s\n%s' "$a" "$(dirname "$(readlink -f "/sys/class/net/$a/device")")" \
      "$(basename "$(readlink -f "/sys/class/net/$a/device/driver")")")
    if [ "$(cat "$UPLINK" 2>/dev/null)" != "$info" ]; then
      [ "$(head -n 1 "$UPLINK" 2>/dev/null)" = "$a" ] ||
        log "the adapter ($a) is on $(nmcli -g GENERAL.CONNECTION device show "$a" 2>/dev/null): the way out, wlan0 the hotspot"
      printf '%s\n' "$info" > "$UPLINK"
    fi
    keep_five "$a"
    active && return 0
    hotspot_on "the adapter is on a network" || reload_if_stuck
    return 0
  fi
  [ -f "$A_SINCE" ] || echo "$now" > "$A_SINCE"
  off=$(( now - $(cat "$A_SINCE") ))
  # Moved off by the router (moved_off, above): joined again at once.
  uuid=$(moved_off "$a")
  r=$?
  if [ "$r" = 0 ] && nmcli --wait 30 connection up uuid "$uuid" ifname "$a" >/dev/null 2>&1; then
    log "the adapter joined $(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null) again at once: the router moved it to its other band, and the move failed"
    return 0
  fi
  # Its handshakes turned away again and again, on a network it has been on: the adapter stuck, not
  # the router (pi's RTL8822BU, 2026-12-21 17:34: after missed beacons, every try turned away for 12
  # minutes, 19 of them, until it was taken off its USB port and put back at ten minutes, and on the
  # network 10 s later): taken off its USB port and put back after two, at most every five minutes.
  if [ "$(stuck_handshakes "$a")" -ge 2 ] &&
     replug "$a" $(( off / 60 )) 300 "had its handshake with the router turned away again and again"; then
    [ -f "$UPLINK" ] && return 0
    return 1
  fi
  if [ "$off" -lt 180 ]; then
    # NetworkManager joining one on it: that first; else, from half a minute on, the networks it
    # knows tried on it each minute (wlan0 left as it is meanwhile).
    case "$st" in [4-9]0) [ -f "$UPLINK" ] && return 0; return 1 ;; esac
    if [ "$off" -ge 30 ] && [ "$(age "$A_LOOKED")" -ge 60 ]; then
      touch "$A_LOOKED"
      join_known "$a" && return 0
    fi
    [ -f "$UPLINK" ] && return 0   # (it was the way out: its three minutes first)
    return 1
  fi
  # Off a network for three minutes: wlan0 the way out again, the adapter tried every three minutes
  # (and after ten, taken off its USB port and put back, at most every half hour).
  if [ -f "$UPLINK" ]; then
    rm -f "$UPLINK"
    log "the adapter ($a) has been off a network for $(( off / 60 )) minutes: wlan0 joins one itself"
    if active && ! hotspot_mode; then
      nmcli connection down "$CON" >/dev/null 2>&1
      join_known || hotspot_on "no network it knows in range of wlan0 either"
      return 0
    fi
  elif [ "$(age "$A_LOOKED")" -ge 180 ]; then
    touch "$A_LOOKED"
    [ "$off" -ge 600 ] && replug "$a" $(( off / 60 )) && return 0
    join_known "$a" && return 0
  fi
  return 1
}

# The adapter (a travel router's): the one plugged in, or the one that was the way out, gone off USB a
# moment (its three minutes as off a network, then wlan0 the way out).
A=""
if [ -f "$TRAVEL" ]; then
  A=$(adapter) || A=$(head -n 1 "$UPLINK" 2>/dev/null)
fi
if [ -n "$A" ]; then
  travel "$A" && exit 0
  IN_RANGE=0
else
  rm -f "$UPLINK" "$A_SINCE"
fi

# Hotspot mode (switched on from remote recording's device settings, which leaves this file in
# the logged-in person's /run/user): the hotspot stays on whatever networks are in range, until
# it's switched off there (or the Pi restarts).
if hotspot_mode; then
  active || hotspot_on "hotspot mode"
  exit 0
fi

if on_network; then
  rm -f "$SINCE"
  exit 0
fi

if active; then
  [ "${1:-}" = check ] || exit 0
  # A phone on it: it stays (and the three minutes count from when the last one leaves).
  if [ "$(iw dev "$IF" station dump 2>/dev/null | grep -c '^Station')" -gt 0 ]; then
    touch "$LOOKED"
    exit 0
  fi
  [ "$(age "$LOOKED")" -ge 180 ] || exit 0
  touch "$LOOKED"
  [ -n "$(known)" ] || exit 0
  nmcli connection down "$CON" >/dev/null 2>&1
  if join_known; then rm -f "$SINCE"; exit 0; fi
  if [ "$IN_RANGE" = 1 ]; then  # (one it knows in range: tried again for three minutes first, below)
    echo "$now" > "$SINCE"
    log "a network it knows is in range but didn't take it: trying again"
    exit 0
  fi
  hotspot_on "no known network in range"
  exit 0
fi

# No network and no hotspot. NetworkManager joining one: that first; and one it says it's on (100,
# connected), left alone: joining it again only knocked the Pi off it (pi, 2026-11-20 14:49, when
# iw didn't see the link for a moment).
case "$(nmcli -g GENERAL.STATE device show "$IF" 2>/dev/null)" in [4-9]0\ *|100\ *) exit 0 ;; esac
# Moved off by the router (moved_off, above): joined again at once, not after the half minute below.
# (Its leaving runs this at once, through the dispatcher.)
for _ in 1 2 3 4 5; do
  uuid=$(moved_off)
  r=$?
  [ "$r" = 2 ] || break
  sleep 1
done
if [ "$r" = 0 ]; then
  if nmcli --wait 30 connection up uuid "$uuid" ifname "$IF" >/dev/null 2>&1; then
    log "joined $(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null) again at once: the router moved it to its other band, and the move failed"
    rm -f "$SINCE"
    exit 0
  fi
  case "$(nmcli -g GENERAL.STATE device show "$IF" 2>/dev/null)" in [4-9]0\ *|100\ *) exit 0 ;; esac
fi
[ -f "$SINCE" ] || echo "$now" > "$SINCE"
off=$(( now - $(cat "$SINCE") ))
if [ "${1:-}" = now ] || [ $off -ge 25 ]; then
  # A network it knows may still be in range: it dropped off and NetworkManager gave up on it
  # (a router's hiccup while it reconnected, say). Joined again, rather than three minutes of
  # hotspot first; while one it knows is in range, tried again at each look for three minutes,
  # then the hotspot (it looks again every three minutes). (The user, 2026-12-14: "pi keeps going
  # offline": the router moved pi to its other band, the move failed, and after one try more the
  # hotspot was on for three minutes, twice that day.)
  if [ -n "$(known)" ] && join_known; then
    rm -f "$SINCE"
    exit 0
  fi
  if [ "$IN_RANGE" = 1 ] && [ "${1:-}" != now ] && [ $off -lt 180 ]; then
    log "a network it knows is in range but didn't take it: trying again"
    exit 0
  fi
  hotspot_on "no network"
fi
SCRIPT
chmod 755 "$BIN"

# The shared networks (the hotspot's phones, 10.42.0.0/16 as NetworkManager gives them, and
# Bluetooth's, pi/bluetooth-setup.sh's 10.43.0.0/24) let through Docker's firewall, which drops
# everything the Pi passes on otherwise (its FORWARD policy): at Docker's start and the hotspot's.
cat > "$FORWARD" <<'EOF'
#!/bin/sh
# hand-tracker-forward (pi/hotspot-setup.sh): the hotspot's phones and Bluetooth's (NetworkManager's
# shared networks) let through Docker's firewall, which drops what the Pi passes on otherwise.
PATH=/usr/sbin:/usr/bin:/sbin:/bin
command -v iptables >/dev/null 2>&1 || exit 0
iptables -n -L DOCKER-USER >/dev/null 2>&1 || exit 0   # (no Docker, or not started yet: its start runs this)
for net in 10.42.0.0/16 10.43.0.0/24; do
  iptables -C DOCKER-USER -s "$net" -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -s "$net" -j ACCEPT
  iptables -C DOCKER-USER -d "$net" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null ||
    iptables -I DOCKER-USER -d "$net" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
done
exit 0
EOF
chmod 755 "$FORWARD"
if systemctl cat docker.service >/dev/null 2>&1; then
  mkdir -p "${DOCKER_DROPIN%/*}"
  printf '[Service]\n# Hand Tracker (pi/hotspot-setup.sh): the hotspot'"'"'s phones let through its firewall\nExecStartPost=-%s\n' "$FORWARD" > "$DOCKER_DROPIN"
fi
"$FORWARD"

# The hotspot's connection (made again, so a new password replaces the old one), on wlan0.
# WPA2 only, with PMF off: otherwise NetworkManager offers WPA3 (SAE) alongside it, which the Pi's
# Wi-Fi chip can't do as a hotspot, and phones and laptops that pick WPA3 say the password is wrong.
# Its band and channel: kept as they are (the Cluster app's Wi-Fi changes them), 2.4 GHz channel 6
# for a new one, and 5 GHz channel 36 when the Pi becomes a travel router.
SECURITY=(wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.group ccmp wifi-sec.pmf disable)
if [ -n "${UPDATE:-}" ]; then
  BAND=$(nmcli -g 802-11-wireless.band connection show "$CON")
  CH=$(nmcli -g 802-11-wireless.channel connection show "$CON")
  if [ "$MODE" = travel ] && [ ! -f "$TRAVEL" ]; then BAND=a CH=36; fi
  case "$BAND" in a) [ "${CH:-0}" -gt 14 ] 2>/dev/null || CH=36 ;; *) BAND=bg; [ "${CH:-0}" -ge 1 ] && [ "${CH:-0}" -le 14 ] 2>/dev/null || CH=6 ;; esac
  # Its settings as a new one's (its name and password stay).
  nmcli connection down "$CON" >/dev/null 2>&1 || true
  nmcli connection modify "$CON" connection.interface-name "$IF" 802-11-wireless.band "$BAND" 802-11-wireless.channel "$CH" "${SECURITY[@]}"
else
  nmcli connection delete "$CON" >/dev/null 2>&1 || true
  nmcli connection add type wifi con-name "$CON" ifname "$IF" ssid "$SSID" autoconnect no \
    802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 802-11-wireless.powersave 2 \
    "${SECURITY[@]}" wifi-sec.psk "$PW" \
    ipv4.method shared ipv4.addresses 10.42.0.1/24 ipv6.method disabled >/dev/null
fi
undo_earlier

# The shared networks' DNS: Pi-hole's port-53 fix (pi/bluetooth-setup.sh) told every shared network's
# devices Bluetooth's address (10.43.0.1), which the hotspot's phones reach only while Bluetooth's
# network is up: the Pi's own address on each (0.0.0.0 is that, to dnsmasq), the hotspot's 10.42.0.1.
PIHOLE_CONF=/etc/NetworkManager/dnsmasq-shared.d/hand-tracker-pihole.conf
if [ -f "$PIHOLE_CONF" ] && grep -q '^dhcp-option=option:dns-server,10\.43\.0\.1$' "$PIHOLE_CONF"; then
  sed -i 's/^dhcp-option=option:dns-server,10\.43\.0\.1$/dhcp-option=option:dns-server,0.0.0.0/' "$PIHOLE_CONF"
fi

# Bluetooth (pi/bluetooth-setup.sh) uses the hotspot's password: a new one is its too.
if [ -z "${UPDATE:-}" ] && [ -n "${SUDO_USER:-}" ]; then
  BT_SECRET="$(getent passwd "$SUDO_USER" | cut -d: -f6)/.config/Hand Tracker/bluetooth.json"
  if [ -f "$BT_SECRET" ] && grep -q '"from": *"hotspot"' "$BT_SECRET"; then
    PW="$PW" SECRET="$BT_SECRET" python3 - <<'PY'
import base64, hashlib, json, os
salt = os.urandom(16)
key = hashlib.pbkdf2_hmac("sha256", os.environ["PW"].encode(), salt, 100000, 32)
with open(os.environ["SECRET"] + ".tmp", "w") as f:
    json.dump({"salt": base64.b64encode(salt).decode(), "iter": 100000, "key": base64.b64encode(key).decode(), "from": "hotspot"}, f)
os.chmod(os.environ["SECRET"] + ".tmp", 0o600)
os.replace(os.environ["SECRET"] + ".tmp", os.environ["SECRET"])
PY
    chown "$SUDO_USER:" "$BT_SECRET"
    echo "Bluetooth's password is the new one too (restart Hand Tracker for it)."
  fi
fi

# The saved Wi-Fi networks join on wlan0 (not a travel router's adapter's copies, kept to "wlx*").
nmcli -t -f NAME,TYPE connection show | awk -F: -v con="$CON" '$2 == "802-11-wireless" && $1 != con {print $1}' | while read -r n; do
  if [ -z "$(nmcli -g connection.interface-name connection show "$n")" ] && [ -z "$(nmcli -g match.interface-name connection show "$n")" ]; then
    nmcli connection modify "$n" connection.interface-name "$IF"
  fi
done

# The USB Wi-Fi adapter: a Wi-Fi besides wlan0, on USB (as the keeper finds it).
adapter() {
  local d
  for d in /sys/class/net/*; do
    [ "${d##*/}" != "$IF" ] && [ -e "$d/phy80211" ] || continue
    case "$(readlink -f "$d/device" 2>/dev/null)" in */usb[0-9]*) echo "${d##*/}"; return 0 ;; esac
  done
  return 1
}

# The network the Pi is on now (the house's: wlan0's or the adapter's), where the adapter sees it on 5 GHz:
# written down (FIVE: the keeper keeps it to 5 GHz on the adapter from then on, however it's saved), and the
# adapter's own copies of it kept to 5 GHz (2.4 GHz left to Bluetooth); the others as they are.
five_setup() {
  local a here five uuid type ssid
  a=$(adapter) || return 0
  here=$(for d in "$IF" "$a"; do iw dev "$d" link 2>/dev/null | sed -n 's/^\s*SSID: //p' || true; done | sort -u)
  nmcli device wifi rescan ifname "$a" >/dev/null 2>&1 || true
  sleep 5
  five=$(nmcli -t -e no -f SSID,FREQ device wifi list ifname "$a" --rescan no 2>/dev/null | awk -F: '$NF+0 >= 4900 {NF--; print}' OFS=: | sort -u || true)
  mkdir -p "${FIVE%/*}"
  { cat "$FIVE" 2>/dev/null || true; grep -xF -f <(printf '%s\n' "$here") <<<"$five" || true; } | sed '/^$/d' | sort -u > "$FIVE.new"
  mv "$FIVE.new" "$FIVE"
  while IFS=: read -r uuid type; do
    [ "$type" = 802-11-wireless ] || continue
    [ "$(nmcli -g match.interface-name connection show "$uuid")" = 'wlx*' ] || continue
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$uuid")
    if [ -n "$ssid" ] && grep -qxF -- "$ssid" "$FIVE" &&
       [ -z "$(nmcli -g 802-11-wireless.band connection show "$uuid")" ]; then
      nmcli connection modify "$uuid" 802-11-wireless.band a
      echo "$(nmcli -g connection.id connection show "$uuid"): kept to 5 GHz on the adapter."
    fi
  done < <(nmcli -t -f UUID,TYPE connection show)
}

# A travel router: the adapter named by its address, the saved networks for it, its flag.
travel_setup() {
  local uuid type mode i m ssid name a usb
  mkdir -p /etc/hand-tracker "${LINK%/*}"
  cat > "$LINK" <<'EOF'
# Hand Tracker (pi/hotspot-setup.sh --travel): a USB Wi-Fi adapter named by its own address (wlx
# and its MAC), so it can't take wlan0, the Pi's own Wi-Fi's name, whatever comes up first.
[Match]
Type=wlan
Path=*-usb-*

[Link]
NamePolicy=mac
EOF
  # The saved networks: one an adapter has by its name (wlan1, say) or by "wlx*" is its own, on any
  # adapter from now on; every other one wlan0 has gets a copy for the adapter, "<name> (adapter)".
  # Each given three minutes for its address, not NetworkManager's 45 seconds: an adapter (pi's, an
  # RTL8822BU, 2026-12-21) starts at its top speed and takes a while to slow to what the link can carry,
  # its first tries at an address lost meanwhile, and each new try starts it at the top again.
  declare -A has=()
  local -a others=()
  while IFS=: read -r uuid type; do
    [ "$type" = 802-11-wireless ] || continue
    mode=$(nmcli -g 802-11-wireless.mode connection show "$uuid")
    [ "$mode" = ap ] && continue
    i=$(nmcli -g connection.interface-name connection show "$uuid")
    m=$(nmcli -g match.interface-name connection show "$uuid")
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$uuid")
    if [ "$m" = 'wlx*' ] || { [ -n "$i" ] && [ "$i" != "$IF" ]; }; then
      if [ "$m" != 'wlx*' ] || [ -n "$i" ]; then
        nmcli connection modify "$uuid" connection.interface-name "" match.interface-name 'wlx*'
      fi
      nmcli connection modify "$uuid" ipv4.dhcp-timeout 180
      if [ -n "$ssid" ]; then has[$ssid]=1; fi
    elif [ -z "$m" ]; then
      others+=("$uuid")
    fi
  done < <(nmcli -t -f UUID,TYPE connection show)
  for uuid in "${others[@]}"; do
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$uuid")
    [ -n "$ssid" ] && [ -z "${has[$ssid]:-}" ] || continue
    name="$(nmcli -g connection.id connection show "$uuid") (adapter)"
    if nmcli connection clone "$uuid" "$name" >/dev/null 2>&1; then
      nmcli connection modify "$name" connection.interface-name "" match.interface-name 'wlx*' 802-11-wireless.band "" ipv4.dhcp-timeout 180
      has[$ssid]=1
      echo "$name: a copy of it for the adapter."
    fi
  done
  five_setup
  touch "$TRAVEL"
  # The adapter named by its address now (taken off USB and put back, as if plugged in again).
  if a=$(adapter) && [ "${a#wlx}" = "$a" ]; then
    usb=$(dirname "$(readlink -f "/sys/class/net/$a/device")")
    if [ -w "$usb/authorized" ]; then
      echo "Naming the adapter ($a) by its address: it's off for a few seconds."
      udevadm control --reload 2>/dev/null || true
      echo 0 > "$usb/authorized"
      sleep 2
      echo 1 > "$usb/authorized"
      for _ in $(seq 30); do a=$(adapter) && [ "${a#wlx}" != "$a" ] && break; sleep 1; done
    fi
  fi
}

if [ "$MODE" = travel ]; then
  travel_setup
elif [ "$MODE" = no-travel ]; then
  rm -f "$TRAVEL" "$FIVE" /run/hand-tracker-hotspot.travel
elif [ -f "$TRAVEL" ] && [ ! -s "$FIVE" ]; then
  # (a travel router set up before the house's network was written down: the network it's on now)
  five_setup
fi

# At boot, every 30 seconds, and when wlan0 (or a travel router's adapter) joins or leaves a network.
cat > "$UNIT.service" <<UNITEOF
[Unit]
Description=Hand Tracker hotspot (when the Wi-Fi isn't on a network)
After=NetworkManager.service
Wants=NetworkManager.service

[Service]
Type=oneshot
ExecStart=$BIN check
UNITEOF
cat > "$UNIT.timer" <<UNITEOF
[Unit]
Description=Hand Tracker hotspot: at boot and every 30 seconds

[Timer]
OnBootSec=20s
OnUnitActiveSec=30s
AccuracySec=5s

[Install]
WantedBy=timers.target
UNITEOF
cat > "$DISPATCH" <<'DISPEOF'
#!/bin/sh
# The Hand Tracker hotspot on when wlan0 leaves a network (once it's been without one a while); as
# a travel router, when its USB Wi-Fi adapter joins or leaves one too. As wlan0 comes up, the
# hotspot's phones let through Docker's firewall (hand-tracker-forward).
case "$1" in
  wlan0) ;;
  wl*) [ -f /etc/hand-tracker/travel-router ] || exit 0 ;;
  *) exit 0 ;;
esac
case "$2" in
  up|down)
    [ "$1/$2" = wlan0/up ] && [ -x /usr/local/sbin/hand-tracker-forward ] && /usr/local/sbin/hand-tracker-forward
    systemd-run --no-block --quiet /usr/local/sbin/hand-tracker-hotspot ;;
esac
exit 0
DISPEOF
chmod 755 "$DISPATCH"
systemctl daemon-reload
systemctl enable hand-tracker-hotspot.timer >/dev/null
systemctl restart hand-tracker-hotspot.timer
if [ -f "$TRAVEL" ] && A=$(adapter); then
  # A travel router: the adapter a minute to be on a network; the hotspot beside it then.
  for _ in $(seq 60); do [ "$(nmcli -g GENERAL.STATE device show "$A" 2>/dev/null | cut -d' ' -f1)" = 100 ] && break; sleep 1; done
else
  # wlan0 a moment to be back on its network (the old hotspot stopping knocks it off); if it isn't,
  # the hotspot now.
  for _ in $(seq 30); do iw dev "$IF" link 2>/dev/null | grep -q freq: && break; sleep 1; done
fi
"$BIN" now || true

echo
if [ -n "${UPDATE:-}" ]; then
  echo "The hotspot is updated (the same name and password): $SSID"
else
  echo "The hotspot is set up: $SSID"
fi
if [ -n "${SHOW_PW:-}" ]; then echo "Its password: $PW   (keep it somewhere: it isn't shown again)"; fi
BAND=$(nmcli -g 802-11-wireless.band,802-11-wireless.channel connection show "$CON" | paste -sd' ')
case "$BAND" in a\ *) BAND="5 GHz, channel ${BAND#a }" ;; *) BAND="2.4 GHz, channel ${BAND#* }" ;; esac
if [ -f "$TRAVEL" ]; then
  if A=$(adapter); then
    if [ -s /run/hand-tracker-hotspot.travel ]; then
      echo "A travel router: the adapter ($A) is on $(nmcli -g GENERAL.CONNECTION device show "$A"), and $SSID ($BAND) shares it."
    else
      echo "A travel router, but the adapter ($A) isn't on a network yet: wlan0 stays on its own until it is, then $SSID ($BAND) comes on."
    fi
  else
    echo "A travel router, but no USB Wi-Fi adapter is plugged in: wlan0 is on a network or the hotspot, as without one."
  fi
  echo "On $SSID, Remote recording is http://10.42.0.1:47821 (no code needed)."
else
  echo "It comes on whenever this Pi isn't on a Wi-Fi network it knows ($BAND); on it, Remote recording is http://10.42.0.1:47821 (no code needed)."
fi
if nmcli -t -f NAME connection show --active | grep -qxF "$CON"; then
  echo "It's on now."
else
  echo "It's off now: this Pi is on $(nmcli -g GENERAL.CONNECTION device show "$IF")."
fi
