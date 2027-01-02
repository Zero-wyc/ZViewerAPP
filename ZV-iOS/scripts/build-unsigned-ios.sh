#!/usr/bin/env bash
set -euo pipefail

# Build an unsigned ARM64 device IPA for sideloading on iOS / iPadOS 26.0+.
# Must be run on macOS with Xcode 26+, Node 24+, and Go 1.26+.
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")"
OUT_DIR="$ROOT/release"
IPA_PATH="$OUT_DIR/ZViewer-iOS-${VERSION}-unsigned.ipa"
ARCHIVE_PATH="$ROOT/ZV-iOS/build/ZViewer.xcarchive"
STAGE_DIR="$ROOT/ZV-iOS/build/unsigned-package"

mkdir -p "$OUT_DIR" "$ROOT/ZV-iOS/build"

echo "=== Building device-only Bilicore.xcframework (ios/arm64) ==="
node scripts/build-bilicore.mjs --target=ios --device-only

if [ -f "$ROOT/scripts/build-easytier-ios.sh" ] && command -v cargo >/dev/null 2>&1; then
  echo "=== Building device-only ZVMesh.xcframework (aarch64-apple-ios) ==="
  bash "$ROOT/scripts/build-easytier-ios.sh" --device-only
fi

python3 - <<'PY'
import plistlib
from pathlib import Path
p = Path('ZV-iOS/App/Frameworks/Bilicore.xcframework/Info.plist')
libs = plistlib.loads(p.read_bytes())['AvailableLibraries']
assert libs and all(x.get('SupportedPlatform') == 'ios' and not x.get('SupportedPlatformVariant') for x in libs), \
    'Device Bilicore.xcframework must contain only ios device slices (no simulator slices).'
PY

echo "=== Syncing web assets & iOS metadata ==="
npm run ios:sync

echo "=== Archiving unsigned Release ARM64 app ==="
rm -rf "$ARCHIVE_PATH" "$STAGE_DIR" "$IPA_PATH"
xcodebuild \
  -project ZV-iOS/App/App.xcodeproj \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE_PATH" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY='' \
  archive > "$ROOT/ZV-iOS/build/unsigned-xcode.log" 2>&1 || {
    tail -n 100 "$ROOT/ZV-iOS/build/unsigned-xcode.log"
    exit 1
  }

APP_PATH="$ARCHIVE_PATH/Products/Applications/App.app"
test -d "$APP_PATH"
test -f "$APP_PATH/public/index.html"
test ! -f "$APP_PATH/embedded.mobileprovision"

if codesign -dv "$APP_PATH" >/dev/null 2>&1; then
  echo "Unexpected code signature in unsigned device build." >&2
  exit 1
fi

mkdir -p "$STAGE_DIR/Payload"
cp -R "$APP_PATH" "$STAGE_DIR/Payload/"
(cd "$STAGE_DIR" && zip -qry "$IPA_PATH" Payload)

echo "=== Single SHA-256 verification ==="
shasum -a 256 "$IPA_PATH"

echo "=== Offline IPA inspection ==="
python3 "$ROOT/ZV-iOS/scripts/inspect-unsigned-ipa.py" --skip-sha256 "$IPA_PATH"
