// Note storage: one Markdown file per note under <root>/notes/ (SPEC §6).
//
// - Writes go to a temp file of their own and are renamed into place, so a reader never sees half
//   a note and two writers never share a staging file.
// - A file that won't parse is reported and skipped. Nothing is ever written over it, and a
//   change to a note whose file won't parse is refused rather than guessed at.
// - Changing a note takes a per-note lock (an atomic mkdir) across sessions and reads every copy
//   of the note fresh under it, so a change always applies on top of the newest copy.
// - In one session, polls and writes run one at a time, so a poll can't roll back a write.
// - Other sessions, Obsidian and sync adapters change files underneath us; a poll of the
//   directory listing re-reads what changed, recently touched files again on the next poll (coarse
//   mtimes), and everything once a minute.
// - The session's view ($.state notes) is always rebuilt from what's on disk, merged by id.
// - What only the folder adapter's mirror needs (files named after their notes, conflict copies
//   folded, files that go read as deletes, notes taken out of the folder) is a layer over this
//   store: src/mirror.ts.

import type { Note, NoteProblem } from '../types'
import { parseNote, serializeNote } from './frontmatter'
import { mergeAll, nextStamp, winner } from './merge'
import { fingerprint, hashOf } from './sync/core'
import { ulid, ulidOf } from './ulid'

// What the store needs from the engine. The hooks module builds it from $ (a mod may only pass $
// to functions in its own file); tests build it over an in-memory directory.
// The machine's own records (memos, sync caches, the doctor's report): ~/.cache/ostrakon, or
// OSTRAKON_CACHE, which keeps a test session's apart from the person's. Never the locks: they guard
// the notes, so every session on the machine takes them in one place, whatever its cache.
export const cacheDirOf = (env: { home?: string; cache?: string }) =>
  (env.cache || `${(env.home ?? '').replace(/\/+$/, '')}/.cache/ostrakon`).replace(/\/+$/, '')

export type StoreIO = {
  env: { dir?: string; home?: string; cache?: string }
  read: (path: string) => Promise<string>
  write: (path: string, text: string) => Promise<void>
  list: (dir: string) => Promise<readonly { name: string; kind: string; size: number; mtimeMs: number }[]>
  exists: (path: string) => Promise<boolean>
  stat: (path: string) => Promise<{ size: number; mtimeMs: number }>
  // Atomic rename on one filesystem; resolves the exit code and stderr.
  move: (from: string, to: string) => Promise<{ exitCode: number; stderr: string }>
  // Atomic create-if-absent of a directory: true when this call created it.
  mkdir: (path: string) => Promise<boolean>
  // Moves a file to a name nothing holds, never over one that's there (a hard link, then the old
  // name removed); true when it moved.
  place: (from: string, to: string) => Promise<boolean>
  // Removes an empty directory, or one file; true when it's gone.
  rmdir: (path: string) => Promise<boolean>
  remove: (path: string) => Promise<boolean>
  // Creates a directory and its parents; true when it exists afterwards.
  mkdirs: (path: string) => Promise<boolean>
  hostname: () => Promise<string>
  // This Claude Code process, and a process on this machine: running (with its start time; pid
  // plus start time names one process for good, even after its pid is reused), confirmed gone,
  // or undefined when it couldn't be told. Only a confirmed exit frees a lock, or for an owner in
  // another process namespace, time (FOREIGN_LOCK_MS).
  processId: () => Promise<number | undefined>
  processState: (pid: number) => Promise<ProcessState | undefined>
  // The process namespace this session's process ids mean anything in (`spaceOf`): a container has
  // its own. Undefined when it can't be told.
  processSpace: () => Promise<string | undefined>
  // A note for the debug log: something went wrong that nothing could act on.
  warn: (text: string) => void
  now: () => Promise<number>
  sleep: (ms: number) => Promise<void>
  // The session's view ($.state): what's shown, and replacing it.
  shown: () => Promise<{ notes: Record<string, Note>; problems: readonly NoteProblem[] }>
  publish: (notes: Record<string, Note>, problems: NoteProblem[]) => Promise<void>
}

// `started` is `ps -o lstart=` as the caller's own time zone and locale print it (every version's
// `owner` file holds it); `utc` the same in UTC and the C locale, which no setting changes (the
// `owner.v2` file holds it). A caller that can't give `utc` writes no `owner.v2`.
export type ProcessState = { isRunning: true; started: string; utc?: string } | { isRunning: false }

// How a process's start is asked for, in `utc`'s form: `ps` with this added to its environment.
export const PS_UTC_ENV = { TZ: 'UTC', LC_ALL: 'C' } as const

// `ps -o lstart= -p <pid>`'s answer as a start time: running (spaces made dashes, so it's one word
// in an owner file), confirmed gone (procps exits 1 with no output for a pid that doesn't exist), or
// undefined when it can't be told.
export const lstartOf = (exitCode: number, stdout: string, stderr: string) => {
  const started = stdout.trim().replaceAll(/\s+/g, '-')
  if (exitCode === 0 && started !== '') return { isRunning: true as const, started }
  if (exitCode === 1 && started === '' && stderr.trim() === '') return { isRunning: false as const }
  return undefined
}

// A process namespace's name, from what /proc/self/ns/pid links to (`pid:[4026531836]`); a system
// with no /proc has none, and all its processes see each other: `-`. Undefined when it can't be told.
export const NO_SPACE = '-'
export const spaceOf = (link: string | undefined, hasProc: boolean) => /^pid:\[(\d+)\]$/.exec(link?.trim() ?? '')?.[1] ?? (hasProc ? undefined : NO_SPACE)

export class StorageError extends Error {}

// A folder this machine has had notes in is missing or empty (a drive not mounted leaves either):
// nothing is read from it as deletes, made or written there until it's back (SPEC §6.2).
export class FolderAway extends StorageError {}

// Why a folder is away: `what` names it, `dir` is its path.
export const awayText = (what: string, dir: string, isThere: boolean) => `${what} ${isThere ? 'empty' : 'missing'}: ${dir}`
// What to do about it, where there's room to say.
export const AWAY_HELP = 'If its drive is mounted and you mean to start over there, make the folder and put any file in it.'

// This machine's memory of a notes folder (`dir` as the store resolves it), and whether a memory
// file's text says the folder has held notes. One that can't be read counts as used: when in
// doubt, don't make a folder.
export const memoPathOf = (env: { home?: string; cache?: string }, dir: string) => `${cacheDirOf(env)}/seen-${hashOf(dir)}.json`
export const saysUsed = (text: string, dir: string) => {
  try {
    const memo = JSON.parse(text) as { dir?: unknown; isUsed?: unknown }
    return memo.dir === dir && memo.isUsed === true
  } catch {
    return true
  }
}

