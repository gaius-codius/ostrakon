// `ostrakon sync` as it runs: real processes over real temp folders and a real hub, with no session
// (SPEC §7.4, #44). Each test has a home of its own, so they run at once.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Note } from '../plugin/types'
import { parseNote, serializeNote } from '../plugin/src/frontmatter'
import { createStore } from '../plugin/src/store'
import { createSyncCoordinator } from '../plugin/src/sync/coordinator'
import { handler, openHub } from './hub'
import { settingsOf } from './jot'
import { EXIT, STALE_MS, createIO, fetchWithin, planOf, run, shownUrl, statusLines } from './sync'
import type { SyncReport } from './sync'

const SYNC = join(import.meta.dir, 'sync.ts')
const LIMIT = 45_000

const undo: (() => unknown)[] = []
afterAll(async () => {
  for (const step of undo.reverse()) await step()
})

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-test-'))
  undo.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const startHub = (token = 'secret') => {
  const dir = temp()
  const answer = handler(openHub(dir), { token }, {})
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 60, fetch: request => answer(request) })
  undo.push(() => server.stop(true))
  const url = `http://127.0.0.1:${server.port}`
  const headers = { authorization: `Bearer ${token}` }
  return {
    url,
    push: async (...notes: Note[]) => void (await fetch(`${url}/api/notes`, { method: 'POST', headers, body: JSON.stringify({ notes }) })),
    notes: async () => ((await (await fetch(`${url}/api/changes?since=0`, { headers })).json()) as { notes: Note[] }).notes,
  }
}

const note = (id: string, fields: Partial<Note> = {}): Note => ({
  id: `01JA7K2M3Q9X4ZB6C8D0EFG${id}`,
  status: 'open',
  by: 'you',
  created: '2026-10-10T01:00:00.000Z',
  updated: '2026-10-10T01:00:00.000Z',
  origin: 'phone',
  project: null,
  context: {},
  sentAt: null,
  deleted: false,
  text: `note ${id}`,
  extra: [],
  ...fields,
})

const mdIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.md') && !name.startsWith('.')) : [])

// A machine: its home, its settings and its sync process.
const machine = (options: { hubUrl?: string; hubToken?: string; isMirrored?: boolean } = {}, env: Record<string, string> = {}) => {
  const home = temp()
  const notes = join(home, 'drive/ostrakon/notes')
  const mirror = join(home, 'vault/Ostrakon')
  mkdirSync(join(home, '.claude'))
  mkdirSync(join(home, 'vault'))
  const configure = (value: object) =>
    writeFileSync(
      join(home, '.claude/settings.json'),
      JSON.stringify({ pluginConfigs: { ostrakon: { options: { notesDir: join(home, 'drive/ostrakon'), ...value } } } }),
    )
  const { isMirrored, ...hub } = options
  configure({ ...hub, ...(isMirrored ? { mirrorDir: '~/vault/Ostrakon' } : {}) })
  const all = { HOME: home, PATH: process.env.PATH ?? '', ...env }
  const start = (...args: string[]) => {
    const child = Bun.spawn(['bun', '--no-env-file', '--config=/dev/null', SYNC, 'sync', ...args], { env: all, cwd: home, stdout: 'pipe', stderr: 'pipe' })
    undo.push(() => child.kill('SIGKILL'))
    return child
  }
  const put = (made: Note) => {
    mkdirSync(notes, { recursive: true })
    writeFileSync(join(notes, `${made.id}.md`), serializeNote(made))
  }
  const textsIn = (dir: string) => mdIn(dir).map(name => parseNote(readFileSync(join(dir, name), 'utf8')).text)
  const report = (): SyncReport | undefined => {
    const cache = join(home, '.cache/ostrakon')
    const name = existsSync(cache) ? readdirSync(cache).find(file => /^sync-report-\w+\.json$/.test(file)) : undefined
    return name === undefined ? undefined : (JSON.parse(readFileSync(join(cache, name), 'utf8')) as SyncReport)
  }
  return { home, notes, mirror, configure, start, put, textsIn, report }
}

