// The scratch page (SPEC §14): a textarea that fills the window and one status line under it.
// The page reaches the keeper (keeper.ts) through `onReady` and `onChange`; ctrl+q asks `onQuit` to
// save and quit; ctrl+g shows the keys in the page's place.

import { defaultTextareaKeyBindings, KeyEvent, type PasteEvent, RGBA, type TextareaRenderable, TextAttributes } from '@opentui/core'
import { useKeyboard } from '@opentui/react'
import { useEffect, useRef, useState } from 'react'

import { GLYPH, MS } from '../plugin/src/ui/look.ts'
import type { Editor, KeeperEvent } from './keeper.ts'
import { KEY_BINDINGS, KEY_HELP, LEGACY_ALT } from './keys.ts'

export const STATUS = {
  hint: `${GLYPH.capture} scratch · ctrl+g keys · ctrl+q quit`,
  // Another window holds the page (lock.ts): this one shows it and takes no typing.
  readOnlyHere: 'Read-only: open in another window.',
  readOnlyOn: (host: string) => `Read-only: open on ${host}.`,
  readOnlyNoLock: (why: string) => `Read-only: can't lock the page: ${why}`,
  // A save failed; it's retried every 5 s and the text stays in the window.
  failed: (why: string) => `${GLYPH.problem} Couldn't save: ${why}`,
  // The ask goes first: a long reason (a path) would push it off a narrow status line.
  quitAnyway: (why: string) => `${GLYPH.problem} Not saved. ctrl+q again quits without saving · ${why}`,
  saved: 'Saved.',
  reloaded: 'Reloaded: changed on disk.',
  conflict: (copy: string) => `Changed on disk too. That version is in ${copy}.`,
} as const

type Tone = 'hint' | 'note' | 'problem'
type Status = { text: string; tone: Tone }

// The terminal's own red (palette entry 1), as the pane draws a problem in the theme's error colour.
const PROBLEM = RGBA.fromIndex(1)

const statusOf = (event: KeeperEvent): Status => {
  switch (event.kind) {
    case 'failed':
      return { text: STATUS.failed(event.why), tone: 'problem' }
    case 'saved':
      return { text: STATUS.saved, tone: 'note' }
    case 'reloaded':
      return { text: STATUS.reloaded, tone: 'note' }
    case 'conflict':
      return { text: STATUS.conflict(event.copy), tone: 'note' }
  }
}
// These give way to the hint after a moment; a problem or a conflict copy stays until the next news.
const isPassing = (event: KeeperEvent) => event.kind === 'saved' || event.kind === 'reloaded'

// Keys a read-only page still takes: whatever our bindings, over OpenTUI's defaults, make a move or
// a selection (ctrl+f and ctrl+b are OpenTUI's), and the page keys. Everything else that would
// change the text (typing, Enter, deleting, undo) is dropped before the textarea sees it.
const BINDINGS = [...KEY_BINDINGS, ...defaultTextareaKeyBindings]
const EDITS = new Set(['backspace', 'delete', 'newline', 'submit', 'undo', 'redo'])
const isEdit = (action: string) => EDITS.has(action) || action.startsWith('delete-')
const isMove = (key: KeyEvent) => {
  if (key.name === 'pageup' || key.name === 'pagedown') return true
  const bound = BINDINGS.find(b => b.name === key.name && !!b.ctrl === key.ctrl && !!b.meta === key.meta && !!b.shift === key.shift)
  return bound !== undefined && !isEdit(bound.action)
}

// The key help's key column: the widest key in KEY_HELP, and a gap.
const KEY_COLUMN = Math.max(...KEY_HELP.map(([key]) => key.length)) + 2

// alt+< or alt+> as the terminal sent it, when no binding could match it as is: ESC then the key
// (LEGACY_ALT), or, through the kitty protocol, the unshifted key with shift (`,` for `<` on a US
// layout) and the typed character in `sequence`.
const altKey = (key: KeyEvent) => {
  if (key.name === '') return LEGACY_ALT[key.raw]
  if (key.meta && key.name !== key.sequence && (key.sequence === '<' || key.sequence === '>')) return key.sequence
  return undefined
}

const graphemes = new Intl.Segmenter()

// OpenTUI's cursorOffset counts screen cells (a wide character is two, a tab its width), which
// depend on the terminal; the page keeps the cursor as an index into its text instead.
export const cursorIndex = (a: TextareaRenderable) => a.getTextRange(0, a.cursorOffset).length

// Puts the cursor at a text index: its line, then one move per character before it on that line.
export const placeCursor = (a: TextareaRenderable, index: number) => {
  const text = a.plainText
  const at = Math.max(0, Math.min(index, text.length))
  const before = text.slice(0, at)
  const row = before.split('\n').length - 1
  a.gotoLine(row)
  for (const _ of graphemes.segment(before.slice(before.lastIndexOf('\n') + 1))) a.moveCursorRight()
}

// Where the cursor goes when another editor's version replaces the text: the same line and column
// where that line still exists (the column cut to the line's length), else the end of the page.
export const keepLine = (old: string, at: number, text: string) => {
  const before = old.slice(0, at)
  const row = before.split('\n').length - 1
  const column = before.length - (before.lastIndexOf('\n') + 1)
  const lines = text.split('\n')
  if (row >= lines.length) return text.length
  const start = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0)
  return start + Math.min(column, lines[row]?.length ?? 0)
}

