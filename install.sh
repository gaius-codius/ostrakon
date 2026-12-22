#!/usr/bin/env bash
# Installs ostrakon from this checkout. Safe to run again; it skips what is already done.
#   ./install.sh         the mod (in every Claude Code session) and the `ostrakon` command
#   ./install.sh --hub   also the hub: a token, the systemd user unit, started now and at login
#   ./install.sh --sync  also the sync: a systemd user unit that keeps notes in sync with no session running
#   --keys / --no-keys   add the README's keybindings without asking, or skip them (default: ask)
#   --update-check / --no-update-check
#                        turn the daily check for new releases on or off without asking (default: ask once)
#   --release            first move this checkout to the newest release (what the README's install does)
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
BIN=$HOME/.local/bin
# As Claude Code finds its settings: CLAUDE_CONFIG_DIR when set, else ~/.claude. Set but empty,
# Claude Code keeps it as it is, so its files are the ones in the working directory.
if [ -z "${CLAUDE_CONFIG_DIR+set}" ]; then CONFIG_DIR=$HOME/.claude
elif [ -z "$CLAUDE_CONFIG_DIR" ]; then CONFIG_DIR=$PWD
else CONFIG_DIR=$CLAUDE_CONFIG_DIR; fi
SETTINGS=$CONFIG_DIR/settings.json
ENV_FILE=$HOME/.config/ostrakon-hub/env
UNIT_DIR=$HOME/.config/systemd/user
SYNC_ENV=$HOME/.config/ostrakon-sync/env
KEYS_FILE=$CONFIG_DIR/keybindings.json

want_hub=0 want_sync=0 want_release=0 want_keys=ask want_check=ask rest=()
for arg in "$@"; do
  case $arg in
    --hub) want_hub=1; rest+=("$arg") ;;
    --sync) want_sync=1; rest+=("$arg") ;;
    --release) want_release=1 ;;
    --keys) want_keys=yes; rest+=("$arg") ;;
    --no-keys) want_keys=no; rest+=("$arg") ;;
    --update-check) want_check=yes; rest+=("$arg") ;;
    --no-update-check) want_check=no; rest+=("$arg") ;;
    -h | --help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option: $arg" >&2; exit 1 ;;
  esac
done

say() { printf '%s\n' "$*"; }
has() { command -v "$1" >/dev/null; }

# Checking out a release rewrites this file, so the move and the re-run are one command bash reads whole.
if [ $want_release = 1 ]; then
  {
    "$ROOT/update.sh" --release && exec "$ROOT/install.sh" ${rest[@]+"${rest[@]}"}
    exit 1
  }
fi

has claude || say "! claude not found: install Claude Code (with mods support) to use the mod"

# The mod: CLAUDE_CODE_PLUGIN_DIRS in the settings, set only when it isn't already.
say "== mod"
if ! has python3; then
  say "! python3 not found; add this to $SETTINGS yourself:"
  say "  { \"env\": { \"CLAUDE_CODE_PLUGIN_DIRS\": \"$ROOT/plugin\" } }"
else
  mkdir -p "$(dirname "$SETTINGS")"
  python3 -I - "$SETTINGS" "$ROOT/plugin" <<'EOF'
import json, os, shutil, sys
path, plugin = sys.argv[1], sys.argv[2]
try:
    settings = json.load(open(path)) if os.path.exists(path) else {}
except ValueError:
    print(f"! {path} isn't valid JSON; add env.CLAUDE_CODE_PLUGIN_DIRS = {plugin} yourself")
    sys.exit(0)
env = settings.setdefault('env', {})
current = env.get('CLAUDE_CODE_PLUGIN_DIRS', '').strip()
if settings.get('enabledPlugins', {}).get('ostrakon@ostrakon'):
    print("installed from the marketplace (ostrakon@ostrakon), so not loading it from here too")
elif plugin in current:
    print(f"already loaded from {plugin}")
elif current:
    print(f"! CLAUDE_CODE_PLUGIN_DIRS already names other folders ({current}); add {plugin} to it yourself")
else:
    if os.path.exists(path):
        shutil.copy2(path, path + '.bak')
    env['CLAUDE_CODE_PLUGIN_DIRS'] = plugin
    with open(path, 'w') as out:
        json.dump(settings, out, indent=2)
        out.write('\n')
    print(f"set CLAUDE_CODE_PLUGIN_DIRS in {path}" + (f" (backup: {path}.bak)" if os.path.exists(path + '.bak') else ''))
EOF
fi

