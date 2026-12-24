#!/bin/sh
# CI only: the packages on another distribution, in its own container (root there). Installs what a desktop of
# that distribution has, then opens the app and goes through its windows (scripts/desktop-ui-smoke-webdriver.mjs)
# as an ordinary user. Debian and Ubuntu get the .deb, with the dependencies their own archive gives it; the
# others get the AppImage, which carries its own WebKit: driver/WebKitWebDriver is the driver of that one.
#   docker run --rm -v "$PWD:/cairn" -v <tauri-driver>:/usr/local/bin/tauri-driver:ro debian:12 \
#     sh /cairn/scripts/desktop-distro-smoke.sh /cairn/packages /cairn/smoke/debian-12.png
set -eu
packages=$1
shot=$2
. /etc/os-release
echo "--- $PRETTY_NAME"
if command -v apt-get > /dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends xvfb xauth dbus-x11 > /dev/null
  # WebKit's driver has another name since Ubuntu 26.04.
  apt-get install -y -qq --no-install-recommends webkitgtk-webdriver > /dev/null 2>&1 \
    || apt-get install -y -qq --no-install-recommends webkit2gtk-driver > /dev/null
  apt-get install -y -qq --no-install-recommends "$packages"/*.deb > /dev/null
  dpkg-query -W cairn libwebkit2gtk-4.1-0
  app=/usr/bin/Cairn
  node=/usr/lib/Cairn/node/node
else
  dnf install -y -q xorg-x11-server-Xvfb xorg-x11-xauth dbus-x11 webkit2gtk4.1 mesa-dri-drivers fuse findutils util-linux > /dev/null
  rpm -q webkit2gtk4.1
  mkdir -p /opt/app
  cp "$packages"/*.AppImage /opt/app/Cairn.AppImage
  chmod 755 /opt/app/Cairn.AppImage
  (cd /opt/app && ./Cairn.AppImage --appimage-extract > /dev/null)
  # The driver runs on the libraries of the AppImage, without passing them on to what it starts.
  libraries=/opt/app/squashfs-root/usr/lib
  cp /cairn/driver/WebKitWebDriver /opt/app/WebKitWebDriver
  printf '#!/bin/sh\nexec /lib64/ld-linux-x86-64.so.2 --library-path %s:%s/x86_64-linux-gnu /opt/app/WebKitWebDriver "$@"\n' "$libraries" "$libraries" > /usr/local/bin/WebKitWebDriver
  chmod 755 /opt/app/WebKitWebDriver /usr/local/bin/WebKitWebDriver
  chmod -R a+rX /opt/app
  app=/opt/app/Cairn.AppImage
  node=/opt/app/squashfs-root/usr/lib/Cairn/node/node
fi
useradd -m tester
mkdir -p "$(dirname "$shot")"
cat > /tmp/window.sh <<'INNER'
export XDG_RUNTIME_DIR="$(mktemp -d)" WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
xvfb-run -a -s "-screen 0 1440x960x24" dbus-run-session -- sh -c '
  tauri-driver > /tmp/driver.log 2>&1 & driver=$!
  sleep 2
  "$NODE" /cairn/scripts/desktop-ui-smoke-webdriver.mjs --app "$APP" --shot /tmp/shots/window.png --timeout 120; code=$?
  kill $driver
  exit $code' || { code=$?; tail -n 20 /tmp/driver.log "$HOME/.cairn/hub/service.log"; exit "$code"; }
"$HOME/.local/bin/cairn" service status
"$HOME/.local/bin/cairn" service stop
INNER
mkdir -m 777 /tmp/shots
set +e
su tester -c "APP=$app NODE=$node APPIMAGE_EXTRACT_AND_RUN=1 sh /tmp/window.sh"
code=$?
for file in /tmp/shots/*; do [ -f "$file" ] && cp "$file" "${shot%.png}-$(basename "$file")"; done
exit $code
