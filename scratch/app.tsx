// The scratch page (SPEC §14): a textarea that fills the window and one status line under it.
// The page reaches the keeper (keeper.ts) through `onReady` and `onChange`; ctrl+q asks `onQuit` to
// save and quit; ctrl+g shows the keys in the page's place; ctrl+s sends the selection or the line
// (send.ts). Undo (history.ts) and copy (clipboard.ts) are the page's own: OpenTUI's textarea can't group undo steps, and the terminal
// never sees a selection while the page has the mouse.

import {
  defaultTextareaKeyBindings,
  type KeyBinding,
  KeyEvent,
  type MouseEvent,
  type PasteEvent,
  RGBA,
  type TextareaRenderable,
  TextAttributes,
} from '@opentui/core'
import { useKeyboard } from '@opentui/react'
import { useEffect, useRef, useState } from 'react'

import { GLYPH, MS } from '../plugin/src/ui/look.ts'
import type { Copy } from './clipboard.ts'
import { createHistory, type Restore } from './history.ts'
import type { Editor, KeeperEvent } from './keeper.ts'
import type { Holder } from './lock.ts'
import { KEY_BINDINGS, KEY_HELP, LEGACY_ALT, NATIVE_UNDO } from './keys.ts'
import { NOTHING, type SendResult, textToSend } from './send.ts'

export const STATUS = {
  hint: `${GLYPH.capture} scratch · ctrl+g keys · ctrl+q quit`,
  // The first run's hint: the page has the mouse, and Shift+drag hands it back to the terminal.
  // Last, so a narrow window cuts it rather than ctrl+q.
  hintFirst: `${GLYPH.capture} scratch · ctrl+g keys · ctrl+q quit · shift+drag selects for the terminal`,
  // Another window holds the page (lock.ts): this one shows it and takes no typing.
  readOnlyHere: 'Read-only: open in another window.',
  readOnlyOn: (host: string) => `Read-only: open on ${host}.`,
  // Its owner can't be confirmed alive (another host's, or `ps` can't say): it may be a crashed
  // window's, which nothing here will ever clear, so the line names the lock to remove.
  readOnlyHereOrLeft: (lock: string) => `Read-only: open in another window? If not, remove ${lock}`,
  readOnlyOnOrLeft: (host: string, lock: string) => `Read-only: open on ${host}? If not, remove ${lock}`,
  readOnlyNoLock: (why: string) => `Read-only: can't lock the page: ${why}`,
  // A save failed; it's retried every 5 s and the text stays in the window.
  failed: (why: string) => `${GLYPH.problem} Couldn't save: ${why}`,
  // The ask goes first: a long reason (a path) would push it off a narrow status line.
  quitAnyway: (why: string) => `${GLYPH.problem} Not saved. ctrl+q again quits without saving · ${why}`,
  saved: 'Saved.',
  reloaded: 'Reloaded: changed on disk.',
  conflict: (copy: string) => `Changed on disk too. That version is in ${copy}.`,
  copied: (n: number) => `Copied ${characters(n)}.`,
  cut: (n: number) => `Cut ${characters(n)}.`,
  nothingSelected: 'Nothing selected.',
  copyFailed: (why: string) => `${GLYPH.problem} Couldn't copy: ${why}`,
  // A cut takes the text out at once; if the copy then fails, it's one ctrl+z away.
  cutFailed: (why: string) => `${GLYPH.problem} Not copied. ctrl+z puts the text back · ${why}`,
  // Where ctrl+s sends, after the hint: the starting folder's project, when the notes know it.
  sendTo: (project: string | undefined) => (project === undefined ? ' · ctrl+s send' : ` · ctrl+s send to ${project}`),
  sending: 'sending…',
  nothingToSend: 'Nothing to send.',
  // `Saved.` or `Saved to cc.`, and what the hub said when it didn't take the note.
  sent: (saved: string, hub?: string) => (hub ? `${saved} ${hub}` : saved),
  notSent: (why: string) => `${GLYPH.problem} Not sent: ${why}`,
} as const

// The read-only line for a page another window holds, with the lock's path under `home` as `~/…`.
export const readOnlyStatus = (holder: Holder, home: string) => {
  if (holder.lock === undefined) return holder.isHere ? STATUS.readOnlyHere : STATUS.readOnlyOn(holder.host)
  const lock = home !== '' && holder.lock.startsWith(`${home}/`) ? `~${holder.lock.slice(home.length)}` : holder.lock
  return holder.isHere ? STATUS.readOnlyHereOrLeft(lock) : STATUS.readOnlyOnOrLeft(holder.host, lock)
}

// Longer than a key repeat's first delay (about 250 to 600 ms), so a held ctrl+s sends once.
export const SEND_REPEAT_MS = 700