// Waits for something to be so, up to `ms`; resolves how long it took.
const until = async (what: string, isSo: () => unknown, ms = 10_000) => {
  const from = Date.now()
  while (!(await isSo())) {
    if (Date.now() - from > ms) throw new Error(`not within ${ms} ms: ${what}`)
    await Bun.sleep(100)
  }
  return Date.now() - from
}
const endOf = async (child: ReturnType<ReturnType<typeof machine>['start']>) => {
  const [err, code] = [await new Response(child.stderr).text(), await child.exited]
  return { err, code }
}

describe('ostrakon sync with no session', () => {
  test.concurrent(
    'carries an edit in the mirror to the notes and the hub, a hub note to both, and a new local note to both',
    async () => {
      const hub = startHub()
      const m = machine({ hubUrl: hub.url, hubToken: 'secret', isMirrored: true })
      m.put(note('H01', { text: 'from here' }))
      m.start()
      await until('the note reaches the mirror', () => existsSync(join(m.mirror, 'from here.md')))
      await until('and the hub', async () => (await hub.notes()).some(n => n.text === 'from here'))

      // Obsidian: the text changes, the stamp doesn't.
      const file = join(m.mirror, 'from here.md')
      await Bun.sleep(3500)
      writeFileSync(file, readFileSync(file, 'utf8').replace('from here', 'edited in the vault'))
      await until('the edit reaches the notes folder', () => m.textsIn(m.notes).includes('edited in the vault'))
      await until('and the hub', async () => (await hub.notes()).some(n => n.text === 'edited in the vault'))

      await hub.push(note('H02', { text: 'from the phone' }))
      await until(
        'a hub note reaches the notes folder and the mirror',
        () => [m.notes, m.mirror].every(dir => m.textsIn(dir).includes('from the phone')),
        30_000,
      )

      m.put(note('H03', { text: 'jotted' }))
      await until('a note saved here reaches the mirror', () => m.textsIn(m.mirror).includes('jotted'))
      await until('and the hub', async () => (await hub.notes()).some(n => n.text === 'jotted'))
    },
    LIMIT,
  )

  test.concurrent(
    'a second sync for the same notes folder exits 1 and names the first; it can start once that one is gone, however it ended',
    async () => {
      const m = machine({ isMirrored: true })
      const first = m.start()
      await until('the first reports', () => m.report() !== undefined)
      const second = await endOf(m.start())
      expect(second.code).toBe(EXIT.running)
      expect(second.err).toContain(`(process ${first.pid})`)
      first.kill('SIGKILL')
      await first.exited
      const third = m.start()
      await until('the third takes over', () => m.report()?.pid === third.pid)
      third.kill('SIGTERM')
      expect((await endOf(third)).code).toBe(EXIT.ok)
      expect(m.report()?.stoppedAt).toBeString()
    },
    LIMIT,
  )

  test.concurrent(
    'exits 2 with nothing set to sync, a hub with no token included, and 3 on settings it can’t read',
    async () => {
      const m = machine()
      const nothing = await endOf(m.start())
      expect(nothing.code).toBe(EXIT.nothing)
      expect(nothing.err).toContain('nothing is set to sync')
      m.configure({ hubUrl: 'http://127.0.0.1:1' })
      expect((await endOf(m.start())).code).toBe(EXIT.nothing)
      writeFileSync(join(m.home, '.claude/settings.json'), '{')
      const broken = await endOf(m.start())
      expect(broken.code).toBe(EXIT.settings)
      expect(broken.err).toContain("isn't valid JSON")
    },
    LIMIT,
  )

  for (const [how, isBare] of [
    ['missing', false],
    ['left as a bare mount point', true],
  ] as const)
    test.concurrent(`a notes folder or mirror that goes ${how} is left alone, and syncing resumes when it’s back`, async () => {
      const hub = startHub()
      const m = machine({ hubUrl: hub.url, hubToken: 'secret', isMirrored: true })
      m.put(note('H01', { text: 'only one' }))
      m.start()
      await until('both sides have it', async () => m.textsIn(m.mirror).length === 1 && (await hub.notes()).length === 1)

      // The mirror's drive goes. Its only note isn't archived, and a new one still reaches the hub.
      renameSync(m.mirror, `${m.mirror}.away`)
      if (isBare) mkdirSync(m.mirror)
      m.put(note('H02', { text: 'meanwhile' }))
      await until('the hub still syncs', async () => (await hub.notes()).length === 2)
      await until('the report says why', () => m.report()?.mirror?.problem.startsWith(`mirror folder ${isBare ? 'empty' : 'missing'}`), 30_000)
      await Bun.sleep(7000)
      expect(existsSync(m.mirror) ? readdirSync(m.mirror) : []).toEqual([])
      expect((await hub.notes()).every(n => n.status === 'open')).toBe(true)
      if (isBare) rmSync(m.mirror, { recursive: true })
      renameSync(`${m.mirror}.away`, m.mirror)
      await until('the mirror catches up', () => m.textsIn(m.mirror).includes('meanwhile'), 30_000)

      // The notes folder's drive goes.
      renameSync(m.notes, `${m.notes}.away`)
      if (isBare) mkdirSync(m.notes)
      await until('the report says so', () => m.report()?.problem.startsWith(`notes folder ${isBare ? 'empty' : 'missing'}`))
      await hub.push(note('H03', { text: 'from the phone' }))
      await Bun.sleep(3000)
      expect(existsSync(m.notes) ? readdirSync(m.notes) : []).toEqual([])
      expect(m.textsIn(m.mirror).sort()).toEqual(['meanwhile', 'only one'])
      if (isBare) rmSync(m.notes, { recursive: true })
      renameSync(`${m.notes}.away`, m.notes)
      await until('it carries on', () => [m.notes, m.mirror].every(dir => m.textsIn(dir).includes('from the phone')), 30_000)
      expect(m.report()?.problem).toBe('')
    }, 60_000)

  test.concurrent(
    'a hub that hangs, refuses the token or isn’t there leaves the mirror syncing',
    async () => {
      const hung = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) })
      undo.push(() => hung.stop(true))
      const real = startHub('another')
      await Promise.all(
        [`http://127.0.0.1:${hung.port}`, real.url, 'http://127.0.0.1:1'].map(async hubUrl => {
          const m = machine({ hubUrl, hubToken: 'secret', isMirrored: true })
          m.put(note('H01', { text: 'still mirrored' }))
          m.start()
          await until(`the mirror has it with ${hubUrl}`, () => m.textsIn(m.mirror).includes('still mirrored'))
          if (hubUrl === real.url) await until('the refusal is reported', () => m.report()?.hub?.problem === 'hub refused the token')
        }),
      )
    },
    LIMIT,
  )

  test('a request the hub never answers is given up on', async () => {
    const hung = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) })
    undo.push(() => hung.stop(true))
    await expect(fetchWithin(200)(`http://127.0.0.1:${hung.port}`, {})).rejects.toThrow()
  })

  test.concurrent('killed again and again mid-write, it leaves every note whole, and the next run takes its locks over', async () => {
    const hub = startHub()
    const m = machine({ hubUrl: hub.url, hubToken: 'secret', isMirrored: true })
    const count = 60
    await hub.push(...Array.from({ length: count }, (_, i) => note(`K${String(i).padStart(2, '0')}`, { text: `body ${i} ${'x'.repeat(2000)}` })))
    const locks = join(m.home, '.cache/ostrakon/locks')
    // A run killed before it named a lock leaves one that the next waits a minute for: make them older.
    const ageLocks = () => {
      const longAgo = new Date(Date.now() - 120_000)
      for (const entry of readdirSync(locks, { recursive: true, withFileTypes: true }))
        if (entry.isDirectory()) utimesSync(join(entry.parentPath, entry.name), longAgo, longAgo)
    }
    let isCutShort = false
    for (let i = 0; i < 6; i++) {
      const child = m.start()
      const before = mdIn(m.notes).length
      await until('it is writing', () => mdIn(m.notes).length > before || mdIn(m.notes).length === count, 30_000)
      await Bun.sleep(i * 15)
      child.kill('SIGKILL')
      await child.exited
      ageLocks()
      isCutShort ||= mdIn(m.notes).length < count
      for (const dir of [m.notes, m.mirror])
        for (const name of mdIn(dir)) expect(parseNote(readFileSync(join(dir, name), 'utf8')).text).toEndWith('x'.repeat(2000))
    }
    expect(isCutShort).toBe(true)
    // A lock the last one held: named for a process that's gone.
    const lock = join(locks, note('K00').id)
    mkdirSync(lock, { recursive: true })
    const gone = Bun.spawnSync(['true']).pid
    writeFileSync(join(lock, 'owner'), `tok ${gone} Mon-Dec-21-10:00:00-2026\n`)
    // And one it was killed before naming.
    const unnamed = join(locks, note('K01').id)
    mkdirSync(unnamed, { recursive: true })
    rmSync(join(unnamed, 'owner'), { force: true })
    rmSync(join(unnamed, 'owner.v2'), { force: true })
    ageLocks()
    await hub.push(...['K00', 'K01'].map(id => note(id, { text: `${id} changed since`, updated: '2026-11-10T01:00:00.000Z' })))
    m.start()
    await until('everything arrives once', () => mdIn(m.notes).length === count && mdIn(m.mirror).length === count, 30_000)
    await until('the locked notes too', () => ['K00', 'K01'].every(id => m.textsIn(m.notes).includes(`${id} changed since`)), 30_000)
    await until('both locks are let go', () => !existsSync(lock) && !existsSync(unnamed))
  }, 120_000)
})

