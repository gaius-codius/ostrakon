// Where the scratch page lives, and how it and the cursor are saved (SPEC §14.3).
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { forEditor, PAGE, readCursor, readPage, STATE, savePage, scratchDir } from './page.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-scratch-'))
  dirs.push(dir)
  return dir
}

test('the folder: OSTRAKON_SCRATCH_DIR, else XDG_DATA_HOME, else ~/.local/share', () => {
  expect(scratchDir({ OSTRAKON_SCRATCH_DIR: '/s', XDG_DATA_HOME: '/x' }, '/h')).toBe('/s')
  expect(scratchDir({ XDG_DATA_HOME: '/x' }, '/h')).toBe('/x/ostrakon/scratch')
  expect(scratchDir({}, '/h')).toBe('/h/.local/share/ostrakon/scratch')
  // Empty or relative XDG_DATA_HOME is ignored, as the XDG spec says.
  expect(scratchDir({ XDG_DATA_HOME: '' }, '/h')).toBe('/h/.local/share/ostrakon/scratch')
  expect(scratchDir({ XDG_DATA_HOME: 'rel' }, '/h')).toBe('/h/.local/share/ostrakon/scratch')
})

test('saves the page exactly as typed, and the cursor beside it, creating the folder', () => {
  const dir = join(temp(), 'a', 'b')
  const text = 'no front matter\n\n  spaces kept  \nno newline at the end ✎'
  savePage(dir, text, 7)
  expect(readFileSync(join(dir, PAGE), 'utf8')).toBe(text)
  expect(JSON.parse(readFileSync(join(dir, STATE), 'utf8'))).toEqual({ cursor: 7 })
  expect(readPage(dir)).toBe(text)
  expect(readCursor(dir, text)).toBe(7)
  // Only the two files: no temp file is left behind.
  expect(readdirSync(dir).sort()).toEqual([STATE, PAGE].sort())
})

test('a new page is empty, with the cursor at the top', () => {
  const dir = temp()
  expect(readPage(dir)).toBe('')
  expect(readCursor(dir, '')).toBe(0)
})

test('a cursor past the end, or unreadable state, never fails the open', () => {
  const dir = temp()
  writeFileSync(join(dir, STATE), JSON.stringify({ cursor: 99 }))
  expect(readCursor(dir, 'short')).toBe(5)
  for (const bad of ['not json', '{"cursor":-1}', '{"cursor":1.5}', '{"cursor":"3"}', 'null']) {
    writeFileSync(join(dir, STATE), bad)
    expect(readCursor(dir, 'short')).toBe(0)
  }
})

test("a page that exists but can't be read is an error, never an empty page", () => {
  const dir = temp()
  mkdirSync(join(dir, PAGE))
  expect(() => readPage(dir)).toThrow()
})

test('a failed save throws, leaves the old page whole and no temp file', () => {
  if (process.getuid?.() === 0) return // root writes anywhere
  const dir = temp()
  savePage(dir, 'old', 0)
  chmodSync(dir, 0o500)
  try {
    expect(() => savePage(dir, 'new', 0)).toThrow()
  } finally {
    chmodSync(dir, 0o700)
  }
  expect(readPage(dir)).toBe('old')
  expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
})

test("a new page is the owner's alone, and a save keeps the page's own permissions", () => {
  const dir = temp()
  savePage(dir, 'one', 0)
  expect(statSync(join(dir, PAGE)).mode & 0o777).toBe(0o600)
  chmodSync(join(dir, PAGE), 0o640)
  savePage(dir, 'two', 0)
  expect(statSync(join(dir, PAGE)).mode & 0o777).toBe(0o640)
})

test('a page that is a symlink is saved where it points, and stays a link', () => {
  const dir = temp()
  const vault = join(temp(), 'vault.md')
  writeFileSync(vault, 'old')
  symlinkSync(vault, join(dir, PAGE))
  savePage(dir, 'new', 3)
  expect(lstatSync(join(dir, PAGE)).isSymbolicLink()).toBe(true)
  expect(readFileSync(vault, 'utf8')).toBe('new')
  expect(readPage(dir)).toBe('new')
})

test("an untouched page isn't written, so a stale window can't put an older page back; the cursor still is", () => {
  const dir = temp()
  savePage(dir, 'opened', 0)
  // Another window saved a newer page since this one opened it.
  writeFileSync(join(dir, PAGE), 'newer')
  savePage(dir, 'opened', 3, 'opened')
  expect(readPage(dir)).toBe('newer')
  expect(JSON.parse(readFileSync(join(dir, STATE), 'utf8'))).toEqual({ cursor: 3 })
})

test('CRLF endings come back as they were; mixed or LF pages are left as they are', () => {
  const dir = temp()
  const crlf = 'a\r\nb\r\n'
  expect(forEditor(crlf)).toBe('a\nb\n')
  savePage(dir, 'a\nb\nc\n', 0, crlf)
  expect(readPage(dir)).toBe('a\r\nb\r\nc\r\n')
  // Quitting at once leaves the file's bytes alone.
  writeFileSync(join(dir, PAGE), crlf)
  savePage(dir, forEditor(crlf), 0, crlf)
  expect(readPage(dir)).toBe(crlf)
  // Mixed endings aren't a CRLF page: taken as they come.
  expect(forEditor('a\r\nb\n')).toBe('a\r\nb\n')
})

test('a folder made for the page is private', () => {
  const dir = join(temp(), 'new')
  savePage(dir, 'x', 0)
  expect(statSync(dir).mode & 0o777).toBe(0o700)
})
