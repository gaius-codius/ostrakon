// The scratch page in OpenTUI's test renderer: typing, Enter, the moves, selection, the key help
// and ctrl+q (SPEC §14.8).
import { afterEach, expect, test } from 'bun:test'
import type { TextareaRenderable } from '@opentui/core'
import { testRender } from '@opentui/react/test-utils'

import { Scratch, STATUS } from './app.tsx'

type Setup = Awaited<ReturnType<typeof testRender>>
let setup: Setup | undefined
afterEach(async () => {
  await setup?.dispose()
  setup = undefined
})

type Open = { cursor?: number; width?: number; kitty?: boolean; onQuit?: (text: string, cursor: number) => void }
const open = async (initial = '', { cursor = 0, width = 40, kitty = false, onQuit = () => {} }: Open = {}) => {
  setup = await testRender(<Scratch initial={initial} cursor={cursor} onQuit={onQuit} />, {
    width,
    height: 10,
    kittyKeyboard: kitty,
  })
  // testRender turns React's act() checks on; keys arrive outside act(), so each would warn.
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  const t = setup
  return { t, keys: t.mockInput, area: () => findArea(t) }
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
    const { t, keys } = await open(text, { cursor: at, onQuit: (page, cursor) => saved.push([page, cursor]) })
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
  setup = await testRender(<Scratch initial='page' cursor={0} onQuit={() => {}} />, { width: 60, height: 5 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  await setup.renderOnce()
  setup.mockInput.pressKey('g', { ctrl: true })
  await settle(setup)
  const rows = setup.captureCharFrame().split('\n')
  expect(rows[0]).toContain('keys')
  expect(rows[4]).toStartWith(STATUS.hint)
})

test('ctrl+q hands the text and the cursor to be saved', async () => {
  const saved: [string, number][] = []
  const { t, keys } = await open('hello', { cursor: 5, onQuit: (text, cursor) => saved.push([text, cursor]) })
  await keys.typeText(' world')
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(saved).toEqual([['hello world', 11]])
})

test('a save that fails on ctrl+q says so and keeps the page open', async () => {
  const { t, keys, area } = await open('keep me', {
    width: 60,
    onQuit: () => {
      throw new Error('EACCES: permission denied')
    },
  })
  keys.pressKey('q', { ctrl: true })
  await settle(t)
  expect(t.captureCharFrame()).toContain("Couldn't save: EACCES: permission denied")
  expect(area().plainText).toBe('keep me')
})
