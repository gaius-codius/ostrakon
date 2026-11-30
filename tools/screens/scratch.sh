#!/usr/bin/env bash
# `ostrakon scratch` in a real terminal (SPEC §14.12): opens the page in a private tmux server, types,
# quits with ctrl+q, and checks that the terminal came back (normal screen, mouse off, cursor shown)
# and that the page and cursor were saved; then reopens it and checks the cursor is where it was left.
# Prints how long the page took to appear each time. Exits 1 on the first check that fails.
#   tools/screens/scratch.sh
# Env: SCREENS_DIR (default /tmp/ostrakon-screens): each run makes a scratch.XXXXXX folder there for
# the page and the shots.
# Needs: tmux, bun. Uses its own tmux socket, scratch folder and HOME, so it never touches yours.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
mkdir -p "${SCREENS_DIR:-/tmp/ostrakon-screens}"
# A folder of its own each run, so nothing that was there before is touched.
R=$(mktemp -d "${SCREENS_DIR:-/tmp/ostrakon-screens}/scratch.XXXXXX")
mkdir -p "$R/page" "$R/home" "$R/shots"
SOCK=ostrakon-scratch-$$
T() { tmux -L "$SOCK" "$@"; }
trap 'T kill-server 2>/dev/null || true' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
screen() { T capture-pane -p -t s; }
shot() { T capture-pane -e -p -t s > "$R/shots/$1.ans"; echo "  shot $R/shots/$1.ans"; }
# Waits up to 5 s for text on the screen; prints the milliseconds it took.
wait_for() {
  local start=$EPOCHREALTIME
  for _ in $(seq 1 500); do
    if screen | grep -qF -- "$1"; then
      echo $(( (${EPOCHREALTIME/./} - ${start/./}) / 1000 ))
      return 0
    fi
    sleep 0.01
  done
  screen >&2
  fail "never saw: $1"
}
modes() { T display -p -t s '#{alternate_on} #{mouse_any_flag} #{cursor_flag}'; }

# A plain shell in a 60x12 terminal, with the scratch folder and a scratch HOME.
T new-session -d -s s -x 60 -y 12 \
  "$(printf '%q ' env -i "HOME=$R/home" "PATH=$PATH" TERM=xterm-256color "OSTRAKON_SCRATCH_DIR=$R/page" 'PS1=sh> ' bash --norc --noprofile)"
wait_for 'sh>' >/dev/null
[ "$(modes)" = "0 0 1" ] || fail "the shell's terminal isn't in its normal state before the test: $(modes)"
# The first run installs the scratchpad's packages, when they aren't yet; wait it out and time the second.
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' >/dev/null
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
T send-keys -t s clear Enter

echo "open an empty page"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
echo "  the page appeared in $(wait_for 'ctrl+q quit') ms"
[ "$(modes | cut -d' ' -f1,2)" = "1 1" ] || fail "while open, expected the alternate screen and the mouse on: $(modes)"
T send-keys -t s -l 'first line'
T send-keys -t s Enter
T send-keys -t s -l 'second line, long enough to wrap at sixty columns on this terminal'
wait_for 'second line' >/dev/null
sleep 0.2
shot typed
T send-keys -t s C-g
wait_for 'save and quit' >/dev/null
shot help
T send-keys -t s Escape
sleep 0.2
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
sleep 0.2
echo "  after ctrl+q: alternate screen, mouse, cursor = $(modes)"
[ "$(modes)" = "0 0 1" ] || fail "the terminal wasn't restored: alternate_on mouse_any_flag cursor_flag = $(modes), want 0 0 1"
want=$'first line\nsecond line, long enough to wrap at sixty columns on this terminal'
[ "$(cat "$R/page/scratch.md")" = "$want" ] || fail "scratch.md is $(cat "$R/page/scratch.md" | od -c | head)"
echo "  scratch.md saved as typed; state: $(cat "$R/page/.scratch.state.json")"

echo "reopen: the cursor is where it was left"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
echo "  the page appeared in $(wait_for 'ctrl+q quit') ms"
T send-keys -t s -l '!'
sleep 0.2
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
[ "$(cat "$R/page/scratch.md")" = "$want!" ] || fail "the typed ! didn't land at the end: $(cat "$R/page/scratch.md")"
[ "$(modes)" = "0 0 1" ] || fail "the terminal wasn't restored after the second quit: $(modes)"
echo "  ok: ! landed at the end of the page"
echo "a 5,000-line page: the status line stays, and alt+> / alt+< (sent as ESC > / ESC <) reach the bottom and top"
for i in $(seq 0 4999); do echo "line $i with a few more words on it"; done > "$R/page/scratch.md"
truncate -s -1 "$R/page/scratch.md" # no newline at the end, so END joins the last line
printf '{"cursor":0}\n' > "$R/page/.scratch.state.json"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
echo "  the page appeared in $(wait_for 'ctrl+q quit') ms"
T send-keys -t s M-'>'
T send-keys -t s -l 'END'
T send-keys -t s M-'<'
T send-keys -t s -l 'TOP'
wait_for 'TOPline 0' >/dev/null
shot long
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
[ "$(head -c 9 "$R/page/scratch.md")" = 'TOPline 0' ] || fail "alt+< didn't reach the top: $(head -c 20 "$R/page/scratch.md")"
[ "$(tail -n 1 "$R/page/scratch.md")" = 'line 4999 with a few more words on itEND' ] \
  || fail "alt+> didn't reach the bottom: $(tail -n 1 "$R/page/scratch.md")"
echo "  ok: TOP landed at the top, END at the bottom"
echo "reopen the long page with the cursor saved at the bottom: the bottom is in view"
printf '{"cursor":%s}\n' "$(wc -m < "$R/page/scratch.md")" > "$R/page/.scratch.state.json"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
wait_for 'line 4999 with a few more words on itEND' >/dev/null
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
echo "  ok: the last line is on screen"
echo "all checks passed"
