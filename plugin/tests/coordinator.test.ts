// The session's sync with no engine (#210): the coordinator over an in-memory folder, a fake hub
// and a timer queue, as a process outside Claude Code would run it.

import { describe, expect, test } from 'claude-code/testing'

import type { Note, SyncState } from '../types'
import { createStore } from '../src/store'
import { PUSH_DEBOUNCE_MS, createSyncCoordinator, resolvePath } from '../src/sync/coordinator'
import type { SyncHost, SyncName, SyncOptions } from '../src/sync/coordinator'
import type { Fetch } from '../src/sync/hub'
import { MemDir, memIO, sameFolderRun } from './memdir'
import type { MemIO } from './memdir'

const CC = { key: 'github.com/example/cc', name: 'cc', path: '/home/user/work/cc' }
const CACHE = '/home/me/.cache/ostrakon'

const settle = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

const fakeHub = () => {
  const notes = new Map<string, Note>()
  let posts = 0
  const fetch: Fetch = async (_url, init) => {
    if (init.method === 'POST') {
      posts += 1
      const sent = (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes
      for (const note of sent) notes.set(note.id, note)
      return { status: 200, ok: true, text: JSON.stringify({ notes: sent, hub: 'h1' }) }
    }
    return { status: 200, ok: true, text: JSON.stringify({ notes: [...notes.values()], cursor: String(notes.size), hub: 'h1' }) }
  }
  return { fetch, notes, posts: () => posts }
}

// A session as the coordinator sees it: no `$`, only these calls.
const session = (io: MemIO, options: Partial<SyncOptions>, fetch: Fetch, real: Record<string, string> = {}) => {
  const store = createStore()
  const timers: { ms: number; fn: () => void }[] = []
  const states: Record<SyncName, SyncState> = {
    hub: { isOn: false, isOnline: false, queued: 0, problem: '' },
    mirror: { isOn: false, isOnline: false, queued: 0, problem: '' },
  }
  const host: SyncHost = {
    storeIO: async () => io,
    local: async () => io.view,
    fetch,
    realpath: async path => real[path],
    run: sameFolderRun(real),
    after: (ms, fn) => void timers.push({ ms, fn }),
    setState: async (name, fn) => {
      states[name] = fn(states[name])
    },
    report: () => {},
    warn: () => {},
  }
  const sync = createSyncCoordinator(
    () => store,
    () => ({ hubUrl: '', hubToken: '', mirrorDir: '', ...options }),
    host,
  )
  // Runs the timers due, as a clock would, `rounds` times over.
  const tick = async (rounds = 20) => {
    for (let i = 0; i < rounds; i++) {
      const due = timers.splice(0)
      for (const timer of due) timer.fn()
      await settle()
    }
  }
  return { store, sync, timers, states, tick }
}

describe('sync coordinator', () => {
  test('runs a session’s mirror sync over an in-memory folder, with no engine', async () => {
    const dir = new MemDir()
    dir.put('/mnt/.keep', '')
    const io = memIO(dir)
    const s = session(io, { mirrorDir: '~/vault/' }, fakeHub().fetch, { '/home/me/vault': '/mnt/vault' })
    await s.store.loadAll(io)
    await s.store.create(io, { text: 'hello from no engine', by: 'you', project: CC })
    await s.sync.start()
    await s.tick()
    expect(dir.names('/mnt/vault').some(name => dir.get(`/mnt/vault/${name}`)?.includes('hello from no engine'))).toBe(true)
    expect(s.states.mirror.isOn).toBe(true)
    expect(s.sync.isEveryOnline()).toBe(true)
  })

  test('local changes within a second go out to the hub together', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const hub = fakeHub()
    const s = session(io, { hubUrl: 'http://hub', hubToken: 't' }, hub.fetch)
    await s.store.loadAll(io)
    await s.sync.start()
    await s.tick()
    await s.store.create(io, { text: 'one', by: 'you', project: CC })
    await s.store.create(io, { text: 'two', by: 'you', project: CC })
    s.sync.schedulePush()
    s.sync.schedulePush()
    const pushes = s.timers.filter(timer => timer.ms === PUSH_DEBOUNCE_MS)
    expect(pushes).toHaveLength(1)
    const before = hub.posts()
    s.timers.splice(0)
    pushes[0]?.fn()
    await settle()
    expect(hub.posts()).toBe(before + 1)
    expect([...hub.notes.values()].map(note => note.text).sort()).toEqual(['one', 'two'])
  })

  test('two sessions on one machine share one sync cache file per hub', async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const hub = fakeHub()
    const [a, b] = [
      session(memIO(dir, { pid: 1 }), { hubUrl: 'http://hub', hubToken: 't' }, hub.fetch),
      session(memIO(dir, { pid: 2 }), { hubUrl: 'http://hub', hubToken: 't' }, hub.fetch),
    ]
    for (const s of [a, b]) await s.sync.start()
    await a.tick()
    await b.tick()
    expect(dir.names(CACHE).filter(name => name.startsWith('sync-hub-') && name.endsWith('.json'))).toHaveLength(1)
  })

  test('a mirror path resolves the same however it’s spelled', async () => {
    const real = async (path: string) => (path === '/home/me/link/vault' ? '/mnt/vault' : undefined)
    expect(await resolvePath('~/link/vault/', '/home/me', real)).toBe('/mnt/vault')
    expect(await resolvePath('/home/me/link/vault', '/home/me/', real)).toBe('/mnt/vault')
    // realpath can't say (missing, or it failed): as written, less a trailing slash.
    expect(await resolvePath('~/other/', '/home/me', real)).toBe('/home/me/other')
    // realpath's own output, newline and all, names the same folder.
    expect(await resolvePath('~/vault', '/home/me', async () => '/mnt/vault\n')).toBe('/mnt/vault')
    expect(await resolvePath('~', '/home/me', async () => Promise.reject(new Error('no realpath')))).toBe('/home/me')
  })
})

