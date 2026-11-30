// Keeping the page on disk (SPEC §14.4, §14.5): autosave timing, a failing save and its retries,
// edits from another editor (reload, or a conflict copy), and a read-only window. Real files in a
// temp folder; the timers are fake, so time moves only when a test says.
import { afterEach, expect, spyOn, test } from 'bun:test'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKeeper, DELAY, type KeeperEvent, openPage, type Timers } from './keeper.ts'
import * as page from './page.ts'
import { PAGE, STATE } from './page.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o700)
    rmSync(dir, { recursive: true, force: true })
  }
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-scratch-keep-'))
  dirs.push(dir)
  return dir
}

const fakeTimers = () => {
  let now = 0
  const queue: { at: number; run: () => void }[] = []
  const timers: Timers = {
    after: (ms, run) => {
      const entry = { at: now + ms, run }
      queue.push(entry)
      return () => {
        const i = queue.indexOf(entry)
        if (i >= 0) queue.splice(i, 1)
      }
    },
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = queue.filter(e => e.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      queue.splice(queue.indexOf(next), 1)
      now = next.at
      next.run()
    }
    now = end
  }
  return { timers, advance }
}

type Setup = { dir?: string; readOnly?: boolean; clock?: () => Date; autosave?: boolean }
const setup = ({ dir = temp(), readOnly = false, clock, autosave }: Setup = {}) => {
  const opened = openPage(dir)
  const { timers, advance } = fakeTimers()
  const events: KeeperEvent[] = []
  const editor = { value: (opened.raw ?? '').replaceAll('\r\n', '\n'), at: 0, replaced: 0 }
  const keeper = createKeeper({
    dir,
    opened,
    readOnly,
    timers,
    autosave,
    report: e => events.push(e),
    now: clock,
    editor: {
      text: () => editor.value,
      cursor: () => editor.at,
      replace: text => {
        editor.value = text
        editor.replaced += 1
        // As the textarea does: setText reports a change.
        keeper.changed()
      },
    },
  })
  const type = (text: string) => {
    editor.value += text
    editor.at = editor.value.length
    keeper.changed()
  }
  const disk = () => (existsSync(join(dir, PAGE)) ? readFileSync(join(dir, PAGE), 'utf8') : undefined)
  const copies = () => readdirSync(dir).filter(name => /^scratch\..+\.md$/.test(name))
  return { dir, keeper, editor, events, advance, type, disk, copies }
}

// Another editor writes the page: a new mtime, as a real save gives.
let tick = 0
const outsideWrite = (dir: string, text: string) => {
  writeFileSync(join(dir, PAGE), text)
  tick += 10
  const t = (Date.now() + tick) / 1000
  utimesSync(join(dir, PAGE), t, t)
}

test('a change is on disk 500 ms after the last keystroke, not before', () => {
  const { type, advance, disk } = setup()
  type('call the plumber')
  advance(DELAY.save - 1)
  expect(disk()).toBeUndefined()
  advance(1)
  expect(disk()).toBe('call the plumber')
})

test('while typing goes on, the page still reaches the disk at least once a second', () => {
  const { type, advance, disk } = setup()
  let written = ''
  const seen: string[] = []
  for (let i = 0; i < 30; i += 1) {
    written += 'x'
    type('x')
    advance(100)
    seen.push(disk() ?? '')
  }
  // Never more than 1 s of typing (10 keys) behind.
  for (let i = 0; i < seen.length; i += 1) expect(written.slice(0, i + 1).length - (seen[i]?.length ?? 0)).toBeLessThanOrEqual(10)
  advance(DELAY.save)
  expect(disk()).toBe(written)
})

test('with autosave held off, typing reaches the disk only on quit', () => {
  const { keeper, type, advance, disk } = setup({ autosave: false })
  type('call the plumber')
  advance(DELAY.saveAtMost + DELAY.poll * 2)
  expect(disk()).toBeUndefined()
  expect(keeper.finish()).toBeUndefined()
  expect(disk()).toBe('call the plumber')
})

test("an untouched page isn't written on quit, so a stale window can't put an older page back; the cursor is", () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'opened')
  const { keeper, editor, disk } = setup({ dir })
  // Another window saved a newer page in the same second, with the same size (no poll has run).
  writeFileSync(join(dir, PAGE), 'newer!')
  editor.at = 3
  expect(keeper.finish()).toBeUndefined()
  expect(disk()).toBe('newer!')
  expect(JSON.parse(readFileSync(join(dir, STATE), 'utf8'))).toEqual({ cursor: 3 })
})