export type NewNote = Pick<Note, 'text' | 'by' | 'project'> & Partial<Pick<Note, 'status' | 'context'>>

// Files modified this recently are read again on the next poll: a second write within one mtime
// tick (coarse on some filesystems) with the same size would otherwise go unseen.
const RECENT_MS = 3000
// Every this many polls, every file is read again whatever its listing says.
const FULL_RESCAN_EVERY = 30
// A lock directory with no owner file is left by a crash between creating it and naming the owner
// (microseconds), or by a process that stalled there, which gives up naming it well before this.
const OWNERLESS_LOCK_MS = 60_000
const NAMING_MS = 10_000
// A lock from another process namespace (a container, or the machine outside this one) can't be
// judged by its process id: `ps` here says a live owner is gone. It's freed only once it's older
// than this, long past any change to a note, and has then been seen held by the same owner on this
// many more tries: after a suspend it's old at once, but its owner carries on as this process does.
const FOREIGN_LOCK_MS = 60_000
const FOREIGN_LOCK_POLLS = 40
// A longer gap between two tries than this (a suspend in the middle of a wait) starts the count again.
const FOREIGN_LOCK_GAP_MS = 10_000
// What `owner.v2` says for a namespace that couldn't be told: never the same as anyone's.
const UNKNOWN_SPACE = '?'
// The second owner file's format (`owner.v2`): this line, then `<token> <pid> <utc start> <process
// namespace>`; format 2, still read, had no namespace. Older
// versions read only `owner`, in their own time zone; this one reads `owner.v2` first, so two
// processes in different time zones agree about a live owner (#210). A lock whose `owner.v2` names
// another version is taken as live: never cleared on a guess.
const LOCK_FORMAT = 'ostrakon-lock 3'
const LOCK_FORMAT_NO_SPACE = 'ostrakon-lock 2'
const LOCK_ATTEMPTS = 120
const LOCK_WAIT_MS = 25

const isNoteFile = (name: string) => name.endsWith('.md') && !name.startsWith('.')

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

type Seen = { id: string; updated: string; print: string }

// v: the memory's format. Files remembered under another one are dropped (their fingerprints were
// taken another way), and so are a layer's parts; whether the folder was used is kept.
type Memo = { v: number; dir: string; isUsed: boolean; files: Record<string, Seen>; [part: string]: unknown }
const MEMO_VERSION = 2

// A memory file that says only that the folder has held notes (for `ostrakon jot`).
export const usedMemo = (dir: string) => JSON.stringify({ v: MEMO_VERSION, dir, isUsed: true, files: {} } satisfies Memo)

export const randomTag = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')

// One retry: a writer that doesn't rename into place (an editor, a sync client) may be mid-write.
export const readFile = async (io: StoreIO, path: string): Promise<{ note: Note; raw: string }> => {
  try {
    const raw = await io.read(path)
    return { note: parseNote(raw), raw }
  } catch {
    await io.sleep(50)
    const raw = await io.read(path)
    return { note: parseNote(raw), raw }
  }
}

// Ids name files and lock directories, so they're held to a safe alphabet (parseNote checks too).
const SAFE_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$/

export type Lock = { path: string; token: string }

// What a lock's owner files say: `owner` for every version, `owner.v2` for this one.
type Owner = { v1: string; v2: string | undefined }

// Where a store keeps its notes and locks. By default the notes sit in <root>/notes; with
// `notesFolder` empty, in the folder itself. `lockSpace` puts the locks apart from the notes
// folder's, named `<lockSpace>.<folder tag>` after the folder as resolved, so every spelling of one
// folder shares its locks; the dot keeps the name apart from note ids, which name the notes
// folder's locks.
// `guarded` names the folder in messages, and pauses the store while a folder that held notes is
// missing or empty (FolderAway); without it, a missing folder is an empty one.
export type Layout = { notesFolder?: string; lockSpace?: string; guarded?: string; within?: (io: StoreIO) => Promise<void> }

// What a layer over the store (the mirror, src/mirror.ts) hooks into the points only it can decide.
// The notes folder uses none.
export type StoreHooks = {
  // A file stopped holding a note it was known to hold, other than by this store's own doing: it
  // went, or (`isTaken`) it holds another note now.
  lost?: (file: string, held: { id: string; updated: string }, isTaken: boolean) => void
  // Writes the first file of a note taken in from elsewhere that has none here yet, under its lock;
  // without it, that's <id>.md.
  writeFirst?: (io: StoreIO, note: Note, lock: Lock) => Promise<Note>
  // A part of the memory file of the layer's own, kept under `name` beside the files' revisions.
  memo?: MemoPart
}

export type MemoPart = {
  name: string
  // Takes in what the memory file holds under the name: anything, or nothing.
  recall: (saved: unknown) => void
  // A snapshot of what's changed since the last save: whether anything has (`isPending`), laying it
  // over what the file holds now (`over`), and marking it saved once the file is written (`done`).
  saving: () => { isPending: boolean; over: (saved: unknown) => unknown; done: () => void }
}

