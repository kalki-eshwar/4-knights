#!/bin/sh
# Builds the iOS app for the Simulator (Apple silicon Macs).
#
# `npm run tauri ios build` refuses to run unless a Simulator runtime with
# exactly the Xcode SDK's version is installed. This script builds the same
# thing without that check: Rust first, then Xcode packages the app (its
# "Build Rust Code" step is skipped because the library is already built).
#
# Usage: apps/client/scripts/ios-simulator.sh [--install]
#   --install  also installs and starts the app on the booted Simulator.
set -eu
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"

npm --prefix apps/client run build
# Match the Xcode project's minimum iOS version, so C code (SQLite) is
# compiled for it too rather than for the newest SDK.
export IPHONEOS_DEPLOYMENT_TARGET=15.0
cargo build --release --lib --target aarch64-apple-ios-sim -p sq-client --features tauri/custom-protocol

externals=apps/client/src-tauri/gen/apple/Externals/arm64/release
mkdir -p "$externals"
cp target/aarch64-apple-ios-sim/release/libsq_client.a "$externals/libapp.a"
# The Xcode project copies this folder into the app. It is empty, so a
# fresh checkout (git keeps no empty folders) does not have it.
mkdir -p apps/client/src-tauri/gen/apple/assets

stub="$(mktemp -d)"
trap 'rm -rf "$stub"' EXIT
printf '#!/bin/sh\nexit 0\n' > "$stub/npm"
chmod +x "$stub/npm"
PATH="$stub:$PATH" xcodebuild \
  -project apps/client/src-tauri/gen/apple/sq-client.xcodeproj \
  -scheme sq-client_iOS -sdk iphonesimulator -configuration release \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath target/ios-simulator \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO build -quiet

app="target/ios-simulator/Build/Products/release-iphonesimulator/4 Knights.app"
echo "Built $app"
if [ "${1:-}" = "--install" ]; then
  xcrun simctl install booted "$app"
  xcrun simctl launch booted com.sixtyfoursquares.desktop
fi
