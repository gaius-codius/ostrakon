#!/usr/bin/env bash
# Runs the phone app in a headless Android emulator, to look at a change.
#   phone/dev.sh up              start the emulator (made on first use) and wait for it
#   phone/dev.sh app [route]     start the dev server if needed, and open the app in Expo Go (at a route)
#   phone/dev.sh build           build the real app, without Expo Go, and install and open it (slow at first)
#   phone/dev.sh ui              list what's on screen with where to tap; ui tap|wait <text>
#   phone/dev.sh shot <name>     save a screenshot and print its path
#   phone/dev.sh look <light|dark> [text scale]   e.g. look dark 2.0
#   phone/dev.sh errors          JavaScript errors and warnings since the app was opened
#   phone/dev.sh down            stop the dev server and the emulator
# Setup is in phone/README.md. Screenshots and logs go to $PHONE_OUT.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
[ -n "${JAVA_HOME:-}" ] || JAVA_HOME=$(mise where java@temurin-17 2>/dev/null || true)
export JAVA_HOME EXPO_NO_TELEMETRY=1
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:${JAVA_HOME:+$JAVA_HOME/bin:}$PATH"
AVD=ostrakon
APP=io.github.gaiuscodius.ostrakon
IMAGE='system-images;android-36;google_apis;x86_64'
# Not Expo's 8081, nor the emulator's default 5554, so another project's can run beside it.
PORT=8097
export ANDROID_SERIAL=emulator-5580
OUT="${PHONE_OUT:-${XDG_CACHE_HOME:-$HOME/.cache}/ostrakon-phone}"
mkdir -p "$OUT"
die() { echo "phone/dev.sh: $*" >&2; exit 1; }
is_booted() { [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
is_serving() { curl -fs "http://localhost:$PORT/status" 2>/dev/null | grep -q running; }
# until <tries> <command...>: every 2 s.
until_ok() { local n=$1; shift; for ((; n > 0; n--)); do "$@" && return; sleep 2; done; return 1; }
has_expo_go() { adb shell pm list packages host.exp.exponent | grep -q exponent; }

case "${1:-}" in
  up)
    command -v emulator >/dev/null || die "no Android SDK at $ANDROID_HOME (see phone/README.md)"
    [ -w /dev/kvm ] || die "can't use /dev/kvm: add yourself to the kvm group, then log out and in"
    if ! is_booted; then
      emulator -list-avds | grep -qx "$AVD" || echo no | avdmanager create avd -n "$AVD" -k "$IMAGE" -d pixel_7 >/dev/null
      nohup emulator -avd "$AVD" -port 5580 -memory 3072 -no-window -no-audio -no-boot-anim -no-snapshot-save -gpu swiftshader_indirect >"$OUT/emulator.log" 2>&1 &
      echo $! >"$OUT/emulator.pid"
      until_ok 90 is_booted || die "the emulator didn't start; see $OUT/emulator.log"
      # Off, so a screenshot is never mid-slide and a tap lands where the list said.
      for name in window_animation_scale transition_animation_scale animator_duration_scale; do adb shell settings put global $name 0; done
    fi
    echo "emulator ready"
    ;;
  app)
    is_booted || die "no emulator: phone/dev.sh up"
    if ! is_serving; then
      # Without CI=1, which stops it noticing edits.
      env -u CI nohup node_modules/.bin/expo start --go --localhost --port "$PORT" --android </dev/null >"$OUT/metro.log" 2>&1 &
      echo $! >"$OUT/metro.pid"
      until_ok 60 is_serving || die "the dev server didn't start; see $OUT/metro.log"
    fi
    until_ok 90 has_expo_go || die "Expo Go wasn't installed; see $OUT/metro.log"
    adb reverse "tcp:$PORT" "tcp:$PORT" >/dev/null
    adb logcat -c
    # The flags keep Expo Go's own menu and welcome off the screen.
    route=${2:-} url="exp://127.0.0.1:$PORT" flags='__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
    [ -z "$route" ] || url="$url/--/$route"
    case $url in *\?*) url="$url&$flags" ;; *) url="$url?$flags" ;; esac
    adb shell am start -a android.intent.action.VIEW -d "'$url'" >/dev/null
    echo "opened ${route:-the app}"
    ;;
  build)
    is_booted || die "no emulator: phone/dev.sh up"
    echo "building; follow it in $OUT/build.log"
    # From nothing each time, so a changed app.json always counts.
    { CI=1 node_modules/.bin/expo prebuild --platform android --clean --no-install &&
      (cd android && nice -n 15 ./gradlew assembleRelease -PreactNativeArchitectures=x86_64 --max-workers=6 --no-daemon --console=plain); } \
      >"$OUT/build.log" 2>&1 || die "the build failed; see $OUT/build.log"
    adb install -r android/app/build/outputs/apk/release/app-release.apk >>"$OUT/build.log" 2>&1 || die "it built but didn't install; see $OUT/build.log"
    adb logcat -c
    adb shell am start -W -n "$APP/.MainActivity" >>"$OUT/build.log" 2>&1 || die "it's installed but didn't open; see $OUT/build.log"
    echo "installed and opened $APP"
    ;;
  ui)
    list() {
      adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
      adb exec-out cat /sdcard/ui.xml | python3 -c '
import re, sys, xml.etree.ElementTree as ET
for node in ET.fromstring(sys.stdin.read()).iter("node"):
    label = " ".join((node.get("text") or node.get("content-desc") or "").split())
    if label:
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds")))
        print(f"{(x1 + x2) // 2}\t{(y1 + y2) // 2}\t{label[:120]}")'
    }
    is_shown() { list | cut -f3 | grep -qiF -- "$1"; }
    case "${2:-}" in
      '') list ;;
      tap)
        hit=$(list | awk -F'\t' -v text="${3:?text}" 'index(tolower($3), tolower(text)) { print $1, $2; exit }')
        [ -n "$hit" ] || die "nothing on screen says '$3'"
        # shellcheck disable=SC2086
        adb shell input tap $hit
        ;;
      wait) until_ok 15 is_shown "${3:?text}" || die "'$3' didn't appear" ;;
      *) die "ui, ui tap <text> or ui wait <text>" ;;
    esac
    ;;
  shot)
    adb exec-out screencap -p >"$OUT/${2:?name}.png"
    echo "$OUT/$2.png"
    ;;
  look)
    case "${2:-}" in light) night=no ;; dark) night=yes ;; *) die "look light or look dark" ;; esac
    adb shell cmd uimode night "$night" >/dev/null
    adb shell settings put system font_scale "${3:-1.0}"
    ;;
  errors) adb logcat -d -s ReactNativeJS:W ReactNative:E AndroidRuntime:E | grep -v '^---------' || true ;;
  down)
    # Only what this script started.
    [ ! -f "$OUT/metro.pid" ] || kill "$(cat "$OUT/metro.pid")" 2>/dev/null || true
    adb emu kill >/dev/null 2>&1 || true
    rm -f "$OUT/metro.pid" "$OUT/emulator.pid"
    ;;
  *) sed -n '2,11p' dev.sh | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
