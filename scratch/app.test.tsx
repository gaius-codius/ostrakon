// The scratch page in OpenTUI's test renderer: typing, Enter, the moves, selection, the key help
// ctrl+q, undo, copy and cut, and send (SPEC §14.6, §14.7, §14.8).
import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RGBA, type TextareaRenderable } from '@opentui/core'
import { testRender } from '@opentui/react/test-utils'

import { keepLine, QUIT_SEND_WAIT_MS, QUIT_WAIT_MS, readOnlyStatus, SEND_REPEAT_MS, Scratch, STATUS } from './app.tsx'
import { type Copied, type Copy, createCopy, TERMINAL_ONLY } from './clipboard.ts'
import { cleanUp, fakeTool, hanging, leftBehind, lingering, pids } from './fake-tools.ts'
import { PAUSE_MS } from './history.ts'
import { KEY_HELP } from './keys.ts'
import type { SendResult } from './send.ts'
import type { Editor, KeeperEvent } from './keeper.ts'

type Setup = Awaited<ReturnType<typeof testRender>>
let setup: Setup | undefined
afterEach(async () => {
  await setup?.dispose()
  setup = undefined
  cleanUp()
})

type Open = {
  cursor?: number
  width?: number
  height?: number
  kitty?: boolean
  readOnly?: string
  firstRun?: boolean
  // Puts text on the clipboard; by default it notes what it was given and says it worked.
  copy?: Copy
  send?: (text: string, written: () => void) => Promise<SendResult>
  sendTo?: string
  now?: () => number
  // What ctrl+q does with the page; returns why it couldn't save, or undefined.
  onQuit?: (page: Editor, force: boolean) => string | undefined
}
const open = async (
  initial = '',
  { cursor = 0, width = 40, height = 10, kitty = false, readOnly, firstRun, copy, send, sendTo, now, onQuit = () => undefined }: Open = {},
) => {
  const ready: { page?: Editor; show?: (event: KeeperEvent) => void; changes: number; copied: string[] } = { changes: 0, copied: [] }
  setup = await testRender(
    <Scratch
      initial={initial}
      cursor={cursor}
      readOnly={readOnly}
      firstRun={firstRun}
      send={send}
      sendTo={sendTo}
      now={now}
      copy={
        copy ??
        (async text => {
          ready.copied.push(text)
          return undefined
        })
      }
      onReady={(page, show) => {
        ready.page = page
        ready.show = show
      }}
      onChange={() => {
        ready.changes += 1
      }}
      onQuit={force => (ready.page ? onQuit(ready.page, force) : 'not ready')}
    />,
    {
      width,
      height,
      kittyKeyboard: kitty,
      // As run.tsx sets it up: ctrl+c is the page's copy, and the mouse selects.
      exitOnCtrlC: false,
      useMouse: true,
    },
  )
  // testRender turns React's act() checks on; keys arrive outside act(), so each would warn.
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  const t = setup
  return { t, keys: t.mockInput, area: () => findArea(t), ready }
}

// The one textarea on the page.
const findArea = (t: Setup): TextareaRenderable => {
  const walk = (node: { getChildren(): unknown[] }): TextareaRenderable | undefined => {
    for (const child of node.getChildren() as { getChildren(): unknown[]; constructor: { name: string } }[]) {
      if (child.constructor.name === 'TextareaRenderable') return child as unknown as TextareaRenderable
      const found = walk(child)
      if (found) return found
    }
    return undefined
  }
  const area = walk(t.renderer.root)
  if (!area) throw new Error('no textarea')
  return area
}

const settle = async (t: Setup) => {
  await Bun.sleep(5)
  await t.renderOnce()
}

test('typing and Enter write the page; Enter is a new line, never submit', async () => {
  const { t, keys, area } = await open()
  await keys.typeText('call the plumber')
  keys.pressEnter()
  await keys.typeText('second line')
  await settle(t)
  expect(area().plainText).toBe('call the plumber\nsecond line')
})

test('opens with the text and the cursor where it was left', async () => {
  const { t, keys, area } = await open('one\ntwo three', { cursor: 6 })
  await keys.typeText('X')
  await settle(t)
  expect(area().plainText).toBe('one\ntwXo three')
})

test('the cursor is a place in the text, not in screen cells: wide characters and tabs come back where they were', async () => {
  for (const [text, at] of [
    ['日本語です\nok', 3],
    ['a\tb\tc\td', 5],
    ['👋🏽 hi', 4],
  ] as [string, number][]) {
    const saved: [string, number][] = []
    const { t, keys } = await open(text, { cursor: at, onQuit: page => void saved.push([page.text(), page.cursor()]) })
    await keys.typeText('|')
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(saved).toEqual([[`${text.slice(0, at)}|${text.slice(at)}`, at + 1]])
    await setup?.dispose()
    setup = undefined
  }
})

test('the page fills the window, with the status line at the bottom', async () => {
  const { t } = await open('hello')
  const rows = t.captureCharFrame().split('\n')
  expect(rows[0]).toStartWith('hello')
  expect(rows[9]).toStartWith(STATUS.hint)
})

test('a page taller than the window keeps the status line at the bottom', async () => {
  const page = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
  const { t } = await open(page)
  const rows = t.captureCharFrame().split('\n')
  expect(rows[0]).toStartWith('line 0')
  expect(rows[9]).toStartWith(STATUS.hint)
})

test('wrap is visual only: a long line wraps on screen and stays one line', async () => {
  const long = 'the quick brown fox jumps over the lazy dog and keeps on running'
  const { t, area } = await open(long)
  const frame = t.captureCharFrame()
  expect(frame).toContain('running')
  expect(frame.split('\n')[0]?.trimEnd().length).toBeLessThanOrEqual(40)
  expect(area().plainText.split('\n')).toHaveLength(1)
})

test('ctrl+a and ctrl+e go to the start and end of the line', async () => {
  const { t, keys, area } = await open('first\nsecond line\nthird', { cursor: 9 })
  keys.pressKey('a', { ctrl: true })
  await keys.typeText('<')
  keys.pressKey('e', { ctrl: true })
  await keys.typeText('>')
  await settle(t)
  expect(area().plainText).toBe('first\n<second line>\nthird')
})

