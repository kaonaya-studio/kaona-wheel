#!/bin/bash
# Builds a native Debian / Ubuntu package (.deb) for Kaona Wheel (X11 + Wayland + Logitech MX Master 3 HID++ 2.0)
#   bash scripts/build-linux-deb.sh            -> builds release/linux/kaona-wheel_<version>_<arch>.deb
#   bash scripts/build-linux-deb.sh --install  -> builds and installs via sudo dpkg -i + udev reload
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
RAW_ARCH="$(uname -m)"
if [ "$RAW_ARCH" = "aarch64" ] || [ "$RAW_ARCH" = "arm64" ]; then
  DEB_ARCH="arm64"
else
  DEB_ARCH="amd64"
fi

OUT_DIR="$ROOT/release/linux"
PKGROOT="$OUT_DIR/kaona-wheel_${VERSION}_${DEB_ARCH}"
INSTALL_DIR="$PKGROOT/opt/kaona-wheel"
DEB_FILE="$OUT_DIR/kaona-wheel_${VERSION}_${DEB_ARCH}.deb"

echo "1. Installation des dépendances & build frontend Kaona Wheel…"
npm ci --no-audit --no-fund
# Electron 45 no longer downloads its binary at install time: fetch it now.
[ -d node_modules/electron/dist ] || node node_modules/electron/install.js
npm run build

echo "2. Préparation de l’arborescence Debian (${DEB_ARCH})…"
rm -rf "$PKGROOT"
mkdir -p "$INSTALL_DIR"
mkdir -p "$PKGROOT/DEBIAN"
mkdir -p "$PKGROOT/usr/bin"
mkdir -p "$PKGROOT/usr/share/applications"
mkdir -p "$PKGROOT/usr/share/icons/hicolor/512x512/apps"
mkdir -p "$PKGROOT/usr/share/icons/hicolor/256x256/apps"
mkdir -p "$PKGROOT/etc/udev/rules.d"

