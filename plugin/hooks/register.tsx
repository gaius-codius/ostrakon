import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import type { Fill, Note, NoteProject, NoteStatus, PaneState, SyncState } from '../types'
import { focusMove, needsView, pagedSlot, routeFocus, stepOf } from '../src/focus'
import { drawField, drawnTyped, emptiedAfter, settleDrawn } from '../src/fields'
import type { Action, Ctx, Focus, Line } from '../src/model'
import {
  bundleText,
  carriedIn,
  dispatchText,
  freshPane,
  issueText,
  keysFor,
  labelOf,
  placesOf,
  targetsOf,
  labelsOf,
  linesOf,
  oneLine,
  ownKeys,
  pageOf,
  parseQuery,
  sheetOmits,
  visibleNotes,
} from '../src/model'
import {
  ARCHIVE_DESCRIPTION,
  ARCHIVE_REPLY,
  ARCHIVE_SCHEMA,
  ARCHIVE_TOOL,
  DEFAULT_HARVEST_MODE,
  JOT_DESCRIPTION,
  JOT_REPLY,
  JOT_SCHEMA,
  JOT_TOOL,
  NOTES_DESCRIPTION,
  NOTES_SCHEMA,
  NOTES_TOOL,
  duplicateOf,
  harvestModeOf,
  jotText,
  lightRequest,
  notesReply,
  parseReview,
  projectNamed,
  reviewPrompt,
  unknownProject,
} from '../src/harvest'
import type { HarvestMode } from '../src/harvest'
import { basename, folderKey, folderNotes, normalizeRemote } from '../src/project'
import { freshReport, withProblem } from '../src/report'
import { PS_UTC_ENV, StorageError, cacheDirOf, createStore, lstartOf, spaceOf } from '../src/store'
import type { NewNote, StoreIO } from '../src/store'
import { createSyncCoordinator } from '../src/sync/coordinator'
import type { SyncCoordinator, SyncHost } from '../src/sync/coordinator'
import { UPDATE_LOOK_MS, cacheOf, isMarketplaceRoot, isStale, newestTag, noticeOf, shown, versionOf } from '../src/update'
import type { Version } from '../src/update'
import {
  canReview,
  freshTurns,
  isHarvestShown,
  mergeHarvest,
  sessionEnded,
  sessionRestored,
  sessionStarted,
  turnCompleted,
  turnProposals,
  turnStarted,
  waitingProposals,
} from '../src/turns'
import type { RunningTurn } from '../src/turns'
import { fillPathOf, listPathOf, parseFills, parseList } from '../src/t3'
import { TYPED, listText, listedOf, typedOf } from '../src/typed'
import type { Typed } from '../src/typed'
import { HarvestRow, PocketRow, SwitchKey, harvestOf, openerOf, pocketOf } from '../src/ui/band'
import type { BandHandlers, Drawn } from '../src/ui/band'
import { BAND_KEY, HINT, JOT_CONTEXT, MS, TEXT, TOAST, WIDTH, toneOf } from '../src/ui/look'
import type { Tone } from '../src/ui/look'
import {
  CAPTURE_KEY,
  EDIT_KEY,
  MOVE_KEY,
  Pane,
  READ_KEY,
  SEARCH_KEY,
  SEND_KEY,
  SHEET_KEY,
  TARGET_KEY,
  chromeRows,
  readFit,
  sheetPages,
  slotKey,
} from '../src/ui/pane'
import type { Handlers, PaneView } from '../src/ui/pane'

const PANE = 'ostrakon'
// $.store key: the scope the pane opens on, when the person chose all (SPEC §4.2).
const SCOPE_KEY = 'scope'
// $.store key: how many harvests have shown the hint line (SPEC §10).
const HARVEST_HINTS_KEY = 'harvestHints'
const POLL_MS = 2000
// After a refused close (Esc as back), when the keys have gone back to the prompt.
const REFOCUS_MS = 60
// How long after a redraw that adds or drops the ↑ line the ring is put back on its row: long
// enough for the terminal to have drawn it.
const SETTLE_MS = 20

// The session's state values. $.state resets on /clear, /resume and /branch; the store reloads
// notes from disk then, so nothing here is the only copy of a note.
const isOpen = atom({ plugin: 'ostrakon', key: 'isOpen' } as const, false)
const notes = atom({ plugin: 'ostrakon', key: 'notes' } as const, {})
const problems = atom({ plugin: 'ostrakon', key: 'problems' } as const, [])
// Shaped: a reload keeps the atoms, so a PaneState from older code (lastFill before fills) would
// throw in the hooks that read it. Bump the tag when PaneState changes.
const pane = atom({ plugin: 'ostrakon', key: 'pane' } as const, freshPane(), { shape: 'drawn' })
// Shaped: the value was a list of ids before the band was drawn against the latest turn.
const harvest = atom({ plugin: 'ostrakon', key: 'harvest' } as const, null, { shape: 'order' })
const turns = atom(
  { plugin: 'ostrakon', key: 'turns' } as const,
  { latest: '', latestOrder: { generation: 0, seq: 0 }, running: '', generation: 0, seq: 0 },
  { shape: 'order' },
)
const syncState = atom({ plugin: 'ostrakon', key: 'sync' } as const, { isOn: false, isOnline: false, queued: 0, problem: '' })
const mirrorState = atom({ plugin: 'ostrakon', key: 'mirror' } as const, { isOn: false, isOnline: false, queued: 0, problem: '' })
// The hint line's tail (SPEC §4.4): a /jot draft says what Enter will do, then that it did.
const isJotDraft = atom({ plugin: 'ostrakon', key: 'isJotDraft' } as const, false)
const savedAt = atom({ plugin: 'ostrakon', key: 'savedAt' } as const, 0)
// The band (SPEC §10): the note just saved, whose chip stands out for MS.fresh, and the turn whose
// harvest still carries the dim hint line.
const fresh = atom({ plugin: 'ostrakon', key: 'fresh' } as const, '')
const harvestHint = atom({ plugin: 'ostrakon', key: 'harvestHint' } as const, '')
// The footer's update notice (src/update.ts): empty while there's nothing newer, or the check is off.
const updateNotice = atom({ plugin: 'ostrakon', key: 'updateNotice' } as const, '')

// The pane's last drawn geometry: actions page and focus against what the person sees.
const geometry = { bodyRows: 30, width: 70, isInline: false, isFocused: true }
// This session's project, found once at session start.
let project: NoteProject = { key: 'path:/', name: '/', path: '/' }
// False until session start finds the project: harvest proposes nothing under the placeholder.
let isProjectKnown = false
// How the person's theme draws project colours: read at session start and when /config changes it.
let tone: Tone = 'dark'
// The element the ring was last on: Shift+Tab off the search field lands on the action layer,
// and is sent to the last row instead of back.
let lastElement: string | undefined
// Bumped on every close: a send that completes after the pane was closed and opened again
// doesn't close the new opening.
let generation = 0
// Notes being sent right now (a submit can wait for the turn): pressing s again doesn't resend.
const pending = new Set<string>()
// A held draft the prompt refused to take back just before $.state reset (/clear, /resume).
let heldOverReset = ''
// Where the selected line last was: when it leaves the list (archived, filtered, synced away) the
// line now at that index is selected instead (SPEC §4.8).
let lastCursorIndex = 0
const pocketOptions = { isOn: true, max: 5 }
// What the band drew last in the terminal: its keys, typed from the prompt, press what the person
// sees. The desktop draws the band too, at its own width, so it doesn't count.
let drawn: Drawn = null
// The notes the last list numbered, where nothing is drawn (SPEC §4.4): `;2` means the one the person saw.
let listed: string[] = []
// Harvest (SPEC §8): off by default; on, each finished turn is reviewed for at most `max` proposals.
const harvestOptions: { isOn: boolean; max: number; mode: HarvestMode } = { isOn: false, max: 3, mode: DEFAULT_HARVEST_MODE }
// The turn facts (SPEC §10): the conversation's generation and sequence, the latest prompt's turn
// and the running one. Decided by src/turns.ts at a hook's entry, before any wait, and kept here.
let turnState = freshTurns(Date.now())
// The hub (SPEC §9.4) and the mirror folder (SPEC §7.2), when the person configured them: set in
// register, started at session start. Each has a sync of its own (src/sync/core.ts).
const hubOptions = { url: '', token: '' }
const mirrorOptions = { dir: '' }
// The session's sync (src/sync/coordinator.ts): made at session start, once per loaded module (a
// reload starts fresh loops; the old loops' timers stop with the old module).
let syncer: SyncCoordinator | undefined

// The load report for `ostrakon doctor` (src/report.ts): replaced at session start, and saved
// then and, after a problem, on the next poll.
let report = freshReport('', '')
let isReportDirty = false
// What the last poll of the notes folder failed with; '' when it didn't.
let pollProblem = ''
let isReportSaving = false

const cacheEnv = async ($: EngineInterface) => ({ home: await $.env.get('HOME'), cache: await $.env.get('OSTRAKON_CACHE') })
const reportPath = async ($: EngineInterface) => `${cacheDirOf(await cacheEnv($))}/report.json`

// Never in the way: a report that can't be written is only a debug line, and tried again on the
// next poll. One save at a time, so an older one never lands over a newer; a call while one runs,
// or a problem noted after its snapshot, is saved on the next poll.
const saveReport = async ($: EngineInterface) => {
  if (isReportSaving) {
    isReportDirty = true
    return
  }
  isReportSaving = true
  isReportDirty = false
  let tmp = ''
  try {
    const path = await reportPath($)
    report = { ...report, writtenAt: new Date(await $.clock.now()).toISOString() }
    await $.process.run(['mkdir', '-p', path.replace(/\/[^/]+$/, '')])
    tmp = `${path}.${Math.random().toString(36).slice(2)}.tmp`
    await $.fs.write(tmp, `${JSON.stringify(report, null, 2)}\n`)
    const moved = await $.process.run(['mv', '-f', tmp, path])
    if (moved.exitCode !== 0) throw new Error(moved.stderr.trim() || `mv exited ${moved.exitCode}`)
  } catch (error) {
    isReportDirty = true
    if (tmp !== '') await $.process.run(['rm', '-f', tmp]).catch(() => undefined)
    $.ui.log(`ostrakon: report not saved: ${messageOf(error)}`, { to: 'debug' })
  } finally {
    isReportSaving = false
  }
}

// A problem worth knowing about: a debug line, as before, and a line in the load report.
const noteProblem = ($: EngineInterface, where: string, error: unknown) => {
  $.ui.log(`ostrakon: ${where}: ${messageOf(error)}`, { to: 'debug' })
  recordProblem($, where, messageOf(error))
}

// Only the report's line: for what the footer already shows, each poll.
const recordProblem = ($: EngineInterface, where: string, message: string) => {
  // The clock can refuse once the module is gone (a reload, the session's end); the line is lost then.
  void $.clock.now().then(
    now => {
      report = withProblem(report, where, message, new Date(now).toISOString())
      isReportDirty = true
    },
    () => undefined,
  )
}

// The store's view of the engine. Built per call from $ ($ may only be passed within this file).
const storeIO = async ($: EngineInterface): Promise<StoreIO> => ({
  env: { dir: await $.env.get('OSTRAKON_DIR'), ...(await cacheEnv($)) },
  read: async path => String(await $.fs.read(path)),
  write: (path, text) => $.fs.write(path, text),
  list: dir => $.fs.list(dir),
  exists: path => $.fs.exists(path),
  stat: path => $.fs.stat(path),
  move: (from, to) => $.process.run(['mv', '-f', from, to]),
  // A hard link can't replace a file. Where the file system has none (FAT, exFAT, some network
  // mounts), a move that won't replace one (mv -n), checked by the source being gone.
  place: async (from, to) => {
    if ((await $.process.run(['ln', '-T', '--', from, to])).exitCode === 0) {
      await $.process.run(['rm', '-f', '--', from])
      return true
    }
    if (await $.fs.exists(to)) return false
    await $.process.run(['mv', '-n', '-T', '--', from, to])
    return !(await $.fs.exists(from)) && (await $.fs.exists(to))
  },
  mkdir: async path => (await $.process.run(['mkdir', path])).exitCode === 0,
  rmdir: async path => (await $.process.run(['rmdir', path])).exitCode === 0,
  remove: async path => (await $.process.run(['rm', '-f', path])).exitCode === 0,
  mkdirs: async path => (await $.process.run(['mkdir', '-p', path])).exitCode === 0,
  hostname: async () => (await $.fs.read('/etc/hostname').then(String, () => '')).trim() || (await $.process.run(['uname', '-n'])).stdout,
  // process.run's parent is this Claude Code process (checked: its PPID is the claude binary).
  processId: async () => Number((await $.process.run(['sh', '-c', 'echo $PPID'])).stdout.trim()) || undefined,
  // As this session's zone prints it (every version's `owner` file), and in UTC (`owner.v2`).
  processState: async pid => {
    const argv = ['ps', '-o', 'lstart=', '-p', String(pid)]
    const [listed, inUtc] = await Promise.all([$.process.run(argv), $.process.run(argv, { env: { ...PS_UTC_ENV } })])
    const local = lstartOf(listed.exitCode, listed.stdout, listed.stderr)
    const utc = lstartOf(inUtc.exitCode, inUtc.stdout, inUtc.stderr)
    if (local === undefined || utc === undefined || local.isRunning !== utc.isRunning) return undefined
    return local.isRunning && utc.isRunning ? { ...local, utc: utc.started } : local
  },
  // A child's is this process's own.
  processSpace: async () => {
    const link = await $.process.run(['readlink', '/proc/self/ns/pid'])
    return spaceOf(link.exitCode === 0 ? link.stdout : undefined, await $.fs.exists('/proc'))
  },
  warn: text => noteProblem($, 'storage', text),
  now: () => $.clock.now(),
  sleep: ms => $.clock.sleep(ms),
  shown: async () => ({ notes: await read($, notes), problems: await read($, problems) }),
  publish: async (merged, broken) => {
    await update($, notes, () => merged)
    await update($, problems, () => broken)
    syncer?.schedulePush()
    // Every change reaches the pane here (a scan, the hub's or a mirror's, a send, Claude's archive):
    // an edit whose note just left the list goes to the list at once.
    if (await read($, isOpen)) await leaveGoneEdit($)
  },
})

