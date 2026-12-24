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
# kept so on the adapter even when it's saved again from the desktop's Wi-Fi menu). When the house's
# router stops answering on 5 GHz, or its devices no longer find each other there, the adapter is on
# its 2.4 GHz for a while, the hotspot beside it as before (5 GHz tried again after half an hour, then
# an hour, two, and every four). While the adapter is off a network for three minutes, the Pi's own
# Wi-Fi joins one itself, as without it, and the hotspot is back once the adapter is on one again.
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

# The keeper's looks held back while the saved networks are changed here, until let_keeper or the end (one under way
# ends first): it changes them too, by what it read of them a moment before.
hold_keeper() { exec 8> /run/hand-tracker-hotspot.lock; flock -w 180 8 || true; }
let_keeper() { exec 8>&-; }

# The house's network, where the keeper has it on 2.4 GHz on the adapter for now (5 GHz let be): on either
# band again, with no keeper to look after it any more (one saved for either Wi-Fi: from 5 GHz too, which
# the keeper kept it to while the adapter was on it).
free_five() {
  local uuid type ssid
  [ -s "$FIVE" ] || return 0
  while IFS=: read -r uuid type; do
    [ "$type" = 802-11-wireless ] || continue
    case "$(nmcli -g connection.interface-name,match.interface-name connection show "$uuid"):$(nmcli -g 802-11-wireless.band connection show "$uuid")" in
      *wlx*:bg|:a|:bg) ;;
      *) continue ;;
    esac
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$uuid")
    if [ -n "$ssid" ] && grep -qxF -- "$ssid" "$FIVE"; then nmcli connection modify "$uuid" 802-11-wireless.band ""; fi
  done < <(nmcli -t -f UUID,TYPE connection show)
}

if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now hand-tracker-hotspot.timer hand-tracker-hotspot.service 2>/dev/null || true
  hold_keeper
  free_five || true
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

# The script that turns the hotspot on and off (written beside the one there, and put in its place whole, once
# it reads right: that one may be in the middle of a look).
cat > "$BIN.new" <<'SCRIPT'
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
# network (wlan0 leaves one of its own then), and stays. While the adapter is off one: the house's
# network, kept to 5 GHz, is joined on 2.4 GHz as soon as the router doesn't answer on 5 GHz; the
# networks it knows are tried on it, from half a minute on, each minute; after three minutes wlan0
# joins one itself as above (its hotspot off then, phones on it or not, unless in hotspot mode),
# the adapter tried every three minutes meanwhile, and the hotspot back once it has been on one for
# a minute. Its driver is reloaded when the hotspot doesn't start three times in a row (at most every
# half hour: the Wi-Fi recovery watches the adapter then, not wlan0).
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
ITS_TRIED=/run/hand-tracker-hotspot.its-tried      # when the adapter last tried the network wlan0 was on (join_known)
TOOK=/run/hand-tracker-hotspot.took-over  # there while wlan0 is the way out in the adapter's place (travel)
FIVE=/etc/hand-tracker/travel-5ghz                 # the house's network(s), kept to 5 GHz on the adapter
FIVE_TRIED=/run/hand-tracker-hotspot.five-tried    # when the adapter last looked for its house's network on 5 GHz
FIVE_OFF=/run/hand-tracker-hotspot.five-off        # when 5 GHz was last given up there, how many times in a row (five_pause)
ASKED=/run/hand-tracker-hotspot.asked     # (and the Wi-Fi's name) how often its password was asked for again (asked_again)
APART=/run/hand-tracker-hotspot.apart     # since when a device in the house isn't found on 5 GHz (apart)
APART_OFF=/run/hand-tracker-hotspot.apart-off      # when 2.4 GHz didn't help with that (let be for half a day)
log() { logger -t hand-tracker-hotspot "$*"; }
exec 9>/run/hand-tracker-hotspot.lock
flock 9
now=$(date +%s)

active() { nmcli -t -f NAME connection show --active | grep -qxF "$CON"; }
on_network() { iw dev "$IF" link 2>/dev/null | grep -q freq:; }
state() { nmcli -g GENERAL.STATE device show "$1" 2>/dev/null | cut -d' ' -f1; }
hotspot_mode() { compgen -G "/run/user/*/hand-tracker-hotspot-mode" >/dev/null; }
age() { echo $(( now - $(stat -c %Y "$1" 2>/dev/null || echo 0) )); }
how_long() { # a file: since the time in it (seconds); now is written there when there's none
  local t
  [ -s "$1" ] || echo "$now" > "$1"
  t=$(cat "$1" 2>/dev/null)
  echo $(( now - ${t:-$now} ))
}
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
# The saved networks (their uuids: two can have the same name), the hotspot's own not.
known() {
  nmcli -t -e no -f UUID,TYPE,NAME connection show |
    awk -v con="$CON" '{ uuid = type = $0; sub(/:.*/, "", uuid); sub(/^[^:]*:/, "", type); name = type
      sub(/:.*/, "", type); sub(/^[^:]*:/, "", name) } type == "802-11-wireless" && name != con { print uuid }'
}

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