# The keybindings: the README's (bin/keybindings.json, which doctor checks too), added to
# keybindings.json beside the settings, key by key. A key bound to something else, or an action the
# person already gave another key, is left as it is.
keys_py=$(cat <<'EOF'
import json, os, shutil, sys
mode, path, wanted = sys.argv[1], sys.argv[2], sys.argv[3]
want = json.load(open(wanted))
try:
    keys = json.load(open(path)) if os.path.exists(path) else {}
    blocks = keys.setdefault("bindings", [])
    assert isinstance(blocks, list)
except (ValueError, AssertionError):
    print(f"! {path} isn't valid keybindings JSON; add them yourself: README.md, Keybindings")
    sys.exit(1)
added, skipped = [], []
for context, chords in want.items():
    mine = [b for b in blocks if isinstance(b, dict) and b.get("context") == context]
    bound = {k: v for b in mine for k, v in b.get("bindings", {}).items()}
    for key, action in chords.items():
        if bound.get(key) == action:
            continue
        if key in bound:
            skipped.append(f"{context} {key} (bound to {bound[key]})")
        elif action in bound.values():
            skipped.append(f"{context} {action} (already on another key)")
        else:
            if not mine:
                mine = [{"context": context, "bindings": {}}]
                blocks.append(mine[0])
            mine[0].setdefault("bindings", {})[key] = action
            added.append(f"{context} {key}")
if mode == "check":
    if not added:
        print(f"already set in {path}" + (f"; left alone: {', '.join(skipped)}" if skipped else ""))
    sys.exit(0 if added else 1)
if os.path.exists(path):
    shutil.copy2(path, path + ".bak")
else:
    keys = {"$schema": "https://www.schemastore.org/claude-code-keybindings.json", **keys}
with open(path, "w") as out:
    json.dump(keys, out, indent=2)
    out.write("\n")
print(f"added {len(added)} keys to {path}" + (f" (backup: {path}.bak)" if os.path.exists(path + ".bak") else ""))
for s in skipped:
    print(f"  left alone: {s}")
EOF
)
say "== keybindings"
if [ $want_keys = no ]; then
  say "skipped; to add them later: ./install.sh --keys"
elif ! has python3; then
  say "! python3 not found; add them yourself: README.md, Keybindings"
elif python3 -I -c "$keys_py" check "$KEYS_FILE" "$ROOT/bin/keybindings.json"; then
  answer=n
  if [ $want_keys = yes ]; then
    answer=y
  elif { : </dev/tty; } 2>/dev/null; then
    # From /dev/tty, so the question still works when get.sh is piped into bash.
    read -r -p "add ostrakon's keybindings (ctrl+x s opens the pane, ctrl+x tab moves the keys to it and back) to $KEYS_FILE? [Y/n] " answer </dev/tty || answer=n
    answer=${answer:-y}
  fi
  case $answer in
    [Yy]*) mkdir -p "$(dirname "$KEYS_FILE")"; python3 -I -c "$keys_py" apply "$KEYS_FILE" "$ROOT/bin/keybindings.json" ;;
    *) say "not added; to add them later: ./install.sh --keys (or by hand: README.md, Keybindings)" ;;
  esac
fi

# The update check: the mod's updateCheck option (on unless set), in pluginConfigs.ostrakon.options.
# Asked once: a value already set is kept unless a flag changes it. A marketplace install never
# checks (Claude Code updates it), so there's nothing to ask.
check_py=$(cat <<'EOF'
import json, os, shutil, sys
mode, path = sys.argv[1], sys.argv[2]
try:
    settings = json.load(open(path)) if os.path.exists(path) else {}
except ValueError:
    print("invalid")
    sys.exit(0)
if mode == "get":
    if settings.get("enabledPlugins", {}).get("ostrakon@ostrakon"):
        print("marketplace")
    else:
        value = settings.get("pluginConfigs", {}).get("ostrakon", {}).get("options", {}).get("updateCheck")
        print("unset" if value is None else ("on" if value else "off"))
    sys.exit(0)
options = settings.setdefault("pluginConfigs", {}).setdefault("ostrakon", {}).setdefault("options", {})
options["updateCheck"] = mode == "on"
if os.path.exists(path):
    shutil.copy2(path, path + ".bak")
with open(path, "w") as out:
    json.dump(settings, out, indent=2)
    out.write("\n")
EOF
)
say "== update check"
if ! has python3; then
  say "! python3 not found; it's on unless you set pluginConfigs.ostrakon.options.updateCheck to false in $SETTINGS"
else
  current=$(python3 -I -c "$check_py" get "$SETTINGS")
  case $current in
    invalid) say "! $SETTINGS isn't valid JSON; set pluginConfigs.ostrakon.options.updateCheck yourself" ;;
    marketplace) say "installed from the marketplace: Claude Code updates it, so no check" ;;
    *)
      answer=$want_check
      if [ "$answer" = ask ] && [ "$current" != unset ]; then
        answer=keep
      elif [ "$answer" = ask ] && { : </dev/tty; } 2>/dev/null; then
        read -r -p "check once a day for new releases (git ls-remote to this checkout's remote; the pane's footer says when one is out)? [Y/n] " answer </dev/tty || answer=n
        answer=${answer:-y}
      elif [ "$answer" = ask ]; then
        answer=keep
      fi
      case $answer in
        keep) say "${current/unset/on (the default)}; to change it: ./install.sh --update-check or --no-update-check" ;;
        [Yy]*) python3 -I -c "$check_py" on "$SETTINGS"; say "on: set in $SETTINGS" ;;
        *) python3 -I -c "$check_py" off "$SETTINGS"; say "off: set in $SETTINGS; to turn it on: ./install.sh --update-check" ;;
      esac
      ;;
  esac