test('alt+a and alt+e go to the start and end of the wrapped row', async () => {
  // 40 columns: the line wraps after "lazy " onto a second row.
  const line = 'the quick brown fox jumps over the lazy dog and keeps on running'
  const { t, keys, area } = await open(line, { cursor: line.length })
  keys.pressKey('a', { meta: true })
  await keys.typeText('|')
  await settle(t)
  const at = area().plainText.indexOf('|')
  // Not the line's start: the second row's.
  expect(at).toBeGreaterThan(0)
  expect(line.slice(0, at)).toEndWith(' ')
  keys.pressKey('e', { meta: true })
  await keys.typeText('$')
  await settle(t)
  expect(area().plainText).toEndWith('running$')
})

test('ctrl+arrows and alt+b / alt+f move by word', async () => {
  // OpenTUI's word moves stop at the start of a word, going either way.
  const { t, keys, area } = await open('alpha beta gamma', { cursor: 16 })
  const at = async (press: () => void) => {
    press()
    await settle(t)
    return area().cursorOffset
  }
  expect(await at(() => keys.pressArrow('left', { ctrl: true }))).toBe(11)
  expect(await at(() => keys.pressKey('b', { meta: true }))).toBe(6)
  expect(await at(() => keys.pressArrow('left', { ctrl: true }))).toBe(0)
  expect(await at(() => keys.pressArrow('right', { ctrl: true }))).toBe(6)
  expect(await at(() => keys.pressKey('f', { meta: true }))).toBe(11)
})

for (const kitty of [false, true]) {
  test(`ctrl+home / ctrl+end and alt+< / alt+> go to the top and bottom (${kitty ? 'kitty keys' : 'legacy keys'})`, async () => {
    const { t, keys, area } = await open('top\nmiddle\nbottom', { cursor: 5, kitty })
    keys.pressKey('HOME', { ctrl: true })
    await keys.typeText('a')
    keys.pressKey('END', { ctrl: true })
    await keys.typeText('b')
    keys.pressKey('<', { meta: true })
    await keys.typeText('c')
    keys.pressKey('>', { meta: true })
    await keys.typeText('d')
    // Typed on a layout where < and > are shifted.
    keys.pressKey('<', { meta: true, shift: true })
    await keys.typeText('e')
    keys.pressKey('>', { meta: true, shift: true })
    await keys.typeText('f')
    await settle(t)
    expect(area().plainText).toBe('ecatop\nmiddle\nbottombdf')
  })
}

// ctrl+shift+letter and alt+shift+letter reach an app only through the kitty keyboard protocol,
// which OpenTUI turns on where the terminal has it; in the legacy encoding they can't be told from
// ctrl+letter and an alt+arrow. The arrows, home and end select in both.
const SELECTS: [string, (keys: Setup['mockInput']) => void, number, string, 'both' | 'kitty'][] = [
  ['shift+←', k => k.pressArrow('left', { shift: true }), 16, 'a', 'both'],
  ['shift+→', k => k.pressArrow('right', { shift: true }), 0, 'a', 'both'],
  ['shift+↓', k => k.pressArrow('down', { shift: true }), 0, 'alpha beta gamma\n', 'both'],
  ['ctrl+shift+←', k => k.pressArrow('left', { ctrl: true, shift: true }), 16, 'gamma', 'both'],
  ['ctrl+shift+→', k => k.pressArrow('right', { ctrl: true, shift: true }), 0, 'alpha ', 'both'],
  ['ctrl+shift+home', k => k.pressKey('HOME', { ctrl: true, shift: true }), 5, 'alpha', 'both'],
  ['ctrl+shift+end', k => k.pressKey('END', { ctrl: true, shift: true }), 24, 'line', 'both'],
  ['alt+shift+b', k => k.pressKey('b', { meta: true, shift: true }), 16, 'gamma', 'kitty'],
  ['alt+shift+f', k => k.pressKey('f', { meta: true, shift: true }), 0, 'alpha ', 'kitty'],
  ['ctrl+shift+a', k => k.pressKey('a', { ctrl: true, shift: true }), 10, 'alpha beta', 'kitty'],
  ['ctrl+shift+e', k => k.pressKey('e', { ctrl: true, shift: true }), 6, 'beta gamma', 'kitty'],
  ['alt+shift+a', k => k.pressKey('a', { meta: true, shift: true }), 10, 'alpha beta', 'kitty'],
  ['alt+shift+e', k => k.pressKey('e', { meta: true, shift: true }), 6, 'beta gamma', 'kitty'],
]

for (const kitty of [false, true]) {
  test(`shift extends the selection with every move, and selects only what it passed over (${kitty ? 'kitty keys' : 'legacy keys'})`, async () => {
    for (const [name, press, cursor, selected, where] of SELECTS) {
      if (where === 'kitty' && !kitty) continue
      const { t, keys, area } = await open('alpha beta gamma\nsecond line', { cursor, kitty })
      press(keys)
      await settle(t)
      expect({ name, selected: area().getSelectedText() }).toEqual({ name, selected })
      // A second press of the move extends the same selection.
      if (name === 'shift+←') {
        press(keys)
        await settle(t)
        expect(area().getSelectedText()).toBe('ma')
      }
      await setup?.dispose()
      setup = undefined
    }
  })
}

test("ctrl+g shows the key help in the page's place, and any key brings the page back without typing", async () => {
  const { t, keys, area } = await open('page')
  keys.pressKey('g', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame()).toContain('save and quit')
  keys.pressKey('x')
  await settle(t)
  expect(t.captureCharFrame()).not.toContain('save and quit')
  expect(t.captureCharFrame()).toStartWith('page')
  expect(area().plainText).toBe('page')
})

test('alt+< and alt+> as kitty sends them on a US layout (shift+comma, shift+period) reach the top and bottom', async () => {
  const { t, keys, area } = await open('first\nlast', { cursor: 5, kitty: true })
  t.renderer.stdin.emit('data', Buffer.from('\x1b[46:62;4u'))
  await keys.typeText('Y')
  t.renderer.stdin.emit('data', Buffer.from('\x1b[44:60;4u'))
  await keys.typeText('X')
  await settle(t)
  expect(area().plainText).toBe('Xfirst\nlastY')
})

test('a key that arrives with ctrl+g in one read closes the help and types nothing', async () => {
  const { t, area } = await open('hello', { cursor: 5 })
  t.renderer.stdin.emit('data', Buffer.from('\x07x'))
  await settle(t)
  expect(t.captureCharFrame()).not.toContain('save and quit')
  expect(area().plainText).toBe('hello')
})

