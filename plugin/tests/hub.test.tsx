import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { Note } from '../types'
import { MemDir } from './memdir'
import { bodyText, CC, PANE, mountPane, noteIn, put, startSession, texts } from './world'

const HUB = { hubUrl: 'https://hub.test/', hubToken: 'secret' }
const PHONE = '01JA7K2M3Q9X4ZB6C8D0EFGH9P'
const MINE = '01JA7K2M3Q9X4ZB6C8D0EFGH91'

const phoneNote: Note = {
  id: PHONE,
  status: 'open',
  by: 'phone',
  created: '2026-10-09T11:59:00.000Z',
  updated: '2026-10-09T11:59:00.000Z',
  origin: 'iphone',
  project: CC,
  context: {},
  sentAt: null,
  deleted: false,
  text: 'from the phone: check the deploy log',
  extra: [],
}

test('a note made on the phone shows in the open pane and is written as a file', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  const calls: string[] = []
  const pushed: Note[] = []
  // Long polls after the first answer only when the test lets them.
  const waiting: (() => void)[] = []
  on('http.fetch', async ($, e) => {
    calls.push(`${e.init?.method ?? 'GET'} ${e.url} ${e.init?.headers?.authorization ?? ''}`)
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      pushed.push(...notes)
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes, cursor: 2 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [phoneNote], cursor: 1 }) } }
  })
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  expect(calls[0]).toBe('GET https://hub.test/api/changes?since=0&wait=0 Bearer secret')
  expect(noteIn(dir, PHONE)).toEqual(phoneNote)
  // The local note the hub didn't have went up on the first round.
  expect(pushed.map(note => note.id)).toEqual([MINE])

  const ui = await mountPane($)
  expect((await texts(ui)).some(text => text.includes('from the phone: check the deploy log'))).toBe(true)
  await ui.unmount()
  for (const release of waiting) release()
})

test('the footer says when the hub is unreachable and how much waits for it', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  on('http.fetch', () => ({ deny: 'connect ECONNREFUSED' }))
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  const ui = await mountPane($)
  expect(await texts(ui)).toContain('hub offline · 1 queued')
  await ui.unmount()
})

test('in a 48-column pane the footer still says the hub refused a note as too long, and that it is queued (#192)', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  const waiting: (() => void)[] = []
  on('http.fetch', async ($, e) => {
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      const rejected = notes.map(note => ({ id: note.id, reason: 'too long: a note holds at most 64 KB' }))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], rejected, cursor: 1 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], cursor: 1 }) } }
  })
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  // The pane is a column narrower than the body.
  const ui = await $.ui.mount({ plugin: 'ostrakon', surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 49 } })
  // `hub refused:… · 1 queued` before: no room was left for the reason.
  expect(await texts(ui)).toContain('too long: a… · 1 queued')
  await ui.unmount()
  for (const release of waiting) release()
})

// A hub that refuses every note whose text holds `long`, and takes the rest.
const refusingLong = (on: Parameters<typeof startSession>[1], waiting: (() => void)[]) =>
  on('http.fetch', async ($, e) => {
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      const rejected = notes.filter(note => note.text.includes('long')).map(note => ({ id: note.id, reason: 'too long: a note holds at most 64 KB' }))
      const taken = notes.filter(note => !note.text.includes('long'))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: taken, rejected, cursor: 1 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], cursor: 1 }) } }
  })

const MIRRORED = { ...HUB, mirrorDir: '/media/gone/vault/ostrakon' }

