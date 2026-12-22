// `ostrakon sync` (bin/ostrakon, server/ostrakon-sync.service): the session's sync with no session
// (SPEC §7.4). It runs the coordinator the mod runs (plugin/src/sync/coordinator.ts) over its own
// file and process calls. To the store it's one more session: the same per-note locks, sync caches
// and memory files. It has no project and no screen, so it re-keys nothing and draws nothing.
//
// What the mod would read from Claude Code's settings it reads once, at start; a change there needs a
// restart, which `ostrakon doctor` says (--status).

import { Database } from 'bun:sqlite'
import { link, lstat, mkdir, readFile, readdir, readlink, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'

import type { Note, NoteProblem, SyncState } from '../plugin/types'
import { AWAY_HELP, FolderAway, PS_UTC_ENV, cacheDirOf, createStore, lstartOf, message, randomTag, spaceOf } from '../plugin/src/store'
import type { StoreIO } from '../plugin/src/store'
import { createSyncCoordinator, resolvePath } from '../plugin/src/sync/coordinator'
import type { SyncHost, SyncName } from '../plugin/src/sync/coordinator'
import { hashOf } from '../plugin/src/sync/core'
import type { Fetch } from '../plugin/src/sync/hub'
import { notesDirOf, settingsFileOf, settingsOf } from './jot'
import type { Settings } from './jot'

const VERSION = (JSON.parse(readFileSync(`${import.meta.dir}/../plugin/.claude-plugin/plugin.json`, 'utf8')) as { version: string }).version

// The notes folder's poll (SPEC §6.4), as a session's.
const POLL_MS = 2000
// A hub that takes a request and never answers is given up on; its long poll waits 25 s at most.
export const HUB_TIMEOUT_MS = 60_000
export const HEARTBEAT_MS = 15_000
// No heartbeat for this long: hung, or gone without saying so.
export const STALE_MS = 90_000
// A side that says neither yes nor no for this long: its request or file work hangs.
const LATE_MS = 300_000
// How long a stop waits for the write under way.
const STOP_WAIT_MS = 5000
// The same line isn't logged again within this.
const REPEAT_MS = 3_600_000

// What the unit does with each (server/ostrakon-sync.service): it stays stopped on 1 and 2, which
// starting again can't change, and tries again after the others.
export const EXIT = { ok: 0, running: 1, nothing: 2, settings: 3, crashed: 70 } as const

type Env = Record<string, string | undefined>

export type Plan = { notesDir?: string; root?: string; cache?: string; dir: string; hubUrl: string; hubToken: string; mirrorDir: string }

// What a session here would sync, from the same settings it reads.
export const planOf = (home: string, env: Env, settings: Settings): Plan => ({
  notesDir: settings.notesDir,
  root: settings.envDir || env.OSTRAKON_DIR,
  cache: settings.envCache || env.OSTRAKON_CACHE,
  dir: notesDirOf(home, env, settings),
  hubUrl: settings.hubUrl ?? '',
  hubToken: settings.hubToken ?? '',
  mirrorDir: settings.mirrorDir ?? '',
})

// Tells whether the settings changed since the sync started, without keeping the token.
const printOf = (plan: Plan) => new Bun.CryptoHasher('sha256').update(JSON.stringify(plan)).digest('hex')

// ---- this process's calls, as the store wants them ----

export const run = async (argv: string[], env: Record<string, string> = {}) => {
  const child = Bun.spawn(argv, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 10_000, env: { ...process.env, ...env } })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { exitCode, stdout, stderr }
}

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code

// True for what a call did, false where the file system said no.
const did = (work: Promise<unknown>) =>
  work.then(
    () => true,
    () => false,
  )

// Only "it isn't there" is a no: anything else (an I/O error on a drive going away) is thrown, so it
// never reads as a folder with nothing in it.
const exists = async (path: string) => {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR') return false
    throw error
  }
}

type View = { notes: Record<string, Note>; problems: NoteProblem[] }

