#!/bin/bash
# Builds "Kaona Wheel.app" for macOS (Apple Silicon / Intel) directly from this repo on a Mac.
#   bash scripts/build-macos-app.sh            -> builds release/mac/Kaona Wheel.app + zip
#   bash scripts/build-macos-app.sh --install  -> also installs to /Applications/Kaona Wheel.app
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/homebrew/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
OUT="$ROOT/release/mac"
APP="$OUT/Kaona Wheel.app"
STAGE="$ROOT/release/mac-stage"

echo "1. Dépendances & compilation native Swift + Vite…"
npm ci --no-audit --no-fund
# Electron 45 no longer downloads its binary at install time: fetch it now.
[ -d node_modules/electron/dist ] || node node_modules/electron/install.js
npm run build

echo "2. Compilation du démon macOS CGEventTap (wheel-hook-macos)…"
if command -v swiftc >/dev/null 2>&1; then
  swiftc -O -framework Cocoa -framework ApplicationServices -framework CoreAudio -framework IOKit -framework ScreenCaptureKit "$ROOT/native/wheel-hook-macos.swift" -o "$ROOT/native/wheel-hook-macos"
  chmod +x "$ROOT/native/wheel-hook-macos"
  echo "✓ native/wheel-hook-macos compilé"
else
  echo "⚠ Xcode Command Line Tools (swiftc) absent — lancez 'xcode-select --install' pour activer le hook bas niveau."
fi

echo "3. Modules de production…"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp package.json package-lock.json "$STAGE/"
(cd "$STAGE" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)

echo "4. Assemblage du bundle ${APP} (app.asar + app.asar.unpacked)…"
rm -rf "$APP"
mkdir -p "$OUT"
cp -R node_modules/electron/dist/Electron.app "$APP"
RES="$APP/Contents/Resources"
rm -f "$RES/default_app.asar"

APP_STAGE="$STAGE/app-bundle"
mkdir -p "$APP_STAGE" "$APP_STAGE/native"
cp package.json "$APP_STAGE/"
cp -R electron dist build "$APP_STAGE/"
cp -R "$STAGE/node_modules" "$APP_STAGE/"
if [ -x "$ROOT/native/wheel-hook-macos" ]; then
  cp "$ROOT/native/wheel-hook-macos" "$APP_STAGE/native/wheel-hook-macos"
  chmod +x "$APP_STAGE/native/wheel-hook-macos"
fi
node "$ROOT/scripts/pack-asar.mjs" "$APP_STAGE" "$RES/app.asar" --unpack native,build

# Icône macOS .icns générée depuis le gabarit normalisé 512x512 (build/icon.png ou build/icon.icns)
ICON_SRC="$ROOT/build/icon.png"
if [ -f "$ICON_SRC" ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET="$STAGE/icon.iconset"
  mkdir -p "$ICONSET"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$ICON_SRC" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$ICON_SRC" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$RES/electron.icns"
elif [ -f "$ROOT/build/icon.icns" ]; then
  cp "$ROOT/build/icon.icns" "$RES/electron.icns"
fi

PL="$APP/Contents/Info.plist"
plutil -replace CFBundleName -string "Kaona Wheel" "$PL"
plutil -replace CFBundleDisplayName -string "Kaona Wheel" "$PL"
plutil -replace CFBundleIdentifier -string "fr.lucasmoreau.kaona.wheel" "$PL"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$PL"
plutil -replace CFBundleVersion -string "$VERSION" "$PL"
plutil -replace LSUIElement -bool false "$PL"
plutil -replace NSHumanReadableCopyright -string "Copyright © 2026 Kaonaya" "$PL"
plutil -replace NSAccessibilityUsageDescription -string "Kaona Wheel utilise l’Accessibilité macOS pour intercepter le bouton de votre souris MX Master 3 et ancrer vos fenêtres." "$PL"
plutil -replace NSAppleEventsUsageDescription -string "Kaona Wheel pilote le volume système, Finder, Spotify/Music et les applications créatives." "$PL"
plutil -replace NSScreenCaptureUsageDescription -string "Kaona Wheel utilise la capture d’écran macOS uniquement lorsque vous activez la pipette couleur." "$PL"

echo "5. Fuses Electron & intégrité app.asar (après Info.plist, avant la signature)…"
node "$ROOT/scripts/apply-fuses.mjs" macos "$APP"

# Developer ID + hardened runtime + entitlements (required for notarization):
# works from the Mac's Terminal only, the keychain refuses codesign over SSH.
# Otherwise ad hoc, without the hardened runtime (an ad hoc signed app under the
# hardened runtime cannot load Electron Framework: library validation).
# Notarize afterwards with: bash scripts/sign-notarize-macos.sh "$APP" --notarize-only
if ! bash "$ROOT/scripts/sign-notarize-macos.sh" "$APP" --sign-only >/dev/null 2>&1; then
  echo "Signature ad hoc locale (Developer ID indisponible ici : lancer ce script depuis le Terminal du Mac)…"
  codesign --force --deep -s - "$APP"
fi

(cd "$OUT" && ditto -c -k --sequesterRsrc --keepParent "Kaona Wheel.app" "Kaona-Wheel-${VERSION}-macOS.zip")
rm -rf "$STAGE"
echo "✅ $APP ($VERSION) + Kaona-Wheel-${VERSION}-macOS.zip prêts !"

if [ "${1:-}" = "--install" ]; then
  rm -rf "/Applications/Kaona Wheel.app"
  cp -R "$APP" "/Applications/Kaona Wheel.app"
  echo "✅ Installé dans /Applications/Kaona Wheel.app"
  echo "👉 Pensez à autoriser 'Kaona Wheel' dans Réglages Système → Confidentialité et sécurité → Accessibilité."
fi
