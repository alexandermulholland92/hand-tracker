# VITURE's XR glasses: which way your head is turned comes over their USB (a HID device, which only
# root may read until a rule says otherwise), for the Glasses view. The rule goes away when Hand
# Tracker is removed. Glasses that are already plugged in get it at once.
# (Appended to electron-builder's own after-install script by scripts/dist.js.)
mkdir -p /lib/udev/rules.d
cat > /lib/udev/rules.d/80-hand-tracker-viture.rules <<'RULES'
# VITURE's XR glasses (their head tracking), for Hand Tracker (removed with it)
KERNEL=="hidraw*", ATTRS{idVendor}=="35ca", MODE="0666"
RULES
if hash udevadm 2>/dev/null; then
  udevadm control --reload-rules || true
  udevadm trigger --subsystem-match=hidraw || true
fi