# Whether a network is in a list of those seen ("name:MHz" lines), on the band asked for (a: 5 GHz;
# bg: 2.4 GHz; nothing: either).
on_band() { # network's name, band
  S=$1 awk -v b="$2" '{ f = $0; sub(/.*:/, "", f); sub(/:[^:]*$/, "") }
    $0 == ENVIRON["S"] && (b == "" || (b == "a") == (f + 0 >= 4900)) { yes = 1 } END { exit !yes }'
}

# The networks a Wi-Fi sees, looked for afresh ("name:MHz" lines).
seen_on() { # Wi-Fi
  nmcli device wifi rescan ifname "$1" >/dev/null 2>&1
  sleep 5
  nmcli -t -e no -f SSID,FREQ device wifi list ifname "$1" --rescan no 2>/dev/null
}

# A saved network joined on that Wi-Fi, waited for at most so many seconds. Given up as soon as NetworkManager
# waits for someone to type its password (two minutes, with a desktop on; each join asks for a moment, for the
# one it has), or, when said, at the first join the router doesn't answer (9; NetworkManager goes on for 25 s).
join_net() { # network (its uuid), Wi-Fi, seconds[, answer: given up at the first join without one]
  local p r=0 asked=0 before=0
  [ "${4:-}" != answer ] || before=$(unanswered "$2")
  nmcli --wait "$3" connection up uuid "$1" ifname "$2" >/dev/null 2>&1 &
  p=$!
  while kill -0 "$p" 2>/dev/null; do
    sleep 1
    if [ "$(state "$2")" = 60 ]; then asked=$(( asked + 1 )); else asked=0; fi
    if [ "$asked" -ge 4 ]; then r=1
    elif [ "${4:-}" = answer ] && [ "$(unanswered "$2")" -gt "$before" ]; then r=9; fi
    if [ "$r" != 0 ]; then
      kill "$p" 2>/dev/null
      wait "$p" 2>/dev/null
      return "$r"
    fi
  done
  wait "$p"
  r=$?
  if [ "$r" != 0 ] && [ "${4:-}" = answer ] && [ "$(unanswered "$2")" -gt "$before" ]; then r=9; fi
  return "$r"
}

# That Wi-Fi's state, once NetworkManager is through with a join of its own there (its address to come, say, or
# its password asked for: 60), or half a minute later.
settled() { # Wi-Fi
  local st asked=0
  for _ in $(seq 30); do
    st=$(state "$1")
    case "$st" in
      60) asked=$(( asked + 1 )); [ "$asked" -lt 4 ] || break ;;
      [45]0) asked=0 ;;
      *) break ;;
    esac
    sleep 1
  done
  echo "$st"
}

# A network this Pi knows, if one's in range (on the band it's kept to), joined on wlan0 (the hotspot is
# off by now), or on the adapter. IN_RANGE=1 once one was seen in range, joined or not. One still joining when nmcli stops
# waiting (its address slow to come: pi, 2026-12-14 15:01, 27 s) is left to finish, as joined: not
# knocked off it for another network or the hotspot. (Not one whose password NetworkManager asks for by then, 60:
# with a desktop on, it waits two minutes for someone to type it, and the hotspot never came on.)
IN_RANGE=0
join_known() { # [Wi-Fi: wlan0 when not said]
  local dev=${1:-$IF} seen n ssid name
  seen=$(seen_on "$dev")
  while read -r n; do
    usable_on "$n" "$dev" || continue
    ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show "$n" 2>/dev/null)
    [ -n "$ssid" ] && on_band "$ssid" "$(nmcli -g 802-11-wireless.band connection show "$n" 2>/dev/null)" <<<"$seen" || continue
    IN_RANGE=1
    # NetworkManager joining one by itself meanwhile (its own next try): left to finish, not knocked off
    # it (pi's adapter, 2026-12-21 16:39: its try at an address cut short so). Not one it asks the password of.
    case "$(settled "$dev")" in
      [457-9]0|100) log "${dev}: NetworkManager is joining one already: left to finish"; return 0 ;;
    esac
    # In use on wlan0 (one saved for either Wi-Fi): the adapter joining it takes wlan0 off it, so at most
    # every half hour.
    if [ "$dev" != "$IF" ] && nmcli -t -f UUID,DEVICE connection show --active 2>/dev/null | grep -qxF "$n:$IF"; then
      [ "$(age "$ITS_TRIED")" -ge 1800 ] || continue
      touch "$ITS_TRIED"
    fi
    name=$(nmcli -g connection.id connection show "$n" 2>/dev/null)
    if join_net "$n" "$dev" 60; then
      if [ "$dev" = "$IF" ]; then log "joined $name: the hotspot is off"; else log "joined $name on the adapter ($dev)"; fi
      return 0
    fi
    case "$(nmcli -g GENERAL.STATE device show "$dev" 2>/dev/null)" in
      [457-9]0\ *|100\ *) log "still joining $name${1:+ on the adapter}: left to finish"; return 0 ;;
    esac
  done < <(known)
  return 1
}