// A store and its insides. `store` is what the hooks module and the sync core use; the rest is for
// a layer that composes the store (src/mirror.ts), and keeps to the store's own rules: polls and
// writes inside `serial`, changes to a note under its lock (`withLock`), reading every copy fresh.
export const storeKit = (notesDir?: string, layout: Layout = {}, hooks: StoreHooks = {}) => {
  const notesFolder = layout.notesFolder ?? 'notes'
  let root = ''
  let host = ''
  let pid: number | undefined | null = null
  let space: string | undefined
  // Lock path → its owner in another process namespace, when this session first saw it, and the tries
  // that saw it once it was old.
  const foreign = new Map<string, { token: string; since: number; polls: number; at: number }>()
  let polls = 0
  const seen = new Map<string, { mtimeMs: number; size: number }>() // file → listing entry last read
  const parsed = new Map<string, Note>() // file → its note, as read or written
  const broken = new Map<string, string>() // file → why it didn't parse
  const recent = new Set<string>() // files to read again on the next poll
  // file → the copy it held before an edit in place was promoted, until the promotion is written.
  const baseline = new Map<string, Note>()
  // file → the revision last seen in it, kept on this machine between sessions
  // (~/.cache/ostrakon/seen-<folder>.json): an edit made while no session ran (Obsidian, Dropbox
  // carrying another machine's Obsidian edit) is still told from the revision it changed.
  const remembered = new Map<string, Seen>()
  // What changed since the last save: a file's revision, or null for a file gone.
  const pending = new Map<string, Seen | null>()
  let isRecalled = false
  let isUsed = false
  let isUsePending = false
  let isAway = false

  // Polls and writes in this session run one after another.
  let tail: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work, work)
    tail = run.catch(() => undefined)
    return run
  }

  const dirOf = (io: StoreIO) => {
    if (root === '') {
      const home = io.env.home ?? ''
      const chosen = io.env.dir || notesDir || `${home}/.local/share/ostrakon`
      root = chosen.replace(/^~(?=\/)/, home).replace(/\/+$/, '')
    }
    return notesFolder === '' ? root : `${root}/${notesFolder}`
  }

  // The folder the store was pointed at: <root>/notes holds the notes, or the folder itself does.
  const rootOf = (io: StoreIO) => {
    dirOf(io)
    return root
  }

  const hostName = async (io: StoreIO) => {
    if (host === '') host = (await io.hostname().catch(() => '')).trim() || 'unknown'
    return host
  }

  const processId = async (io: StoreIO) => {
    if (pid === null) pid = await io.processId().catch(() => undefined)
    return pid
  }

  // Asked again until it's told: a process never changes its namespace.
  const spaceHere = async (io: StoreIO) => {
    space ??= await io.processSpace().catch(() => undefined)
    return space
  }

  // The memory file names its folder, so two folders whose names hash alike never share one.
  const memoPath = (io: StoreIO) => memoPathOf(io.env, dirOf(io))

  const memoOn = async (io: StoreIO): Promise<Memo> => {
    const empty: Memo = { v: MEMO_VERSION, dir: dirOf(io), isUsed: false, files: {} }
    if (!(await io.exists(memoPath(io)).catch(() => false))) return empty
    try {
      const memo = JSON.parse(await io.read(memoPath(io))) as Partial<Memo>
      if (memo.dir !== empty.dir) return empty
      if (memo.v !== MEMO_VERSION) return { ...empty, isUsed: memo.isUsed === true }
      const files = Object.fromEntries(
        Object.entries(memo.files ?? {}).filter(
          ([, value]) => typeof value?.id === 'string' && typeof value.updated === 'string' && typeof value.print === 'string',
        ),
      )
      const part = hooks.memo ? { [hooks.memo.name]: memo[hooks.memo.name] } : {}
      return { ...empty, isUsed: memo.isUsed === true, files, ...part }
    } catch {
      return empty
    }
  }

  const recall = async (io: StoreIO) => {
    if (isRecalled) return
    isRecalled = true
    const memo = await memoOn(io)
    for (const [file, value] of Object.entries(memo.files)) if (!remembered.has(file)) remembered.set(file, value)
    hooks.memo?.recall(memo[hooks.memo.name])
  }

  // By the file's bytes, not the note as read: a change in how notes are written never makes an
  // unchanged file look edited.
  const remember = (file: string, note: Note, raw: string) => {
    const before = remembered.get(file)
    const print = hashOf(raw)
    if (before?.print === print && before.updated === note.updated && before.id === note.id) return
    const value = { id: note.id, updated: note.updated, print }
    remembered.set(file, value)
    pending.set(file, value)
  }

  // `isOurs`: this store removed the file itself (a layer retiring or tidying it), which is no news.
  const forget = (file: string, isOurs = false) => {
    const was = remembered.get(file)
    if (!remembered.delete(file)) return
    pending.set(file, null)
    if (was && !isOurs) hooks.lost?.(file, { id: was.id, updated: was.updated }, false)
  }

  const isBroken = (file: string) => broken.has(file)

  // Only what this session saw change goes into the file, over what other sessions saved there, so
  // a session never puts back an older view of files it hasn't looked at since. What couldn't be
  // saved is tried again with the next save.
  const persist = async (io: StoreIO) => {
    const part = hooks.memo?.saving()
    if (pending.size === 0 && !part?.isPending && !isUsePending) return
    const path = memoPath(io)
    const saving = new Map(pending)
    try {
      const memo = await memoOn(io)
      for (const [file, value] of saving) {
        if (value === null) delete memo.files[file]
        else memo.files[file] = value
      }
      if (hooks.memo && part) memo[hooks.memo.name] = part.over(memo[hooks.memo.name])
      memo.isUsed = memo.isUsed || isUsePending
      const tmp = `${path}.${randomTag()}.tmp`
      if (!(await io.mkdirs(path.replace(/\/[^/]+$/, '')))) throw new Error('no cache folder')
      await io.write(tmp, JSON.stringify(memo))
      const moved = await io.move(tmp, path)
      if (moved.exitCode !== 0) {
        await io.remove(tmp)
        throw new Error(moved.stderr.trim() || 'rename failed')
      }
      for (const [file, value] of saving) if (pending.get(file) === value) pending.delete(file)
      part?.done()
      isUsePending = false
    } catch (error) {
      io.warn(`remembering what ${dirOf(io)} held: ${message(error)}`)
    }
  }

  // Whether this machine has ever had notes in the folder (a mirror that's gone missing since isn't
  // made again empty: SPEC §7.2). Kept apart from the files' memory, which follows what's there.
  // A memory file that's there but can't be read counts as used: when in doubt, don't make a folder.
  const hasHistory = async (io: StoreIO) => {
    if (isUsed) return true
    const path = memoPath(io)
    if (!(await io.exists(path).catch(() => true))) return false
    const text = await io.read(path).catch(() => undefined)
    return text === undefined || saysUsed(text, dirOf(io))
  }

  // The folder's listing, or undefined when it isn't there; throws FolderAway for a guarded folder
  // that held notes and is now missing or empty. A look that fails counts as away too, since nothing
  // is known of the folder then; `isAway` ends once a scan has read the folder again (scanNow).
  const entriesOf = async (io: StoreIO) => {
    const dir = dirOf(io)
    try {
      const entries = (await io.exists(dir)) ? await io.list(dir) : undefined
      if (layout.guarded !== undefined && !entries?.length && (await hasHistory(io))) throw new FolderAway(awayText(layout.guarded, dir, entries !== undefined))
      return entries
    } catch (error) {
      isAway = layout.guarded !== undefined
      throw error
    }
  }

  // Rejects with FolderAway while the folder is away.
  const checkHere = async (io: StoreIO) => void (await entriesOf(io))

  // The same right before a write, without listing a big folder each time: a file known to be there
  // still is, or else the whole look. A drive can go between a scan and the writes after it.
  const stillHere = async (io: StoreIO) => {
    if (layout.within) return layout.within(io)
    if (layout.guarded === undefined) return
    const [known] = seen.keys()
    if (known === undefined || !(await io.exists(`${dirOf(io)}/${known}`))) await checkHere(io)
  }

  const markUsed = () => {
    if (!isUsed) isUsePending = true
    isUsed = true
  }

  // A file that won't parse and is, or last held, note `id` (its own name, or a name it was given
  // in an editor): the note is never written beside it, which would leave two files once it's mended.
  const unreadableFileOf = (id: string) => (broken.has(`${id}.md`) ? `${id}.md` : [...broken.keys()].find(file => remembered.get(file)?.id === id))

  const filesOf = (id: string) => [...parsed].filter(([, note]) => note.id === id).map(([file]) => file)

  const publish = (io: StoreIO) =>
    io.publish(
      Object.fromEntries(mergeAll(parsed.values())),
      [...broken].map(([file, reason]) => ({ file, reason })),
    )

  // A file whose content changed while its `updated` stayed the same was edited by something that
  // doesn't keep the stamp (Obsidian, a text editor): count that as a change made at its mtime.
  // Only for a file already known with other content; a new file (a copy, a sync conflict copy)
  // keeps its own stamp, so a stale copy can never outrank a newer revision by its mtime.
  const promoted = (file: string, note: Note, mtimeMs: number, raw: string) => {
    const isRevision = (known?: { id: string; updated: string }) => known?.id === note.id && known.updated === note.updated
    // The very bytes this machine last knew there, this store's own write among them, are no edit.
    // Never judged by the mtime: an edit can share its tick with that write (#215).
    const last = remembered.get(file)
    const isLast = isRevision(last)
    if (isLast && last?.print === hashOf(raw)) {
      baseline.delete(file)
      return undefined
    }
    // Otherwise against the copy this session read (as a note), or else the revision remembered: from
    // before this session, or one it wrote that was edited before it was read back (settle).
    const copy = baseline.get(file) ?? parsed.get(file)
    if (copy && isRevision(copy)) {
      if (fingerprint(copy) === fingerprint(note)) return undefined
    } else if (!isLast) {
      baseline.delete(file)
      return undefined
    }
    return { ...note, updated: nextStamp(mtimeMs, note.updated) }
  }

  // Under a lock, the rename only happens while this session still owns it.
  // `text` is the file as written: the note serialized, unless the caller kept a file's own bytes.
  const write = async (io: StoreIO, note: Note, file: string, lock?: Lock, text = serializeNote(note)) => {
    const dir = dirOf(io)
    const path = `${dir}/${file}`
    const tmp = `${dir}/.${note.id}.${randomTag()}.tmp`
    await stillHere(io)
    await io.write(tmp, text)
    if (lock && !(await owns(io, lock))) {
      await io.remove(tmp)
      throw new StorageError(`${note.id} was taken over by another session mid-change; not saved`)
    }
    const moved = await io.move(tmp, path)
    if (moved.exitCode !== 0) {
      await io.remove(tmp)
      throw new StorageError(`couldn't save ${file}: ${moved.stderr.trim()}`)
    }
    return settle(io, note, file, text)
  }

  // After a write: what this store knows of the file, unless another writer replaced it meanwhile.
  const settle = async (io: StoreIO, note: Note, file: string, text: string) => {
    const path = `${dirOf(io)}/${file}`
    // As UTF-8 holds it: half an emoji is written as a replacement character.
    const bytes = text.replace(/\p{Surrogate}/gu, '\ufffd')
    const stat = await io.stat(path)
    // Another writer may have replaced the file since the rename: then trust nothing about it and
    // let the next poll read what's really there. If that's an edit of this very revision, the
    // revision is remembered, so the poll can tell, in a later session too (#215).
    if ((await io.read(path).catch(() => '')) !== bytes) {
      seen.delete(file)
      recent.add(file)
      const isEdit = await readFile(io, path)
        .then(({ note: found }) => found.id === note.id && found.updated === note.updated && fingerprint(found) !== fingerprint(parseNote(bytes)))
        .catch(() => false)
      if (isEdit) remember(file, note, bytes)
      return note
    }
    seen.set(file, { mtimeMs: stat.mtimeMs, size: stat.size })
    remember(file, note, bytes)
    markUsed()
    parsed.set(file, note)
    broken.delete(file)
    baseline.delete(file)
    return note
  }

  // Locks coordinate the sessions on this machine (machines reconcile through copies and merge,
  // never through locks on a synced folder), so they live outside the notes folder:
  // ~/.cache/ostrakon/locks/<id>, made with mkdir (atomic). The owner file names a random token,
  // this process and its start time. A lock is only ever taken from an owner that has exited, and
  // a process that has exited can't resume a rename, so an owner's check before its rename is
  // enough. The exception is an owner in another process namespace, which can't be told from a dead
  // one (waitedOut): paused for over a minute right between that check and its rename, it could
  // still write over a newer note. Taking a lock over happens under a short guard directory, one
  // recoverer at a time.
  const lockRoot = (io: StoreIO) =>
    `${(io.env.home ?? '').replace(/\/+$/, '')}/.cache/ostrakon/locks${layout.lockSpace ? `/${layout.lockSpace}.${hashOf(dirOf(io))}` : ''}`

  const ownerOf = async (io: StoreIO, path: string) => {
    const text = await io.read(`${path}/owner`).catch(() => undefined)
    // Empty: its writer was killed between making the file and filling it.
    if (text === undefined || text.trim() === '') return undefined
    const [token = '', processText = '', ...started] = text.trim().split(' ')
    return { token, pid: Number(processText), started: started.join(' ') }
  }

  // `owner.v2`: this version's owner; `other` when it's another version's, or there but unreadable;
  // or undefined when there's none or it isn't whole (a crash, or a write still landing; a whole one
  // ends with its newline): `owner` decides then.
  const ownerV2Of = async (io: StoreIO, path: string) => {
    const file = `${path}/owner.v2`
    const text = await io.read(file).catch(() => undefined)
    if (text === undefined) return (await io.exists(file).catch(() => true)) ? ('other' as const) : undefined
    if (!text.endsWith('\n')) return undefined
    const [format = '', line = '', ...more] = text.split('\n')
    const hasSpace = format === LOCK_FORMAT
    if (!hasSpace && format !== LOCK_FORMAT_NO_SPACE) return /^ostrakon-lock \d+$/.test(format) ? ('other' as const) : undefined
    const [token = '', processText = '', utc = '', ...tail] = line.split(' ')
    const pid = Number(processText)
    const isWhole = more.length === 1 && more[0] === '' && tail.length === (hasSpace ? 1 : 0) && tail[0] !== ''
    return isWhole && token !== '' && pid > 0 && utc !== '' ? { token, pid, utc, space: tail[0] } : undefined
  }

  const owns = async (io: StoreIO, lock: Lock) => (await ownerOf(io, lock.path))?.token === lock.token

  // A lock directory with no owner named: abandoned once it's older than any writer could still be.
  const ownerlessAs = async (io: StoreIO, path: string) => {
    const made = await io.stat(path).catch(() => undefined)
    return made && (await io.now()) - made.mtimeMs > OWNERLESS_LOCK_MS ? `ownerless${Math.floor(made.mtimeMs)}` : undefined
  }

  // Whether a lock whose owner can't be judged from here has been waited out: it's old, and since
  // then has been seen with this owner on enough tries, one after another. Looks closer together
  // than one wait count once, so two waiters don't halve it. It's at least as old as this session
  // has known it, whatever its own time says (one to come, once the clock was set back).
  const waitedOut = async (io: StoreIO, path: string, token: string) => {
    const made = await io.stat(path).catch(() => undefined)
    const now = await io.now()
    const last = foreign.get(path)
    const known = last?.token === token && now >= last.at ? last : undefined
    const since = known?.since ?? now
    if (!made) {
      foreign.delete(path)
      return undefined
    }
    if (now - Math.min(made.mtimeMs, since) <= FOREIGN_LOCK_MS) {
      foreign.set(path, { token, since, polls: 0, at: now })
      return undefined
    }
    const gap = known ? now - known.at : Number.POSITIVE_INFINITY
    if (!known || gap > FOREIGN_LOCK_GAP_MS) foreign.set(path, { token, since, polls: 1, at: now })
    else if (gap >= LOCK_WAIT_MS) foreign.set(path, { token, since, polls: known.polls + 1, at: now })
    return (foreign.get(path)?.polls ?? 0) > FOREIGN_LOCK_POLLS ? token : undefined
  }

  // `owner` when it's whole: one cut short (its writer was killed mid-write) names nobody.
  const wholeOwnerOf = async (io: StoreIO, path: string) => ((await io.read(`${path}/owner`).catch(() => '')).endsWith('\n') ? ownerOf(io, path) : undefined)

  // Names the abandoned instance of a lock (its dead owner's token, or the creation time of an old
  // ownerless one), or undefined when it may still be in use or that can't be told.
  const abandonedAs = async (io: StoreIO, path: string) => {
    const v2 = await ownerV2Of(io, path)
    if (v2 === 'other') {
      // Another version's lock, or one this can't read: no start time to judge by, and it may be from
      // another process namespace, where a live owner looks gone. So it's freed only once the
      // process `owner` names looks gone and the lock has been waited out, never on a mismatch.
      // With no `owner` either, it's an ownerless lock, judged by its age as older versions do.
      const owner = await ownerOf(io, path)
      if (!owner) return ownerlessAs(io, path)
      if (!(owner.pid > 0)) return undefined
      const state = await io.processState(owner.pid).catch(() => undefined)
      return state?.isRunning === false ? waitedOut(io, path, owner.token) : undefined
    }
    if (v2 !== undefined) {
      const owner = await wholeOwnerOf(io, path)
      const isMixed = owner !== undefined && (owner.token !== v2.token || owner.pid !== v2.pid)
      // A lock with no namespace (format 2, or `owner` alone) is judged as the version that wrote it does.
      const here = v2.space === undefined ? undefined : await spaceHere(io)
      if (v2.space !== undefined && v2.space !== here) {
        // `ps` here answers about other processes, so a dead owner there can't be told from a live
        // one. What it can say still counts: a process here that `owner` names keeps the lock, and
        // where either namespace couldn't be told, so does one that looks like the owner.
        if (isMixed) {
          const state = await io.processState(owner.pid).catch(() => undefined)
          if (state === undefined || (state.isRunning && state.started === owner.started)) return undefined
        }
        if (v2.space === UNKNOWN_SPACE || here === undefined) {
          const state = await io.processState(v2.pid).catch(() => undefined)
          if (state === undefined || (state.isRunning && (state.utc === undefined || state.utc === v2.utc))) return undefined
        }
        return waitedOut(io, path, isMixed ? owner.token : v2.token)
      }
      // Two files that name different owners aren't one owner's lock: never cleared on a start
      // that differs, only once both processes are confirmed gone.
      if (isMixed) {
        if (!(owner.pid > 0)) return undefined
        const [one, other] = await Promise.all([v2.pid, owner.pid].map(pid => io.processState(pid).catch(() => undefined)))
        return one?.isRunning === false && other?.isRunning === false ? owner.token : undefined
      }
      const state = await io.processState(v2.pid).catch(() => undefined)
      if (state === undefined) return undefined
      if (!state.isRunning) return v2.token
      return state.utc !== undefined && state.utc !== v2.utc ? v2.token : undefined
    }
    const owner = await ownerOf(io, path)
    if (!owner) return ownerlessAs(io, path)
    if (!(owner.pid > 0) || owner.started === '') return undefined
    const state = await io.processState(owner.pid).catch(() => undefined)
    if (state === undefined) return undefined
    // Written by an older version in its own time zone, or by this one before its `owner.v2`.
    return !state.isRunning || (state.started !== owner.started && state.utc !== owner.started) ? owner.token : undefined
  }

  // Moves a lock directory out of the way and clears it. The move is what frees the name; the
  // leftovers are only cleared, so a failure there can't block anyone. A lock that changed hands
  // since it was judged goes too, and is never put back: its owner may have let go of it meanwhile,
  // or another taken the name and changed the note. Its owner finds it gone before it writes.
  const clearLock = async (io: StoreIO, path: string, why: string) => {
    const away = `${path}.${why}-${randomTag()}`
    if ((await io.move(path, away)).exitCode !== 0) return false
    await io.remove(`${away}/owner.v2`)
    await io.remove(`${away}/owner`)
    if (!(await io.rmdir(away))) io.warn(`couldn't remove ${away}`)
    return true
  }

  // Whether so little time has passed since this process made a lock folder that it's its own for sure:
  // another can clear it, and make it anew, only once it's a minute old (#215). Not after the clock was
  // set back.
  const isJustMade = async (io: StoreIO, since: number) => {
    const age = (await io.now()) - since
    return age >= 0 && age <= NAMING_MS
  }

  // Whether a lock folder this process made at `since`, and is still naming, is still its own. Its whole
  // `owner.v2` there says so. Without it, once written (`isNamed`), it isn't; before that, an old empty folder may be the next
  // owner's, about to be named. A name cut short is this process's own failed write.
  const isStillOurs = async (io: StoreIO, path: string, owner: Owner, since: number, isNamed: boolean) => {
    const [v2, v1] = await Promise.all(['owner.v2', 'owner'].map(name => io.read(`${path}/${name}`).catch(() => undefined)))
    if (!(owner.v2 ?? '').startsWith(v2 ?? '') || !owner.v1.startsWith(v1 ?? '')) return false
    if (v2 !== undefined && v2 === owner.v2) return true
    return (await isJustMade(io, since)) && io.exists(isNamed ? `${path}/owner.v2` : path).catch(() => true)
  }

  // Creates `path` as a lock owned by this process: true when this call got it. `owner.v2` first:
  // a reader that finds only it reads it, and an older version waits out an ownerless lock's grace.
  // It looks right before each write whether the folder is still its own, and otherwise leaves it as
  // it is: only a stall of most of a minute right between such a look and its write goes unseen.
  const take = async (io: StoreIO, path: string, owner: Owner) => {
    const since = await io.now()
    if (!(await io.mkdir(path))) return false
    let isNamed = false
    try {
      // By the time alone: reading here would leave a process killed meanwhile more time to leave a
      // lock that names nobody, which holds its note up for a minute.
      if (!(await isJustMade(io, since))) return false
      if (owner.v2 !== undefined) {
        await io.write(`${path}/owner.v2`, owner.v2)
        isNamed = true
        if (!(await isStillOurs(io, path, owner, since, isNamed))) return false
      }
      await io.write(`${path}/owner`, owner.v1)
      return true
    } catch (error) {
      if (!(await isStillOurs(io, path, owner, since, isNamed))) return false
      if (!(await clearLock(io, path, 'unowned'))) io.warn(`couldn't roll back lock ${path}`)
      throw new StorageError(`couldn't lock ${path}: ${message(error)}`)
    }
  }

  const giveBack = async (io: StoreIO, lock: Lock) => {
    if (!(await owns(io, lock))) {
      io.warn(`lock ${lock.path} was no longer ours at release`)
      return
    }
    if (!(await clearLock(io, lock.path, 'released'))) io.warn(`couldn't release lock ${lock.path}`)
  }

  // Clears an abandoned lock. Only under a guard named after that very instance, so one session
  // recovers it, and a guard never outlives what it guards: like any lock, it's expired by age only
  // when its owner is in another process namespace. A guard
  // whose own recoverer died is an abandoned lock itself: the walk follows that chain, however
  // long, and clears its deepest dead link, so every attempt makes progress. Guard names stay flat
  // (`<lock>.recovering-<instance>`) whatever the depth.
  const recover = async (io: StoreIO, lockPath: string, self: { token: string; owner: Owner }) => {
    const visited = new Set<string>()
    let path = lockPath
    while (!visited.has(path)) {
      visited.add(path)
      const instance = await abandonedAs(io, path)
      // One still being waited out: its guard's wait, if a dead recoverer left one, runs meanwhile.
      const waiting = instance === undefined ? foreign.get(path)?.token : undefined
      if (waiting !== undefined) {
        path = `${lockPath}.recovering-${waiting}`
        continue
      }
      if (instance === undefined) return
      const guard = `${lockPath}.recovering-${instance}`
      if (await take(io, guard, self.owner)) {
        try {
          if ((await abandonedAs(io, path)) === instance && (await clearLock(io, path, 'abandoned'))) foreign.delete(path)
        } finally {
          await giveBack(io, { path: guard, token: self.token })
        }
        return
      }
      path = guard
    }
  }

  // `busy`: what a caller is told when the lock stays taken; by default, that the note is.
  const acquire = async (io: StoreIO, id: string, busy = `${id} is being changed by another session; try again`): Promise<Lock> => {
    if (!SAFE_ID.test(id)) throw new StorageError(`"${id}" isn't a note id`)
    const root = lockRoot(io)
    if (!(await io.mkdirs(root))) throw new StorageError(`couldn't create ${root}`)
    // A lock must name a process that can later be confirmed gone, or nobody could ever free it.
    const self = await processId(io)
    const state = self === undefined ? undefined : await io.processState(self).catch(() => undefined)
    if (self === undefined || !state?.isRunning) throw new StorageError("couldn't identify this session's process; not changing notes")
    const path = `${root}/${id}`
    const token = randomTag()
    const owner: Owner = {
      v1: `${token} ${self} ${state.started}\n`,
      v2: state.utc === undefined ? undefined : `${LOCK_FORMAT}\n${token} ${self} ${state.utc} ${(await spaceHere(io)) ?? UNKNOWN_SPACE}\n`,
    }
    for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
      if (await take(io, path, owner)) {
        foreign.delete(path)
        return { path, token }
      }
      await recover(io, path, { token, owner })
      await io.sleep(LOCK_WAIT_MS)
    }
    throw new StorageError(busy)
  }

  const withLock = async <T>(io: StoreIO, id: string, work: (lock: Lock) => Promise<T>, busy?: string): Promise<T> => {
    const lock = await acquire(io, id, busy)
    try {
      return await work(lock)
    } finally {
      await giveBack(io, lock).catch(error => io.warn(`releasing ${lock.path}: ${message(error)}`))
    }
  }

  const scanNow = async (io: StoreIO) => {
    await recall(io)
    const dir = dirOf(io)
    // Away, it throws here: what was read stays as it was, and nothing in it counts as deleted.
    const listed = await entriesOf(io)
    const isThere = listed !== undefined
    const entries = listed ?? []
    const files = entries.filter(entry => entry.kind === 'file' && isNoteFile(entry.name))
    const names = new Set(files.map(entry => entry.name))
    if (files.length > 0) markUsed()
    const now = await io.now()
    const isFull = polls++ % FULL_RESCAN_EVERY === 0
    let isChanged = false

    for (const name of [...seen.keys(), ...parsed.keys(), ...broken.keys(), ...baseline.keys()]) {
      if (names.has(name)) continue
      isChanged = isChanged || parsed.has(name) || broken.has(name)
      seen.delete(name)
      parsed.delete(name)
      broken.delete(name)
      baseline.delete(name)
    }
    // A folder that isn't there (a drive not mounted) says nothing about what its files held.
    if (isThere) for (const name of [...remembered.keys()]) if (!names.has(name)) forget(name)

    const recheck = new Set(recent)
    recent.clear()
    const toRead = files.filter(entry => {
      const last = seen.get(entry.name)
      return isFull || recheck.has(entry.name) || last === undefined || last.mtimeMs !== entry.mtimeMs || last.size !== entry.size
    })
    const toPersist: { file: string; note: Note; observed: string }[] = []
    await Promise.all(
      toRead.map(async entry => {
        const before = parsed.get(entry.name)
        const reason = broken.get(entry.name)
        try {
          const read = await readFile(io, `${dir}/${entry.name}`)
          let note = read.note
          // The file holds another note than it did (its name taken by a new one): the old note's
          // file is gone as surely as if it had been deleted.
          const held = remembered.get(entry.name)
          if (held && held.id !== note.id) hooks.lost?.(entry.name, { id: held.id, updated: held.updated }, true)
          const bumped = promoted(entry.name, note, entry.mtimeMs, read.raw)
          if (bumped) {
            if (before && !baseline.has(entry.name)) baseline.set(entry.name, before)
            toPersist.push({ file: entry.name, note: bumped, observed: serializeNote(note) })
            note = bumped
          } else remember(entry.name, note, read.raw)
          parsed.set(entry.name, note)
          broken.delete(entry.name)
          if (!before || reason !== undefined || serializeNote(before) !== serializeNote(note)) isChanged = true
        } catch (error) {
          parsed.delete(entry.name)
          broken.set(entry.name, message(error))
          if (before || reason !== message(error)) isChanged = true
        }
        seen.set(entry.name, { mtimeMs: entry.mtimeMs, size: entry.size })
      }),
    )
    for (const entry of files) if (now - entry.mtimeMs < RECENT_MS) recent.add(entry.name)

    // Write promoted stamps back, so every machine that syncs the file sees the same revision. Only
    // if the file still holds what was promoted; otherwise the next poll reads what replaced it.
    // Only the `updated` line changes: the file is likely open in the editor that changed it, which
    // takes a one-line change in quietly, cursor and all (a whole new file could add a final
    // newline the editor didn't write, and move the cursor past it).
    for (const { file, note, observed } of toPersist) {
      await withLock(io, note.id, async lock => {
        const raw = await io.read(`${dir}/${file}`)
        if (serializeNote(parseNote(raw)) !== observed) {
          recent.add(file)
          return
        }
        const restamped = raw.replace(/^updated:.*$/m, `updated: ${note.updated}`)
        const isExact = (() => {
          try {
            return serializeNote(parseNote(restamped)) === serializeNote(note)
          } catch {
            return false
          }
        })()
        await write(io, note, file, lock, isExact ? restamped : serializeNote(note))
      }).catch(() => recent.add(file))
    }

    // $.state was reset under us (/clear, /resume, /branch): put the view back even if no file changed.
    const shown = await io.shown()
    const isViewLost = (parsed.size > 0 && Object.keys(shown.notes).length === 0) || (broken.size > 0 && shown.problems.length === 0)
    if (isChanged || isViewLost) await publish(io)
    isAway = false
    await persist(io)
    return isChanged || isViewLost
  }

  // Reads every file that changed since the last poll. Resolves whether the view changed.
  const scan = (io: StoreIO) => serial(() => scanNow(io))

  // Forgets what was read and reads the whole directory again.
  const loadAll = (io: StoreIO) =>
    serial(async () => {
      await checkHere(io)
      seen.clear()
      parsed.clear()
      broken.clear()
      recent.clear()
      await scanNow(io)
      await publish(io)
    })

  const create = (io: StoreIO, fields: NewNote) =>
    serial(async () => {
      await checkHere(io)
      const now = await io.now()
      const stamp = new Date(now).toISOString()
      const id = ulid(now)
      const note = await write(
        io,
        {
          id,
          status: fields.status ?? 'open',
          by: fields.by,
          created: stamp,
          updated: stamp,
          origin: await hostName(io),
          project: fields.project,
          context: fields.context ?? {},
          sentAt: null,
          deleted: false,
          text: fields.text,
          extra: [],
        },
        `${id}.md`,
      )
      await publish(io)
      await persist(io)
      return note
    })

  // Every file holding note `id`, read fresh; called under the note's lock. Copies can arrive right
  // up to the lock: conflict copies keep the id in their file name, and any copy already read is
  // known by its content. Rejects with StorageError when a file known to hold the note can't be read.
  const copiesOf = async (io: StoreIO, id: string) => {
    const dir = dirOf(io)
    const canonical = `${id}.md`
    // A folder that isn't there yet (a new machine's first synced note) has no copies.
    const listed = ((await io.exists(dir)) ? await io.list(dir) : []).filter(entry => entry.kind === 'file' && isNoteFile(entry.name))
    const isNew = (entry: { name: string; mtimeMs: number; size: number }) => {
      const last = seen.get(entry.name)
      return last === undefined || last.mtimeMs !== entry.mtimeMs || last.size !== entry.size
    }
    const candidates = new Set([...filesOf(id), ...listed.filter(isNew).map(entry => entry.name)])
    const copies: [string, Note][] = []
    for (const file of candidates) {
      let note: Note
      try {
        const stat = await io.stat(`${dir}/${file}`)
        const read = await readFile(io, `${dir}/${file}`)
        note = promoted(file, read.note, stat.mtimeMs, read.raw) ?? read.note
      } catch (error) {
        if (file === canonical || filesOf(id).includes(file)) {
          throw new StorageError(`${file} can't be read (${message(error)}); not changed`)
        }
        continue
      }
      if (note.id === id) copies.push([file, note])
    }
    return copies
  }

  // Applies `edit` to the newest copy of a note: every file holding it is read fresh under the
  // note's lock, so another session's change is never replaced by a stale one. `edit` returning
  // undefined writes nothing. Rejects with StorageError, writing nothing, when the note's own file
  // can't be read.
  const change = (io: StoreIO, id: string, edit: (note: Note) => Note | undefined) =>
    serial(async () => {
      await scanNow(io)
      const unreadable = unreadableFileOf(id)
      if (unreadable !== undefined) throw new StorageError(`${unreadable} can't be read (${broken.get(unreadable)}); not changed`)
      const canonical = `${id}.md`
      const result = await withLock(io, id, async lock => {
        const copies = await copiesOf(io, id)
        const base = mergeAll(copies.map(([, note]) => note)).get(id)
        if (!base) throw new StorageError(`no note ${id}`)
        const next = edit(base)
        if (!next) return base
        const files = copies.map(([file]) => file)
        const target = files.includes(canonical) ? canonical : (files[0] ?? canonical)
        return write(
          io,
          { ...next, id: base.id, created: base.created, updated: nextStamp(await io.now(), base.updated), origin: await hostName(io) },
          target,
          lock,
        )
      })
      await publish(io)
      await persist(io)
      return result
    })

  // Takes in notes from elsewhere (a sync adapter). Each is merged with the local copies under its
  // lock and written only when it wins, as it came: it's that revision, so it keeps its stamp and
  // origin. A note whose file can't be read is left alone (not a failure: it never will be
  // written). Resolves how many were written, and the ids that couldn't be (to try again).
  // `keep` says a local revision may exist nowhere else (the hub refused it, or never answered for
  // it): when a note with another text replaces it, it is first saved as a new open note. Asked under
  // the note's lock: a session about to send the revision says so, then waits for that lock (`free`)
  // and looks again, so one of the two always sees the other. The new
  // note is the same on every machine and every try (keepAsNew), so it's kept once however many
  // sessions, machines or retries take the note in. Those new notes are in `kept`.
  const absorb = (io: StoreIO, incoming: readonly Note[], keep?: (local: Note, note: Note) => Promise<boolean>) =>
    serial(async () => {
      const failed: string[] = []
      // Notes whose file here won't parse: never written over, so not worth sending again.
      const refused: string[] = []
      const kept: Note[] = []
      if (incoming.length === 0) return { written: 0, failed, refused, kept }
      await scanNow(io)
      // A new machine's first note from elsewhere: the folder may not be there yet.
      const dir = dirOf(io)
      await stillHere(io)
      // A folder within another is never made with its parent, which may be a drive that just went.
      if (!(await io.exists(dir)) && !(await (layout.within ? io.mkdir(dir) : io.mkdirs(dir)))) throw new StorageError(`couldn't create ${dir}`)
      const local = mergeAll(parsed.values())
      let written = 0
      for (const note of incoming) {
        if (!SAFE_ID.test(note.id)) continue
        const known = local.get(note.id)
        if (known && winner(known, note) === known) continue
        const canonical = `${note.id}.md`
        const unreadable = unreadableFileOf(note.id)
        if (unreadable !== undefined) {
          io.warn(`sync: ${unreadable} can't be read; not replaced`)
          refused.push(note.id)
          continue
        }
        await withLock(io, note.id, async lock => {
          const copies = await copiesOf(io, note.id)
          const base = mergeAll(copies.map(([, copy]) => copy)).get(note.id)
          if (base && winner(base, note) === base) return
          if (base && !base.deleted && base.text !== note.text && (await keep?.(base, note))) kept.push(await keepAsNew(io, base))
          const files = copies.map(([file]) => file)
          const target = files.includes(canonical) ? canonical : files[0]
          if (target === undefined && hooks.writeFirst) await hooks.writeFirst(io, note, lock)
          else await write(io, note, target ?? canonical, lock)
          written += 1
        }).catch(error => {
          io.warn(`sync: ${note.id}: ${message(error)}`)
          failed.push(note.id)
        })
      }
      if (written > 0 || kept.length > 0) await publish(io)
      await persist(io)
      return { written, failed, refused, kept }
    })

  // Waits until nobody holds the lock of any of these notes they held when asked, freeing dead ones;
  // resolves the ids still held.
  const free = async (io: StoreIO, ids: readonly string[]) => {
    const root = lockRoot(io)
    const locks = new Set((await io.exists(root)) ? (await io.list(root)).map(entry => entry.name) : [])
    const busy: string[] = []
    for (const id of ids) if (locks.has(id)) await withLock(io, id, async () => {}).catch(() => busy.push(id))
    return busy
  }

  // A copy of a note's text as a new open note of its own (absorb's `keep`). Everything in it comes
  // from the revision it keeps (its id from the note's id and that revision), so a second keep of
  // the same revision, here or on another machine, is the same note: written once here, and
  // identical where the mirror or the hub brings the other machine's.
  const keepAsNew = async (io: StoreIO, from: Note) => {
    const id = ulidOf(Date.parse(from.updated) || 0, `${from.id} ${serializeNote(from)}`)
    const note: Note = { ...from, id, status: 'open', created: from.updated, sentAt: null, deleted: false }
    if (await io.exists(`${dirOf(io)}/${id}.md`)) return note
    return write(io, note, `${id}.md`)
  }

  // Runs `work` holding the lock `name`, one of the machine's records rather than a note (a sync
  // cache, #206): the same locks as the notes', so a session that died holding one frees it.
  const exclusive = <T>(io: StoreIO, name: string, work: (isHeld: () => Promise<boolean>) => Promise<T>, busy: string) =>
    withLock(io, name, lock => work(() => owns(io, lock)), busy)

  const store = {
    scan,
    loadAll,
    create,
    change,
    absorb,
    isBroken,
    hasHistory,
    markUsed,
    checkHere,
    stillHere,
    isAway: () => isAway,
    exclusive,
    free,
    root: rootOf,
  }
  // file → note, for each file read or written.
  const files: ReadonlyMap<string, Note> = parsed
  // Whether a file name is in use as far as this store has seen (a note, or a file that won't parse).
  const isTaken = (file: string) => parsed.has(file) || broken.has(file)
  // How many files this machine remembers in the folder.
  const knownCount = () => remembered.size
  // A file this store took out of the folder itself: it's forgotten, and that's no news.
  const drop = (file: string) => {
    parsed.delete(file)
    seen.delete(file)
    baseline.delete(file)
    forget(file, true)
  }
  const insides = { serial, scanNow, recall, persist, publish, dirOf, withLock, copiesOf, write, settle, owns, stillHere, unreadableFileOf }
  return { store, ...insides, files, isTaken, knownCount, drop }
}

// One store per loaded module. `notesDir` is the userConfig value; OSTRAKON_DIR overrides it.
export const createStore = (notesDir?: string, layout: Layout = {}) => storeKit(notesDir, { guarded: 'notes folder', ...layout }).store

export type Store = ReturnType<typeof createStore>