test('in a short window the help is cut, and the status line stays', async () => {
  setup = await testRender(<Scratch initial='page' cursor={0} copy={async () => undefined} onQuit={() => undefined} />, { width: 60, height: 5 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  setup.mockInput.pressKey('g', { ctrl: true })
  await settle(setup)
  const rows = setup.captureCharFrame().split('\n')
  expect(rows[0]).toContain('keys')
  expect(rows[4]).toStartWith(STATUS.hint)
})

// The help's rows on screen, from the top: each row that holds a key and what it does, in order.
const helpRows = (frame: string) => {
  const rows = frame.split('\n')
  return KEY_HELP.slice(0, rows.findIndex(row => row.startsWith(STATUS.hint)) - 1).map(([key, what], i) => {
    const row = rows[i + 1] ?? ''
    return row.indexOf(key) >= 0 && row.indexOf(what) > row.indexOf(key)
  })
}

test('in a short window the help shows its rows in order from the top, and cuts the rest at the bottom', async () => {
  setup = await testRender(<Scratch initial='page' cursor={0} copy={async () => undefined} onQuit={() => undefined} />, { width: 60, height: 12 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  setup.mockInput.pressKey('g', { ctrl: true })
  await settle(setup)
  const frame = setup.captureCharFrame()
  const rows = frame.split('\n')
  // The border's top, then one key per row until the window runs out; the status line is last.
  expect(rows[0]).toContain('keys')
  expect(helpRows(frame)).toEqual(Array(10).fill(true))
  expect(rows[11]).toStartWith(STATUS.hint)
})

test('the help open while the window shrinks and grows again keeps its rows in order, and the status line', async () => {
  setup = await testRender(<Scratch initial='page' cursor={0} copy={async () => undefined} onQuit={() => undefined} />, { width: 60, height: 24 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  setup.mockInput.pressKey('g', { ctrl: true })
  await settle(setup)
  setup.resize(60, 8)
  await settle(setup)
  let rows = setup.captureCharFrame().split('\n')
  expect(helpRows(rows.join('\n'))).toEqual(Array(6).fill(true))
  expect(rows[7]).toStartWith(STATUS.hint)
  setup.resize(60, 24)
  await settle(setup)
  rows = setup.captureCharFrame().split('\n')
  expect(rows.join('\n')).toContain('select for the terminal')
  expect(rows[14]).toContain('any key closes this')
  expect(rows[23]).toStartWith(STATUS.hint)
})

test('ctrl+q hands the text and the cursor to be saved', async () => {
  const saved: [string, number, boolean][] = []
  const { t, keys } = await open('hello', { cursor: 5, onQuit: (page, force) => void saved.push([page.text(), page.cursor(), force]) })
  await keys.typeText(' world')
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(saved).toEqual([['hello world', 11, false]])
})

test('a save that fails on ctrl+q says so and keeps the page open; ctrl+q again quits without saving', async () => {
  const forced: boolean[] = []
  let clock = 1_000_000
  const { t, keys, area } = await open('keep me', {
    width: 100,
    now: () => clock,
    onQuit: (_, force) => {
      forced.push(force)
      return force ? undefined : 'EACCES: permission denied'
    },
  })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame()).toContain('Not saved. ctrl+q again quits without saving · EACCES: permission denied')
  expect(area().plainText).toBe('keep me')
  clock += SEND_REPEAT_MS
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(forced).toEqual([false, true])
})

test('without the kitty protocol, a ctrl+q held past a failed save never answers the ask', async () => {
  const forced: boolean[] = []
  let clock = 1_000_000
  const { t, keys } = await open('keep me', {
    width: 100,
    now: () => clock,
    onQuit: (_, force) => {
      forced.push(force)
      return force ? undefined : 'EACCES: permission denied'
    },
  })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  // A legacy terminal's auto-repeat: plain presses, 30 ms apart, with no repeat flag.
  for (let n = 0; n < 10; n += 1) {
    clock += 30
    keys.pressKey('q', { ctrl: true })
    await settle(t)
  }
  expect(forced).toEqual([false])
  expect(t.captureCharFrame()).toContain('Not saved. ctrl+q again quits without saving')
})

test('a held ctrl+q (a key repeat) never answers the ask', async () => {
  const forced: boolean[] = []
  const { t } = await open('keep me', {
    width: 80,
    kitty: true,
    onQuit: (_, force) => {
      forced.push(force)
      return 'ENOSPC'
    },
  })
  // kitty: ctrl+q pressed, then repeated twice.
  t.renderer.stdin.emit('data', Buffer.from('\x1b[113;5u'))
  t.renderer.stdin.emit('data', Buffer.from('\x1b[113;5:2u'))
  t.renderer.stdin.emit('data', Buffer.from('\x1b[113;5:2u'))
  await settle(t)
  expect(forced).toEqual([false])
})

test('news from the keeper replaces the ask, and the next ctrl+q saves rather than quitting unsaved', async () => {
  const forced: boolean[] = []
  const { t, keys, ready } = await open('keep me', {
    width: 80,
    onQuit: (_, force) => {
      forced.push(force)
      return 'ENOSPC'
    },
  })
  keys.pressKey('q', { ctrl: true })
  ready.show?.({ kind: 'failed', why: 'ENOSPC' })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(forced).toEqual([false, false])
})

test('the quit ask stays in view on a narrow window, whatever the reason', async () => {
  const { t, keys } = await open('keep me', {
    width: 50,
    onQuit: () => "EACCES: permission denied, open '/a/very/long/path/to/the/scratch/folder/scratch.md'",
  })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame().split('\n')[9]).toContain('ctrl+q again quits without saving')
})

test('any other key between the two ctrl+q disarms the quit without saving', async () => {
  const forced: boolean[] = []
  const { t, keys } = await open('keep me', {
    width: 80,
    onQuit: (_, force) => {
      forced.push(force)
      return 'ENOSPC'
    },
  })
  keys.pressKey('q', { ctrl: true })
  keys.pressArrow('left')
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(forced).toEqual([false, false])
})

test("the keeper's news reaches the status line: a failed save in the error tone, a conflict copy by name", async () => {
  const { t, ready } = await open('page', { width: 80 })
  ready.show?.({ kind: 'failed', why: 'ENOSPC: no space left on device' })
  await settle(t)
  const status = () => t.captureCharFrame().split('\n')[9] ?? ''
  expect(status()).toStartWith(STATUS.failed('ENOSPC: no space left on device'))
  // Drawn in the terminal's red, not dim.
  const spans = t.captureSpans().lines[9]?.spans ?? []
  expect(spans.find(span => span.text.includes("Couldn't save"))?.fg).toEqual(RGBA.fromIndex(1))
  ready.show?.({ kind: 'conflict', copy: 'scratch.20261130T141502Z.md' })
  await settle(t)
  expect(status()).toStartWith(STATUS.conflict('scratch.20261130T141502Z.md'))
})

test('typing reports each change to the keeper', async () => {
  const { t, keys, ready } = await open()
  await settle(t)
  const before = ready.changes
  await keys.typeText('abc')
  await settle(t)
  expect(ready.changes - before).toBe(3)
})

test("read-only on a lock whose owner can't be confirmed alive: the status line names the lock", async () => {
  const lock = '/home/me/.local/share/ostrakon/scratch/scratch.lock'
  const named = 'Read-only. No other window? Remove ~/.local/share/ostrakon/scratch/scratch.lock'
  expect(readOnlyStatus({ host: 'box', isHere: true, lock }, '/home/me')).toBe(named)
  // Another host's lock says the same: its name may be the one this machine had before.
  expect(readOnlyStatus({ host: 'old-name', isHere: false, lock }, '/home/me')).toBe(named)
  // Outside the home folder, or a home that only shares a prefix, the path stays whole.
  expect(readOnlyStatus({ host: 'box', isHere: true, lock: '/srv/pad/scratch.lock' }, '/home/me')).toEndWith(' /srv/pad/scratch.lock')
  expect(readOnlyStatus({ host: 'box', isHere: true, lock }, '/home/m')).toEndWith(` ${lock}`)
  // The default path fits whole in an 80-column window.
  const { t } = await open('one', { width: 80, readOnly: named })
  expect(t.captureCharFrame().split('\n')[9]?.trimEnd()).toBe(named)
})

test('read-only on a lock whose owner is confirmed running: the lock goes unnamed', () => {
  expect(readOnlyStatus({ host: 'box', isHere: true }, '/home/me')).toBe(STATUS.readOnlyHere)
  expect(readOnlyStatus({ host: 'there', isHere: false }, '/home/me')).toBe(STATUS.readOnlyOn('there'))
})

test('read-only: says so on the status line, takes moves but no typing, Enter, deleting or paste', async () => {
  const { t, keys, area } = await open('one\ntwo', { width: 60, readOnly: STATUS.readOnlyHere })
  expect(t.captureCharFrame().split('\n')[9]).toStartWith(STATUS.readOnlyHere)
  await keys.typeText('typed')
  keys.pressEnter()
  keys.pressBackspace()
  keys.pressKey('d', { ctrl: true })
  await keys.pasteBracketedText('pasted')
  await settle(t)
  expect(area().plainText).toBe('one\ntwo')
  keys.pressArrow('down')
  keys.pressKey('e', { ctrl: true })
  await settle(t)
  expect(area().cursorOffset).toBe(7)
  // OpenTUI's own moves too: ctrl+b back one, and shift+← selects.
  keys.pressKey('b', { ctrl: true })
  keys.pressArrow('left', { shift: true })
  await settle(t)
  expect(area().cursorOffset).toBe(5)
  expect(area().getSelectedText()).toBe('w')
  // undo (ctrl+-) and deleting a word change nothing.
  keys.pressKey('-', { ctrl: true })
  keys.pressKey('w', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('one\ntwo')
})

test("another editor's version replaces the text and keeps the cursor's line where it still exists", async () => {
  const { t, area, ready } = await open('alpha\nbeta\ngamma', { cursor: 8 })
  ready.page?.replace('ALPHA\nB\ngamma\ndelta')
  await settle(t)
  expect(area().plainText).toBe('ALPHA\nB\ngamma\ndelta')
  // Line 1, column 2 cut to the line's length (1).
  expect(ready.page?.cursor()).toBe(7)
})

test('keepLine: the same line and column, the column cut to the line, else the end of the page', () => {
  expect(keepLine('ab\ncd\nef', 4, 'xx\nyy\nzz')).toBe(4)
  expect(keepLine('ab\ncdef', 7, 'ab\nc')).toBe(4)
  expect(keepLine('a\nb\nc', 4, 'only')).toBe(4)
  expect(keepLine('', 0, 'new')).toBe(0)
})

// The status line, the window's last row.
const statusLine = (t: Setup) => t.captureCharFrame().split('\n').at(-2) ?? ''

test('ctrl+z takes back a word at a time; ctrl+y puts them back with the cursor at the end', async () => {
  const { t, keys, area, ready } = await open()
  await keys.typeText('call the plumber', 1)
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('call the ')
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('call ')
  keys.pressKey('y', { ctrl: true })
  keys.pressKey('y', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('call the plumber')
  expect(ready.page?.cursor()).toBe(16)
  // The cursor is really there: typing goes on at the end.
  await keys.typeText('!', 1)
  await settle(t)
  expect(area().plainText).toBe('call the plumber!')
})

test('a pause of a second in the middle of a word splits it in two steps', async () => {
  let clock = 0
  const { t, keys, area } = await open('', { now: () => clock })
  await keys.typeText('plum', 1)
  clock += PAUSE_MS
  await keys.typeText('ber', 1)
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('plum')
})

test('a run of backspaces undoes as one step, and so does a multi-line paste', async () => {
  const { t, keys, area } = await open('plumber', { cursor: 7 })
  keys.pressBackspace()
  keys.pressBackspace()
  keys.pressBackspace()
  await settle(t)
  expect(area().plainText).toBe('plum')
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('plumber')
  await keys.typeText(' list', 1)
  await keys.pasteBracketedText('\none\ntwo')
  await settle(t)
  expect(area().plainText).toBe('plumber list\none\ntwo')
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('plumber list')
})

test('typing after an undo clears redo', async () => {
  const { t, keys, area } = await open()
  await keys.typeText('one two', 1)
  keys.pressKey('z', { ctrl: true })
  await keys.typeText('three', 1)
  keys.pressKey('y', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('one three')
})

test("an undo reaches the keeper, and OpenTUI's own undo keys do nothing", async () => {
  // super+z reaches the page only through the kitty protocol.
  const { t, keys, area, ready } = await open('', { kitty: true })
  await keys.typeText('one two', 1)
  await settle(t)
  const before = ready.changes
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(ready.changes).toBeGreaterThan(before)
  keys.pressKey('-', { ctrl: true })
  keys.pressKey('.', { ctrl: true })
  keys.pressKey('z', { super: true })
  await settle(t)
  expect(area().plainText).toBe('one ')
})

test("ctrl+z goes back to the page as it was before another editor's version", async () => {
  const { t, keys, area, ready } = await open()
  await keys.typeText('ours', 1)
  ready.page?.replace('theirs')
  await settle(t)
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('ours')
})

test('read-only: ctrl+z and ctrl+y change nothing, and ctrl+x copies without cutting', async () => {
  const { t, keys, area, ready } = await open('one two', { width: 60, readOnly: STATUS.readOnlyHere })
  keys.pressKey('z', { ctrl: true })
  keys.pressKey('y', { ctrl: true })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('one two')
  expect(ready.copied).toEqual(['one '])
})

test('ctrl+c copies the selection and says how much', async () => {
  const { t, keys, area, ready } = await open('alpha beta', { width: 60 })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  await settle(t)
  expect(ready.copied).toEqual(['alpha '])
  expect(area().plainText).toBe('alpha beta')
  expect(statusLine(t)).toStartWith(STATUS.copied(6))
})

test('ctrl+c with nothing selected says so, and never quits', async () => {
  const quits: boolean[] = []
  const { t, keys, ready } = await open('alpha', { onQuit: (_, force) => void quits.push(force) })
  keys.pressKey('c', { ctrl: true })
  await settle(t)
  expect(ready.copied).toEqual([])
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.nothingSelected)
})

test('ctrl+x cuts the selection, and one ctrl+z puts it back', async () => {
  const { t, keys, area, ready } = await open('', { width: 60 })
  await keys.typeText('keep cut this', 1)
  keys.pressArrow('left', { ctrl: true, shift: true })
  keys.pressArrow('left', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(ready.copied).toEqual(['cut this'])
  expect(area().plainText).toBe('keep ')
  expect(statusLine(t)).toStartWith(STATUS.cut(8))
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('keep cut this')
  // The typing before the cut is a step apart.
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('keep cut ')
})

test('a copy that fails says why in the error tone; a cut that fails says ctrl+z puts the text back', async () => {
  const { t, keys, area } = await open('alpha beta', { width: 80, copy: async () => 'wl-copy exited 1' })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.copyFailed('wl-copy exited 1'))
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('beta')
  expect(statusLine(t)).toStartWith(STATUS.cutFailed('wl-copy exited 1'))
})

test('a mouse drag takes the cell under the pointer; a selection with the keys stops at its end', async () => {
  const { t, keys, area } = await open('alpha beta', { width: 60 })
  await t.mockMouse.drag(0, 0, 4, 0)
  await settle(t)
  expect(area().getSelectedText()).toBe('alpha')
  keys.pressKey('c', { ctrl: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe(' beta')
  keys.pressKey('a', { ctrl: true })
  keys.pressArrow('right', { ctrl: true, shift: true })
  await settle(t)
  expect(area().getSelectedText()).toBe(' beta')
})

test('the first run hints that Shift+drag selects for the terminal; the key help lists it', async () => {
  const { t, keys } = await open('', { width: 100, height: 20, firstRun: true })
  expect(statusLine(t)).toStartWith(STATUS.hintFirst)
  keys.pressKey('g', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame()).toContain('select for the terminal')
})

// The page's real copy, with only a fake wl-copy to reach.
// Draws until the status line starts with `text`, for up to `ms`.
const statusBecomes = async (t: Setup, text: string, ms: number) => {
  const end = performance.now() + ms
  while (!statusLine(t).startsWith(text)) {
    if (performance.now() > end) throw new Error(`status line still: ${statusLine(t)}`)
    await settle(t)
  }
}

const fakeWayland = (dir: string) => createCopy({ env: { PATH: dir, WAYLAND_DISPLAY: 'wayland-test' }, platform: 'linux', osc: () => false })

test('a wl-copy that leaves a child holding stdout open: the page keeps taking keys, and the status line says it copied', async () => {
  const dir = fakeTool('wl-copy', lingering)
  const { t, keys, area } = await open('alpha beta', { width: 60, copy: fakeWayland(dir) })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  // Typing over the selection, while the copy runs.
  await keys.typeText('A ', 1)
  await settle(t)
  expect(area().plainText).toBe('A beta')
  await statusBecomes(t, STATUS.copied(6), 1000)
  expect(readFileSync(join(dir, 'got'), 'utf8')).toBe('alpha ')
  leftBehind(dir)
})

test('a wl-copy that never exits is killed after 2 s, and the status line says the copy failed', async () => {
  const dir = fakeTool('wl-copy', hanging)
  const { t, keys, area } = await open('alpha beta', { width: 80, copy: fakeWayland(dir) })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  // Typing over the selection, while the copy runs.
  await keys.typeText('A ', 1)
  await settle(t)
  expect(area().plainText).toBe('A beta')
  await statusBecomes(t, STATUS.copyFailed("wl-copy didn't finish in 2 s"), 3000)
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  pids.push(pid)
  await Bun.sleep(50)
  expect(() => process.kill(pid, 0)).toThrow()
}, 5000)

test('words that arrive in one read still undo a word at a time', async () => {
  const { t, area } = await open()
  t.renderer.stdin.emit('data', Buffer.from('call the plumber'))
  await settle(t)
  t.renderer.stdin.emit('data', Buffer.from('\x1a'))
  await settle(t)
  expect(area().plainText).toBe('call the ')
})

test('typing over a mouse selection replaces all of it', async () => {
  const { t, keys, area } = await open('alpha beta', { width: 60 })
  await t.mockMouse.drag(0, 0, 4, 0)
  await settle(t)
  await keys.typeText('X')
  await settle(t)
  expect(area().plainText).toBe('X beta')
})

test("OpenTUI's own history stays empty: the page's is the only one", async () => {
  const { t, keys, area } = await open()
  await keys.typeText('some words here', 1)
  await settle(t)
  expect(area().editBuffer.canUndo()).toBe(false)
})

test("a copy's result clears the quit ask, so the next ctrl+q saves rather than quitting unsaved", async () => {
  let release = (_: string | undefined) => {}
  const forces: boolean[] = []
  const { t, keys } = await open('alpha beta', {
    width: 80,
    copy: () => new Promise(resolve => (release = resolve)),
    onQuit: (_, force) => {
      forces.push(force)
      return 'disk full'
    },
  })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  release(undefined)
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.copied(6))
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(forces).toEqual([false, false])
})

test("only the latest copy's result reaches the status line", async () => {
  const pending: ((why: string | undefined) => void)[] = []
  const { t, keys } = await open('alpha beta', { width: 80, copy: () => new Promise(resolve => pending.push(resolve)) })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  keys.pressKey('c', { ctrl: true })
  pending[1]?.(undefined)
  await settle(t)
  pending[0]?.('wl-copy exited 1')
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.copied(6))
})

test('a cut whose copy fails after more typing says the copy failed, not that one ctrl+z brings it back', async () => {
  let release = (_: string | undefined) => {}
  const { t, keys } = await open('alpha beta', { width: 80, copy: () => new Promise(resolve => (release = resolve)) })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await keys.typeText('X', 1)
  release('wl-copy exited 1')
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.copyFailed('wl-copy exited 1'))
})

// ctrl+s with a stand-in for send.ts: notes what it was given and answers `result`, or never
// answers when `result` is 'hang'.
const sender = (result: SendResult | 'hang' = { kind: 'saved', saved: 'Saved.' }) => {
  const sent: string[] = []
  const send = (text: string) => {
    sent.push(text)
    return result === 'hang' ? new Promise<SendResult>(() => {}) : Promise.resolve(result)
  }
  return { sent, send }
}

test('ctrl+s sends the line the cursor is on, leaves the page as it was, and says where it went', async () => {
  const { sent, send } = sender({ kind: 'saved', saved: 'Saved to cc.' })
  const { t, keys, area } = await open('first\nsecond line\nthird', { cursor: 9, width: 60, send })
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(sent).toEqual(['second line'])
  expect(area().plainText).toBe('first\nsecond line\nthird')
  expect(statusLine(t)).toStartWith('Saved to cc.')
})

test('ctrl+s sends a selection spanning lines as one text, newlines kept', async () => {
  const { sent, send } = sender()
  const { t, keys } = await open('one\ntwo\nthree', { width: 60, send })
  keys.pressArrow('down', { shift: true })
  keys.pressArrow('right', { shift: true })
  keys.pressArrow('right', { shift: true })
  keys.pressArrow('right', { shift: true })
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(sent).toEqual(['one\ntwo'])
})

test('ctrl+s on an empty line says nothing to send, and sends nothing', async () => {
  const { sent, send } = sender()
  const { t, keys } = await open('one\n   \nthree', { cursor: 5, width: 60, send })
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(sent).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.nothingToSend)
})

test('a refused send says why in the error tone, and stays', async () => {
  const why = 'No single project named "nope". Known: cc.'
  const { send } = sender({ kind: 'refused', why })
  const { t, keys } = await open('@nope call the plumber', { width: 80, send })
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.notSent(why))
})

test("the hub's message follows the save on the status line", async () => {
  const hub = 'Only on this machine for now: the hub is unreachable. A session or `ostrakon sync` here sends it later.'
  const { send } = sender({ kind: 'saved', saved: 'Saved.', hub })
  const { t, keys } = await open('call the plumber', { width: 120, send })
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(`Saved. ${hub}`)
})

test('a send that never answers says sending… and the page keeps taking keys', async () => {
  const { sent, send } = sender('hang')
  const { t, keys, area } = await open('call the plumber', { width: 60, cursor: 16, send })
  keys.pressKey('s', { ctrl: true })
  await keys.typeText(' today')
  await settle(t)
  expect(sent).toEqual(['call the plumber'])
  expect(statusLine(t)).toStartWith(STATUS.sending)
  expect(area().plainText).toBe('call the plumber today')
})

test('a held ctrl+s sends once', async () => {
  const { sent, send } = sender()
  const { t } = await open('call the plumber', { width: 60, send, kitty: true })
  // ctrl+s pressed, then two repeats (kitty's event type 2).
  t.renderer.stdin.emit('data', Buffer.from('\x1b[115;5u\x1b[115;5:2u\x1b[115;5:2u'))
  await settle(t)
  expect(sent).toEqual(['call the plumber'])
})

test('a held ctrl+s without the kitty protocol (no repeat flag) sends once; a press after a pause sends again', async () => {
  const { sent, send } = sender()
  let clock = 0
  const { t, keys } = await open('call the plumber', { width: 60, send, now: () => clock })
  keys.pressKey('s', { ctrl: true })
  for (let i = 0; i < 5; i++) {
    clock += 40
    keys.pressKey('s', { ctrl: true })
  }
  await settle(t)
  expect(sent).toEqual(['call the plumber'])
  clock += SEND_REPEAT_MS
  keys.pressKey('s', { ctrl: true })
  await settle(t)
  expect(sent).toEqual(['call the plumber', 'call the plumber'])
})

test('the hint names the project a send goes to', async () => {
  const { send } = sender()
  const { t } = await open('', { width: 80, send, sendTo: 'cc' })
  expect(statusLine(t)).toStartWith(STATUS.hint + STATUS.sendTo('cc'))
  await setup?.dispose()
  const unfiled = await open('', { width: 80, send })
  expect(statusLine(unfiled.t)).toStartWith(STATUS.hint + STATUS.sendTo(undefined))
})

// A copy that answers only when told: `answer[i]` answers the i-th copy.
const heldCopy = () => {
  const answer: ((why: Copied) => void)[] = []
  const copy: Copy = () => new Promise(resolve => answer.push(resolve))
  return { answer, copy }
}
// ctrl+q's calls to onQuit, each with its force flag.
const quitter = () => {
  const quits: boolean[] = []
  return { quits, onQuit: (_: Editor, force: boolean) => void quits.push(force) }
}

test("ctrl+q while a cut's copy runs waits for it, and quits once the copy is done", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 80, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitWaits)
  answer[0]?.(undefined)
  await settle(t)
  expect(quits).toEqual([false])
})

test("ctrl+q while a cut's copy runs asks once the copy fails; ctrl+q again quits without the text", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  let clock = 1_000_000
  const { t, keys } = await open('alpha beta', { width: 100, copy, onQuit, now: () => clock })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  // The copy fails a while after ctrl+q, and the ask shows then.
  clock += SEND_REPEAT_MS / 2
  answer[0]?.('wl-copy exited 1')
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitCutLost('wl-copy exited 1'))
  // A held ctrl+q doesn't answer the ask: presses 30 ms apart.
  clock += SEND_REPEAT_MS / 2 - 30
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  // A fresh press answers it, however soon after the ask showed.
  clock += SEND_REPEAT_MS
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test('a fresh ctrl+q answers the cut ask that showed on its own, even soon after it showed', async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  let clock = 1_000_000
  const { t, keys } = await open('alpha beta', { width: 100, copy, onQuit, now: () => clock })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  clock += 1000
  answer[0]?.('wl-copy exited 1')
  await settle(t)
  clock += 100
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test('ctrl+q after a cut whose copy failed asks first, unless ctrl+z put the text back', async () => {
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 100, copy: async () => 'wl-copy exited 1', onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitCutLost('wl-copy exited 1'))
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test("ctrl+q while a cut's copy runs asks when the copy went only to the terminal", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 100, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  answer[0]?.(TERMINAL_ONLY)
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitCutTerminal(6))
})

test("another key while ctrl+q waits on a cut's copy stops the quit", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 80, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await keys.typeText('X')
  answer[0]?.(undefined)
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.cut(6))
})