test('a CRLF page keeps its endings through autosave', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'a\r\nb\r\n')
  const { type, advance, disk } = setup({ dir })
  type('c\n')
  advance(DELAY.save)
  expect(disk()).toBe('a\r\nb\r\nc\r\n')
})

test('a failing save says why, retries every 5 s, and quitting is refused until it saves', () => {
  if (process.getuid?.() === 0) return // root writes anywhere
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'old')
  const { keeper, type, advance, disk, events } = setup({ dir })
  chmodSync(dir, 0o500)
  type(' new')
  advance(DELAY.save)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ kind: 'failed' })
  expect(disk()).toBe('old')
  // Retries every 5 s while it fails.
  advance(DELAY.retry)
  expect(events.filter(e => e.kind === 'failed')).toHaveLength(2)
  advance(DELAY.retry)
  expect(events.filter(e => e.kind === 'failed')).toHaveLength(3)
  // Quitting tries once more and says why it can't.
  expect(keeper.finish()).toMatch(/EACCES|permission/i)
  chmodSync(dir, 0o700)
  advance(DELAY.retry)
  expect(disk()).toBe('old new')
  expect(events.at(-1)).toEqual({ kind: 'saved' })
  expect(keeper.finish()).toBeUndefined()
})

test('an outside edit with nothing unsaved reloads the page, and the reload writes nothing back', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { editor, keeper, advance, events, disk, copies } = setup({ dir })
  keeper.watch()
  outsideWrite(dir, 'from nvim')
  advance(DELAY.poll)
  expect(editor.value).toBe('from nvim')
  expect(editor.replaced).toBe(1)
  expect(events).toEqual([{ kind: 'reloaded' }])
  advance(DELAY.saveAtMost * 3)
  expect(disk()).toBe('from nvim')
  expect(copies()).toEqual([])
})

test('an outside edit with unsaved changes keeps ours and copies theirs aside', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const at = new Date('2026-11-30T14:15:02Z')
  const { keeper, type, advance, events, disk, copies, editor } = setup({ dir, clock: () => at })
  keeper.watch()
  type(' and more')
  outsideWrite(dir, 'theirs')
  // The poll comes first here (500 ms debounce restarted just before it).
  advance(DELAY.poll)
  expect(disk()).toBe('ours and more')
  expect(copies()).toEqual(['scratch.20261130T141502Z.md'])
  expect(readFileSync(join(dir, 'scratch.20261130T141502Z.md'), 'utf8')).toBe('theirs')
  expect(events).toEqual([{ kind: 'conflict', copy: 'scratch.20261130T141502Z.md' }])
  expect(editor.replaced).toBe(0)
})

test('an outside edit between polls is copied aside by the autosave, never written over', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { type, advance, disk, copies } = setup({ dir })
  // No poll running at all: only the save's own check can see it.
  type('!')
  outsideWrite(dir, 'theirs, saved a moment ago')
  advance(DELAY.save)
  expect(disk()).toBe('ours!')
  expect(copies()).toHaveLength(1)
  expect(readFileSync(join(dir, copies()[0] ?? ''), 'utf8')).toBe('theirs, saved a moment ago')
})

test('an outside edit in the same mtime tick with the same size is still seen', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'aaaa')
  const { editor, keeper, advance } = setup({ dir })
  keeper.watch()
  // Same size, mtime put back to what it was: only a re-read of a recent file sees it.
  const { mtime } = statSync(join(dir, PAGE))
  writeFileSync(join(dir, PAGE), 'bbbb')
  utimesSync(join(dir, PAGE), mtime, mtime)
  advance(DELAY.poll)
  expect(editor.value).toBe('bbbb')
})

test('a page removed from disk while open is written again from the window', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'keep me')
  const { keeper, advance, disk } = setup({ dir })
  keeper.watch()
  rmSync(join(dir, PAGE))
  advance(DELAY.poll)
  expect(disk()).toBe('keep me')
})

test('read-only: typing is never saved, quitting writes nothing (not even the cursor), and the other window’s saves reload', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'theirs')
  const { keeper, type, advance, disk, editor } = setup({ dir, readOnly: true })
  keeper.watch()
  type(' typed here')
  advance(DELAY.saveAtMost)
  expect(disk()).toBe('theirs')
  expect(keeper.finish()).toBeUndefined()
  expect(existsSync(join(dir, STATE))).toBe(false)
  outsideWrite(dir, 'theirs, saved by the owner')
  advance(DELAY.poll)
  expect(editor.value).toBe('theirs, saved by the owner')
})