// A notes folder this machine used, gone (a drive not mounted), and back (#44).
describe('a notes folder that is away', () => {
  const NOTES = '/data/ostrakon/notes'
  const options = { hubUrl: 'http://hub', hubToken: 't' }
  const cacheOf = (dir: MemDir) => {
    const name = dir.names(CACHE).find(file => file.startsWith('sync-hub-') && file.endsWith('.json'))
    return JSON.parse(dir.get(`${CACHE}/${name}`) ?? '{}') as { kept?: Record<string, string>; refused?: Record<string, unknown> }
  }
  // Takes the notes folder away; resolves what puts it back.
  const unmount = (dir: MemDir) => {
    const held = [...dir.files].filter(([path]) => path.startsWith(`${NOTES}/`))
    for (const [path] of held) dir.files.delete(path)
    return () => {
      for (const [path, file] of held) dir.files.set(path, file)
    }
  }
  // The hub refuses one note, for its text.
  const refusing =
    (hub: ReturnType<typeof fakeHub>): Fetch =>
    async (url, init) => {
      if (init.method !== 'POST') return hub.fetch(url, init)
      const sent = (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes
      const no = sent.filter(note => note.text === 'too long')
      const answer = await hub.fetch(url, { ...init, body: JSON.stringify({ notes: sent.filter(note => note.text !== 'too long') }) })
      return { ...answer, text: JSON.stringify({ ...JSON.parse(answer.text), rejected: no.map(({ id }) => ({ id, reason: 'too long' })) }) }
    }

  for (const [how, isBare] of [
    ['missing', false],
    ['empty (a bare mount point)', true],
  ] as const) {
    test(`${how}: a process started meanwhile makes nothing there, archives nothing and keeps the refusals, then carries on`, async () => {
      const dir = new MemDir()
      const hub = fakeHub()
      const first = session(memIO(dir), options, refusing(hub))
      const io = memIO(dir)
      await first.store.loadAll(io)
      const refused = await first.store.create(io, { text: 'too long', by: 'you', project: CC })
      const before = session(io, options, refusing(hub))
      await before.store.loadAll(io)
      await before.sync.start()
      await before.tick()
      expect(Object.keys(cacheOf(dir).refused ?? {})).toEqual([refused.id])

      const mount = unmount(dir)
      if (isBare) dir.dirs.set(NOTES, 0)
      const late = memIO(dir)
      const after = session(late, options, refusing(hub))
      await expect(after.store.loadAll(late)).rejects.toThrow(isBare ? 'notes folder empty' : 'notes folder missing')
      const elsewhere = { ...refused, id: '01JA7K2M3Q9X4ZB6C8D0EFGH01', text: 'from the phone' }
      hub.notes.set(elsewhere.id, elsewhere)
      await after.sync.start()
      await after.tick()
      expect(dir.names(NOTES)).toEqual([])
      expect(after.states.hub.problem).toContain(isBare ? 'notes folder empty' : 'notes folder missing')
      expect(Object.keys(cacheOf(dir).refused ?? {})).toEqual([refused.id])
      await expect(after.store.create(late, { text: 'new', by: 'you', project: CC })).rejects.toThrow('notes folder')
      expect(dir.names(NOTES)).toEqual([])

      mount()
      await after.tick()
      expect(dir.get(`${NOTES}/${refused.id}.md`)).toContain('too long')
      expect(dir.get(`${NOTES}/${elsewhere.id}.md`)).toContain('from the phone')
      expect(after.states.hub).toMatchObject({ isOnline: true })
    })
  }

  test('gone under a running session: its view stays, and nothing is written there until it’s back', async () => {
    const dir = new MemDir()
    const hub = fakeHub()
    const io = memIO(dir)
    const s = session(io, options, hub.fetch)
    await s.store.loadAll(io)
    const note = await s.store.create(io, { text: 'mine', by: 'you', project: CC })
    await s.sync.start()
    await s.tick()
    const mount = unmount(dir)
    hub.notes.set('01JA7K2M3Q9X4ZB6C8D0EFGH02', { ...note, id: '01JA7K2M3Q9X4ZB6C8D0EFGH02', text: 'later' })
    await expect(s.store.scan(io)).rejects.toThrow('notes folder missing')
    await s.tick()
    expect(Object.keys(io.view)).toEqual([note.id])
    expect(dir.names(NOTES)).toEqual([])
    mount()
    await s.tick()
    expect(
      Object.values(io.view)
        .map(n => n.text)
        .sort(),
    ).toEqual(['later', 'mine'])
  })

  test('a note written just before the folder went is sent once it’s back, though the hub never stopped answering', async () => {
    const dir = new MemDir()
    const hub = fakeHub()
    const io = memIO(dir)
    let pulls = 0
    // The second pull is a long poll that stays out.
    const fetch: Fetch = (url, init) => (init.method !== 'POST' && ++pulls > 1 ? new Promise(() => {}) : hub.fetch(url, init))
    const s = session(io, options, fetch)
    await s.store.loadAll(io)
    await s.sync.start()
    await s.tick()
    await s.store.create(io, { text: 'just in time', by: 'you', project: CC })
    s.sync.schedulePush()
    const mount = unmount(dir)
    await expect(s.store.scan(io)).rejects.toThrow('notes folder missing')
    await s.tick(1)
    expect(hub.notes.size).toBe(0)
    mount()
    await s.store.scan(io)
    await s.tick()
    expect([...hub.notes.values()].map(note => note.text)).toEqual(['just in time'])
  })

  test('a file deleted in the mirror while the notes folder is away archives its note once it’s back, and an edit beside it isn’t missed', async () => {
    const dir = new MemDir()
    dir.put('/mnt/vault/board.canvas', '{}')
    const io = memIO(dir)
    const s = session(io, { mirrorDir: '/mnt/vault' }, fakeHub().fetch)
    await s.store.loadAll(io)
    for (const text of ['one', 'two', 'three']) await s.store.create(io, { text, by: 'you', project: CC })
    await s.sync.start()
    await s.tick()
    dir.files.delete('/mnt/vault/one.md')
    // Seen going, and due, inside one long look at the mirror that began before the folder went.
    const { sleep } = io
    let mount = () => {}
    let slept = 0
    io.sleep = async ms => {
      dir.clock += ms
      if (ms === 2000 && ++slept === 2) {
        mount = unmount(dir)
        await s.store.scan(io).catch(() => undefined)
        // An edit seen in the very look that finds the deletion due.
        dir.put('/mnt/vault/two.md', (dir.get('/mnt/vault/two.md') ?? '').replace(/two\s*$/, 'two, edited\n'))
      }
      return sleep(ms)
    }
    await s.tick()
    io.sleep = sleep
    expect(slept).toBeGreaterThan(1)
    mount()
    await s.tick(60)
    expect(Object.values(io.view).map(note => `${note.text} ${note.status}`)).toContain('one archived')
    expect(Object.values(io.view).map(note => note.text.trim())).toContain('two, edited')
  })

  test('a mirror that only ever held archived notes isn’t made again when its drive goes', async () => {
    const dir = new MemDir()
    dir.put('/mnt/.keep', '')
    const io = memIO(dir)
    const s = session(io, { mirrorDir: '/mnt/vault' }, fakeHub().fetch)
    await s.store.loadAll(io)
    await s.store.create(io, { text: 'done', by: 'you', project: CC, status: 'archived' })
    await s.sync.start()
    await s.tick()
    expect(dir.names('/mnt/vault/Archive')).toEqual(['done.md'])
    for (const path of [...dir.files.keys()]) if (path.startsWith('/mnt/vault/')) dir.files.delete(path)
    for (const path of [...dir.dirs.keys()]) if (path.startsWith('/mnt/vault')) dir.dirs.delete(path)
    // The same session, and one started since.
    const later = session(memIO(dir), { mirrorDir: '/mnt/vault' }, fakeHub().fetch)
    await later.store.loadAll(io)
    await later.sync.start()
    for (const each of [s, later]) {
      await each.tick()
      expect(each.states.mirror.problem).toContain('mirror folder missing')
    }
    expect([...dir.files.keys()].filter(path => path.startsWith('/mnt/vault'))).toEqual([])
  })

  test('a folder never used is made as before', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const hub = fakeHub()
    const seeded = { ...(await createStore().create(memIO(new MemDir()), { text: 'first here', by: 'you', project: CC })) }
    hub.notes.set(seeded.id, seeded)
    const s = session(io, options, hub.fetch)
    await s.store.loadAll(io)
    await s.sync.start()
    await s.tick()
    expect(dir.get(`${NOTES}/${seeded.id}.md`)).toContain('first here')
  })
})

