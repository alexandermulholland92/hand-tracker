#!/bin/bash
# network-tuning.sh — keeps a Raspberry Pi (or another Linux computer) running Hand Tracker
# reachable over Tailscale while it's busy on the network (copying recordings, Jellyfin, a
# download), and fixes a one-way Tailscale tunnel on Wi-Fi. Run it once:
#     sudo bash network-tuning.sh            # set up
#     sudo bash network-tuning.sh --remove   # take it away
#
# Three things, all kept after a restart:
#  - BBR for TCP (with fq): a big transfer stops filling the Wi-Fi's queues, so everything else
#    waiting behind it (Tailscale's packets, remote recording's page) isn't held up for seconds.
#  - Tailscale's packets first on Wi-Fi: they're marked as urgent (DSCP EF), which the Wi-Fi
#    sends in its faster queue, ahead of bulk traffic.
#  - No IPv6 on wlan0: with it, a Pi on some networks gets a Tailscale tunnel that only works
#    one way ("tailscale ping" answers, but SSH and web pages time out). Tailscale then uses
#    IPv4, which works. It's off in the saved Wi-Fi networks themselves (what each had is kept,
#    and --remove gives it back), on a travel router's USB Wi-Fi adapter too (wlan1 or wlx...:
#    pi/hotspot-setup.sh --travel). The Pi's hotspot and Ethernet keep their IPv6. So does a network
#    the Wi-Fi recovery (pi/wifi-watchdog.sh) switches IPv6 on for while its router passes nothing
#    over IPv4 (the router at home hangs that way: pi, 2026-12-01), until it switches it off again.
set -euo pipefail

SYSCTL=/etc/sysctl.d/90-hand-tracker-network.conf
MODULE=/etc/modules-load.d/hand-tracker-network.conf
RULES=/etc/hand-tracker/network.nft
UNIT=/etc/systemd/system/hand-tracker-network.service
DISPATCH=/etc/NetworkManager/dispatcher.d/91-hand-tracker-wlan0-ipv6
SAVED=/etc/hand-tracker/wlan0-ipv6   # the saved Wi-Fi networks it took IPv6 off, and what they had (the dispatcher's too)
TABLE="inet hand_tracker_net"

if [ "$(id -u)" != 0 ]; then
  echo "Run it with sudo: sudo bash $0" >&2
  exit 1
fi

if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now hand-tracker-network.service >/dev/null 2>&1 || true
  nft delete table $TABLE >/dev/null 2>&1 || true
  if [ -f "$SAVED" ]; then
    while read -r uuid method; do nmcli connection modify "$uuid" ipv6.method "$method" >/dev/null 2>&1 || true; done < "$SAVED"
  fi
  rm -f "$SYSCTL" "$MODULE" "$RULES" "$UNIT" "$DISPATCH" "$SAVED"
  rmdir /etc/hand-tracker 2>/dev/null || true
  systemctl daemon-reload
  echo cubic > /proc/sys/net/ipv4/tcp_congestion_control
  echo fq_codel > /proc/sys/net/core/default_qdisc
  [ -e /proc/sys/net/ipv6/conf/wlan0/disable_ipv6 ] && echo 0 > /proc/sys/net/ipv6/conf/wlan0/disable_ipv6
  # (the Wi-Fi network joined now as it's saved, with its IPv6)
  [ "$(nmcli -g GENERAL.STATE device show wlan0 2>/dev/null | cut -d' ' -f1)" = 100 ] && nmcli device reapply wlan0 >/dev/null 2>&1 || true
  echo "Network tuning is gone (TCP back to cubic, no marking, IPv6 on wlan0 again)."
  exit 0
fi

command -v nft >/dev/null || { echo "This needs nft (sudo apt install nftables)." >&2; exit 1; }
if ! modprobe tcp_bbr 2>/dev/null && ! grep -qw bbr /proc/sys/net/ipv4/tcp_available_congestion_control; then
  echo "This computer's kernel has no BBR." >&2
  exit 1
fi

# Tailscale's own UDP port (41641 unless set otherwise for tailscaled).
PORT=$( (. /etc/default/tailscaled 2>/dev/null; echo "${PORT:-41641}") )
case "$PORT" in ''|*[!0-9]*) PORT=41641 ;; esac

# BBR and fq, now and at every start.
echo tcp_bbr > "$MODULE"
cat > "$SYSCTL" <<EOF
# Hand Tracker (pi/network-tuning.sh)
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.ipv6.conf.wlan0.disable_ipv6 = 1
EOF
echo fq > /proc/sys/net/core/default_qdisc
echo bbr > /proc/sys/net/ipv4/tcp_congestion_control
# (the Wi-Fi's own queue takes fq now; the others when they next come up)
[ -e /sys/class/net/wlan0 ] && tc qdisc replace dev wlan0 root fq 2>/dev/null || true