# The network NetworkManager joined last on that Wi-Fi, or tried to (its uuid).
last_join() { # Wi-Fi
  journalctl -q --no-pager -o cat -b -r -u NetworkManager 2>/dev/null |
    grep -m 1 -F "device ($1): Activation: starting connection" |
    sed -n "s/.*(\([0-9a-f-]\{36\}\))$/\1/p"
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
  uuid=$(last_join "$dev")
  [ -n "$uuid" ] && [ "$(nmcli -g 802-11-wireless.mode connection show uuid "$uuid" 2>/dev/null)" != ap ] || return 1
  echo "$uuid"
}

# Whether NetworkManager has just given up on a network for want of its password: the last thing that
# happened to that Wi-Fi.
gave_up() { # Wi-Fi
  journalctl -q --no-pager -o cat --since "-40 sec" -u NetworkManager 2>/dev/null |
    grep -F "device ($1): state change:" | grep -vF "failed -> disconnected" | tail -n 1 |
    grep -qF "need-auth -> failed (reason 'no-secrets'"
}

# NetworkManager asking for a network's password again, one that has worked within the last day: a handshake
# that failed on the way (the router's or the signal's hiccup), not a changed password. With nobody there to
# answer it waits two minutes (its state "need-auth"), or gives up at once, and doesn't try again by itself
# (pi, 2026-12-21 to 23: 14 times the one, 19 the other, off its network for up to three minutes after).
# Joined again at once, at most three times until it's on a network again (the password changed after all).
asked_again() { # Wi-Fi
  local dev=$1 uuid last n
  if [ "$(state "$dev")" = 60 ]; then
    sleep 3   # (each join asks for a moment, for the password it has)
    [ "$(state "$dev")" = 60 ] || return 1
  else
    gave_up "$dev" || return 1
  fi
  uuid=$(last_join "$dev")
  [ -n "$uuid" ] && [ "$(nmcli -g 802-11-wireless.mode connection show uuid "$uuid" 2>/dev/null)" != ap ] || return 1
  last=$(nmcli -g connection.timestamp connection show uuid "$uuid" 2>/dev/null)
  [ $(( now - ${last:-0} )) -lt 86400 ] || return 1
  n=$(cat "$ASKED.$dev" 2>/dev/null)
  [ "${n:-0}" -lt 3 ] || return 1
  echo $(( ${n:-0} + 1 )) > "$ASKED.$dev"
  log "$dev: NetworkManager asked for the password of $(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null) again, which it has: joining it again"
  join_net "$uuid" "$dev" 45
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
  case "$(state "$1")" in [7-9]0|100) return 1 ;; esac   # (on an access point, its address to come, or on it by now)
  [ "$(age "$REPLUGGED")" -ge "${3:-1800}" ] || return 1
  port=$(dirname "$(readlink -f "/sys/class/net/$1/device" 2>/dev/null)")
  [ -w "$port/authorized" ] || return 1
  touch "$REPLUGGED"
  log "the adapter ($1) ${4:-has been off a network for $2 minutes}: taken off its USB port and put back"
  echo 0 > "$port/authorized"
  sleep 2
  echo 1 > "$port/authorized"
}

# Whether the adapter has been on a network since the Pi started.
been_on() { # adapter
  journalctl -q --no-pager -o cat -b -u wpa_supplicant 2>/dev/null | grep -qF "$1: CTRL-EVENT-CONNECTED"
}

# A time, or when the adapter was last taken off USB and put back, if that was later: what went wrong before
# that doesn't count any more.
since_replug() { # time
  local r
  r=$(stat -c %Y "$REPLUGGED" 2>/dev/null || echo 0)
  echo $(( $1 > r ? $1 : r ))
}

# The adapter's handshakes with the router that failed since it went off a network ("4-Way Handshake
# failed": the router turned it away), when it has been on a network since the Pi started (the password
# it has works): 0 otherwise (a password changed, say: no use taking it off its USB port for that).
stuck_handshakes() { # adapter
  been_on "$1" || { echo 0; return; }
  journalctl -q --no-pager -o cat --since "@$(since_replug $(( now - $(how_long "$A_SINCE") )))" -u wpa_supplicant 2>/dev/null |
    grep -cF "$1: WPA: 4-Way Handshake failed"
}

# The adapter's joins that got no answer at all since it was last on an access point (the kernel's "timed
# out"): the router not answering, not a password turned away. (pi's adapter, 2026-12-21 to 23: off a
# network 139 times, with one only when the router itself was at fault: its restart at 05:10 on the 23rd, and
# its 5 GHz from 16:46 on.) One it asked to come back in a moment, still holding the adapter's join from before,
# was answered, though the kernel says the same of it then.
unanswered() { # adapter
  journalctl -q --no-pager -o cat -k -r --since "@$(since_replug $(( now - 900 )))" 2>/dev/null |
    awk -v a="$1: " 'index($0, a) == 1 {   # (the newest first)
        if (/: associated$/) exit
        if (/: authentication with .* timed out$/) n++
        else if (/: association with .* timed out$/) late = 1
        else if (/ rejected association temporarily/) late = 0
        else if (/: authenticate with /) { n += late; late = 0 }
      } END { print n + late }'
}