test("a page with a byte-order mark, mixed endings or a lone CR isn't rewritten when nothing was typed", () => {
  for (const raw of ['\uFEFFbom', 'a\r\nb\nc', 'a\rb']) {
    const dir = temp()
    writeFileSync(join(dir, PAGE), raw)
    // The editor holds it as the textarea does.
    const { keeper, editor, advance, disk } = setup({ dir })
    editor.value = raw.replace(/^\uFEFF/, '').replaceAll(/\r\n?/g, '\n')
    keeper.changed()
    advance(DELAY.saveAtMost)
    expect(keeper.finish()).toBeUndefined()
    expect(disk()).toBe(raw)
  }
})

test('a dirty save reads the disk even when size and mtime match ours: a sync tool can put an old mtime back', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'base')
  const old = new Date(Date.now() - 60_000)
  utimesSync(join(dir, PAGE), old, old)
  const { type, advance, disk, copies } = setup({ dir })
  type('!')
  writeFileSync(join(dir, PAGE), 'edit')
  utimesSync(join(dir, PAGE), old, old)
  advance(DELAY.save)
  expect(disk()).toBe('base!')
  expect(copies()).toHaveLength(1)
  expect(readFileSync(join(dir, copies()[0] ?? ''), 'utf8')).toBe('edit')
})

test("when theirs is copied but our write fails, retries don't copy it again", () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { keeper, type, advance, copies, events, disk } = setup({ dir })
  keeper.watch()
  type('!')
  outsideWrite(dir, 'theirs')
  // The copy goes in; the page's own write then fails (a full disk after the small copy).
  const failing = spyOn(page, 'writePage').mockImplementation(() => {
    throw new Error('ENOSPC: no space left on device')
  })
  try {
    advance(DELAY.save + DELAY.retry * 3 + DELAY.poll * 4)
    expect(copies()).toHaveLength(1)
    expect(events.filter(e => e.kind === 'conflict')).toHaveLength(1)
    expect(events.filter(e => e.kind === 'failed').length).toBeGreaterThanOrEqual(3)
  } finally {
    failing.mockRestore()
  }
  advance(DELAY.retry)
  expect(disk()).toBe('ours!')
  expect(copies()).toHaveLength(1)
  // The save that finally works names the copy again, since the failure line replaced it.
  expect(events.at(-1)).toEqual({ kind: 'conflict', copy: copies()[0] ?? '' })
})

test('a writer that replaces ours between the rename and the read-back is copied aside before quitting', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { keeper, type, copies, disk } = setup({ dir })
  type('!')
  const real = page.writePage
  let clashes = 1
  const spy = spyOn(page, 'writePage').mockImplementation((d, text) => {
    real(d, text)
    // Another editor's save lands just after ours, once.
    if (clashes-- > 0) writeFileSync(join(dir, PAGE), 'their late save')
  })
  try {
    expect(keeper.finish()).toBeUndefined()
  } finally {
    spy.mockRestore()
  }
  expect(disk()).toBe('ours!')
  expect(copies()).toHaveLength(1)
  expect(readFileSync(join(dir, copies()[0] ?? ''), 'utf8')).toBe('their late save')
})

test('a page that keeps changing under every save is a failed save, so quitting asks', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { keeper, type } = setup({ dir })
  type('!')
  const real = page.writePage
  let n = 0
  const spy = spyOn(page, 'writePage').mockImplementation((d, text) => {
    real(d, text)
    writeFileSync(join(dir, PAGE), `their save ${n++}`)
  })
  try {
    expect(keeper.finish()).toMatch(/kept changing/)
  } finally {
    spy.mockRestore()
  }
})

// An editor that saves in place (truncate, then write: Obsidian, nvim with backupcopy=yes),
// caught between its two parts.
test('a page written in two parts with a save between them never becomes a short conflict copy', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { type, advance, disk, copies, events } = setup({ dir })
  type('!')
  const fd = openSync(join(dir, PAGE), 'w')
  try {
    writeSync(fd, 'their first part')
    advance(DELAY.save)
    expect(disk()).toBe('ours!')
    writeSync(fd, ', and their second')
  } finally {
    closeSync(fd)
  }
  expect(copies()).toHaveLength(1)
  expect(readFileSync(join(dir, copies()[0] ?? ''), 'utf8')).toBe('their first part, and their second')
  expect(events).toEqual([{ kind: 'conflict', copy: copies()[0] ?? '' }])
})

