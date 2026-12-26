<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/lockup-dark.svg">
    <img src="brand/lockup-light.svg" alt="ostrakon" width="300">
  </picture>
</h1>

A scratchpad for Claude Code. Halfway through a prompt, something else comes to mind: open the pane, note it, close the pane, and your prompt is back as you left it. Later, pull the note into the prompt when you get to it. Claude can jot notes for you too.

In the demo: note something mid-prompt, then add a saved note to the prompt.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/demo.png">
  <img src="docs/images/demo.gif" alt="Half a prompt typed in Claude Code; the ostrakon pane opens and the prompt empties, a note is typed and saved, and when the pane closes the prompt is back as it was. Then the pane opens again, a search finds a note Claude jotted, and t adds it to the prompt under the draft">
</picture>

Notes are kept per project, and the pane shows all of them. Syncing between machines and a phone app are optional.

## What it does

- **Capture** a note in under two seconds, even while Claude is working. Mid-prompt, `ctrl+x s` opens the pane and `ctrl+n` starts a note; close the pane and your draft is back. In an empty prompt, `/jot text` or `//` saves one without opening anything.
- **Gives Claude a `jot` tool**: Claude jots notes it thinks are important or wants to pass on to you. You can also ask it to add one: "jot that down". Claude can also list your notes and archive one once it's done.
- **Triage** open notes across all your projects in a searchable pane: read a long note in full (⏎), edit, move, archive, bundle several into one prompt, or have Claude file one as a GitHub issue (`o`). `o` needs `gh` installed and logged in where Claude runs; it files with your login after showing you the draft, and only for notes in a github.com repo. Sending the prompt marks the note sent; if you decline the draft, restore the note with `u` in history (`h`).
- **Dispatch** a note into the prompt. This project's open notes sit in a row of numbered chips above the prompt (the "pocket"); type `;` and a note's number (`;2`) in an empty prompt to pull it in. A lone number is left alone, so it still answers Claude's numbered questions. Mid-prompt, find the note in the pane and press `t`: it goes in under what you've typed.
- **Harvest** (opt-in): after each turn, an extra review looks for side issues that came up and offers them as notes, which you keep or dismiss. It doesn't change what Claude is doing.
- **Sync**: two-way sync enabled by multiple methods. Through a small hub, a plain folder, Obsidian or a combination of methods ([Sync](#sync)).
- **Desktop**: save a note from a key on your desktop, or from a script, without opening Claude Code: `ostrakon jot` ([Notes from the desktop](#notes-from-the-desktop)).
- **Scratchpad**: a plain-text page in the terminal to think on, where any line can become a note: `ostrakon scratch` ([Terminal scratchpad](#terminal-scratchpad)).
- **T3 Code**: a notes panel beside the thread, for Claude and Codex ([Notes panel in T3 Code](#notes-panel-in-t3-code)).
- **Phone**: capture and triage from your phone with the hub's web app, installed to the Home Screen, or send a note from the share sheet or Siri with an iOS Shortcut. The app can also file a note as a GitHub issue: the hub drafts it and files it once you choose **File** ([Filing notes as issues](docs/phone.md#filing-notes-as-issues)).

Notes are plain Markdown files with some YAML. One per note, in `~/.local/share/ostrakon/` by default, so they are yours to read, grep and back up.

![The ostrakon pane docked beside a Claude Code session, listing open notes across projects, with this project's notes as numbered chips above the prompt](docs/images/pane.png)

## Sync

Sync is optional and works both ways. Add, edit, move or archive a note on one machine or on your phone, and the change shows up everywhere else. If the same note changes in two places, the later change wins everywhere. There are a few ways to sync; use one or combine them:

- **The hub** (`server/`): a small service you run on one of your machines. Your other machines and your phone reach it over Tailscale (the easy option) or your own HTTPS proxy, tunnel or VPN. Changes show up in other sessions within seconds, and the hub also serves the phone app. Setup: [the hub and the phone app](#the-hub-and-the-phone-app-optional).
- **A folder** (the `mirrorDir` option): ostrakon keeps a copy of your notes in a folder, and whatever syncs that folder (Dropbox, Syncthing, any synced drive) carries them between machines. Point it at an Obsidian vault and you can edit notes there too; your edits come back. Obsidian shows each note's metadata as Properties at the top; to hide them, set Settings → Editor → Properties in document to Hidden. No server needed.
- **Both at once**: they work independently, so you can use the hub for your phone and a folder for Obsidian.

**With no session running**, notes sync the next time you open Claude Code. To keep them in sync all the time (Obsidian edits, notes from your phone), run the [background sync](#sync-with-no-session-running).

**On your phone**, the hub's web app installs to the Home Screen and opens straight to a note field. You can triage there too (edit, move, archive, mark sent), and anything you capture offline is kept until the hub is reachable again. To pair a phone, scan the QR code that `ostrakon pair` shows. An iOS Shortcut can send a note from the share sheet or Siri without opening the app. Details: [`docs/phone.md`](docs/phone.md).

<p align="center"><img src="docs/images/phone.png" width="300" alt="The phone app: a note field, then open notes grouped by project, with Claude's proposals marked"></p>

## Install

There are two ways to install it:

- **The install script** gets you the mod and the `ostrakon` command: `jot`, `scratch`, `update`, `doctor`, `pair`, and the hub for syncing and the phone app. Updates come through `ostrakon update`.
- **Claude Code's plugin marketplace** gets you the mod only. There's no `ostrakon` command, so you can't run the hub or pair a phone from it; folder sync, and a hub set up on another machine, still work. Updates come through Claude Code.

Use one or the other. The install script offers to add the [keybindings](#keybindings); with the marketplace, add them yourself.

### Requirements

- **Claude Code** with mods support (see the [mods docs](https://code.claude.com/docs/en/plugins/mods/overview)). Needs 2.1.301 or later, tested with 2.1.356; mods are still changing, so a much older or newer version may not work.
- **git**, and **python3** for the install script (without it, the script tells you the one line to add yourself).
- **For the hub:** [Bun](https://bun.sh) (tested with 1.5.0) to run the hub and to use `ostrakon pair` and `ostrakon jot`, and `qrencode` for the pairing QR code. `install.sh --hub` sets the hub up as a systemd service, so that part is Linux-only for now; elsewhere, run `ostrakon hub` however you like to keep things running.
- **For `ostrakon scratch`:** Bun 1.4.0 or newer, on Linux or macOS ([Terminal scratchpad](#terminal-scratchpad)).

Tested on Linux. macOS should work for the mod but hasn't been tried yet; reports are welcome.

### With the install script

One command clones ostrakon into `~/.local/share/ostrakon-src` and installs the newest release:

```sh
curl -fsSL https://raw.githubusercontent.com/gaius-codius/ostrakon/main/get.sh | bash
```

Add `-s -- --hub` after `bash` to set up the hub too, or `-s -- --main` to follow the newest code on `main` instead of releases. Running it again updates what's there. To read the script before running it: `curl -fsSL https://raw.githubusercontent.com/gaius-codius/ostrakon/main/get.sh -o get.sh`, look it over, then `bash get.sh`.

Or clone the repo wherever you like and run the install script yourself:

```sh
git clone https://github.com/gaius-codius/ostrakon.git
cd ostrakon && ./install.sh --release
```

Either way, the install script:

- switches to the newest [release](https://github.com/gaius-codius/ostrakon/releases) (leave out `--release` to run what's on `main`),
- loads the mod in every Claude Code session, by setting `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` (only if it isn't set already, and it keeps a `.bak` copy),
- adds the `ostrakon` command to `~/.local/bin`,
- and asks whether the mod should check once a day for new releases ([Update check](#update-check)).

It's safe to run again. `./install.sh --hub` also sets up the hub (below).

To try it without installing anything, load it for a single session: `claude --plugin-dir ostrakon/plugin`. To install by hand, add the folder to `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "/path/to/ostrakon/plugin" } }
```

### From the plugin marketplace

```sh
claude plugin marketplace add gaius-codius/ostrakon
claude plugin install ostrakon@ostrakon
```

Update it with `claude plugin update ostrakon@ostrakon`, or turn on auto-update for the marketplace in `/plugin`. A new copy arrives with each release. If you also run the install script, it sees the plugin and doesn't load the mod a second time.

### Updating

```sh
ostrakon update             # or ./update.sh in the repo
ostrakon update --main      # switch to the newest code on main instead of releases
ostrakon update --release   # switch back to releases
ostrakon version
```

If you installed a release, `update` moves you to the newest one; if you're on a branch, it pulls that branch (and stops rather than touch commits of your own). It restarts the hub and the [background sync](#sync-with-no-session-running) if they're running here, after new code or when one still runs an older release, and lists what changed. Restart any open Claude Code sessions to pick up the new version. Each release's changes are in [`CHANGELOG.md`](CHANGELOG.md).

### Update check

```sh
./install.sh --no-update-check   # turn it off
./install.sh --update-check      # turn it back on
```

Once a day, the mod asks the git remote of the checkout it runs from whether a newer release is out. When there is one, the pane's footer shows it, dim: `0.10.0 out · ostrakon update`. After `ostrakon update`, it shows `restart to use 0.10.0` until you restart Claude Code.

- It's on unless you turn it off. The install script asks once; run it again with a flag to change your answer.
- It runs `git ls-remote --tags` against `origin`, the same remote `ostrakon update` uses. The remote's host (GitHub, for the usual install) sees what it sees for any `git fetch`: your IP address and git version. No notes, project names or settings are sent. If it fails (offline, say), nothing is shown.
- Without the install script, set `updateCheck` to `false` in the plugin's options ([Configuration](#configuration)).
- It's skipped when `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set.
- Marketplace installs never check: Claude Code updates them.
- Following `main` (`--main`), it tells you about releases only, not every new commit.

### If something isn't working

```sh
ostrakon doctor
```

It checks that the mod loads, that its [keybindings](#keybindings) are set, which Claude Code version last ran it and whether anything went wrong there, your notes folder, the hub and its token, the background sync, the tools ostrakon needs, and whether `ostrakon scratch` can run here, and says what to fix. It changes nothing and never prints your token, so its output is safe to paste into a bug report.

### Keybindings

A mod can't add keyboard shortcuts of its own, so ostrakon borrows some existing Claude Code actions (which is why the names below look unrelated). The install script asks whether to add these to `~/.claude/keybindings.json` (`--keys` adds them without asking, `--no-keys` skips them). It leaves alone any key you've bound to something else, and any of these actions you've already given a key. To add them by hand:

```json
{
  "bindings": [
    { "context": "Chat", "bindings": { "ctrl+x s": "app:cycleDiffBase", "ctrl+x tab": "app:openArtifact" } },
    {
      "context": "Pane",
      "bindings": {
        "ctrl+x s": "app:cycleDiffBase", "ctrl+x tab": "app:openArtifact", "ctrl+q": "pane:previous",
        "ctrl+f": "app:toggleDiffNoiseFilter", "ctrl+s": "app:toggleDiffPreSession", "ctrl+n": "pane:next",
        "ctrl+x i": "app:toggleReplTab"
      }
    },
    {
      "context": "PaneField",
      "bindings": {
        "ctrl+x s": "app:cycleDiffBase", "ctrl+x tab": "app:openArtifact", "ctrl+q": "pane:previous",
        "ctrl+f": "app:toggleDiffNoiseFilter", "ctrl+s": "app:toggleDiffPreSession", "ctrl+n": "pane:next",
        "ctrl+x i": "app:toggleReplTab"
      }
    }
  ]
}
```

`ctrl+x s` opens and closes the pane, and `ctrl+x tab` moves the keyboard between the pane and the prompt, leaving the pane open (it takes the place of Claude Code's `ctrl+x tab`, which focuses the band above the prompt; a click still does). The other keys work inside the pane. `/jot` and `//` need no setup. The full key list is in [`docs/SPEC.md`](docs/SPEC.md) §4.

## Configuration

Set these under the plugin's options (`pluginConfigs.ostrakon.options` in your settings, or `pluginConfigs["ostrakon@ostrakon"].options` if you installed it with `claude plugin install`):

| Option | Default | What it does |
|---|---|---|
| `notesDir` | `~/.local/share/ostrakon` | Where notes are stored. The `OSTRAKON_DIR` environment variable overrides it. |
| `pocket` / `pocketMax` | on / 5 | The numbered chips above the prompt, and how many show. |
| `harvest` | off | Review each finished turn for side issues worth keeping. |
| `harvestMode` | `fork` | `fork` reviews the whole conversation, tool output included, so it sees more but costs more as the conversation grows. `light` has a small model read only your prompt and Claude's final answer: much cheaper, but it misses more. |
| `harvestMaxPerTurn` | 3 | The most notes harvest offers after one turn. |
| `hubUrl` / `hubToken` | empty | The hub to sync with, and its token. Empty: no hub. |
| `mirrorDir` | empty | A folder to keep a synced copy of your notes in, such as a Dropbox or Syncthing folder or part of an Obsidian vault. |
| `updateCheck` | on | Check once a day for a new release and say so in the pane's footer ([Update check](#update-check)). Install-script installs only. |

## Sync with no session running

```bash
./install.sh --sync
```

This runs `ostrakon sync` as a systemd user service (Linux only for now). It uses the mod's own `hubUrl`, `hubToken`, `mirrorDir` and `notesDir`, so set those first. It's safe beside open sessions.

```bash
ostrakon sync --status      # how it's doing; ostrakon doctor shows this too
ostrakon sync --restart     # after changing those settings
systemctl --user disable --now ostrakon-sync    # turn it off
```

- **Logged out:** it stops when you log out, unless you run `loginctl enable-linger "$USER"`.
- **Without systemd:** run `ostrakon sync` however you like to keep things running.

### If the notes folder's drive isn't mounted

When a folder that held your notes goes missing or is left empty, ostrakon leaves it alone: sessions, `ostrakon jot` and the sync save nothing there and say so, and carry on once it's back. The same goes for the mirror folder. To start over in an empty folder, put any file in it.

## The hub and the phone app (optional)

The hub is a single [Bun](https://bun.sh) file (`server/hub.ts`) that stores notes in SQLite. It only listens on the machine it runs on and needs a token for every request, so you choose how other devices reach it. We use Tailscale, the simplest option: `tailscale serve` gives it an HTTPS address only your devices can reach, and `install.sh` and `ostrakon pair` set it up for you.

```sh
./install.sh --hub
```

This creates a token in `~/.config/ostrakon-hub/env` (if there isn't one yet) and installs and starts the hub as a systemd user service (`server/ostrakon-hub.service`). It then prints the two steps left for you: `loginctl enable-linger`, so the hub keeps running when you log out, and `tailscale serve`, to put it on your tailnet.

To pair a phone, run `ostrakon pair` (it needs `qrencode`) and scan the QR code. The code in it works once and expires after 5 minutes, so the QR never contains the token itself; `--token` prints a link that does.

To run the hub in the foreground instead: `HUB_TOKEN=$(openssl rand -hex 24) ostrakon hub`. The `ostrakon` command reads `HUB_TOKEN` from the environment or from `~/.config/ostrakon-hub/env`. The filing tokens (`GH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`) come only from that file, never from your shell.

Not using Tailscale? Any HTTPS reverse proxy, tunnel or VPN works too; see [Open it](docs/phone.md#open-it).

The service runs `~/.local/bin/ostrakon hub`, so it doesn't matter where the repo lives. It runs in a sandbox: it can't see `~/.ssh`, `~/.gnupg`, `~/.config/gh` or `~/.claude`, and in your home it writes only its data folder ([What the hub can reach](docs/phone.md#what-the-hub-can-reach)). Phone setup, the Home Screen app and the iOS Shortcut are covered in [`docs/phone.md`](docs/phone.md). To file notes as GitHub issues from the phone, see [Filing notes as issues](docs/phone.md#filing-notes-as-issues). Read [`SECURITY.md`](SECURITY.md) before making the hub reachable from other devices.

## Notes from the desktop

Save a note without opening Claude Code. Needs [Bun](https://bun.sh).

```sh
ostrakon jot call the plumber
ostrakon jot -p cc fix the flaky test     # file it under a project
make 2>&1 | tail -5 | ostrakon jot -      # save what comes in on stdin
```

- **Where it goes:** this machine's notes folder, so it shows in your sessions here. If the mod has a hub set, the note goes to the hub at once and reaches your phone and other machines within seconds.
- **Hub down?** The note stays here, and a session or the background sync sends it to the hub later.
- **`--project` / `-p`** takes a project your notes already know, by name or key.
- **`-`** reads the note from stdin and keeps its newlines. A note holds at most 64 KB; longer text is refused.
- **No mod on this machine?** Set `OSTRAKON_HUB_URL` and `OSTRAKON_HUB_TOKEN`. If either is set, both are read from the environment.

### A quick-note key

`ostrakon jot --ask` opens a one-line prompt, saves what you type and shows a notification. Start the line with `@name` to file it under a project: `@cc fix the flaky test`.

Bind `~/.local/bin/ostrakon jot --ask` to a key in your desktop's keyboard settings or your window manager's config. On Hyprland, in `bindings.conf`:

```
bindd = SUPER SHIFT, J, Ostrakon note, exec, ~/.local/bin/ostrakon jot --ask
```

On Omarchy, in `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + SHIFT + J", "Ostrakon note", "~/.local/bin/ostrakon jot --ask")
```

The prompt comes from a tool you likely have already: walker, fuzzel, rofi, wofi or zenity. On Omarchy it uses Omarchy's own prompt. On macOS it uses osascript, which is untested so far.

### Save the highlighted text

`ostrakon jot --selection` saves the text you last highlighted, in any app, and shows it in a notification. Add `-p <name>` to file it under a project.

Bind `~/.local/bin/ostrakon jot --selection` to a key. On Hyprland, in `bindings.conf`:

```
bindd = SUPER ALT, J, Ostrakon note from selection, exec, ~/.local/bin/ostrakon jot --selection
```

On Omarchy, in `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + J", "Ostrakon note from selection", "~/.local/bin/ostrakon jot --selection")
```

On GNOME or KDE, add it as a custom shortcut in the keyboard settings.

- **Reads:** the primary selection, with `wl-paste` on Wayland, or `xclip` or `xsel` on X11. Never the clipboard.
- **macOS** has no primary selection, so it saves the clipboard (`pbpaste`) instead. Untested so far.
- **Check what you saved.** The selection holds whatever you highlighted last, which can be a password. With a hub set up, the note reaches your phone and other machines within seconds.

### From other apps

A Slack bot, a script or another machine can post to the hub's `/api/jot` with a `source`. The note is yours, and the source is kept as where it came from. See [`docs/phone.md`](docs/phone.md#ios-shortcut-jot-to-ostrakon).

## T3 Code and other agents

### Notes panel in T3 Code

[T3 Code](https://t3.codes) can't show the pane, so ostrakon has a panel for its built-in browser. It works in Claude and Codex threads, in the desktop app.

To set it up, once:

1. On the computer your T3 Code threads run on, start the panel and print its settings:

   ```sh
   ostrakon t3 --setup
   ```

2. In T3 Code, go to Settings → Projects → **Default actions** → **Add action**, and fill in the name, command and preview URL it printed. Pick a shortcut too, such as `alt+n`.
3. Turn on **Open preview automatically when this action runs**. Leave the other switches off: run on worktree creation, the action can open the panel on the wrong thread.
4. Open a thread and press the shortcut. Your notes open beside it.

If T3 Code on your laptop connects to another computer, the threads run on that other computer: do step 1 there. You don't need a [hub](#the-hub-and-the-phone-app-optional).

Using it:

- **The `↵` icon, or `t`,** puts a note in the message box. Nothing is sent until you send it.
- **Several notes:** pick them with the circles or `v`, then **Put in message** or `b`.
- **Claude threads** mark the notes sent when your message goes out with them. In other threads, press **Mark sent** after putting one in.
- **A draft already in the message box** stays. T3 Code offers **Replace draft**.

To reach the panel from the message box:

| Keys | What happens |
|---|---|
| your action's shortcut | opens the panel, each time in a new tab. If the cursor is in the address bar, `enter` moves the keyboard into the panel |
| `ctrl+shift+j`, then `enter` | shows the panel again, with the keyboard in it |
| `f6`, then `enter` | moves the keyboard to it when it's already showing |
| `shift+f6` | goes back to the message box |

Inside it, the keys are the pane's: `j` `k` move, `⏎` reads the whole note, `t` puts it in the message, `e` edits, `d` archives, `u` undoes, `f` searches, `n` writes a new one. `i` lists them all. It doesn't have send (`s`), move (`m`), history (`h`) or file as an issue (`o`).

- **From another computer,** T3 Code asks before each note goes in the message: choose **Open**. Between two Linux computers, or two Macs, ostrakon can't tell them apart, and the note goes to the T3 Code on the computer the threads run on.
- **"This site can't be reached"** means the panel isn't running. Run `ostrakon t3 --setup` on the computer your threads run on, then press the shortcut again.
- **"This address has no key, or an old one"** means the action's preview URL is from another computer, or out of date. Each computer has its own key. Run `ostrakon t3 --setup` on the computer your threads run on, and put the whole URL it prints in the action, with the part after `#`.
- **A new tab carries on from the last one** in that thread: a half-written note, picks and an open edit are still there.
- **"ostrakon isn't running"** each time you run the action means T3 Code can't find the command. Check that `~/.local/bin` is on your `PATH`, then restart T3 Code.
- **The preview URL holds a key to your notes** on the computer the threads run on. Don't put it in a file you share, such as `t3.json`.
- **It shows the notes on the computer the threads run on,** and doesn't sync them itself. An open Claude Code session or the [background sync](#sync-with-no-session-running) there does.
- **The port** is 47913. Set `OSTRAKON_PANEL_PORT` to change it, and run `--setup` again.

### Typed shortcuts in T3 Code

T3 Code loads the mod with your Claude Code settings. In a Claude thread, send these as messages:

| Send | What it does |
|---|---|
| `// call the plumber` | saves a note; Claude doesn't see it |
| `/jot` | lists this project's open notes, numbered |
| `;2` | gives Claude note 2 from that list, and marks it sent |
| `;2 and add a test` | the same, with your words under the note |

- **The numbers are the last list's**, so a note saved since doesn't shift them. Send `/jot` again for a new list.
- **`//` works on one line only.** A pasted block of code that starts with a comment goes to Claude as it is.
- T3 Code shows the reply to `//` as a notice starting "Prompt dropped by a hook". That's Claude Code's wording: the note is saved.

### Codex and others

`ostrakon mcp` is an MCP server with the three tools Claude has: `jot`, `notes` and `archive`. For Codex, in the terminal or in T3 Code:

```sh
codex mcp add ostrakon -- ~/.local/bin/ostrakon mcp
```

- **Any agent that runs MCP servers** can use the same command. Start it in the project's folder: that decides which project the notes go under.
- **Don't add it to Claude Code** where the mod is loaded, or to T3 Code's own server list, which gives it to Claude too: Claude has these tools already.
- **Notes it saves are marked as Claude's** (`◆`), whichever agent wrote them.
- **It doesn't sync.** An open Claude Code session or the [background sync](#sync-with-no-session-running) sends its notes on.

## Terminal scratchpad

```sh
ostrakon scratch
```

A plain-text page in the terminal to think on. Write freely, then press `ctrl+s` to save the line you're on, or the selection, as a note. Only what you send becomes a note.

- **Needs** Bun 1.4.0 or newer, on Linux or macOS (x64 or arm64). macOS is untested so far. The first run installs its packages. `ostrakon doctor` checks that it can run here.
- **Saves as you type**, within a second, and on `ctrl+q` or when the window closes. It opens again with the cursor where you left it.

### Keys

| Key | What it does |
|---|---|
| `ctrl+s` | Save the selection, or the current line, as a note |
| `ctrl+c` / `ctrl+x` | Copy / cut the selection |
| `ctrl+z` / `ctrl+y` | Undo / redo |
| `ctrl+q` | Save and quit |
| `ctrl+g` | Show the keys, including the moves |

- **Sending:** start the text with `@name` to file it under a project your notes already know: `@cc fix the flaky test`. Otherwise it goes under the project of the folder you started `ostrakon scratch` in, if your notes know that project, else it's unfiled.
- **Where it goes** shows on the status line before you send (`ctrl+s send to cc`), and after: `Saved to cc.`
- **Limit:** a note holds at most 64 KB. Longer text is refused, and nothing is saved.
- **The page stays as it is** after a send: nothing is marked or removed.
- **Copying** goes to the clipboard with `wl-copy` (Wayland), `pbcopy` (macOS) or `xclip` (X11). It also goes through the terminal (OSC 52), which works over ssh where your terminal allows it; tmux and other multiplexers may drop it. With no clipboard tool, the status line says the copy went only through the terminal, so you know to check.
- **Selecting:** drag with the mouse, or hold Shift with the arrows, `ctrl+home` or `ctrl+end`. Shift+drag selects for the terminal instead, in most terminals.
- **Pasting** uses your terminal's paste key.
- **Undo** goes back a word at a time. A pause of a second, a paste or a cut is a step of its own.

### Where the page lives

`~/.local/share/ostrakon/scratch/scratch.md`, or `$XDG_DATA_HOME/ostrakon/scratch/` if that's set. Set `OSTRAKON_SCRATCH_DIR` to keep it somewhere else.

- **Plain text.** You can open it in another editor too. The scratchpad reloads it when it changes. If both changed, it keeps its own text and saves the other version beside it as `scratch.<time>.md`.
- **One window at a time.** A second window opens the page read-only.
  - If the status line names `scratch.lock`, the window holding the page may have crashed (on a machine whose name has since changed, say). Close any other window that has it open, then remove that folder.
- **Not synced.** The hub and the folder sync never see the page. You can sync its folder yourself (Syncthing, Dropbox):
  - An edit made on two machines at once becomes that tool's conflict copy.
  - The window's lock (`scratch.lock`) syncs too. While the page is open on one machine, it opens read-only on the other.

### A quick-launch key

Bind a key to open your terminal running the scratchpad, such as `kitty -e ~/.local/bin/ostrakon scratch`.

On Hyprland, a special workspace shows and hides the page over whatever you're doing (Hyprland calls this a "scratchpad"). `super+ctrl+j` shows it, and opens the page there when the workspace is empty. Press it again to hide the page; it keeps running. Use your terminal in place of `kitty`.

In `hyprland.conf`:

```
workspace = special:ostrakon, on-created-empty:[workspace special:ostrakon silent] kitty -e ~/.local/bin/ostrakon scratch
bindd = SUPER CTRL, J, Ostrakon scratchpad, togglespecialworkspace, ostrakon
```

In `hyprland.lua`, or on Omarchy in `~/.config/hypr/bindings.lua` (Omarchy opens its default terminal with `xdg-terminal-exec`):

```lua
hl.bind("SUPER + CTRL + J", hl.dsp.workspace.toggle_special("ostrakon"), { description = "Ostrakon scratchpad" })
hl.on("workspace.created", function(ws)
  if ws and ws.name == "special:ostrakon" and ws.is_empty then
    hl.exec_cmd("xdg-terminal-exec ~/.local/bin/ostrakon scratch", { workspace = "special:ostrakon silent" })
  end
end)
```

Both were tried on Hyprland 0.56.

## Known limitations

These come from Claude Code's mods interface, which is still new, and should go away as it matures.

- **Claude Code updates can break things.** Mods change between versions. If something stops working after an update, run `ostrakon doctor` and mention your Claude Code version when you report it.

More, including a couple of folder-sync edge cases, in [`ROADMAP.md`](ROADMAP.md#known-limitations).

## Development

- How it's designed, and notes on the platform it builds on: [`docs/SPEC.md`](docs/SPEC.md). How it looks: [`docs/DESIGN.md`](docs/DESIGN.md). Ideas for what's next: [`ROADMAP.md`](ROADMAP.md).
- `tools/check.sh` runs every check: `claude plugin validate`, the design check ([`docs/DESIGN.md`](docs/DESIGN.md) against the code), the type-check, `claude plugin test` and the hub's tests. The mod's tests and type-check need the `claude` CLI installed, because the mods test kit and types ship with it. CI runs the tests on the version `bin/tested-with` names.
- The hub's tests need only [Bun](https://bun.sh): `cd server && bun test`.
- How to contribute, and how releases are made: [`CONTRIBUTING.md`](CONTRIBUTING.md).
- `tools/` also has the screenshot pipeline and some experiment scripts; they write to `working-docs/`, which git ignores.

## License

[MIT](LICENSE)
