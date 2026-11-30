// The scratch page on disk (SPEC §14.3): `scratch.md` and the cursor's `.scratch.state.json`, in a
// folder of their own, apart from the notes, so neither the folder adapter nor the hub sees them.

import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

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
const writeAtomic = (dir: string, name: string, data: string) => {
  // The folder too is the owner's alone when it's made here.
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let path = join(dir, name)
  let mode = 0o600
  try {
    if (lstatSync(path).isSymbolicLink()) path = realpathSync(path)
    mode = statSync(path).mode & 0o777
  } catch (e) {
    // No file yet (or a link to one that's gone): a new file. Anything else is the write's to report.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  try {
    writeFileSync(tmp, data, { mode })
    chmodSync(tmp, mode)
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

// The editor holds lines with \n alone. A page saved with CRLF endings throughout keeps them.
const usesCrlf = (onDisk: string) => onDisk.includes('\r\n') && !/(^|[^\r])\n/.test(onDisk)
export const forEditor = (onDisk: string) => (usesCrlf(onDisk) ? onDisk.replaceAll('\r\n', '\n') : onDisk)
// The text as it goes to disk, in the line endings of the page last read or written.
export const forDisk = (text: string, onDisk: string) => (usesCrlf(onDisk) ? text.replaceAll('\n', '\r\n') : text)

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

// A copy of another editor's version of the page next to it, under a name nothing holds yet: a
// temp file, then a hard link, which never replaces a file that's there. Returns the name.
export const writeConflictCopy = (dir: string, page: string, at: Date) => {
  const tmp = join(dir, `.scratch.conflict.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`)
  writeFileSync(tmp, page, { mode: 0o600 })
  try {
    for (let n = 1; ; n += 1) {
      const name = conflictName(at, n)
      try {
        linkSync(tmp, join(dir, name))
        return name
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n >= 99) throw e
      }
    }
  } finally {
    rmSync(tmp, { force: true })
  }
}