test('a page that changes while the save reads it is read again, and the copy is the whole of theirs', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { type, advance, disk, copies } = setup({ dir })
  type('!')
  outsideWrite(dir, 'their first part')
  const real = page.readPageSteady
  // Their second part lands during the save's first read, once.
  let pending = true
  const attempts: number[] = []
  const spy = spyOn(page, 'readPageSteady').mockImplementation((d, tries) =>
    real(d, tries, attempt => {
      attempts.push(attempt)
      if (pending) appendFileSync(join(dir, PAGE), ', and their second')
      pending = false
    }),
  )
  // Hard links refused, so the copy is made from the bytes read: only reading again makes it whole.
  const link = spyOn(page, 'linkConflictCopy').mockImplementation(() => undefined)
  try {
    advance(DELAY.save)
  } finally {
    spy.mockRestore()
    link.mockRestore()
  }
  expect(disk()).toBe('ours!')
  expect(copies()).toHaveLength(1)
  expect(readFileSync(join(dir, copies()[0] ?? ''), 'utf8')).toBe('their first part, and their second')
  // The save's read was made twice (the second after the stamp moved), then the read-back once.
  expect(attempts).toEqual([1, 2, 1])
})

test('a linked copy whose page then fails to write gets a file of its own, so their next save in place leaves it alone', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { type, advance, disk, copies } = setup({ dir })
  type('!')
  outsideWrite(dir, 'theirs')
  const failing = spyOn(page, 'writePage').mockImplementation(() => {
    throw new Error('ENOSPC: no space left on device')
  })
  try {
    advance(DELAY.save)
  } finally {
    failing.mockRestore()
  }
  expect(copies()).toHaveLength(1)
  const copy = join(dir, copies()[0] ?? '')
  expect(statSync(copy).ino).not.toBe(statSync(join(dir, PAGE)).ino)
  // Their next save, in place through the page.
  writeFileSync(join(dir, PAGE), 'theirs, saved again')
  expect(readFileSync(copy, 'utf8')).toBe('theirs')
  advance(DELAY.retry)
  expect(disk()).toBe('ours!')
})

test('a read-back that keeps changing fails the save, and the retry takes the page as ours, not as a clash', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { type, advance, disk, copies, events } = setup({ dir })
  type('!')
  const real = page.readPageSteady
  const write = page.writePage
  let written = false
  let throws = 1
  const writes = spyOn(page, 'writePage').mockImplementation((d, text) => {
    write(d, text)
    written = true
  })
  // Only the read-back just after our write keeps changing, once.
  const reads = spyOn(page, 'readPageSteady').mockImplementation((d, tries, reading) => {
    if (written && throws-- > 0) {
      throw new Error('the page kept changing on disk while reading it')
    }
    return real(d, tries, reading)
  })
  try {
    advance(DELAY.save)
    expect(events.at(-1)?.kind).toBe('failed')
    advance(DELAY.retry)
  } finally {
    writes.mockRestore()
    reads.mockRestore()
  }
  expect(disk()).toBe('ours!')
  expect(copies()).toEqual([])
  expect(events.at(-1)).toEqual({ kind: 'saved' })
})

test('a page still changing after every read is neither copied nor written over: the save fails, so quitting asks', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { keeper, type, copies, events } = setup({ dir })
  type('!')
  outsideWrite(dir, 'theirs')
  const real = page.readPageSteady
  const spy = spyOn(page, 'readPageSteady').mockImplementation((d, tries) => real(d, tries, () => appendFileSync(join(dir, PAGE), '.')))
  try {
    expect(keeper.finish()).toMatch(/kept changing/)
  } finally {
    spy.mockRestore()
  }
  expect(readFileSync(join(dir, PAGE), 'utf8')).toBe('theirs...')
  expect(copies()).toEqual([])
  expect(events.at(-1)?.kind).toBe('failed')
})

test('a poll that finds the page still being written leaves the window alone, and the next poll reloads it whole', () => {
  const dir = temp()
  writeFileSync(join(dir, PAGE), 'ours')
  const { keeper, advance, editor } = setup({ dir })
  keeper.watch()
  outsideWrite(dir, 'theirs')
  const real = page.readPageSteady
  const spy = spyOn(page, 'readPageSteady').mockImplementation((d, tries) => real(d, tries, () => appendFileSync(join(dir, PAGE), '.')))
  try {
    advance(DELAY.poll)
    expect(editor.value).toBe('ours')
    expect(editor.replaced).toBe(0)
  } finally {
    spy.mockRestore()
  }
  advance(DELAY.poll)
  expect(editor.value).toBe('theirs...')
})

test('stop leaves no timer running', () => {
  const { keeper, type, advance, disk } = setup()
  keeper.watch()
  type('x')
  keeper.stop()
  advance(60_000)
  expect(disk()).toBeUndefined()
})