test('ctrl+q while a plain copy runs quits at once: the text is still in the page', async () => {
  const { copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 80, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test('a copy or cut that went only to the terminal says so, and stays', async () => {
  const copy = createCopy({ env: {}, platform: 'linux', osc: () => true })
  const { t, keys } = await open('alpha beta', { width: 80, copy })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('c', { ctrl: true })
  await statusBecomes(t, STATUS.copiedTerminal(6), 1000)
  keys.pressKey('x', { ctrl: true })
  await statusBecomes(t, STATUS.cutTerminal(6), 1000)
  await Bun.sleep(3300)
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.cutTerminal(6))
}, 6000)

// ctrl+s with a stand-in for send.ts that answers each send only when told; `write[i]` says the
// i-th send's note is written.
const heldSender = () => {
  const sent: string[] = []
  const answer: ((result: SendResult) => void)[] = []
  const write: (() => void)[] = []
  const send = (text: string, written: () => void) => {
    sent.push(text)
    write.push(written)
    return new Promise<SendResult>(resolve => answer.push(resolve))
  }
  return { sent, answer, write, send }
}
const refused: SendResult = { kind: 'refused', why: 'disk full' }
const saved: SendResult = { kind: 'saved', saved: 'Saved.' }

test("an earlier send's refusal reaches the status line after a later send saved", async () => {
  const { sent, answer, send } = heldSender()
  const { t, keys } = await open('first\nsecond', { width: 80, send })
  keys.pressKey('s', { ctrl: true })
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  expect(sent).toEqual(['first', 'second'])
  answer[1]?.(saved)
  await settle(t)
  expect(statusLine(t)).toStartWith('Saved.')
  answer[0]?.(refused)
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.notSent('disk full'))
})

test("a later send's Saved. doesn't replace an earlier send's refusal", async () => {
  const { answer, send } = heldSender()
  const { t, keys } = await open('first\nsecond', { width: 80, send })
  keys.pressKey('s', { ctrl: true })
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  answer[0]?.(refused)
  await settle(t)
  answer[1]?.(saved)
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.notSent('disk full'))
})