function characters(n: number) {
  return n === 1 ? '1 character' : `${n} characters`
}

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
const isKey = (b: KeyBinding, key: KeyEvent) =>
  b.name === key.name && !!b.ctrl === key.ctrl && !!b.meta === key.meta && !!b.shift === key.shift && !!b.super === !!key.super
const isMove = (key: KeyEvent) => {
  if (key.name === 'pageup' || key.name === 'pagedown') return true
  const bound = BINDINGS.find(b => isKey(b, key))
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
const count = (text: string) => [...graphemes.segment(text)].length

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
  // No page was opened here before: the hint mentions Shift+drag.
  firstRun?: boolean
  // Puts text on the clipboard (clipboard.ts); undefined when it did, else why not.
  copy: Copy
  // Sends text to ostrakon as a note (send.ts); the status line shows the result.
  send?: (text: string) => Promise<SendResult>
  // The project a send without @name goes to, as its label; undefined for none.
  sendTo?: string
  // The clock (the undo history, a held ctrl+s), for tests.
  now?: () => number
  // The page, once the textarea is there, and where the keeper's news goes.
  onReady?: (editor: Editor, show: (event: KeeperEvent) => void) => void
  // The text changed.
  onChange?: () => void
  // Saves and quits, or returns why it couldn't, and the page stays open. `force` quits without
  // saving: a second ctrl+q after a failed save.
  onQuit: (force: boolean) => string | undefined
}