// A session on the same machine: the same coordinator, over this process's own calls.
const session = async (m: ReturnType<typeof machine>) => {
  const plan = planOf(m.home, {}, settingsOf(join(m.home, '.claude/settings.json'), m.home))
  const store = createStore(plan.notesDir)
  let isOver = false
  const io = createIO(
    { home: m.home },
    () => {},
    () => sync.schedulePush(),
  )
  const sync = createSyncCoordinator(
    () => store,
    () => plan,
    {
      storeIO: async () => io,
      local: async () => io.view.notes,
      fetch: fetchWithin(60_000),
      realpath: async path => path,
      run,
      after: (ms, fn) => void setTimeout(() => !isOver && fn(), ms),
      setState: async () => {},
      report: () => {},
      warn: () => {},
    },
  )
  await store.loadAll(io)
  await sync.start()
  const poll = setInterval(() => void store.scan(io).catch(() => {}), 2000)
  const end = () => {
    isOver = true
    clearInterval(poll)
  }
  undo.push(end)
  return { store, io, end }
}

describe('ostrakon sync beside a session', () => {
  test.concurrent(
    'both changing one note, in different time zones, settle on one copy of it everywhere',
    async () => {
      const hub = startHub()
      const m = machine({ hubUrl: hub.url, hubToken: 'secret', isMirrored: true }, { TZ: 'Pacific/Auckland', LC_ALL: 'C' })
      const shared = note('S01', { text: 'start' })
      m.put(shared)
      m.start()
      await until('it is out', async () => (await hub.notes()).length === 1 && m.textsIn(m.mirror).length === 1)
      const s = await session(m)
      for (let i = 0; i < 12; i++) {
        await s.store.change(s.io, shared.id, now => ({ ...now, text: `session ${i}` }))
        await hub.push({ ...shared, text: `phone ${i}`, updated: new Date().toISOString(), origin: 'phone' })
        await Bun.sleep(100)
      }
      const copies = async () => [
        ...mdIn(m.notes).map(name => readFileSync(join(m.notes, name), 'utf8')),
        ...mdIn(m.mirror).map(name => readFileSync(join(m.mirror, name), 'utf8')),
        ...(await hub.notes()).map(serializeNote),
      ]
      const isShared = (raw: string) => parseNote(raw).id === shared.id
      const settled = async () => (await copies()).filter(isShared)
      await until('three copies, all the same', async () => (await settled()).length === 3 && new Set(await settled()).size === 1, 30_000)
      // A text replaced while the hub's answer for it was still out may be kept beside it (#214):
      // only the session's own, once each, and in step everywhere too.
      const extras = async () => (await copies()).filter(raw => !isShared(raw))
      await until('what was kept is everywhere', async () => (await extras()).length === 3 * new Set(await extras()).size, 30_000)
      const kept = [...new Set(await extras())].map(raw => parseNote(raw).text)
      expect(kept.filter(text => !/^session \d+$/.test(text))).toEqual([])
      expect(new Set(kept).size).toBe(kept.length)
      expect(readdirSync(join(m.home, '.cache/ostrakon/locks')).filter(name => name.startsWith('01'))).toEqual([])
      s.end()
    },
    LIMIT,
  )

  test.concurrent(
    'a refused edit is kept as a new note exactly once when both take in the newer copy',
    async () => {
      const hub = startHub()
      const m = machine({ hubUrl: hub.url, hubToken: 'secret' })
      const big = `too long for the hub ${'y'.repeat(70_000)}`
      m.put(note('R01', { text: big }))
      m.start()
      await until('the hub refuses it', () => m.report()?.hub?.problem.startsWith('hub refused'))
      const s = await session(m)
      await hub.push(note('R01', { text: 'the phone’s newer copy', updated: '2026-11-10T01:00:00.000Z' }))
      await until('the newer copy is taken in', () => m.textsIn(m.notes).includes('the phone’s newer copy'), 30_000)
      await Bun.sleep(3000)
      expect(m.textsIn(m.notes).filter(text => text === big)).toHaveLength(1)
      expect(mdIn(m.notes)).toHaveLength(2)
      s.end()
    },
    LIMIT,
  )
})