test("after a refusal, the next ctrl+s's Saved. shows", async () => {
  const { answer, send } = heldSender()
  const { t, keys } = await open('first\nsecond', { width: 80, send })
  keys.pressKey('s', { ctrl: true })
  answer[0]?.(refused)
  await settle(t)
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  answer[1]?.(saved)
  await settle(t)
  expect(statusLine(t)).toStartWith('Saved.')
})

test("without the kitty protocol, a ctrl+q held through a cut's copy never answers the ask that follows", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  let clock = 1_000_000
  const { t, keys } = await open('alpha beta', { width: 100, copy, onQuit, now: () => clock })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  // A legacy terminal's auto-repeat: plain presses, 30 ms apart, through the copy's 2 s.
  for (let n = 0; n < 70; n += 1) {
    keys.pressKey('q', { ctrl: true })
    clock += 30
  }
  answer[0]?.('wl-copy exited 1')
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.quitCutLost('wl-copy exited 1'))
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
})

test('a cut whose copy failed still asks after a redo takes its text out again', async () => {
  const { quits, onQuit } = quitter()
  const { t, keys, area } = await open('alpha beta', { width: 100, copy: async () => 'wl-copy exited 1', onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(area().plainText).toBe('')
  // beta back; alpha still lost, so ctrl+q asks.
  keys.pressKey('z', { ctrl: true })
  await settle(t)
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  // beta out again, alpha typed back: beta is the lost one now.
  keys.pressKey('y', { ctrl: true })
  await keys.typeText('alpha ')
  await settle(t)
  expect(area().plainText).toBe('alpha ')
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitCutLost('wl-copy exited 1'))
})

test(
  "ctrl+q waits on cuts' copies for a bounded time, then asks",
  async () => {
    const { copy } = heldCopy()
    const { quits, onQuit } = quitter()
    const { t, keys } = await open('alpha beta', { width: 100, copy, onQuit })
    keys.pressArrow('right', { ctrl: true, shift: true })
    keys.pressKey('x', { ctrl: true })
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(statusLine(t)).toStartWith(STATUS.quitWaits)
    await statusBecomes(t, STATUS.quitCutLost(STATUS.copyStillRunning), QUIT_WAIT_MS + 1000)
    expect(quits).toEqual([])
  },
  QUIT_WAIT_MS + 3000,
)

test("a paste while ctrl+q waits on a cut's copy stops the quit", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 80, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await keys.pasteBracketedText('pasted')
  answer[0]?.(undefined)
  await settle(t)
  expect(quits).toEqual([])
})

