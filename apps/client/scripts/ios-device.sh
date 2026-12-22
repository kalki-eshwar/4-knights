#!/bin/sh
# Builds the iOS app for real iPhones and iPads, as an unsigned .ipa.
#
# iOS only runs signed apps. AltStore (or Sideloadly) signs this file with
# the Apple ID of whoever installs it, so no developer account is needed here.
#
# Usage: apps/client/scripts/ios-device.sh [version]
#   VITE_ONLINE_SERVER  the online play server built into the app, for example
#                       wss://play.example.com/ws (phones need wss://).
set -eu
root="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$root"
version="${1:-}"

# The version the app shows is compiled in; Tauri merges this over tauri.conf.json.
if [ -n "$version" ]; then
  TAURI_CONFIG="{\"version\":\"$version\"}"
  export TAURI_CONFIG
fi

npm --prefix apps/client run build
# Match the Xcode project's minimum iOS version, so C code (SQLite) is
# compiled for it too rather than for the newest SDK.
export IPHONEOS_DEPLOYMENT_TARGET=15.0
cargo build --release --lib --target aarch64-apple-ios -p sq-client --features tauri/custom-protocol

externals=apps/client/src-tauri/gen/apple/Externals/arm64/release
mkdir -p "$externals"
cp target/aarch64-apple-ios/release/libsq_client.a "$externals/libapp.a"
# The Xcode project copies this folder into the app. It is empty, so a
# fresh checkout (git keeps no empty folders) does not have it.
mkdir -p apps/client/src-tauri/gen/apple/assets

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# The project's "Build Rust Code" step runs npm; the library is already built.
mkdir "$work/bin"
printf '#!/bin/sh\nexit 0\n' > "$work/bin/npm"
chmod +x "$work/bin/npm"
PATH="$work/bin:$PATH" xcodebuild \
  -project apps/client/src-tauri/gen/apple/sq-client.xcodeproj \
  -scheme sq-client_iOS -sdk iphoneos -configuration release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath target/ios-device \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO build -quiet

mkdir "$work/Payload"
cp -R "target/ios-device/Build/Products/release-iphoneos/4Knights.app" "$work/Payload/"
if [ -n "$version" ]; then
  plist="$work/Payload/4Knights.app/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" -c "Set :CFBundleVersion $version" "$plist"
fi
ipa="$root/target/4-knights-ios.ipa"
rm -f "$ipa"
(cd "$work" && zip -qry "$ipa" Payload)
echo "Built $ipa"
