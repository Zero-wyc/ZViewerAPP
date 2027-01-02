#!/usr/bin/env bash
set -euo pipefail

# Build dynamic ZVMesh.xcframework (EasyTier v2.7.2, LGPL-3.0) for iOS.
# Dynamic framework format allows users to rebuild and replace the LGPL library.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMMIT="2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c"
ARCHIVE_URL="https://github.com/EasyTier/EasyTier/archive/${COMMIT}.tar.gz"
CACHE_DIR="${HOME}/.cache/zviewer-easytier"
ARCHIVE="${CACHE_DIR}/easytier-${COMMIT}.tar.gz"
WORK_DIR="${CACHE_DIR}/work-${COMMIT}"
OUT_XCFRAMEWORK="${ROOT}/ZV-iOS/App/Frameworks/ZVMesh.xcframework"
DEVICE_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --device-only) DEVICE_ONLY=1 ;;
    *) echo "Unknown argument: $arg" >&2; exit 1 ;;
  esac
done

mkdir -p "$CACHE_DIR" "${ROOT}/ZV-iOS/App/Frameworks"

if [ ! -s "$ARCHIVE" ]; then
  echo "=== Downloading EasyTier ${COMMIT} ==="
  curl -fL --retry 3 -o "$ARCHIVE" "$ARCHIVE_URL"
fi

if [ ! -d "${WORK_DIR}/EasyTier-${COMMIT}/easytier" ]; then
  rm -rf "$WORK_DIR"
  mkdir -p "$WORK_DIR"
  tar -xzf "$ARCHIVE" -C "$WORK_DIR"
fi

SRC_ROOT="${WORK_DIR}/EasyTier-${COMMIT}"
rm -rf "${SRC_ROOT}/bridge"
cp -R "${ROOT}/native/easytier-ohos/bridge" "${SRC_ROOT}/bridge"

export IPHONEOS_DEPLOYMENT_TARGET="26.0"
export CARGO_TARGET_DIR="${CACHE_DIR}/cargo-target"

echo "=== Running Rust bridge unit tests on host ==="
cargo test --manifest-path "${SRC_ROOT}/bridge/Cargo.toml"

build_framework() {
  local TARGET="$1"
  local PLATFORM="$2"
  local STAGE="${WORK_DIR}/stage-${TARGET}"
  local FW="${STAGE}/ZVMesh.framework"

  echo "=== Building zvmesh (${TARGET}) ==="
  cargo build --release --manifest-path "${SRC_ROOT}/bridge/Cargo.toml" --target "$TARGET"

  rm -rf "$STAGE"
  mkdir -p "${FW}/Headers" "${FW}/Modules"
  cp "${CARGO_TARGET_DIR}/${TARGET}/release/libzvmesh.dylib" "${FW}/ZVMesh"

  local DT_PLATFORM="iphoneos"
  if [ "$PLATFORM" = "iPhoneSimulator" ]; then
    DT_PLATFORM="iphonesimulator"
  fi

  cat <<'HDR' > "${FW}/Headers/zvmesh.h"
#ifndef ZVMESH_H
#define ZVMESH_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

int32_t zvmesh_run(uint32_t op, const uint8_t *data, size_t n, uint8_t *out, size_t cap);

#ifdef __cplusplus
}
#endif

#endif
HDR

  cat <<'MOD' > "${FW}/Modules/module.modulemap"
framework module ZVMesh {
    umbrella header "zvmesh.h"
    export *
    module * { export * }
}
MOD

  cat <<PLIST > "${FW}/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>ZVMesh</string>
  <key>CFBundleExecutable</key>
  <string>ZVMesh</string>
  <key>CFBundleIdentifier</key>
  <string>com.zviewer.mobile.ZVMesh</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>ZVMesh</string>
  <key>CFBundlePackageType</key>
  <string>FMWK</string>
  <key>CFBundleShortVersionString</key>
  <string>2.7.2</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>DTPlatformName</key>
  <string>${DT_PLATFORM}</string>
  <key>MinimumOSVersion</key>
  <string>26.0</string>
  <key>UIDeviceFamily</key>
  <array>
    <integer>1</integer>
    <integer>2</integer>
  </array>
  <key>UIRequiredDeviceCapabilities</key>
  <array>
    <string>arm64</string>
  </array>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>${PLATFORM}</string>
  </array>
</dict>
</plist>
PLIST
  plutil -convert binary1 "${FW}/Info.plist"
}

build_framework "aarch64-apple-ios" "iPhoneOS"
XCF_ARGS=(-framework "${WORK_DIR}/stage-aarch64-apple-ios/ZVMesh.framework")

if [ "$DEVICE_ONLY" -eq 0 ]; then
  build_framework "x86_64-apple-ios" "iPhoneSimulator"
  XCF_ARGS+=(-framework "${WORK_DIR}/stage-x86_64-apple-ios/ZVMesh.framework")
fi

rm -rf "$OUT_XCFRAMEWORK"
xcodebuild -create-xcframework "${XCF_ARGS[@]}" -output "$OUT_XCFRAMEWORK"
ls -la "$OUT_XCFRAMEWORK"
