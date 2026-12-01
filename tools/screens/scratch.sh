#!/usr/bin/env bash
# `ostrakon scratch` in a real terminal (SPEC §14.12): opens the page in a private tmux server, types,
# quits with ctrl+q, and checks that the terminal came back (normal screen, mouse off, cursor shown)
# and that the page and cursor were saved; then reopens it and checks the cursor is where it was left.
# Then autosave, a second window opening read-only, an edit from another editor, and SIGTERM, SIGHUP,
# SIGINT and SIGQUIT each saving and restoring the terminal, and closing the window saving. Undo by
# word, and copy and cut through a fake wl-copy that leaves a child holding its stdout, as the real
# one does.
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
mkdir -p "$R/page" "$R/home" "$R/shots" "$R/bin"
SOCK=ostrakon-scratch-$$
# No tmux.conf: a set-clipboard there could pass the page's OSC 52 on to the real clipboard.
T() { tmux -L "$SOCK" -f /dev/null "$@"; }
# The page's clipboard tool, first on its PATH: writes what it's given to $R/clip ($R/primary for
# -p), and leaves a child behind holding stdout, as wl-copy does. Never the real clipboard.
printf '%s\n' '#!/bin/sh' \
  "if [ \"\$1\" = -p ]; then exec cat > '$R/primary'; fi" \
  "cat > '$R/clip'" \
  'sleep 30 &' \
  "echo \$! >> '$R/children'" > "$R/bin/wl-copy"
chmod +x "$R/bin/wl-copy"
stop_children() { if [ -f "$R/children" ]; then xargs kill 2>/dev/null < "$R/children" || true; fi; }
trap 'T kill-server 2>/dev/null || true; stop_children' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
screen() { T capture-pane -p -t "${1:-s}"; }
shot() { T capture-pane -e -p -t s > "$R/shots/$1.ans"; echo "  shot $R/shots/$1.ans"; }
# Waits up to 5 s for text on a session's screen (default s); prints the milliseconds it took.
wait_for() {
  local start=$EPOCHREALTIME
  for _ in $(seq 1 500); do
    if screen "${2:-s}" | grep -qF -- "$1"; then
      echo $(( (${EPOCHREALTIME/./} - ${start/./}) / 1000 ))
      return 0
    fi
    sleep 0.01
  done
  screen "${2:-s}" >&2
  fail "never saw: $1"
}
modes() { T display -p -t "${1:-s}" '#{alternate_on} #{mouse_any_flag} #{cursor_flag}'; }
# The scratchpad running in a session: the shell's child (bin/ostrakon execs bun).
scratch_pid() { pgrep -P "$(T display -p -t "${1:-s}" '#{pane_pid}')" | head -n 1; }
page() { cat "$R/page/scratch.md"; }
# A plain shell in a 60x12 terminal, with the scratch folder, a scratch HOME and the fake wl-copy.
new_shell() {
  T new-session -d -s "$1" -x 60 -y 12 \
    "$(printf '%q ' env -i "HOME=$R/home" "PATH=$R/bin:$PATH" WAYLAND_DISPLAY=ostrakon-fake TERM=xterm-256color "OSTRAKON_SCRATCH_DIR=$R/page" 'PS1=sh> ' bash --norc --noprofile)"
  wait_for 'sh>' "$1" >/dev/null
}

new_shell s
[ "$(modes)" = "0 0 1" ] || fail "the shell's terminal isn't in its normal state before the test: $(modes)"
# The first run installs the scratchpad's packages, when they aren't yet; wait it out and time the second.
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' >/dev/null
echo "the first run's hint mentions shift+drag"
screen | grep -qF 'shift+drag' || fail "no shift+drag on the first run's status line"
shot first-run
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
T send-keys -t s clear Enter

echo "open an empty page"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
echo "  the page appeared in $(wait_for 'ctrl+q quit') ms"
if screen | grep -qF 'shift+drag'; then fail "the shift+drag hint shows after the first run"; fi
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
echo "autosave: typing reaches the disk within a second, without quitting"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' >/dev/null
T send-keys -t s -l ' autosaved'
wait_for 'autosaved' >/dev/null
for _ in $(seq 1 100); do [ "$(page)" = "$want! autosaved" ] && break; sleep 0.01; done
[ "$(page)" = "$want! autosaved" ] || fail "not on disk 1 s after typing: $(page | tail -c 40)"
echo "  ok: on disk while the page is still open"
[ -d "$R/page/scratch.lock" ] || fail "no scratch.lock while the page is open"

