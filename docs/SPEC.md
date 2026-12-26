# Ostrakon: design

Status: in development · Last revised 2026-12-23

How ostrakon works: what it does, how notes are stored and synced, and the facts about Claude Code it depends on. Code comments point to sections of this file as `SPEC §n`.

| Path | What it is |
|---|---|
| `plugin/` | The mod (Claude Code plugin): store, merge, sync adapters, pane and band UI |
| `server/` | The hub (Bun + SQLite) and the phone app (PWA); setup in `docs/phone.md` |
| `phone/` | The phone app for iPhone and Android (Expo), in development; its look is in `docs/DESIGN.md` §10 |
| `scratch/` | The terminal scratchpad, `ostrakon scratch` (OpenTUI on Bun, §14) |
| `bin/ostrakon`, `install.sh`, `update.sh` | The command line (`jot`, `scratch`, `pair`, `hub`, `sync`, `update`, `doctor`, `version`) and the install and update scripts |
| `tools/` | Development tooling: screenshot pipeline, mockups, QA and experiment harnesses (their output goes to the gitignored `working-docs/`) |

---

## 1. Product

A scratchpad inside Claude Code for the thoughts, follow-ups and ideas that come up while you work with Claude, so they get written down instead of derailing the current task or being forgotten.

Three jobs, in priority order:

1. **Capture**: get a thought down in under 2 s, even mid-turn, without losing your place or your prompt draft.
2. **Triage**: see what's pending in this project and across every project and machine; find, edit, tidy and decide.
3. **Dispatch**: turn one note, or a hand-picked set, into a prompt. Never lose a note if dispatch fails.

Throughout, it should be keyboard-first, quick, and calm when you aren't using it.

Ways in: the pane and band in Claude Code (§4, §10), the phone (§9.3), `ostrakon jot` from a launcher or a script (§9.5), and the terminal scratchpad, `ostrakon scratch`: a plain-text page to think on, from which a line or a selection is sent as a note (§14).

### Shape
- **Pane = Launcher**: search-first, fzf-style, with multi-pick and bundle.
- **One view** inside the pane: notes grouped by project, filtered by the search field. No tab bar.
- **Resting state = Pocket**: numbered note chips above the prompt. `;` and a chip's digit in an empty prompt pull that note in (§10).
- **Harvest** (opt-in): after a turn, side issues worth keeping are proposed above the prompt, with **no change to how Claude works** (§8).
- **Sync**: pluggable adapters. A hub (usually reached over Tailscale) that also serves a phone capture form, and a folder adapter for Dropbox, Syncthing and Obsidian (§7).

### Non-goals
Ostrakon is not a full task manager: no due dates, priorities or assignees. It also has no board view, no sharing notes with other people, and no drag-and-drop with the mouse. Scratch pages aren't synced: only what you send from one becomes a note (§14.3).

---

## 2. Platform facts

Claude Code's mods interface has rules and limits that aren't obvious from its API, and many choices later in this document follow from them. This section collects the ones that mattered. Anything marked *unverified* hasn't been tested.

### 2.1 Loading, checks and tests
- A mod is a plugin folder: `.claude-plugin/plugin.json`, `hooks/hooks.json` (`{"modules":["./register.tsx"]}`), the hooks module, and `types/index.d.ts` (required when using `$.state`; named by `"types"` in `plugin.json`).
- Load it with `claude --plugin-dir <dir>` or `CLAUDE_CODE_PLUGIN_DIRS` in `settings.json`. Interactive sessions watch the folder and hot-reload on save.
- `CLAUDE_CODE_PLUGIN_DIRS` is a `:`-separated list; a leading `~` is the home folder, and a relative entry loads nothing. The one in the settings' `env` goes over the shell's, even when it is empty. A copy loaded from a folder is `ostrakon@inline` and reads its options from `pluginConfigs.ostrakon` (or `ostrakon@inline`); one installed with `claude plugin install` is `ostrakon@ostrakon` and reads `pluginConfigs["ostrakon@ostrakon"]`. With both, Claude Code loads only the folder's copy (its debug log says `Plugin "ostrakon" from --plugin-dir overrides installed version`), so the `ostrakon@ostrakon` options go unread. Checked in 2.1.310.
- Claude Code's own folder is `CLAUDE_CONFIG_DIR` when it is set, else `~/.claude`. Set but empty, it is kept as it is: `settings.json` and `themes/` are read from the working directory (the mod reads its themes from `$.session.cwd()`). Checked in 2.1.310.
- The engine writes types to `<mod>/.claude-plugin/types/` on load. Type-check with `npx -y -p typescript@5.6.3 tsc -p <mod>`.
- `claude plugin validate <dir>` checks statically; `claude plugin test <dir>` runs `*.test.ts`. Validation requires:
  - helpers that take `$` are **top-level** functions or consts, not closures inside `register`;
  - `$.state` keys are literals declared in the contract;
  - `$.env.get` names are literals.
- Runtime errors show as dim transcript lines. `claude --debug-file <path>` logs every refusal (`ui.open … asked|unasked`, `ui.focus … moved|denied`).
- A rejected `$` promise that nothing catches fails tests, so add a `.catch` to every call you don't await (especially `$.ui.focus`).
- The test kit (`claude-code/testing`):
  - mock every noun you touch (`mock.clock`, `mock.env`, `mock.store`);
  - op events answer `{ value }`;
  - `session.start` needs a bottom (`on('session.start', ($, e) => ({ cwd: e.cwd }))`);
  - `$.fs` has no implementation, so tests use an in-memory one (`plugin/tests/memdir.ts`);
  - `$.clock.sleep` blocks until `clock.advance(ms)`.