test('a refusal is on disk before the push that got it is done (#44)', async () => {
  const dir = new MemDir()
  const io = memIO(dir)
  const store = createStore()
  await store.loadAll(io)
  const note = await store.create(io, { text: 'refused', by: 'you', project: CC })
  await store.create(io, { text: 'taken', by: 'you', project: CC })
  const fetch: Fetch = async (_url, init) => {
    if (init.method !== 'POST') return { status: 200, ok: true, text: JSON.stringify({ notes: [], cursor: '0', hub: 'h1' }) }
    const sent = (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes
    // The hub's own newer copy of the other note, whose write here never ends (the process dies in it).
    const newer = sent
      .filter(({ id }) => id !== note.id)
      .map(sent => ({ ...sent, text: 'newer', updated: new Date(Date.parse(sent.updated) + 60_000).toISOString() }))
    dir.holdMoves = new Promise(() => {})
    return { status: 200, ok: true, text: JSON.stringify({ notes: newer, hub: 'h1', rejected: [{ id: note.id, reason: 'no' }] }) }
  }
  const s = session(io, { hubUrl: 'http://hub', hubToken: 't' }, fetch)
  await s.store.loadAll(io)
  await s.sync.start()
  await s.tick()
  const name = dir.names(CACHE).find(file => file.startsWith('sync-hub-') && file.endsWith('.json'))
  expect(Object.keys((JSON.parse(dir.get(`${CACHE}/${name}`) ?? '{}') as { refused?: object }).refused ?? {})).toEqual([note.id])
})

test('a session that lost its turn while saving the sync cache leaves it alone, and saves it next time (#216)', async () => {
  const dir = new MemDir()
  const io = memIO(dir)
  const store = createStore()
  await store.loadAll(io)
  const note = await store.create(io, { text: 'one', by: 'you', project: CC })
  const fetch: Fetch = async (_url, init) => {
    const notes = init.method === 'POST' ? (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes : []
    return { status: 200, ok: true, text: JSON.stringify({ notes, cursor: '0', hub: 'h1' }) }
  }
  const lock = () => [...dir.files.keys()].find(path => /\/locks\/cache-[^/.]+\/owner$/.test(path))
  const saved = () => dir.names(CACHE).filter(file => file.startsWith('sync-hub-') && file.endsWith('.json'))
  // Another session takes the lock over while the new cache is being written beside the old one.
  let isTaken = true
  const { write } = io
  io.write = async (path, text) => {
    await write(path, text)
    const owner = lock()
    if (isTaken && path.endsWith('.tmp') && path.includes('/sync-hub-') && owner) dir.put(owner, 'another 1 x\n')
  }
  const s = session(io, { hubUrl: 'http://hub', hubToken: 't' }, fetch)
  await s.store.loadAll(io)
  await s.sync.start()
  await s.tick()
  expect(saved()).toEqual([])
  isTaken = false
  const owner = lock()
  if (owner) {
    dir.files.delete(owner)
    dir.files.delete(`${owner}.v2`)
    dir.dirs.delete(owner.replace(/\/owner$/, ''))
  }
  await s.tick()
  await s.tick()
  expect(
    saved()
      .map(name => dir.get(`${CACHE}/${name}`))
      .join(),
  ).toContain(note.id)
})

test('a refused note edited, then deleted, in the mirror makes no extra note; the phone’s later copy keeps the last text (#214)', async () => {
  const dir = new MemDir()
  dir.put('/mnt/.keep', '')
  const io = memIO(dir)
  const held = new Map<string, Note>()
  let seq = 0
  const fetch: Fetch = async (_url, init) => {
    if (init.method !== 'POST') return { status: 200, ok: true, text: JSON.stringify({ notes: [...held.values()], cursor: String(seq), hub: 'h1' }) }
    const sent = (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes
    const long = sent.filter(note => note.text.length > 10)
    const taken = sent.filter(note => !long.includes(note))
    for (const note of taken) held.set(note.id, note)
    return { status: 200, ok: true, text: JSON.stringify({ notes: taken, hub: 'h1', rejected: long.map(({ id }) => ({ id, reason: 'too long' })) }) }
  }
  const s = session(io, { hubUrl: 'http://hub', hubToken: 't', mirrorDir: '/mnt/vault' }, fetch)
  await s.store.loadAll(io)
  const other = await s.store.create(io, { text: 'other', by: 'you', project: CC })
  const note = await s.store.create(io, { text: 'far too long for it', by: 'you', project: CC })
  await s.sync.start()
  await s.tick()
  const file = () => dir.names('/mnt/vault').find(name => !name.includes('/') && dir.get(`/mnt/vault/${name}`)?.includes(note.id)) ?? ''
  const round = async () => {
    dir.clock += 10_000
    // As a session does after each change it publishes.
    s.sync.schedulePush()
    await s.tick(40)
    await s.store.scan(io)
    s.sync.schedulePush()
    await s.tick(40)
  }
  for (const text of ['far too long, edited', 'far too long, edited twice']) {
    const path = `/mnt/vault/${file()}`
    const now = dir.get(path) ?? ''
    dir.clock += 10_000
    dir.put(path, now.replace(/far too long.*/, text))
    await round()
    expect(io.view[note.id]?.text.trim()).toBe(text)
  }
  expect(Object.keys(io.view).sort()).toEqual([other.id, note.id].sort())
  // The phone's copy of what the hub last held.
  dir.clock += 10_000
  held.set(note.id, { ...note, text: 'phone', updated: new Date(dir.clock).toISOString(), origin: 'iphone' })
  seq += 1
  await round()
  expect(io.view[note.id]?.text).toBe('phone')
  const kept = Object.values(io.view).filter(({ id }) => id !== note.id && id !== other.id)
  expect(kept.map(({ text }) => text.trim())).toEqual(['far too long, edited twice'])
  // Deleting the kept note (refused too) in the mirror archives it, and brings nothing back.
  const gone = dir.names('/mnt/vault').find(name => !name.includes('/') && dir.get(`/mnt/vault/${name}`)?.includes(kept[0]?.id ?? '?')) ?? ''
  expect(gone).not.toBe('')
  dir.files.delete(`/mnt/vault/${gone}`)
  for (let i = 0; i < 3; i++) await round()
  expect(io.view[kept[0]?.id ?? '']?.status).toBe('archived')
  expect(Object.keys(io.view)).toHaveLength(3)
})

for (const [when, failing] of [
  ['at once', 0],
  ['on a later try', 1],
] as const) {
  test(`a mirror edit taken in, ${when}, by a session that never saw the mirror hold the text makes no extra note (#214)`, async () => {
    const dir = new MemDir()
    dir.put('/mnt/.keep', '')
    dir.running.set(1, 'a').set(2, 'b')
    const fetch: Fetch = async (_url, init) => {
      const sent = init.method === 'POST' ? (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes : []
      return {
        status: 200,
        ok: true,
        text: JSON.stringify({ notes: [], cursor: '0', hub: 'h1', rejected: sent.map(({ id }) => ({ id, reason: 'too long' })) }),
      }
    }
    const options = { hubUrl: 'http://hub', hubToken: 't', mirrorDir: '/mnt/vault' }
    const [io, ioB] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [a, b] = [session(io, options, fetch), session(ioB, options, fetch)]
    await a.store.loadAll(io)
    await b.store.loadAll(ioB)
    await a.sync.start()
    await b.sync.start()
    await a.tick(40)
    await b.tick(40)
    const note = await a.store.create(io, { text: 'far too long', by: 'you', project: CC })
    a.sync.schedulePush()
    await a.tick(40)
    const name = dir.names('/mnt/vault').find(file => dir.get(`/mnt/vault/${file}`)?.includes(note.id)) ?? ''
    expect(name).not.toBe('')
    // The other session has read the note, but its mirror sync hasn't looked since; it finds the edit.
    await b.store.scan(ioB)
    const { move } = ioB
    let failures = 0
    ioB.move = async (from, to) => {
      if (!to.endsWith(`/notes/${note.id}.md`) || failures >= failing) return move(from, to)
      failures += 1
      return { exitCode: 1, stderr: 'No space left on device' }
    }
    dir.clock += 10_000
    dir.put(`/mnt/vault/${name}`, (dir.get(`/mnt/vault/${name}`) ?? '').replace('far too long', 'far too long, edited'))
    await b.tick(40)
    await b.store.scan(ioB)
    expect(failures).toBe(failing)
    expect(Object.values(ioB.view).map(({ text }) => text.trim())).toEqual(['far too long, edited'])
  })
}

describe('text the hub may not hold, through the coordinator (#214)', () => {
  const LONG = 'far too long for it'
  // Two sessions on one folder, with a hub that takes at most ten characters. `hold` keeps the
  // answer to a push back.
  const setUp = async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const held = new Map<string, Note>()
    const state: { seq: number; hold?: Promise<void> } = { seq: 0 }
    const fetch: Fetch = async (_url, init) => {
      if (init.method !== 'POST') return { status: 200, ok: true, text: JSON.stringify({ notes: [...held.values()], cursor: String(state.seq), hub: 'h1' }) }
      const sent = (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes
      const taken = sent.filter(note => note.text.length <= 10)
      for (const note of taken) held.set(note.id, note)
      if (state.hold) await state.hold
      const rejected = sent.filter(note => !taken.includes(note)).map(({ id }) => ({ id, reason: 'too long' }))
      return { status: 200, ok: true, text: JSON.stringify({ notes: taken, hub: 'h1', rejected }) }
    }
    const [io, ioB] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [a, b] = [session(io, { hubUrl: 'http://hub', hubToken: 't' }, fetch), session(ioB, { hubUrl: 'http://hub', hubToken: 't' }, fetch)]
    await a.store.loadAll(io)
    const note = await a.store.create(io, { text: 'short', by: 'you', project: CC })
    await b.store.loadAll(ioB)
    for (const s of [a, b]) {
      await s.sync.start()
      await s.tick()
    }
    const edit = async (text: string) => {
      dir.tick()
      await a.store.change(io, note.id, now => ({ ...now, text }))
    }
    const phone = () => {
      held.set(note.id, { ...note, text: 'phone', updated: new Date(dir.clock + 60_000).toISOString(), origin: 'iphone' })
      state.seq += 1
    }
    const texts = async (store: typeof a.store, view: MemIO) => {
      await store.scan(view)
      return Object.values(view.view)
        .map(({ text }) => text)
        .sort()
    }
    return { a, b, io, ioB, state, edit, phone, texts }
  }

  test('an edit on top of refused text, not yet sent, is kept', async () => {
    const { a, io, edit, phone, texts } = await setUp()
    await edit(LONG)
    a.sync.schedulePush()
    await a.tick()
    expect(a.states.hub.problem).toContain('too long')
    await edit(`${LONG}, more`)
    phone()
    await a.tick()
    expect(await texts(a.store, io)).toEqual([`${LONG}, more`, 'phone'])
  })

  test('text whose answer is still out when another session takes a newer copy in is kept', async () => {
    const { a, b, ioB, state, edit, phone, texts } = await setUp()
    await edit(LONG)
    let answer = () => {}
    state.hold = new Promise(resolve => (answer = resolve))
    a.sync.schedulePush()
    await a.tick(5)
    await b.store.scan(ioB)
    phone()
    await b.tick()
    expect(await texts(b.store, ioB)).toEqual([LONG, 'phone'])
    answer()
    await a.tick()
    expect(await texts(b.store, ioB)).toEqual([LONG, 'phone'])
  })
})

test('mirror edits that could only be written on a later try make no extra note (#214)', async () => {
  const dir = new MemDir()
  dir.put('/mnt/.keep', '')
  const fetch: Fetch = async (_url, init) => {
    const sent = init.method === 'POST' ? (JSON.parse(init.body ?? '{}') as { notes: Note[] }).notes : []
    return { status: 200, ok: true, text: JSON.stringify({ notes: [], cursor: '0', hub: 'h1', rejected: sent.map(({ id }) => ({ id, reason: 'too long' })) }) }
  }
  const io = memIO(dir)
  const { store, sync, tick } = session(io, { hubUrl: 'http://hub', hubToken: 't', mirrorDir: '/mnt/vault' }, fetch)
  await store.loadAll(io)
  const note = await store.create(io, { text: 'far too long', by: 'you', project: CC })
  await sync.start()
  await tick(40)
  const name = dir.names('/mnt/vault').find(file => dir.get(`/mnt/vault/${file}`)?.includes(note.id)) ?? ''
  expect(name).not.toBe('')
  const { move } = io
  let [isFull, failures] = [true, 0]
  io.move = async (from, to) => {
    if (!to.endsWith(`/notes/${note.id}.md`) || !isFull) return move(from, to)
    failures += 1
    return { exitCode: 1, stderr: 'No space left on device' }
  }
  const edit = (from: string, to: string) => {
    dir.clock += 10_000
    dir.put(`/mnt/vault/${name}`, (dir.get(`/mnt/vault/${name}`) ?? '').replace(from, to))
  }
  edit('far too long', 'far too long, edited')
  await tick(40)
  // Edited again while the first edit still waits to be written here.
  edit('edited', 'edited twice')
  await tick(40)
  expect(failures).toBeGreaterThan(1)
  isFull = false
  await tick(40)
  await store.scan(io)
  expect(Object.values(io.view).map(({ text }) => text.trim())).toEqual(['far too long, edited twice'])
})