test("a later send's Saved. shows once other news has replaced the refusal", async () => {
  const { answer, send } = heldSender()
  const { t, keys, ready } = await open('first\nsecond', { width: 80, send })
  keys.pressKey('s', { ctrl: true })
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  answer[0]?.(refused)
  await settle(t)
  ready.show?.({ kind: 'failed', why: 'disk full' })
  await settle(t)
  answer[1]?.(saved)
  await settle(t)
  expect(statusLine(t)).toStartWith('Saved.')
})

test('a cut whose copy failed, cut again and copied, no longer holds ctrl+q', async () => {
  const answers: Copied[] = ['wl-copy exited 1', undefined]
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta', { width: 100, copy: async () => answers.shift(), onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  keys.pressKey('z', { ctrl: true })
  keys.pressKey('a', { ctrl: true })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.cut(6))
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test("a failed save while ctrl+q waits on a cut's copy stops the quit, so it's read first", async () => {
  const { answer, copy } = heldCopy()
  const { quits, onQuit } = quitter()
  const { t, keys, ready } = await open('alpha beta', { width: 80, copy, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  ready.show?.({ kind: 'failed', why: 'disk full' })
  answer[0]?.(undefined)
  await settle(t)
  expect(quits).toEqual([])
})

test("a key that stops ctrl+q's wait brings the hint back", async () => {
  const { copy } = heldCopy()
  const { t, keys } = await open('alpha beta', { width: 80, copy })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.quitWaits)
  keys.pressArrow('right')
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.hint)
})

test("ctrl+q while a send hasn't written its note waits for it, and quits once the note is written", async () => {
  const { write, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitWaitsSend)
  // The hub hasn't answered: the note is in the notes, and that's enough.
  write[0]?.()
  await settle(t)
  expect(quits).toEqual([false])
})

test('ctrl+q while a send runs quits once the send answers, if it never said the note was written', async () => {
  const { answer, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  answer[0]?.(saved)
  await settle(t)
  expect(quits).toEqual([false])
})

test('a send refused while ctrl+q waits on it stops the quit and says why', async () => {
  const { answer, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  answer[0]?.(refused)
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.notSent('disk full'))
})

test('ctrl+q waits on a cut and a send together, and quits only once both are done', async () => {
  const { answer: copied, copy } = heldCopy()
  const { answer, write, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('alpha beta\ncall the plumber', { width: 80, copy, send, onQuit })
  keys.pressArrow('right', { ctrl: true, shift: true })
  keys.pressKey('x', { ctrl: true })
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(statusLine(t)).toStartWith(STATUS.quitWaitsBoth)
  copied[0]?.(undefined)
  await settle(t)
  expect(quits).toEqual([])
  // The cut's result doesn't replace the waiting line.
  expect(statusLine(t)).toStartWith(STATUS.quitWaitsBoth)
  write[0]?.()
  await settle(t)
  expect(quits).toEqual([false])
  answer[0]?.(saved)
})

test("a send's Saved. while ctrl+q waits on another send keeps the waiting line", async () => {
  const { answer, write, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('first\nsecond', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressArrow('down')
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  answer[1]?.(saved)
  write[1]?.()
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.quitWaitsSend)
  write[0]?.()
  await settle(t)
  expect(quits).toEqual([false])
})

test('another key while ctrl+q waits on a send stops the quit and brings the hint back', async () => {
  const { write, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  keys.pressArrow('left')
  write[0]?.()
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.hint)
})

test(
  'ctrl+q waits on a send for a bounded time, then asks; a fresh ctrl+q quits without it',
  async () => {
    const { send } = heldSender()
    const { quits, onQuit } = quitter()
    let clock = 1_000_000
    const { t, keys } = await open('call the plumber', { width: 100, send, onQuit, now: () => clock })
    keys.pressKey('s', { ctrl: true })
    keys.pressKey('q', { ctrl: true })
    await statusBecomes(t, STATUS.quitSendPending, QUIT_SEND_WAIT_MS + 1000)
    expect(quits).toEqual([])
    clock += SEND_REPEAT_MS
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(quits).toEqual([false])
  },
  QUIT_SEND_WAIT_MS + 3000,
)

test(
  'past the wait, a cut still copying is asked about first, then the send, and the third ctrl+q quits',
  async () => {
    const { copy } = heldCopy()
    const { send } = heldSender()
    const { quits, onQuit } = quitter()
    let clock = 1_000_000
    const { t, keys } = await open('alpha beta\ncall the plumber', { width: 120, copy, send, onQuit, now: () => clock })
    keys.pressArrow('right', { ctrl: true, shift: true })
    keys.pressKey('x', { ctrl: true })
    keys.pressArrow('down')
    keys.pressKey('s', { ctrl: true })
    keys.pressKey('q', { ctrl: true })
    await statusBecomes(t, STATUS.quitCutLost(STATUS.copyStillRunning), QUIT_SEND_WAIT_MS + 1000)
    clock += SEND_REPEAT_MS
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(statusLine(t)).toStartWith(STATUS.quitSendPending)
    expect(quits).toEqual([])
    clock += SEND_REPEAT_MS
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(quits).toEqual([false])
  },
  QUIT_SEND_WAIT_MS + 3000,
)

test(
  "a ctrl+q held through a send's wait never answers the ask after it; the note written then quits",
  async () => {
    const { write, send } = heldSender()
    const { quits, onQuit } = quitter()
    let clock = 1_000_000
    const { t, keys } = await open('call the plumber', { width: 100, send, onQuit, now: () => clock })
    keys.pressKey('s', { ctrl: true })
    keys.pressKey('q', { ctrl: true })
    await statusBecomes(t, STATUS.quitSendPending, QUIT_SEND_WAIT_MS + 1000)
    // Without the kitty protocol a held key has no repeat flag: presses 30 ms apart.
    clock += 30
    keys.pressKey('q', { ctrl: true })
    await settle(t)
    expect(quits).toEqual([])
    write[0]?.()
    await settle(t)
    expect(quits).toEqual([false])
  },
  QUIT_SEND_WAIT_MS + 3000,
)

test('a ctrl+q held through a wait that a refused send stopped never quits over the refusal', async () => {
  const { answer, send } = heldSender()
  const { quits, onQuit } = quitter()
  let clock = 1_000_000
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit, now: () => clock })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  answer[0]?.(refused)
  await settle(t)
  clock += 30
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.notSent('disk full'))
  // A fresh press quits: the refusal has been seen.
  clock += SEND_REPEAT_MS
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(quits).toEqual([false])
})

test('a paste while ctrl+q waits on a send stops the quit and brings the hint back', async () => {
  const { write, send } = heldSender()
  const { quits, onQuit } = quitter()
  const { t, keys } = await open('call the plumber', { width: 80, send, onQuit })
  keys.pressKey('s', { ctrl: true })
  keys.pressKey('q', { ctrl: true })
  await keys.pasteBracketedText('pasted')
  write[0]?.()
  await settle(t)
  expect(quits).toEqual([])
  expect(statusLine(t)).toStartWith(STATUS.hint)
})