export type ScratchProps = {
  initial: string
  // An index into the text (UTF-16, as JavaScript strings count).
  cursor: number
  // Why the page is read-only (STATUS.readOnly*), when another window holds it.
  readOnly?: string
  // The page, once the textarea is there, and where the keeper's news goes.
  onReady?: (editor: Editor, show: (event: KeeperEvent) => void) => void
  // The text changed.
  onChange?: () => void
  // Saves and quits, or returns why it couldn't, and the page stays open. `force` quits without
  // saving: a second ctrl+q after a failed save.
  onQuit: (force: boolean) => string | undefined
}

export function Scratch({ initial, cursor, readOnly, onReady, onChange, onQuit }: ScratchProps) {
  const area = useRef<TextareaRenderable>(null)
  const [help, setHelp] = useState(false)
  // Read by the key handler: two keys in one read both arrive before React draws the first's change.
  const helpShown = useRef(false)
  const showHelp = (on: boolean) => {
    helpShown.current = on
    setHelp(on)
  }
  const resting: Status = readOnly ? { text: readOnly, tone: 'note' } : { text: STATUS.hint, tone: 'hint' }
  const [status, setStatus] = useState<Status>(resting)
  // A ctrl+q that couldn't save arms the next one to quit without saving; any other key disarms it.
  const quitArmed = useRef(false)
  const passing = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Where the cursor was left, once the text is in.
  useEffect(() => {
    if (area.current) placeCursor(area.current, cursor)
  }, [cursor])

  // Hands the page to the keeper once, when the textarea is there.
  useEffect(() => {
    const a = area.current
    if (!a || !onReady) return
    onReady(
      {
        text: () => a.plainText,
        cursor: () => cursorIndex(a),
        replace: text => {
          const at = keepLine(a.plainText, cursorIndex(a), text)
          a.setText(text)
          placeCursor(a, at)
        },
      },
      event => {
        // News replaces the ask on the status line, so the ask's ctrl+q no longer quits unsaved.
        quitArmed.current = false
        clearTimeout(passing.current)
        setStatus(statusOf(event))
        if (isPassing(event)) passing.current = setTimeout(() => setStatus(resting), MS.saved)
      },
    )
    return () => clearTimeout(passing.current)
  }, [])

  useKeyboard(key => {
    if (key.ctrl && key.name === 'q') {
      // A held ctrl+q repeats: only a fresh press may answer the ask.
      if (key.repeated) return
      const why = onQuit(quitArmed.current)
      if (why !== undefined) {
        quitArmed.current = true
        clearTimeout(passing.current)
        setStatus({ text: STATUS.quitAnyway(why), tone: 'problem' })
      }
      return
    }
    quitArmed.current = false
    // The help closes on any key, which then goes no further; ctrl+g opens it.
    if (helpShown.current || (key.ctrl && key.name === 'g')) {
      key.stopPropagation()
      return showHelp(!helpShown.current)
    }
    const alt = altKey(key)
    if (alt) {
      key.stopPropagation()
      area.current?.handleKeyPress(new KeyEvent({ ...key, name: alt, meta: true, shift: false }))
    }
  })

  return (
    <box style={{ flexDirection: 'column', width: '100%', height: '100%' }}>
      <textarea
        ref={area}
        focused={!help}
        // Hidden, not unmounted, while the help shows: the text and cursor stay as they were.
        visible={!help}
        initialValue={initial}
        wrapMode='word'
        // A selection is the text between its two ends, as in an editor; OpenTUI's default also
        // takes the character under the far end, as a terminal's mouse selection does.
        selectionOccupancy='boundary'
        keyBindings={KEY_BINDINGS}
        onContentChange={() => onChange?.()}
        onKeyDown={(key: KeyEvent) => {
          if (readOnly && !isMove(key)) key.preventDefault()
        }}
        onPaste={(event: PasteEvent) => {
          if (readOnly) event.preventDefault()
        }}
        // Its height is the window's, not its text's: a long page would push the status line off.
        style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0 }}
      />
      {help && (
        // In the page's place rather than over it: the terminal's own background shows through
        // a box with no fill, so the page would show through the help. A short window cuts the
        // help, never the status line.
        <box style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0, overflow: 'hidden' }}>
          <box
            title='keys'
            bottomTitle='any key closes this'
            border
            style={{ flexDirection: 'column', alignSelf: 'flex-start', paddingLeft: 1, paddingRight: 1 }}
          >
            {KEY_HELP.map(([key, what]) => (
              <text key={key}>
                <span attributes={TextAttributes.BOLD}>{key.padEnd(KEY_COLUMN)}</span>
                {what}
              </text>
            ))}
          </box>
        </box>
      )}
      <text attributes={status.tone === 'hint' ? TextAttributes.DIM : TextAttributes.NONE} fg={status.tone === 'problem' ? PROBLEM : undefined} wrapMode='none'>
        {status.text}
      </text>
    </box>
  )
}
