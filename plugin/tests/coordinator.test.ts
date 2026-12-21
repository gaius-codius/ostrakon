// The session's sync with no engine (#210): the coordinator over an in-memory folder, a fake hub
// and a timer queue, as a process outside Claude Code would run it.

import { describe, expect, test } from 'claude-code/testing'

import type { Note, SyncState } from '../types'
import { createStore } from '../src/store'
import { PUSH_DEBOUNCE_MS, createSyncCoordinator, resolvePath } from '../src/sync/coordinator'
import type { SyncHost, SyncName, SyncOptions } from '../src/sync/coordinator'
import type { Fetch } from '../src/sync/hub'
import { MemDir, memIO } from './memdir'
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
