// The scratch page's keys (SPEC §14.8), as the textarea's bindings over OpenTUI's defaults. None
// uses super, which Hyprland takes for itself. alt reaches OpenTUI as `meta`.

import { defaultTextareaKeyBindings, type KeyBinding } from '@opentui/core'

export const KEY_BINDINGS: KeyBinding[] = [
  // A new line, never submit.
  { name: 'return', action: 'newline' },
  { name: 'kpenter', action: 'newline' },
  // Start and end of the line, and of the wrapped row.
  { name: 'a', ctrl: true, action: 'line-home' },
  { name: 'e', ctrl: true, action: 'line-end' },
  { name: 'a', ctrl: true, shift: true, action: 'select-line-home' },
  { name: 'e', ctrl: true, shift: true, action: 'select-line-end' },
  { name: 'a', meta: true, action: 'visual-line-home' },
  { name: 'e', meta: true, action: 'visual-line-end' },
  { name: 'a', meta: true, shift: true, action: 'select-visual-line-home' },
  { name: 'e', meta: true, shift: true, action: 'select-visual-line-end' },
  // By word.
  { name: 'left', ctrl: true, action: 'word-backward' },
  { name: 'right', ctrl: true, action: 'word-forward' },
  { name: 'left', ctrl: true, shift: true, action: 'select-word-backward' },
  { name: 'right', ctrl: true, shift: true, action: 'select-word-forward' },
  { name: 'b', meta: true, action: 'word-backward' },
  { name: 'f', meta: true, action: 'word-forward' },
  { name: 'b', meta: true, shift: true, action: 'select-word-backward' },
  { name: 'f', meta: true, shift: true, action: 'select-word-forward' },
  // Top and bottom of the page. `alt+<` and `alt+>` are shifted keys on most layouts, so they
  // match with shift too; they have no selecting form (ctrl+shift+home / end select).
  { name: 'home', ctrl: true, action: 'buffer-home' },
  { name: 'end', ctrl: true, action: 'buffer-end' },
  { name: 'home', ctrl: true, shift: true, action: 'select-buffer-home' },
  { name: 'end', ctrl: true, shift: true, action: 'select-buffer-end' },
  { name: '<', meta: true, action: 'buffer-home' },
  { name: '>', meta: true, action: 'buffer-end' },
  { name: '<', meta: true, shift: true, action: 'buffer-home' },
  { name: '>', meta: true, shift: true, action: 'buffer-end' },
]

// alt+< and alt+> as most terminals send them without the kitty keyboard protocol (ESC, then the
// key): OpenTUI's parser leaves these unnamed, so no binding can match them. The page hands them to
// the textarea again as the named keys above (app.tsx altKey), so the bindings still decide what
// they do.
export const LEGACY_ALT: Record<string, string> = { '\x1b<': '<', '\x1b>': '>' }

// OpenTUI's own undo and redo keys (ctrl+-, ctrl+., super+z): the page keeps its own history
// (history.ts) on ctrl+z and ctrl+y, and drops these, so two histories never disagree.
export const NATIVE_UNDO = defaultTextareaKeyBindings.filter(b => b.action === 'undo' || b.action === 'redo')

// The key help (ctrl+g), in the order a person reaches for them.
export const KEY_HELP: [string, string][] = [
  ['ctrl+q', 'save and quit'],
  ['ctrl+g', 'these keys'],
  ['ctrl+z / ctrl+y', 'undo / redo'],
  ['ctrl+c / ctrl+x', 'copy / cut'],
  ['ctrl+s', 'send as a note'],
  ['ctrl+a / ctrl+e', 'start / end of line'],
  ['alt+a / alt+e', 'start / end of row'],
  ['ctrl+← / ctrl+→', 'word back / forward'],
  ['alt+b / alt+f', 'word back / forward'],
  ['ctrl+home / end', 'top / bottom'],
  ['alt+< / alt+>', 'top / bottom'],
  ['shift + a move', 'select'],
  ['shift + drag', 'select for the terminal'],
]