test('with the hub refusing a note and the mirror missing, each status keeps its own queued count (#200)', { options: MIRRORED }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a long note', CC, 5)
  put(dir, '01JA7K2M3Q9X4ZB6C8D0EFGH92', 'a short note', CC, 6)
  const waiting: (() => void)[] = []
  refusingLong(on, waiting)
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  for (const columns of [161, 49]) {
    const ui = await $.ui.mount({ plugin: 'ostrakon', surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: columns } })
    const shown = await texts(ui)
    const hub = shown.find(text => text.includes('too long'))
    expect(hub).toMatch(/· 1 queued$/)
    // The mirror's status has its own count, or none when cut; never the hub's.
    for (const text of shown.filter(text => text.startsWith('mirror'))) expect(text).not.toMatch(/· 1 queued$/)
    // Wide, the mirror's path is cut but its own count kept: `mirror… · 2 queued`.
    if (columns === 161) expect(shown.find(text => text.startsWith('mirror'))).toMatch(/^mirror.*… · 2 queued$/)
    await ui.unmount()
  }
  for (const release of waiting) release()
})

test('in a 48-column pane with a note picked, the footer still shows the refusal and its queued count (#200)', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a long note', CC, 5)
  const waiting: (() => void)[] = []
  refusingLong(on, waiting)
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  const ui = await $.ui.mount({ plugin: 'ostrakon', surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 49 } })
  // From the search field to the rows, then pick the first.
  await ui.input({ key: 'q', text: '', kind: 'submit' })
  await ui.press({ key: 'key-v' })
  const shown = await texts(ui)
  expect(shown).toContain('1 picked')
  expect(shown).toContain('too long: a… · 1 queued')
  await ui.unmount()
  for (const release of waiting) release()
})

test("a note the hub refuses shows the hub's reason in the footer, stays queued and isn't sent again", { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  const pushed: string[] = []
  const waiting: (() => void)[] = []
  on('http.fetch', async ($, e) => {
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      pushed.push(...notes.map(note => note.id))
      const rejected = notes.map(note => ({ id: note.id, reason: 'too long: a note holds at most 64 KB' }))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], rejected, cursor: 1 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], cursor: 1 }) } }
  })
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  expect(pushed).toEqual([MINE])
  const ui = await mountPane($)
  const footer = (await texts(ui)).find(text => text.startsWith('hub refused'))
  expect(footer).toMatch(/^hub refused: too long.*· 1 queued$/)
  await ui.unmount()
  // Later rounds of the loop leave it alone.
  for (const release of waiting.splice(0)) release()
  await clock.advance(3000)
  expect(pushed).toEqual([MINE])
  for (const release of waiting) release()
})

test('without a hub nothing is fetched and the footer stays quiet', async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  let fetched = 0
  on('http.fetch', () => {
    fetched += 1
    return { deny: 'no' }
  })
  const { clock } = await startSession($, on, dir)
  await clock.advance(3000)
  const ui = await mountPane($)
  expect((await texts(ui)).some(text => text.startsWith('hub'))).toBe(false)
  expect(fetched).toBe(0)
  await ui.unmount()
})

// The load report (src/report.ts) for `ostrakon doctor`.
const reportOf = (dir: MemDir) => JSON.parse(dir.get('/home/me/.cache/ostrakon/report.json') ?? '{}')

test('a hub refusing the token goes in the load report after the next poll', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  on('http.fetch', () => ({ value: { status: 401, ok: false, headers: {}, text: '{"error":"unauthorized"}' } }))
  const { clock } = await startSession($, on, dir)
  await clock.advance(4100)
  expect(reportOf(dir).problems).toMatchObject([{ where: 'hub', message: 'hub refused the token' }])
})

test('a hub out of reach is only the footer, never the load report', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  on('http.fetch', () => ({ deny: 'connect ECONNREFUSED' }))
  const { clock } = await startSession($, on, dir)
  await clock.advance(4100)
  expect(reportOf(dir).problems).toEqual([])
})