describe('ostrakon sync --status', () => {
  const plan = planOf('/home/me', {}, { hubUrl: 'http://hub', hubToken: 'secret-token' })
  const at = (ago: number) => new Date(Date.now() - ago).toISOString()

  test.concurrent(
    'shows a running sync’s sides, then that the settings changed, then that it died',
    async () => {
      const hub = startHub()
      const m = machine({ hubUrl: hub.url, hubToken: 'secret', isMirrored: true })
      m.put(note('H01'))
      const child = m.start()
      await until('both are in sync', () => m.report()?.hub?.isOnline && m.report()?.mirror?.isOnline)
      const look = async () => {
        const status = m.start('--status')
        return { out: await new Response(status.stdout).text(), code: await status.exited }
      }
      const fine = await look()
      expect(fine.code).toBe(0)
      expect(fine.out).toContain(`the sync is running (process ${child.pid}`)
      expect(fine.out).toMatch(/hub: in sync · last success just now/)
      expect(fine.out).toMatch(/mirror: in sync · last success just now/)
      expect(readFileSync(join(m.home, '.claude/settings.json'), 'utf8')).toContain('secret')
      expect(JSON.stringify(m.report())).not.toContain('secret')
      m.configure({ hubUrl: hub.url, hubToken: 'another' })
      expect((await look()).out).toContain('the settings changed since it started')
      child.kill('SIGKILL')
      await child.exited
      const dead = await look()
      expect(dead.code).toBe(1)
      expect(dead.out).toContain('ended without stopping cleanly')
    },
    LIMIT,
  )

  test('a heartbeat that stopped is said, and so are waiting and kept notes', () => {
    const report: SyncReport = {
      version: '0',
      pid: 7,
      startedAt: at(STALE_MS * 3),
      heartbeatAt: at(STALE_MS + 1000),
      notes: '/n',
      problem: '',
      settings: '',
      hub: { target: 'http://hub', isOnline: false, queued: 3, kept: 2, problem: 'offline', lastFailure: { at: at(0), message: 'ECONNREFUSED' } },
    }
    const text = statusLines(report, true, plan)
      .map(([mark, line]) => `${mark} ${line}`)
      .join('\n')
    expect(text).toContain('bad the sync (process 7) is stuck')
    expect(text).toContain('bad hub: offline · no success yet, last failure just now: ECONNREFUSED · 3 queued · 2 refused edits kept as notes')
    expect(statusLines({ ...report, stoppedAt: at(0) }, false, plan)).toEqual([['note', "the sync isn't running (stopped just now)"]])
    expect(statusLines(undefined, false, plan)[0]?.[0]).toBe('note')
  })
})

test('the hub’s address is shown without its user, password or query', () => {
  expect(shownUrl('https://me:secret@hub.example/base?key=secret')).toBe('https://hub.example/base')
  expect(shownUrl('http://127.0.0.1:8790')).toBe('http://127.0.0.1:8790')
})

test('stopped while it’s still reading the notes for the first time, it stops cleanly', async () => {
  const m = machine({ isMirrored: true })
  for (let i = 0; i < 3000; i++) m.put(note('000', { id: `01JA7K2M3Q9X4ZB6C8D0${String(i).padStart(6, '0')}` }))
  const child = m.start()
  // Its first line comes just before the notes are read.
  await child.stderr.getReader().read()
  child.kill('SIGTERM')
  expect(await child.exited).toBe(EXIT.ok)
  expect(m.report()?.stoppedAt).toBeDefined()
}, 20_000)