# How long the adapter has been asking for its address (seconds; by NetworkManager's log and the time since the Pi
# started, whatever the clock does meanwhile): 0 when it isn't.
asking() { # adapter
  local t up
  t=$(journalctl -q --no-pager -o short-monotonic -b -r -u NetworkManager 2>/dev/null |
    grep -m 1 -F "device ($1): state change:" | sed -n '/ -> ip-config /s/^\[ *\([0-9]*\)\..*/\1/p')
  read -r up _ < /proc/uptime
  echo $(( ${up%.*} - ${t:-${up%.*}} ))
}

# The adapter's saved network(s) of that name, the one NetworkManager joins first on top: its uuid, and the
# band it's kept to (a: 5 GHz; bg: 2.4 GHz; nothing: either).
house() { # adapter, the network's name
  local uuid
  nmcli -t -f AUTOCONNECT-PRIORITY,TIMESTAMP,UUID,TYPE connection show 2>/dev/null |
    sed -n 's/:802-11-wireless$//p' | sort -t: -k1,1nr -k2,2nr | cut -d: -f3 |
    while read -r uuid; do
      [ "$(nmcli -e no -g 802-11-wireless.ssid connection show uuid "$uuid" 2>/dev/null)" = "$2" ] && usable_on "$uuid" "$1" || continue
      echo "$uuid $(nmcli -g 802-11-wireless.band connection show uuid "$uuid" 2>/dev/null)"
    done
}

# Those of them kept to one band, kept to another from now on: the first one's uuid (1: none was).
keep_to() { # adapter, the network's name, the band they're kept to, the new one (nothing: either)
  local uuid band first=""
  while read -r uuid band; do
    [ "$band" = "$3" ] && nmcli connection modify uuid "$uuid" 802-11-wireless.band "$4" || continue
    [ -n "$first" ] || first=$uuid
  done < <(house "$1" "$2")
  [ -n "$first" ] && echo "$first"
}

# Whether the adapter sees a network on that band (in the list it has: each join looks first).
sees() { # adapter, the network's name, the band (on_band)
  nmcli -t -e no -f SSID,FREQ device wifi list ifname "$1" --rescan no 2>/dev/null | on_band "$2" "$3"
}

# 5 GHz given up there for now: let be for half an hour, twice as long each time it's given up again, at most
# four hours (a try that fails has the Pi off its network for some ten seconds).
five_off() { echo $(( $(cat "$FIVE_OFF" 2>/dev/null) + 1 )) > "$FIVE_OFF"; }
five_pause() { # (in seconds)
  local n
  n=$(cat "$FIVE_OFF" 2>/dev/null)
  echo $(( 900 << (${n:-1} < 4 ? ${n:-1} : 4) ))
}

# The house's network, where it's kept to 5 GHz on the adapter, joined on 2.4 GHz and kept there while 5 GHz is
# let be; where it can't be joined there either, on either band. (pi, 2026-12-23 16:46: the router's 5 GHz
# answered no join any more, though the devices on it stayed on it, and its 2.4 GHz was fine: the adapter,
# kept to 5 GHz, was off for three minutes, then wlan0 joined in its place, with no hotspot from then on.)
to_two() { # adapter, the network's name, what happened
  local a=$1 uuid name r
  uuid=$(keep_to "$a" "$2" a bg) || return 1
  five_off
  name=$(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null)
  log "$3: joining $name on 2.4 GHz (5 GHz tried again in $(( $(five_pause) / 60 )) minutes)"
  join_net "$uuid" "$a" 45 answer
  r=$?
  # (no answer to its first join there either: once more, one can get lost on the way: pi, 2026-12-24 01:03)
  [ "$r" != 9 ] || { join_net "$uuid" "$a" 45; r=$?; }
  [ "$r" != 0 ] || return 0
  case "$(state "$a")" in [7-9]0|100) return 0 ;; esac   # (on it, its address still to come)
  keep_to "$a" "$2" bg "" >/dev/null
  log "the adapter couldn't join $name on 2.4 GHz either: on either band now"
  return 1
}

# The house's network, kept to 2.4 GHz on the adapter for now, joined on either band again.
to_either() { # adapter, the network's name, what happened
  local uuid
  uuid=$(keep_to "$1" "$2" bg "") || return 1
  log "$3: joining $(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null) on either band"
  join_net "$uuid" "$1" 45
}