export const createIO = (env: StoreIO['env'], warn: (text: string) => void, published: () => void): StoreIO & { view: View } => {
  const io: StoreIO & { view: View } = {
    view: { notes: {}, problems: [] },
    env,
    read: path => readFile(path, 'utf8'),
    write: (path, text) => writeFile(path, text),
    // As the engine lists a folder: each entry itself, a link not followed.
    list: async dir => {
      const entries = await Promise.all(
        (await readdir(dir, { withFileTypes: true })).map(async entry => {
          if (!entry.isFile()) return { name: entry.name, kind: entry.isDirectory() ? 'dir' : 'other', size: 0, mtimeMs: 0 }
          try {
            const { size, mtimeMs } = await lstat(`${dir}/${entry.name}`)
            return { name: entry.name, kind: 'file', size, mtimeMs }
          } catch (error) {
            // Gone since the listing (a temp file renamed into place).
            if (codeOf(error) === 'ENOENT') return undefined
            throw error
          }
        }),
      )
      return entries.filter(entry => entry !== undefined)
    },
    exists,
    stat: async path => {
      const { size, mtimeMs } = await stat(path)
      return { size, mtimeMs }
    },
    move: (from, to) =>
      rename(from, to).then(
        () => ({ exitCode: 0, stderr: '' }),
        error => ({ exitCode: 1, stderr: message(error) }),
      ),
    // As the mod's: a hard link can't replace a file; where there are none, a move that won't.
    place: async (from, to) => {
      if (await did(link(from, to))) {
        await unlink(from).catch(() => undefined)
        return true
      }
      if (await exists(to)) return false
      await run(['mv', '-n', '-T', '--', from, to])
      return !(await exists(from)) && (await exists(to))
    },
    mkdir: path => did(mkdir(path)),
    rmdir: path => did(rmdir(path)),
    remove: path => did(rm(path, { force: true })),
    mkdirs: path => did(mkdir(path, { recursive: true })),
    hostname: async () => (await readFile('/etc/hostname', 'utf8').catch(() => '')).trim() || hostname(),
    processId: async () => process.pid,
    processState: async pid => {
      const argv = ['ps', '-o', 'lstart=', '-p', String(pid)]
      const [listed, inUtc] = await Promise.all([run(argv), run(argv, PS_UTC_ENV)])
      const local = lstartOf(listed.exitCode, listed.stdout, listed.stderr)
      const utc = lstartOf(inUtc.exitCode, inUtc.stdout, inUtc.stderr)
      if (local === undefined || utc === undefined || local.isRunning !== utc.isRunning) return undefined
      return local.isRunning && utc.isRunning ? { ...local, utc: utc.started } : local
    },
    processSpace: async () => spaceOf(await readlink('/proc/self/ns/pid').catch(() => undefined), await exists('/proc')),
    warn,
    now: async () => Date.now(),
    sleep: ms => Bun.sleep(ms),
    shown: async () => io.view,
    publish: async (notes, problems) => {
      io.view = { notes, problems }
      published()
    },
  }
  return io
}

const realpath = async (path: string) => {
  const real = await run(['realpath', '-m', '--', path])
  return real.exitCode === 0 ? real.stdout.trim() : undefined
}

// A request given up on after `ms`, its answer's body included.
export const fetchWithin =
  (ms: number): Fetch =>
  async (url, init) => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
    return { status: response.status, ok: response.ok, text: await response.text() }
  }

// ---- one sync per notes folder ----

// Held for the process's life by SQLite's own lock on a file, which the kernel drops with the
// process however it ends. Not a store lock: those name their owner by its start time, which can
// shift by a second when the clock is set, and a lock held for days would then look abandoned.
// `waitMs`: a --status looking at the same moment holds it for an instant, which isn't another sync.
const only = (path: string, waitMs: number) => {
  const db = new Database(path, { create: true })
  try {
    db.run(`PRAGMA busy_timeout = ${waitMs}`)
    db.run('BEGIN EXCLUSIVE')
    return db
  } catch (error) {
    db.close()
    if (String(codeOf(error)).startsWith('SQLITE_BUSY')) return undefined
    throw error
  }
}

// ---- its report (SPEC §12): what `ostrakon doctor` shows ----

type Side = {
  target: string
  isOnline: boolean
  queued: number
  kept: number
  problem: string
  lastSuccess?: string
  lastFailure?: { at: string; message: string }
}
export type SyncReport = {
  version: string
  pid: number
  startedAt: string
  heartbeatAt: string
  stoppedAt?: string
  notes: string
  // Why the notes folder can't be used now; empty when it can.
  problem: string
  settings: string
  hub?: Side
  mirror?: Side
}

