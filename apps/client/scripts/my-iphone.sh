#!/bin/bash
# Signs the .ipa made by ios-device.sh with your own free Apple account, installs
# it on your iPhone, and keeps it working. An app signed that way opens for 7
# days, so this Mac signs it again every 3 days and sends it to the phone, over
# Wi-Fi too. Games and settings on the phone stay as they are.
#
#   scripts/ios-device.sh [version] && scripts/my-iphone.sh   a new version
#   scripts/my-iphone.sh renew now                            renew it at once
#   scripts/my-iphone.sh stop                                 no longer renew it
#
# You need Xcode, signed in to your Apple account (Settings > Apple Accounts),
# xcodegen, and an iPhone with Developer Mode on, connected by cable the first time.
set -euo pipefail

self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
home="$HOME/Library/Application Support/4Knights on iPhone"
# Not the real app's id: a free account that takes it could keep it from the real one.
id=com.sixtyfoursquares.personal
agent=$id.renew
plist="$HOME/Library/LaunchAgents/$agent.plist"
renew_after=$((3 * 86400))
now=$(date +%s)

stop() { echo "Stopped: $1" >&2; exit 1; }
tell() {
  osascript -e 'on run a' -e 'display notification (item 1 of a) with title "4Knights on your iPhone"' \
    -e 'end run' "$1" > /dev/null 2>&1 || true
}

# Xcode signs an empty app; its permission and rights are then used for 4Knights.
sign() { # destination
  cd "$home"
  # Without the old permission here, Xcode asks Apple for a new one, good for 7 more days.
  local p app
  for p in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"/*.mobileprovision; do
    [ -f "$p" ] || continue
    app=$(security cms -D -i "$p" 2> /dev/null | plutil -extract Entitlements.application-identifier raw - 2> /dev/null) || continue
    [ "$app" != "$team.$id" ] || rm "$p"
  done
  rm -rf built signed
  xcodebuild -project empty/App.xcodeproj -scheme App -destination "$1" -destination-timeout 60 \
    -derivedDataPath built -allowProvisioningUpdates -allowProvisioningDeviceRegistration build > sign.log 2>&1 || return 1
  local empty=built/Build/Products/Debug-iphoneos/App.app new=signed/4Knights.app who
  # Each step is checked: "set -e" does not work in a function called by "if".
  {
    mkdir signed && ditto 4Knights.app "$new" && cp "$empty/embedded.mobileprovision" "$new/" &&
      plutil -replace CFBundleIdentifier -string "$id" "$new/Info.plist" &&
      codesign -d --entitlements signed/rights.plist --xml "$empty" &&
      security cms -D -i "$new/embedded.mobileprovision" > signed/profile.plist &&
      plutil -extract DeveloperCertificates.0 raw signed/profile.plist | base64 -D > signed/cert.der &&
      who=$(shasum -a 1 signed/cert.der | cut -d' ' -f1 | tr a-f A-F) &&
      find "$new" -depth \( -name '*.framework' -o -name '*.dylib' \) -exec codesign -f -s "$who" {} + &&
      codesign -f -s "$who" --entitlements signed/rights.plist --generate-entitlement-der "$new" &&
      codesign --verify --deep --strict "$new"
  } >> sign.log 2>&1 || return 1
  rm -rf built
}

send() {
  xcrun devicectl device install app --device "$phone" --timeout 180 "$home/signed/4Knights.app" > "$home/install.log" 2>&1 || return 1
  local until
  until=$(plutil -extract ExpirationDate raw "$home/signed/profile.plist")
  date -ju -f %Y-%m-%dT%H:%M:%SZ "$until" +%s > "$home/until"
  echo "$now" > "$home/renewed"
  rm -rf "$home/signed"
}

opens_until() { date -r "$(cat "$home/until")" '+%A %e %B at %H:%M'; }

case "${1:-}" in
stop)
  launchctl bootout "gui/$(id -u)/$agent" 2> /dev/null || true
  rm -f "$plist"
  echo "4Knights on your iPhone is no longer renewed. It stops opening when its 7 days are up."
  ;;

