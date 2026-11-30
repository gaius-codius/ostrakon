// The scratch page on disk (SPEC §14.3): `scratch.md` and the cursor's `.scratch.state.json`, in a
// folder of their own, apart from the notes, so neither the folder adapter nor the hub sees them.

import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

// The page as it was saved, or empty when there's none yet. Any other failure (a folder in its
// place, no permission) is thrown: opening an empty page over one that exists would lose it on quit.
export const readPage = (dir: string) => {
  try {
    return readFileSync(join(dir, PAGE), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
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
const forDisk = (text: string, onDisk: string) => (usesCrlf(onDisk) ? text.replaceAll('\n', '\r\n') : text)

// The page exactly as typed (no front matter, no added newline), then the cursor beside it.
// `onDisk` is the page as it was opened: an untouched page isn't written at all, so quitting a
// window left open never puts back an older page over a newer one saved since.
export const savePage = (dir: string, text: string, cursor: number, onDisk?: string) => {
  const page = onDisk === undefined ? text : forDisk(text, onDisk)
  if (page !== onDisk) writeAtomic(dir, PAGE, page)
  writeAtomic(dir, STATE, `${JSON.stringify({ cursor })}\n`)
}