const isReport = (value: unknown): value is SyncReport => {
  const r = value as SyncReport | null
  return typeof r === 'object' && r !== null && typeof r.pid === 'number' && typeof r.heartbeatAt === 'string' && typeof r.startedAt === 'string'
}

const readReport = (path: string): SyncReport | undefined => {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return isReport(value) ? value : undefined
  } catch {
    return undefined
  }
}

// Where one notes folder's sync keeps its lock and report, by the folder's real path. The lock is
// beside the notes' locks, whatever the cache.
const filesOf = async (home: string, plan: Plan) => {
  const tag = hashOf(await resolvePath(plan.dir, home, realpath))
  return { lock: `${cacheDirOf({ home })}/sync-${tag}.lock`, report: `${cacheDirOf({ home, cache: plan.cache })}/sync-report-${tag}.json` }
}

// A hub's address without what may be secret in it (a user and password, a query).
export const shownUrl = (url: string) => {
  if (!URL.canParse(url)) return url === '' ? '' : 'a hubUrl that is not a URL'
  const { origin, pathname } = new URL(url)
  return `${origin}${pathname === '/' ? '' : pathname}`
}

// ---- the process ----

const readPlan = (home: string, env: Env): Plan | { error: string } => {
  const file = settingsFileOf(home, env)
  // settingsOf reads a file it can't open as none; here that would stop the sync for good.
  try {
    if (existsSync(file)) readFileSync(file)
    return planOf(home, env, settingsOf(file, home, env.CLAUDE_CODE_PLUGIN_DIRS))
  } catch (error) {
    return { error: error instanceof SyntaxError ? `${file} isn't valid JSON` : error instanceof TypeError ? `${file} isn't a JSON object` : message(error) }
  }
}

const NOTHING = 'nothing is set to sync: neither hubUrl (with its hubToken) nor mirrorDir is set for the mod'

