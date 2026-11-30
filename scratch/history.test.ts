// The page's own undo (history.ts), driven as the textarea drives it: one change per key.
import { expect, test } from 'bun:test'
import { heapStats } from 'bun:jsc'

import { createHistory, diffOf, MAX_STEPS, PAUSE_MS } from './history.ts'

// A page with a cursor and a clock, typed into a key at a time.
const page = (initial = '', cursor = initial.length) => {
  let clock = 0
  let text = initial
  let at = cursor
  const history = createHistory(initial, cursor, () => clock)
  const put = (next: string, nextAt: number, alone = false) => {
    text = next
    at = nextAt
    history.change(text, at, alone)
  }
  return {
    history,
    type(s: string) {
      for (const ch of s) put(text.slice(0, at) + ch + text.slice(at), at + 1)
    },
    backspace(n = 1) {
      for (let i = 0; i < n; i++) put(text.slice(0, at - 1) + text.slice(at), at - 1)
    },
    paste(s: string) {
      put(text.slice(0, at) + s + text.slice(at), at + s.length, true)
    },
    moveTo(i: number) {
      at = i
    },
    wait(ms: number) {
      clock += ms
    },
    undo() {
      const r = history.undo()
      if (r) put(r.text, r.cursor)
      return r
    },
    redo() {
      const r = history.redo()
      if (r) put(r.text, r.cursor)
      return r
    },
    get text() {
      return text
    },
    get at() {
      return at
    },
  }
}

test('one step per word: undo takes back a word at a time, redo puts them back with the cursor at the end', () => {
  const p = page()
  p.type('call the plumber')
  p.undo()
  expect(p.text).toBe('call the ')
  p.undo()
  expect(p.text).toBe('call ')
  p.redo()
  p.redo()
  expect(p.text).toBe('call the plumber')
  expect(p.at).toBe(16)
})

test('a pause of a second in the middle of a word splits it in two steps', () => {
  const p = page()
  p.type('plum')
  p.wait(PAUSE_MS)
  p.type('ber')
  p.undo()
  expect(p.text).toBe('plum')
  p.undo()
  expect(p.text).toBe('')
})

test('a shorter pause keeps the word one step', () => {
  const p = page()
  p.type('plum')
  p.wait(PAUSE_MS - 1)
  p.type('ber')
  p.undo()
  expect(p.text).toBe('')
})

test('a run of backspaces is one step, apart from the typing before it', () => {
  const p = page()
  p.type('plumber')
  p.backspace(3)
  expect(p.text).toBe('plum')
  p.undo()
  expect(p.text).toBe('plumber')
  expect(p.at).toBe(7)
  p.undo()
  expect(p.text).toBe('')
})

test('a multi-line paste is one step, apart from the typing around it', () => {
  const p = page()
  p.type('list')
  p.paste('\none\ntwo\nthree')
  p.type('x')
  p.undo()
  expect(p.text).toBe('list\none\ntwo\nthree')
  p.undo()
  expect(p.text).toBe('list')
})

test('a cursor jump starts a new step, and undo puts the cursor where that edit was', () => {
  const p = page('alpha beta')
  p.moveTo(0)
  p.type('>')
  p.moveTo(11)
  p.type('<')
  p.undo()
  expect(p.text).toBe('>alpha beta')
  p.undo()
  expect(p.text).toBe('alpha beta')
  expect(p.at).toBe(0)
})

test('typing the letter before the cursor again stays one step (the change is seen at the cursor)', () => {
  const p = page('hello', 2)
  p.type('l')
  p.type('l')
  expect(p.text).toBe('hellllo')
  p.undo()
  expect(p.text).toBe('hello')
})

test('deleting, moving the cursor, then deleting again is two steps', () => {
  const p = page('abcdef', 5)
  p.backspace()
  p.moveTo(5)
  p.history.change(p.text, p.at)
  p.backspace()
  expect(p.text).toBe('abcd')
  p.undo()
  expect(p.text).toBe('abcdf')
})

test("another editor's change far from the cursor is kept as a small step", () => {
  const big = 'y'.repeat(100_000)
  const p = page(`${big}a`, 0)
  p.history.change(`${big}b`, 0, true)
  expect(p.history.held).toBe(2)
})

test('typing after an undo clears redo', () => {
  const p = page()
  p.type('one two')
  p.undo()
  p.type('three')
  expect(p.redo()).toBeUndefined()
  expect(p.text).toBe('one three')
})

test("the change an undo's setText reports is no new edit, so redo survives it", () => {
  const p = page()
  p.type('one two')
  p.undo()
  // The textarea reports the text the undo put back, once more.
  p.history.change(p.text, p.at)
  p.redo()
  expect(p.text).toBe('one two')
})

test('undo and redo with nothing to do change nothing', () => {
  const p = page('kept')
  expect(p.undo()).toBeUndefined()
  expect(p.redo()).toBeUndefined()
  expect(p.text).toBe('kept')
})

test('memory stays bounded on a large page: 500 steps, kept as diffs', () => {
  const big = 'x'.repeat(400 * 1024)
  const p = page(big, 0)
  for (let i = 0; i < MAX_STEPS + 100; i++) p.paste('w ')
  expect(p.history.steps).toBe(MAX_STEPS)
  // Each step holds its two characters, not a copy of the page.
  expect(p.history.held).toBe(MAX_STEPS * 2)
  for (let i = 0; i < MAX_STEPS; i++) p.undo()
  expect(p.text).toBe('w '.repeat(100) + big)
})

test('memory stays bounded on a large page, measured: 500 steps on 400 KB grow the heap by well under 20 MB', () => {
  let text = 'x'.repeat(400 * 1024)
  Bun.gc(true)
  const before = heapStats().heapSize
  const history = createHistory(text, 0, () => 0)
  let at = 0
  // Each edit builds the page anew by joining, as typing does, so a kept slice would hold it.
  for (let i = 0; i < MAX_STEPS + 100; i++) {
    text = text.slice(0, at) + 'word ' + text.slice(at)
    at += 5
    history.change(text, at, true)
  }
  Bun.gc(true)
  expect(history.steps).toBe(MAX_STEPS)
  expect(heapStats().heapSize - before).toBeLessThan(20 * 1024 * 1024)
})

test('diffOf finds the change, and puts an ambiguous one at the cursor', () => {
  expect(diffOf('abc', 'abXc')).toEqual({ at: 2, removed: '', inserted: 'X' })
  expect(diffOf('hello', 'helllo', 3)).toEqual({ at: 2, removed: '', inserted: 'l' })
  expect(diffOf('abba', 'aba', 2)).toEqual({ at: 2, removed: 'b', inserted: '' })
  expect(diffOf('one two', 'one 2')).toEqual({ at: 4, removed: 'two', inserted: '2' })
  expect(diffOf('abcz', 'abcy', 0)).toEqual({ at: 3, removed: 'z', inserted: 'y' })
  expect(diffOf('aaa', 'aaaa', 1)).toEqual({ at: 0, removed: '', inserted: 'a' })
})