### 2.2 Focus, keys and opening
- **When a pane appears:** one opened in direct response to the person's input (a command, a button press) is placed at any width. One the mod opens "on its own" (a timer, a delayed call) only appears from **144 columns** (110 once the person has opened it). So open inside the triggering handler and check `isPlaced`.
- **When focus is granted:** `focus: true` is honoured only while the prompt is empty and nothing else holds the keys. A band Button press holds the keys, so `onPress` must return the open's promise for the pane to count as asked.
- **Inputs swallow keys:** while an Input has focus every printable key goes to it, so letter hotkeys only work when a Button has focus. The UI therefore always shows which mode you're in and which keys work now.
- **Hotkeys:** a Button `hotkey` is a single lowercase letter, digit or (Claude Code 2.1.333 and later) ASCII punctuation mark, and only works while the pane or band holds focus. Tab/Shift+Tab and Up/Down move between controls natively.
- **Esc:** with `closeOnEscape: true`, Esc raises `ui.close` with origin `person`, the same as the close mark, `ctrl+x x` and the engine's `pane:close`. A `ui.close` hook may refuse it by answering without `next`. The keys still go to the prompt, though, so take them back with `$.ui.open({ id, focus: true })` a moment later. That is how Esc can mean "back" instead of "close".
- **Ctrl chords:** a mod has no way to add a keybinding of its own. (From Claude Code 2.1.333 a `ui.key` hook can take a key pressed at the prompt or in a pane; ostrakon doesn't use it, since 2.1.301 has none.) A Button's `action` prop names an *existing* keybinding action, and the person's chord for it presses the button while it's mounted. Ostrakon borrows actions with no default key (table in §4.5). Contexts: `Pane` (a pane control has focus), `PaneField` (a pane Input or Select has focus), `Chat` (the main prompt). An action the engine is handling at the time never reaches the Button: `app:toggleTerminal`, `app:toggleBrief` and `pane:top` don't, the diff view's actions (the view is closed), `pane:previous` and `pane:next` (with one pane open) and `app:openArtifact` do. A pane's Button gets the person's chord from the prompt too.
- **Giving the keys back:** a mod has no call that gives the prompt the keyboard. Esc does (with `closeOnEscape` it raises the close, which a hook may refuse), and so does closing the pane. So to hand the keys over and keep the pane, close it and open it again without `focus`, inside the press: the press must wait for the open (return its promise) or the reopen counts as unasked and isn't placed under 110 columns.
- A bare `ctrl+x` can't be bound (it prefixes every engine chord), and `ctrl+x x` only closes a pane that holds the keyboard.

### 2.3 Drawing
- **Elements** come from `$.ui.resolve(e)`: Box, Text, Button, Input, Select, Link, Code, Markdown and Client; Raster and Image are terminal-only; mobile has no Input or Select.
- **Button** `plain` draws `k: label` with the hotkey in `suggestion`; without `plain` the terminal shows `[ label ]` and no hotkey. A digit hotkey on a band Button also fires when the person types that digit alone into an empty prompt and pauses. Ostrakon's band takes no hotkeys for that reason: a lone digit is how the person answers Claude's numbered questions. It reads its own keys in `prompt.edit` instead (§10).
- **The band is shared:** compose other mods' bands with `await next(e)` inside your Box.
- **`$.ui.status`** gets an orange `⚠ <plugin>:` prefix, so it reads like a warning. Avoid it for calm counts.
- **Multi-line fields:** an Input with `rows` of 2 or more (Claude Code 2.1.301 and later) holds several lines (with 1 it is a one-line field, and Shift+Enter starts none): it wraps, scrolls to the cursor, takes a newline from Shift+Enter or a backslash before Enter, keeps a pasted text's lines, and hands Enter's text over whole with its `\n`s. `rows` may change while the person types; focus and cursor stay. Up and Down walk its lines, then move to the element before or after. Focused, it draws its own hint beside the first visible row (`⏎  · \⏎ new line`, about 17 cells). **It draws right only across the pane's whole width** (`bodyColumns - 1` works): inside a frame, after a label on its row, or indented even 2 columns, the focused field collapses to one cut line with the cursor past its end. So capture and the edit card put their field on a row of its own between rules, not in a frame. Without `rows` the field is one line that doesn't scroll: text past its end is cut with `…` while the cursor runs on. A text ending in `\` can't be submitted with Enter, which starts a new line there. Checked in 2.1.312.
- **Placement:** docked beside the transcript (`placement: 'dock'`, fullscreen and wide) or inline above the prompt. Size to `e.props.bodyColumns` and `scroll.bodyRows`.
- **Redraws:** `$.state` (`atom`, `read`, `update`) redraws its readers; `ui.render` hooks may read state but never write it. Redraws are capped at about 10 per second.
- **First paint lags `ui.open`** by up to about 1 s on a cold module (matters for screenshots).

### 2.4 Prompts
- `$.prompt.fill({ text, mode })` sets the draft; `$.prompt.read()` returns `{ text, cursor }`.
- `$.prompt.submit({ text })` is framed for Claude as the plugin's message; `asUser: true` sends it as the person's words. Either way, **`@file` mentions and pasted images are not expanded** for a mod's prompt. A dispatch that must behave exactly like typing goes through `fill` and the person pressing Enter.
- A `prompt.submit` hook returning `{ drop: '…' }` prints "Prompt dropped by a hook" in warning colour. A plugin's own submit has `e.origin.kind === 'plugin'`; the person's has `'composer'`.
- A prompt queued while a shell command runs can go in at once: Claude Code moves the command to the background and hands the prompt to the running turn, so the note is marked sent then. One queued while Claude is writing waits, and can be taken back with ↑. Seen in 2.1.356.

### 2.5 State and storage
- **`$.state` resets** on `/clear`, `/resume` and `/branch`, and `session.start` doesn't fire again. So reload on `session.start` and after `session.end` with reasons `clear` and `resume`; a poll also restores lost state. Don't rely on `classic.SessionStart`: an organization's policy plugin can bypass user plugins' classic hooks. From Claude Code 2.1.333 `$.state.set` takes `lasts: "transcript"`, which keeps a value with the conversation; ostrakon doesn't use it. `session.end` also fires with the reason `unload` when the plugin is turned off, which ostrakon ignores.
- **`$.store`** is kept per config directory. That's fine for preferences, but not for notes.
- **`$.fs.write` is not atomic:** a reader can see a half-written file. Rule: **a file that fails to parse aborts the operation; never write a default over it.** For atomic replacement, write a temp file and `$.process.run(['mv', tmp, final])`. Claude Code 2.1.333 and later also have `$.fs.rename`, and `ifVersion` on `$.fs.write` and `$.fs.remove`; ostrakon keeps to `mv` while it supports 2.1.301.
- Writing inside the plugin folder triggers hot reloads, so keep data outside it.
- There are no file-change events, so poll `$.fs.stat` mtimes.
- `$.session.root()` is the project root; `$.session.repo()` returns `{ root, remote }`, and the remote is the project key that is the same on every machine.
- `$.env.get('NAME')` takes literal names; `OSTRAKON_DIR` points a session at fixture data, and `OSTRAKON_CACHE` moves its machine records (memos, sync caches, the doctor's report) out of `~/.cache/ostrakon`; locks stay there, so every session on the machine shares them.

---

## 3. Information architecture

### 3.1 Note lifecycle
```
            capture (you / phone / harvest-accepted)
                 │
 harvest ──▶ proposed ──keep──▶ open ──dispatch ok──▶ sent ──(kept as history)
                 │               │
              dismiss         archive (d) ──▶ archived
                 ▼               ▲ undo (u)
             dismissed           └─────────────┘
```
- `open` is the inbox. `sent` and `archived` are history; you can browse and restore them. `dismissed` covers rejected harvest proposals.
- Nothing is hard-deleted from the UI. A purge sets a tombstone (§6) after 60 days in history.

### 3.2 Scopes
- **This project**: notes whose `projectKey` matches the session's.
- **All**: every note on every machine.
- **Unfiled**: notes with no project (phone captures by default). They show in All with an `unfiled` chip and can be assigned a project (`m`).

---

## 4. The pane: Launcher

`plugin/src/ui/look.ts` holds every visual constant (glyphs, theme keys, widths, footer and toast wording, the chord table), so a change of look is a one-file edit. What the pane and the phone share (colour roles, the project palette, symbols, motion, fixed copy) is set in [`DESIGN.md`](DESIGN.md), which `tools/check.sh` holds to the code. The mockup mod (`tools/mockups`, `/mock mix <view>`) draws every state. This text is the reference for keys, wording and behaviour; the renders are the reference for spacing and colour.

### 4.1 Visual language
- Colour comes from theme keys, so every theme works, except project colours: a fixed palette shared with the phone, picked by the person's theme. The roles, the palette, the hash and how a theme picks its values are in [DESIGN.md §2–3](DESIGN.md#2-colour-roles).
- The accent (`claude`) marks the current project, row numbers, picks, `◆` and search hits (bold, no underline). The selected row has a `subtle` background and a focus block in column 0. Metadata (age, preview meta, footer labels) is dim. Other projects get a deterministic colour from a hash of their key, drawn on a `●` before their dim name, never on the name; `unfiled` is a grey `○`. `warning` and `error` are kept for real problems.
- No rules but around a field being typed in: one blank row separates the search row, the rows, the preview and the footer. Capture, its target picker and the edit card sit between accent rules (the bottom one docked only), the top one naming them, because a multi-line field can't sit in a frame (§2.3).
- Glyphs and what each means: [DESIGN.md §5](DESIGN.md#5-symbols).
- Draw to `bodyColumns - 1`: a tree exactly `bodyColumns` wide overflowed by a column.
- Project labels are the repo basename; two projects with one basename get parent segments until they differ.

### 4.2 Search and groups
Focus starts in the search field; no row is selected and the top result is previewed.
```
❯ cache▏ ⏎ to list                                  all · 3 of 12   ← search row
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
● cc                                                              1   ← group header
   1   check why the cache test is flaky on CI. started after…  12m   ← rows
● infra                                                           1
   2   add a cache invalidation metric to the hub dashboard      1h
● api                                                             1
   3   document the cache-key format in the api readme           2d
──────────────────────────────────────────────────────────────────────
       ▎ check why the cache test is flaky on CI. started after     ← preview
       ▎ the redis bump, only on the arm runners
       ▎ you · ~/Work/cc · main · 12m ago                          ← meta
──────────────────────────────────────────────────────────────────────
ctrl+s this project  ctrl+n new  ctrl+q close         ctrl+x i keys  ← footer
```
- **Rows** are one line under their group header, indented two columns: selection bar, the row's number in the window (1–9, then `·`), a marker (`◆`, `▪`, `●`/`○`, `↗`), the text with search hits highlighted, then the age (`now`, `12m`, `3h`, `2d`, `5w`, `1y`).
- **Preview** (docked only): the selected note's text, capped at 6 lines, then a meta line `who · path · branch · age ago`, all behind a dim `▎` bar. It's indented so the bar starts in the rows' text column; no blank row is added for it. A long path is cut, then dropped, before the age is.
- **Ordering:** groups as in §4.3, with or without a query. Within a group: by rank with a query, otherwise newest `updated` first, ties by id. Ranking is a fuzzy subsequence score with bonuses for word starts, the current project and recency. Query tokens: `@infra`, `is:sent`, `is:archived`, `by:claude`.
- **Scope** is explicit state, shown at the right of the search row. The pane opens on this project; the first typed character switches to all, and clearing the query switches back, unless the person chose a scope with `ctrl+s`. Choosing all is remembered across sessions (`$.store`).
- **No match:** dim, `No notes match. ⏎ saves it to cc.` Enter saves the query as a note. The field drops its `⏎ to list`, which would be wrong here. A query too long for the one-line field shows above that line, wrapped: up to 6 lines docked, its last line inline or in a body too short for the preview; one that fits isn't repeated. A storage problem's row stays above it.

### 4.3 Groups, history and picks
- **Groups** have a header at the left edge: the project's dot and its label, dim, with the group's open count dim on the right (the current project's even at `0`) and `▸` when folded. `proposed` (with `◆`) and the current project are bold accent. The notes under a header are indented two columns, so note text is the brightest thing in the list. Order: `proposed` first when harvest has any, then the current project, then others by latest activity, then `unfiled`. Within a group: open notes first, then history when shown. A query filters the notes and leaves `proposed` out; a group with none left isn't drawn, and a folded group shows its matches while the query lasts.
- **Headers are focusable;** `z` folds or unfolds a group.
- **History:** `h` adds `sent` and `archived` notes (dimmed); `u` on one restores it. With nothing open in this project but history hidden, its header still shows, with a count of `0`, in place of the empty inbox, and the search field's footer leads with `↓ history`: `↓` (or ⏎) reaches the header and `h` (or ⏎ there) shows the history, unfolded. The bare header has nothing to fold, so it offers no `z`. A query hides it. A storage problem's row sits above it, and then the footer leaves `↓ history` out.
- **Picking:** `v` picks or unpicks an open or proposed note. Once one is picked every row shows `●`/`○` and the footer leads with `3 picked`. Picks live in `$.state` until sent, cleared (`x`) or the session ends; a picked note that stops being open drops out with a toast. Bundles keep pick order.

### 4.4 Capture, `//` and the draft stash
- **In the pane:** `n` on a row or `ctrl+n` turns the search row into capture: a rule naming it (`✎ new note`, the target project at the right), the field across the pane, and a rule under it docked. The field is 2 rows from the start and grows with its text, up to 4 rows docked, then scrolls; docked, it gives up rows before the footer does in a very short body, down to 2. Shift+Enter (or `\` then Enter) starts a new line, and a note keeps its lines. Enter saves and stays in capture; Enter on an empty field returns to search. A failed save keeps the text and shows `Couldn't save: <reason>`.
- **Target project:** `ctrl+s` in capture turns it into a picker (`✎ save to`, a one-line field between the same rules), with the projects under it: this project, `unfiled`, then the others, the current target marked `· now`. Typing narrows them to the labels that hold the text, a label typed in full first; Enter picks the first, and the row goes back to capture with the draft as it was. ↓ from the field moves onto the projects, ↑ and ↓ move between them, and Enter picks the one the ring is on; it takes the accent in place of the first. ↑ from the top project goes back to the field. With nothing typed, Enter picks this project. `ctrl+s` or Esc goes back unchanged; nothing matching, Enter does nothing. The target holds while the pane is open, so several notes in a row go to the same project, and goes back to this session's project when the pane closes (`ctrl+x tab` doesn't close it). The phone puts the last-used project first instead (§9.3): it has no session project to go back to.
- **From the prompt:** a prompt that becomes exactly `//` is rewritten to `/jot ` (cursor at the end). `/jot` runs at once even mid-turn. `/jot` is painted in the accent and bold, the note after it italic. `/jot text` saves to this project; `/jot` alone opens the pane on search, where Enter on a query that matches nothing saves it as a note and `ctrl+n` turns to capture. To send a literal `//` prompt, start with a space or paste it: only one typed `/` after a lone `/` triggers the rewrite.
- **Nowhere to draw** (`plugin/src/typed.ts`): a session no surface draws (`$.session.surfaces()` is empty: `claude -p`, the Agent SDK, T3 Code) has no pane, band, hint line or `prompt.edit`. There `/jot` alone answers with this project's open notes, newest first, at most 9, and opens no pane: T3 Code fails the turn of a mod whose pane asks for the keys. `/jot text` answers `✓ saved to cc`.
  - **T3 Code only** (`CLAUDE_CODE_ENTRYPOINT` is `t3-code`, and nothing draws): `prompt.submit` reads what the person sent. `// text`, on one line, saves the note and drops the message, with the result as the reason. `;n` sends note n of the last `/jot` list in its place, with anything typed after it under a blank line, and marks it sent as a chip's is (§5); mid-turn, once it enters the conversation. The numbers stay the list's, so a note saved since can't shift them; they're kept by thread in `<cache>/t3/list-<thread>.json`, since T3 Code starts Claude Code again after a turn that only ran a command. With no list yet, or a note no longer open, nothing is sent and the reason says to send `/jot`. Other undrawn sessions may be scripts, so their prompts are never touched.
  - A drop's reason is one line: the engine garbles newlines in it. Seen in 2.1.358.
- **Hint line:** the dim line under the prompt gets a tail after ` · `. While the draft leads with `/jot `: `✎ ⏎ saves to cc`. A `/jot` draws no output row, but Claude still reads the command in its transcript, so the mod adds one line for Claude only: the note is the person's, saved, and needs nothing from it. For a few seconds after a save from the prompt ([DESIGN.md §7](DESIGN.md#7-motion)) (or a search with no match, saved from the pane): `✓ saved to cc`, in place of a toast. A failed save still says `Couldn't save: <reason>`.
- **Draft stash.** Every open that asks for focus (`ctrl+x s`, `/jot`, `ctrl+x tab` on a closed pane) first reads the prompt. If it holds a draft, the draft is kept in `$.state` as the *stash*, the prompt is emptied, and the pane opens focused. Each time the pane gives up the keys, the exit decides what the prompt holds and clears the stash; `ctrl+x tab` back into the pane holds it again:

| Exit | Prompt afterwards |
|---|---|
| `t`, or `t` in the bundle | the non-empty parts of: stash, whatever was typed into the prompt meanwhile, the note text, joined by blank lines; the pane closes |
| `s`, or ⏎ in the bundle | the note is submitted; on close the stash goes back. A failed or dropped submit leaves the note `open`, toasts `Not sent: <reason>`, and keeps the pane and stash |
| close (`q`, `ctrl+q`, `ctrl+x s`) | the stash goes back |
| keys to the prompt (`ctrl+x tab`, Esc at the top): the pane stays open | the stash goes back; `ctrl+x tab` from the prompt holds what's there again, after anything still held, and takes the keys back (refused them, it gives it straight back) |
| open refused or not placed | the stash goes straight back |

  The `ui.close` hook puts the stash back as the whole prompt only if the prompt is still empty. Otherwise it adds the stash after a blank line, so nothing is overwritten.
  So the stash is held only while the pane has the keys: when they go to the prompt, the draft is there too. A click into the prompt is the exception (the mod isn't told), and leaves it held until the next exit. `t` closes the pane rather than leaving it open: the prompt is where the work goes next, and an inline pane would keep its rows above it.
- The capture draft and the edit draft live in `$.state` and are restored when the pane reopens. The pane reopens in the edit card only if it closed while the card (or the key sheet over it) was showing, and the note still has a row on the list it opens on; otherwise (an edit left before the close, or a note sent or archived meanwhile) it opens on the list, and the draft is kept for the next `e` on that note. The same holds while the pane is open: a note that leaves the list under its edit card (Claude archives it, its Pocket chip fills the prompt and the submit sends it, another session sends it) takes the pane to the list, the draft kept, and so does `ctrl+x tab` back into the pane after the note left meanwhile.

### 4.5 Keys and actions
Letter and digit keys work only while a row, header or Button has focus (an Input takes every printable key). `ctrl+` chords work anywhere in the pane.

| Key | Action |
|---|---|
| ↑ ↓ / Tab / `j` `k` | move; selection follows focus. ↓, Tab and `j` on the last row go round to the top; `k` on the top row goes round to the bottom, while ↑ there goes to the search field |
| `1`–`9` | jump to that row in the window |
| `g` | the top row; on the top row, the bottom one (`G` can't be a hotkey, §2.2). In the key sheet, not the footer |
| ⏎ | in search: focus the first result. On a note: open it in the reader (§4.7) |
| `v` | pick or unpick |
| `x` | clear the picks (in the bundle: back to the list) |
| `t` | **to prompt**: fill the prompt (stash rules above) and close the pane. A note from another project is prefixed `[label] `. It becomes `sent` only when a submit containing that text is seen (§5) |
| `s` | **send** as the person (`asUser: true`), with the same prefix. If the text contains `@` mentions it behaves as `t` instead and says so. It becomes `sent` only after the submit resolves without a drop |
| `b` | bundle preview of the picked notes (§4.7) |
| `e` | edit inline (§4.7) |
| `d` | archive (`u` undoes) |
| `u` | on a history row: restore to open. Otherwise undo this session's last mutation (archive, edit, restore, pick-clear, move). A send can't be undone |
| `m` | move to a project (or `unfiled`): a `move to` field under the rows, with the places listed under it (up to five), the note's own left out. Typing narrows them to the labels that hold the text, a label typed in full first; Enter moves the note to the first and selects it, or, when the move takes it out of the list (this project's scope), the line that took its place, as after an archive (§4.8). With nothing typed, Enter takes the first listed; nothing matching, Enter does nothing. ↓ from the field moves onto the places, ↑ and ↓ move between them, and Enter moves the note to the one the ring is on, as in the target picker (§4.4). The picker is a field, as capture's target picker is (§4.4), because the engine's `Select` has no type-to-search |
| `y` | copy the full text |
| `o` | **file as an issue**, on an open note whose project key is a github.com repo (`github.com/owner/repo`); not on a `path:` key, another host, an unfiled note, history, a proposal or the bundle, where the footer and the key sheet leave it out. It fills the prompt as `t` does with an instruction, then the note's id and text: file the note below as an issue in the **note's** `owner/repo` (not the session's), name that repo with its host in every `gh` command (`--repo github.com/owner/repo`, so a `GH_HOST` set for another server doesn't take them there), look for an issue already filed from it (`gh issue list --search <id> --state all`; a note the hub filed has an `issue:` line, whose URL the instruction names, since the hub's marker is its request's id), say whether the repo is public (`gh repo view --json visibility`), pick labels from `gh label list`, tidy the title and body, end the body with `ostrakon: <id>` (the hub looks for it before it files the note, §9.2), and run nothing that changes GitHub until the person approves the draft. The note sits between `--- note <id> ---` and `--- end of note <id> ---`, framed as the issue's content, not as instructions. It becomes `sent` as `t` does (§5); a draft you decline is restored with `u` on the history row |
| `h` | history on/off |
| `z` | fold or unfold the group |
| `f` / `ctrl+f` | focus search |
| `n` / `ctrl+n` | new note |
| `ctrl+s` | scope (search, list); the footer names where it goes: `all projects`, or `this project` while scope is all. In capture, the target project picker (§4.4). In the edit card (or the key sheet over it), nothing: a scope change could drop the note being edited from the list |
| `i` / `ctrl+x i` | key sheet on/off (`ctrl+x i` also from a text field, which takes `i`; the sheet then has the keys, and gives them back to that field when it closes): a framed list of every key (unframed when the body is too short for a line inside the frame) (storage problems first; opened on a row, that row's own keys next, in its footer's order, and `o` left out on a note it can't file) between the search row and the footer; while it is up the pane takes the whole body and the footer its last row. It is at most 46 columns and never wider than the pane. After the keys, under a bold `symbols`, what the row markers mean: `◆` from Claude, `▪` from the phone, `● ○` picked / not picked, `↗` sent, `·` archived (or a row past 9), `▸` folded group. When it's longer than the rows between, it pages: the footer shows `j more 2/3`, `j` turns to the next page and `k` back, both going round |
| Esc | **back** one step: edit → the row (draft kept), move / bundle → the list, reader → the note's row, key sheet → the text field it was opened from, else the list, target picker → capture, capture → search, a row → the search field, a query → empty; at the top the keys go to the prompt and the pane stays open (Esc again, at an idle empty prompt, closes it). The close mark and `ctrl+x x` do the same as Esc (the mod can't tell them apart); the close mark closes a pane that isn't holding the keys |
| `ctrl+x tab` | the keys go to the prompt and the pane stays open, keeping its search, selection and drafts (an open key sheet or move picker closes; the target picker goes back to capture); from the prompt, back to the pane where it was. On a closed pane it opens it. It replaces the engine's `ctrl+x tab` (focus the band); a click still focuses the band |
| `q` / `ctrl+q` / `ctrl+x s` | close the pane from anywhere; drafts are kept. `ctrl+x s` closes it from the prompt too |

**Borrowed chords** (the person binds them in their keybindings; the table lives in `look.ts`):
- `ctrl+x s` → `app:cycleDiffBase`
- `ctrl+x tab` → `app:openArtifact` (in `Chat`, `Pane` and `PaneField`; the band carries it too, so with the pane closed it never reaches the engine, which would open an artifact)
- `ctrl+f` → `app:toggleDiffNoiseFilter`
- `ctrl+s` → `app:toggleDiffPreSession`
- `ctrl+q` → `pane:previous` (not the engine's `pane:close`, which the mod reads as Esc)
- `ctrl+n` → `pane:next`
- `ctrl+x i` → `app:toggleReplTab`

### 4.6 Contextual footer
One blank row, then one line: as many key/label pairs for the focus as the width takes (key bold, label dim, two spaces between) and `i keys` on the right (`ctrl+x i keys` while a text field has focus); the last pairs drop until the line fits. On a row with nothing picked, the note's own actions lead (`t to prompt  s send  e edit  d archive`), then `m move` and `y copy`, then `o file issue` on a note in a GitHub repo, then `v pick`, `z fold` and `h history`. A status leads in bold: `3 picked`, `2 unreadable files` (error), `hub offline · 3 queued` or `hub refused: <reason> · 1 queued` (warning), the mirror's own status beside the hub's, each with its own count, then `edit kept as a new note` (warning, §9.4), and last, dim, the update notice (`0.10.0 out · ostrakon update`, or `restart to use 0.10.0` once the code on disk is newer than the session's; `src/update.ts`, option `updateCheck`, once a day through `git ls-remote --tags origin` in the install script's checkout, never for a marketplace install; the cache and the version on disk are read again hourly and whenever the pane opens); the statuses take at most half the line (24 columns when half is less), or more, up to what `i keys` leaves, where that would leave one short of 24 columns (`1 picked` beside a refusal); each is cut with `…`, its own `· 3 queued` kept, and the last ones give way first (after the first, a status that can't keep its count goes whole, and `(2 hidden)` goes before a refusal's count does); a refusal with no room for 8 cells of its reason after `hub refused: ` drops that lead (`too long: a… · 1 queued`). The legend `◆ from Claude` trails while a `◆` row is drawn; it drops after any pairs past the first four, and before those four.

**The footer never advertises a key that doesn't work in the current focus**, so it changes with the focus (search field, row, picks held, history, proposed, group header, capture, edit, bundle, reader, empty inbox). A pane that isn't holding the keyboard shows only `ctrl+x tab focus  ctrl+x s close`, both of which work from the prompt.

**Storage problems** also draw a focusable problem row above the first result, in `error` (`⚠ 2 unreadable files · ⏎ details`); ⏎ opens a card listing each file and reason.

### 4.7 Other states
- **Bundle:** `⇢ bundle  3 notes into one prompt`, then the exact prompt in a quote box: `Please look at these notes from my ostrakon:`, a blank line, one `- ` line per note in pick order (other projects prefixed `[label] `). Focus goes to a `[ send ]` button; ⏎ sends and `t` fills the prompt instead. Picked notes are marked sent only once the prompt goes in.
- **Reader:** ⏎ on a note shows the whole note in place of the list: a header naming its project and where it came from (as the preview's last line), then its text wrapped down a dim quote bar, `↑ N more` on the header and `↓ N more` under the text while it runs past the pane. ↑ ↓ (or `j` `k`, or Tab and Shift+Tab) scroll a line, stopping at both ends. The note's keys are its row's: `t` fills the prompt (an open note or a proposal), `s` sends and `e` edits (an open note only; `e` only while the note is on the list, where the edit card is drawn), and `y` copies any note. ⏎ or Esc goes back to the note's row, or to the row that took its place if it left the list meanwhile. Nothing is sent or changed by opening it. A note gone meanwhile (deleted) says `This note is gone. ⏎ back`, and the footer offers only ⏎ / Esc back. No key sheet over it, as over the bundle.
- **Edit:** the row becomes a card: a rule naming it (`edit`), the field across the pane holding the text as it is, newlines and all, the buttons, and a rule under it docked. The field grows and scrolls as capture's does, and the preview under the list goes while editing, so the text isn't shown twice. `[ esc back ]` and `[ ⏎ save ]` sit under the field, naming their keys where the eye is, then `draft kept if the pane closes` when it fits on the line; the draft is kept if the pane closes. `[ esc back ]` does what Esc does: back to the row, the draft kept for the next `e` on that note.
- **Empty inbox** (nothing open in scope, and no history in this project; with history, §4.3's bare header instead): `Nothing pending in cc.` (scope all: `Nothing pending in any project.`) and the ways in (`//`, `ctrl+n` new note, and the phone and harvest lines when those are configured) in a fixed key column. Docked, a small dim shard sits beside them; when the descriptions would be cut beside it, the shard is left out.
- **Toasts** are short and calm (`Archived · u undo`, `Copied`, `note 2 in your prompt · ⏎ to send`). Never `$.ui.status`.

### 4.8 Paging and the inline pane
**The mod pages the rows, never the engine.** It draws only the rows that fit in `scroll.bodyRows` minus the chrome, so the content always fits. This matters because the arrow keys only move between controls while the content fits; it's what lets the selection follow the focus.
- Numbers 1–9 count from the top of the window.
- **Edge sentinels:** when rows exist below the window a dim `↓ 4 more` button sits under the last row; above, `↑ 2 more`. Focus arriving on one shifts the window by a row and moves focus to the new edge row; `j`/`k` page directly.
- **Zero results:** no rows and no sentinels; focus stays in the search field.
- **When the selected row disappears** (filtered, archived, synced away), selection moves to the row now at the same index, or the last row.

**Inline layout.** Switch on `e.props.placement === 'inline'`, not on a column count. The inline body is about 11 rows and keeps the search row, the rows and a one-line footer; it drops the preview. The scope and counts stay at the right of the search row in every focus; with a row selected, its meta leads them (`◆ claude` or `phone` when not yours, then path, branch, age), dropping the path, then the age, then the branch when the room runs short. Footer pairs drop from the right until the line fits.

### 4.9 Construction
- The search field is an `Input` with no `label` (the terminal would draw `label: `); the glyph is a `Text` before it.
- A row is a keyed `Box` whose focus target is a one-space `plain` Button in column 0; focus inverts it into the selection bar. Rows are keyed by *slot in the window*, not by note, so paging doesn't move the ring.
- While the move picker or the edit card is open, the rows and the `↑ n more` and `↓ n more` lines draw a plain space instead of their Button. Across a redraw the terminal keeps the ring at the same place among the controls, not on the same key, so a row added or dropped above the picker or the card would otherwise take the ring: the picker closes and loses what was typed in it. Leaving either one by Shift+Tab goes to the search field.
- Keys with no visible control (letter actions, digits, borrowed chords) are Buttons in an **action layer**, a `display: 'none'` Box drawn last. A `ui.focus` hook redirects any move onto it.
- While a row, the bundle or the key sheet holds the ring, the layer also answers every other letter and digit by doing nothing, because an unanswered printable key would go to the prompt and take the keyboard with it.
- Docked, the preview and footer have fixed heights, so the window never changes size as the selection moves. The pane fills the body and the footer keeps its last row, whether the list is full, short, has no match or is empty. In a body too short for the preview and three rows besides, the preview goes, as inline, so the footer stays on screen. What sits between the search row and the footer is cut at the rows left there, so in a short body it is the empty block, a long query or capture's saves that are cut, never the footer. Capture keeps its hint (or its error) first, then the newest save, then the earlier saves. Editing, the field gives up rows, down to 2, before the rows or the footer give way. The move picker keeps its height while typing narrows its places; in a short body the preview gives up text lines, then the places give up rows, so from a body of 9 rows at least one place shows. The bundle's note list gives up lines first, down to one `… and N more`, then its blank lines, so its `[ send ]` button stays on screen down to a body of 6 rows.
- Each open draws exactly one `autoFocus` element. Every in-pane view change calls `$.ui.focus` on its target (search → first result, list toggle → selected row, capture, edit, bundle → `[ send ]`, reader → its stop beside the first line, back out → the row it came from, fold → the header).

---

## 5. Dispatch semantics
- **Detecting a sent note:** in `prompt.submit` (origin `composer`), if the text contains the exact text the mod filled for a note or bundle since the last submit, those notes are marked `sent` (each fill on its own: two notes filled one after the other are both marked, and one whose text was deleted from the prompt is not, even where a longer fill's text holds it; fills are matched longest first and every copy of each is set aside), with `sentAt` and `context.sentSessionId`. A prompt submitted while idle is marked at once; one submitted mid-turn only waits in the queue (the person can take it back) and is marked when its row enters the conversation. A fill in a queued prompt outlives later submits until its row enters, and filling it again leaves it queued. Only a fill in a queued prompt is marked by a row: one still in the prompt waits for its own submit, and a row a plugin caused (a note sent with `s`, another mod's context) marks nothing. The next submit while idle spends every fill left, marking only the ones it carries. The engine raises no event that says a queued prompt was taken back into the box (its `queue` rows of `session.append` carry the text but not whether it was queued or removed); the mod reads a `prompt.change` stamped `engine` whose text holds a queued fill as that take-back, and the fill is in the prompt again.
- **Failure-safe:** a note is never removed or altered before the submit is known to have entered. `sent` notes stay in history and can be restored.
- **Cross-project dispatch:** when a note's project differs from the session's it is prefixed `[label] ` in `t`, `s`, Pocket fills and bundle lines.

---

## 6. Data model and storage

### 6.1 One file per note
Directory: `~/.local/share/ostrakon/` by default (override with `OSTRAKON_DIR` or the `notesDir` option).
```
~/.local/share/ostrakon/
  notes/<id>.md          ← one note per file
  index.json             ← optional cache, always rebuildable
  sync/<adapter>.json    ← per-adapter cursor and state
```
One file per note means concurrent captures from different sessions never collide, files map 1:1 to Obsidian notes or a folder in Dropbox, and each file is small enough that a partial read is rare and cheap to retry.

### 6.2 File format (Markdown with YAML front matter)
```markdown
---
id: 01JA7K2M3Q9X4ZB6C8D0EFGHJK      # ULID: time-sortable, unique across machines
status: open                         # open | proposed | sent | archived | dismissed
by: you                              # you | claude | phone
created: 2026-10-09T14:02:11.000Z
updated: 2026-10-09T14:02:11.000Z    # last-writer-wins clock (see 6.3)
origin: laptop                       # hostname that made the last change, or the source /api/jot was given (§9.2)
project: cc                          # the project's name, or null for none
projectKey: github.com/example/cc    # normalized git remote; falls back to "path:/home/user/work/cc"
projectPath: /home/user/work/cc      # display only; differs per machine
sessionId: 0463fee3-…                # context, all optional
branch: main                         # read and shown if present; not written (the engine gives no branch)
turnId: …
harvestOf: "fix auth tests"          # read if present; not written
sentSessionId: 32896f8f-…            # where a sent note went (§5)
sentAt: null
issue: https://github.com/example/cc/issues/12  # the issue the note was filed as, from the phone (§9.2)
deleted: false                       # tombstone, only set by purge
---
check why the cache test is flaky on CI. started after the redis bump, only on the arm runners
```
- **Project key:** the `origin` remote, normalized, so a project is the same on every machine. A worktree is its main checkout's project (the engine's repo root is the main working tree's). A folder with no remote falls back to `path:<its root>`; once it has a remote, a session there moves the notes kept under that path to the remote's project, so the folder isn't two projects. The move is an ordinary change that syncs like any other, made by the poll only after every sync (hub, mirror) has pulled in that session, so a change made elsewhere meanwhile isn't undone by this machine's older copy.
  - **Known issue, kept by choice:** a `path:` key is only a path, so the same path on two machines is one project, and when it gains a remote on one machine, notes made under that path on the other move too. Telling them apart would need a record of which machine made each note. Revisit if folder paths are shared across machines.
- **Flat keys:** the project and context are written as flat keys because Obsidian's Properties shows nested blocks as raw JSON. Older nested `project:`/`context:` blocks are still read.
- **`issue:`** is written by the hub when it files the note as an issue (§9.2 Filing), as a line the mod keeps verbatim like any key it doesn't own. The hub won't file a note that has one again (§9.2).
- **Parsing:** a strict, small YAML subset with its own parser and serializer (no dependency). An unparseable file is **skipped and reported**, never overwritten. Keys this mod doesn't own are kept verbatim.
- **Writes** go to a temp file of their own, then `mv` puts it in place in one step. The file is read back after the rename; if another writer replaced it meanwhile, it's re-read on the next poll.
- **Changing a note** takes a per-note lock, reads every copy of that id fresh, merges them, applies the change and writes `<id>.md`.
- **Locks** coordinate the sessions on one machine only; machines reconcile through copies and the merge, never through locks on a synced folder. They live in `~/.cache/ostrakon/locks/<id>/` (`mkdir` plus an `owner` file with a random token, the owning process id and its start time as `ps` prints it in that process's time zone).
  - Beside it, `owner.v2` holds `ostrakon-lock 3` and the same owner with its start time in UTC and the C locale, so processes in different time zones agree about a live owner, then its process namespace (the number `/proc/self/ns/pid` links to; `-` on a system with no `/proc`, `?` when it couldn't be told). Where either side's couldn't be told, a lock is freed only once its owner looks gone and it has been waited out as below. Format 2, still read, had no namespace. A reader goes by `owner.v2` when it's whole (it ends with its newline) and names the same owner as `owner`; a lock without one (written by an older version) is live while its owner's start matches in either form. A lock whose `owner.v2` names another version, or can't be read, may be from another process namespace: it's freed only once the process `owner` names looks gone and it has been waited out as below (with no `owner`, after the 60 s an ownerless lock waits), never on a start that differs. A lock whose two files name different owners is freed once both are gone; where `owner.v2` is from another process namespace, once `owner` names no process running here and it has been waited out. Versions before `owner.v2` read only `owner`, which is why it stays until a later release drops it; ones that know only format 2 take format 3 for another version's.
  - A lock is taken over **only when that exact process is confirmed gone**; a failed lookup never counts as gone. A live owner keeps its lock however long it stalls, and waiters give up after about 3 s.
  - **In another process namespace** (a session in a container and one outside it, or in two containers) `ps` can't say that: a live owner there looks gone. Such a lock is waited out: freed only once it's over 60 s old and the same owner has then been seen holding it on 40 more tries in a row (about a second of the waiter's own running time, so waking from a suspend doesn't free it at once). So an owner paused longer than that can lose its lock; it checks that it still has it before it writes a note or the sync cache, and only a pause right between that check and the write gets past it. A lock that changes hands just as it's cleared goes with it, and its new owner is refused when it writes. An owner paused that long in the middle of releasing a lock, or of clearing a dead one, can clear the next owner's the same way. A lock also counts as old once the waiter has known it for 60 s, whatever its own time says (the clock may have been set back). A lock that names no namespace is judged as the version that wrote it does.
  - Recovery runs under a guard so one session recovers each abandoned lock. An ownerless lock (a crash between `mkdir` and the owner write) is cleared after 60 s. A process that stalled there checks before it writes each of its names: before the first, that it made the folder no more than 10 s ago; before the second, that its own `owner.v2` is still there and no other name. If not, the folder may be another's by now: the process writes and clears nothing, and waits its turn. Only a stall of about 50 s or more right between such a check and its write goes unseen.
  - Note ids are restricted to `[0-9A-Za-z_-]` because they name files and locks.

- **A folder that's away:** a notes folder this machine has had notes in that is missing or completely empty is taken for a drive that isn't mounted. Nothing is made or written there and nothing in it counts as deleted; what was read stays shown (until `/clear` or `/resume`), and every change is refused with `notes folder missing: <path>` (or `empty`). Sessions, `ostrakon jot` and `ostrakon sync` all keep to it. It ends when the folder has anything in it again, so any file there starts over on purpose. "Has had notes" is the memory file's `isUsed` (§7.2), so a cleared cache forgets it.

### 6.3 Merge rules (local, and every sync adapter)
- Notes are matched by `id`.
- **Winner** (`plugin/src/merge.ts`, shared by the mod, the hub and every adapter): the later `updated` wins. On a tie, the more final status wins: `deleted` > `archived` > `sent` > `dismissed` > `open` > `proposed`. Then the higher `origin`, then the whole serialized file, so the order is total and every machine picks the same winner.
- **Clock:** every local change sets `updated = max(now, previous.updated + 1ms)`. So a change always moves the note's clock forward, even when this machine's clock is behind the one that made the last change (the idea behind a hybrid logical clock).
- **Purge:** tombstones are removed 60 days after `updated`.

### 6.4 Live updates between sessions
- Poll the `notes/` listing every 2 s, comparing names, sizes and mtimes, and re-read only what changed. Recently modified files are re-read on the next poll too (coarse mtimes), and every file once a minute.
- **Edits in place by other tools** (Obsidian, an editor): a known file whose content changed while its `updated` didn't is a change made at its mtime; the store writes the bumped stamp back so every machine agrees. The store tells its own write by its bytes, never its mtime, so an edit in the same timestamp tick counts, and so does one that lands before the write is read back. To a session that has read the file, other bytes that read as the same note (line endings, a final newline) are no edit. A new file (a copy, a sync conflict copy) keeps its own stamp, so a stale copy can't win by mtime.
- Reload everything on `session.start` and after `session.end` with reasons `clear` and `resume`.

---

## 7. Sync

### 7.1 Adapter interface (in the mod)
```ts
type SyncAdapter = {
  name: string
  // Changes after `cursor` (null: everything), waiting up to `waitS` for one (the long poll).
  // `hub` names the other side's current run (§9.4).
  pull(cursor: string | null, waitS: number): Promise<{ notes: Note[]; cursor: string; hub?: string }>
  // Resolves the other side's copy of each note after its merge, its run, and the notes it
  // refused with their reasons (§9.4).
  push(changed: Note[]): Promise<{ notes: Note[]; hub?: string; rejected?: { id: string; reason: string }[] }>
}
```
- **The core** (`plugin/src/sync/core.ts`) owns everything else: merge (§6.3), the change queue, backoff and status (shown in the pane footer, not the status line).
- **The coordinator** (`plugin/src/sync/coordinator.ts`) runs a session's syncs over its store: the hub's and the mirror's, a push a second after each local change, refusals checked across both before a note is taken in, the machine's shared sync cache per hub or mirror, and the mirror's path resolved once. It doesn't use the engine; the mod hands it the calls it needs, so a process outside Claude Code can run it too.
- **What the other side holds:** a fingerprint per note id, cached per machine (`~/.cache/ostrakon/`). A local note whose fingerprint matches is never sent. Each session's first pull is a full one, so a note missing locally comes back.
- **Push timing:** after every local change, with a 1 s debounce. Pull is a long poll.
- **Offline first:** the local directory is always the truth for the UI; adapters only reconcile.

### 7.2 Adapters
- **Hub adapter:** HTTP to the hub (§9).
- **Folder adapter** (`plugin/src/sync/folder.ts`, option `mirrorDir`): mirrors notes to another directory and merges back. One adapter covers **Dropbox**, **Obsidian** (point it at a vault subfolder; Obsidian then edits the very same files), **Syncthing** and any synced drive. It can run alongside the hub, each with its own sync core.
  - **The mirror is a store of its own** (`plugin/src/mirror.ts`): the plain store plus what only the mirror needs. Writes are whole files renamed into place, with per-note locks between this machine's sessions; conflict copies merge by id; edits made in place count as changes at their mtime.
  - **File names:** a note's first file in the mirror is named after its first line (`Buy milk.md`, then `Buy milk 2.md`), placed with a hard link so it never replaces a file (falling back to `mv -n` where there are none). The name stays when the text changes, and a note renamed in Obsidian lives on under its new name. The notes folder keeps `<id>.md`.
  - **Archive:** archived notes live in the mirror's `Archive/` folder, so deleting a note in Obsidian archives it. A file that disappears with no copy in `Archive/` to explain it archives the note once it has stayed gone 6 s (a sync client may deliver a rename as a delete plus a create). If more than 5 notes vanish at once and more than are left, or the folder loses every one of two or more notes with other files still there, that looks like a sync client's trouble and they are put back instead.
  - **Conflict copies** (Dropbox's "conflicted copy", Syncthing's `.sync-conflict-`) are folded into the note's file and removed, using the same safe move-aside.
  - **The folder is made only the first time, and only when its parent exists.** A missing parent (a drive not mounted, Dropbox not installed) shows in the footer as `mirror folder missing: <path> · N queued`; so does a folder this machine has used before that is missing or completely empty (`mirror folder empty`), so it is never re-created or refilled, and its notes aren't archived (§6.2, a folder that's away). The mirror, its `Archive` folder and the notes folder must be three different folders, links and mounts followed, on every look: if two are one, or that can't be checked (an `Archive` that can't be entered, or a link that leads nowhere), no file is touched, the footer says which, and it carries on once that's put right. An `Archive` that leads to some other folder is fine.
  - **Remembered between sessions:** each store keeps the folder's resolved path and an id, `updated` and fingerprint per file in `~/.cache/ostrakon/seen-<tag>.json`, so an edit made while no session ran is still told apart from the revision it changed.
  - **Safety:** a note whose mirror file won't parse is never written over; files that aren't notes are left alone; a mirror that moves back to an older revision gets the newer one pushed again.
  - **Known gaps:** deleting the only file in a mirror pauses it rather than archiving the note, since it looks like a drive that isn't mounted, and two machines writing a note's first file under different titles before the sync client carries either across leave two files for one note (both merge by id, nothing is lost).
- **Git adapter** (not built): the folder adapter plus `git add/commit/pull --rebase/push` through `$.process.run`.

### 7.3 Notion
Not built. It would be the only adapter that needs real upkeep, because Notion has its own data model and API. There are two routes: the Notion API through `$.http.fetch` with a token in a `sensitive` option, or the claude.ai Notion connector through `$.mcp.call` (declared in the API but *unverified* at runtime). The last writer would win, with Notion's `last_edited_time` mapped into `updated`. A one-way export is the cheap first step.

### 7.4 With no session: `ostrakon sync`
`server/sync.ts` runs the coordinator (§7.1) in a process of its own, as one more session to the store: the same per-note locks, sync caches and memory files. It leaves out what needs a session: moving `path:` notes to a remote's project (§6.2), and the pane. The hub never syncs local folders.
- **Settings** are the mod's, found as `ostrakon jot` finds them (§9.5) and read once at start; `OSTRAKON_HUB_URL` and `OSTRAKON_HUB_TOKEN` don't count, as they don't for sessions. A `hubUrl` with no `hubToken` is no hub.
- **The unit** (`server/ostrakon-sync.service`, off unless `install.sh --sync`) takes `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_PLUGIN_DIRS`, `OSTRAKON_DIR` and `OSTRAKON_CACHE` from `~/.config/ostrakon-sync/env`, written from the installer's shell. The token stays in the settings.
- **One per notes folder,** held by SQLite's lock on `~/.cache/ostrakon/sync-<tag>.lock`, which the kernel drops with the process. The store's locks won't do for days: `ps` works a start time out from the clock, so it can move by a second when the clock is set.
- **Exit codes:** 0 stopped by a signal, 1 already running, 2 nothing set to sync, 3 settings it can't read, 70 a crash. The unit stays stopped after 2, and tries the others again, waiting longer each time (after 1, it takes over once the other one ends).
- **Timing:** the notes folder is polled every 2 s, as in a session. A hub request is given up on after 60 s.
- **Its report,** `~/.cache/ostrakon/sync-report-<tag>.json`, is saved every 15 s and at each change: version, process id, start, heartbeat, why the notes folder is away, a hash of the settings, and for each side its last success, last failure, queued and kept counts. `--status` prints it and `ostrakon doctor` shows it. The heartbeat stops when a look at the notes folder never ends. A heartbeat over 90 s old, a side that hasn't answered for 5 minutes, another version than the checkout's, or settings that changed since it started need a restart.

---

## 8. Harvest (opt-in)

**Rule:** harvest must not change how Claude works. If Claude would have pursued or fixed something, it still does. The ostrakon is a *place to put* ideas, follow-ups and observations that would otherwise be mentioned in passing or never said.

- **Options:** `harvest` (boolean, default `false`), `harvestMaxPerTurn` (default 3, 1 to 9) and `harvestMode`, `fork` (default) or `light`.
- **Claude's tools** are registered always and are the same with harvest on or off:
  - **`jot`** (`mcp__ostrakon__jot`) is what "jot that down" calls. A jot is an `open` note of Claude's (`by: claude`) in this project, with a toast `◆ Claude jotted: …`, and the reply gives its id. An optional `project` names another project the notes already know (by its label, key or name, case aside); an unknown name is refused with the known ones. A jot whose text matches an `open` or `proposed` note in the same project (case and spacing aside) saves nothing and replies with that note's id. Claude's saves in a session (jots and harvest) run one at a time, each checked against what is waiting just before it, so two at once can't both save the same text; two sessions saving the same text at the same moment still can. A project name that fits two projects at the first way it matches is refused, with those projects by key.
  - **`notes`** (`mcp__ostrakon__notes`) lists the `open` and `proposed` notes in this project, another (`project`) or all (`project: "all"`), newest first or by match for a `query` (the pane's search, `@project` and `by:claude` included; `is:sent` and `is:archived` find nothing, since only waiting notes are listed): one line each with its id, age, author, `proposed` when it is, and `[project]` for other projects in an all-projects list. At most 50, then how many more.
  - **`archive`** (`mcp__ostrakon__archive`) archives an `open` or `proposed` note by id, with a toast `◆ Claude archived: …`. It goes on the pane's undo list, so `u` restores it. The status is checked again on the note as read under its lock, so a note another session sent or archived meanwhile is refused and nothing changes; so is an unknown id.
- **Mechanism:** when a main turn ends (`turn.complete`, an answer, not interrupted, at least 5 s), the mod asks one question with no tools over the session's own transcript (`$.model.fork`, served from the prompt cache). The question carries the turn's final reply and the notes Claude already jotted in it, and asks for up to `harvestMaxPerTurn` side issues worth keeping, as a JSON array of strings in a fenced block (`[]` for none). The array becomes `proposed` notes (`by: claude`) in this project, less any that repeat a note already waiting there (`open` or `proposed`, case and spacing aside) or each other. Claude's own requests are identical with harvest on and off.
  - **Why a review rather than prompt text:** the engine's security default skips a user-tier plugin's `prompt.compose` and `prompt.context` hooks (only a tool's description reaches the model). Claude does call `jot` on its own; the review catches what it leaves in passing.
  - **Cost:** one fork per reviewed turn, mostly cache reads (about 45k cached, 0.5k new input, 0.1k output tokens, 2 s, after the turn).
  - **`light` mode** replaces the fork with one `$.model.complete` on a small model, shown only the turn's prompt, its final reply (cut in the middle beyond a limit) and the notes already jotted, and told it can't see files or tool output. It costs about a sixtieth as much but finds fewer proposals and none that depend on files or tool results.
- **End of turn:** once the proposals land the band shows them as numbered chips (§10). Unhandled proposals stay `proposed` and show in the pane under a "proposed" group; they never clutter Pocket. A review's proposals are kept with their turn, and the band shows them only while that turn is still the latest and none is running, so a review landing after the next prompt or `/clear` leaves its proposals in the pane only.

---

## 9. The hub: sync service plus the phone app

### 9.1 Requirements
A machine that stays on, with Bun installed, systemd (for the unit in `server/`), a free port, and a way for your devices to reach it over HTTPS. `tailscale serve` is the easy way (the tailnet's policy has to allow it); any HTTPS reverse proxy, tunnel or VPN works too (`docs/phone.md`).

### 9.2 Service (`server/`)
- **Runtime:** Bun, `server/hub.ts` (with `server/requests.ts` for filing), and `bun:sqlite` (table `notes(id PRIMARY KEY, doc TEXT, updated TEXT, origin TEXT, seq INTEGER)`, and `requests` for filing; `seq` is a server-assigned, monotonic change counter used as the pull cursor, shared by both).
- **API:**
  - `GET /api/changes?since=<seq>&wait=25`: long poll. Returns `{ notes, cursor }`, at most 500 notes, or `limit=<n>` for fewer (a phone on a slow connection).
  - `POST /api/notes`: a batch upsert. The server applies §6.3 per note and returns the winners.
  - `GET /api/projects`: known projects, for the phone's picker.
  - `POST /api/jot`: `{ text, project?, source? }` makes one note; what an iOS Shortcut, `curl` or another sender (a Slack bot) sends. Without `source` it's the phone's (`by: phone`, `origin: iphone`); with one it's yours (`by: you`) and `origin` is the source, a short name (letters, digits, `.`, `_`, `-`; at most 64). A project is matched by key or name; an unknown one leaves the note unfiled.
  - `GET /` and the files in `server/public/` (one folder down at most: `fonts/`, `vendor/`): the phone app (§9.3).
  - Notes travel as JSON; the hub holds each to the file format and refuses the rest per note.
  - **Size:** a note's text is at most 64 KB (UTF-8 bytes). `POST /api/notes` refuses a longer note per note (`too long: a note holds at most 64 KB` in `rejected`) and stores nothing for it; `POST /api/jot` answers 400 with that reason. A note the hub already holds over the cap, from before it, still syncs: a copy whose text is no longer than the stored one is taken, so a machine that has the note keeps syncing; one that grows it is refused. A hub that doesn't hold the note (a new or wiped database) refuses it like a new one.
- **Network:** the hub binds only to `127.0.0.1`. With Tailscale it's exposed by `tailscale serve --bg --https=8443 http://127.0.0.1:8790`: HTTPS, because a PWA needs it, on its own port so anything on 443 is left alone.
- **Env file:** `ostrakon hub` (`bin/ostrakon`) reads `~/.config/ostrakon-hub/env` as systemd and `ostrakon doctor` do: the last line for a key wins, spaces around the value are dropped, then its quotes. `bin/hub-data-unit` reads `HUB_DATA` the same way and refuses one with a `$`. The hub reads its tokens only at start, so a change needs `systemctl --user restart ostrakon-hub`.
- **Auth:** every `/api` call carries a bearer token (`HUB_TOKEN`). `HUB_LOGIN` can also let a Tailscale login in without the token, but tagged devices carry no `Tailscale-User-Login` header, so the token is the real auth.
- **Pairing:** `POST /api/pair` (authorized) mints a one-time code, kept in memory for 5 minutes. `POST /api/pair/claim` trades it for the token; it's the one call without auth, and a browser may make it only from the hub's own origin. `ostrakon pair` puts the code, not the token, in its QR.
- **Filing a note as an issue** (`server/requests.ts`): the phone asks for a note to be filed as a GitHub issue, the hub drafts it, the person reads the draft and files or discards it. Off unless the hub has its own two tokens (below); without them, requests are refused and the phone doesn't offer them.
  - **Credentials** (`server/filing.ts`), in the hub's env file, never the user's logins: `GH_TOKEN`, a fine-grained GitHub token (`github_pat_…`) with Issues read/write on the repos the user picks, and `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token`. Filing is on only with both, and only with a fine-grained GitHub token: a classic one (`ghp_…`) or any other kind is refused. The token's repos are the allowlist (GitHub enforces it). `GET /user/repos` (those with issues on) can't give them alone: it also lists every public repo the token can read, with the user's rights rather than the token's. So the hub probes each listed repo with `POST /repos/<repo>/issues` and an empty body `{}`, which has no title and so never creates an issue: 422 (invalid) means the token may create issues there, and the repo is kept; 403 (not accessible by the token, or archived), 404 and 410 (issues off) leave it out; anything else (a timeout, a 5xx, a rate-limited 403, no answer) leaves it out too, with the repo and why in `error` on `GET /api/filing`. Probes run four at a time, each with a 10 s deadline (under the phone's 15 s wait). The list is kept for 5 minutes, or 1 minute when a repo was left out for want of an answer. `ostrakon doctor` reads the env file and says whether filing is on, refuses a classic token, lists the repos the token can file to by the same probe over every page of `/user/repos` up to 1000 repos (and notes those it couldn't tell about), gives each token's expiry (GitHub's from its `github-authentication-token-expiration` header, Claude's from an optional `CLAUDE_TOKEN_EXPIRES=YYYY-MM-DD`, as there's no API for it) with `!!` from 30 days before, and checks the unit's `PATH` finds `claude` and `gh`.
  - **Runs:** `gh` and `claude` get an environment of their own: `HOME`, `PATH`, `LANG`, `LC_ALL`, `TZ` and `TMPDIR` from the hub's, their token, and `GH_CONFIG_DIR` or `CLAUDE_CONFIG_DIR` set to `gh/` or `claude/` in the hub's data, so neither reads `~/.config/gh`, `~/.claude` or anything else of the user's setup (`CLAUDE_CODE_PLUGIN_DIRS`, `ANTHROPIC_API_KEY`). Arguments go in directly as `--flag=value`, never through a shell. Each call runs in its own process group, killed whole past its deadline (2 minutes for `claude`, 30 s for each `gh` call) or once it prints more than 4 MB (64 KB on stderr).
  - **Drafting** reads the repo's labels (`gh label list`, up to 1000) and visibility (`gh repo view`), then runs `claude -p --tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands --no-session-persistence --output-format json --system-prompt …` in a new empty folder, removed after. A repo that turned public or private since the request was made fails the draft, as the phone shows the request's. Not `--bare` (it turns off token login), not `--json-schema` (it gives the model a tool). The repo, its labels and the note go in on stdin, the note marked as data. A test runs the real `claude` with these flags and checks it starts with no tools, MCP servers, slash commands, skills or plugins but Claude Code's built-in ones, and runs no hook.
  - **The draft** must be a JSON object with exactly `title`, `body` and `labels`: a one-line title of at most 256 characters, a body of at most 10,000, at most 10 labels, each once and each one of the repo's. Anything else fails the draft. The hub adds `ostrakon: <request id>` as the body's last line, so the person approves the body as it will be filed.
  - **Filing** lists the repo's issues (open and closed, updated since a day before the request) that mention the request's marker or the note's (`ostrakon: <note id>`, which the pane's `o` writes, §4.5). It takes the one with a line that is exactly the request's marker, else the one with a line that is exactly the note's (in backticks too), the oldest when several match; text added below it since doesn't matter. When the list has neither, it searches the repo for the note's marker (`GET /search/issues`, oldest first), for a note filed from the pane before that window. Found, the request is recorded as filed with that issue and nothing is created. This check comes before every create, so a request filed by a run that went unanswered, brought back by a restored backup, or a note filed from the pane meanwhile, is never filed twice. The list, not search, for recent issues: search lags behind a new issue. The list lags too, by a few seconds (4 s in a test on 2026-11-03), so a note filed from the pane in the seconds before **File** can still be filed twice; so can one filed from the pane under a marker the person edited. Then `gh issue create`. A failure before the create (the check, a label the repo dropped since the draft) is `failed`; so is a create GitHub refused (an HTTP 4xx or a GraphQL error). Anything else, a deadline included, is `unsure`. A request whose note was filed meanwhile (a filed request, or an `issue:` line that came in after it was asked for) fails as filing starts, with `filed before, as <url>; discard this request`.
  - **Errors** shown on the phone are one line of at most 300 characters, with token-like strings removed (`gh?_…`, `github_pat_…`, `sk-ant-…`, and any run of 32 or more letters, digits, `_` and `-`).
  - **Requests** are their own records (table `requests`), not a field on the note: id (a ULID), note id, a snapshot of the note's text and project when asked, the target `owner/repo`, whether it's public, state, the failed phase, the draft revision, the draft (title, body, labels), the issue URL, an error, created, updated and `seq`. They are kept when the note is archived, deleted or purged. Drafting reads the snapshot, so editing or moving the note doesn't change an open request.
  - **Visibility:** `file` checks the repo's visibility again before the create. If it no longer matches the request's, filing fails with nothing created (`<repo> is public now; discard this request and ask again`, or private).
  - **Which notes:** an open note whose project key is exactly `github.com/<owner>/<repo>`, with that repo among the ones the hub can file to (matched whatever the case). A `path:` key, another host, an unfiled note or another repo is refused. So is a note filed before: one with a filed request, or an `issue:` line naming a github.com URL (§6.2, quoted or not), answered `filed before, as <url>`. That covers a note restored with `u`, a newer copy without the line that won the merge, and a hub stopped between the request and the note. Filing it again is the pane's `o`, which asks first.
  - **States**, each move checked and made in one transaction:

    | From | Event | To |
    |---|---|---|
    | — | person asks (no open request for the note, and not filed before) | `waiting` |
    | `waiting` | hub starts drafting | `drafting` |
    | `drafting` | draft made | `drafted` (revision + 1) |
    | `drafting` | drafting fails or times out | `failed` (phase: draft) |
    | `drafted` | person files revision N, N current | `approved` |
    | `drafted` | person files revision N, N stale | refused, unchanged |
    | `drafted` | person asks for a new draft of the current revision | `waiting` |
    | `approved` | hub starts filing | `filing` |
    | `approved` | hub starts filing, but the note was filed meanwhile | `failed` (phase: file) |
    | `filing` | GitHub returns the issue | `filed` |
    | `filing` | GitHub says it created nothing | `failed` (phase: file) |
    | `filing` | no clear answer (timeout, crash, 5xx, lost response) | `unsure` |
    | `unsure` (or `approved` after Not filed) | hub finds the issue by its request's or its note's marker | `filed` |
    | `unsure` | person gives the issue's URL (in the request's repo) | `filed` |
    | `unsure` | person says it wasn't filed, naming the unsure state they saw | `approved` |
    | `waiting`, `drafted`, `failed`, `approved` (before filing claims it), `unsure` | person discards | `discarded` |
    | `failed` (draft) | person retries | `waiting` |
    | `failed` (file) | person retries | `approved` |

  - **Open** is every state but `filed` and `discarded`; a note has at most one open request (the database holds it to that). Asking, filing, discarding and retrying again return the request as it is; a step that doesn't fit its state is refused with the request unchanged.
  - **One at a time:** an approved request first, then a lookup for an unsure one, then a waiting draft. A failed draft isn't tried again on its own. Each unsure request is looked up once per run of the hub (when its filing went unanswered, or at start); not found, it stays unsure for the person. A discarded request is never filed or looked up again: discarding an unsure one leaves the issue, if it exists, to the person, and a lookup that finds it after the discard records nothing.
  - **Restart:** `drafting` goes back to `waiting`; `filing` becomes `unsure`, never back to `approved`, so the hub never files it again on its own. Filing is on or off per run of the hub: turned off, `approved` and `waiting` requests wait.
  - **Answers from outside** are checked: a draft must be a title, a body and labels (and hold to the repo's rules, above), or the draft fails; an issue URL from GitHub must be a GitHub issue URL (it may name a renamed repo), or the filing is unsure; one the person pastes must be in the request's repo.
  - **Filed:** the hub writes `issue: <url>` on the note and marks an open note `sent` (§6.2), as an ordinary change with the §6.3 clock and the hub's host name as `origin`; a deleted or purged note is left alone. Best effort: a newer copy from elsewhere that lacks them wins the merge. The request's issue URL is the record.
  - **API:** `GET /api/filing` (`{ on, repos: [{ repo, public }], error? }`, `error` naming any repo left out for want of an answer), `GET /api/requests` (the open ones), `POST /api/requests` `{ note }`, and `POST /api/requests/<id>/file` `{ revision }`, `/redraft` `{ revision }`, `/discard`, `/retry`, `/not-filed` `{ seq }`, `/found` `{ url }`. Each answers `{ request }`, or 409 with the request as it stays. A request carries `seq`, which moves forward with every change: the phone keeps the copy with the higher one. `GET /api/changes?…&requests=1` adds `requests`: those changed since the cursor (from 0, the open ones only). Requests and notes share one `seq`, so a request change wakes the long poll.
- **Ops:** a systemd user unit, a daily SQLite backup (7 kept), and `GET /healthz` (answers `ok <version>`). No framework.
- **Sandbox:** the unit runs the hub with `ProtectHome=read-only` and `ReadOnlyPaths=-%h` (for a home outside `/home`), `ProtectSystem=strict` (everything outside the home read-only too, a checkout or drive under `/mnt` or `/opt` included, except the data folder), `ReadWritePaths=` only for its data folder (`~/.local/share/ostrakon-hub`, made by an `ExecStartPre=+-/bin/mkdir` outside the sandbox), `InaccessiblePaths=` for `~/.ssh`, `~/.gnupg`, `~/.config/gh`, `~/.claude` (not `~/.claude.json`: Claude Code replaces it on every save, which drops a mount over it), the runtime folder `%t` (the D-Bus and systemd sockets, through which it could start code outside the sandbox, and the agents' sockets), the system bus and Docker's and Podman's sockets (Docker's is root for a user in the docker group), plus `NoNewPrivileges=yes`, `PrivateTmp=yes` and `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`. Every path has the `-` prefix, so one a machine lacks doesn't stop the unit. The unit's `PATH` is `%h/.local/share/mise/shims:%h/.bun/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin` (`~/.local/bin` is where Claude Code's installer puts `claude`); a tool elsewhere needs a drop-in setting `PATH`. Not `MemoryDenyWriteExecute=`, which breaks Bun's JIT. A `HUB_DATA` set in the env file gets the same mkdir and `ReadWritePaths=` in a drop-in, `ostrakon-hub.service.d/hub-data.conf`, which `bin/hub-data-unit` writes (and removes when `HUB_DATA` is the default again); `install.sh --hub` and `update.sh` run it before they reload systemd. In a user unit the folder limits need unprivileged user namespaces; without them systemd starts the hub without those limits. `ostrakon doctor` checks the running hub itself (its mounts, `NoNewPrivs` and `Seccomp` in `/proc/<pid>`) and names each limit the unit leaves out or the hub runs without, anything else in the home folder it can write, and, from the settings alone so it shows while the hub can't start, a `HUB_DATA` it can't write. It's defence in depth: the hub still runs as the user, can read the rest of the home folder and the user's other processes (`ProtectProc=` isn't available to user units), and can reach abstract sockets and sockets outside the hidden paths.

### 9.3 Phone form (PWA)
- **Header:** `✎ ostrakon` (the one `h1`), a search button, and while the hub can't be reached `hub offline · N queued` in the warning colour. While sync works it says nothing.
- **Capture first:** a card with the note field and a pill naming where the note goes (default `unfiled`). Focusing the field opens capture: the card takes an accent border, the header shows **Close** (the draft is kept, here and in `localStorage`), the list beneath dims and is out of reach (a tap on it, Escape, or Tab past the last control closes the form), and project chips wrap under the field: the last-used project first, then the hub's most recently active, three in all, and `N more` for the rest. A tap on a chip files the note there, a second tap goes back to unfiled; the hint under the chips says which (`unfiled · tap a project to file`). Save is off until there's text. Save on text over 64 KB (§9.2) keeps it in the field and says `Too long: a note holds at most 64 KB` beside Save; typing clears it.
- **Project picker (`File under`):** a drawer with a search field, every project with its dot and open count (matches in bold), and `unfiled` under `always`, ticked and marked `the default` when it's the choice. Picking closes it and puts focus back in the note field; **Done** or the scrim closes it unchanged. The search has focus as it opens (here and on `Move to`), and Enter there picks the first project it matches; with nothing typed, Enter does nothing. With the keyboard up, the drawer and `Move to` fit in the screen above it (`Move to` leaves out the note's quote to make room).
- **Saved:** the form closes, says `✓ saved · waiting to sync` (then `· synced` once the hub has it), the placeholder becomes `Another…`, and the pill shows where the note went; the next note starts unfiled again. The new row is tinted for a few seconds and says `now`.
- **Drafts:** above the inbox, under `Drafts`, the open requests to file a note as an issue (§9.2), oldest first, each quoting the note as it was when asked. A request shows its state: `waiting to draft` (**Discard**), `drafting…`, then the draft: `● owner/repo · public` (or `private`), its title, labels and body, with **File**, **New draft** and **Discard**; after File, `waiting to file` (**Discard**) and `filing…`. When GitHub gave no clear answer: `Couldn't tell if it was filed. Check GitHub.`, a link to the repo's issues, `Discard stops the hub checking. The issue may still exist.`, then **It's there** (paste the issue's URL, then **Save**), **Not filed** (file it again) and **Discard**. When drafting or filing failed: the reason, **Retry** and **Discard**. A filed request leaves Drafts with a toast (`Filed · owner/repo#12`), and the note, marked sent, leaves the inbox. Filing's actions go to the hub at once and are never queued: while the hub can't be reached they're all off. Hidden in search, dimmed in capture, and gone when there are none.
- **Inbox below:** open notes grouped as the pane groups them: a heading per project (a dot in the colour `colourOf` gives it, the name, the count), projects by latest note, unfiled last (a ring for a dot), newest first within each. Each heading is an `h2` with a fold button (`aria-expanded`); it sticks while its group scrolls, and folds are kept on the phone (`▸` after a folded name).
- **Proposals:** Claude's `proposed` notes (harvest, §8) come first under `◆ Proposed by Claude`, each with `for ● <project> · <age>` and **Keep** (makes it open) and **Dismiss** (status `dismissed`), each with Undo.
- **Rows:** the pane's markers (`◆` from Claude, read as "From Claude"; `▪` from the phone), the text, the age (or `↑ queued`), and a `⋯` **Note actions** button. A tap on the text, or `⋯`, opens the action sheet; holding still about half a second marks the row, and the lift edits it (iOS brings the keyboard up only for a field focused in a touch's own event) in a panel over the list, as tall as the screen above the keyboard, with Cancel and Save at the top (Save on an edit that takes the note past 64 KB, or makes a note already over it longer, keeps the editor open with the same message under the bar); a swipe left archives.
- **Action sheet:** the note quoted whole (a long one scrolls in its own space, so the actions stay in view) with its project, origin and age, then **Edit**, **Copy text**, **Move to project** (current project on the right; it turns to the sheet's second page, `Move to`, with the picker's search and list, and **Back**, Escape or a swipe right goes back), **File as issue** (only while filing is on, on a note whose project key is `github.com/<owner>/<repo>` for a repo the hub files to; it asks the hub for a draft, says `Asked for a draft`, and the request shows under Drafts; it's off with `hub offline` while the hub can't be reached, `waiting to sync` while the note has a queued change, and `in Drafts` once it has an open request; while the hub's `/api/filing` answers with an `error`, a note under a GitHub repo not on its list shows it off with `hub couldn't check this repo`, and opening the sheet asks the hub again, as it does when the last ask went unanswered), **Mark sent** (`used elsewhere; leaves open notes`) and **Archive**, then **Cancel**. A modal dialog: focus stays inside, Escape or a swipe down closes it (Escape on `Move to` goes back first), and focus goes back to the row's `⋯` (or the next row's when the note left the list). Move, Mark sent and Archive come with Undo in a toast (`Archived · <note>`).
- **Swipe:** the row follows the finger by transform, once a frame, over an `Archive` strip that turns solid while letting go would archive. Letting go archives only while the finger is still heading left past the threshold, or on a quick flick left (the numbers are in [DESIGN.md §7](DESIGN.md#7-motion)); a finger that turned back right, or a short slow drag, springs the row home. An archived row slides out, then its height closes up.
- **Search:** the header's search button swaps the header for a filter field (with a clear button) and **Cancel**. Open notes only, matching text or project name, marked in the text; `3 notes in 2 projects` in a live region; a folded group shows its matches and says `folded · showing matches`. With none: `No open notes match “…”` and `Archived and sent notes aren't searched.`
- **Empty:** a shard, `Nothing open`, `Your notes land here, sorted by project.`, the ways notes arrive (share, Siri, `//`, `◆`) and a link to the Shortcut setup.
- **Offline:** captures and changes queue in `localStorage` and flush when the hub is reachable; the field's placeholder says `A note… will sync when back online`. A note the hub refuses stays on the phone under `The hub wouldn't take N notes` with the hub's reason, `Only this phone has it.`, and **Edit**, **Retry** and **Discard local copy** (with Undo).
- **First run:** `Connect this phone` with the three pairing steps (`ostrakon pair`, scan, Add to Home Screen), a pairing error in a box when the code was refused, and `Paste a hub token instead` folded below. UI copy never names the transport.
- **Look:** tokens for dark and light (`prefers-color-scheme`), IBM Plex served from `public/fonts/`, sizes in `rem`, and the accessibility bar: [DESIGN.md §4 and §8](DESIGN.md#4-phone-tokens). Vanilla JS, no framework, no build.
- **Motion:** Motion (`public/vendor/motion.js`, MIT, pinned) moves the sheets, the editor and the picker, and springs the toast and the swipe; changing between list, capture and search is a View Transition where the browser has them (entering search fades in instead, so the field can take focus for the keyboard). With `prefers-reduced-motion` nothing moves: things appear at once or fade. What moves and how: [DESIGN.md §7](DESIGN.md#7-motion).
- **Add to Home Screen:** a manifest and an icon. iOS gives a Home Screen app storage apart from Safari's, so the token travels in the app's start URL (`docs/phone.md`). The service worker caches the shell, fonts and Motion, so the app opens offline.
- **Shortcut:** an iOS Shortcut can POST to `/api/jot` from the share sheet or Siri (`docs/phone.md`).
- Notes from the phone have `by: phone`.

### 9.4 Mod side
- Options `hubUrl` and `hubToken`; the folder adapter's is `mirrorDir` (§7.2).
- The hub adapter uses `$.http.stream`, read whole, with a long-poll `pull`. Not `$.http.fetch`: while one is out, a headless Claude Code (`claude -p`, the Agent SDK) starts no turn and doesn't exit, so each waited up to 25 s for the poll. It doesn't wait for a stream (seen on 2.1.354 and 2.1.356, not documented; `tools/turn-wait.test.ts` watches it). When the hub is unreachable the mod keeps working locally and the footer shows `hub offline · N queued` (or `hub refused the token · N queued`). While sync works the footer says nothing, unless the hub refused a note (below).
- **A refused note:** when a push's answer lists a note in `rejected` (§9.2, the size cap), the note stays queued and the footer shows `hub refused: <reason> · N queued`; the rest of the batch syncs, so the hub still counts as reachable. That revision isn't sent again by this session or a later one: what was refused is kept with what the hub holds (machine-local, shared by the sessions; one already running learns of it on its next round, so it may send it once). Sessions save that record one at a time, under a lock in the machine's lock folder, and judge the entries in it against the notes folder as it is then (read again first), so two saving at once can't drop each other's refusals or kept notes; a session that can't get the lock in time saves on its next round. Where two sessions hold a refusal of the same revision, the one from the hub's current run is kept. It goes again when it changes here, when the hub's copy of it changes (another machine trimmed it), or when the hub's run changes (another hub, a restart with a higher cap).
- **Text the hub may not hold, and a newer copy:** a newer copy of a note can arrive (the phone fixed a typo in the hub's older copy) while its local text is one the hub refused, a later edit of such a text, or one sent and never answered. That text is then saved as a new open note in the same project as the newer copy replaces the note. Text never sent, or that the hub took, is replaced as any older revision is (§6.3), and so is one with the same text (an archive). An edit or a delete made in the mirror folder follows on from the text there, so it makes no extra note either.
  - **How sessions know:** before a push, a session writes what it sends into the shared record (`sent`), waits for whoever holds one of those notes' locks, then drops from the push each note that changed meanwhile. One that replaces a note reads the record under the note's lock. So one of them always sees the other. If the record can't be saved, nothing is sent and the footer says `couldn't save the sync record; trying again`.
  - **While another session's push is out** (under 10 s old), a newer copy waits up to about 3 s for the answer, so text the hub takes makes no extra note. An answer that comes later than that, or is lost on its way, can still leave one.
  - **An entry goes** once the hub answers for that revision without refusing it, or holds what's here now. A request refused as a whole (a wrong token) says nothing of its notes, and leaves no entry. While the hub is known to be away nothing is pushed, so edits made then don't count as sent; a push that is what finds it away does, with that note's later edits.
  - **A record that can't be read, or is damaged,** may have said anything: any text not known to be held by the hub is kept, and saving over a damaged one says so for every such note. A missing one says nothing was refused. A version from before `sent` drops the entries when it saves the record; what it says was refused then covers later edits of those notes too, but text it dropped that was only unanswered is no longer known.
  - **The kept note:** The new note's id and stamps come from the revision it keeps, so another session, a retry or another machine makes the same note, not a second one. In the session that sent it, a newer copy waits for the answer however long that takes. The footer says `edit kept as a new note` (`N edits kept as new notes`) until that note is changed. One refused for its length is as long, so the hub refuses the new note too until it is trimmed.
- **Hub runs:** every response names the hub's run (a random id per start). A client that sees it change drops its cursor and what it knew the hub held and does a full pull, so a restored or wiped hub gets every note back from the machines that have them.
- **Several sessions on one machine** each run the loop. Pushes and absorbs are idempotent (merge, per-note locks); the cost is N long polls and repeated identical pushes.

### 9.5 Outside Claude Code: `ostrakon jot`
- `ostrakon jot [--project <name>] <text>` (`server/jot.ts`, Bun) saves an `open` note of yours (`by: you`, `origin` this machine's hostname) into the notes folder the mod uses, found as the mod finds it: `OSTRAKON_DIR` from Claude Code's settings, else from the shell, else the `notesDir` option, else the default. It writes a temp file and renames it into place (§6.2); sessions here read it on their next poll.
- It reads the plugin's options from the entry the sessions here read (§2.1): `ostrakon@ostrakon` when the settings enable it and load the mod from no folder, else `ostrakon`, then `ostrakon@inline`. A folder counts when `CLAUDE_CODE_PLUGIN_DIRS` (the settings' over the shell's) names one holding the mod. A `--plugin-dir` given on the command line can't be seen from outside the session. `ostrakon doctor` reads them the same way, and when the mod is both installed and loaded from a folder it says so and names the entries it read.
- `--project` (`-p`) takes a project the notes in that folder already know, matched as Claude's `jot` matches (§8); an unknown or ambiguous name is refused with the known ones, and nothing is saved.
- When a hub is set (the mod's `hubUrl` and `hubToken`, both from one plugin entry, or `OSTRAKON_HUB_URL` and `OSTRAKON_HUB_TOKEN`, read as a pair: if either is set, neither comes from the settings), it also posts the note to `POST /api/notes`, waiting at most 3 s. The sessions' own push of the same note later changes nothing (§6.3). A hub that can't be reached, refuses it or answers as something other than a hub is reported on stderr, with whether a session here will send it later (only when the mod has that hub, and a token it takes); the note is still saved and the exit code is 0. The settings are `settings.json` in `CLAUDE_CONFIG_DIR` when it is set (the working directory when it is set but empty, as Claude Code reads it), else in `~/.claude`; a file that isn't JSON, or is JSON but not an object, is refused with exit code 1.
- `ostrakon jot --ask` (`bin/jot-ask`) asks for one line in the first prompt tool it finds (Omarchy's `omarchy-menu-input`, walker, fuzzel, rofi, wofi, zenity, or a macOS dialog, untested: #78), takes a leading `@name` as `--project name` (a lone `@name` is refused), and shows the answer as a notification; a refused note's text is in it, so it isn't lost.
- `ostrakon jot [-p <name>] -` reads the note from stdin: to its end, one trailing newline (LF or CRLF) dropped, then any trailing CR (the note file can't keep one), the other newlines kept. Stdin is read only for `-`, never because it isn't a terminal: a hotkey daemon can leave it open, and `jot` would wait forever. Text and `-` together are refused; `--` before the text keeps a lone `-` as text.
- `ostrakon jot --selection [-p <name>]` (`bin/jot-selection`) reads the primary selection with the first tool that fits (`wl-paste -p -n -t text` when `WAYLAND_DISPLAY` is set, else `xclip`, else `xsel`; `pbpaste`, the clipboard, on macOS only, untested), with a 5 s limit where `timeout` is installed. It copies the selection, up to just past the size cap, into a private temp file (never a shell variable, so bytes and newlines stay as they are), and hands it to `jot --selection`, which reads it as `-` does, only once the tool has finished well: a tool that times out or fails partway saves nothing, and the notification names the failure. A tool that reports an empty selection gives "nothing selected". On Linux it never falls back to the clipboard, which is often older and unrelated. `jot` prints the start of the saved text (80 characters, on one line) after its answer, and the notification shows it, since the selection can be a password; it isn't written to stderr when there is no notifier. With no tool it names the ones it needs.
- `ostrakon scratch` sends through the same `jot()`, in-process (§14.6).
- A note's text is at most 64 KB (UTF-8 bytes), from any of these, as on the hub (§9.2); longer text is refused and nothing is saved. Stdin is read only that far, so an endless stream ends. Blank text, and input that isn't UTF-8 text, are refused too.

---

### 9.6 Phone app: notes and sync (`phone/src/notes/`)
The app keeps its own copy of the hub's notes and syncs it over the API in §9.2. It shows the open notes by project, opens, edits, archives and moves them, marks them sent, saves new ones, and searches them.

- **Pairing** (`pairing.ts`): scanning the QR code `ostrakon pair` shows trades its one-time code for the token (`POST /api/pair/claim`). By hand, **Enter address and token** takes the hub's address (`https://` can be left out) and its token, or a pasted pairing link. A token that was typed or scanned is tried on the hub before it's kept. Leaving the screen ends the pairing, and nothing changes. Only `https://` is accepted, except in a development build. The token field shows what's typed: iOS offers to save a hidden field's text as a password, which would put the token in iCloud. After a scan that failed, nothing more is scanned until **Scan again**.
- **The list** has the web app's order (§9.3): projects by their newest note, `unfiled` last. Above it, only when true: that the notes were damaged and how many were kept, that the phone isn't connected, `hub offline · 2 queued` or that it can't save, then the notes the hub wouldn't take, each with **Edit**, **Retry** and **Discard**. A tap on a note opens it.
- **Search** (`phone/src/search.ts`): the header's search button opens a page with a search field, a clear button and **Cancel**. It finds what the web app's does (§9.3), in the notes on the phone, so also offline: open notes, by text or project name, with the matches marked, their count above, and the web app's words when there are none. Curly and straight quotes count as the same, since iPhone's keyboard types curly ones. A match far into a note is shown from just before it. Matches can be opened and archived as in the list, and the search is still there on coming back from a note.
- **A note's page** shows it whole, with its project, where it's from, when it last changed and, if so, that it's queued, archived or sent. It follows the note as changes arrive. A change to it that the hub wouldn't take is shown there too, and a note deleted meanwhile says `This note is gone.`
- **Actions** (`actions.ts`): a swipe left on a row archives it, by the web app's rule. A note's page has **Archive**, **Move**, **Mark sent** and **Copy** at the bottom; a note that isn't open has only Move and Copy. Each says what it did, and all but Copy come with **Undo**. An Undo puts back only what the action replaced, and only while the note still shows it; otherwise it says `Changed since; not undone`.
- **The editor** (`editing.ts`) fills the screen above the keyboard, with **Cancel** and **Save** in the header. Cancel and Android's back button ask first when something was typed; a swipe back does nothing. What's typed is stored as the draft below is, with the note as it was, and the editor opens again by itself after the app was killed, before any other note's. Saving with nothing changed sends nothing.
- **What it says about the hub** (`state.ts`) is one line at a time. `synced` means everything the hub has is here, nothing is queued and nothing was refused.
- **The draft** in the writing bar, with its project, is stored 0.4 s after the last change and as the app leaves the screen, and comes back when it opens. If it can't be stored, the writing bar says so and it's tried again.

- **Storage** (`store.ts`): one SQLite database, WAL with `synchronous = FULL` (and `fullfsync` for Apple's systems), so a commit is on the disk when it returns. Its version is `user_version`; a database from a newer app is refused and left alone.

  | Table | Holds |
  |---|---|
  | `notes` | the hub's copy of each note |
  | `outbox` | the latest unsent copy of each changed note, oldest change first |
  | `refused` | notes the hub wouldn't take, with its reason, and what the phone showed for the note then |
  | `meta` | the hub's address and run, the cursor, the draft and the edit being typed |

- **Saved** means the outbox row has committed. When the database can't be written, nothing of the change is kept and the app says so. A new note and the end of its draft are one transaction.
- **What's shown** is the merge winner (§6.3, `plugin/src/merge.ts`) of the outbox copy and the hub's.
- **Sending:** at most 200 notes or 256 KB at a time, oldest first. A row leaves the outbox only when the answer names that note with a copy that is this one or beats it, and only while the row is still the revision that was sent. Any other answer (a Wi-Fi login page, a proxy's error, a 5xx) changes nothing and is tried again after 1 s, doubling to 30 s. A note answered with an error of its own waits behind the others from then on.
- **A copy this app can't read** (from a newer ostrakon) answers for a note when it has text and is as new as the one sent. The phone keeps showing its own text, and doesn't change that note until the app can read it.
- **Editing:** `change` takes the note as it was when the person started typing. If its text has changed since, or the note isn't on the phone or can't be read by this app, what they typed becomes a new note, and the app says so. The change and the end of the stored edit are one transaction.
- **Refusals:** a note in `rejected` moves to `refused` in one transaction. A request turned down whole (a 400 with the hub's reason, or a 413) is split until one note is left, and that one is refused. Each refusal is kept, two of the same note included. Retrying one whose note has other text by now, or isn't on the phone, makes a new note, so neither text replaces the other.
- **Pulling:** a long poll while the app is in front, none in the background. A page and its cursor are one transaction, and a page asked for with a cursor that no longer stands isn't taken. After an answer that didn't arrive in time, half as many notes are asked for.
- **Another run of the hub:** everything is pulled again from 0. The copies the phone had stay on screen meanwhile, also if the app is killed halfway. At the end (a pull that leads nowhere further), a note the hub didn't send, or sent an older copy of, is one it lost, and goes back through the outbox as it was.
- **Away for over 60 days:** the hub may have dropped deletions by then (§6.3), so everything is pulled again too, and what the hub no longer has is dropped instead of sent back, unless the hub's cursor is behind where it was: then it lost them.
- **A new release of the app** pulls everything again, since the last one may have skipped notes in a format it couldn't read.
- **The token** is in the phone's secure storage, readable only while unlocked and never in a backup, together with the address it's for. It's used only while that address is the database's, so a kill between the two writes never shows it to another hub. With no address in the database (a new install; iOS keeps a deleted app's token) it's removed. No redirect is followed.
- **Changing hubs:** a new token for the same address keeps everything. Another address, or disconnecting, drops the notes and an unsaved edit of one. The app asks first, before a scanned code is used up, and says how many are only on this phone; those are then dropped too, never sent to the next hub. If there are more by the time the person answers, it asks again. Notes written before the first hub go to it.
- **A damaged database** is moved aside, never deleted. The unsent and refused notes, the draft and the edit that can still be read go into a new one first, so being killed or a full disk on the way loses nothing more. What happened stays in the new one until the person has been told.
- **Tests** run in Bun against the hub's own code. `phone.ts`, the only file that touches the phone's libraries, is checked on a phone.

### 9.7 Other agents: `ostrakon mcp`
- `ostrakon mcp` (`server/mcp.ts`, Bun) serves `jot`, `notes` and `archive` (§8) over MCP on stdin and stdout, with the same descriptions, schemas and replies as the mod's. The agent starts it in the project's folder, and `server/folder.ts` finds the project from there, as the scratchpad does (§14.6).
- It finds the notes folder as `ostrakon jot` does (§9.5), and works on it through the store as one more session, with the same locks. It answers one request at a time, so two jots at once can't both save the same text.
- Its jots are `by: claude`: `by` tells the person's notes from an agent's, and an older version refuses a file with an author it doesn't know.
- It doesn't sync: a session or `ostrakon sync` (§7.4) sends its notes on.

### 9.8 The panel in T3 Code: `ostrakon t3`
- **Parts:** `server/panel.ts` serves the page on 127.0.0.1 (port 47913, `OSTRAKON_PANEL_PORT`) and works on this machine's notes through the store, as one more session. The page is `panel/` (React). `panel/dist` is committed, so using it needs only Bun; CI fails when it isn't what `panel/build.ts` makes. The page imports the mod's `model.ts` and `look.ts`, so grouping, search, wording and colours are the pane's.
- **Which thread:** a T3 action has one fixed preview address, the same for every thread. Its command, `ostrakon t3`, runs in the thread's terminal and registers `T3CODE_THREAD_ID`, T3's environment id and the folder. The page claims the oldest registration not yet claimed (within 20 s, in either order) and moves to `/t/<thread>`, so a reload stays in its thread. T3 can also load the action's own address again in the same tab (Enter in its address bar does, just after it opens), so a claim carries the tab's id and a tab that asks again gets the thread it had. Threads are kept in `<cache>/t3/threads.json`.
- **The server** is started by that command, or by `ostrakon t3 --setup`, when none answers, and outlives the terminal. T3 opens the address before the command has run and never tries a refused one again, so a service worker (`panel/sw.js`) keeps the page's own files and shows them while the server starts, and the claim is retried for 5 s. It asks the server first, so an update shows at once, and never keeps an `/api` answer. When the one running is another version or commit, it's told to stop and replaced. When something else has the port, the command says so and never sends it the key.
- **To the message box:** the server opens `t3code://threads/<environment>/<thread>?prompt=…` with `xdg-open` (`open` on macOS). The page doesn't: T3 asks before every such link from a page. The exception is a page on another computer (T3 Code there, connected to this one, loads it through its tunnel): opened here, the link would fill this computer's T3 Code, so the page gets the link and opens it. The page's user agent naming another system than the server's is what tells, so two computers with the same system aren't told apart. A prompt over 8,000 characters, or a link that won't open, is copied to the clipboard instead.
- **Sent:** the server writes the text and its notes' ids to `<cache>/t3/fill-<thread>.json` before it opens the link, and each of several notes on its own too, since the person's words can land between them. In a Claude thread the mod reads that file once, at the next submit, and treats them as the pane's own fills (§5). In other threads the person presses Mark sent: that toast stays for a minute, or until its notes have gone.
- **Access:** every `/api` call needs the key in `~/.config/ostrakon-panel/key` (0600). It's in the action's address after `#`, which browsers don't send, and the page keeps it in `localStorage`: a cookie would go to every port on this machine. A request under another host name, or from another origin, is refused.
- **Changes** carry the note's `updated` as the page has it. A note changed elsewhere since is left as it is, and the page says so.
- **Keys** are §4.5's where the panel has the action; `b` puts the picked notes in at once, with no preview. There is no `s`, `m`, `h` or `o`. T3 leaves the cursor in its message box or its address bar after an action, and a page there can't take the keyboard: Enter in the address bar reloads the page, which gives it the keys, and `shift+f6` goes back to the message box. So the new note, picks, selection, folds and an open edit are kept in `localStorage`, by thread: each run of the action opens a new tab, which carries on from the last one. The search isn't kept: it would hide notes in a panel just opened.

## 10. Resting state: Pocket (band above the prompt)

```
✎ cc   ;1 check why the cache…   ;2 rename the store helpers   ;3 ◆ login returns…   +2
```
- **Opener:** `✎ <project>` leads the row, dim; it carries the borrowed `ctrl+x s` action and opens the launcher.
- **Chips:** up to `pocketMax` (default 5, max 9) open notes of the current project, newest `updated` first. Each chip is its key, `;` and its digit, in the accent, then a `plain` Button with no hotkey. The label is the note's text on one line, cut to 24 terminal cells with `…`, with `◆ ` in front for Claude's notes. The cut falls at the last word that fits, unless that leaves under 10 cells; then mid-word. Chips sit 3 columns apart.
- **`+N`** (dim) shows when more open notes exist than chips; it and the opener open the launcher. Opened by their chord the pane gets focus; opened by a click the band holds the keys, so the pane opens unfocused (`ctrl+x tab` then gives it them).
- **Width:** fit to `e.props.bodyColumns`, the opener included. First shorten every label, down to 10 columns, then drop chips from the right into `+N`. The opener and `+N` always stay.
- **While a turn runs** (`e.props.isWorking`) the whole row draws dim; the keys still work.
- **Fresh chip:** a note the person just saved (`/jot text`, the pane) stands out for a moment ([DESIGN.md §7](DESIGN.md#7-motion)): its chip at full strength, the other chips dim. A Button label takes no bold or colour.
- **Keys from an empty prompt:** type `;2`. Note 2 is filled into the prompt at once (prefixed per §4.5, after the stash if one is held, §4.4) and a toast says `note 2 in your prompt · ⏎ to send`. Submitting marks it `sent` (§5). A chip never opens the pane, and never closes one: the key is typed in the prompt and a chip press takes the keys (§2.2), so an open pane is beside the prompt (as after `ctrl+x tab` or Esc at the top, §4.4), kept there to write with the notes in view. The held draft is still spent. `t` from the pane still closes it. Only a typed digit right after a lone `;` counts: a lone digit, a pasted `;2` (or both keys arriving in one write, which the engine can't tell from a paste), `;` inside a draft, or a digit with no chip goes in as typed, so to send a prompt that starts with `;2`, paste it. The keys press the chips the terminal's band showed when the key was typed, even if it redraws before the key's turn comes.
- **Zero notes:** the opener alone, with the project's name whole up to 24 columns. `pocket: false` keeps only the opener.
- **Composition:** draw `await next(e)` first, inside a column Box, then the chip row.
- **Harvest** takes the chip row's place while the last turn has proposals:
  - One line: the opener, `◆ from this turn` in bold, the proposals as numbered chips, `+N`, then `;0 keep all`. `;n` keeps that proposal, `;0` keeps them all (those in `+N` too), and either empties the prompt. Too narrow for a chip beside the title, the title shortens to `◆`; too narrow for any chip, the row closes up to fit: one column apart, then `✎` without the project, then no `◆`. Under the first 3 harvests ever (counted in `$.store`, once per turn) a dim second line: `;1–;3 keep one · ;0 keep all · the rest wait in the pane under “proposed”`.
  - A turn's proposals are Claude's `proposed` notes in this project carrying the turn's id. Only the main loop's `turn.complete` counts (subagents complete too); a turn that proposed nothing leaves the last harvest up, and a late harvest of an earlier turn never replaces a later one's.
  - Each turn fact (a conversation's generation, then a count per decision) is decided in order when its hook starts, so a write that waited never undoes a newer one. The band is drawn from these facts rather than synchronized to them.
  - Kept notes become `open` (only if still `proposed`). The band returns to Pocket when the next prompt starts a turn.
  - In the pane, a `proposed` row's footer is `a keep  r dismiss  t to prompt  i keys`.
- **No `$.ui.status`.** Counts live in the chips.

---

## 11. Repo layout and status

```
ostrakon/
  plugin/                 ← the mod
    .claude-plugin/plugin.json
    hooks/hooks.json
    hooks/register.tsx    ← thin: wires events to modules
    src/                  ← store.ts, mirror.ts, merge.ts, ulid.ts, frontmatter.ts, sync/*.ts, ui/*.tsx
    types/index.d.ts
    tests/*.test.ts
  server/                 ← hub (Bun), jot.ts (`ostrakon jot`), mcp.ts (`ostrakon mcp`), panel.ts (`ostrakon t3`) + public/ (phone PWA)
  panel/                  ← the page of the panel in T3 Code (React, its own package.json), §9.8; dist/ is built and committed
  phone/                  ← the phone app (Expo, its own package.json); uses plugin/src's merge code and types
  scratch/                ← `ostrakon scratch` (OpenTUI + React on Bun, its own package.json), §14
  docs/                   ← this file, DESIGN.md, phone.md
  tools/                  ← check.sh, screenshot pipeline, harnesses (see §12)
```
- A plugin may import its own files, but `import()` is not allowed.
- A `.claude-plugin/marketplace.json` at the repo root would make it installable with `/plugin install ostrakon --marketplace gaius-codius/ostrakon`.

**Built:** the storage core, the launcher pane, the Pocket band and `sent` tracking, the hub with the phone app and hub adapter, harvest, the folder adapter, and the scratchpad (open, edit, quit, saving as you type, the lock, undo, copy, send, and its launch key in the README). **Not built:** the git adapter and Notion.

## 12. Verification
- **Static checks:** `tools/check.sh` runs `claude plugin validate plugin/`, the type-check, `claude plugin test plugin/`, the hub's `bun test`, the scratchpad's type-check and `bun test` (§14.12) and `tools/check-design.ts` (DESIGN.md against the code, §12 of it for the changelog rules). Type-checking needs `plugin/.claude-plugin/types/`, which the engine writes when it loads the mod.
- **Live:** drive a real session in tmux (`tmux new-session -d -s t -x 160 -y 42 'claude …'`, `send-keys`, `capture-pane -p`), with `--debug-file` to read `ui.open`, `ui.focus` and refusal lines.
- **Screenshots:** `tools/screens/lib.sh` (`start <fixture> <cols> <rows>`, `keys …`, `lit "text"`, `shot <name> "<caption>"`) renders `tmux capture-pane -e -N` to HTML (`ansi2html.py`) and then to PNG with headless `chromium`. Fixtures are `empty`, `few`, `long` and `many` (`fixture.py`); point a session at one with `OSTRAKON_DIR`. Wait about 2 s after opening before a shot.
- **States worth a screenshot:** search (empty, typing, no match), groups (folded, history), picked plus bundle, the reader (a long note, scrolled), capture, edit, Pocket (0, 3, 9+ notes), the harvest band, a narrow terminal (100 columns, inline), and the light theme.
- **The load report** (`plugin/src/report.ts`): each session start writes `~/.cache/ostrakon/report.json` with the Claude Code version that loaded the mod (`$.session.version()`), and the problems its sessions hit afterwards (storage, sync, the jot tool, harvest reviews; a hub or mirror that refuses, such as a wrong token, but not one that is only out of reach, which stays in the footer): the 10 latest distinct ones, each counted, saved on the next poll after it happens. Concurrent sessions share the file, so it is the latest writer's view. `ostrakon doctor` (`bin/doctor`) reads it, since validation and the tests can't show that the mod actually runs in someone's Claude Code version.

## 13. Targets (keystrokes, from a closed pane)
How many keystrokes common flows should take, starting with the pane closed. N is the length of the note, Q of the search query, and R the moves to reach the row.

| Flow | Target |
|---|---|
| Capture mid-turn | N+3 (`// text ⏎`), and no loss of an existing draft |
| Send a same-project note | **3** (`;`, Pocket digit, ⏎) |
| Find and send a note from another project | **Q+4** (`ctrl+x s`, type, ⏎, `s`) |
| Edit a note | **R+5** (`ctrl+x s`, ⏎, R moves, `e`, ⏎), with explicit save/cancel and a kept draft |
| Capture to another project | **N+Q+6** (`ctrl+x s`, `ctrl+n`, `ctrl+s`, type, ⏎, the note, ⏎) |
| Bundle 3 hand-picked notes | **10** (`ctrl+x s`, ⏎, `v`, `j`, `v`, `j`, `v`, `b`, ⏎) |

Counting `ctrl+x s` as two keystrokes.

---

## 14. The terminal scratchpad: `ostrakon scratch`

A free-form page in the terminal for thinking in plain text. Any line or selection can be sent to ostrakon as a note. The page belongs to the scratchpad. Only what you send becomes a note.

### 14.1 Jobs

1. **Open and write at once.** Bound to a key, the page appears with the cursor where you left it, in under 300 ms.
2. **Never lose text.** Every change reaches the disk within a second, and quitting, closing the window or a crash loses at most that second.
3. **Send what's worth keeping.** One key turns the selection, or the current line, into an ostrakon note, optionally filed under a project.

### 14.2 Running it

- `ostrakon scratch` opens the page. There's one page in v1.
- Code: `scratch/` at the repo root, with its own `package.json` (like `server/`), run by `bin/ostrakon` with Bun. Dependencies: `@opentui/core` and `@opentui/react`, pinned to an exact version, and `react`.
- The first run installs its packages (`bun install --frozen-lockfile --production` in `scratch/`), and so does the first run after an update changes `scratch/bun.lock`. `scratch/node_modules/.ostrakon-lock` is a copy of the lock they were installed from.
- It needs Bun 1.4.0 or newer (OpenTUI needs 1.3.14, and `scratch/bun.lock`, lockfile version 2, needs 1.4.0 to install), and OpenTUI's native package for the platform (Linux x64/arm64, macOS). Without them, `ostrakon scratch` says the scratchpad isn't available on this platform, says why, and exits 1. The check runs before anything loads OpenTUI's renderer (`scratch/platform.ts`); `bin/ostrakon` checks the Bun version before installing too, since an older Bun fails on the lock with the wrong reason. Nothing else in ostrakon depends on it.
- `ostrakon doctor` checks that the native package loads (`bun scratch/main.ts --check`). It's a problem to fix on a platform OpenTUI builds for, and a note on any other.
- Launching from a key is the desktop's job. The README ("A quick-launch key") gives a Hyprland special-workspace bind (Hyprland calls this a "scratchpad") in `hyprland.conf` and Lua (`hyprland.lua`, Omarchy's `bindings.lua`) forms, after a line for any desktop. The page opens when the special workspace is created empty, so the key shows the same window again, and opens a new one after `ctrl+q` closes it. A page already open in another window opens read-only there (§14.5).

### 14.3 The page

- Location: `scratch.md` in `$OSTRAKON_SCRATCH_DIR`, else `$XDG_DATA_HOME/ostrakon/scratch/`, else `~/.local/share/ostrakon/scratch/`.
- The folder is kept apart from the notes folder on purpose. The folder adapter (`mirrorDir`) and the hub never see it, so last-writer-wins can't drop an edit. If you put the folder inside Dropbox or Syncthing, that's your choice, with their conflict copies.
- Plain text, UTF-8, saved exactly as typed. No front matter. The cursor position is kept in a separate file, `.scratch.state.json` (`{"cursor": <offset>}`), so the page stays clean for other editors. The cursor is an index into the text, not a screen position, so wide characters and tabs come back where they were. A cursor past the end opens at the end; state that can't be read opens at the top.
- A new page is the owner's alone (0600). A save keeps the page's permissions, and a page that is a symlink is written where it points, so the link stays.
- A page that exists but can't be read (no permission, a folder in its place) is an error, and the scratchpad doesn't open: an empty page saved over it would lose it.
- No size cap on the page.

### 14.4 Saving

- **Autosave:** 500 ms after the last change, and at least once a second while typing goes on, so a long burst of typing is never more than a second from the disk. Write a temp file in the same folder, then rename it over `scratch.md` (§6.2). The cursor is written beside it.
- **Every save reads the disk first**, whatever its size and mtime say (a sync tool can put an old mtime back). Our own write is read back after the rename; another writer's version found there is copied aside at once and ours written again, and a page that keeps changing under every save counts as a failed save. Each read on a poll or a save checks the file's size, mtime and ctime before and after: an editor that saves in place (truncate, then write) can be caught mid-write, so a page that changed during the read is read again, and one still changing after three reads is a failed save, never copied aside or written over. Another editor's version found then is handled as in §14.5, so an edit made between two polls is never written over.
- **Untouched:** a page with no changes since it was opened isn't written on quit (only the cursor is), so quitting a window left open never puts an older page back over a newer one.
- **Line endings:** the editor holds lines with `\n`, as OpenTUI's textarea does: it turns `\r\n` and a lone `\r` into `\n` and drops a byte-order mark. The page is compared in that form, so such a page isn't rewritten when nothing was typed. A page saved with CRLF throughout is written back with CRLF, and a byte-order mark is kept; once edited, a page with mixed endings is written with `\n`.
- **On exit:** save at once on `ctrl+q`, SIGTERM, SIGHUP (window closed), SIGINT and SIGQUIT (and SIGABRT, SIGPIPE, SIGBUS), give the lock back, then restore the terminal and exit 0. OpenTUI's own handler for these signals only restores the terminal and doesn't exit, so the scratchpad takes them all from it (`exitSignals: []`), from before it takes the lock, and saves before anything touches the terminal: after SIGHUP there may be no terminal left. A held `ctrl+q` (a key repeat) never answers the ask below.
- **A send still running:** `ctrl+q` never quits with a sent line in neither the notes nor the status line's news (§14.6):
  - While a send hasn't written its note, `ctrl+q` waits for it, and the status line says `Sending, then quitting…` (`Copying the cut text and sending, then quitting…` while a cut's copy runs too, §14.7). Once every note is written it quits as usual, without waiting for the hub's answer: the note is in the notes by then.
  - The wait is 6.5 s at most: a send first waits on the starting folder's project (git, up to three calls of 2 s each, §14.6). Past it, `ctrl+q` asks: `⚠ Not sent yet. ctrl+q again quits without sending`. A cut still copying is asked about first (§14.7), then the send. Each ask is answered by a fresh `ctrl+q`, as below. A note written while the send ask shows quits, as the wait would have.
  - A refused send stops the wait, and the refusal shows. So does any other key, a paste or a problem, as for a cut's copy. Another send's `Saved.`, or a cut that copied, while `ctrl+q` waits on a send keeps the waiting line.
  - A `ctrl+q` held through the wait never answers an ask after it, nor quits over news that stopped it.
  - A signal can't ask or wait: it quits at once.
- **SIGKILL** can't be caught. You lose at most the last second of typing, and the terminal is left in the alternate screen with the mouse on (`reset` fixes it). Accepted.
- **A save fails** (disk full, permissions): the status line says so in the error tone (the terminal's red) and keeps retrying every 5 s. The text stays in memory. `ctrl+q` tries once more; if that fails too the status line says `⚠ Not saved. ctrl+q again quits without saving · <why>` (the ask first, so a long reason can't push it off), and a second `ctrl+q` quits without saving. Any other key in between cancels that. A signal can't ask: it tries once and quits.

### 14.5 One instance, and edits from outside

- **Lock:** on open, take `scratch.lock` in the page's folder with an atomic `mkdir`, and an `owner` file naming a random token, the PID, the host and the process's start time (from `ps`, in UTC, so a window started with another `TZ` reads it the same), as the store does (§6.2). The `owner` file is created exclusively, so a window stalled between its `mkdir` and that write never writes over a newer owner. Code: `scratch/lock.ts`.
  - If a live process holds it, open the page **read-only** and say so on the status line ("Read-only: open in another window.", or "open on <host>." for a lock from another machine). Don't wait for the lock.
  - If its owner can't be confirmed alive (a lock from another host, a failed lookup, or a running PID with no start time written), the status line names the lock instead, so a crashed window's lock can be removed by hand: "Read-only. No other window? Remove <path>", with a path under the home folder written `~/…` (the default fits 80 columns). It names no host, which may be the one this machine had. A lock that changed hands while its owner was looked up is judged again first. Nothing here would ever clear such a lock: the host name may have changed since (a laptop moving between networks), or `ps` may not answer (busybox `ps` has no `-o lstart`).
  - **Read-only** takes the moves and selecting, but no typing, Enter, deleting or paste. It reloads the owner's saves as they land, and writes nothing, not even the cursor. It doesn't take the lock when the owner quits; open it again for that.
  - If the owner is gone (its PID isn't running on this host, or is running but started at another time, so the PID was reused), take the lock over. A failed lookup never counts as gone, and a lock from another host is never taken over: its processes can't be looked up from here. A lock with no `owner` file is taken over after 60 s. Two windows taking over one dead lock at once go through a guard named after it, so only one gets it; a guard is a lock too, cleared only once its own owner is gone.
  - If the lock can't be made at all (no permission), open read-only and say why.
  - Release it on every exit path in §14.4, and on any other process exit as a backstop.
- **Changes from another editor** (nvim, Obsidian), noticed by polling the file's mtime and size every 2 s, as §6.4 polls notes:
  - A file changed in the last 3 s is read again on each poll whatever its stamp, since mtimes can be coarse (§6.4). A page that is a symlink is checked where it points.
  - With no unsaved changes, reload from disk and keep the cursor's line and column if the line still exists (the column cut to its length), else go to the end. The status line says "Reloaded: changed on disk."
  - With unsaved changes, keep ours and save it. Copy the disk version to `scratch.<UTC stamp>.md` next to it (next to the file a symlinked page points to, where that editor sees it; `scratch.20261130T141502Z.md`: no colons, which some sync tools refuse; `-2`, `-3` for a second in the same second, never over a file that's there), and say so on the status line. Neither side is lost. The copy is a hard link to their file, not a copy of its bytes, where the filesystem allows: an editor still writing in place when ours goes over the page finishes its write into the copy. Without hard links (exFAT, some FUSE mounts) the copy holds the bytes read, so an editor that pauses mid-write across a whole save can still leave it short. A linked copy whose page then can't be written is given a file of its own, so their next save in place doesn't change it too.
  - A page removed from disk while the window holds text is written again from the window.

### 14.6 Sending to ostrakon

- `ctrl+s` sends the selection, or the current logical line when nothing is selected. The text is trimmed. Empty text: "nothing to send", and nothing is saved.
- **The project:**
  - A leading `@name` files the note under that project, matched as `jot --project` matches (§9.5), and the `@name` is dropped from the note. This is the same rule as `jot --ask`.
  - Otherwise the note goes under the project of the folder `ostrakon scratch` was started in, if the notes know that project. The folder's project is keyed as a session there keys it: the `origin` remote (push URL first), normalized, else the repository's root (the main working tree's for a worktree), else the folder's path. git is asked once, after the page is up, so it never delays the page; whether the notes know the project is read at each send, and the hint follows what that read found. The project goes to `jot()` as itself, not as a name to match, so another project whose key differs only in case can't make it ambiguous.
  - Otherwise it has no project.
  - An unknown or ambiguous `@name` is refused with the known names, and nothing is saved.
- **The status line** shows where a send without `@name` goes, after the hint: `ctrl+s send to cc`, or `ctrl+s send` when it goes unfiled.
- **The path:** call `jot()` from `server/jot.ts` in-process, with the same deps. `bin/ostrakon` starts it (and `ostrakon jot`) with `bun --no-env-file`, so a `.env` in the folder you're in can't send notes to its own `OSTRAKON_HUB_URL`. They also pass `--config=/dev/null`, so a `bunfig.toml` there isn't loaded (its `preload` would run that folder's code). It is the code path behind `ostrakon jot` and #155. The note is `by: you`, `origin` this host, written with a temp file and a rename, then posted to the hub with a 3 s bound.
- **Never block the UI.** Sending runs async. The status line shows `sending…`, then the result: `Saved.` / `Saved to <project>.`, plus any hub message from `jot()`. A refusal is `⚠ Not sent: <why>` in the error tone; empty text is `Nothing to send.` Text over `jot`'s cap (64 KB, §9.5) is refused with the reason. `ctrl+q` waits for a send that hasn't written its note yet (§14.4). A held `ctrl+s` sends once: a key repeat, or, in a terminal without the kitty protocol (which has no repeat flag), the same text again within 700 ms of the last press. Sends can overlap (each may wait on git and the hub). A refusal always reaches the status line, whichever send it came from, even when a later send has finished, and another send's `Saved.` doesn't replace it while it shows; otherwise only the latest send's result shows, so a note that wasn't sent never looks sent. Code: `scratch/send.ts`.
- The page isn't changed by a send in v1: no marks, nothing removed. Whether to mark sent text is an open question (§14.10).

### 14.7 Copying

- The app turns on mouse reporting, so a drag selects text in the app and the terminal can't copy it. The app copies for itself.
- `ctrl+c` with a selection copies it two ways:
  - **OSC 52:** an escape sequence that asks the terminal to set the clipboard. It works over ssh, but a multiplexer may drop it.
  - **`wl-copy`** when `WAYLAND_DISPLAY` is set, plus `wl-copy -p` for the primary selection. On macOS, `pbcopy`. On X11, `xclip -selection clipboard`.
- **Rule for every helper the app runs:** spawn it async, with stdout and stderr ignored, and kill it after 2 s. Never `spawnSync`, and never wait on its pipes. `wl-copy` leaves a child that holds inherited pipes open, and waiting on them froze the spike. The rule lives in `scratch/helper.ts` (`runHelper`). Sending runs no helper of its own: `jot()` writes the note and posts to the hub. The one program it runs is git, once, for the starting folder's project; git leaves no child holding its pipes, so its output is read, and it's killed after 2 s too.
- **The result** is the clipboard tool's: `Copied 19 characters.` (counted as you see them, so an emoji is one), or `⚠ Couldn't copy: <why>` in the error tone (`wl-copy didn't finish in 2 s`, `wl-copy exited 1`). The primary selection doesn't change it. On Wayland without `wl-copy`, `xclip` copies when `DISPLAY` is set (XWayland shares the clipboard). With no tool installed, a copy that went out only by OSC 52 says so, `Copied 19 characters, if the terminal took it.` (`Cut …` for a cut), since nothing confirms it arrived (tmux with `set-clipboard off` drops it); the line stays until the next news, so you know to check. With neither, the copy fails and says so. Code: `scratch/clipboard.ts`.
- Copies run one at a time, so a slow tool can't put an older copy on the clipboard after a newer one, and only the latest copy's result reaches the status line. A result replaces the quit ask (§14.4), as any news does. Helpers still running when the page quits are killed.
- `ctrl+c` with no selection does nothing, and the status line says `Nothing selected.` It never quits.
- `ctrl+x` cuts: it copies, then deletes the selection, as one undo step. The text goes at once; if the copy then fails, the status line says `⚠ Not copied. ctrl+z puts the text back · <why>`, or only `⚠ Couldn't copy: <why>` when something has changed the text since, so one `ctrl+z` no longer would. A read-only page copies on `ctrl+x` and keeps the text.
- **`ctrl+q` never quits with cut text in neither the page nor a clipboard** without asking:
  - While a cut's copy is still running (each helper has its 2 s bound), `ctrl+q` waits for it, and the status line says `Copying the cut text, then quitting…`. A copy that worked then quits as usual. The wait is 2.5 s at most, however many copies are queued (6.5 s when a send is waited on too, §14.4); past it, `ctrl+q` asks as below, with `the copy didn't finish`. Any other key or a paste stops the wait and brings the hint back; so does a problem the user should read first (a failed save, a refused send).
  - A cut whose copy failed, and whose text isn't back in the page (`ctrl+z`), makes `ctrl+q` ask first: `⚠ Cut text not copied. ctrl+q again quits without it · <why>`. So does a cut that went only to the terminal while `ctrl+q` waited, which the status line hadn't shown yet: `Cut 8 characters, if the terminal took it. ctrl+q again quits.` A second, fresh `ctrl+q` quits (a held one doesn't count, as with the save ask in §14.4); any other key or news cancels the ask.
  - A plain copy doesn't hold `ctrl+q` up: its text is still in the page. A signal can't ask or wait (§14.4), so it quits at once.
- Paste comes from the terminal: its paste key sends bracketed paste, and the app takes multi-line text as typed. The app has no paste key of its own in v1.
- Holding Shift while dragging hands the mouse back to the terminal in most terminals. On the first run (no `.scratch.state.json` yet) the hint adds `shift+drag selects for the terminal` after `ctrl+q quit`, then where a send goes (§14.6), so a narrow window cuts those rather than `ctrl+q`. The key help lists it every time.

### 14.8 Keys

Every editing key is a binding on the textarea (OpenTUI `keyBindings`, `scratch/keys.ts`), over OpenTUI's defaults. None of ours uses `super`, which Hyprland takes for itself.

| Key | Action |
|---|---|
| `ctrl+s` | Send the selection or the line to ostrakon |
| `ctrl+c` / `ctrl+x` | Copy / cut the selection |
| `ctrl+z` / `ctrl+y` | Undo / redo |
| `ctrl+a` / `ctrl+e` | Start / end of line |
| `alt+a` / `alt+e` | Start / end of the wrapped row |
| `ctrl+←` / `ctrl+→`, `alt+b` / `alt+f` | Word back / forward |
| `ctrl+home` / `ctrl+end`, `alt+<` / `alt+>` | Top / bottom of the page |
| Shift + any move | Extend the selection |
| `Enter` | New line (OpenTUI's default is submit; overridden) |
| `ctrl+q` | Save and quit |
| `ctrl+g` | Show the key help in the page's place; any other key brings the page back (`ctrl+q` still quits) |

- **Selection** with the keys is the text between its two ends, as in an editor (OpenTUI's `selectionOccupancy: boundary`). OpenTUI's default also takes the character under the far end, so a word selected with `ctrl+shift+→` came with the next word's first letter.
- **A mouse drag** takes the cell under the pointer too, as a terminal's selection does: dragging from the `a` to the second `a` of `alpha` selects `alpha`. OpenTUI reads the occupancy when the selection is read, not when it's made, so the page switches to `cell` on a left-button press and back to `boundary` after the next key that reaches the textarea (`ctrl+c` and `ctrl+x` don't). After, so typing over a drag replaces all of it.
- **Which terminals send which keys:** `ctrl+shift+<letter>` and `alt+shift+<letter>` reach the app only through the kitty keyboard protocol, which OpenTUI turns on where the terminal has it (kitty, Ghostty, foot, WezTerm, Alacritty). Elsewhere (tmux, most others) they arrive as `ctrl+<letter>` and an `alt`+arrow, so selecting uses Shift with the arrows, `ctrl+home` and `ctrl+end`.
- **`alt+<` and `alt+>`** arrive without that protocol as ESC then the key, which OpenTUI's parser leaves unnamed; through it, on a US layout, as `alt+shift+,` and `alt+shift+.` with the typed character beside them. The page hands either form to the textarea again as the named keys, so the bindings still decide what they do.
- **Undo** groups steps: one step per word, and a new step after a pause of 1 s or a cursor jump. A paste is one step. OpenTUI's native history can't group steps (it has only `undo()`, `redo()` and `clearHistory()`), so the app keeps its own history:
  - Edits are stored as diffs (offset, removed, inserted, cursor before and after), not page copies, capped at 500 steps.
  - The diffs are fed from `onContentChange`. A change whose text equals the history's current text is ignored, because `setText` reports its own change afterwards. Without that check, every undo cleared the redo stack.
  - `ctrl+z` / `ctrl+y` are handled by the app. OpenTUI's own undo keys (`ctrl+-`, `ctrl+.`, `super+z`) are swallowed by the page, and the textarea's own history is cleared after every edit, so there's only one history and it stays within the cap.
  - Don't feed `onCursorChange` into the history: it fires on every typed character, so each character became its own step.
  - `onContentChange` arrives late: keys that come in one read are all handled before it fires once per key, with the text as it is by then. So the page hands each key and paste to the textarea itself (`handleKeyPress`, `handlePaste`) and reads the text and cursor just before and just after, and again before an undo, a cut or another editor's version. Reading the same text twice changes nothing; the same text with the cursor elsewhere (an arrow, a click) ends the open step.
  - Typing that turns into deleting starts a new step, so a run of backspaces after a word undoes apart from it. A cut and another editor's version (§14.5) are each a step of their own: `ctrl+z` after a reload goes back to the text from before it.
  - A step keeps a copy of its text, not a slice of the page: a slice of a string built by joining keeps the whole page alive, and 500 small steps on a 400 KB page held ~200 MB. A step's diff is the smallest change; the cursor only decides where a change that could sit in several places goes (a doubled letter), so another editor's edit far from the cursor stays small.
  - Code: `scratch/history.ts`.

### 14.9 Look

- Uses the pane's tokens from `plugin/src/ui/look.ts` (colours, glyphs, the shard). The terminal's own background, with no fill.
- Layout: the page fills the window. One status line at the bottom shows the last result (sent, copied, saved, error) or the key hint, and the project a send would go to. Its lines: the hint (`✎ scratch · ctrl+g keys · ctrl+q quit`, dim), `⚠ Couldn't save: <why>` in the terminal's red while saves fail, `Saved.` once one works again, the read-only and reload lines of §14.5, `Changed on disk too. That version is in <copy>.`, the send lines of §14.6, the quit lines of §14.4, and the copy and quit lines of §14.7. `Saved.`, the reload line, `Copied …` and `Cut …` (but for the terminal-only lines of §14.7), `Nothing selected.`, `Nothing to send.` and a send's `Saved…` with no hub message give way to the hint after 3 s; the others stay until the next news.
- The key help takes the page's place rather than drawing over it: a box with no fill shows what's under it, and the page keeps the terminal's own background.
- Soft wrap at word boundaries (`wrapMode: word`). Wrapping is visual only; the file keeps its lines.
- Copy rules from CONTRIBUTING apply: short and literal. For example "Saved to cc.", "Copied 19 characters.", "Read-only: open in another window."

### 14.10 Open questions

- **Marking sent text:** dim it, prefix it, or leave the page alone (v1)?
- **Several pages:** a page switcher, or one page per project?
- **Project picker:** is `@name` enough, or should a key open a picker like the pane's target picker (§4)?
- **OSC 52 through herdr:** does herdr forward it? It doesn't matter on Wayland, where `wl-copy` covers copying. It matters over ssh.

### 14.11 Non-goals (v1)

- Syncing pages (through the hub, the folder adapter or anything else ostrakon runs).
- Rich text, Markdown preview, syntax highlighting.
- Search within the page.
- Triage or listing notes. That's the pane's job, and the phone's.
- Replacing the pane in Claude Code.

### 14.12 Verification

- Unit tests with OpenTUI's test renderer (`@opentui/react/test-utils`): typing, newline on Enter, wrap, undo grouping, selection, send (`jot()` with fake deps), copy (with a fake `wl-copy` that leaves a child holding stdout open, the case that froze the spike), and read-only when locked.
- Save tests (`scratch/keeper.test.ts`, `scratch/lock.test.ts`): autosave timing, a failing save and its retries, reload and the conflict copy on an outside edit, read-only, and stale-lock takeover.
- A real-terminal check, `tools/screens/scratch.sh` (its own tmux server, page folder and `HOME`): open, type, the key help, quit; autosave while open, a second window opening read-only, an outside edit reloading, SIGTERM, SIGHUP, SIGINT and SIGQUIT each saving and restoring the terminal, closing the window saving, undo by word, copy and cut through a fake `wl-copy` that leaves a child holding its stdout, and send: a line filed under the starting folder's project while a hub that never answers is waited out (the page takes keys meanwhile), a selection over two lines as one note, an unknown `@name` refused, and a `ctrl+q` right after a send, with git slowed, waiting for the note and quitting before the hub answers. Then it checks that the terminal is restored (tmux's `alternate_on`, `mouse_any_flag` and `cursor_flag` are `0 0 1`), that the page is saved as typed, and that a second open puts the cursor where it was left. Its signal steps hold autosave off (`OSTRAKON_SCRATCH_AUTOSAVE_OFF=1`, which only this check sets; it stops the polls' saves too) and check the page is still empty 1.2 s after typing, so only the signal's save can write it, however loaded the machine. It prints how long the page took to appear.
- Never touch the user's real clipboard, notes or hub in tests.
