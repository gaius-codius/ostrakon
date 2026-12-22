# QA harness for the folder adapter. Source it.
#   qstart NAME MIRROR [HUBURL]   launch an isolated claude session (own notes folder Q/NAME), in
#                                 QA_CWD (default Q/cwd)
#   qjot NAME "text"               /jot a note in that session
#   qkeys NAME k1 k2 ...           send tmux keys;  qlit NAME "text"  literal text
#   qshot NAME shotname "caption"  capture the session to $Q/shots/<shotname>.png
#   qwait SECONDS 'test command'   poll until the test passes; prints elapsed ms or TIMEOUT
#   qstop NAME / qstopall
# Isolation: CLAUDE_CODE_PLUGIN_DIRS empty, settings with hubUrl empty unless given (a test hub only),
# the mod's cache in $Q/cache (OSTRAKON_CACHE). The engine keeps the mod's $.store and folder trust
# in your own ~/.claude, shared with your real sessions: the first qstart copies the store to
# $Q/store-saved, and qstopall says what QA changed there and how to put it back.
Q=${QA_DIR:-/tmp/ostrakon-qa}
P=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../plugin" && pwd)
TOOLS=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
# shellcheck disable=SC2034  # where the Obsidian and Dropbox QA runs point; not read by every run
VAULT="${QA_VAULT:-$HOME/Documents/vault/ostrakon}"
# shellcheck disable=SC2034
DBX=${QA_DROPBOX:-$HOME/Dropbox/ostrakon-qa}
mkdir -p $Q/shots $Q/cache
STORE=$HOME/.claude/plugins/store
QT() { tmux -L qa "$@"; }
qstart() { # name mirror [hub]
  local name=$1 mirror=$2 hub=${3:-} tok=${3:+test}
  mkdir -p $Q/$name
  python3 - "$Q/settings-$name.json" "$mirror" "$hub" "$tok" <<'EOF'
import json, sys
path, mirror, hub, tok = sys.argv[1:5]
opts = {"hubUrl": hub, "hubToken": tok, "mirrorDir": mirror}
json.dump({"theme": "dark", "env": {"CLAUDE_CODE_PLUGIN_DIRS": ""},
           "pluginConfigs": {"ostrakon": {"options": opts}, "ostrakon@inline": {"options": opts}}}, open(path, "w"))
EOF
  QT kill-session -t $name 2>/dev/null
  if [ ! -d "$Q/store-saved" ]; then
    mkdir -p "$Q/store-saved"
    cp -p "$STORE"/ostrakon*.json "$Q/store-saved/" 2>/dev/null || echo "qstart: no ostrakon store to save in $STORE"
  fi
  mkdir -p "$Q/cwd"
  QT new-session -d -s $name -x 160 -y 40 -c "${QA_CWD:-$Q/cwd}" \
    "CLAUDE_CODE_PLUGIN_DIRS= OSTRAKON_DIR=$Q/$name OSTRAKON_CACHE=$Q/cache COLORTERM=truecolor claude --plugin-dir $P --debug-file $Q/debug-$name.log --settings $Q/settings-$name.json"
  # A folder Claude Code hasn't been trusted in asks first: say yes (qstopall lists those).
  # Press the number of the "Yes" option, or, in versions that number none (2.1.356), move to it and
  # press Enter once it's highlighted: the default there is "No, exit", so Enter alone quits.
  local ready=
  for _ in $(seq 1 40); do
    local screen yes; screen=$(QT capture-pane -p -t $name 2>/dev/null) || break
    if grep -q "shift+tab" <<<"$screen"; then ready=1; break; fi
    if grep -qi "trust" <<<"$screen"; then
      yes=$(grep -oE '([0-9])\. Yes' <<<"$screen" | head -1 | cut -c1)
      if [ -n "$yes" ]; then QT send-keys -t $name "$yes"
      elif grep -qE '❯ *Yes' <<<"$screen"; then QT send-keys -t $name Enter
      elif grep -qE '❯ *No' <<<"$screen"; then QT send-keys -t $name Down; fi
    fi
    sleep 1
  done
  [ -n "$ready" ] || { echo "qstart: $name didn't reach the prompt; see QT capture-pane -p -t $name" >&2; return 1; }
  sleep 3
}
qkeys() { local n=$1; shift; for k in "$@"; do QT send-keys -t $n "$k"; sleep 0.35; done; sleep 1; }
qlit() { QT send-keys -t $1 -l "$2"; sleep 0.5; }
qjot() { QT send-keys -t $1 -l "/jot $2"; sleep 0.4; QT send-keys -t $1 Enter; sleep 0.5; }
qshot() { # name shot caption
  QT capture-pane -e -N -p -t $1 > $Q/shots/$2.ans
  SHOT_THEME=dark python3 -I $TOOLS/gallery/ansi2html.py $Q/shots/$2.ans $Q/shots/$2.html "$3"
  chromium --headless=new --disable-gpu --hide-scrollbars --screenshot=$Q/shots/$2.png --window-size=1400,770 file://$Q/shots/$2.html >/dev/null 2>&1
}
qwait() { # seconds 'test'
  local t0 limit; t0=$(date +%s%N) limit=$(( $1 * 20 ))
  for _ in $(seq 1 $limit); do if eval "$2" >/dev/null 2>&1; then echo "$(( ($(date +%s%N) - t0) / 1000000 ))ms"; return 0; fi; sleep 0.05; done
  echo TIMEOUT; return 1
}
qstop() { QT kill-session -t $1 2>/dev/null; }
# Never writes your files: it says what QA changed in the mod's store, and how to put it back.
qstopall() {
  QT kill-server 2>/dev/null
  local saved real
  for saved in "${Q:?}"/store-saved/*.json; do
    [ -f "$saved" ] || continue
    real="$STORE/$(basename "$saved")"
    cmp -s "$saved" "$real" || echo "QA changed $real; to put it back: cp '$saved' '$real'"
  done
  grep -o "\"${Q:?}/[^\"]*\"" "$HOME/.claude.json" 2>/dev/null | sort -u | sed 's/^/trusted by QA (in ~\/.claude.json): /'
}
# The note file holding some text, in a folder.
qfind() { local f; f=$(grep -l -F -- "$2" "$1"/*.md 2>/dev/null | head -1); [ -n "$f" ] && echo "$f"; }
