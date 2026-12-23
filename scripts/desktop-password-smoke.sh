#!/bin/sh
# CI only (Linux, root, systemd): the .deb updates itself behind the password prompt a real desktop shows.
# polkit asks through the desktop's own agent, and only inside a login session: this makes a user with a
# password, opens a session for them the way a login does, and runs scripts/desktop-update-smoke.mjs in it.
#   sudo sh scripts/desktop-password-smoke.sh <folder with the two .deb and the .sig> <node> <screenshot>
set -eu
packages=$1
node=$2
shot=$3
here=$(cd "$(dirname "$0")/.." && pwd)
password=$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
useradd -m -s /bin/bash -G sudo cairn-smoke
echo "cairn-smoke:$password" | chpasswd
# For the script's own steps (installing the first version); pkexec does not read it.
echo 'cairn-smoke ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/cairn-smoke
chmod 440 /etc/sudoers.d/cairn-smoke
agent=$(ls /usr/libexec/polkit-mate-authentication-agent-1 /usr/lib/*/polkit-mate/polkit-mate-authentication-agent-1 2>/dev/null | head -1)
[ -n "$agent" ] || { echo 'No polkit agent (package mate-polkit)'; exit 1; }
cat > /home/cairn-smoke/session.sh <<'INNER'
export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
openbox & "$AGENT" & tauri-driver > "$HOME/driver.log" 2>&1 &
sleep 3
"$NODE" "$HERE/scripts/desktop-update-smoke.mjs" --from "$PACKAGES/Cairn_90.0.0_amd64.deb" --to "$PACKAGES/Cairn_90.0.1_amd64.deb" --version 90.0.1 --shot "$HOME/update.png" --password "$PASSWORD"
INNER
set +e
systemd-run --wait --pipe --collect --quiet -p PAMName=login -p User=cairn-smoke -p WorkingDirectory=/home/cairn-smoke \
  -E "HERE=$here" -E "NODE=$node" -E "PACKAGES=$packages" -E "AGENT=$agent" -E "PASSWORD=$password" -E PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin -E LANG=C.UTF-8 \
  xvfb-run -a -s '-screen 0 1440x960x24' dbus-run-session -- bash /home/cairn-smoke/session.sh
code=$?
mkdir -p "$(dirname "$shot")"
for part in '' -refused -password; do [ -f "/home/cairn-smoke/update$part.png" ] && cp "/home/cairn-smoke/update$part.png" "${shot%.png}$part.png"; done
[ "$code" -eq 0 ] || tail -n 20 /home/cairn-smoke/driver.log /home/cairn-smoke/.cairn/hub/service.log
exit "$code"
