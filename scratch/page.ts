// The scratch page on disk (SPEC §14.3): `scratch.md` and the cursor's `.scratch.state.json`, in a
// folder of their own, apart from the notes, so neither the folder adapter nor the hub sees them.

import {
  chmodSync,
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export const PAGE = 'scratch.md'
export const STATE = '.scratch.state.json'

type Env = Record<string, string | undefined>

// $OSTRAKON_SCRATCH_DIR, else $XDG_DATA_HOME/ostrakon/scratch, else ~/.local/share/ostrakon/scratch.
// An empty or relative XDG_DATA_HOME is ignored, as the XDG spec says.
export const scratchDir = (env: Env, home: string) => {
  if (env.OSTRAKON_SCRATCH_DIR) return env.OSTRAKON_SCRATCH_DIR
  const data = env.XDG_DATA_HOME?.startsWith('/') ? env.XDG_DATA_HOME : join(home, '.local/share')
  return join(data, 'ostrakon', 'scratch')
}

// The page as it is on disk, or undefined when there's none. Any other failure (a folder in its
// place, no permission) is thrown: opening an empty page over one that exists would lose it.
export const readPageIfThere = (dir: string) => {
  try {
    return readFileSync(join(dir, PAGE), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}
export const readPage = (dir: string) => readPageIfThere(dir) ?? ''

// The page read through one open file, with its stamp: a page whose size, mtime or ctime differ
// before and after the read, or whose bytes don't match its size, was being written while we read
// it (an editor that saves in place truncates, then writes), so it's read again. Still changing
// after `tries` reads, it's an error: the save waits for its retry rather than act on half a page.
// Undefined when there's no page. `reading` runs between the first stamp and the read, for tests.
export type Read = { page: string; stamp: Stamp }
export const readPageSteady = (dir: string, tries = 3, reading?: (attempt: number) => void): Read | undefined => {
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    let fd: number
    try {
      fd = openSync(join(dir, PAGE), 'r')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw e
    }
    try {
      const before = fstatSync(fd)
      reading?.(attempt)
      const bytes = readFileSync(fd)
      const after = fstatSync(fd)
      if (bytes.length === after.size && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs)
        return { page: bytes.toString('utf8'), stamp: { size: after.size, mtimeMs: after.mtimeMs } }
    } finally {
      closeSync(fd)
    }
  }
  throw new Error('the page kept changing on disk while reading it')
}

// The page's size and mtime, through a symlink to the file it names; undefined when there's none.
export type Stamp = { size: number; mtimeMs: number }
export const statPage = (dir: string): Stamp | undefined => {
  try {
    const { size, mtimeMs } = statSync(join(dir, PAGE))
    return { size, mtimeMs }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

// Where the cursor was left, as an offset into the page. Missing or unreadable state is no error:
// the cursor then starts at the top.
export const readCursor = (dir: string, text: string) => {
  try {
    const state = JSON.parse(readFileSync(join(dir, STATE), 'utf8')) as { cursor?: unknown }
    const at = state.cursor
    return typeof at === 'number' && Number.isInteger(at) && at >= 0 ? Math.min(at, text.length) : 0
  } catch {
    return 0
  }
}

// A temp file in the same folder, then one rename over the old file (SPEC §6.2), so a crash
// mid-write leaves the old page whole. A page that is a symlink (into a notes vault, say) is
// written where it points, so the link stays; the file keeps its permissions, and a new one is
// the owner's alone (0600).
// A symlink's file, even one that's gone for now: a page written again after its file went stays a
// link, rather than a file put in the link's place.
const target = (path: string) => {
  try {
    if (!lstatSync(path).isSymbolicLink()) return path
  } catch {
    return path
  }
  try {
    return realpathSync(path)
  } catch {
    // A chain of links ending at a missing file: followed to its end, so no link in it is replaced.
    let at = path
    for (let hops = 0; hops < 40; hops += 1) {
      try {
        if (!lstatSync(at).isSymbolicLink()) return at
      } catch {
        return at
      }
      at = resolve(dirname(at), readlinkSync(at))
    }
    throw new Error(`too many symlinks at ${path}`)
  }
}

// Written and flushed to the disk before it's renamed into place, and the folder flushed after, so
// a power cut leaves the old page or the new one, never an empty file.
const writeDurably = (path: string, data: string, mode: number, flag: string) => {
  const fd = openSync(path, flag, mode)
  try {
    writeSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

const syncFolder = (dir: string) => {
  try {
    const fd = openSync(dir, 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
  } catch {
    // Some systems can't open or flush a folder; the rename itself is still atomic.
  }
}

const writeAtomic = (dir: string, name: string, data: string) => {
  // The folder too is the owner's alone when it's made here.
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let path = join(dir, name)
  let mode = 0o600
  try {
    path = target(path)
    mode = statSync(path).mode & 0o777
  } catch (e) {
    // No file yet (or a link to one that's gone): a new file. Anything else is the write's to report.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  try {
    writeDurably(tmp, data, mode, 'wx')
    chmodSync(tmp, mode)
    renameSync(tmp, path)
    syncFolder(dirname(path))
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

// The editor holds lines with \n alone, as the textarea does: it turns \r\n and a lone \r into \n
// and drops a leading byte-order mark. The page's text is compared in that form, so a page with
// any of these isn't taken as changed when nothing was typed. A page saved with CRLF endings
// throughout keeps them, and one with a byte-order mark keeps it; mixed endings become \n.
const BOM = '\uFEFF'
const usesCrlf = (onDisk: string) => onDisk.includes('\r\n') && !/(^|[^\r])\n/.test(onDisk) && !/\r(?!\n)/.test(onDisk)
export const forEditor = (onDisk: string) => (onDisk.startsWith(BOM) ? onDisk.slice(1) : onDisk).replaceAll(/\r\n?/g, '\n')
// The text as it goes to disk, in the line endings of the page last read or written.
export const forDisk = (text: string, onDisk: string) => `${onDisk.startsWith(BOM) ? BOM : ''}${usesCrlf(onDisk) ? text.replaceAll('\n', '\r\n') : text}`

// The page exactly as given (no front matter, no added newline).
export const writePage = (dir: string, page: string) => writeAtomic(dir, PAGE, page)

// Where the cursor was left, beside the page.
export const writeCursor = (dir: string, cursor: number) => writeAtomic(dir, STATE, `${JSON.stringify({ cursor })}\n`)

// `scratch.20261130T141502Z.md`: a UTC stamp with no colons, which some sync tools refuse.
export const conflictName = (at: Date, n = 1) =>
  `scratch.${at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replaceAll(/[-:]/g, '')}${n > 1 ? `-${n}` : ''}.md`

// Puts a conflict copy next to the page (next to the file a symlinked page points to, where that
// editor sees it) under the first name nothing holds yet: `place` must never replace a file, and
// throws EEXIST when the name is taken. Returns its name, or its path when it isn't in `dir`.
const placeConflictCopy = (dir: string, at: Date, place: (path: string) => void) => {
  const home = dirname(target(join(dir, PAGE)))
  for (let n = 1; ; n += 1) {
    const name = conflictName(at, n)
    const path = join(home, name)
    try {
      place(path)
      syncFolder(home)
      return home === dir ? name : path
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 99) throw e
    }
  }
}

// The conflict copy as a hard link to the other editor's file itself, not a copy of its bytes: an
// editor that saves in place and is still writing when ours goes over the page finishes its write
// into the copy, so the copy ends up whole rather than as the half we read. Undefined when it
// can't be linked (no hard links on this filesystem, the page gone since it was read): the caller
// then writes the bytes it read.
export const linkConflictCopy = (dir: string, at: Date) => {
  const file = target(join(dir, PAGE))
  try {
    return placeConflictCopy(dir, at, path => linkSync(file, path))
  } catch {
    return undefined
  }
}

// Gives a linked conflict copy a file of its own, holding what the shared file holds now: for a
// copy whose page then couldn't be written, so the other editor's next save in place no longer
// changes the copy too. `copy` is what linkConflictCopy returned.
export const detachConflictCopy = (dir: string, copy: string) => {
  const path = isAbsolute(copy) ? copy : join(dir, copy)
  const home = dirname(path)
  const tmp = join(home, `.scratch.conflict.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  try {
    writeDurably(tmp, readFileSync(path, 'utf8'), 0o600, 'wx')
    renameSync(tmp, path)
    syncFolder(home)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

// A copy of another editor's version of the page, from its bytes: a temp file, then a hard link,
// which never replaces a file that's there. A filesystem without hard links (exFAT, some FUSE
// mounts) gets an exclusive create instead, which never replaces one either, though a crash
// mid-write can leave the copy short.
export const writeConflictCopy = (dir: string, page: string, at: Date) => {
  const home = dirname(target(join(dir, PAGE)))
  const tmp = join(home, `.scratch.conflict.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  writeDurably(tmp, page, 0o600, 'wx')
  let canLink = true
  try {
    return placeConflictCopy(dir, at, path => {
      if (canLink) {
        try {
          linkSync(tmp, path)
          return
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw e
          canLink = false
        }
      }
      writeDurably(path, page, 0o600, 'wx')
    })
  } finally {
    rmSync(tmp, { force: true })
  }
}