// ---- sync ----

// The footer's status while the hub or the mirror can't be reached or refuses a note; nothing
// while they work, or before first contact.
const syncStatusOf = (state: SyncState, offline: string) => {
  if (!state.isOn || state.problem === '') return ''
  const what = state.problem === 'offline' ? offline : state.problem
  return state.queued > 0 ? `${what} · ${state.queued} queued` : what
}

// The footer's statuses for the hub and the mirror, each its own so a narrow footer cuts each
// with its own count (#200), then where a refused edit replaced by a newer copy went (#190).
const syncStatusesOf = (hub: SyncState, mirror: SyncState) => {
  const kept = (hub.kept ?? 0) + (mirror.kept ?? 0)
  return [syncStatusOf(hub, 'hub offline'), syncStatusOf(mirror, 'mirror unavailable'), kept > 0 ? TEXT.kept(kept) : ''].filter(text => text !== '')
}

// This session's project: the normalized git remote when there is one, else the root's path.
const currentProject = async ($: EngineInterface): Promise<NoteProject> => {
  const repo = await $.session.repo().catch(() => null)
  if (repo?.remote) {
    const key = normalizeRemote(repo.remote)
    return { key, name: basename(key), path: repo.root }
  }
  const root = repo?.root ?? (await $.session.root())
  return { key: folderKey(root), name: basename(root), path: root }
}

// A folder that gained a remote: its notes from before, kept under its path, join the remote's
// project (SPEC §6), each only if it's still there under its lock. Run by the poll, and only once
// every sync has pulled in this session: a move is a change stamped now, so a change made elsewhere
// that hadn't arrived (an archive on the phone) would lose to this machine's older copy. Notes that
// arrive later join on a later poll.
const joinFolderNotes = async ($: EngineInterface) => {
  if (!isProjectKnown || !syncer?.isEveryOnline()) return
  const into = project
  const from = folderKey(into.path)
  const waiting = folderNotes(Object.values(await read($, notes)), into)
  if (waiting.length === 0) return
  await serially(async () => {
    let joined = 0
    for (const note of waiting) {
      let isJoined = false
      await changeNote($, note.id, now => {
        isJoined = !now.deleted && now.project?.key === from
        return isJoined ? { ...now, project: into } : undefined
      })
      if (isJoined) joined += 1
    }
    if (joined > 0) $.ui.log(`ostrakon: ${joined} notes under ${from} joined ${into.key}`, { to: 'debug' })
  })
}

// The theme's base as the engine resolves it. A custom theme's file names one; one that can't be
// read draws as dark. `auto` follows the terminal's background, which the engine asks the terminal
// for and a mod can't: COLORFGBG, the engine's own fallback, decides it when set, else dark.
const toneOfTheme = async ($: EngineInterface, theme: string): Promise<Tone> => {
  if (theme === 'auto') {
    // As the engine reads it: the background's colour index, dark for 0–6 and 8.
    const index = Number((await $.env.get('COLORFGBG'))?.split(';').at(-1) ?? '')
    return Number.isInteger(index) && index > 6 && index !== 8 && index <= 15 ? 'light' : 'dark'
  }
  if (!theme.startsWith('custom:')) return toneOf(theme)
  // Claude Code's folder: CLAUDE_CONFIG_DIR when set, else ~/.claude. Set but empty, Claude Code keeps
  // it as it is, so the themes are in the directory the session runs in.
  const set = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? `${(await $.env.get('HOME')) ?? ''}/.claude`
  const dir = set === '' ? await $.session.cwd() : set
  const file = await $.fs.read(`${dir}/themes/${theme.slice('custom:'.length)}.json`).then(String, () => '')
  try {
    const { base } = JSON.parse(file) as { base?: unknown }
    return toneOf(typeof base === 'string' ? base : 'dark')
  } catch {
    return 'dark'
  }
}