# The house's network, when the adapter is on it: its saved network (the uuid), the MHz it's on and its name,
# a line each.
at_house() { # adapter
  local uuid link ssid freq
  [ -s "$FIVE" ] || return 1
  uuid=$(nmcli -g GENERAL.CON-UUID device show "$1" 2>/dev/null)
  link=$(iw dev "$1" link 2>/dev/null)
  ssid=$(sed -n 's/^\s*SSID: //p' <<<"$link")
  freq=$(sed -n 's/^\s*freq: \([0-9]*\).*/\1/p' <<<"$link")
  [ -n "$uuid" ] && [ -n "$ssid" ] && [ -n "$freq" ] && grep -qxF -- "$ssid" "$FIVE" || return 1
  usable_on "$uuid" "$1" || return 1   # (wlan0's own by now, the adapter on it still: --travel run again)
  printf '%s\n' "$uuid" "$freq" "$ssid"
}

# On it on 2.4 GHz, but left on either band (to_two's and to_either's last way, or saved so from the desktop):
# kept to 2.4 GHz until it's tried on 5 GHz again (keep_five). wpa_supplicant is told at once too, without
# letting go of the network: it looks round by itself, every half minute where the signal is weak, and went over
# to the 5 GHz that answers no join each time (pi, 2026-12-24 01:05: off for 28 s of every 72).
hold_two() { # adapter
  local a=$1 at id told=""
  mapfile -t at < <(at_house "$a")
  [ "${at[1]:-4900}" -lt 4900 ] && [ -z "$(nmcli -g 802-11-wireless.band connection show uuid "${at[0]}" 2>/dev/null)" ] || return 0
  id=$(wpa_cli -i "$a" status 2>/dev/null | sed -n 's/^id=//p')
  [ -n "$id" ] && [ "$(wpa_cli -i "$a" set_network "$id" freq_list \
    "2412 2417 2422 2427 2432 2437 2442 2447 2452 2457 2462 2467 2472 2484" 2>/dev/null)" = OK ] && told=1
  nmcli connection modify uuid "${at[0]}" 802-11-wireless.band bg || return 0
  log "$(nmcli -g connection.id connection show uuid "${at[0]}" 2>/dev/null), the house's network on the adapter: kept to 2.4 GHz for now"
  [ -n "$told" ] || join_net "${at[0]}" "$a" 45
}

# The house's network, when that's what the adapter was joining last, kept to that band: its name.
joining() { # adapter, the band
  local uuid ssid
  [ -s "$FIVE" ] || return 1
  uuid=$(last_join "$1")
  [ -n "$uuid" ] && [ "$(nmcli -g 802-11-wireless.band connection show uuid "$uuid" 2>/dev/null)" = "$2" ] || return 1
  ssid=$(nmcli -e no -g 802-11-wireless.ssid connection show uuid "$uuid" 2>/dev/null)
  [ -n "$ssid" ] && grep -xF -- "$ssid" "$FIVE"
}

# The house's network where it couldn't be joined on the band it's kept to, and the adapter sees it on the
# other: on 2.4 GHz (to_two; its 5 GHz gone, say, or not back yet after the router's restart), or, kept to
# 2.4 GHz for now and that gone, on either again.
other_band() { # adapter
  local a=$1 ssid
  [ -s "$FIVE" ] || return 1
  while read -r ssid <&3; do
    if sees "$a" "$ssid" bg && to_two "$a" "$ssid" "the adapter ($a) can't join $ssid on 5 GHz"; then return 0; fi
    if sees "$a" "$ssid" a && to_either "$a" "$ssid" "the adapter ($a) can't join $ssid on 2.4 GHz"; then return 0; fi
  done 3< "$FIVE"
  return 1
}

# The user's devices that are in this house and in use, but reached by Tailscale only through a relay: their
# addresses on the adapter's network. (In this house: Tailscale knows them at an address on that network,
# and behind the same address outside as the Pi.)
RELAYED='
import ipaddress, json, sys
text, d = sys.stdin.read(), json.JSONDecoder()
status, end = d.raw_decode(text)
netmap = d.raw_decode(text[end:].lstrip())[0]
here = ipaddress.ip_interface(sys.argv[1])
def at(endpoint):
    return ipaddress.ip_address(endpoint.rsplit(":", 1)[0].strip("[]"))
outside = {a for a in map(at, status["Self"].get("Addrs") or []) if a.version == 4 and a.is_global}
relayed = {p["PublicKey"] for p in (status.get("Peer") or {}).values()
           if p.get("Online") and p.get("Active") and not p.get("CurAddr")}
for p in netmap.get("Peers") or []:
    ends = {at(e) for e in p.get("Endpoints") or []}
    if p.get("Key") in relayed and ends & outside:
        for a in sorted(e for e in ends if e.version == 4 and e in here.network and e != here.ip):
            print(a)
'
relayed() { # adapter
  local here
  timeout 10 tailscale status 2>/dev/null | grep -q 'active; relay' || return 0
  here=$(ip -4 -o addr show dev "$1" scope global 2>/dev/null | awk '{ print $4; exit }')
  [ -n "$here" ] || return 0
  { timeout 10 tailscale status --json; timeout 10 tailscale debug netmap; } 2>/dev/null | python3 -c "$RELAYED" "$here" 2>/dev/null
}

