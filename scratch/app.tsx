// The scratch page (SPEC §14): a textarea that fills the window and one status line under it.
// ctrl+q hands the text and cursor to `onQuit`, which saves; ctrl+g shows the keys in the page's place.

import { KeyEvent, type TextareaRenderable, TextAttributes } from '@opentui/core'
import { useKeyboard } from '@opentui/react'
import { useEffect, useRef, useState } from 'react'

import { GLYPH } from '../plugin/src/ui/look.ts'
import { KEY_BINDINGS, KEY_HELP, LEGACY_ALT } from './keys.ts'

export const STATUS = {
  hint: `${GLYPH.capture} scratch · ctrl+g keys · ctrl+q quit`,
  // Shown when the save on quit fails, so the text stays open rather than lost.
  failed: (why: string) => `${GLYPH.problem} Couldn't save: ${why}`,
} as const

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

export type ScratchProps = {
  initial: string
  // An index into the text (UTF-16, as JavaScript strings count).
  cursor: number
  // Saves; a thrown error stays on the status line and the page stays open.
  onQuit: (text: string, cursor: number) => void
}

export function Scratch({ initial, cursor, onQuit }: ScratchProps) {
  const area = useRef<TextareaRenderable>(null)
  const [help, setHelp] = useState(false)
  // Read by the key handler: two keys in one read both arrive before React draws the first's change.
  const helpShown = useRef(false)
  const showHelp = (on: boolean) => {
    helpShown.current = on
    setHelp(on)
  }
  const [status, setStatus] = useState<string>(STATUS.hint)

  // Where the cursor was left, once the text is in.
  useEffect(() => {
    if (area.current) placeCursor(area.current, cursor)
  }, [cursor])

  useKeyboard(key => {
    if (key.ctrl && key.name === 'q') {
      const a = area.current
      if (!a) return
      try {
        onQuit(a.plainText, cursorIndex(a))
      } catch (e) {
        setStatus(STATUS.failed(e instanceof Error ? e.message : String(e)))
      }
      return
    }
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
      <text attributes={TextAttributes.DIM} wrapMode='none'>
        {status}
      </text>
    </box>
  )
}
