// The scratch page on disk (SPEC §14.3): `scratch.md` and the cursor's `.scratch.state.json`, in a
// folder of their own, apart from the notes, so neither the folder adapter nor the hub sees them.

import {
  chmodSync,
  closeSync,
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
import { basename, dirname, join, resolve } from 'node:path'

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

// A copy of another editor's version of the page next to it (next to the file a symlinked page
// points to, where that editor sees it), under a name nothing holds yet: a temp file, then a hard
// link, which never replaces a file that's there. A filesystem without hard links (exFAT, some
// FUSE mounts) gets an exclusive create instead, which never replaces one either, though a crash
// mid-write can leave the copy short. Returns its name, or its path when it isn't in `dir`.
export const writeConflictCopy = (dir: string, page: string, at: Date) => {
  const home = dirname(target(join(dir, PAGE)))
  const tmp = join(home, `.scratch.conflict.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  writeDurably(tmp, page, 0o600, 'wx')
  let canLink = true
  try {
    for (let n = 1; ; n += 1) {
      const name = conflictName(at, n)
      const path = join(home, name)
      try {
        if (canLink) linkSync(tmp, path)
        else writeDurably(path, page, 0o600, 'wx')
        syncFolder(home)
        return home === dir ? name : path
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (canLink && code !== 'EEXIST') {
          canLink = false
          n -= 1
          continue
        }
        if (code !== 'EEXIST' || n >= 99) throw e
      }
    }
  } finally {
    rmSync(tmp, { force: true })
  }
}