# Whether a device on that Wi-Fi's network is found there (it answers a ping, or at least where its address is).
found() { # Wi-Fi, address
  ping -n -q -c 3 -i 0.5 -W 1 -I "$1" "$2" >/dev/null 2>&1 && return 0
  ip -4 neigh show "$2" dev "$1" 2>/dev/null | grep -q lladdr
}

# On 5 GHz, a device in the house not found any more, so that Tailscale goes round by a relay to reach it, at
# every look for four minutes: joined on 2.4 GHz, where the adapter sees the network well enough. (pi,
# 2026-12-23: the router's 5 GHz stopped passing on what its devices send to all, the question for another's
# address among it, and a computer in the same house reached pi 0.2 s slower, by a relay, until pi was on
# 2.4 GHz.) If it isn't found there either, it isn't that: back on 5 GHz at the next look, and let be for half
# a day.
apart() { # adapter, its network's name
  local a=$1 ip lost="" since
  [ "$(age "$APART_OFF")" -ge 43200 ] || return 1
  for ip in $(relayed "$a"); do found "$a" "$ip" || lost="$lost $ip"; done
  [ -n "$lost" ] || { rm -f "$APART"; return 1; }
  [ "$(age "$APART")" -lt 120 ] || echo "$now" > "$APART"   # (its first look, or the last one too long ago)
  touch "$APART"
  since=$(cat "$APART")
  [ $(( now - ${since:-$now} )) -ge 240 ] || return 1
  rm -f "$APART"
  seen_on "$a" >/dev/null
  nmcli -t -e no -f SIGNAL,SSID,FREQ device wifi list ifname "$a" --rescan no 2>/dev/null |
    awk -F: '$1 >= 40' | cut -d: -f2- | on_band "$2" bg || return 1
  to_two "$a" "$2" "a device in the house doesn't find the adapter ($a) on 5 GHz any more, and goes round by a relay" || return 1
  for _ in 1 2 3 4 5; do
    for ip in $lost; do found "$a" "$ip" && return 0; done
  done
  touch "$APART_OFF"
  rm -f "$FIVE_OFF" "$FIVE_TRIED"
  log "it isn't found on 2.4 GHz either: back to 5 GHz"
}

# The house's network (FIVE: the one travel setup kept to 5 GHz on the adapter) kept so while the adapter
# is on it, even when it was saved again from the desktop's Wi-Fi menu (pi, 2026-12-21 18:32: saved there
# afresh, for that adapter only, on either band and 45 s for an address; the router moved it to 2.4 GHz two
# minutes later; the user: "Fix both"): given three minutes for its address as travel setup gives the
# adapter's networks, kept to 5 GHz while it's there, and on 2.4 GHz joined again on 5 GHz if the adapter
# sees the network there (looked for every ten minutes); if it can't join on 5 GHz, it's on 2.4 GHz again,
# and 5 GHz is let be for a while (five_pause).
keep_five() { # adapter
  local a=$1 at uuid ssid freq name band
  mapfile -t at < <(at_house "$a")
  uuid=${at[0]:-} freq=${at[1]:-} ssid=${at[2]:-}
  [ -n "$uuid" ] || return 0
  name=$(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null)
  if [ "$(nmcli -g ipv4.dhcp-timeout connection show uuid "$uuid" 2>/dev/null)" != 180 ]; then
    nmcli connection modify uuid "$uuid" ipv4.dhcp-timeout 180 &&
      log "$name, the house's network on the adapter: given three minutes for its address"
  fi
  [ "$(age "$FIVE_OFF")" -ge "$(five_pause)" ] || return 0
  band=$(nmcli -g 802-11-wireless.band connection show uuid "$uuid" 2>/dev/null)
  if [ "$freq" -ge 4900 ]; then
    # (an hour after the last pause: the next one is half an hour again)
    [ "$(age "$FIVE_OFF")" -lt $(( $(five_pause) + 3600 )) ] || rm -f "$FIVE_OFF"
    if [ "$band" != a ]; then
      nmcli connection modify uuid "$uuid" 802-11-wireless.band a && log "$name, the house's network on the adapter: kept to 5 GHz"
    fi
    apart "$a" "$ssid"
    return 0
  fi
  [ "$(age "$FIVE_TRIED")" -ge 600 ] || return 0
  touch "$FIVE_TRIED"
  seen_on "$a" | on_band "$ssid" a || return 0
  [ "$band" = a ] || nmcli connection modify uuid "$uuid" 802-11-wireless.band a || return 0
  log "the adapter is on $name on 2.4 GHz: joining it again on 5 GHz"
  join_net "$uuid" "$a" 60 answer && return 0
  to_two "$a" "$ssid" "the adapter couldn't join $name on 5 GHz" || join_net "$uuid" "$a" 60 || true
}