export function Scratch({ initial, cursor, readOnly, firstRun, copy, send, sendTo, now, onReady, onChange, onQuit }: ScratchProps) {
  const area = useRef<TextareaRenderable>(null)
  const [history] = useState(() => createHistory(initial, cursor, now))
  // Hands the text and cursor as they are now to the history. The textarea reports changes late,
  // several keys' worth at once, so the page hands each key and paste to the textarea itself and
  // reads the text before and after it, and before anything else that changes the text. Reading
  // it again changes nothing.
  const record = (alone = false) => {
    const a = area.current
    if (a) history.change(a.plainText, cursorIndex(a), alone)
  }
  // OpenTUI keeps a history of its own for every edit, which nothing here reads: drop it.
  const forgetNative = () => area.current?.editBuffer.clearHistory()
  // Only the latest copy's, and the latest send's, result reaches the status line.
  const copies = useRef(0)
  const sends = useRef(0)
  // The last ctrl+s's text and time: without the kitty protocol a held key has no repeat flag, so
  // the same text again within SEND_REPEAT_MS of the last press is that key held, not a new send.
  const lastSend = useRef<{ text: string; at: number }>(undefined)
  const [help, setHelp] = useState(false)
  // Read by the key handler: two keys in one read both arrive before React draws the first's change.
  const helpShown = useRef(false)
  const showHelp = (on: boolean) => {
    helpShown.current = on
    setHelp(on)
  }
  // The hint, worked out at each draw: sendTo arrives after the page is up (run.tsx asks git).
  const resting: Status = readOnly
    ? { text: readOnly, tone: 'note' }
    : { text: (firstRun ? STATUS.hintFirst : STATUS.hint) + (send ? STATUS.sendTo(sendTo) : ''), tone: 'hint' }
  // News on the status line; none shows the hint.
  const [news, setStatus] = useState<Status | undefined>(undefined)
  const status = news ?? resting
  // A ctrl+q that couldn't save arms the next one to quit without saving; any other key disarms it.
  const quitArmed = useRef(false)
  const quitAskedAt = useRef(0)
  const passing = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Shows news on the status line; a passing one gives way to the hint after a moment.
  const say = (next: Status, passes: boolean) => {
    clearTimeout(passing.current)
    setStatus(next)
    if (passes) passing.current = setTimeout(() => setStatus(undefined), MS.saved)
  }

  // Puts back what an undo or redo gave. setText reports the change, which reaches the keeper.
  const restore = (r: Restore | undefined) => {
    const a = area.current
    if (!a || !r) return
    a.setText(r.text)
    placeCursor(a, r.cursor)
  }

  // ctrl+c and ctrl+x. A cut takes the text out at once, as one undo step, and says so once the
  // copy is done. A read-only page copies on ctrl+x too, and keeps the text.
  const copySelection = (cut: boolean) => {
    const a = area.current
    const text = a?.hasSelection() ? a.getSelectedText() : ''
    if (!a || text === '') return say({ text: STATUS.nothingSelected, tone: 'note' }, true)
    const cutting = cut && !readOnly
    if (cutting) {
      record()
      a.deleteSelection()
      forgetNative()
      record(true)
    }
    const cutAt = history.version
    const nth = ++copies.current
    void copy(text).then(why => {
      if (nth !== copies.current) return
      // News replaces the quit ask, as the keeper's does, so ctrl+q no longer quits unsaved.
      quitArmed.current = false
      if (why === undefined) say({ text: cutting ? STATUS.cut(count(text)) : STATUS.copied(count(text)), tone: 'note' }, true)
      // ctrl+z puts the cut back only while nothing has come after it.
      else say({ text: cutting && history.version === cutAt ? STATUS.cutFailed(why) : STATUS.copyFailed(why), tone: 'problem' }, false)
    })
  }

  // ctrl+s: the selection, else the cursor's line, as a note. The page isn't changed. Sends run
  // async, so the page never waits on the disk or the hub.
  const sendText = () => {
    const a = area.current
    if (!a || !send) return
    const text = textToSend(a.plainText, cursorIndex(a), a.hasSelection() ? a.getSelectedText() : '')
    const at = (now ?? Date.now)()
    const held = lastSend.current?.text === text && at - lastSend.current.at < SEND_REPEAT_MS
    lastSend.current = { text, at }
    if (held) return
    const nth = ++sends.current
    const answer = (result: SendResult) => {
      if (nth !== sends.current) return
      quitArmed.current = false
      if (result.kind === 'saved') say({ text: STATUS.sent(result.saved, result.hub), tone: 'note' }, result.hub === undefined)
      else if (result.why === NOTHING) say({ text: STATUS.nothingToSend, tone: 'note' }, true)
      else say({ text: STATUS.notSent(result.why), tone: 'problem' }, false)
    }
    if (text.trim() === '') return answer({ kind: 'refused', why: NOTHING })
    say({ text: STATUS.sending, tone: 'note' }, false)
    send(text).then(answer, (e: unknown) => answer({ kind: 'refused', why: e instanceof Error ? e.message : String(e) }))
  }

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
          record()
          const at = keepLine(a.plainText, cursorIndex(a), text)
          a.setText(text)
          placeCursor(a, at)
          // Another editor's version is a step of its own: ctrl+z goes back to ours.
          history.change(text, at, true)
        },
      },
      event => {
        // News replaces the ask on the status line, so the ask's ctrl+q no longer quits unsaved.
        quitArmed.current = false
        say(statusOf(event), isPassing(event))
      },
    )
    return () => clearTimeout(passing.current)
  }, [])

  useKeyboard(key => {
    if (key.ctrl && key.name === 'q') {
      // A held ctrl+q repeats: only a fresh press may answer the ask. Without the kitty protocol a
      // held key has no repeat flag, so a press this soon after the ask counts as the same one held.
      if (key.repeated) return
      const at = (now ?? Date.now)()
      if (quitArmed.current && at - quitAskedAt.current < SEND_REPEAT_MS) return
      const why = onQuit(quitArmed.current)
      if (why !== undefined) {
        quitArmed.current = true
        quitAskedAt.current = at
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
    if (key.ctrl && !key.meta && !key.shift && key.name === 's') {
      key.stopPropagation()
      // A held ctrl+s repeats: one press, one note.
      if (!key.repeated) sendText()
      return
    }
    // OpenTUI's own undo keys do nothing: the page's history is the only one.
    if (NATIVE_UNDO.some(b => isKey(b, key))) return key.stopPropagation()
    if (key.ctrl && !key.meta && !key.shift && ['z', 'y', 'c', 'x'].includes(key.name)) {
      key.stopPropagation()
      if (key.name === 'c' || key.name === 'x') return copySelection(key.name === 'x')
      if (readOnly) return
      // The typing not yet read is part of what ctrl+z takes back.
      record()
      restore(key.name === 'z' ? history.undo() : history.redo())
      return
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
        // A selection made with the keys is the text between its two ends, as in an editor. One
        // made with the mouse takes the cell under the pointer too, as a terminal's does: OpenTUI
        // reads the occupancy when the selection is read, so it stays `cell` from a mouse press
        // until the next key that reaches the textarea.
        selectionOccupancy='boundary'
        onMouseDown={(event: MouseEvent) => {
          // Only the left button selects.
          if (area.current && event.button === 0) area.current.selectionOccupancy = 'cell'
        }}
        keyBindings={KEY_BINDINGS}
        onContentChange={() => {
          record()
          onChange?.()
        }}
        onKeyDown={(key: KeyEvent) => {
          const a = area.current
          key.preventDefault()
          if (!a || (readOnly && !isMove(key))) return
          record()
          a.handleKeyPress(key)
          forgetNative()
          record()
          // After the key, so typing over a mouse selection replaces all of it.
          a.selectionOccupancy = 'boundary'
        }}
        onPaste={(event: PasteEvent) => {
          const a = area.current
          event.preventDefault()
          if (!a || readOnly) return
          // A paste is a step of its own: the typing before it closes first.
          record()
          a.handlePaste(event)
          forgetNative()
          record(true)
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
            // Its full height, cut at the bottom by the box around it: a box that shrank would
            // squeeze rows out of the middle of the list.
            style={{ flexDirection: 'column', alignSelf: 'flex-start', flexShrink: 0, paddingLeft: 1, paddingRight: 1 }}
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