const sync = async (home: string, env: Env): Promise<number> => {
  const plan = readPlan(home, env)
  if ('error' in plan) {
    console.error(`ostrakon sync: ${plan.error}`)
    return EXIT.settings
  }
  if (plan.hubUrl === '' && plan.mirrorDir === '') {
    console.error(`ostrakon sync: ${NOTHING}`)
    return EXIT.nothing
  }
  const files = await filesOf(home, plan)
  for (const path of [files.lock, files.report]) mkdirSync(path.replace(/\/[^/]+$/, ''), { recursive: true })
  const held = only(files.lock, 1000)
  if (held === undefined) {
    const other = readReport(files.report)
    console.error(`ostrakon sync: already running for ${plan.dir}${other && other.stoppedAt === undefined ? ` (process ${other.pid})` : ''}`)
    return EXIT.running
  }

  // Another program's words (a proxy's error page) could quote the token back.
  const clean = (text: string) => (plan.hubToken === '' ? text : text.replaceAll(plan.hubToken, '…'))
  const logged = new Map<string, number>()
  const log = (said: string) => {
    const text = clean(said)
    const now = Date.now()
    if (now - (logged.get(text) ?? 0) < REPEAT_MS) return
    if (logged.size > 200) logged.clear()
    logged.set(text, now)
    console.error(text)
  }

  const side = (target: string): Side => ({ target, isOnline: false, queued: 0, kept: 0, problem: '' })
  const startedAt = new Date().toISOString()
  const report: SyncReport = {
    version: VERSION,
    pid: process.pid,
    startedAt,
    heartbeatAt: startedAt,
    notes: plan.dir,
    problem: '',
    settings: printOf(plan),
    ...(plan.hubUrl === '' ? {} : { hub: side(shownUrl(plan.hubUrl)) }),
    ...(plan.mirrorDir === '' ? {} : { mirror: side(plan.mirrorDir) }),
  }
  // Since when a look at the notes folder has been under way. One that never ends (a network mount
  // that hangs) stops the heartbeat.
  let lookingSince: number | undefined
  const look = async (work: Promise<unknown>) => {
    lookingSince = Date.now()
    await work.then(
      () => looked(),
      error => looked(error),
    )
    lookingSince = undefined
  }
  // One save at a time, each of the report as it stands, so an older one never lands last; one
  // waiting covers every change until it starts.
  let saving: Promise<void> = Promise.resolve()
  let isSaveWaiting = false
  const save = () => {
    if (isSaveWaiting) return saving
    isSaveWaiting = true
    saving = saving.then(async () => {
      isSaveWaiting = false
      const tmp = `${files.report}.${randomTag()}.tmp`
      try {
        if (lookingSince === undefined || Date.now() - lookingSince < STALE_MS) report.heartbeatAt = new Date().toISOString()
        await writeFile(tmp, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
        await rename(tmp, files.report)
      } catch (error) {
        log(`report not saved: ${message(error)}`)
        await rm(tmp, { force: true }).catch(() => undefined)
      }
    })
    return saving
  }

  let isStopping = false
  const store = createStore(plan.notesDir)
  const io = createIO({ dir: plan.root, home, cache: plan.cache }, log, () => coordinator.schedulePush())
  const states: Record<SyncName, SyncState> = {
    hub: { isOn: false, isOnline: false, queued: 0, problem: '' },
    mirror: { isOn: false, isOnline: false, queued: 0, problem: '' },
  }
  const host: SyncHost = {
    storeIO: async () => io,
    local: async () => io.view.notes,
    fetch: fetchWithin(HUB_TIMEOUT_MS),
    realpath,
    run,
    after: (ms, fn) => {
      setTimeout(() => {
        if (!isStopping) fn()
      }, ms)
    },
    setState: async (name, fn) => {
      const was = states[name]
      const said = fn(was)
      const next = { ...said, problem: clean(said.problem) }
      states[name] = next
      const mine = report[name]
      if (mine) Object.assign(mine, { isOnline: next.isOnline, queued: next.queued, kept: next.kept ?? 0, problem: next.problem })
      if (next.problem !== '' && next.problem !== was.problem) console.error(`${name}: ${next.problem}`)
      if (next.isOnline && !was.isOnline) console.error(`${name}: in sync${next.queued > 0 ? `, ${next.queued} waiting` : ''}`)
      void save()
    },
    done: (name, error) => {
      const mine = report[name]
      if (!mine) return
      const at = new Date().toISOString()
      if (error === undefined) mine.lastSuccess = at
      else mine.lastFailure = { at, message: clean(message(error)).slice(0, 200) }
    },
    report: () => undefined,
    warn: (where, error) => log(`${where}: ${message(error)}`),
  }
  const coordinator = createSyncCoordinator(
    () => store,
    () => ({ hubUrl: plan.hubUrl, hubToken: plan.hubToken, mirrorDir: plan.mirrorDir }),
    host,
  )

  // The notes folder's state for the report, said once each time it changes.
  const looked = (error?: unknown) => {
    const problem = error === undefined ? '' : message(error)
    if (problem === report.problem) return
    report.problem = problem
    console.error(problem === '' ? `notes folder back: ${plan.dir}` : `${problem}${error instanceof FolderAway ? `. ${AWAY_HELP}` : ''}`)
    void save()
  }

  // One waiter for the whole run: a race against `stopped` each poll would add one every 2 s.
  let wake = () => {}
  const stopped = new Promise<void>(resolve => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const)
      process.once(signal, () => {
        isStopping = true
        wake()
        resolve()
      })
  })

  console.error(`ostrakon sync ${VERSION}: ${plan.dir} with ${[shownUrl(plan.hubUrl), plan.mirrorDir].filter(target => target !== '').join(' and ')}`)
  await save()
  const beat = setInterval(() => void save(), HEARTBEAT_MS)

  // A drive that hangs here never keeps it from stopping.
  await Promise.race([look(store.loadAll(io)), stopped])
  if (!isStopping) await coordinator.start()

  const polling = (async () => {
    while (!isStopping) {
      await new Promise<void>(resolve => {
        wake = resolve
        setTimeout(resolve, POLL_MS)
      })
      if (isStopping) return
      await look(store.scan(io))
    }
  })()
  await stopped
  clearInterval(beat)
  // The store's work runs one at a time, so a look asked for now ends after the write under way.
  await Promise.race([Promise.allSettled([polling, store.scan(io)]), Bun.sleep(STOP_WAIT_MS)])
  report.stoppedAt = new Date().toISOString()
  await save()
  held.close()
  return EXIT.ok
}

// ---- --status: for a person and for `ostrakon doctor` ----

const ago = (at: string) => {
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 1000))
  for (const [size, unit] of [
    [86_400, 'day'],
    [3600, 'hour'],
    [60, 'minute'],
  ] as const)
    if (s >= size) return `${Math.floor(s / size)} ${unit}${Math.floor(s / size) === 1 ? '' : 's'} ago`
  return 'just now'
}

