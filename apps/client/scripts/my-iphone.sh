#!/bin/bash
# Signs the .ipa made by ios-device.sh with your own free Apple account and
# installs it on your iPhone. An app signed that way opens for 7 days; run this
# again to renew it. Games and settings on the phone stay as they are.
#
# Usage: apps/client/scripts/ios-device.sh [version] && apps/client/scripts/my-iphone.sh
# You need Xcode, signed in to your Apple account (Settings > Apple Accounts),
# xcodegen, and an iPhone with Developer Mode on, connected and unlocked.
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
ipa="$root/target/4-knights-ios.ipa"
# Not the real app's id: a free account that takes it could keep it from the real one.
id=com.sixtyfoursquares.personal
stop() { echo "Stopped: $1" >&2; exit 1; }
[ -f "$ipa" ] || stop "run ios-device.sh first"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

xcrun devicectl list devices --json-output devices.json > /dev/null 2>&1 || true
phone=$(python3 -I - devices.json << 'P'
import json, sys
for d in json.load(open(sys.argv[1]))["result"]["devices"]:
    h = d["hardwareProperties"]
    if h.get("platform") == "iOS" and h.get("reality") == "physical" and h.get("deviceType") == "iPhone":
        print(h["udid"]); break
P
)
[ -n "$phone" ] || stop "no iPhone found. Connect it by cable and unlock it"
teams=$(defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2> /dev/null |
  sed -n 's/.*teamID = \([A-Z0-9]*\);.*/\1/p' | awk '!seen[$0]++')
[ -n "$teams" ] || stop "Xcode has no Apple account. Add yours in Xcode > Settings > Apple Accounts"

# Xcode signs an empty app; its permission and rights are then used for the real one.
mkdir -p empty/App
echo 'int main(void) { return 0; }' > empty/App/main.c
signed=
for team in $teams; do
  cat > empty/project.yml << Y
name: App
targets:
  App:
    type: application
    platform: iOS
    deploymentTarget: "15.0"
    sources: [App]
    settings: { PRODUCT_BUNDLE_IDENTIFIER: $id, GENERATE_INFOPLIST_FILE: YES, DEVELOPMENT_TEAM: $team, CODE_SIGN_STYLE: Automatic }
Y
  (cd empty && xcodegen -q)
  if xcodebuild -project empty/App.xcodeproj -scheme App -destination "id=$phone" -destination-timeout 60 \
    -derivedDataPath built -allowProvisioningUpdates -allowProvisioningDeviceRegistration build > sign.log 2>&1; then
    signed=1
    break
  fi
  grep "error:" sign.log | sed 's/.*error: //' | sort -u || true
done
[ -n "$signed" ] || stop "Xcode could not sign the app. If the login was rejected, remove the account in Xcode > Settings > Apple Accounts and add it again"

empty=built/Build/Products/Debug-iphoneos/App.app
unzip -q "$ipa"
app=Payload/4Knights.app
cp "$empty/embedded.mobileprovision" "$app/"
plutil -replace CFBundleIdentifier -string "$id" "$app/Info.plist"
codesign -d --entitlements rights.plist --xml "$empty" 2> /dev/null
security cms -D -i "$app/embedded.mobileprovision" > profile.plist 2> /dev/null
plutil -extract DeveloperCertificates.0 raw profile.plist | base64 -D > cert.der
who=$(shasum -a 1 cert.der | cut -d' ' -f1 | tr a-f A-F)
find "$app" -depth \( -name '*.framework' -o -name '*.dylib' \) -exec codesign -f -s "$who" {} \;
codesign -f -s "$who" --entitlements rights.plist --generate-entitlement-der "$app"
codesign --verify --deep --strict "$app"

xcrun devicectl device install app --device "$phone" --timeout 180 "$app"
until=$(plutil -extract ExpirationDate raw profile.plist)
echo "4Knights is on your iPhone. It opens until $until; run this again before then."