renew) # Run by the Mac every few hours.
  [ -f "$home/settings" ] || stop "run this script without \"renew\" first"
  . "$home/settings"
  [ $((now - $(cat "$home/renewed"))) -ge $renew_after ] || [ "${2:-}" = now ] || exit 0
  problem=
  if ! xcrun devicectl device info details --device "$phone" --timeout 30 > /dev/null 2>&1; then
    problem="Your iPhone was not found, by cable or on this Wi-Fi."
  elif ! sign generic/platform=iOS; then
    problem="Xcode could not sign it. Check your account in Xcode's settings."
  elif ! send; then
    problem="It could not be sent to your iPhone."
  fi
  if [ -z "$problem" ]; then
    echo "$(date): renewed, opens until $(opens_until)"
    exit 0
  fi
  echo "$(date): $problem"
  # Nearly out of time, so say something. Before that it just tries again later.
  [ $(($(cat "$home/until") - now)) -gt $((2 * 86400)) ] || tell "Opens until $(opens_until). $problem"
  exit 1
  ;;

"")
  ipa="$(dirname "$self")/../../../target/4-knights-ios.ipa"
  mkdir -p "$home/empty/App" "$HOME/Library/LaunchAgents"
  if [ -f "$ipa" ]; then
    new="$(mktemp -d)"
    unzip -q "$ipa" -d "$new"
    rm -rf "$home/4Knights.app"
    mv "$new/Payload/4Knights.app" "$home/4Knights.app"
    rm -rf "$new"
  fi
  [ -d "$home/4Knights.app" ] || stop "run ios-device.sh first"

  xcrun devicectl list devices --json-output "$home/devices.json" > /dev/null 2>&1 || true
  phone=$(python3 -I - "$home/devices.json" << 'P'
import json, sys
for d in json.load(open(sys.argv[1]))["result"]["devices"]:
    h = d["hardwareProperties"]
    if h.get("platform") == "iOS" and h.get("reality") == "physical" and h.get("deviceType") == "iPhone":
        print(h["udid"]); break
P
)
  rm -f "$home/devices.json"
  [ -n "$phone" ] || stop "no iPhone found. Connect it by cable and unlock it"

  # The team that worked last time first. Xcode also lists teams whose sign-in has expired.
  teams=$({
    [ ! -f "$home/settings" ] || sed -n 's/^team=//p' "$home/settings"
    defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier 2> /dev/null | sed -n 's/.*teamID = \([A-Z0-9]*\);.*/\1/p'
  } | awk '!seen[$0]++')
  [ -n "$teams" ] || stop "Xcode has no Apple account. Add yours in Xcode > Settings > Apple Accounts"

  echo 'int main(void) { return 0; }' > "$home/empty/App/main.c"
  echo "Signing..."
  signed=
  for team in $teams; do
    cat > "$home/empty/project.yml" << Y
name: App
targets:
  App:
    type: application
    platform: iOS
    deploymentTarget: "15.0"
    sources: [App]
    settings: { PRODUCT_BUNDLE_IDENTIFIER: $id, GENERATE_INFOPLIST_FILE: YES, DEVELOPMENT_TEAM: $team, CODE_SIGN_STYLE: Automatic }
Y
    (cd "$home/empty" && xcodegen -q)
    if sign "id=$phone"; then signed=1; break; fi
    grep "error:" "$home/sign.log" | sed 's/.*error: //' | sort -u || true
  done
  [ -n "$signed" ] || stop "Xcode could not sign the app. If the login was rejected, remove the account in Xcode > Settings > Apple Accounts and add it again"
  printf 'phone=%q\nteam=%q\n' "$phone" "$team" > "$home/settings"
  echo "Installing..."
  send || { tail -5 "$home/install.log"; stop "4Knights could not be installed"; }

  cp "$self" "$home/renew.sh"
  cat > "$plist" << L
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$agent</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$home/renew.sh</string><string>renew</string></array>
  <key>StartInterval</key><integer>10800</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$home/renew.log</string>
  <key>StandardErrorPath</key><string>$home/renew.log</string>
</dict></plist>
L
  plutil -lint -s "$plist"
  launchctl bootout "gui/$(id -u)/$agent" 2> /dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist"
  echo "4Knights is on your iPhone and opens until $(opens_until). This Mac renews it before then."
  ;;

*) stop "I only know \"renew now\" and \"stop\"" ;;
esac
