// The scratch page in OpenTUI's test renderer: typing, Enter, the moves, selection, the key help
// and ctrl+q (SPEC §14.8).
import { afterEach, expect, test } from 'bun:test'
import { RGBA, type TextareaRenderable } from '@opentui/core'
import { testRender } from '@opentui/react/test-utils'

import { keepLine, Scratch, STATUS } from './app.tsx'
import type { Editor, KeeperEvent } from './keeper.ts'

type Setup = Awaited<ReturnType<typeof testRender>>
let setup: Setup | undefined
afterEach(async () => {
  await setup?.dispose()
  setup = undefined
})

type Open = {
  cursor?: number
  width?: number
  kitty?: boolean
  readOnly?: string
  // What ctrl+q does with the page; returns why it couldn't save, or undefined.
  onQuit?: (page: Editor, force: boolean) => string | undefined
}
const open = async (initial = '', { cursor = 0, width = 40, kitty = false, readOnly, onQuit = () => undefined }: Open = {}) => {
  const ready: { page?: Editor; show?: (event: KeeperEvent) => void; changes: number } = { changes: 0 }
  setup = await testRender(
    <Scratch
      initial={initial}
      cursor={cursor}
      readOnly={readOnly}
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
      height: 10,
      kittyKeyboard: kitty,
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
  setup = await testRender(<Scratch initial='page' cursor={0} onQuit={() => undefined} />, { width: 60, height: 5 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  setup.mockInput.pressKey('g', { ctrl: true })
  await settle(setup)
  const rows = setup.captureCharFrame().split('\n')
  expect(rows[0]).toContain('keys')
  expect(rows[4]).toStartWith(STATUS.hint)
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
  const { t, keys, area } = await open('keep me', {
    width: 100,
    onQuit: (_, force) => {
      forced.push(force)
      return force ? undefined : 'EACCES: permission denied'
    },
  })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame()).toContain('Not saved. ctrl+q again quits without saving · EACCES: permission denied')
  expect(area().plainText).toBe('keep me')
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(forced).toEqual([false, true])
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