const themeTone = async ($: EngineInterface) => {
  const theme = (await $.config.list()).find(row => row.key === 'theme')?.value
  return toneOfTheme($, typeof theme === 'string' ? theme : 'dark')
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const reportStorage = ($: EngineInterface, error: unknown) => noteProblem($, 'storage', error)

const toast = ($: EngineInterface, text: string) => {
  $.ui.toast(text)
}

const setPane = ($: EngineInterface, edit: (state: PaneState) => PaneState) => update($, pane, state => settleDrawn(state, edit(state)))

// The pane's handlers run one at a time: each reads the view the previous one left (fast j j j, or
// v j v, would otherwise act twice on one row).
let tail: Promise<unknown> = Promise.resolve()
const serially = <T,>(work: () => Promise<T>): Promise<T> => {
  const run = tail.then(work, work)
  tail = run.catch(() => undefined)
  return run
}

// A handler that moves the selection and the ring along the list (g, j, k, z, a digit, a row's
// press, a settle, a person's step), in turn as any other. `moves` counts those waiting or
// running; `steps`, the person's steps among them not yet done (the ui.focus hook), and `stepRow`
// the row the last of them left the ring on.
let moves = 0
let steps = 0
let stepRow: string | undefined
const moving = <T,>(work: () => Promise<T>): Promise<T> => {
  moves += 1
  return serially(work).finally(() => {
    moves -= 1
  })
}
const MOVES: ReadonlySet<Action> = new Set<Action>(['down', 'up', 'top', 'fold'])

const joined = (...parts: string[]) => parts.filter(part => part.trim() !== '').join('\n\n')

// Where the pane's ring is as last seen landing: a move of the mod's once the engine says it moved,
// a person's once it went through. `lastElement` is where the mod last sent it, which can be ahead.
let ringAt: string | undefined
const focusKey = ($: EngineInterface, key: string) => {
  $.ui
    .focus({ requestId: PANE, key })
    .then(result => {
      if (result.deny === undefined) ringAt = key
    })
    .catch(() => undefined)
}

// ---- the view ----

const projectsOf = (all: Note[]) => {
  const byKey = new Map<string, NoteProject>([[project.key, project]])
  for (const note of all) if (note.project !== null && !byKey.has(note.project.key)) byKey.set(note.project.key, note.project)
  return [...byKey.values()]
}

const isWaiting = (note: Note) => note.status === 'open' || note.status === 'proposed'

// Claude's new notes (jot and harvest) are saved one at a time, each checked against the notes
// waiting as read just before it, so two at once can't both save the same text. The view can lag
// a save, so the notes saved here count too until the view has them. Resolves the waiting note it
// repeats, or the note saved.
let claudeSaves: Promise<unknown> = Promise.resolve()
let justSaved: Note[] = []
const saveUnlessWaiting = ($: EngineInterface, fields: NewNote) => {
  const run = claudeSaves.then(async (): Promise<{ same: Note } | { saved: Note }> => {
    const io = await storeIO($)
    await store.scan(io).catch(() => false)
    const shown = await read($, notes)
    justSaved = justSaved.filter(note => shown[note.id] === undefined)
    const same = duplicateOf([...Object.values(shown), ...justSaved], fields.text, fields.project)
    if (same) return { same }
    const saved = await store.create(io, fields)
    justSaved = [...justSaved, saved]
    return { saved }
  })
  claudeSaves = run.catch(() => undefined)
  return run
}

// What Claude's tools read: every note and the projects they name, labelled as the pane labels them.
const toolView = async ($: EngineInterface) => {
  const all = Object.values(await read($, notes))
  const projects = projectsOf(all)
  const ctx: Ctx = { now: await $.clock.now(), current: project, labels: labelsOf(projects) }
  return { ctx, all, projects }
}

const focusOf = (state: PaneState, lines: Line[], problemCount: number, reading?: Note): Focus => {
  if (!geometry.isFocused) return { kind: 'unfocused' }
  if (state.mode === 'read') return { kind: 'read', status: reading?.status, isListed: lines.some(line => line.key === reading?.id) }
  if (state.mode === 'sheet') {
    // Opened on a row, the sheet leads with that row's own keys, as its footer does, and leaves off
    // the ones it doesn't offer.
    const row = state.focus === 'line' ? lines.find(candidate => candidate.key === state.cursor) : undefined
    const lead = row ? ownKeys(keysFor({ kind: 'line', line: row, picks: state.picks.length })) : []
    const omit = sheetOmits(row, state.picks.length)
    const pages = sheetPages(geometry.bodyRows, geometry.isInline, problemCount, omit)
    return { kind: 'sheet', page: Math.min(Math.max(0, state.sheetPage ?? 0), pages - 1), pages, lead, omit }
  }
  if (state.mode === 'capture' || state.mode === 'target' || state.mode === 'edit' || state.mode === 'bundle' || state.mode === 'move')
    return { kind: state.mode }
  const line = state.focus === 'line' ? lines.find(candidate => candidate.key === state.cursor) : undefined
  if (line) return { kind: 'line', line, picks: state.picks.length }
  if (lines.length === 0 && state.query.trim() === '') return { kind: 'empty' }
  return {
    kind: 'search',
    hasResults: lines.some(candidate => candidate.kind === 'note'),
    hasQuery: state.query.trim() !== '',
    // Only when ↓ lands on it: a storage problem's row sits above it.
    isBare: lines.length === 1 && lines[0]?.kind === 'group' && lines[0].isBare === true,
  }
}

// Whether a note has a row on the list this state draws: one filtered out has none, nor one sent or
// archived while history is hidden.
const isListed = async ($: EngineInterface, state: PaneState, id: string | undefined) => {
  const all = Object.values(await read($, notes))
  const ctx: Ctx = { now: await $.clock.now(), current: project, labels: labelsOf(projectsOf(all)) }
  return linesOf(ctx, state, all, await read($, problems)).some(line => line.key === id)
}

// The note being edited left the list while the pane is open (sent, archived, moved elsewhere):
// the pane goes to the list, the draft kept for the next `e` on that note (SPEC §4.4). True if it did.
const leaveGoneEdit = async ($: EngineInterface) => {
  const state = await read($, pane)
  if (state.mode !== 'edit' || (await isListed($, state, state.edit?.id))) return false
  // Only that edit: a key handled meanwhile may have left it, or started another.
  let isLeft = false
  await setPane($, current => {
    if (current.mode !== 'edit' || current.edit?.id !== state.edit?.id) return current
    isLeft = true
    return { ...current, mode: 'browse', focus: 'search' }
  })
  if (isLeft) focusKey($, SEARCH_KEY)
  return isLeft
}

const viewOf = async ($: EngineInterface): Promise<PaneView> => {
  let state = await read($, pane)
  const all = Object.values(await read($, notes))
  const broken = await read($, problems)
  const projects = projectsOf(all)
  const ctx: Ctx = { now: await $.clock.now(), current: project, labels: labelsOf(projects) }
  const lines = linesOf(ctx, state, all, broken)
  if (state.focus === 'line' && state.cursor !== null) {
    const at = lines.findIndex(line => line.key === state.cursor)
    if (at >= 0) lastCursorIndex = at
    else if (lines.length > 0) state = { ...state, cursor: lines[Math.min(lastCursorIndex, lines.length - 1)]?.key ?? null }
  }
  // The reader keeps its note by id: one sent or moved meanwhile stays in view, never its neighbour.
  // A deleted note (a tombstone) is gone, as the list has it.
  const reading = state.mode === 'read' ? all.find(note => note.id === state.reading && !note.deleted) : undefined
  const focus = focusOf(state, lines, broken.length, reading)
  const keys = keysFor(focus, state.scope)
  const noteLines = lines.filter((line): line is Extract<Line, { kind: 'note' }> => line.kind === 'note')
  const cursorNote = noteLines.find(line => line.key === state.cursor)?.note
  const preview = focus.kind === 'line' || state.mode !== 'browse' ? cursorNote : noteLines[0]?.note
  const unfiltered = visibleNotes(ctx, { ...state, query: '' }, all)
  const total = unfiltered.filter(({ note }) => note.status === 'open').length
  // What a search picks from: history too while it's on, never proposed.
  const searched = unfiltered.filter(({ note }) => note.status !== 'proposed').length
  const byId = new Map(all.map(note => [note.id, note]))
  const shownIds = new Set(noteLines.map(line => line.key))
  const movingNote = state.mode === 'move' ? noteLines.find(line => line.key === state.moving)?.note : undefined
  const target = state.capture.target
  const captureProject = target === 'unfiled' ? null : (projects.find(candidate => candidate.key === target) ?? project)
  const partial = {
    ctx,
    pane: state,
    focus,
    isInline: geometry.isInline,
    width: geometry.width,
    bodyRows: geometry.bodyRows,
    lines,
    preview,
    keys,
    problems: broken,
    counts: { shown: noteLines.length, total, searched },
    picksHidden: state.picks.filter(id => !shownIds.has(id)).length,
    bundle: state.picks.map(id => byId.get(id)).filter((note): note is Note => note !== undefined),
    reading,
    projects,
    captureLabel: labelOf(ctx, captureProject),
    targets: state.mode === 'target' ? targetsOf(ctx, projects, state.capture.find) : [],
    places: movingNote ? placesOf(ctx, projects, movingNote, state.moveFind) : [],
    showLegend: state.mode !== 'read' && state.picks.length === 0 && noteLines.some(line => line.note.by === 'claude'),
    syncStatus: syncStatusesOf(await read($, syncState), await read($, mirrorState)),
    updateNotice: await read($, updateNotice),
    tone,
  }
  const capacity = Math.max(1, geometry.bodyRows - chromeRows(partial))
  // The window follows the focused row (under the key sheet too), or the note being edited or moved.
  const isOnLine = focus.kind === 'line' || (focus.kind === 'sheet' && state.focus === 'line')
  const anchor = state.mode === 'edit' ? (state.edit?.id ?? null) : state.mode === 'move' ? state.moving : isOnLine ? state.cursor : null
  const page = pageOf(lines, state.offset, anchor, capacity)
  return { ...partial, page }
}

// ---- actions ----

// The scope when the person hasn't chosen one: this project until something is typed (SPEC §4.2).
const autoScope = (state: PaneState): PaneState['scope'] => (state.scopeChosen ? state.scope : state.query.trim() !== '' ? 'all' : 'project')

const changeNote = async ($: EngineInterface, id: string, edit: (note: Note) => Note | undefined) => {
  try {
    return await store.change(await storeIO($), id, edit)
  } catch (error) {
    noteProblem($, 'storage', error)
    toast($, TOAST.failed(error instanceof StorageError ? error.message : messageOf(error)))
    return undefined
  }
}

// `isAllowed`, when given, is asked of the note as read fresh under its lock: false leaves it as it is.
const setStatus = async ($: EngineInterface, id: string, status: NoteStatus, isUndoable = true, isAllowed?: (note: Note) => boolean) => {
  let before: NoteStatus | undefined
  const stamp = new Date(await $.clock.now()).toISOString()
  const changed = await changeNote($, id, note => {
    if (isAllowed && !isAllowed(note)) return undefined
    before = note.status
    return { ...note, status, sentAt: status === 'sent' ? stamp : note.sentAt }
  })
  if (changed && isUndoable && before !== undefined && before !== status) {
    const was = before
    await setPane($, state => ({ ...state, undo: [...state.undo, { kind: 'status' as const, id, before: was }].slice(-50) }))
  }
  return changed
}

// Marks notes sent once the prompt carrying them went in (SPEC §5), with this session's id.
const markSent = async ($: EngineInterface, ids: string[]) => {
  // Out of the picks first, so the poll doesn't report them dropped.
  await setPane($, state => ({ ...state, picks: state.picks.filter(id => !ids.includes(id)) }))
  const stamp = new Date(await $.clock.now()).toISOString()
  const sessionId = await $.session.id().catch(() => undefined)
  for (const id of ids) {
    await changeNote($, id, note => ({ ...note, status: 'sent', sentAt: stamp, context: { ...note.context, sentSessionId: sessionId } }))
  }
}

// The key sheet's open and close. Opened from a text field, where `i` would be typed, it takes the
// keys and hands them back to that field on close; opened on a row, the row keeps them.
const openSheet = async ($: EngineInterface) => {
  const state = await read($, pane)
  // The bundle and the pickers answer the chord so it doesn't reach the engine's own action, and
  // keep their place: the sheet would drop them.
  if (state.mode === 'bundle' || state.mode === 'read' || state.mode === 'move' || state.mode === 'target') return
  const from = state.mode === 'capture' || state.mode === 'edit' ? state.mode : state.focus === 'search' ? 'search' : null
  await setPane($, current => ({ ...current, mode: 'sheet', sheetPage: 0, sheetFrom: from }))
  if (from !== null) focusKey($, SHEET_KEY)
}

const closeSheet = async ($: EngineInterface) => {
  const state = await read($, pane)
  const from = state.sheetFrom ?? null
  // The note being edited may have gone meanwhile (archived elsewhere): then back to the list.
  const isEditGone = from === 'edit' && !(await isListed($, state, state.edit?.id))
  if (isEditGone) {
    await setPane($, current => ({ ...current, mode: 'browse', sheetFrom: null, focus: 'search' }))
    return focusKey($, SEARCH_KEY)
  }
  if (from === 'capture' || from === 'edit') {
    await setPane($, current => ({ ...current, mode: from, sheetFrom: null }))
    return focusKey($, from === 'capture' ? CAPTURE_KEY : EDIT_KEY)
  }
  await setPane($, current => ({ ...current, mode: 'browse', sheetFrom: null, ...(from === 'search' ? { focus: 'search' as const } : {}) }))
  if (from === 'search') focusKey($, SEARCH_KEY)
}

// One step back, for Esc: a mode to the list, a row to the search field, a query to empty. False
// at the top: the keys go to the prompt and the pane stays (the ui.close hook).
const goBack = async ($: EngineInterface) => {
  const state = await read($, pane)
  if (state.mode === 'edit') {
    // The draft is kept: editing the note again picks it back up.
    await setPane($, current => ({ ...current, mode: 'browse' }))
    if (state.edit) await focusLine($, state.edit.id)
    return true
  }
  if (state.mode === 'sheet' && (state.sheetFrom ?? null) !== null) {
    await closeSheet($)
    return true
  }
  // ⏎ in the reader goes back through act, from the view: Esc goes to the same row, the one that
  // took the note's place if it left the list.
  if (state.mode === 'read') return act($, 'back').then(() => true)
  if (state.mode === 'move' || state.mode === 'sheet' || state.mode === 'bundle') {
    await setPane($, current => ({ ...current, mode: 'browse', moving: null }))
    if (state.cursor !== null && state.focus === 'line') await focusLine($, state.cursor)
    else if (state.mode === 'bundle' && state.cursor !== null) await focusLine($, state.cursor)
    else focusKey($, SEARCH_KEY)
    return true
  }
  if (state.mode === 'target') return leaveTarget($)
  if (state.mode === 'capture') {
    await setPane($, current => ({ ...current, mode: 'browse', focus: 'search', capture: { ...current.capture, error: null } }))
    focusKey($, SEARCH_KEY)
    return true
  }
  if (state.focus === 'line' || state.focus === 'control') {
    await setPane($, current => ({ ...current, focus: 'search' }))
    focusKey($, SEARCH_KEY)
    return true
  }
  if (state.query.trim() !== '') {
    await setPane($, current => drawField({ ...current, query: '', offset: 0, cursor: null, scope: current.scopeChosen ? current.scope : 'project' }, 'q', ''))
    focusKey($, SEARCH_KEY)
    return true
  }
  return false
}

// Puts the pane's keyboard back where its state says: the selected row, or the search field.
const refocus = async ($: EngineInterface) => {
  if (!(await read($, isOpen))) return
  // Focusing an element only moves the pane's ring; opening it again with focus takes the keys.
  await $.ui.open({ id: PANE, title: 'ostrakon', focus: true, closeOnEscape: true }).catch(() => undefined)
  const state = await read($, pane)
  // The key sheet closed back to capture or the edit card (Esc): their field takes the keys again.
  if (state.mode === 'capture') return focusKey($, CAPTURE_KEY)
  if (state.mode === 'target') return focusKey($, TARGET_KEY)
  // The note being edited may have left the list while the prompt had the keys: then the list takes
  // them. The store's publish has done it already when a note changed; this holds whatever else.
  if (state.mode === 'edit') {
    if (!(await leaveGoneEdit($))) focusKey($, EDIT_KEY)
    return
  }
  if (state.mode === 'bundle') return focusKey($, SEND_KEY)
  if (state.mode === 'read') return focusKey($, READ_KEY)
  // The selected note may have left the list while the prompt had the keys: the line that took its
  // place (viewOf picks it, as realign does) takes them.
  const cursor = state.focus === 'line' ? (await viewOf($)).pane.cursor : null
  if (cursor !== null) return focusLine($, cursor)
  focusKey($, SEARCH_KEY)
}

// Spends the pane's fills of these texts that are still held (only queued ones, for a row), and
// answers them: one submit or entry marks a fill, never two.
const spendFills = async ($: EngineInterface, texts: string[], isQueuedOnly = false) => {
  let spent: Fill[] = []
  const spends = (fill: Fill) => texts.includes(fill.text) && (!isQueuedOnly || fill.isQueued)
  await setPane($, current => {
    spent = current.fills.filter(spends)
    if (spent.length === 0) return current
    return { ...current, fills: current.fills.filter(fill => !spends(fill)) }
  })
  return spent
}

// Focus a line by key once the next drawing has it: its slot in the window.
const focusLine = async ($: EngineInterface, key: string | null) => {
  if (key === null) {
    await setPane($, state => ({ ...state, focus: 'search' }))
    return focusKey($, SEARCH_KEY)
  }
  await setPane($, state => ({ ...state, cursor: key, focus: 'line', mode: state.mode === 'sheet' ? 'browse' : state.mode }))
  const view = await viewOf($)
  await setPane($, state => ({ ...state, offset: view.page.offset }))
  const slot = view.page.lines.findIndex(line => line.key === key)
  if (slot < 0) {
    await setPane($, state => ({ ...state, focus: 'search' }))
    return focusKey($, SEARCH_KEY)
  }
  lastElement = slotKey(slot)
  focusKey($, lastElement)
}

// After the lines shift under a focused row (a poll, an undo), puts the ring back on the selected
// line's slot so Enter and the letter keys act on the same row. Runs in turn with the pane's
// handlers (serially): read around one (its view before a g, the cursor after), it took the g's
// move for a note leaving the list and put the old row back.
const realign = async ($: EngineInterface) => {
  if (!(await read($, isOpen))) return
  const view = await viewOf($)
  if (view.focus.kind !== 'line' || view.pane.cursor === null) return
  // The selected note left the list: keep the line that took its place (viewOf picked it). A
  // cursor on the list by now was moved there since (a click lands outside the queue): it stands.
  const stored = (await read($, pane)).cursor
  if (stored !== view.pane.cursor) {
    const cursor = view.pane.cursor
    let isMoved = false
    await setPane($, state => {
      isMoved = view.lines.some(line => line.key === state.cursor)
      return isMoved ? state : { ...state, cursor }
    })
    if (isMoved) return
  }
  const slot = view.page.lines.findIndex(line => line.key === view.pane.cursor)
  if (slot >= 0 && slotKey(slot) !== lastElement && lastElement?.startsWith('slot-')) {
    lastElement = slotKey(slot)
    focusKey($, lastElement)
  }
}

// The terminal keeps the ring at its place among the controls across a redraw (pane.tsx), and the
// ↑ line above the rows is one of them: a move that pages it in or out leaves the ring a row off
// the one the mod just focused (below it, paging to the top; above it, paging down). So after
// such a redraw the ring goes back to the selected row's slot.
// `settles` counts the settles asked for: one stands only while no later settle, person's move or
// close came after it, so it never pulls the ring back from a row the person has since moved to.
// Until it runs, `isSettling`, a row's press acts on the selected row (pressSlot), not the row
// the ring was left on.
let drewAbove: boolean | undefined
// The rows the last drawing had: the ring on its last one is beside the ↓ line (stepOf).
let drawnRows = 0
let settles = 0
let isSettling = false
const cancelSettle = () => {
  settles += 1
  isSettling = false
}
const settleRing = async ($: EngineInterface, asked: number) => {
  if (asked !== settles) return
  const view = (await read($, isOpen)) ? await viewOf($) : undefined
  if (asked !== settles) return
  isSettling = false
  if (view?.focus.kind !== 'line' || view.pane.cursor === null) return
  const slot = view.page.lines.findIndex(line => line.key === view.pane.cursor)
  if (slot < 0 || !lastElement?.startsWith('slot-')) return
  lastElement = slotKey(slot)
  focusKey($, lastElement)
}

// Puts the held draft back and resets what lasts only while the pane is open. Runs from the mod's
// own close and from the ui.close hook (Esc, the close mark); the second run finds nothing held.
let closing: Promise<void> | undefined
const afterClose = ($: EngineInterface) => {
  // One cleanup at a time: the mod's own close and the ui.close hook can both run it.
  closing ??= cleanUp($).finally(() => {
    closing = undefined
  })
  return closing
}

// Puts the held draft back in the prompt: the whole prompt if it's empty, else after a blank line.
// The draft stays held if the prompt won't take it back; the next open merges it.
const giveBack = async ($: EngineInterface) => {
  const held = (await read($, pane)).stash
  if (held === '') return
  const box = await $.prompt.read().catch(() => ({ text: '' }))
  const filled = await $.prompt.fill({ text: joined(box.text, held), mode: 'replace' }).catch(() => ({ isFilled: false }))
  // Only what was put back leaves the stash; anything held since stays.
  if (filled.isFilled) await setPane($, current => ({ ...current, stash: current.stash === held ? '' : current.stash }))
}

const cleanUp = async ($: EngineInterface) => {
  generation += 1
  drewAbove = undefined
  ringAt = undefined
  cancelSettle()
  await giveBack($)
  // Closed on the edit card (or the key sheet over it), the pane opens on it again; anywhere else,
  // on the list, with any edit draft kept for the next `e` on that note.
  await setPane($, current =>
    drawnTyped({
      ...current,
      moving: null,
      mode: current.mode === 'edit' || (current.mode === 'sheet' && current.sheetFrom === 'edit') ? 'edit' : 'browse',
      sheetFrom: null,
      query: '',
      scope: 'project',
      scopeChosen: false,
      focus: 'search',
      offset: 0,
      // The next note goes to this project again, whatever the last capture picked (SPEC §4.4).
      capture: { ...current.capture, target: null, find: '' },
    }),
  )
  await update($, isOpen, () => false)
}

const closePane = async ($: EngineInterface) => {
  await afterClose($)
  await $.ui.close({ id: PANE }).catch(() => undefined)
}

// Whether the pane holds the keyboard, from the engine's own record; undefined when it can't say.
// geometry.isFocused is only as fresh as the last render.
const holdsKeys = async ($: EngineInterface) => {
  const panes = await $.ui.panes().catch(() => undefined)
  return panes?.find(candidate => candidate.id === PANE)?.isFocused
}

// The keyboard goes to the prompt and the pane stays open (SPEC §4.4): the held draft goes back.
// A mod can't give the prompt the keys, so the pane closes and opens again without them; the
// reopen is the press's, so it's placed at any width. Its own close skips the cleanup.
let isReopening = false
const handOff = async ($: EngineInterface) => {
  // The keys come back where the pane's state says (refocus): an open key sheet goes back to what
  // it was opened from (the list, if the note being edited has gone), the move picker to the list.
  const state = await read($, pane)
  if (state.mode === 'sheet') {
    const from = state.sheetFrom ?? null
    const isEditGone = from === 'edit' && !(await isListed($, state, state.edit?.id))
    const back = (from === 'capture' || from === 'edit') && !isEditGone ? from : 'browse'
    await setPane($, current => ({ ...current, mode: back, sheetFrom: null, ...(back === 'browse' && from !== null ? { focus: 'search' as const } : {}) }))
  } else if (state.mode === 'move') {
    await setPane($, current => ({ ...current, mode: 'browse', moving: null }))
  } else if (state.mode === 'target') {
    await setPane($, current => ({ ...current, mode: 'capture', capture: { ...current.capture, find: '' } }))
  }
  isReopening = true
  let why: string | undefined
  try {
    // A hook that refuses the close keeps the pane, the keys and the held draft as they are.
    const isClosed = await $.ui.close({ id: PANE }).then(
      () => true,
      error => {
        noteProblem($, 'pane not handed off', error)
        return false
      },
    )
    if (!isClosed) return
    await setPane($, drawnTyped)
    const opened = await $.ui.open({ id: PANE, title: 'ostrakon', closeOnEscape: true })
    if (!opened.isPlaced) why = opened.reason ?? 'not placed'
  } catch (error) {
    why = messageOf(error)
  } finally {
    isReopening = false
  }
  geometry.isFocused = false
  if (why === undefined) return giveBack($)
  noteProblem($, 'pane not reopened', why)
  await afterClose($)
}

// The open pane takes the keyboard back from the prompt. The engine gives it only over an empty
// prompt, so what's there is held, as at an open, after anything still held. Refused the keys (a
// dialog, a survey), the pane gives the draft straight back.
const takeKeys = async ($: EngineInterface) => {
  const box = await $.prompt.read().catch(() => ({ text: '' }))
  if (box.text !== '') {
    const emptied = await $.prompt.fill({ text: '', mode: 'replace' }).catch(() => ({ isFilled: false }))
    if (emptied.isFilled) await setPane($, current => ({ ...current, stash: joined(current.stash, box.text) }))
  }
  await refocus($)
  if ((await holdsKeys($)) === false) await giveBack($)
}

// ctrl+x tab (SPEC §4.5): the keyboard goes from the pane to the prompt or back. A closed pane
// opens with it.
const switchKeys = async ($: EngineInterface) => {
  if (!(await read($, isOpen))) return openPane($, 'browse')
  return ((await holdsKeys($)) ?? geometry.isFocused) ? handOff($) : takeKeys($)
}

// Opens the pane with the keyboard, holding the prompt's draft until it closes (SPEC §4.4).
const openPane = async ($: EngineInterface, mode: 'browse' | 'capture') => {
  const before = await read($, pane)
  const wasOpen = await read($, isOpen)
  // Already open (the person clicked into the prompt and ran /jot): the held draft stays held;
  // only a closed pane takes what's in the prompt now.
  let taken = ''
  if (!wasOpen) {
    const box = await $.prompt.read().catch(() => ({ text: '' }))
    if (box.text !== '') {
      const emptied = await $.prompt.fill({ text: '', mode: 'replace' }).catch(() => ({ isFilled: false }))
      if (emptied.isFilled) taken = box.text
    }
  }
  const all = await read($, notes)
  // The person's saved preference (ctrl+s to all): a closed pane opens on it.
  const isAllSaved = !wasOpen && (await $.store.get(SCOPE_KEY).catch(() => undefined)) === 'all'
  // The edit card comes back only if it was showing (under the key sheet too) when the pane closed.
  const wasEditing = before.mode === 'edit' || (before.mode === 'sheet' && before.sheetFrom === 'edit')
  const editing = mode === 'browse' && wasEditing ? before.edit : null
  // A note of another project needs scope all to be on the list again.
  const editsOther = editing !== null && all[editing.id] !== undefined && all[editing.id]?.project?.key !== project.key
  // And only over its row: a note sent or archived meanwhile (its Pocket chip, another session)
  // leaves the pane on the list, the draft kept for the next `e`.
  const resumesEdit = editing !== null && (await isListed($, { ...before, scope: editsOther || isAllSaved ? 'all' : before.scope }, editing.id))
  const orphan = heldOverReset
  heldOverReset = ''
  await setPane($, state => ({
    ...state,
    scope: (resumesEdit && editsOther) || isAllSaved ? 'all' : state.scope,
    scopeChosen: state.scopeChosen || isAllSaved,
    mode: resumesEdit ? 'edit' : mode,
    sheetFrom: resumesEdit ? null : state.sheetFrom,
    focus: mode === 'capture' || resumesEdit ? 'control' : 'search',
    cursor: resumesEdit ? (state.edit?.id ?? state.cursor) : state.cursor,
    stash: joined(orphan, state.stash, taken),
    capture: { ...state.capture, target: state.capture.target ?? project.key, error: null, saved: mode === 'capture' ? [] : state.capture.saved },
  }))
  let why: string | undefined
  try {
    const opened = await $.ui.open({ id: PANE, title: 'ostrakon', focus: true, closeOnEscape: true })
    if (!opened.isPlaced) why = opened.reason ?? 'not placed'
  } catch (error) {
    why = messageOf(error)
  }
  // The pane not opening is the kind of break a new Claude Code brings (SPEC §12, the load report).
  if (why !== undefined) noteProblem($, 'pane not opened', why)
  await update($, isOpen, () => why === undefined)
  if (why !== undefined) {
    await afterClose($)
    return why
  }
  // The notice is fresh whenever the pane opens: a restart is asked for as soon as `ostrakon update`
  // has run, not up to an hour later. The network still waits on the day-old cache.
  if (!wasOpen) void lookForUpdate($)
  if (resumesEdit) focusKey($, EDIT_KEY)
  return undefined
}

// The person's note; its chip draws fresh for MS.fresh, until a later save takes over.
const createNote = async ($: EngineInterface, text: string, target: NoteProject | null) => {
  const created = await store.create(await storeIO($), { text, by: 'you', project: target, context: {} })
  await update($, fresh, () => created.id)
  $.clock.after(MS.fresh, () => {
    update($, fresh, current => (current === created.id ? '' : current)).catch(error => reportStorage($, error))
  })
  return created
}

// Written only when it changes: prompt.edit runs on every key.
const markJotDraft = async ($: EngineInterface, isJot: boolean) => {
  if ((await read($, isJotDraft)) !== isJot) await update($, isJotDraft, () => isJot)
}

// A save from the prompt says so on the hint line for MS.saved, in place of a toast. A later save
// keeps its own time: the earlier one's timer leaves it up.
const showSaved = async ($: EngineInterface) => {
  const at = await $.clock.now()
  await update($, savedAt, () => at)
  $.clock.after(MS.saved, () => {
    update($, savedAt, current => (current === at ? 0 : current)).catch(error => reportStorage($, error))
  })
}

// Fills the prompt with the held draft, anything typed there since, and the note; closes the pane
// as afterFill says.
const fillPrompt = async ($: EngineInterface, text: string, ids: string[], isFromBand = false) => {
  const state = await read($, pane)
  const box = await $.prompt.read().catch(() => ({ text: '' }))
  const filled = await $.prompt.fill({ text: joined(state.stash, box.text, text), mode: 'replace' }).catch(() => ({ isFilled: false }))
  if (!filled.isFilled) {
    toast($, TOAST.notFilled)
    return false
  }
  await afterFill($, text, ids, isFromBand)
  return true
}

// Once the prompt holds `text`: the held draft is spent, and the person's submit carrying it marks
// `ids` sent. The pane closes if it's open, except on a fill from the band (SPEC §10): the band or
// the prompt holds the keys then, so the pane is beside the prompt, kept there to write with.
const afterFill = async ($: EngineInterface, text: string, ids: string[], isFromBand = false) => {
  // Added to the fills held for the next submit. The same text filled again counts once, for every
  // note that filled it.
  await setPane($, current => {
    // A fill already waiting in the queue stays queued: filling it again doesn't take it back.
    const same = current.fills.find(fill => fill.text === text)
    const fill = { text, ids: [...new Set([...(same?.ids ?? []), ...ids])], isQueued: same?.isQueued ?? false }
    return { ...current, stash: '', fills: [...current.fills.filter(other => other.text !== text), fill] }
  })
  if (!isFromBand && (await read($, isOpen))) await closePane($)
}

const act = async ($: EngineInterface, action: Action) => {
  const view = await viewOf($)
  const state = view.pane
  const line = view.lines.find(candidate => candidate.key === state.cursor)
  // In the reader, its own note: the cursor's line may have moved on under it.
  const note = state.mode === 'read' ? view.reading : line?.kind === 'note' ? line.note : undefined
  const at = line ? view.lines.indexOf(line) : -1
  switch (action) {
    case 'down':
    case 'up': {
      const step = action === 'down' ? 1 : -1
      if (state.mode === 'read') return scrollRead($, step)
      // The key sheet pages round instead.
      if (view.focus.kind === 'sheet') {
        const { page, pages } = view.focus
        await setPane($, current => ({ ...current, sheetPage: (page + step + pages) % pages }))
        return
      }
      // Off either end, round to the other: ↓ on the last row goes to the top, ↑ on the first to the
      // bottom. With no row selected, either goes to the top.
      const count = view.lines.length
      const next = view.lines[at < 0 ? 0 : (at + step + count) % count]
      if (next) await focusLine($, next.key)
      return
    }
    case 'top': {
      // Pressed again on the top row, to the bottom: `G` can't be a hotkey (SPEC §2.2).
      const next = at === 0 ? view.lines[view.lines.length - 1] : view.lines[0]
      if (next) await focusLine($, next.key)
      return
    }
    case 'pick': {
      if (!note) return
      if (note.status !== 'open' && note.status !== 'proposed') return toast($, TOAST.onlyOpen)
      await setPane($, current => ({
        ...current,
        picks: current.picks.includes(note.id) ? current.picks.filter(id => id !== note.id) : [...current.picks, note.id],
      }))
      return
    }
    case 'clearPicks':
      await setPane($, current => ({ ...current, picks: [], undo: [...current.undo, { kind: 'picks', before: current.picks }] }))
      return
    case 'toPrompt': {
      if (state.mode === 'bundle')
        return fillPrompt(
          $,
          bundleText(view.ctx, view.bundle),
          view.bundle.map(item => item.id),
        )
      if (note) return fillPrompt($, dispatchText(view.ctx, note), [note.id])
      return
    }
    case 'issue': {
      // Offered only on an open note; one filed or sent since the keys were drawn isn't filed again.
      if (note?.status !== 'open') return
      const text = issueText(note)
      if (text !== undefined) return fillPrompt($, text, [note.id])
      return
    }
    case 'send': {
      const sending = state.mode === 'bundle' ? view.bundle : note ? [note] : []
      if (sending.length === 0) return
      const text = state.mode === 'bundle' ? bundleText(view.ctx, sending) : dispatchText(view.ctx, sending[0] as Note)
      const ids = sending.map(item => item.id)
      // @file mentions aren't expanded for a plugin's prompt: those go through the person's Enter.
      if (/(^|\s)@\S/.test(text)) {
        toast($, TOAST.mentions)
        return fillPrompt($, text, ids)
      }
      // Not awaited: mid-turn the submit waits for the turn. The pane closes only once the prompt is
      // in, and only if it's still the same opening; a drop or failure leaves the pane, the picks
      // and the held draft as they were. A note already on its way isn't sent twice.
      if (ids.some(id => pending.has(id))) return
      for (const id of ids) pending.add(id)
      const opening = generation
      $.prompt
        .submit({ text, asUser: true })
        .then(
          async result => {
            if ('drop' in result && result.drop) return toast($, TOAST.notSent(result.drop))
            if ((result.text ?? text).includes(text)) await markSent($, ids)
            if (generation === opening) await closePane($)
          },
          error => toast($, TOAST.notSent(messageOf(error))),
        )
        .catch(error => reportStorage($, error))
        .finally(() => {
          for (const id of ids) pending.delete(id)
        })
      return
    }
    case 'read':
      if (!note) return
      await setPane($, current => ({ ...current, mode: 'read', reading: note.id, readOffset: 0 }))
      focusKey($, READ_KEY)
      return
    case 'bundle':
      if (state.picks.length === 0) return toast($, TOAST.pickFirst)
      await setPane($, current => ({ ...current, mode: 'bundle' }))
      focusKey($, SEND_KEY)
      return
    case 'edit': {
      if (!note) return
      // Editing the same note again picks its kept draft back up.
      await setPane($, current => ({
        ...current,
        mode: 'edit',
        edit: current.edit?.id === note.id ? current.edit : { id: note.id, draft: note.text.replaceAll('\r\n', '\n') },
      }))
      focusKey($, EDIT_KEY)
      return
    }
    case 'archive':
      if (!note) return
      if (await setStatus($, note.id, 'archived')) toast($, TOAST.archived)
      return
    case 'restore':
      if (note && (note.status === 'sent' || note.status === 'archived')) {
        if (await setStatus($, note.id, 'open')) toast($, TOAST.restored)
      }
      return
    case 'undo': {
      if (note && (note.status === 'sent' || note.status === 'archived')) return act($, 'restore')
      const last = state.undo[state.undo.length - 1]
      if (!last) return toast($, TOAST.nothingToUndo)
      // The entry goes only once its reversal is written; a failed one stays for another try.
      let isDone = true
      if (last.kind === 'picks') await setPane($, current => ({ ...current, picks: last.before }))
      else if (last.kind === 'status') isDone = (await changeNote($, last.id, item => ({ ...item, status: last.before }))) !== undefined
      else if (last.kind === 'text') isDone = (await changeNote($, last.id, item => ({ ...item, text: last.before }))) !== undefined
      else isDone = (await changeNote($, last.id, item => ({ ...item, project: last.before }))) !== undefined
      if (!isDone) return
      await setPane($, current => ({ ...current, undo: current.undo.slice(0, -1) }))
      toast($, TOAST.undone)
      await realign($)
      return
    }
    case 'move':
      if (!note) return
      await setPane($, current => ({ ...current, mode: 'move', moving: note.id, moveFind: '', moveAt: undefined }))
      focusKey($, MOVE_KEY)
      return
    case 'copy':
      if (!note) return
      await $.ui.copy({ text: note.text }).catch(() => undefined)
      toast($, TOAST.copied)
      return
    case 'history':
      // On a bare heading, the history shows unfolded, so `h` always shows something.
      await setPane($, current => ({
        ...current,
        history: !current.history,
        folded: line?.kind === 'group' && line.isBare ? current.folded.filter(group => group !== line.group) : current.folded,
      }))
      return
    case 'fold': {
      const group = line?.kind === 'group' ? line.group : line?.kind === 'note' ? line.group : undefined
      if (group === undefined) return
      await setPane($, current => ({
        ...current,
        folded: current.folded.includes(group) ? current.folded.filter(key => key !== group) : [...current.folded, group],
      }))
      await focusLine($, `group:${group}`)
      return
    }
    case 'search':
      await setPane($, current => ({ ...current, mode: 'browse', focus: 'search' }))
      focusKey($, SEARCH_KEY)
      return
    case 'new':
      await setPane($, current => ({
        ...current,
        mode: 'capture',
        focus: 'control',
        capture: { ...current.capture, target: current.capture.target ?? project.key, find: '', error: null },
      }))
      focusKey($, CAPTURE_KEY)
      return
    case 'scope':
      if (state.mode === 'capture') {
        await setPane($, current => ({ ...current, mode: 'target', capture: { ...current.capture, find: '', at: undefined } }))
        focusKey($, TARGET_KEY)
        return
      }
      if (state.mode === 'target') return leaveTarget($)
      // Answered so it doesn't reach the engine's own action, but the edit card (or the key sheet
      // over it) has no scope: a flip could drop the note being edited from the list.
      if (state.mode === 'edit' || (state.mode === 'sheet' && state.sheetFrom === 'edit')) return
      await setPane($, current => ({ ...current, scope: current.scope === 'project' ? 'all' : 'project', scopeChosen: true, offset: 0 }))
      // Remembered across opens and sessions: all sticks; back to this project restores the
      // defaults (search starts here, the list and typing look everywhere).
      if ((await read($, pane)).scope === 'all') await $.store.set(SCOPE_KEY, 'all').catch(error => reportStorage($, error))
      else await $.store.delete(SCOPE_KEY).catch(error => reportStorage($, error))
      return
    case 'keys':
    case 'details':
      if (state.mode === 'sheet') return closeSheet($)
      return openSheet($)
    case 'close':
    case 'toggle':
      await closePane($)
      return
    case 'keep':
      if (note) await setStatus($, note.id, 'open')
      return
    case 'dismiss':
      if (note) await setStatus($, note.id, 'dismissed')
      return
    case 'back':
      // An edit draft is kept, as Esc keeps it: editing the note again picks it back up.
      await setPane($, current => ({ ...current, mode: 'browse' }))
      if (state.cursor !== null) await focusLine($, state.cursor)
      else focusKey($, SEARCH_KEY)
      return
  }
}

// ---- input handlers ----

const searchInput = async ($: EngineInterface, value: string) => {
  await setPane($, state => ({
    ...state,
    query: value,
    scope: autoScope({ ...state, query: value }),
    offset: 0,
    cursor: null,
    focus: 'search',
  }))
}

const searchSubmit = async ($: EngineInterface, value: string) => {
  const view = await viewOf($)
  // With only this project's bare heading, Enter goes to it, as `⏎ to list` says.
  const first =
    view.lines.find(line => line.kind === 'note') ?? (value.trim() === '' ? view.lines.find(line => line.kind === 'group' && line.isBare) : undefined)
  if (first) {
    // The field empties itself on Enter: the query is drawn back.
    await setPane($, state => drawField(state, 'q', state.query))
    return focusLine($, first.key)
  }
  // A search that found nothing becomes a note: its words, not its tokens (@infra, is:sent).
  const text = parseQuery(value).words.trim()
  if (text === '') {
    await setPane($, state => drawField(state, 'q', value))
    return
  }
  try {
    await createNote($, text, project)
    await showSaved($)
    // Something typed while it saved is a new search: leave it.
    await setPane($, state => (state.query === value ? { ...state, query: '', scope: state.scopeChosen ? state.scope : 'project' } : state))
  } catch (error) {
    noteProblem($, 'storage', error)
    toast($, TOAST.failed(messageOf(error)))
    await setPane($, state => drawField(state, 'q', value))
  }
}

const captureSubmit = async ($: EngineInterface, value: string) => {
  const text = value.trim()
  if (text === '') {
    await setPane($, state => ({ ...state, mode: 'browse', focus: 'search', capture: { ...state.capture, draft: '', error: null } }))
    return focusKey($, SEARCH_KEY)
  }
  const view = await viewOf($)
  const target = view.pane.capture.target
  const into = target === 'unfiled' ? null : (view.projects.find(item => item.key === target) ?? project)
  try {
    await createNote($, text, into)
    // Text typed while the save ran is the next note: leave it.
    await setPane($, state => ({
      ...state,
      capture: {
        ...state.capture,
        draft: state.capture.draft === value ? '' : state.capture.draft,
        error: null,
        saved: [...state.capture.saved, text].slice(-10),
      },
    }))
  } catch (error) {
    noteProblem($, 'storage', error)
    await setPane($, state => {
      const failed = { ...state, capture: { ...state.capture, error: TOAST.failed(messageOf(error)) } }
      return state.capture.draft === value ? drawField(failed, 'capture', value) : failed
    })
  }
}

const editSubmit = async ($: EngineInterface, value: string) => {
  const state = await read($, pane)
  if (!state.edit) return
  const id = state.edit.id
  const text = value.trim()
  let before: string | undefined
  if (text !== '') {
    const changed = await changeNote($, id, note => {
      before = note.text
      return note.text === text ? undefined : { ...note, text }
    })
    if (!changed) {
      // Kept in the field (the Input emptied itself on Enter) for another try.
      await setPane($, current => drawField(current, 'edit', value))
      return
    }
    const was = before
    if (was !== undefined && was !== text)
      await setPane($, current => ({ ...current, undo: [...current.undo, { kind: 'text' as const, id, before: was }].slice(-50) }))
  }
  await setPane($, current => ({ ...current, mode: 'browse', edit: null }))
  await focusLine($, id)
}

// Back from capture's target picker to capture, the draft as it was.
const leaveTarget = async ($: EngineInterface) => {
  await setPane($, current => ({ ...current, mode: 'capture', capture: { ...current.capture, find: '', at: undefined } }))
  focusKey($, CAPTURE_KEY)
  return true
}

// Enter in the picker: the first project that matches becomes capture's target. With nothing
// matching, the picker stays, its text drawn again (the field emptied itself on Enter).
const targetSubmit = async ($: EngineInterface, value: string) => {
  // An Enter that lands after ctrl+s or Esc already went back picks nothing.
  if ((await read($, pane)).mode !== 'target') return
  const view = await viewOf($)
  const first = targetsOf(view.ctx, view.projects, value)[0]
  if (!first) {
    await setPane($, current => drawField(current, 'target', value))
    return
  }
  await setPane($, current => ({ ...current, capture: { ...current.capture, target: first.value } }))
  await leaveTarget($)
}

// Enter on one of the picker's rows (reached with ↓): that project becomes capture's target.
const targetPick = async ($: EngineInterface, value: string) => {
  if ((await read($, pane)).mode !== 'target') return
  await setPane($, current => ({ ...current, capture: { ...current.capture, target: value } }))
  await leaveTarget($)
}

// Enter in the move picker: the note goes to the first place that matches. With nothing matching,
// the picker stays, its text drawn again (the field emptied itself on Enter).
const moveSubmit = ($: EngineInterface, value: string) =>
  moveNote(
    $,
    (view, note) => placesOf(view.ctx, view.projects, note, value)[0]?.value,
    () => setPane($, current => drawField(current, 'move', value)),
  )

// Enter on one of the move picker's rows (reached with ↓): the note goes there.
const movePick = ($: EngineInterface, value: string) =>
  moveNote(
    $,
    () => value,
    async () => undefined,
  )

// Moves the note the picker opened on to the place `choose` names; none, `onNone` runs instead.
const moveNote = async ($: EngineInterface, choose: (view: PaneView, note: Note) => string | undefined, onNone: () => Promise<unknown>) => {
  // An Enter that lands after Esc already went back moves nothing.
  if ((await read($, pane)).mode !== 'move') return
  const view = await viewOf($)
  // The note fixed when the picker opened: if it left the list meanwhile, nothing moves.
  const note = view.lines.find(line => line.key === view.pane.moving)
  if (note?.kind !== 'note') {
    await setPane($, state => ({ ...state, mode: 'browse', moving: null }))
    return
  }
  const place = choose(view, note.note)
  if (place === undefined) {
    await onNone()
    return
  }
  const into = place === 'unfiled' ? null : (view.projects.find(item => item.key === place) ?? null)
  const before = note.note.project
  const changed = await changeNote($, note.note.id, item => ({ ...item, project: into }))
  await setPane($, state => ({
    ...state,
    mode: 'browse',
    moving: null,
    undo: changed ? [...state.undo, { kind: 'project' as const, id: note.note.id, before }].slice(-50) : state.undo,
  }))
  if (changed) toast($, TOAST.moved(labelOf(view.ctx, into)))
  // Moved out of the list (this project's scope), the line that took its place is selected, as
  // after an archive (SPEC §4.8); none left, the search field.
  await setPane($, state => ({ ...state, cursor: note.note.id, focus: 'line' }))
  await focusLine($, (await viewOf($)).pane.cursor)
}

// A row pressed, as the render it was pressed in drew it: `key` the line drawn there. A press on
// the selected row (Enter, which presses the ring's row) acts on the selection as it is now, so a
// move still in the queue (↓ then Enter at once) counts; any other row acts on the line drawn
// there, never on whatever the slot holds once the window has paged.
// A move in the queue that left the rows (↑ on the top row, to the search field) leaves the
// selection's press nothing to act on.
const pressSlot = async ($: EngineInterface, key: string | undefined, isSelection: boolean) => {
  const view = await viewOf($)
  if (isSelection && view.focus.kind !== 'line') return
  const wanted = isSelection && view.pane.cursor !== null ? view.pane.cursor : key
  const line = view.lines.find(candidate => candidate.key === wanted)
  if (!line) return
  await setPane($, state => ({ ...state, cursor: line.key, focus: 'line' }))
  await act($, line.kind === 'note' ? 'read' : line.kind === 'group' ? (line.isBare ? 'history' : 'fold') : 'details')
}

// Scrolls the reader a line, kept within its note.
const scrollRead = async ($: EngineInterface, step: number) => {
  const view = await viewOf($)
  if (view.pane.mode !== 'read' || !view.reading) return
  // From the offset drawn: a stored one past the end (the pane grew since) is clamped first.
  const text = view.reading.text
  await setPane($, current => {
    const { offset, max } = readFit(view, text, current.readOffset ?? 0)
    return { ...current, readOffset: Math.max(0, Math.min(max, offset + step)) }
  })
}

const digit = async ($: EngineInterface, n: number) => {
  const view = await viewOf($)
  for (const [key, number] of view.page.numbers) if (number === n) return focusLine($, key)
}

// ---- the band ----

// A Pocket chip: the note goes into the prompt (SPEC §10); a chip never opens the pane, and leaves
// one that's open beside the prompt open.
const pocketChip = async ($: EngineInterface, n: number, id: string) => {
  const note = await openNote($, id)
  if (note === undefined) return
  if (await fillPrompt($, await pocketText($, note), [note.id], true)) toast($, TOAST.inPrompt(n))
}

const openNote = async ($: EngineInterface, id: string) => {
  const note = (await read($, notes))[id]
  return note?.status === 'open' ? note : undefined
}

const pocketText = async ($: EngineInterface, note: Note) => {
  const ctx: Ctx = { now: await $.clock.now(), current: project, labels: labelsOf(projectsOf(Object.values(await read($, notes)))) }
  return dispatchText(ctx, note)
}

// `;` then a digit, typed into an empty prompt, presses the band's chip of that number (SPEC §10):
// Pocket's fills the prompt with its note, the harvest's keeps its proposal, and `;0` keeps them
// all. `shown` is what the band showed when the key was typed, so a key waiting its turn still
// acts on the chip the person saw. Answers the prompt after the key, or undefined when the band
// drew no such chip, so the digit goes in as typed.
const pressBandKey = async ($: EngineInterface, shown: Drawn, n: number): Promise<{ text: string; cursor: number } | undefined> => {
  if (shown === null) return undefined
  const chip = shown.chips.find(candidate => candidate.n === n)
  if (shown.kind === 'harvest') {
    const ids = n === 0 ? shown.ids : chip ? [chip.id] : []
    if (ids.length === 0) return undefined
    await keep($, ids)
    return { text: '', cursor: 0 }
  }
  if (!chip) return undefined
  const note = await openNote($, chip.id)
  // Gone since the band was drawn: the key does nothing, as a press of its chip would.
  if (note === undefined) return { text: '', cursor: 0 }
  const text = await pocketText($, note)
  const filled = joined((await read($, pane)).stash, text)
  await afterFill($, text, [note.id], true)
  toast($, TOAST.inPrompt(n))
  return { text: filled, cursor: filled.length }
}

// Whether nothing draws this session (`claude -p`, the Agent SDK). A Claude Code that can't say has a
// display: the pane is tried, as before.
const isUndrawn = async ($: EngineInterface) => {
  try {
    return (await $.session.surfaces()).length === 0
  } catch {
    return false
  }
}

// T3 Code, while it draws no mods: a person types there, so `//` and `;2` are read from what they
// send. Any other undrawn session may be a script, whose prompts are never touched.
const isInT3 = async ($: EngineInterface) => (await $.env.get('CLAUDE_CODE_ENTRYPOINT')) === 't3-code' && (await isUndrawn($))

// Kept by thread, as well as here: the next message can reach a Claude Code started since (src/t3.ts).
const listPath = async ($: EngineInterface) => {
  const thread = await $.env.get('T3CODE_THREAD_ID')
  return thread ? listPathOf(cacheDirOf((await storeIO($)).env), thread) : undefined
}
const keepListed = async ($: EngineInterface, ids: string[]) => {
  listed = ids
  const path = await listPath($)
  if (path === undefined) return
  const io = await storeIO($)
  try {
    await io.mkdirs(path.replace(/\/[^/]+$/, ''))
    await io.write(path, JSON.stringify(ids))
  } catch {
    // The numbers still work for as long as this process runs.
  }
}
const readListed = async ($: EngineInterface) => {
  const path = await listPath($)
  if (listed.length > 0 || path === undefined) return listed
  return parseList(await (await storeIO($)).read(path).catch(() => ''))
}

const listNotes = async ($: EngineInterface, hasKeys: boolean) => {
  await store.scan(await storeIO($)).catch(error => reportStorage($, error))
  const all = Object.values(await read($, notes))
  const shown = listedOf(all, project.key)
  if (hasKeys)
    await keepListed(
      $,
      shown.map(note => note.id),
    )
  const total = all.filter(note => !note.deleted && note.status === 'open' && note.project?.key === project.key).length
  return listText(project.name, shown, total, hasKeys)
}

// What a typed `//` or `;2` comes to: a reply that ends it there, or the note to send in its place.
const answerTyped = async ($: EngineInterface, typed: Typed): Promise<{ reply: string } | { text: string; note: Fill }> => {
  if (typed.kind === 'jot') {
    if (typed.text === '') return { reply: TYPED.noText }
    try {
      await createNote($, typed.text, project)
      return { reply: TYPED.saved(project.name) }
    } catch (error) {
      noteProblem($, 'storage', error)
      return { reply: oneLine(TOAST.failed(messageOf(error))) }
    }
  }
  const ids = await readListed($)
  if (ids.length === 0) return { reply: TYPED.noList }
  await store.scan(await storeIO($)).catch(error => reportStorage($, error))
  const id = ids[typed.n - 1]
  const note = id === undefined ? undefined : await openNote($, id)
  if (note === undefined) return { reply: TYPED.noNote(typed.n) }
  const text = await pocketText($, note)
  return { text: joined(text, typed.rest), note: { text, ids: [note.id], isQueued: true } }
}

// What the panel in T3 Code put in this thread's message box (SPEC §9.8), as fills held for this
// submit. Read once: the next submit is the only one that counts, whether it carries the text or not.
const takePanelFills = async ($: EngineInterface): Promise<Fill[]> => {
  const thread = await $.env.get('T3CODE_THREAD_ID')
  if (!thread) return []
  const io = await storeIO($)
  const path = fillPathOf(cacheDirOf(io.env), thread)
  if (!(await io.exists(path).catch(() => false))) return []
  const fills = parseFills(await io.read(path).catch(() => ''))
  await io.remove(path).catch(() => false)
  return fills.map(fill => ({ ...fill, isQueued: false }))
}

// The proposals of the last turn still waiting, in the order they were made: none once another
// prompt started a turn, while a turn runs, or after /clear (SPEC §10). Decided here, at draw time,
// so a review that lands late needs no check of its own.
const proposalsOf = async ($: EngineInterface) => {
  const shown = await read($, harvest)
  if (!isHarvestShown(shown, await read($, turns))) return []
  return waitingProposals(shown, await read($, notes))
}

// Keeps proposals: only one still proposed under the lock becomes open (another session may have
// dismissed it since the last poll).
const keep = async ($: EngineInterface, ids: string[]) => {
  let kept = 0
  for (const id of ids) {
    // A change that applies nothing resolves to the note as it was: count only real keeps.
    let isKept = false
    const changed = await changeNote($, id, note => {
      isKept = note.status === 'proposed'
      return isKept ? { ...note, status: 'open' } : undefined
    })
    if (changed && isKept) kept += 1
  }
  if (kept > 0) toast($, TOAST.kept(kept))
}

// This turn's proposals: Claude's, in this project, carrying the turn's id (a note without one, a
// subagent's jot, belongs to no turn). Kept as its prompt's harvest; the band decides when drawn
// whether that's still the latest turn. A turn that proposed nothing leaves the last harvest as
// it was; a continuation's proposals join its prompt's; and a harvest never replaces one of a
// prompt that started later.
const collectHarvest = async ($: EngineInterface, turn: RunningTurn) => {
  await storeIO($)
    .then(store.scan)
    .catch(error => reportStorage($, error))
  const made = turnProposals(Object.values(await read($, notes)), project.key, turn.turnId).map(note => note.id)
  if (made.length === 0) return
  const all = await read($, notes)
  const created = (id: string) => all[id]?.created ?? ''
  let started = ''
  await update($, harvest, current => {
    const merged = mergeHarvest(current, turn.prompt, made, created)
    started = merged !== null && merged.turnId !== current?.turnId ? merged.turnId : ''
    return merged
  })
  if (started !== '') await countHarvest($, started)
}

// A new turn's harvest, counted once: the first few carry the hint line (SPEC §10).
const countHarvest = async ($: EngineInterface, turnId: string) => {
  const stored = await $.store.get(HARVEST_HINTS_KEY).catch(() => undefined)
  const shown = typeof stored === 'number' && Number.isFinite(stored) ? stored : 0
  if (shown >= TEXT.harvestHintTimes) return
  await update($, harvestHint, () => turnId)
  await $.store.set(HARVEST_HINTS_KEY, shown + 1).catch(error => reportStorage($, error))
}

// Harvest's review of a finished turn (SPEC §8): one fork over the session's transcript (or, in
// light mode, one small-model completion over the turn's prompt, answer and notes) for side
// issues worth keeping, proposed as this turn's. Runs after the turn; the band picks them up.
const reviewTurn = async ($: EngineInterface, turn: RunningTurn, answer: string) => {
  if (!isProjectKnown) return
  // Read before the question: a /clear while it's out moves the session on.
  const sessionId = await $.session.id().catch(() => undefined)
  const all = Object.values(await read($, notes))
  // What Claude jotted this turn is saved already: the review leaves it out.
  const jotted = all.filter(note => note.by === 'claude' && note.context.turnId === turn.turnId).map(note => note.text)
  const room = harvestOptions.max
  // The mode is read once: a review runs in the one it started in. The start time is taken here,
  // before the check, so no wait sits between the check and the model call.
  const { mode } = harvestOptions
  const started = await $.clock.now()
  // The fork reads the main thread's last request: once a newer prompt started, or the
  // conversation ended (/clear, /resume leave no latest prompt), that's no longer this turn's, so
  // this turn goes unreviewed.
  if (!canReview(turnState, turn)) {
    $.ui.log(`ostrakon: harvest review skipped: a newer turn or conversation started`, { to: 'debug' })
    return
  }
  const reply =
    mode === 'light'
      ? await $.model.complete(lightRequest(turn.prompt.text, answer, jotted, room))
      : await $.model.fork({ prompt: reviewPrompt(answer, jotted, room) })
  const usage = 'usage' in reply ? reply.usage : { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  $.ui.log(
    `ostrakon: harvest review (${mode}) ${reply.isAnswered ? 'answered' : reply.reason} in ${(await $.clock.now()) - started} ms: input=${usage.input_tokens} output=${usage.output_tokens} cacheRead=${usage.cache_read_input_tokens} cacheCreate=${usage.cache_creation_input_tokens}`,
    { to: 'debug' },
  )
  if (!reply.isAnswered) {
    $.ui.log(`ostrakon: harvest review skipped: ${reply.reason}`, { to: 'debug' })
    return
  }
  // A reply that repeats a jot it was told about, a note already waiting in this project or itself
  // doesn't propose it again.
  const same = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim()
  const saved = new Set(jotted.map(same))
  const waiting = Object.values(await read($, notes))
  const found = parseReview(reply.text)
    .filter(text => !saved.has(same(text)) && duplicateOf(waiting, text, project) === undefined)
    .filter((text, at, all) => all.findIndex(other => same(other) === same(text)) === at)
    .slice(0, room)
  if (found.length === 0) return
  for (const text of found) {
    await saveUnlessWaiting($, {
      text,
      by: 'claude',
      status: 'proposed',
      project,
      context: { ...(sessionId !== undefined ? { sessionId } : {}), turnId: turn.turnId },
    })
  }
  // Shown only while this turn is still the latest; otherwise they wait in the pane.
  await collectHarvest($, turn)
}

// Drops picks that stopped being open (archived, sent or changed in another session).
const prunePicks = async ($: EngineInterface) => {
  if ((await read($, pane)).picks.length === 0) return
  const all = await read($, notes)
  const isLive = (id: string) => all[id]?.status === 'open' || all[id]?.status === 'proposed'
  let dropped = 0
  await setPane($, current => {
    const kept = current.picks.filter(isLive)
    dropped = current.picks.length - kept.length
    return dropped === 0 ? current : { ...current, picks: kept }
  })
  if (dropped > 0) toast($, TOAST.pickDropped(dropped))
}

// What the session's sync needs from the engine. $ stays in this file: the coordinator gets closures.
const syncHost = ($: EngineInterface): SyncHost => ({
  storeIO: () => storeIO($),
  local: () => read($, notes),
  // Streamed, though it's read whole: a headless Claude Code starts no turn, and doesn't exit, while
  // a plugin's $.http.fetch is out, and the hub's long poll nearly always is. It doesn't wait for a
  // stream (tools/turn-wait.test.ts).
  fetch: async (url, init) => {
    const stream = $.http.stream(url, init)
    let text = ''
    for await (const piece of stream) text += piece.text ?? ''
    const { status, ok } = await stream.result
    return { status, ok, text }
  },
  realpath: async path => {
    const real = await $.process.run(['realpath', '-m', '--', path])
    return real.exitCode === 0 ? real.stdout.trim() : undefined
  },
  run: argv => $.process.run(argv),
  after: (ms, fn) => void $.clock.after(ms, fn),
  setState: async (name, fn) => {
    await (name === 'hub' ? update($, syncState, fn) : update($, mirrorState, fn))
  },
  report: (where, message) => recordProblem($, where, message),
  warn: (where, error) => noteProblem($, where, error),
})

// ---- update notice (src/update.ts) ----

// The updateCheck option; on by default.
const updateOptions = { isOn: true }
// The version this module was loaded with, read at session start (a reload reads it again).
let runningVersion: Version | undefined
let isUpdateLooking = false

const manifestVersion = async ($: EngineInterface) =>
  versionOf((JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))) as { version?: unknown }).version)

