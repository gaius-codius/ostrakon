// Where the scratch page lives, and how it and the cursor are saved (SPEC §14.3).
import { afterEach, expect, test } from 'bun:test'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  conflictName,
  forDisk,
  forEditor,
  linkConflictCopy,
  PAGE,
  readCursor,
  readPage,
  readPageIfThere,
  readPageSteady,
  STATE,
  scratchDir,
  statPage,
  writeConflictCopy,
  writeCursor,
  writePage,
} from './page.ts'

const savePage = (dir: string, text: string, cursor: number) => {
  writePage(dir, text)
  writeCursor(dir, cursor)
}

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

test('the editor holds \\n alone, as the textarea does; CRLF throughout and a byte-order mark come back on disk', () => {
  const crlf = 'a\r\nb\r\n'
  expect(forEditor(crlf)).toBe('a\nb\n')
  expect(forDisk('a\nb\nc\n', crlf)).toBe('a\r\nb\r\nc\r\n')
  expect(forDisk(forEditor(crlf), crlf)).toBe(crlf)
  // Mixed endings and a lone CR: the textarea makes them \n, and so does the page once written.
  expect(forEditor('a\r\nb\n')).toBe('a\nb\n')
  expect(forEditor('a\rb')).toBe('a\nb')
  expect(forDisk('a\nb', 'a\r\nb\n')).toBe('a\nb')
  expect(forDisk('a\nb', 'a\r\nb\rc')).toBe('a\nb')
  // A byte-order mark is dropped for the editor and kept on disk.
  expect(forEditor('\uFEFFbom')).toBe('bom')
  expect(forDisk('bom!', '\uFEFFbom')).toBe('\uFEFFbom!')
})

test('a symlinked page whose file is gone is written where the link points, and stays a link', () => {
  const dir = temp()
  const vault = join(temp(), 'vault.md')
  symlinkSync(vault, join(dir, PAGE))
  writePage(dir, 'back')
  expect(lstatSync(join(dir, PAGE)).isSymbolicLink()).toBe(true)
  expect(readFileSync(vault, 'utf8')).toBe('back')
})

test("a symlinked page's conflict copy goes next to the file it points to, named by its path", () => {
  const dir = temp()
  const vaultDir = temp()
  writeFileSync(join(vaultDir, 'inbox.md'), 'x')
  symlinkSync(join(vaultDir, 'inbox.md'), join(dir, PAGE))
  const at = new Date('2026-11-30T14:15:02Z')
  expect(writeConflictCopy(dir, 'theirs', at)).toBe(join(vaultDir, 'scratch.20261130T141502Z.md'))
  expect(readFileSync(join(vaultDir, 'scratch.20261130T141502Z.md'), 'utf8')).toBe('theirs')
})

test("a missing page reads as undefined and has no stamp; one that's there has its size", () => {
  const dir = temp()
  expect(readPageIfThere(dir)).toBeUndefined()
  expect(statPage(dir)).toBeUndefined()
  writePage(dir, 'four')
  expect(readPageIfThere(dir)).toBe('four')
  expect(statPage(dir)?.size).toBe(4)
})

test('a conflict copy is named by its UTC second, never replaces a file, and is private', () => {
  const dir = temp()
  const at = new Date('2026-11-30T14:15:02.345Z')
  expect(conflictName(at)).toBe('scratch.20261130T141502Z.md')
  expect(writeConflictCopy(dir, 'theirs', at)).toBe('scratch.20261130T141502Z.md')
  expect(writeConflictCopy(dir, 'again', at)).toBe('scratch.20261130T141502Z-2.md')
  expect(readFileSync(join(dir, 'scratch.20261130T141502Z.md'), 'utf8')).toBe('theirs')
  expect(readFileSync(join(dir, 'scratch.20261130T141502Z-2.md'), 'utf8')).toBe('again')
  expect(statSync(join(dir, 'scratch.20261130T141502Z.md')).mode & 0o777).toBe(0o600)
  expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
})

test('a folder made for the page is private', () => {
  const dir = join(temp(), 'new')
  savePage(dir, 'x', 0)
  expect(statSync(dir).mode & 0o777).toBe(0o700)
})

test('a page linked through a chain of links to a missing file is written at the end, and every link stays', () => {
  const dir = temp()
  const vault = temp()
  symlinkSync(join(vault, 'alias.md'), join(dir, PAGE))
  symlinkSync(join(vault, 'note.md'), join(vault, 'alias.md'))
  writePage(dir, 'back')
  expect(lstatSync(join(dir, PAGE)).isSymbolicLink()).toBe(true)
  expect(lstatSync(join(vault, 'alias.md')).isSymbolicLink()).toBe(true)
  expect(readFileSync(join(vault, 'note.md'), 'utf8')).toBe('back')
})

test('a page that changes while it is read is read again, with the stamp of what was read', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'first half')
  // An editor saving in place writes its second part during our first read.
  const attempts: number[] = []
  const read = readPageSteady(dir, 3, attempt => {
    attempts.push(attempt)
    if (attempt === 1) appendFileSync(join(dir, PAGE), ', second half')
  })
  // The first read saw the stamp move under it, so a second was made.
  expect(attempts).toEqual([1, 2])
  expect(read?.page).toBe('first half, second half')
  expect(read?.stamp).toEqual(statPage(dir))
})

test('a page still changing after every read is an error, and a missing page reads as undefined', () => {
  const dir = temp()
  expect(readPageSteady(dir)).toBeUndefined()
  writeFileSync(join(dir, PAGE), 'x')
  let reads = 0
  expect(() =>
    readPageSteady(dir, 3, () => {
      reads += 1
      appendFileSync(join(dir, PAGE), 'x')
    }),
  ).toThrow(/kept changing/)
  expect(reads).toBe(3)
})

test("a linked conflict copy is the other editor's file itself, so a write it hasn't finished ends up in the copy", () => {
  const dir = temp()
  const at = new Date('2026-11-30T14:15:02Z')
  expect(linkConflictCopy(dir, at)).toBeUndefined()
  // Truncated, then the first part written: the moment a read sees half a page.
  const fd = openSync(join(dir, PAGE), 'w')
  try {
    writeSync(fd, 'first half')
    expect(linkConflictCopy(dir, at)).toBe('scratch.20261130T141502Z.md')
    // Ours goes over the page, then the other editor writes its second part.
    writePage(dir, 'ours')
    writeSync(fd, ', second half')
  } finally {
    closeSync(fd)
  }
  expect(readFileSync(join(dir, 'scratch.20261130T141502Z.md'), 'utf8')).toBe('first half, second half')
  expect(readFileSync(join(dir, PAGE), 'utf8')).toBe('ours')
  // Never over a file that's there.
  expect(linkConflictCopy(dir, at)).toBe('scratch.20261130T141502Z-2.md')
})

test("a symlinked page's linked conflict copy goes next to the file it points to", () => {
  const dir = temp()
  const vaultDir = temp()
  writeFileSync(join(vaultDir, 'inbox.md'), 'theirs')
  symlinkSync(join(vaultDir, 'inbox.md'), join(dir, PAGE))
  const at = new Date('2026-11-30T14:15:02Z')
  expect(linkConflictCopy(dir, at)).toBe(join(vaultDir, 'scratch.20261130T141502Z.md'))
  expect(readFileSync(join(vaultDir, 'scratch.20261130T141502Z.md'), 'utf8')).toBe('theirs')
})