# As a travel router: the adapter's network shared on wlan0's hotspot. 0: done; 1: wlan0 as
# without the adapter (below).
travel() { # adapter
  local a=$1 st off uuid r info silent what ssid
  st=$(state "$a")
  case "$st" in [7-9]0|100) hold_two "$a" ;; esac   # (its address still to come too: one that goes off meanwhile gets none)
  if [ "$st" = 100 ]; then
    rm -f "$A_SINCE" "$ASKED.$a"
    # wlan0 took over from it (below), and is on a network: a minute on its own first, before wlan0 leaves that.
    if [ -f "$TOOK" ] && on_network && [ "$(how_long "$TOOK")" -lt 60 ]; then return 1; fi
    rm -f "$TOOK"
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
    # (off it again, its try at 5 GHz and the way back both failed, say: wlan0 left on its own network)
    if on_network && [ "$(state "$a")" != 100 ]; then return 1; fi
    hotspot_on "the adapter is on a network" || reload_if_stuck
    return 0
  fi
  off=$(how_long "$A_SINCE")
  [ ! -s "$TOOK" ] || : > "$TOOK"   # (off again: its minute starts over)
  # Moved off by the router (moved_off, above): joined again at once.
  uuid=$(moved_off "$a")
  r=$?
  if [ "$r" = 0 ] && nmcli --wait 30 connection up uuid "$uuid" ifname "$a" >/dev/null 2>&1; then
    log "the adapter joined $(nmcli -g connection.id connection show uuid "$uuid" 2>/dev/null) again at once: the router moved it to its other band, and the move failed"
    return 0
  fi
  # The house's network, kept to one band: no answer from its router at all to a join there, or no address from
  # it within a minute and a half (it has three): on its 2.4 GHz at once (to_two), or, kept to that for now and
  # seen on 5 GHz, on either.
  silent=$(unanswered "$a")
  what=""
  if [ "$silent" -ge 1 ]; then what="the router doesn't answer the adapter ($a)"
  elif [ "$st" = 70 ] && [ "$(asking "$a")" -ge 90 ]; then what="the adapter ($a) gets no address"; fi
  if [ -n "$what" ]; then
    if ssid=$(joining "$a" a) && to_two "$a" "$ssid" "$what on 5 GHz"; then return 0; fi
    if ssid=$(joining "$a" bg) && sees "$a" "$ssid" a && to_either "$a" "$ssid" "$what on 2.4 GHz"; then return 0; fi
  fi
  # Its password asked for again, though it has it (asked_again, above): joined again at once.
  asked_again "$a" && return 0
  # Its handshakes turned away again and again, on a network it has been on: the adapter stuck, not
  # the router (pi's RTL8822BU, 2026-12-21 17:34: after missed beacons, every try turned away for 12
  # minutes, 19 of them, until it was taken off its USB port and put back at ten minutes, and on the
  # network 10 s later): taken off its USB port and put back after two, at most every five minutes.
  if [ "$(stuck_handshakes "$a")" -ge 2 ] &&
     replug "$a" $(( off / 60 )) 300 "had its handshake with the router turned away again and again"; then
    [ -f "$UPLINK" ] && return 0
    return 1
  fi
  # Four joins in a row that got no answer, the house's network's other band no help (above): stuck too.
  if [ "$silent" -ge 4 ] && been_on "$a" &&
     replug "$a" $(( off / 60 )) 300 "got no answer to its last $silent joins"; then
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
      other_band "$a" && return 0
    fi
    [ -f "$UPLINK" ] && return 0   # (it was the way out: its three minutes first)
    return 1
  fi
  # Off a network for three minutes: wlan0 the way out again, the adapter tried every three minutes
  # (and after ten, taken off its USB port and put back, at most every half hour).
  if [ -f "$UPLINK" ]; then
    rm -f "$UPLINK"
    : > "$TOOK"
    log "the adapter ($a) has been off a network for $(( off / 60 )) minutes: wlan0 joins one itself"
    if active && ! hotspot_mode; then
      nmcli connection down "$CON" >/dev/null 2>&1
      join_known && return 0
      if [ "$IN_RANGE" = 1 ]; then hotspot_on "the network it knows here didn't take wlan0 either"
      else hotspot_on "no network it knows in range of wlan0 either"; fi
      return 0
    fi
  elif [ "$(age "$A_LOOKED")" -ge 180 ]; then
    touch "$A_LOOKED"
    [ "$off" -ge 600 ] && replug "$a" $(( off / 60 )) && return 0
    join_known "$a" && return 0
    other_band "$a" && return 0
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
  rm -f "$SINCE" "$ASKED.$IF"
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
  why="no known network in range"
  if [ "$IN_RANGE" = 1 ]; then
    if [ "$(cat "$ASKED.$IF" 2>/dev/null || echo 0)" -lt 3 ]; then  # (tried again for three minutes first, below)
      echo "$now" > "$SINCE"
      log "a network it knows is in range but didn't take it: trying again"
      exit 0
    fi
    why="the network it knows here wants another password"
  fi
  hotspot_on "$why"
  exit 0
fi

