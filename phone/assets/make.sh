#!/usr/bin/env bash
# Draws the app's icons and launch picture from the web app's icon. Needs rsvg-convert.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
mark=$(grep -o '<path.*/>' ../../server/public/icon.svg | sed 's/ transform="[^"]*"//')
# draw <file> <mark's share of the width> <background or ''> [mark colour]: the mark is drawn on 64 x 64.
draw() {
  local shape=$mark back=''
  [ -z "$3" ] || back="<rect width='1024' height='1024' fill='$3'/>"
  [ -z "${4:-}" ] || shape=${mark//#d97757/$4}
  awk -v share="$2" -v back="$back" -v shape="$shape" 'BEGIN {
    scale = 1024 * share / 64; edge = (1024 - 64 * scale) / 2
    printf "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 1024\">%s<g transform=\"translate(%f %f) scale(%f)\">%s</g></svg>", back, edge, edge, scale, shape
  }' | rsvg-convert -w 1024 -h 1024 -o "$1"
}
# iPhone rounds the corners itself and takes no transparency.
draw icon.png 0.75 '#141416'
# Android cuts its own shape out of the middle, and only the middle 61% is sure to show.
draw icon-android.png 0.5 ''
draw icon-android-mono.png 0.5 '' '#ffffff'
draw splash.png 0.9 ''