type Line = ['ok' | 'bad' | 'note', string]

// What the report says, a line each: `ok`, `bad` (needs fixing) or `note`.
export const statusLines = (report: SyncReport | undefined, isHeld: boolean, plan: Plan, now = Date.now()): Line[] => {
  if (report === undefined) return [isHeld ? ['note', 'the sync just started; no report yet'] : ['note', 'the sync has never run for this notes folder']]
  if (!isHeld)
    return [
      report.stoppedAt !== undefined
        ? ['note', `the sync isn't running (stopped ${ago(report.stoppedAt)})`]
        : ['bad', `the sync isn't running: it ended without stopping cleanly, last heard from ${ago(report.heartbeatAt)}`],
    ]
  const lines: Line[] = []
  if (now - Date.parse(report.heartbeatAt) > STALE_MS)
    lines.push(['bad', `the sync (process ${report.pid}) is stuck: last heard from ${ago(report.heartbeatAt)}; restart it: ostrakon sync --restart`])
  else lines.push(['ok', `the sync is running (process ${report.pid}, started ${ago(report.startedAt)})`])
  if (report.version !== VERSION) lines.push(['bad', `it runs ${report.version}, this checkout ${VERSION}; restart it: ostrakon sync --restart`])
  if (report.settings !== printOf(plan))
    lines.push([
      'bad',
      "the settings changed since it started; restart it: ostrakon sync --restart (or install.sh --sync, if it's your shell's variables that changed)",
    ])
  if (report.problem !== '') lines.push(['bad', report.problem])
  for (const name of ['hub', 'mirror'] as const) {
    const side = report[name]
    if (!side) continue
    const counts = [side.queued > 0 ? `${side.queued} queued` : '', side.kept > 0 ? `${side.kept} refused edits kept as notes` : ''].filter(text => text !== '')
    const last = side.lastSuccess === undefined ? 'no success yet' : `last success ${ago(side.lastSuccess)}`
    // The notes folder being away is said once, above, with its whole path.
    const brief = (text: string) => (text.startsWith('notes folder ') ? 'waiting for the notes folder' : text)
    const failure = side.lastFailure === undefined ? '' : `, last failure ${ago(side.lastFailure.at)}: ${brief(side.lastFailure.message)}`
    // Each side is asked at least every 30 s or so; one that hangs neither answers nor fails.
    const isLate = side.isOnline && now - Date.parse(side.lastSuccess ?? report.startedAt) > LATE_MS
    const isFine = side.isOnline && side.problem === '' && !isLate
    lines.push([
      isFine ? 'ok' : side.problem === '' && !isLate ? 'note' : 'bad',
      `${name}: ${[brief(side.problem) || (isLate ? 'no answer' : side.isOnline ? 'in sync' : 'not reached yet'), last + failure, ...counts].join(' · ')}`,
    ])
  }
  return lines
}

const status = async (home: string, env: Env): Promise<{ lines: Line[]; code: number }> => {
  const plan = readPlan(home, env)
  if ('error' in plan) return { lines: [['bad', plan.error]], code: 1 }
  const files = await filesOf(home, plan)
  let isHeld = false
  if (existsSync(files.lock)) {
    const probe = only(files.lock, 0)
    isHeld = probe === undefined
    probe?.close()
  }
  const lines = statusLines(readReport(files.report), isHeld, plan)
  if (plan.hubUrl === '' && plan.mirrorDir === '') lines.push(['note', NOTHING])
  return { lines, code: lines.some(([mark]) => mark === 'bad') ? 1 : 0 }
}

if (import.meta.main) {
  const home = process.env.HOME ?? ''
  const args = Bun.argv.slice(2).filter(arg => arg !== 'sync')
  const crash = (error: unknown) => {
    console.error(`ostrakon sync: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
    process.exit(EXIT.crashed)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  if (args[0] === '--status') {
    const { lines, code } = await status(home, process.env)
    // Tab-separated for the doctor, which marks each line its own way.
    for (const [mark, text] of lines) console.log(args[1] === '--lines' ? `${mark}\t${text}` : text)
    process.exit(code)
  }
  if (args.length > 0) {
    console.error(`ostrakon sync: unknown option: ${args[0]}\nusage: ostrakon sync [--status | --restart]`)
    process.exit(EXIT.nothing)
  }
  process.exit(await sync(home, process.env).catch(crash))
}
