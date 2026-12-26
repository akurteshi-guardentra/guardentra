#!/bin/bash
# GuardEntra #73 ClamAV VM startup (idempotent). Logs to the serial console / journal.
set -euo pipefail
if ! dpkg -s clamav-daemon >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y clamav-daemon clamav-freshclam
fi
MEM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$MEM_MB" -lt 2500 ] && [ ! -f /swapfile ]; then
  fallocate -l 3G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
CONF=/etc/clamav/clamd.conf
setopt() { if grep -q "^$1 " "$CONF"; then sed -i "s|^$1 .*|$1 $2|" "$CONF"; else echo "$1 $2" >> "$CONF"; fi; }
setopt TCPSocket 3310
setopt TCPAddr 0.0.0.0
setopt StreamMaxLength 30M
setopt MaxFileSize 30M
setopt MaxScanSize 60M
if [ "$MEM_MB" -lt 2500 ]; then setopt ConcurrentDatabaseReload no; fi
sed -i 's|^Checks .*|Checks 12|' /etc/clamav/freshclam.conf || true
# Debian starts clamd through clamav-daemon.socket (socket activation). In that mode clamd only uses the sockets
# systemd passes in (the local unix socket) and ignores TCPSocket above, so the socket unit itself must also
# listen on tcp:3310. Fixed 19 Dec 2026 after 04-VERIFY showed "listen 3310: NO".
mkdir -p /etc/systemd/system/clamav-daemon.socket.d
cat > /etc/systemd/system/clamav-daemon.socket.d/guardentra-tcp.conf <<'EOF'
[Socket]
ListenStream=0.0.0.0:3310
EOF
systemctl daemon-reload
systemctl enable --now clamav-freshclam
# clamd's unit only starts once BOTH main and daily databases exist (otherwise systemd skips it silently).
for i in $(seq 1 90); do
  if ls /var/lib/clamav/main.c?d >/dev/null 2>&1 && ls /var/lib/clamav/daily.c?d >/dev/null 2>&1; then break; fi
  sleep 10
done
systemctl enable clamav-daemon
# Stop service + socket together so the socket comes back with the 3310 listener from the drop-in.
systemctl stop clamav-daemon.service clamav-daemon.socket || true
systemctl start clamav-daemon.socket
systemctl start clamav-daemon.service
for i in $(seq 1 60); do
  if systemctl is-active --quiet clamav-daemon && ss -ltn | grep -q ':3310 '; then exit 0; fi
  sleep 10
done
echo 'GuardEntra: clamav-daemon not active or not listening on 3310' >&2
exit 1