// Asks the checkout's remote for its release tags, once a day for the whole machine (the cache
// file), and sets the footer's notice from that and the version on disk. Quiet when anything fails:
// offline, no remote, a refusal. Only for a checkout the install script loads, never a marketplace
// copy, and never with the check off or CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC set.
const lookForUpdate = async ($: EngineInterface) => {
  if (isUpdateLooking) return
  isUpdateLooking = true
  try {
    const root = $.plugin.root.replace(/\/+$/, '')
    const checkout = root.replace(/\/plugin$/, '')
    const isCheckout = checkout !== root && !isMarketplaceRoot(root) && (await $.fs.exists(`${checkout}/.git`))
    if (!updateOptions.isOn || !isCheckout) {
      await update($, updateNotice, () => '')
      return
    }
    const onDisk = await manifestVersion($).catch(() => undefined)
    const path = `${cacheDirOf(await cacheEnv($))}/update.json`
    let cache = cacheOf(await $.fs.read(path).then(String, () => undefined))
    const now = await $.clock.now()
    if (isStale(cache, now) && !(await $.env.get('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'))) {
      // Never a prompt: no credential helper asks, and ssh fails rather than ask for a passphrase
      // (unless the person set their own ssh command).
      const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' }
      if (!(await $.env.get('GIT_SSH_COMMAND'))) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
      const listed = await $.process.run(['git', '-C', checkout, 'ls-remote', '--tags', '--refs', 'origin', 'v*'], { env, timeoutMs: 20_000 })
      if (listed.exitCode === 0) {
        const newest = newestTag(listed.stdout)
        cache = { checkedAt: now, newest: newest ? shown(newest) : '' }
        await $.process.run(['mkdir', '-p', path.replace(/\/[^/]+$/, '')])
        const tmp = `${path}.${Math.random().toString(36).slice(2)}.tmp`
        await $.fs.write(tmp, `${JSON.stringify(cache)}\n`)
        await $.process.run(['mv', '-f', tmp, path])
      } else {
        $.ui.log(`ostrakon: update check: git exited ${listed.exitCode}`, { to: 'debug' })
      }
    }
    const notice = noticeOf(runningVersion, onDisk, versionOf(cache?.newest))
    await update($, updateNotice, () => notice)
  } catch (error) {
    $.ui.log(`ostrakon: update check: ${messageOf(error)}`, { to: 'debug' })
  } finally {
    isUpdateLooking = false
  }
}