// The kit keeps $.state across session.end; /clear and /resume reset it once the end's hooks have
// all returned. `end` ends the session, then makes the footer's sync values read as never written
// until the mod writes them again, as after the reset; then the mod's deferred reload runs.
type Clock = Awaited<ReturnType<typeof startSession>>['clock']
const resetSyncOnEnd = (on: Parameters<typeof startSession>[1]) => {
  const reset = new Set<string>()
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('state.get', async (_, e, next) => {
    const answer = await next(e)
    if (!reset.has((e as { key?: string }).key ?? '') || answer.value === undefined) return answer
    return { value: { version: answer.value.version, value: undefined } }
  })
  on('state.set', async (_, e, next) => {
    const set = await next(e)
    if (set.value?.isSet) reset.delete((e as { key?: string }).key ?? '')
    return set
  })
  return async ($: Engine, clock: Clock, reason: 'clear' | 'resume') => {
    await $.session.end({ reason, sessionId: 'sess-1' } as never)
    reset.add('sync')
    reset.add('mirror')
    await clock.advance(200)
  }
}

const offline = () => ({ deny: 'connect ECONNREFUSED' })
const tokenRefused = () => ({ value: { status: 401, ok: false, headers: {}, text: '{"error":"unauthorized"}' } })

for (const reason of ['clear', 'resume'] as const) {
  for (const [what, fetch, footer] of [
    ['is unreachable', offline, 'hub offline · 1 queued'],
    ['refused the token', tokenRefused, 'hub refused the token · 1 queued'],
  ] as const) {
    test(`after /${reason} the footer still says the hub ${what}`, { options: HUB }, async ($, on) => {
      const dir = new MemDir()
      put(dir, MINE, 'a local note', CC, 5)
      on('http.fetch', fetch)
      const end = resetSyncOnEnd(on)
      const { clock } = await startSession($, on, dir)
      await clock.advance(10)
      const before = await mountPane($)
      expect(await texts(before)).toContain(footer)
      await before.unmount()
      await end($, clock, reason)
      const ui = await mountPane($)
      expect(await texts(ui)).toContain(footer)
      await ui.unmount()
    })
  }
}

test("after /clear the footer still gives the hub's reason for a note it refused", { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  const waiting: (() => void)[] = []
  on('http.fetch', async ($, e) => {
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      const rejected = notes.map(note => ({ id: note.id, reason: 'too long: a note holds at most 64 KB' }))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], rejected, cursor: 1 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], cursor: 1 }) } }
  })
  const end = resetSyncOnEnd(on)
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  await end($, clock, 'clear')
  const ui = await mountPane($)
  expect((await texts(ui)).find(text => text.startsWith('hub refused'))).toMatch(/^hub refused: too long.*· 1 queued$/)
  await ui.unmount()
  for (const release of waiting) release()
})

test('the sync cache is written under a lock in the machine-wide lock folder, given back after (#206)', { options: HUB }, async ($, on) => {
  const dir = new MemDir()
  put(dir, MINE, 'a local note', CC, 5)
  const waiting: (() => void)[] = []
  on('http.fetch', async ($, e) => {
    if (e.url.includes('/api/notes')) {
      const notes = (JSON.parse(bodyText(e.init?.body)) as { notes: Note[] }).notes
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes, cursor: 2 }) } }
    }
    if (e.url.includes('wait=25')) await new Promise<void>(resolve => waiting.push(resolve))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ notes: [], cursor: 1 }) } }
  })
  const LOCKS = '/home/me/.cache/ostrakon/locks/'
  const held: string[][] = []
  dir.holdWrite = path => {
    if (/\/sync-hub-[^/]+\.json\.[^/]+\.tmp$/.test(path)) held.push([...dir.dirs.keys()].filter(lock => lock.startsWith(`${LOCKS}cache-`)))
    return undefined
  }
  const { clock } = await startSession($, on, dir)
  await clock.advance(10)
  expect(held.length).toBeGreaterThan(0)
  for (const locks of held) expect(locks).toHaveLength(1)
  expect(new Set(held.flat()).size).toBe(1)
  expect([...dir.dirs.keys()].filter(lock => lock.startsWith(`${LOCKS}cache-`))).toEqual([])
  for (const release of waiting) release()
})
