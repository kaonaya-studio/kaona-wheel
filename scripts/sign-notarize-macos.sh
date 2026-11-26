#!/bin/bash
# Signs "Kaona Wheel.app" with Lucas's Developer ID under the hardened runtime,
# notarizes it with Apple and staples the ticket, then rebuilds the zip.
#
# Run it from the Mac's Terminal (the keychain refuses codesign over SSH):
#   bash scripts/sign-notarize-macos.sh "release/mac/Kaona Wheel.app"
# Notarization alone (no keychain needed, works over SSH), on an app already
# signed with the hardened runtime:
#   bash scripts/sign-notarize-macos.sh "release/mac/Kaona Wheel.app" --notarize-only
# Signature alone (used by build-macos-app.sh; fails over SSH, see above):
#   bash scripts/sign-notarize-macos.sh "release/mac/Kaona Wheel.app" --sign-only
#
# Notarization uses the App Store Connect API key of the Mac:
#   ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8 and ~/.appstoreconnect/issuer-id.txt
# (KEY_ID defaults to 54L9CM3G6L; override with ASC_KEY_ID=...). Nothing is printed
# from those files.
set -euo pipefail

APP="${1:-}"
MODE="${2:-}"
if [ -z "$APP" ] || [ ! -d "$APP" ]; then
  echo "Usage: bash scripts/sign-notarize-macos.sh \"<chemin>/Kaona Wheel.app\" [--notarize-only | --sign-only]"
  exit 2
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENT="$ROOT/build/entitlements.mac.plist"
APP="$(cd "$(dirname "$APP")" && pwd)/$(basename "$APP")"
OUT="$(dirname "$APP")"
VERSION="$(plutil -extract CFBundleShortVersionString raw "$APP/Contents/Info.plist")"
ZIP="$OUT/Kaona-Wheel-${VERSION}-macOS.zip"

# Deepest paths first: a bundle is only signed once everything inside it is.
deepest_first() { awk -F/ '{ print NF "\t" $0 }' | sort -rn | cut -f2-; }

if [ "$MODE" != "--notarize-only" ]; then
  if [ "${SIGN_TEST_ADHOC:-}" = "1" ]; then
    # Tests over SSH only: same walk, ad hoc signature, no Apple timestamp.
    ID="-"; TS="--timestamp=none"
  else
    ID="$(security find-identity -v -p codesigning | awk '/Developer ID Application/ {print $2; exit}')"
    TS="--timestamp"
  fi
  if [ -z "$ID" ]; then echo "Certificat Developer ID introuvable"; exit 1; fi
  echo "1. Signature (runtime renforcé, horodatage) avec ${ID}…"
  sign() { codesign --force --options runtime "$TS" --entitlements "$ENT" -s "$ID" "$1"; }
  # Every Mach-O file, wherever it is: --deep misses libraries in
  # Versions/A/Libraries, Squirrel's ShipIt and the daemon in app.asar.unpacked.
  find "$APP/Contents" -type f ! -path "$APP/Contents/MacOS/*" | deepest_first | while read -r f; do
    if file -b "$f" | grep -q "^Mach-O"; then sign "$f"; fi
  done
  # Then the nested bundles (helper apps, frameworks), then the app itself.
  find "$APP/Contents" -type d \( -name "*.app" -o -name "*.framework" \) | deepest_first | while read -r b; do
    sign "$b"
  done
  sign "$APP"
  codesign --verify --deep --strict --verbose=2 "$APP"
  if [ "$MODE" = "--sign-only" ]; then exit 0; fi
fi

FLAGS="$(codesign -dv "$APP" 2>&1 | grep -o 'flags=0x[0-9a-f]*([^)]*)' || true)"
case "$FLAGS" in
  *runtime*) ;;
  *) echo "L'app n'est pas signée avec le runtime renforcé ($FLAGS) : Apple refusera la notarisation."; exit 1 ;;
esac

echo "2. Notarisation Apple…"
KEY_ID="${ASC_KEY_ID:-54L9CM3G6L}"
KEY="$HOME/.appstoreconnect/private_keys/AuthKey_${KEY_ID}.p8"
ISSUER="$(tr -d ' \n\r' < "$HOME/.appstoreconnect/issuer-id.txt")"
[ -f "$KEY" ] && [ -n "$ISSUER" ] || { echo "Clé App Store Connect ou issuer-id introuvable"; exit 1; }
SUBMIT_ZIP="$(mktemp -d)/notarize.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$SUBMIT_ZIP"
xcrun notarytool submit "$SUBMIT_ZIP" --key "$KEY" --key-id "$KEY_ID" --issuer "$ISSUER" --wait
rm -rf "$(dirname "$SUBMIT_ZIP")"

echo "3. Agrafage du ticket et archive finale…"
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
spctl -a -vv -t exec "$APP"
rm -f "$ZIP"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
echo "✅ $ZIP"
shasum -a 256 "$ZIP"