echo "a second window opens read-only at once, and its typing goes nowhere"
new_shell s2
T send-keys -t s2 "$ROOT/bin/ostrakon scratch" Enter
echo "  read-only appeared in $(wait_for 'Read-only: open in another window.' s2) ms"
shot_s2() { T capture-pane -e -p -t s2 > "$R/shots/$1.ans"; echo "  shot $R/shots/$1.ans"; }
shot_s2 read-only
T send-keys -t s2 -l 'TYPED-IN-S2'
T send-keys -t s2 Enter
sleep 1.2
page | grep -qF 'TYPED-IN-S2' && fail "the read-only window saved its typing"
T send-keys -t s2 C-q
wait_for 'sh>' s2 >/dev/null
[ "$(modes s2)" = "0 0 1" ] || fail "the read-only window didn't restore its terminal: $(modes s2)"
[ -d "$R/page/scratch.lock" ] || fail "the read-only window's quit removed the owner's lock"
T kill-session -t s2
echo "  ok: nothing typed there was saved, and the owner keeps the lock"

echo "an edit from another editor, with nothing unsaved, reloads"
printf 'written by another editor\nsecond' > "$R/page/scratch.md"
echo "  reloaded in $(wait_for 'written by another editor') ms"
wait_for 'Reloaded: changed on disk.' >/dev/null
shot reloaded
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
[ "$(page)" = $'written by another editor\nsecond' ] || fail "the reload was written over: $(page)"
[ -d "$R/page/scratch.lock" ] && fail "ctrl+q left scratch.lock behind"
echo "  ok"

# Waits up to 2 s for the page on disk to be $1.
page_is() {
  for _ in $(seq 1 100); do [ "$(page)" = "$1" ] && return 0; sleep 0.02; done
  fail "$2: the page is '$(page)', want '$1'"
}