fi

# The command: a link in ~/.local/bin, never over a file that isn't one of ours.
say "== ostrakon command"
mkdir -p "$BIN"
if [ -e "$BIN/ostrakon" ] && [ ! -L "$BIN/ostrakon" ]; then
  say "! $BIN/ostrakon exists and isn't a link; left alone"
else
  ln -sfn "$ROOT/bin/ostrakon" "$BIN/ostrakon"
  say "linked $BIN/ostrakon"
fi
case ":$PATH:" in *":$BIN:"*) ;; *) say "! $BIN isn't on your PATH; add it to use \`ostrakon\`" ;; esac
has bun || say "! bun not found: the command and the hub need it (https://bun.sh)"

# The sync with no session (server/ostrakon-sync.service).
if [ $want_sync = 1 ]; then
  say "== sync"
  has bun || { say "! the sync needs bun"; exit 1; }
  has systemctl || { say "! no systemctl: run the sync yourself with \`ostrakon sync\`"; exit 1; }
  # What the unit can't see: where this shell says the settings, the mod and the notes are.
  mkdir -p "$(dirname "$SYNC_ENV")" "$UNIT_DIR"
  {
    echo "# Written by ./install.sh --sync from the shell it ran in; run it again after a change."
    for name in CLAUDE_CONFIG_DIR CLAUDE_CODE_PLUGIN_DIRS OSTRAKON_DIR OSTRAKON_CACHE; do
      [ -n "${!name+set}" ] || continue
      value=${!name}
      [ $name != CLAUDE_CONFIG_DIR ] || value=$CONFIG_DIR
      # The unit starts in another folder than this one.
      case $name:$value in CLAUDE_CODE_PLUGIN_DIRS:* | *:/* | *:'~'* | *:) ;; *) value=$PWD/$value ;; esac
      # As systemd reads a quoted value: a backslash before each \ and ".
      printf '%s="%s"\n' "$name" "$(printf '%s' "$value" | sed 's/[\\"]/\\&/g')"
    done
  } > "$SYNC_ENV"
  ln -sfn "$ROOT/server/ostrakon-sync.service" "$UNIT_DIR/ostrakon-sync.service"
  systemctl --user daemon-reload
  systemctl --user enable ostrakon-sync >/dev/null 2>&1 || say "! couldn't enable ostrakon-sync, so it won't start at login: systemctl --user enable ostrakon-sync says why"
  systemctl --user restart ostrakon-sync || true
  # It stops within a moment when nothing is set to sync, or one already runs.
  sleep 2
  if systemctl --user is-active --quiet ostrakon-sync; then say "ostrakon-sync is running"
  else say "! ostrakon-sync isn't running: ostrakon sync --status, or journalctl --user -u ostrakon-sync"; fi
  [ $want_hub = 1 ] || say "To keep it running while logged out: loginctl enable-linger \"\$USER\""
fi

[ $want_hub = 1 ] || { say "done. Restart Claude Code to load the mod. For the hub: ./install.sh --hub. To sync with no session running: ./install.sh --sync"; exit 0; }

say "== hub"
has bun || { say "! the hub needs bun"; exit 1; }
has systemctl || { say "! no systemctl: run the hub yourself with \`ostrakon hub\`"; exit 1; }
if [ -s "$ENV_FILE" ]; then
  say "token kept in $ENV_FILE"
else
  mkdir -p "$(dirname "$ENV_FILE")"
  token=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  (umask 077; printf 'HUB_TOKEN=%s\n' "$token" > "$ENV_FILE")
  # umask covers only a new file; an empty one already there keeps its mode.
  chmod 600 "$ENV_FILE"
  say "new token in $ENV_FILE"
fi
mkdir -p "$UNIT_DIR"
ln -sfn "$ROOT/server/ostrakon-hub.service" "$UNIT_DIR/ostrakon-hub.service"
"$ROOT/bin/hub-data-unit"
systemctl --user daemon-reload
# Restart rather than start, so a hub already running picks up the current unit and code.
systemctl --user enable ostrakon-hub >/dev/null 2>&1 || true
systemctl --user restart ostrakon-hub || true
if systemctl --user is-active --quiet ostrakon-hub; then say "ostrakon-hub is running"; else say "! ostrakon-hub didn't start: journalctl --user -u ostrakon-hub"; fi
say "Next, by hand (they change what's reachable, so they're yours to run):"
say "  loginctl enable-linger \"\$USER\"                                     # keep it running while logged out"
say "  tailscale serve --bg --https=8443 http://127.0.0.1:8790             # put it on your tailnet"
say "  ostrakon pair                                                     # then scan with the phone"
