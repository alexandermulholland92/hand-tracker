#!/bin/bash
# tailscale-watchdog.sh — Tailscale started again when it stays offline although this Pi has a network
# (pi, 2026-11-14: after a restart the router moved it between 5 and 2.4 GHz four times in six minutes;
# Tailscale came back twice by itself, then stayed off until `sudo systemctl restart tailscaled`, as it
# had that morning too). Run it once:
#     sudo bash tailscale-watchdog.sh            # set up
#     sudo bash tailscale-watchdog.sh --remove   # take it away
#
# A timer looks once a minute, from 3 minutes after the Pi starts. Tailscale counts as offline when it
# isn't Running, says this Pi isn't online, or says it can't reach its coordination server, home relay
# or is logged out. When that has lasted 3 looks in a row while the Pi has a way out (a default route, IPv4 or IPv6),
# tailscaled is restarted; after a restart it waits at least 5 minutes before another. Each restart is
# written to the journal (journalctl -t hand-tracker-tailscale-watchdog). Without a network, or when
# Tailscale was turned off on purpose (tailscale down), it does nothing. Nor when nothing gets through to
# the internet at all (port 443 of 1.1.1.1 or 8.8.8.8 over the network's way out, or of their IPv6
# addresses): restarting tailscaled can't help then, and it comes back by itself once the internet does
# (pi, 2026-12-17 07:43 to 09:00: its router passed nothing on, and the 15 restarts didn't help; each one
# changed resolv.conf, which restarted Home Assistant). The Wi-Fi recovery joins the network again then.
set -euo pipefail

CHECK=/usr/local/sbin/hand-tracker-tailscale-watchdog
UNIT=/etc/systemd/system/hand-tracker-tailscale-watchdog
STATE=/run/hand-tracker-tailscale-watchdog

if [ "$(id -u)" != 0 ]; then
  echo "Run it with sudo: sudo bash $0" >&2
  exit 1
fi

if [ "${1:-}" = "--remove" ]; then
  systemctl disable --now hand-tracker-tailscale-watchdog.timer >/dev/null 2>&1 || true
  rm -f "$UNIT.timer" "$UNIT.service" "$CHECK"
  rm -rf "$STATE"
  systemctl daemon-reload
  echo "Removed."
  exit 0
fi

# (Written beside the one in use, and put in its place only when it's whole.)
cat > "$CHECK.new" <<'EOF'
#!/bin/bash
# hand-tracker-tailscale-watchdog: one look (pi/tailscale-watchdog.sh). Restarts tailscaled after 3
# offline looks in a row while there's a default route (IPv4 or IPv6) and the internet answers through
# it; at most once in 5 minutes.
STATE=${TS_WATCHDOG_STATE:-/run/hand-tracker-tailscale-watchdog}
mkdir -p "$STATE"
say() { logger -t hand-tracker-tailscale-watchdog "$*"; }
# Whether the internet answers through the way out (port 443 of two well-known addresses over the default
# route's device, IPv4 first, then IPv6): yes or no. (TS_WATCHDOG_INTERNET: the checks' answer instead.)
internet() {
  if [ -n "${TS_WATCHDOG_INTERNET:-}" ]; then echo "$TS_WATCHDOG_INTERNET"; return; fi
  python3 - <<'PY'
import re, socket, subprocess
for six, hosts in ((False, ("1.1.1.1", "8.8.8.8")), (True, ("2606:4700:4700::1111", "2001:4860:4860::8888"))):
    try:
        out = subprocess.run(["ip", "-6" if six else "-4", "route", "show", "default"], capture_output=True,
                             text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        continue
    m = re.search(r"\bdev (\S+)", out)
    if not m:
        continue
    for host in hosts:
        s = socket.socket(socket.AF_INET6 if six else socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, m.group(1).encode())
            s.settimeout(3)
            s.connect((host, 443))
            print("yes")
            raise SystemExit
        except OSError:
            pass
        finally:
            s.close()
print("no")
PY
}
# (a way out over IPv6 counts too: the Wi-Fi recovery's IPv6 fallback, the router's IPv4 out)
if ! { ip -4 route show default; ip -6 route show default; } 2>/dev/null | grep -q .; then
  echo 0 > "$STATE/bad"; exit 0          # (no network: nothing Tailscale could do)
fi
json=$(timeout 10 tailscale status --json 2>/dev/null) || json=""
verdict=$(printf '%s' "$json" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("bad no answer from tailscaled"); sys.exit()
state = d.get("BackendState")
if state == "Stopped":
    print("off"); sys.exit()           # (tailscale down: on purpose)
# (what its server passes on, "The coordination server is reporting a health issue: ...", came through it)
health = " ".join(h for h in (str(h).lower() for h in d.get("Health") or []) if "coordination server is reporting" not in h)
if state != "Running":
    print("bad state " + str(state))
elif not (d.get("Self") or {}).get("Online"):
    print("bad this Pi not online")
elif any(w in health for w in ("coordination server", "logged out", "home derp", "not connected")):
    print("bad " + health[:120])
else:
    print("ok")
')
case "$verdict" in
  ok|off)
    echo 0 > "$STATE/bad"
    [ "$verdict" = ok ] && [ -e "$STATE/no-internet" ] && say "Tailscale online again"
    rm -f "$STATE/no-internet"
    exit 0 ;;
esac
bad=$(( $(cat "$STATE/bad" 2>/dev/null || echo 0) + 1 ))
echo "$bad" > "$STATE/bad"
[ "$bad" -lt 3 ] && exit 0
last=$(cat "$STATE/restarted" 2>/dev/null || echo 0)
now=$(date +%s)
[ $(( now - last )) -lt 300 ] && exit 0
if [ "$(internet)" != yes ]; then
  # (nothing gets through to the internet at all: restarting tailscaled can't help, and it comes back by
  #  itself once the internet does; the Wi-Fi recovery joins the network again meanwhile)
  if [ ! -e "$STATE/no-internet" ]; then
    say "Tailscale offline for $bad minutes (${verdict#bad }), but nothing gets through to the internet either: tailscaled isn't restarted (it can't help)"
    touch "$STATE/no-internet"
  fi
  echo 0 > "$STATE/bad"
  exit 0
fi
rm -f "$STATE/no-internet"
say "Tailscale offline for $bad minutes with a network (${verdict#bad }): restarting tailscaled"
echo "$now" > "$STATE/restarted"
echo 0 > "$STATE/bad"
systemctl restart tailscaled
EOF
if ! bash -n "$CHECK.new"; then
  rm -f "$CHECK.new"
  echo "This copy of tailscale-watchdog.sh is damaged: nothing is changed." >&2
  exit 1
fi
chmod 755 "$CHECK.new"
mv -f "$CHECK.new" "$CHECK"

cat > "$UNIT.service" <<EOF
[Unit]
Description=Hand Tracker: Tailscale started again when it stays offline with a network
After=tailscaled.service

[Service]
Type=oneshot
ExecStart=$CHECK
EOF

cat > "$UNIT.timer" <<EOF
[Unit]
Description=Hand Tracker: look at Tailscale once a minute

[Timer]
OnBootSec=3min
OnUnitActiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now hand-tracker-tailscale-watchdog.timer
echo "Set up: Tailscale is looked at once a minute (journalctl -t hand-tracker-tailscale-watchdog for restarts)."