# Tailscale's packets marked urgent, by a table of Hand Tracker's own (Tailscale's own rules
# are left alone).
mkdir -p /etc/hand-tracker
cat > "$RULES" <<EOF
#!/usr/sbin/nft -f
# Hand Tracker (pi/network-tuning.sh): Tailscale's packets first on Wi-Fi.
table $TABLE
delete table $TABLE
table $TABLE {
  chain out {
    type filter hook output priority mangle; policy accept;
    udp sport $PORT ip dscp set ef
    udp sport $PORT ip6 dscp set ef
  }
}
EOF
cat > "$UNIT" <<EOF
[Unit]
Description=Hand Tracker: Tailscale's packets first on Wi-Fi
After=network-pre.target
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f $RULES
ExecStop=/usr/sbin/nft delete table $TABLE

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable hand-tracker-network.service >/dev/null 2>&1
systemctl restart hand-tracker-network.service

# No IPv6 on wlan0: the sysctl above when wlan0 appears, and NetworkManager told, in each saved
# Wi-Fi network (it turns IPv6 back on when it joins one, and if it's only switched off under it,
# it keeps trying to add an address, a warning every few seconds). In the saved network, not only
# where it's running: one changed only there reads as changed since it was joined, and after a
# dropped connection NetworkManager then won't use its saved password to join again (it gives up,
# until the hotspot's keeper joins it a minute later). A network saved later is done when it's
# first joined.
cat > "$DISPATCH" <<'EOF'
#!/bin/sh
# Hand Tracker (pi/network-tuning.sh): no IPv6 on wlan0, in the saved Wi-Fi network it joins (and on a
# travel router's USB Wi-Fi adapter beside it: wlan1, wlx..., the same).
#   91-hand-tracker-wlan0-ipv6 wlan0 saved UUID   that saved network without IPv6 (network-tuning.sh)
# Except the network FALLBACK names: the Wi-Fi recovery (pi/wifi-watchdog.sh) switched IPv6 on for it
# while its router passes nothing over IPv4, and switches it off again itself.
PATH=/usr/sbin:/usr/bin:/sbin:/bin
SAVED=/etc/hand-tracker/wlan0-ipv6
FALLBACK=/var/lib/hand-tracker-wifi-watchdog/ipv6-fallback
fallback() { [ -n "$1" ] && head -n 1 "$FALLBACK" 2>/dev/null | grep -qxF -- "$1"; }
# A saved network without IPv6, what it had kept for network-tuning.sh --remove (false: no change).
no_ipv6() {
  fallback "$1" && return 1
  was=$(nmcli -g ipv6.method connection show "$1" 2>/dev/null)
  [ -n "$was" ] && [ "$was" != disabled ] || return 1
  grep -q "^$1 " "$SAVED" 2>/dev/null || echo "$1 $was" >> "$SAVED"
  nmcli connection modify "$1" ipv6.method disabled
}
case "$1" in wlan[0-9]*|wlx*) ;; *) exit 0 ;; esac
SYS=/proc/sys/net/ipv6/conf/$1/disable_ipv6
case "$2" in
  pre-up) fallback "$CONNECTION_UUID" || { [ ! -e "$SYS" ] || echo 1 > "$SYS"; } ;;
  up) if no_ipv6 "$CONNECTION_UUID"; then
        nmcli device reapply "$1" >/dev/null 2>&1 || { [ ! -e "$SYS" ] || echo 1 > "$SYS"; }
      fi ;;
  saved) no_ipv6 "$3" || true ;;
esac
EOF
chmod 755 "$DISPATCH"
# The Wi-Fi networks saved now (the hotspot has none already), then the Wi-Fi as it's running: wlan0,
# and a travel router's USB Wi-Fi adapter beside it (pi/hotspot-setup.sh --travel); not the hotspot.
nmcli -t -f UUID,TYPE connection show | sed -n 's/:802-11-wireless$//p' | while read -r uuid; do
  "$DISPATCH" wlan0 saved "$uuid" >/dev/null
done
for dev in $(nmcli -t -f DEVICE,TYPE device | sed -n 's/:wifi$//p'); do
  case "$dev" in wlan[0-9]*|wlx*) ;; *) continue ;; esac
  [ "$(nmcli -g GENERAL.CONNECTION device show "$dev" 2>/dev/null)" != "Hand Tracker hotspot" ] || continue
  sys=/proc/sys/net/ipv6/conf/$dev/disable_ipv6
  if [ "$(nmcli -g GENERAL.STATE device show "$dev" 2>/dev/null | cut -d' ' -f1)" = 100 ]; then
    nmcli device reapply "$dev" >/dev/null 2>&1 || { [ ! -e "$sys" ] || echo 1 > "$sys"; }
  elif [ -e "$sys" ]; then
    echo 1 > "$sys"
  fi
done

echo
echo "Network tuning is on: TCP $(cat /proc/sys/net/ipv4/tcp_congestion_control), Tailscale's port $PORT marked urgent, IPv6 on wlan0 $( [ "$(cat /proc/sys/net/ipv6/conf/wlan0/disable_ipv6 2>/dev/null)" = 1 ] && echo off || echo "not found (no wlan0)")."
echo "Tailscale may take a few seconds to find its way again over IPv4."