# No network and no hotspot. NetworkManager joining one: that first; and one it says it's on (100,
# connected), left alone: joining it again only knocked the Pi off it (pi, 2026-11-20 14:49, when
# iw didn't see the link for a moment).
# (Waiting for a password it has: joined again at once. The time it waits counts as without a network, below:
# with a desktop on, two minutes each time.)
if [ "$(state "$IF")" = 60 ]; then
  how_long "$SINCE" >/dev/null
  if asked_again "$IF"; then rm -f "$SINCE"; exit 0; fi
fi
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
elif asked_again "$IF"; then   # (NetworkManager gave up on it for want of a password it has)
  rm -f "$SINCE"
  exit 0
fi
off=$(how_long "$SINCE")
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
  # (One whose password was asked for three times before: half a minute less. With a desktop on, NetworkManager's
  # two minutes of waiting for someone to type it are just over then, and one more try would start them again.)
  why="no network" most=180
  if [ "$IN_RANGE" = 1 ] && [ "$(cat "$ASKED.$IF" 2>/dev/null || echo 0)" -ge 3 ]; then
    why="the network it knows here wants another password" most=150
  fi
  if [ "$IN_RANGE" = 1 ] && [ "${1:-}" != now ] && [ $off -lt $most ]; then
    log "a network it knows is in range but didn't take it: trying again"
    exit 0
  fi
  hotspot_on "$why"
fi
SCRIPT
if ! bash -n "$BIN.new"; then
  rm -f "$BIN.new"
  echo "This copy of hotspot-setup.sh is damaged: nothing is changed." >&2
  exit 1
fi
chmod 755 "$BIN.new"
mv -f "$BIN.new" "$BIN"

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
hold_keeper
if [ -n "${UPDATE:-}" ]; then
  BAND=$(nmcli -g 802-11-wireless.band connection show "$CON")
  CH=$(nmcli -g 802-11-wireless.channel connection show "$CON")
  if [ "$MODE" = travel ] && [ ! -f "$TRAVEL" ]; then BAND=a CH=36; fi
  case "$BAND" in a) [ "${CH:-0}" -gt 14 ] 2>/dev/null || CH=36 ;; *) BAND=bg; [ "${CH:-0}" -ge 1 ] && [ "${CH:-0}" -le 14 ] 2>/dev/null || CH=6 ;; esac
  # Its settings as a new one's (its name and password stay); on again at once if it was on (not as a travel
  # router ends: wlan0 joins its own network then, and the keeper, run as the hotspot goes off, leaves it to).
  if [ "$MODE" = no-travel ]; then
    rm -f "$TRAVEL" /run/hand-tracker-hotspot.travel
    free_five || true
    rm -f "$FIVE"
  fi
  WAS_ON=$(nmcli -t -f NAME connection show --active | grep -xF "$CON" || true)
  nmcli connection down "$CON" >/dev/null 2>&1 || true
  nmcli connection modify "$CON" connection.interface-name "$IF" 802-11-wireless.band "$BAND" 802-11-wireless.channel "$CH" "${SECURITY[@]}"
  if [ -n "$WAS_ON" ] && [ "$MODE" != no-travel ]; then nmcli --wait 20 connection up "$CON" ifname "$IF" >/dev/null 2>&1 || true; fi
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

# The saved Wi-Fi networks join on wlan0 (not a travel router's adapter's copies, kept to "wlx*"; and on an
# update of a travel router, one saved for either Wi-Fi since is left so: the adapter joins it too).
if [ "$MODE" != update ] || [ ! -f "$TRAVEL" ]; then
  nmcli -t -f UUID,TYPE connection show | sed -n 's/:802-11-wireless$//p' | while read -r n; do
    [ "$(nmcli -g connection.id connection show "$n")" != "$CON" ] || continue
    if [ -z "$(nmcli -g connection.interface-name connection show "$n")" ] && [ -z "$(nmcli -g match.interface-name connection show "$n")" ]; then
      # (the house's, kept to one band while the adapter was on it: on either again)
      band=()
      if [ -s "$FIVE" ] && grep -qxF -- "$(nmcli -e no -g 802-11-wireless.ssid connection show "$n")" "$FIVE"; then band=(802-11-wireless.band ""); fi
      nmcli connection modify "$n" connection.interface-name "$IF" "${band[@]}"
    fi
  done
fi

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
elif [ -f "$TRAVEL" ] && [ ! -s "$FIVE" ]; then
  # (a travel router set up before the house's network was written down: the network it's on now)
  five_setup
fi
let_keeper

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
  # the hotspot now (it's on again already where it was on).
  for _ in $(seq 30); do
    iw dev "$IF" link 2>/dev/null | grep -q freq: && break
    [ "$(nmcli -g GENERAL.CONNECTION device show "$IF" 2>/dev/null)" != "$CON" ] || break
    sleep 1
  done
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
    if [ -s /run/hand-tracker-hotspot.travel ] && [ "$(nmcli -g GENERAL.STATE device show "$A" 2>/dev/null | cut -d' ' -f1)" = 100 ]; then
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