# Copy Electron runtime + app resources
cp -R node_modules/electron/dist/* "$INSTALL_DIR/"
mv "$INSTALL_DIR/electron" "$INSTALL_DIR/kaona-wheel-bin"
chmod 755 "$INSTALL_DIR/kaona-wheel-bin"
if [ -f "$INSTALL_DIR/chrome-sandbox" ]; then
  chmod 4755 "$INSTALL_DIR/chrome-sandbox" || true
fi
rm -f "$INSTALL_DIR/resources/default_app.asar"

APP_STAGE="$OUT_DIR/app-stage"
rm -rf "$APP_STAGE"
mkdir -p "$APP_STAGE/native"
cp package.json "$APP_STAGE/"
cp -R electron dist build "$APP_STAGE/"
cp "$ROOT/native/wheel-hook-linux.py" "$APP_STAGE/native/wheel-hook-linux.py"
chmod 755 "$APP_STAGE/native/wheel-hook-linux.py"
node "$ROOT/scripts/pack-asar.mjs" "$APP_STAGE" "$INSTALL_DIR/resources/app.asar" --unpack native,build
rm -rf "$APP_STAGE"

# Electron fuses (no Node.js mode, app.asar only). Electron has no asar
# integrity check on Linux (macOS and Windows only): see scripts/apply-fuses.mjs.
# app.asar is protected by its root-owned install folder instead.
node "$ROOT/scripts/apply-fuses.mjs" linux "$INSTALL_DIR/kaona-wheel-bin"

# Launcher wrapper /usr/bin/kaona-wheel
cat > "$PKGROOT/usr/bin/kaona-wheel" << 'EOF'
#!/bin/bash
exec /opt/kaona-wheel/kaona-wheel-bin "$@"
EOF
chmod 755 "$PKGROOT/usr/bin/kaona-wheel"

# Icon (512x512 normalized Kaona Orb + 256x256 fallback) & Desktop Entry
if [ -f "$ROOT/build/icon.png" ]; then
  cp "$ROOT/build/icon.png" "$PKGROOT/usr/share/icons/hicolor/512x512/apps/kaona-wheel.png"
  cp "$ROOT/build/icon.png" "$PKGROOT/usr/share/icons/hicolor/256x256/apps/kaona-wheel.png"
fi

cat > "$PKGROOT/usr/share/applications/kaona-wheel.desktop" << EOF
[Desktop Entry]
Name=Kaona Wheel
Comment=Ultra-fast radial menu, Logitech MX Master 3 HID++ driver & Macro Studio
Comment[fr]=Menu radial ultra-rapide, Pilote Logitech MX Master 3 HID++ & Studio de Macros
Exec=/usr/bin/kaona-wheel %U
Icon=kaona-wheel
Terminal=false
Type=Application
Categories=Utility;Accessibility;
StartupWMClass=Kaona Wheel
EOF

# udev rule for non-root Logitech HID++ 2.0 (MX Master 3 Thumb Button + DPI) & evdev access on Wayland/X11
cat > "$PKGROOT/etc/udev/rules.d/99-kaona-wheel.rules" << 'EOF'
# Logitech HID++ receivers & Bluetooth mice (MX Master 3 / 3S) — grant active desktop user rw access.
# Logitech devices only (USB vendor id, then Bluetooth/uhid input id): never every
# input device, which would let any program of the session read all keyboards.
KERNEL=="hidraw*", ATTRS{idVendor}=="046d", MODE="0660", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="event*", ATTRS{idVendor}=="046d", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="event*", ATTRS{id/vendor}=="046d", MODE="0660", GROUP="input", TAG+="uaccess"
EOF

cat > "$PKGROOT/DEBIAN/control" << EOF
Package: kaona-wheel
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${DEB_ARCH}
Depends: python3, python3-evdev, xdotool, wmctrl, pulseaudio-utils, playerctl, libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1
Recommends: brightnessctl, xclip, wl-clipboard, x11-utils, zip, lsof, pavucontrol, imagemagick, grim, wtype, libayatana-appindicator3-1 | libappindicator3-1
Maintainer: ${KAONA_MAINTAINER:-Kaonaya <noreply@example.com>}
Description: Kaona Wheel — Menu radial, Pilote Logitech MX Master 3 HID++ & Studio de Macros
 Menu radial personnalisable ultra-rapide avec interception matérielle du bouton
 de pouce Logitech MX Master 3 (HID++ 2.0), contrôle DPI, switch audio PipeWire,
 intégrations Antigravity, Claude Code, Kaona Capture & DaVinci Resolve.
EOF

cat > "$PKGROOT/DEBIAN/postinst" << 'EOF'
#!/bin/bash
set -e
# Chromium's sandbox helper must be root-owned and setuid: the launcher no
# longer passes --no-sandbox.
if [ -f /opt/kaona-wheel/chrome-sandbox ]; then
  chown root:root /opt/kaona-wheel/chrome-sandbox || true
  chmod 4755 /opt/kaona-wheel/chrome-sandbox || true
fi
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules || true
  udevadm trigger || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
exit 0
EOF
chmod 755 "$PKGROOT/DEBIAN/postinst"

cat > "$PKGROOT/DEBIAN/postrm" << 'EOF'
#!/bin/bash
set -e
if [ "${1:-}" = "remove" ] || [ "${1:-}" = "purge" ]; then
  if command -v udevadm >/dev/null 2>&1; then
    udevadm control --reload-rules || true
    udevadm trigger || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications || true
  fi
fi
exit 0
EOF
chmod 755 "$PKGROOT/DEBIAN/postrm"

echo "3. Construction du paquet .deb : ${DEB_FILE}…"
dpkg-deb --build --root-owner-group "$PKGROOT" "$DEB_FILE"
rm -rf "$PKGROOT"
echo "✅ Paquet Ubuntu prêt : $DEB_FILE"

if [ "${1:-}" = "--install" ]; then
  echo "4. Installation sur Ubuntu…"
  sudo apt-get update -qq || true
  sudo apt-get install -y "$DEB_FILE"
  echo "✅ Kaona Wheel installé ! Lancez 'kaona-wheel' depuis le menu Applications ou le terminal."
fi
