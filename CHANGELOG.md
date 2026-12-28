# Changelog

What changed in each release. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0, a minor version (0.x) may break things; the mods interface it builds on is still changing too.

Add to **Unreleased** as you go; `tools/release.sh` turns it into the next version.

## [Unreleased]

### Added

- A notes panel for [T3 Code](https://t3.codes)'s built-in browser: see your notes beside the thread, and put them in the message box with a click or the pane's keys. It shows this project's notes; `ctrl+s` shows every project's. It works from T3 Code on another computer too. `ostrakon t3 --setup` says how to add it (README, Notes panel in T3 Code).
- In [T3 Code](https://t3.codes), which can't show the pane, `/jot` alone lists this project's open notes with numbers, `;1` sends that note to Claude, and `// text` saves one (README, T3 Code and other agents). `claude -p "/jot"` lists them too.
- `ostrakon mcp` gives Codex and other coding agents the `jot`, `notes` and `archive` tools Claude has.

### Removed

- `ostrakon scratch`, the terminal scratchpad. Any editor does the job, and `ostrakon jot` still saves notes from the terminal. Your page stays where it was, `~/.local/share/ostrakon/scratch/scratch.md` unless you moved it, and `ostrakon scratch` says where. If you bound a key to it, remove the bind. You can delete the `scratch` folder an update leaves in the checkout.

### Fixed

- With a hub set, `claude -p` and other headless sessions no longer wait up to 25 seconds before the next turn or before exiting.
- An edit made in Obsidian or another editor at the same moment as ostrakon saves the note counts as an edit, so an older copy from elsewhere can't replace it.
- A session paused for over a minute just as it takes a note's lock no longer takes it from the session that has it by then.

## [0.12.0] - 2026-12-23

### Added

- `ostrakon sync` keeps your notes in sync with the hub and the mirror folder while no Claude Code session runs. `./install.sh --sync` runs it as a systemd user service, `ostrakon sync --status` and `ostrakon doctor` say how it's doing, and `ostrakon update` restarts it (README, Sync with no session running).
- `cmd | ostrakon jot -` saves what comes in on stdin as a note, newlines kept.
- `ostrakon jot --selection` saves the text highlighted on the desktop and shows it in a notification. Bind it to a key (README, Save the highlighted text).
- `ostrakon scratch` opens a plain-text page in the terminal to think on. It saves as you type, and on `ctrl+q` or when the window closes, and opens again where you left the cursor; `ctrl+g` shows the keys. A second window opens the page read-only. If the window holding it can't be confirmed running, the status line names the lock to remove. An edit from another editor reloads, or, if the page has unsaved changes too, is kept as `scratch.<time>.md` beside it. Linux and macOS; `ostrakon doctor` says whether it can run.
- In `ostrakon scratch`, `ctrl+z` and `ctrl+y` undo and redo a word at a time; a pause of a second, a paste or a cut is a step of its own. `ctrl+c` and `ctrl+x` copy and cut the selection to the clipboard (with `wl-copy`, `pbcopy` or `xclip`, and through the terminal), and the status line says how many characters, or that only the terminal was asked to copy, so you know to check. `ctrl+q` waits for a cut's copy to finish, and asks before quitting with cut text that reached no clipboard. It also waits for a send to write its note, for up to 6.5 s, and asks before quitting past that. A mouse drag takes the character under the pointer, as the terminal's own selection does; Shift+drag still hands the mouse to the terminal.
- In `ostrakon scratch`, `ctrl+s` sends the selection, or the line the cursor is on, as a note. A leading `@name` files it under that project; otherwise it goes under the project of the folder you started in, if your notes have that project. The page isn't changed, and the status line says where it went. A send that's refused says so, even when a later send has saved.
- The README covers `ostrakon scratch`: its keys, where the page lives, and a key that shows it on Hyprland and Omarchy (README, Terminal scratchpad).

### Changed

- After updating, restart every open Claude Code session. One still on an older version can take a newer one's locks and drop its sync records, which can lose text.
- Tested with Claude Code 2.1.356 and Bun 1.5.0.
- A notes folder or mirror folder that held notes and is now missing or empty (a drive not mounted) is left alone. Sessions and `ostrakon jot` save nothing there and say so, rather than making a new folder; before, a mirror's only note could be archived, or every note written onto the bare mount point. To start over in an empty folder, put any file in it.
- `ostrakon jot` refuses a note over 64 KB.
- The hub refuses a note over 64 KB, from sync, `/api/jot` and the phone. A note it already holds over the cap still syncs, but can't grow.
- In the phone app, Save on a note over 64 KB keeps the text and says it's too long.
- In the pane, a note the hub refuses (over 64 KB) stays queued and the footer says why. It isn't sent again until you change it, or the hub's copy of it changes.
- `ostrakon jot` reads a lone `-` as "read stdin". To save a `-` in the text, put `--` before the text.
- In the pane, ↓ on the last note goes back to the top of the list, and `k` on the top row goes to the bottom.
- In the phone app, the project search takes focus when the project picker or Move to opens, so you can type straight away.
- In the phone app, Enter in the project search picks the first project that matches.

### Fixed

- A note's text is no longer lost when a newer copy from another device replaces it before the hub's refusal of it is known here: while its answer is still out, after an edit on top of refused text, when the answer never came, or when the sync cache can't be read. The text is kept as a new note, as a refused edit already was.
- Editing or deleting a note the hub refused in the mirror folder no longer leaves an extra note each time.
- A mirror whose `Archive` folder is a link to the notes folder, or to the mirror itself, is refused with the reason; before, notes' files were moved out of the notes folder, or notes archived.
- While the notes folder is missing, the record of notes the hub refused is no longer dropped.
- A session in a container and one outside it no longer take each other's locks while they're in use, which could lose a change to a note or to the sync record. `ostrakon doctor` showed it as `lock … was no longer ours at release`. Restart open sessions to get the fix: one from before it still takes locks (SPEC §6.2).
- Two sessions started with different time zones (`TZ`) no longer take each other's note locks. Each lock now also records its owner's start time in UTC (SPEC §6.2).
- A note the hub refused (over 64 KB) is no longer sent to it again at every session start or mod reload; it goes again once it changes, or with another hub.
- An edit the hub refused is no longer lost when a newer copy of the note arrives (say the phone fixed a typo in the hub's older copy): the refused text is saved as a new note first, and the pane's footer says `edit kept as a new note`.
- With the hub refusing a note and the mirror unavailable at once, the pane's footer gives each its own queued count; it could show the hub's reason with the mirror's count. With a note picked in a 48-column pane, a refusal keeps its count.
- Two sessions saving the sync record at the same moment no longer drop a refusal or a kept edit one of them just recorded, which could send a refused note to the hub again.
- After `/clear` or `/resume`, the pane's footer still says the hub is offline, refused the token or refused a note. It went blank until something changed.
- `ostrakon scratch`, `jot`, `pair`, `hub` and `doctor` no longer load a `bunfig.toml` from the folder they're started in.
- `ostrakon jot` and `ostrakon scratch` refuse a note with a NUL character from every source, not only stdin.
- `ostrakon jot` and `ostrakon scratch` no longer read a `.env` file in the folder you run them from, so its `OSTRAKON_HUB_URL` can't send your notes to another hub.
- `ostrakon scratch` no longer keeps half of another editor's save as the conflict copy when that editor (Obsidian, nvim with `backupcopy=yes`) writes the page in place while the scratchpad reads it.
- In the pane, Enter pressed straight after ↓ or `j` acts on the row the move went to, even when the list scrolls.
- In the pane, the selected row and the keyboard focus no longer end up a row apart after `g` or another move scrolls a long list, so Enter acts on the row that's highlighted.
- In the phone app, the project picker and Move to fit above the keyboard, so their projects aren't hidden under it.
- In the pane, `g` and ↓ pressed together go to the top and then one row down. Before, the ↓ went one row down from where you were, and the `g` was lost.
- In the pane, `g` from the bottom row no longer sometimes leaves the list on the bottom row with the keyboard focus on the top row.
- In the pane, a note holding one very long run with no spaces (a pasted blob, a minified line), or a long run of spaces or tabs, no longer stops the pane from opening and gets the mod unloaded.
- In the pane, moving through the list stays quick with a very long note in it (up to 64 KB). Each key took up to a third of a second, since the rows and the preview read the whole note.
- In a narrow pane, a note the hub refuses shows the reason in the footer (`too long: a… · 1 queued`). Before, the reason was cut away.

## [0.11.0] - 2026-11-14

### Fixed

- Fast typing and voice-to-text in the pane's text fields no longer drop letters or mix in earlier text. The search, a new note, the edit card and both pickers keep what you type.

### Changed

- Tested with Claude Code 2.1.325; `ostrakon doctor` now compares your version to that.
- Enter on a note in the pane opens it in full instead of sending it to the prompt. ↑ ↓ or `j` `k` scroll a long note; `t` sends it to the prompt, `s` sends it, `e` edits it, and Enter or Esc goes back. `t` still sends a note straight from the list.

## [0.10.0] - 2026-11-07

### Added

- In the `ctrl+s` project picker, ↓ moves from the field onto the projects, ↑ and ↓ move between them, and Enter picks the one you're on. Typing still narrows the list first, so `conspector` then ↓ ↓ reaches `conspector-working-docs`.
- The same in the `m` move picker: ↓ onto the places, ↑ and ↓ between them, Enter moves the note to the one you're on.
- The key sheet lists `ctrl+x ← / →`, Claude Code's keys that make the pane bigger or smaller.
- The pane's footer says when a newer release is out (`0.10.0 out · ostrakon update`), and after `ostrakon update`, that a restart picks it up (`restart to use 0.10.0`). Once a day the mod runs `git ls-remote --tags origin` in the install script's checkout; marketplace installs never check. On by default: the install script asks once, `./install.sh --no-update-check` turns it off, or set the `updateCheck` option to `false` (README, Update check).

## [0.9.0] - 2026-11-03

### Added

- The phone and web app can ask for a note to be filed as a GitHub issue (**File as issue** in a note's actions). The hub drafts it, the draft shows under **Drafts** with the target repo and whether it's public, and nothing is filed until you choose **File**. Once filed, the note is marked sent with an `issue:` line. Off until the hub has its own tokens for it (below). A request waiting to be filed, or one the hub couldn't tell was filed, can be discarded too; for the second, the issue may still be on GitHub. When the hub couldn't check a repo with GitHub, a note under it shows **File as issue** off with `hub couldn't check this repo`. A note is filed once: the hub records an issue already filed from it with `o` instead of filing another, and refuses to file a note it filed before. Just before filing, the hub checks the repo is still as public or private as the draft says; if it changed, nothing is filed and the request says `<repo> is public now`.
- The hub drafts and files the issues itself, with two tokens of its own in its env file: a fine-grained GitHub token for the repos you choose, and a `claude setup-token` token. Without both, filing is off. It never uses your own `gh` or Claude login. `ostrakon doctor` says whether filing is on, which repos the token can file to and when each token expires (docs/phone.md, Filing notes as issues).
- `o` on a note in the pane fills the prompt to file it as a GitHub issue in the note's own repo, even from another project's session. Claude reads the repo's labels, checks for an issue already filed from the note, says whether the repo is public, and shows you the draft before creating it. Offered only on notes whose project is a github.com repo. Sending the prompt marks the note sent, as `t` does; if you decline the draft, `u` in history (`h`) restores it.
- `ostrakon doctor` checks your keybindings and names any of ostrakon's keys that aren't bound. Without its binding, `ctrl+x tab` from the prompt focuses the band instead of the pane.

### Changed

- New notes and the edit card take several lines: the field wraps, grows to 4 rows (2 when the pane sits above the prompt) and scrolls. Shift+Enter, or `\` then Enter, starts a new line, and a pasted note keeps its lines. Notes that contain `↵` can now be edited in the pane too, and the preview no longer repeats the note while you edit it.
- Capture and the edit card sit between accent rules instead of a frame, and the draft is no longer repeated under the field. Needs Claude Code 2.1.301 or later.

### Fixed

- The hub reads its env file as systemd does: when a key is on more than one line, the last line wins, and spaces around the value, then its quotes, are dropped. Before, the hub took the first line, so after you added a new token under an old one, `ostrakon doctor` checked the new token while the hub used the old one.
- An empty `HUB_DATA=` in the env file means the default data folder. A `HUB_DATA` with a `$`, a quote or a backslash in it isn't added to the hub's sandbox, and setup says why.
- The hub's unit has `~/.local/bin` on its `PATH`, where Claude Code's installer puts `claude`. For a `claude` or `gh` in another folder, `ostrakon doctor` points you at a drop-in (`systemctl --user edit ostrakon-hub`).
- `./install.sh --hub` makes the env file mode 600 even when an empty one is already there.

### Security

- The hub's systemd unit runs it in a sandbox: your home folder is read-only to it except its data folder, and it can't see `~/.ssh`, `~/.gnupg`, `~/.config/gh`, `~/.claude`, your session's D-Bus and systemd sockets, or Docker's socket. The rest of the filesystem is read-only to the hub too. `ostrakon doctor` says whether the running hub has these limits. `ostrakon update` restarts the hub with the new unit. **If you set `HUB_DATA` to another folder in your home**, run `./install.sh --hub` after this update, or the hub can't write its data and won't start (docs/phone.md, What the hub can reach).

## [0.8.1] - 2026-10-25

### Fixed

- `ostrakon update` restarts the hub on this machine when it still runs an older release than the checkout, even with nothing new to pull. Before, it restarted the hub only after pulling new code, so a hub that missed a restart stayed on the old version.
- When the hub runs a different release, `ostrakon doctor` says where to update it: on this machine, that `ostrakon update` restarts it; elsewhere, the hub's host. It used to say "where the hub runs".

## [0.8.0] - 2026-10-25

### Added

- `ostrakon jot [--project <name>] <text>` saves a note of yours from outside Claude Code: into this machine's notes, and to the hub at once if the mod has one set. `ostrakon jot --ask` asks for the note in a small desktop prompt; bind it to a key (README, Notes from the desktop).
- The hub's `/api/jot` takes an optional `source`, for senders other than the phone (a Slack bot, a script): the note is yours, with the source as its origin. Without it, nothing changes.
- In the pane, `g` goes to the top of the list, and pressed again to the bottom.
- The key sheet (`i`) ends with what the row symbols mean (`◆ ▪ ● ○ ↗ · ▸`).

### Changed

- In a new note (`ctrl+n`), `ctrl+s` opens a project picker instead of stepping through every project: type part of a name and press Enter. The picked project now lasts until the pane closes; the next time it opens, new notes go to this session's project again.
- With nothing open in this project but some sent or archived notes, the pane shows the project's heading instead of the empty page: `↓` then `h` shows the history.
- The footer's `ctrl+s` says where it goes (`all projects` or `this project`) instead of `scope`.
- The edit card's `[ esc cancel ]` is now `[ esc back ]`: it keeps the draft, as Esc does, and `e` on that note picks it back up.
- The move picker (`m`) is a field like the new-note project picker: type part of a project's name and press Enter to move the note there. It used to be a list you stepped through with the arrow keys.

### Fixed

- `ostrakon doctor` checks the settings a session actually uses. Installed with `claude plugin install`, that is `pluginConfigs["ostrakon@ostrakon"]` only; before, an `ostrakon` entry left over from `install.sh` went first. With the mod both installed and loaded from a folder, it says sessions use the folder's copy and which settings that copy reads.
- `ostrakon doctor` says when `settings.json` is JSON but not an object, instead of reporting no hub set. It takes `CLAUDE_CODE_PLUGIN_DIRS` from the settings over the shell, as Claude Code does.
- With `CLAUDE_CONFIG_DIR` set but empty, the mod, `ostrakon doctor` and `install.sh` use Claude Code's files in the working directory, as Claude Code does.
- Two notes put into one prompt before you send it (two chips, or a chip and `t`) are both marked sent. Before, only the second was.
- After `m` moves a note out of this project's list, the row that took its place is selected, as after an archive. Before, the search field took the keys.
- After you leave an edit with Esc, the pane opens on the list again, not in the edit card. It opens in the edit card only if it closed while that was showing.
- A note put in the prompt is no longer marked sent when you send a longer note that contains its text with `s`, or when you took its queued prompt back and deleted it.
- If the pane closed in the edit card and that note was sent or archived before it opened again, it now opens on the list. Before, it opened in edit mode with no card and ignored typing until Esc.
- The same goes for a note that leaves the list while the pane is open on its edit card (Claude archives it, its chip fills the prompt and you send it, or another session sends it), and for one that left while `ctrl+x tab` had given the prompt the keys: the pane goes to the list, and `e` on that note picks the draft back up. `ctrl+s` in the edit card (or the key sheet over it) now does nothing; it used to change the scope, which could drop the note being edited from the list.
- `ostrakon doctor` reads the hub's address and token from one plugin entry in the settings, never one from each.
- `ostrakon doctor` and `install.sh` use the settings in `CLAUDE_CONFIG_DIR` when it's set, as Claude Code does.

## [0.7.0] - 2026-10-22

### Added

- `ctrl+x tab` moves the keyboard between the pane and the prompt, and the pane stays open: write in the prompt with your notes beside it, then go back to where you were. A draft the pane was holding goes back into the prompt on the way. To get it, run `./install.sh --keys` from the checkout, or add `"ctrl+x tab": "app:openArtifact"` to the `Chat`, `Pane` and `PaneField` keybindings (README, Keybindings). It takes the place of Claude Code's `ctrl+x tab`, which focuses the band above the prompt; a click still does.
- `ctrl+x i` opens the key sheet from the search field, a new note or the edit card, where `i` is typed instead; closing the sheet goes back to that field. To get it, run `./install.sh --keys` from the checkout, or add `"ctrl+x i": "app:toggleReplTab"` to the `Pane` and `PaneField` keybindings (README, Keybindings).

### Changed

- Esc at the top of the pane (an empty search) hands the keyboard to the prompt and leaves the pane open, instead of closing it. `q`, `ctrl+q` and `ctrl+x s` still close it (`ctrl+x s` from the prompt too).
- The pane's footer shows as many keys as its width takes, not four at most: on a note, `m move` and `y copy` come after the note's own four, then `v pick`, `z fold` and `h history`.
- The band's notes are pulled into the prompt with two keys: type `;` and the note's number (`;2`) in an empty prompt. A lone number no longer does anything, so it answers Claude's numbered questions again. After a turn, `;1` keeps a proposal and `;0` keeps them all. To start a prompt with `;` and a digit, paste it.
- `;2`, or a press on a band chip, leaves an open pane open beside the prompt instead of closing it, so you can keep writing with your notes in view. `t` from the pane still closes it.
- The docked preview is indented so its `▎` bar starts in the same column as the notes' text, instead of at the pane's edge.

### Fixed

- Docked in a short body (8 to 11 rows), the bundle's `[ send ]` button stays on screen: the note list shows fewer notes, then the blank lines go.
- Docked in a short body, the footer stays on the pane's last row: the empty pane, a long search with no match and a new note with its saves no longer push it off.
- The `/jot` hint no longer says Claude won't see the note: Claude does see the command. A `/jot` also stops leaving an empty `ostrakon:` row, and Claude is told the note needs nothing from it, so it doesn't go checking the save.
- The empty pane shows the harvest line when harvest is on.
- The key sheet lists `a` keep and `r` dismiss, and leads with them on a proposed row; its last line is no longer cut off.
- A folded group's footer offers `z unfold`; sent and archived rows show `i keys`.
- The move picker starts on the first project the note can go to, and leaves out the one it's in (it read `move to: none`).
- The move picker and the edit card keep the keyboard when a note arrives, goes or moves in the list while they're open. The picker used to close and lose the destination chosen with the arrow keys, and the card's typing went to the list.
- The preview keeps the age when the path is long, and a long mirror problem leaves the queued count and the keys on the footer.
- With no notes, the band shows the project's whole name.
- The `pocket` setting's description names `;` and the digit.
- Docked, the pane's footer stays on the body's last row, with a short list, no match or no notes, instead of moving up under them. The no-match line is indented like the note rows.
- A folder that gets a git remote is no longer two projects: the notes saved there before the remote move to the remote's project once a session there has synced.

## [0.6.0] - 2026-10-14

### Added

- The install script asks whether to add ostrakon's keybindings to `~/.claude/keybindings.json`, leaving alone any key you've already bound to something else. `--keys` adds them without asking, `--no-keys` skips them.

## [0.5.0] - 2026-10-14

### Changed

- On the phone, the note menu and the project picker open and close faster.
- On the phone, Move to project is now a second page of the note menu instead of a separate picker: tap **Back**, or swipe right, to return to the note's actions.
- On the phone, swipe the note menu down to close it.
- On the phone, tapping a note opens its actions, showing the whole note, instead of editing it. To edit, hold the note and lift your finger, or tap **Edit**. A note is edited in a panel that fills the screen above the keyboard, with Cancel and Save at the top, instead of in the list.
- On the phone, project headings are larger and bolder, in the main text colour, with more space between projects.
- In the pane, a search that matches nothing no longer repeats your text twice below the field: one line says Enter saves it, and a query too long for the field shows once, whole, above that line.
- In the pane, the edit box's buttons name their keys (`esc cancel`, `⏎ save`).

### Fixed

- On the phone, the note menu (⋯ or a long press) and the project picker no longer jump up the screen before settling.
- In the pane, the search field's `⏎ to list` no longer wraps onto a second row, and it's gone when nothing matches, since Enter saves the query then.
- In the pane, Esc clears the search field fully: it used to leave a space behind, which hid the `search notes` placeholder and put what you typed next after it.

## [0.4.0] - 2026-10-12

### Changed

- The pane has one view instead of two: notes are always grouped by project, and typing filters within the groups, hiding projects with no match. Proposed notes show only while the search is empty. `l` and `ctrl+l` (list view) are gone, so you can drop the `ctrl+l` binding; `h` (history) and `z` (fold) work everywhere.

## [0.3.0] - 2026-10-12

### Added

- A logo: a pottery shard. The mark, lockups and icons are in `brand/`, the README opens with it, and the phone app uses it for its icons, its tab and beside its name.
- Install just the mod from Claude Code: `claude plugin marketplace add gaius-codius/ostrakon`, then `claude plugin install ostrakon@ostrakon`. `ostrakon doctor` recognises that install, and warns if the mod is also loaded through `CLAUDE_CODE_PLUGIN_DIRS`; `install.sh` doesn't load it a second time.
- Claude can read and close notes: a `notes` tool lists the notes waiting in this project, another or all of them, with their ids, and an `archive` tool archives one once its work is done (`u` in the pane undoes it).
- Claude's `jot` takes an optional project, so a note about another project lands there.

### Changed

- Claude's `jot` doesn't save a note that's already waiting in the project with the same text; it replies with that note's id. A saved jot's reply gives its id too.
- Harvest doesn't propose a note that's already waiting in the project, or the same note twice from one review.

## [0.2.0] - 2026-10-11

### Added

- `get.sh`: install with one command, without cloning the repo first (`curl -fsSL https://raw.githubusercontent.com/gaius-codius/ostrakon/main/get.sh | bash`). It clones into `~/.local/share/ostrakon-src` and runs `install.sh`.
- `ostrakon doctor`: checks that the mod loads, your notes folder, the hub and its token, and the tools ostrakon needs, and says what to fix. It changes nothing and never prints the token.
- A load report: each session start records which Claude Code version ran the mod, and what went wrong since, in `~/.cache/ostrakon/report.json`. `ostrakon doctor` shows it, so you can see the mod actually works in your version.

### Changed

- A quieter pane and band. The pane has no rules, a coloured dot per project, indented groups and a one-line footer that leads with the selected note's own actions; the band above the prompt gets an opener chip, cuts labels at word ends and marks the newest note. The capture cue and the "saved" confirmation sit on the prompt's hint line.
- Each project keeps the same colour in the pane and on the phone, from a fixed 8-colour palette readable in dark and light themes.
- The phone app, rebuilt: notes grouped under foldable projects, a `⋯` button on every note, Claude's proposals first with Keep and Dismiss, project chips when capturing, search, and swipe-to-archive that springs back unless you mean it. It works offline with its own fonts, follows the phone's light or dark setting, text size and Reduce Motion, and passes an accessibility audit in every state.
- `docs/DESIGN.md` records what the pane and the phone agree on (colours, symbols, wording, motion), and a check keeps it and the code in step.

### Fixed

- The hub no longer shows its internal error messages to callers. A request that isn't valid JSON now gets `invalid JSON body`, and any other failure gets a plain error, with the details in the hub's log.

## [0.1.0] - 2026-10-11

The first public release.

### Added

- The mod: `/jot` and `//` capture, the triage pane (search, list, edit, move, archive, bundle), the Pocket band of numbered chips above the prompt, and `sent` tracking.
- Harvest (opt-in): one review after each turn proposes side issues worth keeping, in `fork` or `light` mode.
- Notes as Markdown files with YAML front matter, merged with the same rules everywhere.
- Sync through the hub (Bun and SQLite, over Tailscale), through a plain folder (Dropbox, Syncthing, an Obsidian vault), or both.
- The phone app: an installable web page for capture and triage, and an iOS Shortcut.
- `ostrakon pair`: a QR code with a one-time code (5 minutes, works once) pairs a phone with the hub; `--token` prints the long-lived link instead.
- The `ostrakon` command (`pair`, `hub`, `update`, `version`), `install.sh` and `update.sh`.

[Unreleased]: https://github.com/gaius-codius/ostrakon/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/gaius-codius/ostrakon/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/gaius-codius/ostrakon/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/gaius-codius/ostrakon/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/gaius-codius/ostrakon/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/gaius-codius/ostrakon/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/gaius-codius/ostrakon/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/gaius-codius/ostrakon/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/gaius-codius/ostrakon/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/gaius-codius/ostrakon/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/gaius-codius/ostrakon/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/gaius-codius/ostrakon/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/gaius-codius/ostrakon/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/gaius-codius/ostrakon/releases/tag/v0.1.0