echo "undo by word, then copy and cut through the clipboard tool"
printf '' > "$R/page/scratch.md"
T send-keys -t s "$ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' >/dev/null
# A key at a time, as a person types: keys sent in one write arrive as one change.
typed='call the plumber'
for ((i = 0; i < ${#typed}; i++)); do T send-keys -t s -l "${typed:i:1}"; sleep 0.02; done
wait_for 'plumber' >/dev/null
T send-keys -t s C-z
page_is 'call the ' "ctrl+z didn't take back one word"
T send-keys -t s C-z
page_is 'call ' "a second ctrl+z didn't take back the next word"
T send-keys -t s C-y
page_is 'call the ' "ctrl+y didn't put the word back"
T send-keys -t s S-Home C-c
wait_for 'Copied 9 characters.' >/dev/null
shot copied
[ "$(cat "$R/clip")" = 'call the ' ] || fail "wl-copy got '$(cat "$R/clip")'"
for _ in $(seq 1 50); do [ -f "$R/primary" ] && break; sleep 0.02; done
[ "$(cat "$R/primary" 2>/dev/null)" = 'call the ' ] || fail "wl-copy -p got '$(cat "$R/primary" 2>/dev/null)'"
T send-keys -t s C-x
wait_for 'Cut 9 characters.' >/dev/null
page_is '' "ctrl+x didn't cut the selection"
T send-keys -t s C-z
page_is 'call the ' "one ctrl+z didn't undo the cut"
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
T send-keys -t s clear Enter
echo "  ok: one word per ctrl+z, the copy reached wl-copy and wl-copy -p, and one ctrl+z undid the cut"

for sig in TERM HUP INT QUIT; do
  echo "SIG$sig saves and restores the terminal"
  printf '' > "$R/page/scratch.md"
  # Autosave held off (run.tsx, AUTOSAVE_OFF), so only the signal's save can write the page: a
  # loaded machine can't make autosave win the race.
  T send-keys -t s "OSTRAKON_SCRATCH_AUTOSAVE_OFF=1 $ROOT/bin/ostrakon scratch" Enter
  wait_for 'ctrl+q quit' >/dev/null
  T send-keys -t s -l "before SIG$sig"
  wait_for "before SIG$sig" >/dev/null
  # Longer than autosave's second at most, and checked: a page on disk now came from autosave.
  sleep 1.2
  pid=$(scratch_pid)
  [ -z "$(page)" ] || fail "autosave wrote the page before SIG$sig with autosave held off: $(page)"
  kill -s "$sig" "$pid"
  wait_for 'sh>' >/dev/null
  sleep 0.2
  [ "$(page)" = "before SIG$sig" ] || fail "SIG$sig didn't save: $(page)"
  [ "$(modes)" = "0 0 1" ] || fail "SIG$sig didn't restore the terminal: $(modes)"
  [ -d "$R/page/scratch.lock" ] && fail "SIG$sig left scratch.lock behind"
  T send-keys -t s clear Enter
  echo "  ok"
done

echo "closing the window saves the page"
printf '' > "$R/page/scratch.md"
new_shell s3
T send-keys -t s3 "$ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' s3 >/dev/null
T send-keys -t s3 -l 'window closed'
wait_for 'window closed' s3 >/dev/null
T kill-session -t s3
for _ in $(seq 1 100); do [ "$(page)" = 'window closed' ] && [ ! -d "$R/page/scratch.lock" ] && break; sleep 0.02; done
[ "$(page)" = 'window closed' ] || fail "closing the window didn't save: $(page)"
[ -d "$R/page/scratch.lock" ] && fail "closing the window left scratch.lock behind"
echo "  ok"

echo "ctrl+s sends the line or the selection as a note, filed under the starting folder's project"
# A repository whose origin is github.com/me/cc, and a note the notes folder (in the scratch HOME)
# already has under that project, so the notes know it.
NOTES=$R/home/.local/share/ostrakon/notes
mkdir -p "$R/repo" "$NOTES"
# A GIT_DIR or GIT_WORK_TREE from the caller would point these at another repository.
env -u GIT_DIR -u GIT_WORK_TREE git -C "$R/repo" init -q
env -u GIT_DIR -u GIT_WORK_TREE git -C "$R/repo" remote add origin https://github.com/me/cc.git
(cd "$ROOT/server" && bun -e '
  import { serializeNote } from "../plugin/src/frontmatter"
  const stamp = "2026-11-01T00:00:00.000Z"
  await Bun.write(process.argv[1] + "/01JA7K2M3Q9X4ZB6C8D0EFGHJK.md", serializeNote({ id: "01JA7K2M3Q9X4ZB6C8D0EFGHJK", status: "open", by: "you",
    created: stamp, updated: stamp, origin: "laptop", project: { key: "github.com/me/cc", name: "cc", path: "/w/cc" }, context: {},
    sentAt: null, deleted: false, text: "seeded", extra: [] }))' "$NOTES")
# The notes saved by sends: every note but the seeded one, newest last.
sent() { grep -L -x seeded "$NOTES"/*.md | sort | tail -n 1; }
# A note's text: what follows its front matter.
body() { awk 'n >= 2 { print } /^---$/ { n++ }' "$1"; }
# A hub that takes the connection and never answers, so a send waits out jot()'s 3 s bound.
HUB_PORT=$(bun -e 'const s = Bun.serve({ port: 0, fetch: () => new Response() }); console.log(s.port); s.stop()')
bun -e "Bun.listen({ hostname: '127.0.0.1', port: $HUB_PORT, socket: { data() {} } })" &
HUB_PID=$!
trap 'T kill-server 2>/dev/null || true; stop_children; kill $HUB_PID 2>/dev/null || true' EXIT
printf 'call the plumber\nfirst of two\nsecond of two\n@nope not filed' > "$R/page/scratch.md"
# The cursor at the end of the first line.
printf '{"cursor":16}\n' > "$R/page/.scratch.state.json"
T send-keys -t s "cd $R/repo && OSTRAKON_HUB_URL=http://127.0.0.1:$HUB_PORT OSTRAKON_HUB_TOKEN=t $ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+s send to cc' >/dev/null
shot send-hint
T send-keys -t s C-s
wait_for 'sending…' >/dev/null
# The hub hasn't answered: the page still takes keys while the send waits.
T send-keys -t s -l '!'
echo "  typed during the send in $(wait_for 'call the plumber!') ms"
grep -qF 'sending…' <(screen) || fail "the send finished before the typing showed, so this proves nothing"
# The line is cut at 60 columns.
echo "  the hub gave up in $(wait_for 'Saved to cc. Only on this machine for now: the hub') ms"
shot sent-hub-unreachable
note=$(sent)
[ "$(body "$note")" = 'call the plumber' ] || fail "the note isn't the line: $(cat "$note")"
grep -qx 'projectKey: github.com/me/cc' "$note" || fail "the note isn't filed under cc: $(cat "$note")"
grep -qx 'by: you' "$note" || fail "the note isn't by you: $(cat "$note")"
echo "  ok: saved under cc while the hub hung, and the page kept taking keys"
# To the start of the next line, select down two lines (home and end are the page's, ctrl+a the
# line's), and send both lines as one note.
T send-keys -t s Down C-a S-Down S-Down C-s
wait_for 'sending…' >/dev/null
wait_for 'Saved to cc.' >/dev/null
note=$(sent)
[ "$(body "$note")" = $'first of two\nsecond of two' ] || fail "the selection wasn't one note with both lines: $(cat "$note")"
echo "  ok: a selection over two lines is one note, newline kept"
# The last line: alt+> to the bottom of the page.
T send-keys -t s M-'>' C-s
wait_for 'Not sent: No single project named "nope". Known: cc.' >/dev/null
shot sent-refused
[ "$(grep -l -x 'not filed' "$NOTES"/*.md 2>/dev/null)" = '' ] || fail "an unknown @name saved a note"
T send-keys -t s C-q
wait_for 'sh>' >/dev/null
[ "$(cat "$R/page/scratch.md")" = $'call the plumber!\nfirst of two\nsecond of two\n@nope not filed' ] || fail "a send changed the page: $(cat "$R/page/scratch.md")"
T send-keys -t s "cd - >/dev/null && clear" Enter
echo "  ok: an unknown @name is refused with the known names, and sends never change the page"

echo "ctrl+q right after ctrl+s waits for the note to be written, then quits without waiting on the hub"
# git, slowed: each call takes 1.5 s, so the send is still waiting on the folder's project at ctrl+q.
mkdir -p "$R/slowgit"
printf '%s\n' '#!/bin/sh' 'sleep 1.5' "exec $(command -v git) \"\$@\"" > "$R/slowgit/git"
chmod +x "$R/slowgit/git"
printf 'quit while sending\n' > "$R/page/scratch.md"
printf '{"cursor":18}\n' > "$R/page/.scratch.state.json"
T send-keys -t s "cd $R/repo && PATH=$R/slowgit:\$PATH OSTRAKON_HUB_URL=http://127.0.0.1:$HUB_PORT OSTRAKON_HUB_TOKEN=t $ROOT/bin/ostrakon scratch" Enter
wait_for 'ctrl+q quit' >/dev/null
T send-keys -t s C-s C-q
wait_for 'Sending, then quitting…' >/dev/null
shot quit-waits-send
[ "$(grep -l -x 'quit while sending' "$NOTES"/*.md 2>/dev/null)" = '' ] || fail "the note was written before git answered, so this proves nothing"
quit_ms=$(wait_for 'sh>')
echo "  quit after the note was written in $quit_ms ms"
# The hub never answers: a quit that waited for it would take its 3 s bound on top of git's 1.5 s.
[ "$quit_ms" -lt 3000 ] || fail "ctrl+q waited for the hub ($quit_ms ms)"
note=$(grep -l -x 'quit while sending' "$NOTES"/*.md 2>/dev/null) || fail "ctrl+q quit without the note"
grep -qx 'projectKey: github.com/me/cc' "$note" || fail "the note isn't filed under cc: $(cat "$note")"
T send-keys -t s "cd - >/dev/null && clear" Enter
echo "  ok: the note is in the notes, filed under cc, and the page quit before the hub's 3 s bound"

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