// Replaced in register once the person's notesDir option is known.
let store = createStore()

export const register: Register = (on, options) => {
  const notesDir = typeof options.notesDir === 'string' && options.notesDir !== '' ? options.notesDir : undefined
  store = createStore(notesDir)
  pocketOptions.isOn = options.pocket !== false
  hubOptions.url = typeof options.hubUrl === 'string' ? options.hubUrl.trim() : ''
  hubOptions.token = typeof options.hubToken === 'string' ? options.hubToken.trim() : ''
  mirrorOptions.dir = typeof options.mirrorDir === 'string' ? options.mirrorDir.trim() : ''
  harvestOptions.isOn = options.harvest === true
  harvestOptions.mode = harvestModeOf(options.harvestMode)
  harvestOptions.max =
    typeof options.harvestMaxPerTurn === 'number' && Number.isFinite(options.harvestMaxPerTurn)
      ? Math.max(1, Math.min(9, Math.floor(options.harvestMaxPerTurn)))
      : 3
  pocketOptions.max = typeof options.pocketMax === 'number' && Number.isFinite(options.pocketMax) ? Math.max(1, Math.min(9, Math.floor(options.pocketMax))) : 5
  updateOptions.isOn = options.updateCheck !== false

  on('session.start', async ($, e, next) => {
    // Decided now, before any wait: a session starting (or the module reloading) begins a newer
    // generation; with no running turn known (a reload mid-turn loses it), the band's facts keep none.
    const started = sessionStarted(turnState)
    turnState = started.state
    // A new report per load: which Claude Code this is, and (from here on) what goes wrong.
    const claude = await $.session.version().then(
      v => v.version,
      () => 'unknown',
    )
    report = freshReport(new Date(await $.clock.now()).toISOString(), claude)
    await $.command.register({ name: 'jot', description: 'Save a note to ostrakon (alone: open the pane)', immediate: true, argumentHint: '<note>' })
    // The same whether harvest is on or off: the person can always ask Claude to jot something.
    for (const [name, description, inputSchema] of [
      [JOT_TOOL, JOT_DESCRIPTION, JOT_SCHEMA],
      [NOTES_TOOL, NOTES_DESCRIPTION, NOTES_SCHEMA],
      [ARCHIVE_TOOL, ARCHIVE_DESCRIPTION, ARCHIVE_SCHEMA],
    ] as const) {
      await $.tool.register({ name, description, inputSchema, isDeferred: false }).catch(error => noteProblem($, `${name} tool not registered`, error))
    }
    if (started.facts) await update($, turns, started.facts)
    // A reload keeps the atoms but not the module: later decisions order above what they hold, and
    // the latest prompt comes back, so a continuation after the reload still joins its harvest.
    const stored = await read($, turns)
    const shown = await read($, harvest)
    turnState = sessionRestored(turnState, stored, shown)
    // The fresh chip and the saved hint end on timers, which stopped with the old module: they end now.
    await update($, fresh, () => '')
    await update($, savedAt, () => 0)
    project = await currentProject($)
      .then(found => {
        isProjectKnown = true
        return found
      })
      .catch(() => project)
    tone = await themeTone($).catch(() => 'dark')
    await store.loadAll(await storeIO($)).catch(error => reportStorage($, error))
    // Timers stop when the module reloads; a reload runs session.start again and re-arms this.
    $.clock.every(POLL_MS, () => {
      if (isReportDirty) void saveReport($)
      storeIO($)
        .then(store.scan)
        // In turn with the pane's handlers, which change the picks and the selection too.
        .then(() =>
          serially(async () => {
            await prunePicks($)
            await realign($)
          }),
        )
        .then(() => joinFolderNotes($))
        .then(() => {
          pollProblem = ''
        })
        // Said once while it lasts (a notes folder that's away), not every poll.
        .catch(error => {
          if (messageOf(error) === pollProblem) return
          pollProblem = messageOf(error)
          reportStorage($, error)
        })
    })
    syncer ??= createSyncCoordinator(
      () => store,
      () => ({ hubUrl: hubOptions.url, hubToken: hubOptions.token, mirrorDir: mirrorOptions.dir }),
      syncHost($),
    )
    void syncer.start().catch(error => noteProblem($, 'sync', error))
    // The version this module runs, then the update notice: now and hourly (it reaches the network
    // once a day at most). Not awaited: git may take a while.
    runningVersion = await manifestVersion($).catch(() => undefined)
    void lookForUpdate($)
    $.clock.every(UPDATE_LOOK_MS, () => void lookForUpdate($))
    // Not awaited: a slow disk never holds the session up for a diagnostic (saveReport catches).
    void saveReport($)
    return next(e)
  })

  // $.state resets on /clear, /resume and /branch, and session.start doesn't fire again. The
  // classic SessionStart hook can't be relied on (an organization's policy plugin may bypass user
  // plugins' classic hooks), so reload once the old session has ended. The poll's own check for a
  // lost view covers /branch and anything else within one period.
  on('session.end', { reason: ['clear', 'resume'] }, async ($, e, next) => {
    // Decided now, before any wait: the next conversation is a newer generation with no latest
    // prompt, so a review still running for this one is never drawn there.
    const ending = sessionEnded(turnState)
    turnState = ending.state
    // $.state is about to reset: a draft the open pane holds goes back into the prompt first.
    const before = await read($, pane)
    const held = before.stash
    if (held !== '') {
      const box = await $.prompt.read().catch(() => ({ text: '' }))
      const filled = await $.prompt.fill({ text: joined(box.text, held), mode: 'replace' }).catch(() => ({ isFilled: false }))
      // Not taken back: kept outside $.state, and merged into the stash at the next open.
      if (!filled.isFilled) heldOverReset = joined(heldOverReset, held)
    }
    const ended = await next(e)
    await update($, turns, ending.facts)
    await setPane($, state => ({ ...state, drawn: emptiedAfter(before.drawn) }))
    $.clock.after(100, () => {
      storeIO($)
        .then(store.loadAll)
        .catch(error => reportStorage($, error))
      // The sync loops live on, but each publishes its status only when it changes: say it again,
      // or the footer forgets an offline hub or a refused note until something changes.
      syncer?.restate()
    })
    return ended
  })

  // The theme changed: project colours follow it.
  on('config.set', { key: 'theme' }, async ($, e, next) => {
    const set = await next(e)
    if (set.deny !== undefined) return set
    tone = await toneOfTheme($, String(set.value)).catch(() => 'dark')
    $.ui.invalidate('ui.render')
    return set
  })

  // Claude's jot (SPEC §8): an open note in this project and a toast, as v1; harvest on or off.
  // Matched by pattern: the engine's tool-name type lists only the tools it knew when the types
  // were written.
  on('tool.call', { tool: /^mcp__ostrakon__jot$/ }, async ($, e) => {
    const input = e as { note?: unknown; project?: unknown }
    const text = jotText(input.note)
    if (text === '') return { deny: JOT_REPLY.empty }
    const { ctx, projects } = await toolView($)
    let into: NoteProject | null = project
    if (typeof input.project === 'string' && input.project.trim() !== '') {
      const named = projectNamed(ctx, projects, input.project)
      if (!named) return { deny: unknownProject(ctx, projects, input.project) }
      into = named
    }
    // A subagent's jot may come while a later main turn runs: it's tied to the session only.
    const turnId = e.agentId === undefined ? turnState.running?.turnId : undefined
    const sessionId = await $.session.id().catch(() => undefined)
    let outcome: Awaited<ReturnType<typeof saveUnlessWaiting>>
    try {
      outcome = await saveUnlessWaiting($, {
        text,
        by: 'claude',
        project: into,
        context: { ...(sessionId !== undefined ? { sessionId } : {}), ...(turnId !== undefined ? { turnId } : {}) },
      })
    } catch (error) {
      noteProblem($, 'storage', error)
      return { deny: TOAST.failed(messageOf(error)) }
    }
    if ('same' in outcome) return { result: JOT_REPLY.already(outcome.same.id) }
    toast($, TOAST.jotted(text))
    return { result: JOT_REPLY.saved(outcome.saved.id) }
  })

  // Claude's look at the notes waiting (SPEC §8): this project's, another's or all of them.
  on('tool.call', { tool: /^mcp__ostrakon__notes$/ }, async ($, e) => {
    const input = e as { query?: unknown; project?: unknown }
    const { ctx, all, projects } = await toolView($)
    let scope: NoteProject | null = project
    if (typeof input.project === 'string' && input.project.trim() !== '') {
      const named = projectNamed(ctx, projects, input.project)
      if (named === undefined) return { deny: unknownProject(ctx, projects, input.project) }
      scope = named
    }
    return { result: notesReply(ctx, all, scope, typeof input.query === 'string' ? input.query : '') }
  })

  // Claude archives a note whose work is done (SPEC §8); the pane's u undoes it, as the person's own.
  on('tool.call', { tool: /^mcp__ostrakon__archive$/ }, async ($, e) => {
    const id = String((e as { id?: unknown }).id ?? '').trim()
    const note = (await read($, notes))[id]
    if (!note || note.deleted) return { deny: ARCHIVE_REPLY.missing(id) }
    // Decided again on the note as read under its lock: another session may have sent or archived it.
    let isAllowed = false
    const changed = await setStatus($, id, 'archived', true, fresh => (isAllowed = !fresh.deleted && isWaiting(fresh)))
    if (!changed) return { deny: ARCHIVE_REPLY.failed }
    if (changed.deleted) return { deny: ARCHIVE_REPLY.missing(id) }
    if (!isAllowed) return { deny: ARCHIVE_REPLY.notOpen(id, changed.status) }
    toast($, TOAST.claudeArchived(changed.text))
    return { result: ARCHIVE_REPLY.archived(id) }
  })

  // `/jot text` saves at once, even mid-turn; `/jot` alone opens the pane (on search, where typing
  // and Enter saves a new note too).
  on('command.run', { command: 'jot' }, async ($, e) => {
    const text = String(e.args ?? '').trim()
    // The draft went in with the command: the hint line no longer reads it as one.
    await update($, isJotDraft, () => false)
    if (text === '') {
      // T3 Code fails the turn of a mod whose pane asks for the keys, and nothing else undrawn shows one.
      if (await isUndrawn($)) return { text: await listNotes($, await isInT3($)) }
      const why = await openPane($, 'browse')
      return why === undefined ? {} : { text: `ostrakon: ${why}` }
    }
    try {
      await createNote($, text, project)
      await showSaved($)
      // No output row (the hint line says it saved). Claude reads the command all the same, so it
      // gets a line saying the note is the person's, saved, and needs nothing. With no hint line to
      // say so, the reply does.
      return { context: [JOT_CONTEXT], ...((await isUndrawn($)) ? { text: TYPED.saved(project.name) } : {}) }
    } catch (error) {
      noteProblem($, 'storage', error)
      return { text: `ostrakon: ${TOAST.failed(messageOf(error))}` }
    }
  })

  // `//` typed into an empty prompt becomes `/jot ` (SPEC §4.4). Only a typed `/` after a lone `/`:
  // a paste, or `//` inside a draft, is left alone.
  on('prompt.edit', async ($, e, next) => {
    // A typed digit after a lone `;` is a band key; a paste, or `;` inside a draft, is left alone.
    if (e.key !== undefined && e.text === BAND_KEY && e.start === 1 && e.end === 1 && /^[0-9]$/.test(e.inputText)) {
      const shown = drawn
      const pressed = await serially(() => pressBandKey($, shown, Number(e.inputText)))
      if (pressed !== undefined) return pressed
    }
    const mark = { start: 0, end: 4, color: 'claude', bold: true } as const
    if (e.key !== undefined && e.text === '/' && e.inputText === '/' && e.start === 1 && e.end === 1) {
      await markJotDraft($, true)
      return { text: '/jot ', cursor: 5, decorations: [mark] }
    }
    const edited = await next(e)
    const isJot = edited.text.startsWith('/jot ')
    await markJotDraft($, isJot)
    if (!isJot) return edited
    // Every answer replaces the decorations, so /jot stays marked while it leads the prompt, and
    // the note after it reads as one.
    const note = { start: 5, end: edited.text.length, italic: true } as const
    return { ...edited, decorations: [...(edited.decorations ?? []), mark, ...(edited.text.length > 5 ? [note] : [])] }
  })

  // The hint line under the prompt (SPEC §4.4): a /jot draft says where it saves, then that it did.
  // Added to the engine's line as its tail, after any other mod's.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const said = e.props.isDraft && (await read($, isJotDraft)) ? HINT.capture(project.name) : (await read($, savedAt)) !== 0 ? HINT.saved(project.name) : ''
    if (said === '') return next(e)
    const before = e.props.tail ?? ''
    // The engine parts its own line from the tail; only another mod's tail needs one here.
    const gap = before !== '' ? HINT.gap : ''
    return next({ ...e, props: { ...e.props, tail: `${before}${gap}${said}` } })
  })

  // A note the pane or band put into the prompt is sent once a submit carrying that text goes in.
  on('prompt.submit', async ($, e, next) => {
    const typed = e.origin.kind === 'sdk' ? typedOf(e.text) : undefined
    if (typed && (await isInT3($))) {
      const answer = await answerTyped($, typed)
      if ('reply' in answer) return { drop: answer.reply }
      // Sent mid-turn it waits, held as a queued fill until it enters the conversation (session.append).
      const isQueued = e.turnId !== undefined
      if (isQueued) await setPane($, current => ({ ...current, fills: [...current.fills, answer.note] }))
      const sent = await next({ ...e, text: answer.text })
      if ('drop' in sent && sent.drop) {
        if (isQueued) await spendFills($, [answer.note.text], true)
      } else if (!isQueued) await markSent($, answer.note.ids)
      return sent
    }
    if (e.origin.kind === 'sdk' && (await isInT3($))) {
      const put = await takePanelFills($)
      if (put.length > 0) await setPane($, current => ({ ...current, fills: [...current.fills, ...put] }))
    }
    const fills = e.origin.kind === 'composer' || e.origin.kind === 'sdk' ? (await read($, pane)).fills : []
    // Only the person's next submit after the fills counts: once one goes in, they're spent (a queued
    // one waits for its row), so a later prompt that happens to contain a short note's text never
    // marks it. A dropped submit spends nothing: the retry still counts.
    const result = await next(e)
    if ('drop' in result && result.drop) return result
    if (fills.length === 0) return result
    const sent = result.text ?? e.text
    const texts = fills.map(fill => fill.text)
    const kept = carriedIn(sent, texts)
    const carried = carriedIn(e.text, texts).filter(text => kept.includes(text))
    // Submitted mid-turn, the prompt only waits in the queue: the person can still take it back.
    // The fills it carries are sent once it enters the conversation (session.append below); one an
    // earlier queued prompt carries waits for that prompt's row.
    if (e.turnId !== undefined) {
      const left = fills.filter(fill => !fill.isQueued && !carried.includes(fill.text)).map(fill => fill.text)
      await setPane($, current => ({
        ...current,
        fills: current.fills.flatMap(fill => (carried.includes(fill.text) ? [{ ...fill, isQueued: true }] : left.includes(fill.text) ? [] : [fill])),
      }))
      return result
    }
    const spent = await spendFills($, texts)
    const ids = spent.filter(fill => carried.includes(fill.text)).flatMap(fill => fill.ids)
    if (ids.length > 0) await markSent($, ids)
    return result
  })

  // A queued prompt that carries fills enters the conversation as a row of the main loop's: the
  // note is sent now. Only a queued fill counts: one still in the prompt waits for its own submit,
  // and a plugin's row (a note sent with `s`) is that plugin's, whatever text it holds.
  on('session.append', async ($, e, next) => {
    const appended = await next(e)
    if (e.agentId !== undefined || e.message.role !== 'user' || !(e.door === 'prompt' || e.door === 'attachment' || e.door === 'delivery')) return appended
    if (e.origin.kind === 'plugin') return appended
    const fills = (await read($, pane)).fills
    const text = e.message.content.map(block => (typeof block.text === 'string' ? block.text : '')).join('\n')
    // Every fill masks its copies, so a queued fill held only inside another's text doesn't count.
    const queued = new Set(fills.filter(fill => fill.isQueued).map(fill => fill.text))
    const carried = carriedIn(
      text,
      fills.map(fill => fill.text),
    ).filter(found => queued.has(found))
    if (carried.length === 0) return appended
    $.ui.log(`ostrakon: sent on entry (${e.door}${e.message.name ? ` ${e.message.name}` : ''})`, { to: 'debug' })
    // A take-back since this row was read leaves its fill held.
    spendFills($, carried, true)
      .then(spent => {
        const ids = spent.flatMap(fill => fill.ids)
        return ids.length > 0 ? markSent($, ids) : undefined
      })
      .catch(error => reportStorage($, error))
    return appended
  })

  // A queued prompt taken back from the queue lands in the box again. The engine raises no event
  // of its own for that, only this change, stamped as its own write (`engine`, the kind any newer
  // one is read as): a queued fill the box now holds is back in the prompt, waiting for a submit.
  // A recalled history entry or a plugin's fill (the pocket filling a queued note again) isn't one.
  on('prompt.change', async ($, e, next) => {
    const changed = await next(e)
    const kind: string = e.origin.kind
    if (kind === 'history' || kind === 'clear' || kind === 'undo' || kind === 'plugin' || kind === 'app') return changed
    // Any copy counts, even inside a longer fill's: a queued fill wrongly put back leaves its note
    // open, and one wrongly left queued could be marked by a row it never went in.
    const isBack = (fill: Fill) => fill.isQueued && e.text.includes(fill.text)
    if (!(await read($, pane)).fills.some(isBack)) return changed
    $.ui.log(`ostrakon: queued fill back in the prompt (${kind})`, { to: 'debug' })
    await setPane($, current => ({ ...current, fills: current.fills.map(fill => (isBack(fill) ? { ...fill, isQueued: false } : fill)) })).catch(error =>
      reportStorage($, error),
    )
    return changed
  })

  on('turn.start', async ($, e, next) => {
    // The band goes back to Pocket once the next prompt goes in, whoever sent it (a command like
    // /jot starts no turn); a continuation with no text keeps its prompt's harvest. Unkept
    // proposals stay proposed. Decided now, before any wait.
    const started = turnStarted(turnState, e)
    turnState = started.state
    await update($, turns, started.facts)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // Decided now, before any wait: this turn comes off the module (a turn starting meanwhile is
    // left alone), and the band's facts end it unless something newer was written since. A
    // subagent's runs complete too, with no turn.start of their own: only the main turn counts.
    // Whether harvest is on is read here too, at entry (it's set once, in register).
    const completed = turnCompleted(turnState, e, harvestOptions.isOn)
    turnState = completed.state
    const done = await next(e)
    if (completed.facts) await update($, turns, completed.facts)
    if (completed.turn === null) return done
    await collectHarvest($, completed.turn)
    if (completed.review) {
      void reviewTurn($, completed.turn, e.answer).catch(error => noteProblem($, 'harvest review failed', error))
    }
    return done
  })

  // The band (SPEC §10): Pocket, or the last turn's proposals. Drawn under other mods' bands.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    const isTerminal = e.surface === 'terminal'
    const el = $.ui.resolve(e) as Elements['terminal']
    const { Box } = el
    // ctrl+x tab; the press waits for it, as for the opener.
    const pressSwitch = () => serially(() => switchKeys($)).catch(error => reportStorage($, error))
    if (e.props.hasSurvey) {
      if (isTerminal) drawn = null
      // Under a survey the band draws nothing of its own, but still carries ctrl+x tab.
      return (
        <Box flexDirection='column'>
          {below}
          <SwitchKey el={el} onPress={pressSwitch} />
        </Box>
      )
    }
    const columns = e.props.bodyColumns
    const run = (work: Promise<unknown>) => {
      work.catch(error => reportStorage($, error))
    }
    const proposals = await proposalsOf($)
    const opener = openerOf(project.name)
    const look = { isWorking: e.props.isWorking, fresh: await read($, fresh) }
    const handlers: BandHandlers = {
      chip: (n, id) => run(serially(() => pocketChip($, n, id))),
      keep: id => run(serially(() => keep($, [id]))),
      keepAll: ids => run(serially(() => keep($, ids))),
      open: () => serially(() => openPane($, 'browse')).catch(error => reportStorage($, error)),
    }
    let row: JSX.Element
    if (proposals.length > 0) {
      const hasHint = (await read($, harvest))?.turnId === (await read($, harvestHint))
      const shown = harvestOf(proposals, columns, opener)
      if (isTerminal) drawn = { kind: 'harvest', chips: shown.chips, ids: proposals.map(note => note.id) }
      row = <HarvestRow el={el} proposals={proposals} harvest={shown} look={look} hasHint={hasHint} columns={columns} handlers={handlers} />
    } else {
      const all = pocketOptions.isOn ? Object.values(await read($, notes)) : []
      const pocket = pocketOf(all, project.key, pocketOptions.max, columns, opener)
      if (isTerminal) drawn = { kind: 'pocket', chips: pocket.chips }
      // Alone on the row, the opener has room for the project's whole name (less ✎, its space and
      // the spare column).
      const alone = pocket.chips.length === 0 && pocket.more === 0 ? openerOf(project.name, Math.min(WIDTH.label, columns - 3)) : opener
      row = <PocketRow el={el} pocket={pocket} opener={alone} look={look} handlers={handlers} />
    }
    return (
      <Box flexDirection='column'>
        {below}
        {row}
        <SwitchKey el={el} onPress={pressSwitch} />
      </Box>
    )
  })

  // Esc is "back" (SPEC §4.5): the mod can't see Esc, only the close it asks for, so a person's
  // close of the focused pane goes back one step, and at the top hands the keys to the prompt with
  // the pane left open. ctrl+q and ctrl+x s are the mod's own closes (origin plugin) and always
  // close; so does the person's close of a pane that isn't holding the keys.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person' && geometry.isFocused) {
      if (await serially(() => goBack($))) {
        // Esc hands the keys back to the prompt once this settles: take them back after.
        $.clock.after(REFOCUS_MS, () => {
          serially(() => refocus($)).catch(error => reportStorage($, error))
        })
        return { value: undefined }
      }
      // The keys go to the prompt anyway: so does the held draft.
      geometry.isFocused = false
      await serially(() => giveBack($))
      return { value: undefined }
    }
    const closed = await next(e)
    if (e.id === PANE && !isReopening) await afterClose($)
    return closed
  })

  // The ring's routing is decided in src/focus.ts; this applies it.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const event = { element: e.element, isPerson: e.origin.kind === 'person' }
    // The person's own move wins over a settle still to come.
    if (event.isPerson) cancelSettle()
    const previous = lastElement
    // Where the ring was when the terminal chose where this move goes.
    const from = ringAt ?? previous
    const move = focusMove(event)
    // The person's moves only: the mod's own reach ringAt through focusKey.
    const go = async (element: string | undefined) => {
      const moved = await next(element === e.element ? e : { ...e, element })
      if (event.isPerson && moved.deny === undefined) ringAt = element
      return moved
    }
    // A person's step of one row (an arrow, Tab) while a move of the mod's is still to come or
    // still landing (g, then ↓ at once): the terminal took the step from the row the ring was on
    // before that move, so the row it names would undo it. The step is taken in turn instead, from
    // the row that move leaves selected, as j and k do; queued at once, so a key pressed after it
    // (Enter) waits for it. The ring goes where the terminal put it (on a row; stays, off the rows)
    // until the step moves it, and until then a press on that row (Enter) acts on the selection.
    const step = event.isPerson && (moves > 0 || from !== previous) ? stepOf(move, from, drawnRows) : 0
    if (step !== 0) {
      const to = move.kind === 'land' ? e.element : from
      if (move.kind === 'land') lastElement = e.element
      const landed = go(to)
      steps += 1
      stepRow = to
      moving(async () => {
        try {
          // The terminal's landing first, so the step's own focus comes after it.
          await landed.catch(() => undefined)
          const now = await viewOf($)
          // Off the rows by now (the key sheet opened, m, f): no row to step from, so the ring's
          // landing counts, as it would have at once (it closes the sheet, ends the mode).
          if (now.focus.kind !== 'line') {
            const there = { element: to, isPerson: true }
            const landing = routeFocus(focusMove(there), there, previous, now)
            if (landing.pane) await setPane($, landing.pane)
            return
          }
          // ↑ on the top row goes to the search field, as the arrow does; anywhere else, as j and k.
          if (step < 0 && now.lines[0]?.key === now.pane.cursor) return await focusLine($, null)
          await act($, step > 0 ? 'down' : 'up')
        } finally {
          steps -= 1
        }
      }).catch(error => reportStorage($, error))
      return landed
    }
    // Where the ring stays where it went, that's its last element now, before any wait.
    if (move.kind === 'pass' || move.kind === 'land') lastElement = e.element
    const view = needsView(move) ? await viewOf($) : undefined
    const landing = routeFocus(move, event, previous, view)
    if (move.kind === 'scroll') await scrollRead($, move.isDown ? 1 : -1)
    if (landing.last !== undefined) lastElement = landing.last
    if (landing.pane) await setPane($, landing.pane)
    if (landing.paged !== undefined) {
      lastElement = pagedSlot(await viewOf($), landing.paged)
      return go(lastElement)
    }
    if (landing.wrap !== undefined) {
      const stayed = await go(landing.to)
      // In turn with the keys, so an Enter pressed right after acts once the ring is on the new row.
      const line = landing.wrap
      moving(() => focusLine($, line)).catch(error => reportStorage($, error))
      return stayed
    }
    return go(landing.to)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    geometry.bodyRows = e.props.scroll.bodyRows
    geometry.width = Math.max(20, e.props.bodyColumns - 1)
    geometry.isInline = e.props.placement === 'inline'
    geometry.isFocused = e.props.isFocused
    const el = $.ui.resolve(e) as Elements['terminal']
    const view = await viewOf($)
    const hasAbove = view.page.above > 0
    if (drewAbove !== undefined && hasAbove !== drewAbove && view.focus.kind === 'line') {
      cancelSettle()
      const asked = settles
      isSettling = true
      $.clock.after(SETTLE_MS, () => {
        moving(() => settleRing($, asked)).catch(error => reportStorage($, error))
      })
    }
    drewAbove = hasAbove
    drawnRows = view.page.lines.length
    const run = (work: Promise<unknown>) => {
      work.catch(error => reportStorage($, error))
    }
    // Typing goes straight to state; everything else waits its turn (serially).
    const handlers: Handlers = {
      action: action => run(MOVES.has(action) ? moving(() => act($, action)) : serially(() => act($, action))),
      switchKeys: () => serially(() => switchKeys($)).catch(error => reportStorage($, error)),
      digit: n => run(moving(() => digit($, n))),
      pressSlot: slot => {
        const line = view.page.lines[slot]
        // A press on the selected row acts on the selection; so does any row's while the ring may
        // still be a row off the selected one (a settle to come), and the row a step to come left
        // the ring on.
        const isStepRow = steps > 0 && stepRow === slotKey(slot)
        const isSelection = view.focus.kind === 'line' && line !== undefined && (view.pane.cursor === line.key || isSettling || isStepRow)
        run(moving(() => pressSlot($, line?.key, isSelection)))
      },
      searchInput: value => run(searchInput($, value)),
      searchSubmit: value => run(serially(() => searchSubmit($, value))),
      captureInput: value => run(setPane($, state => ({ ...state, capture: { ...state.capture, draft: value } }))),
      captureSubmit: value => run(serially(() => captureSubmit($, value))),
      targetInput: value => run(setPane($, state => ({ ...state, capture: { ...state.capture, find: value } }))),
      targetSubmit: value => run(serially(() => targetSubmit($, value))),
      targetPick: value => run(serially(() => targetPick($, value))),
      editInput: value => run(setPane($, state => ({ ...state, edit: state.edit ? { ...state.edit, draft: value } : null }))),
      editSubmit: value => run(serially(() => editSubmit($, value))),
      editCancel: () => run(serially(() => act($, 'back'))),
      moveInput: value => run(setPane($, state => ({ ...state, moveFind: value }))),
      moveSubmit: value => run(serially(() => moveSubmit($, value))),
      movePick: value => run(serially(() => movePick($, value))),
    }
    return <Pane el={el} view={view} handlers={handlers} hasHub={hubOptions.url !== ''} hasHarvest={harvestOptions.isOn} />
  })
}
