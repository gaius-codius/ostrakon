import { describe, expect, test } from 'claude-code/testing'

import type { Note } from '../types'
import { parseNote, serializeNote } from '../src/frontmatter'
import { winner } from '../src/merge'
import { createStore } from '../src/store'
import type { Store } from '../src/store'
import { PUSH_BATCH, SyncRefused, createSync, fingerprint } from '../src/sync/core'
import type { Sync, SyncAdapter, SyncIO, SyncStatus } from '../src/sync/core'
import { hubAdapter } from '../src/sync/hub'
import { MemDir, memIO } from './memdir'
import type { MemIO } from './memdir'

const DIR = '/data/ostrakon/notes'
const CC = { key: 'github.com/example/cc', name: 'cc', path: '/home/user/work/cc' }

// The hub's rules in memory (server/hub.ts keeps them in SQLite): merge per note, a new seq only
// when the stored copy changes.
class FakeHub {
  notes = new Map<string, { note: Note; seq: number }>()
  seq = 0
  down = false
  token = 'right'
  pushes = 0
  waits: number[] = []
  id = 'run-1'
  hold: Promise<void> | undefined
  refuse = '' // set: every push is refused with this reason (the pulls still work)
  maxText = Infinity // a note with longer text is refused on its own, as server/hub.ts does
  sent: string[] = [] // every note id pushed, in order

  // A restart (the id changes) that may also lose everything (a wiped or restored database).
  restart(isWiped: boolean) {
    this.id = `run-${Math.random()}`
    if (isWiped) this.notes.clear()
  }

  adapter(token = 'right'): SyncAdapter {
    const check = () => {
      if (this.down) throw new Error('connect ECONNREFUSED')
      if (token !== this.token) throw new SyncRefused('hub refused the token')
    }
    return {
      name: 'hub',
      pull: async (cursor, waitS) => {
        this.waits.push(waitS)
        check()
        const after = Number(cursor ?? 0)
        const rows = [...this.notes.values()].filter(row => row.seq > after).sort((a, b) => a.seq - b.seq)
        return { notes: rows.map(row => row.note), cursor: String(this.seq), hub: this.id }
      },
      push: async notes => {
        check()
        this.pushes += 1
        if (this.refuse !== '') throw new SyncRefused(this.refuse)
        if (notes.length > 500) throw new SyncRefused('hub refused: at most 500')
        const id = this.id
        this.sent.push(...notes.map(note => note.id))
        const tooLong = notes.filter(note => note.text.length > this.maxText)
        const answer = {
          notes: notes.filter(note => !tooLong.includes(note)).map(note => this.put(note)),
          hub: id,
          rejected: tooLong.map(note => ({ id: note.id, reason: 'too long: a note holds at most 64 KB' })),
        }
        // A slow answer: the test lets it go, by which time the hub may have restarted.
        if (this.hold) await this.hold
        return answer
      },
    }
  }

  put(note: Note) {
    const stored = this.notes.get(note.id)?.note
    const best = stored ? winner(stored, note) : note
    if (!stored || serializeNote(best) !== serializeNote(stored)) this.notes.set(best.id, { note: best, seq: ++this.seq })
    return best
  }
}

// The machine's sync cache file, shared by its sessions; `turn` stands for its lock (register.tsx
// takes the store's): resolves when the session saving it now is done.
type Cache = { text?: string; turn?: Promise<void> }

// `keepers`: the syncs whose refused revisions a newer copy mustn't replace unkept (register.tsx
// asks every sync of the session).
type Machine = { dir: MemDir; io: MemIO; store: Store; statuses: SyncStatus[]; cache: Cache; sync: SyncIO; keepers: Sync[] }

const machine = (host: string, dir = new MemDir(), cache: Cache = {}): Machine => {
  const io = memIO(dir, { host })
  const store = createStore()
  const statuses: SyncStatus[] = []
  const keepers: Sync[] = []
  const sync: SyncIO = {
    local: async () => io.view,
    current: async () => {
      await store.scan(io)
      return io.view
    },
    absorb: async (incoming, isNext) => {
      // Optional, so these tests run (and fail on what they check) against a core without them.
      await Promise.all(keepers.map(keeper => keeper.ready?.(sync, incoming)))
      return store.absorb(io, incoming, async (local, note) => {
        if (isNext?.(local, note)) return false
        for (const keeper of keepers) if (await keeper.mayLose?.(sync, local)) return true
        return false
      })
    },
    free: ids => store.free(io, ids),
    now: () => io.now(),
    sleep: io.sleep,
    load: async () => cache.text,
    save: async text => {
      cache.text = text
    },
    exclusive: async work => {
      const before = cache.turn
      let done = () => {}
      cache.turn = new Promise<void>(resolve => (done = resolve))
      await before
      try {
        return await work(async () => true)
      } finally {
        done()
      }
    },
    status: async status => {
      statuses.push(status)
    },
    warn: text => {
      dir.warnings.push(text)
    },
  }
  return { dir, io, store, statuses, cache, sync, keepers }
}

// Lets a loop's unawaited round run to its end.
const settle = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

const last = (m: Machine) => m.statuses[m.statuses.length - 1]

describe('sync', () => {
  test('a note made on one machine reaches another through the hub, as the same revision', async () => {
    const hub = new FakeHub()
    const [office, mac] = [machine('office'), machine('mac')]
    await office.store.loadAll(office.io)
    await mac.store.loadAll(mac.io)
    const made = await office.store.create(office.io, { text: 'check the flaky test', by: 'you', project: CC })
    const [one, two] = [createSync(hub.adapter()), createSync(hub.adapter())]
    await one.pull(office.sync)
    expect(hub.notes.get(made.id)?.note).toEqual(made)

    await two.pull(mac.sync)
    const copy = parseNote(mac.dir.get(`${DIR}/${made.id}.md`) ?? '')
    expect(copy).toEqual(made)
    expect(copy.origin).toBe('office')
    expect(mac.io.view[made.id]?.text).toBe('check the flaky test')
  })

  test('the later revision wins on both sides; the older side never sends its copy back over it', async () => {
    const hub = new FakeHub()
    const [office, mac] = [machine('office'), machine('mac')]
    await office.store.loadAll(office.io)
    await mac.store.loadAll(mac.io)
    const made = await office.store.create(office.io, { text: 'draft', by: 'you', project: CC })
    const [one, two] = [createSync(hub.adapter()), createSync(hub.adapter())]
    await one.pull(office.sync)
    await two.pull(mac.sync)

    mac.dir.tick()
    await mac.store.change(mac.io, made.id, note => ({ ...note, text: 'edited on the mac' }))
    await two.push(mac.sync)
    await one.pull(office.sync)
    expect(office.io.view[made.id]?.text).toBe('edited on the mac')
    // The office now holds what the hub has: nothing queued, nothing sent back.
    const pushes = hub.pushes
    await one.push(office.sync)
    expect(hub.pushes).toBe(pushes)
    expect(last(office)?.queued).toBe(0)
  })

  test('a local change newer than the hub copy survives a pull and is pushed', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const made = await office.store.create(office.io, { text: 'v1', by: 'you', project: CC })
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    office.dir.tick()
    const archived = await office.store.change(office.io, made.id, note => ({ ...note, status: 'archived' }))
    await sync.pull(office.sync)
    expect(office.io.view[made.id]?.status).toBe('archived')
    await sync.push(office.sync)
    expect(hub.notes.get(made.id)?.note).toEqual(archived)
  })

  test('offline: changes queue with a count, and go out when the hub is back', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    hub.down = true
    await office.store.create(office.io, { text: 'one', by: 'you', project: CC })
    await office.store.create(office.io, { text: 'two', by: 'you', project: null })
    await sync.push(office.sync)
    expect(last(office)).toEqual({ isOnline: false, queued: 2, problem: 'offline' })
    await expect(sync.pull(office.sync)).rejects.toThrow()

    hub.down = false
    hub.waits = []
    await sync.pull(office.sync)
    // Back from offline, the first look doesn't wait for news: the queue goes out at once.
    expect(hub.waits).toEqual([0])
    expect(hub.notes.size).toBe(2)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a refused token says so, and nothing is lost', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    await office.store.create(office.io, { text: 'kept', by: 'you', project: CC })
    const sync = createSync(hub.adapter('wrong'))
    await expect(sync.pull(office.sync)).rejects.toThrow('hub refused the token')
    let rounds = 0
    const timers: (() => void)[] = []
    sync.run(
      office.sync,
      (_, fn) => timers.push(fn),
      () => rounds++ < 1,
    )
    await settle()
    expect(last(office)?.problem).toBe('hub refused the token')
    expect(last(office)?.queued).toBe(1)
    expect(Object.values(office.io.view).map(note => note.text)).toEqual(['kept'])
  })

  test("a note whose local file can't be read is never replaced by the hub's copy", async () => {
    const hub = new FakeHub()
    const [office, mac] = [machine('office'), machine('mac')]
    await office.store.loadAll(office.io)
    const made = await office.store.create(office.io, { text: 'from the office', by: 'you', project: CC })
    await createSync(hub.adapter()).pull(office.sync)
    mac.dir.put(`${DIR}/${made.id}.md`, '---\nid: broken\n')
    await mac.store.loadAll(mac.io)
    await createSync(hub.adapter()).pull(mac.sync)
    expect(mac.dir.get(`${DIR}/${made.id}.md`)).toBe('---\nid: broken\n')
    expect(mac.dir.warnings.some(text => text.includes("can't be read"))).toBe(true)
  })

  test('what the hub holds is remembered between sessions: offline at start, only real changes count as queued', async () => {
    const hub = new FakeHub()
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const first = machine('office', dir, cache)
    await first.store.loadAll(first.io)
    await first.store.create(first.io, { text: 'synced', by: 'you', project: CC })
    await first.store.create(first.io, { text: 'synced too', by: 'you', project: CC })
    await createSync(hub.adapter()).pull(first.sync)

    const second = machine('office', dir, cache)
    await second.store.loadAll(second.io)
    await second.store.create(second.io, { text: 'new while offline', by: 'you', project: null })
    hub.down = true
    const sync = createSync(hub.adapter())
    sync.run(
      second.sync,
      () => {},
      () => true,
    )
    await settle()
    expect(last(second)).toEqual({ isOnline: false, queued: 1, problem: 'offline' })
  })

  test('a phone note (by phone, origin iphone) lands as a file like any other', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const stamp = '2026-10-10T08:00:00.000Z'
    const phone: Note = {
      id: '01JA7K2M3Q9X4ZB6C8D0EFGH0P',
      status: 'open',
      by: 'phone',
      created: stamp,
      updated: stamp,
      origin: 'iphone',
      project: null,
      context: {},
      sentAt: null,
      deleted: false,
      text: 'buy the long USB-C cable',
      extra: [],
    }
    hub.put(phone)
    await createSync(hub.adapter()).pull(office.sync)
    expect(office.io.view[phone.id]).toEqual(phone)
    expect(fingerprint(office.io.view[phone.id] as Note)).toBe(fingerprint(phone))
  })

  test('a hub that restarted with an empty database gets back every note this machine had sent it', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const made = await office.store.create(office.io, { text: 'sent once', by: 'you', project: CC })
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    expect(hub.notes.has(made.id)).toBe(true)

    hub.restart(true)
    await sync.pull(office.sync)
    expect(hub.notes.get(made.id)?.note).toEqual(made)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a new session against a wiped hub sends everything again, whatever the cache said', async () => {
    const hub = new FakeHub()
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const first = machine('office', dir, cache)
    await first.store.loadAll(first.io)
    await first.store.create(first.io, { text: 'one', by: 'you', project: CC })
    await createSync(hub.adapter()).pull(first.sync)
    hub.restart(true)
    const second = machine('office', dir, cache)
    await second.store.loadAll(second.io)
    await createSync(hub.adapter()).pull(second.sync)
    expect(hub.notes.size).toBe(1)
  })

  test('more notes than one request takes go out in batches', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    for (let i = 0; i < 450; i++) await office.store.create(office.io, { text: `n${i}`, by: 'you', project: null })
    await createSync(hub.adapter()).pull(office.sync)
    expect(hub.notes.size).toBe(450)
    expect(hub.pushes).toBe(Math.ceil(450 / PUSH_BATCH))
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('pushes the hub keeps refusing back off on their own; pulls keep long-polling', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    await office.store.create(office.io, { text: 'refused', by: 'you', project: null })
    hub.refuse = 'hub refused: too large'
    const timers: { ms: number; fn: () => void }[] = []
    const sync = createSync(hub.adapter())
    let rounds = 0
    sync.run(
      office.sync,
      (ms, fn) => timers.push({ ms, fn }),
      () => rounds++ < 6,
    )
    for (let i = 0; i < 6; i++) {
      await settle()
      const next = timers.shift()
      next?.fn()
    }
    await settle()
    // The first pull is full (no wait); every later one long-polls, refused pushes or not.
    expect(hub.waits.slice(1).every(wait => wait === 25)).toBe(true)
    expect(hub.pushes).toBeLessThanOrEqual(4)
    expect(last(office)).toEqual({ isOnline: false, queued: 1, problem: 'hub refused: too large' })
  })

  test("a pulled note that couldn't be written here is tried again on the next pull", async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const stamp = '2026-10-10T08:00:00.000Z'
    const phone: Note = {
      id: '01JA7K2M3Q9X4ZB6C8D0EFGH0Q',
      status: 'open',
      by: 'phone',
      created: stamp,
      updated: stamp,
      origin: 'iphone',
      project: null,
      context: {},
      sentAt: null,
      deleted: false,
      text: 'retry me',
      extra: [],
    }
    hub.put(phone)
    const sync = createSync(hub.adapter())
    office.dir.failWrites = true
    await sync.pull(office.sync)
    expect(office.io.view[phone.id]).toBeUndefined()
    office.dir.failWrites = false
    await sync.pull(office.sync)
    expect(office.io.view[phone.id]).toEqual(phone)
  })

  test("a push answered by the hub's previous run never counts as held by the new one", async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const made = await office.store.create(office.io, { text: 'in flight', by: 'you', project: null })
    let release = () => {}
    hub.hold = new Promise<void>(resolve => (release = resolve))
    const before = hub.pushes
    const pushing = sync.push(office.sync)
    for (let i = 0; i < 20 && hub.pushes === before; i++) await settle()
    expect(hub.notes.has(made.id)).toBe(true)
    // The hub restarts on an empty database while the answer is on its way, and the session has
    // already pulled from the new run when the old answer finally lands.
    hub.restart(true)
    hub.hold = undefined
    await sync.pull(office.sync)
    release()
    await pushing
    await sync.pull(office.sync)
    expect(hub.notes.get(made.id)?.note).toEqual(made)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a waiting unwritten revision is only replaced by one that beats it', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const base = {
      id: '01JA7K2M3Q9X4ZB6C8D0EFGH0R',
      status: 'open',
      by: 'phone',
      created: '2026-10-10T08:00:00.000Z',
      origin: 'iphone',
      project: null,
      context: {},
      sentAt: null,
      deleted: false,
      extra: [],
    } as const
    const newer: Note = { ...base, extra: [], updated: '2026-10-10T09:00:00.000Z', text: 'newer' }
    const older: Note = { ...base, extra: [], updated: '2026-10-10T08:00:00.000Z', text: 'older' }
    let failing = true
    const absorbed: string[] = []
    const io: SyncIO = {
      ...office.sync,
      absorb: async notes => {
        absorbed.push(...notes.map(note => note.text))
        return failing ? { failed: notes.map(note => note.id) } : office.store.absorb(office.io, notes)
      },
    }
    hub.put(newer)
    const sync = createSync(hub.adapter())
    await sync.pull(io)
    // An old copy turns up afterwards (a late answer): the newer one stays queued for writing.
    hub.notes.set(base.id, { note: older, seq: ++hub.seq })
    failing = false
    await sync.pull(io)
    expect(office.io.view[base.id]?.text).toBe('newer')
  })

  test('an old push error clears once nothing is left to send', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const made = await office.store.create(office.io, { text: 'x', by: 'you', project: null })
    hub.refuse = 'refused'
    await sync.push(office.sync)
    expect(last(office)?.problem).toBe('refused')
    // The same revision reaches the hub another way (another session's push).
    hub.put(made)
    await sync.pull(office.sync)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test("a full pull's snapshot replaces the cache instead of merging old entries back", async () => {
    const hub = new FakeHub()
    const cache: { text?: string } = { text: JSON.stringify({ hub: 'run-1', known: { '01JA7K2M3Q9X4ZB6C8D0EFGH0S': 'stale' } }) }
    const office = machine('office', new MemDir(), cache)
    await office.store.loadAll(office.io)
    await createSync(hub.adapter()).pull(office.sync)
    expect(JSON.parse(cache.text ?? '{}').known).toEqual({})
  })

  test("a push taking notes in at the same time as a pull doesn't drop the pull's unwritten note", async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    let calls = 0
    let blockAt = -1
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    let failing = false
    const io: SyncIO = {
      ...office.sync,
      local: async () => {
        if (++calls === blockAt) await gate
        return office.io.view
      },
      absorb: async notes => (failing ? { failed: notes.map(note => note.id) } : office.store.absorb(office.io, notes)),
    }
    const sync = createSync(hub.adapter())
    await sync.pull(io)
    await office.store.create(office.io, { text: 'mine', by: 'you', project: null })
    // The push reads the local view once for its queue, then pauses inside taking the answer in.
    blockAt = calls + 2
    const pushing = sync.push(io)
    for (let i = 0; i < 20 && calls < blockAt; i++) await settle()
    const stamp = '2026-10-10T08:00:00.000Z'
    const phone: Note = {
      id: '01JA7K2M3Q9X4ZB6C8D0EFGH0T',
      status: 'open',
      by: 'phone',
      created: stamp,
      updated: stamp,
      origin: 'iphone',
      project: null,
      context: {},
      sentAt: null,
      deleted: false,
      text: 'from the phone',
      extra: [],
    }
    hub.put(phone)
    failing = true
    await sync.pull(io)
    release()
    await pushing
    failing = false
    await sync.pull(io)
    expect(office.io.view[phone.id]?.text).toBe('from the phone')
  })

  test("a note the hub refuses stays queued with the hub's reason, and the rest of its batch goes", async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const long = await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    const short = await office.store.create(office.io, { text: 'short', by: 'you', project: CC })
    await sync.push(office.sync)
    expect(hub.notes.has(short.id)).toBe(true)
    expect(hub.notes.has(long.id)).toBe(false)
    // The hub still answers: the rest syncs, so it isn't offline.
    expect(last(office)).toEqual({ isOnline: true, queued: 1, problem: 'hub refused: too long: a note holds at most 64 KB' })
    expect(office.io.view[long.id]?.text).toBe('far too long for this hub')
  })

  test('a refused note is not sent again while it is unchanged', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const long = await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(office.sync)
    expect(hub.sent).toEqual([long.id])
    await sync.push(office.sync)
    await sync.pull(office.sync)
    // Another note's push leaves it behind too.
    const other = await office.store.create(office.io, { text: 'other', by: 'you', project: CC })
    await sync.push(office.sync)
    expect(hub.sent).toEqual([long.id, other.id])
    expect(last(office)?.queued).toBe(1)
    expect(last(office)?.problem).toBe('hub refused: too long: a note holds at most 64 KB')
  })

  test('a refused note goes again once it changes, and the reason goes once the hub takes it', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const long = await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(office.sync)
    office.dir.tick()
    await office.store.change(office.io, long.id, note => ({ ...note, text: 'still too long here' }))
    await sync.push(office.sync)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(last(office)?.problem).toBe('hub refused: too long: a note holds at most 64 KB')

    office.dir.tick()
    const trimmed = await office.store.change(office.io, long.id, note => ({ ...note, text: 'trimmed' }))
    await sync.push(office.sync)
    expect(hub.notes.get(long.id)?.note).toEqual(trimmed)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test("a refused note goes again when the hub's copy of it changes", async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    const made = await office.store.create(office.io, { text: 'held', by: 'you', project: CC })
    await sync.pull(office.sync)
    hub.maxText = 1
    office.dir.tick()
    await office.store.change(office.io, made.id, note => ({ ...note, status: 'archived' }))
    await sync.push(office.sync)
    expect(hub.sent).toEqual([made.id, made.id])
    // Elsewhere, an older edit reaches the hub; this machine's archive still wins, and goes again.
    const stored = hub.notes.get(made.id)?.note as Note
    hub.notes.set(made.id, { note: { ...stored, context: { branch: 'elsewhere' } }, seq: ++hub.seq })
    hub.maxText = Infinity
    await sync.pull(office.sync)
    expect(hub.sent).toEqual([made.id, made.id, made.id])
    expect(hub.notes.get(made.id)?.note.status).toBe('archived')
    expect(last(office)?.problem).toBe('')
  })

  test("a refusal answered after a pull brought the hub's copy doesn't hold the note back", async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    const made = await office.store.create(office.io, { text: 'short', by: 'you', project: CC })
    await sync.pull(office.sync)
    hub.maxText = 10
    office.dir.tick()
    await office.store.change(office.io, made.id, note => ({ ...note, text: 'grown far too long here' }))
    let release = () => {}
    hub.hold = new Promise<void>(resolve => {
      release = resolve
    })
    const pushing = sync.push(office.sync)
    await settle()
    // Meanwhile an older edit from elsewhere reaches the hub, and this machine pulls it.
    const stored = hub.notes.get(made.id)?.note as Note
    hub.notes.set(made.id, { note: { ...stored, context: { branch: 'elsewhere' } }, seq: ++hub.seq })
    await sync.pull(office.sync)
    hub.hold = undefined
    release()
    await pushing
    expect(hub.sent).toEqual([made.id, made.id, made.id])
  })

  test('a hub that restarts is asked again for what its last run refused', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const long = await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(office.sync)
    // Upgraded with a higher cap: the new run never held the note, so no pull brings it.
    hub.maxText = Infinity
    hub.restart(false)
    await sync.pull(office.sync)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(hub.notes.has(long.id)).toBe(true)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test("a refusal is kept when taking the rest of the hub's answer in fails", async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    const long = await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    const short = await office.store.create(office.io, { text: 'short', by: 'you', project: CC })
    const absorb = office.sync.absorb
    office.sync.absorb = async () => {
      throw new Error('disk full')
    }
    // The hub's copy of the short note differs (it ran its own merge), so it is written here.
    const put = hub.put.bind(hub)
    hub.put = note => ({ ...put(note), context: { branch: 'hub' } })
    await sync.push(office.sync).catch(() => undefined)
    office.sync.absorb = absorb
    hub.put = put
    await sync.push(office.sync)
    expect(hub.sent.filter(id => id === long.id)).toHaveLength(1)
    expect(hub.notes.has(short.id)).toBe(true)
  })

  test('an old push error goes once only refused notes are left, though they stay queued', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const office = machine('office')
    await office.store.loadAll(office.io)
    const sync = createSync(hub.adapter())
    await sync.pull(office.sync)
    await office.store.create(office.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(office.sync)
    hub.refuse = 'hub refused: busy'
    const short = await office.store.create(office.io, { text: 'short', by: 'you', project: CC })
    await sync.push(office.sync)
    expect(last(office)?.problem).toBe('hub refused: busy')
    // Another session delivers the same revision; this one learns of it from a pull.
    hub.put(office.io.view[short.id] as Note)
    await sync.pull(office.sync)
    expect(last(office)).toEqual({ isOnline: true, queued: 1, problem: 'hub refused: too long: a note holds at most 64 KB' })
  })

  test('a retry armed before the queue emptied is called off, and a later failure arms a fresh one', async () => {
    const hub = new FakeHub()
    const office = machine('office')
    await office.store.loadAll(office.io)
    const timers: { ms: number; fn: () => void }[] = []
    const sync = createSync(hub.adapter())
    sync.run(
      office.sync,
      (ms, fn) => timers.push({ ms, fn }),
      () => false,
    )
    await settle()
    await sync.pull(office.sync)
    const made = await office.store.create(office.io, { text: 'x', by: 'you', project: null })
    hub.refuse = 'refused'
    await sync.push(office.sync)
    expect(timers).toHaveLength(1)
    hub.put(made)
    await sync.pull(office.sync)
    // The old retry does nothing now.
    const pushes = hub.pushes
    timers.shift()?.fn()
    await settle()
    expect(hub.pushes).toBe(pushes)
    await office.store.create(office.io, { text: 'y', by: 'you', project: null })
    await sync.push(office.sync)
    expect(timers).toHaveLength(1)
  })
})

// A machine with its own hub sync, pulled once.
const synced = async (hub: FakeHub, host = 'office', dir = new MemDir(), cache: Cache = {}) => {
  const m = machine(host, dir, cache)
  await m.store.loadAll(m.io)
  const sync = createSync(hub.adapter())
  m.keepers.push(sync)
  await sync.pull(m.sync)
  return { m, sync }
}

// The phone's later edit of the hub's copy of a note: newer than anything on the machines.
const phoneEdit = (hub: FakeHub, id: string, text: string, at: number) => {
  const stored = hub.notes.get(id)?.note as Note
  const edited: Note = { ...stored, text, updated: new Date(at).toISOString(), origin: 'iphone' }
  hub.notes.set(id, { note: edited, seq: ++hub.seq })
  return edited
}

describe('refusals across sessions (#189)', () => {
  test('a refused note that is unchanged is not sent again by the next session, nor after a reload', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const { m: first, sync } = await synced(hub, 'office', dir, cache)
    const long = await first.store.create(first.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(first.sync)
    expect(hub.sent).toEqual([long.id])
    // A new session (or the mod reloaded): its first pull is a full one, then it pushes.
    for (const _ of [1, 2]) {
      const { m: next } = await synced(hub, 'office', dir, cache)
      expect(last(next)).toEqual({ isOnline: true, queued: 1, problem: 'hub refused: too long: a note holds at most 64 KB' })
    }
    expect(hub.sent).toEqual([long.id])
  })

  test("a refused note the hub already holds an older copy of isn't sent again either", async () => {
    const hub = new FakeHub()
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const { m: first, sync } = await synced(hub, 'office', dir, cache)
    const made = await first.store.create(first.io, { text: 'short', by: 'you', project: CC })
    await sync.push(first.sync)
    hub.maxText = 10
    first.dir.tick()
    await first.store.change(first.io, made.id, note => ({ ...note, text: 'grown far too long here' }))
    await sync.push(first.sync)
    expect(hub.sent).toEqual([made.id, made.id])
    await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([made.id, made.id])
  })

  test('another hub (its id changed) is sent what the old one refused', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const { m: first, sync } = await synced(hub, 'office', dir, cache)
    const long = await first.store.create(first.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(first.sync)
    hub.maxText = Infinity
    hub.restart(false)
    const { m: next } = await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(hub.notes.has(long.id)).toBe(true)
    expect(last(next)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a refused note that changed between sessions is sent again', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const { m: first, sync } = await synced(hub, 'office', dir, cache)
    const long = await first.store.create(first.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await sync.push(first.sync)
    first.dir.tick()
    await first.store.change(first.io, long.id, note => ({ ...note, text: 'trimmed' }))
    const { m: next } = await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(hub.notes.get(long.id)?.note.text).toBe('trimmed')
    expect(last(next)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a refusal another session saw is honoured by this one once it saves', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const a = await synced(hub, 'office', dir, cache)
    const b = await synced(hub, 'office', dir, cache)
    const long = await a.m.store.create(a.m.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    await b.m.store.scan(b.m.io)
    // b's pull saves, taking in what a saw refused, before its push.
    await b.sync.pull(b.m.sync)
    await b.sync.push(b.m.sync)
    expect(hub.sent).toEqual([long.id])
  })
})

// The office grows a note past the hub's cap; the phone then edits the hub's older copy.
const refusedThenEdited = async (dir = new MemDir(), cache: Cache = {}, hub = new FakeHub()) => {
  const { m, sync } = await synced(hub, 'office', dir, cache)
  const made = await m.store.create(m.io, { text: 'short', by: 'you', project: CC })
  await sync.push(m.sync)
  hub.maxText = 10
  m.dir.tick()
  await m.store.change(m.io, made.id, note => ({ ...note, text: 'grown far too long here' }))
  await sync.push(m.sync)
  const phone = phoneEdit(hub, made.id, 'short, fixed', m.dir.clock + 60_000)
  return { hub, m, sync, made, phone }
}

describe('a refused edit replaced by a newer copy (#190)', () => {
  test('the refused text is kept as a new open note, and the footer count says so', async () => {
    const { m, sync, made, phone } = await refusedThenEdited()
    await sync.pull(m.sync)
    expect(m.io.view[made.id]).toEqual(phone)
    const kept = Object.values(m.io.view).filter(note => note.id !== made.id)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ text: 'grown far too long here', status: 'open', by: 'you', project: CC, deleted: false })
    expect(last(m)).toMatchObject({ queued: 1, kept: 1 })
    // The kept note is new to the hub, and as long: once sent, refused too, and still said as kept.
    await sync.push(m.sync)
    expect(last(m)).toMatchObject({ queued: 1, kept: 1, problem: 'hub refused: too long: a note holds at most 64 KB' })
  })

  test('two sessions taking the same newer copy in keep the refused text once', async () => {
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const { hub, m, sync, made } = await refusedThenEdited(dir, cache)
    const other = await synced(hub, 'office', dir, cache)
    await Promise.all([sync.pull(m.sync), other.sync.pull(other.m.sync)])
    await m.store.scan(m.io)
    expect(Object.values(m.io.view).filter(note => note.text === 'grown far too long here')).toHaveLength(1)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
  })

  test('a newer copy brought by another sync (the mirror) keeps it too', async () => {
    const { hub, m, made } = await refusedThenEdited()
    // A second adapter (standing in for the mirror) that brings the phone's copy.
    const mirror = new FakeHub()
    mirror.notes.set(made.id, { note: hub.notes.get(made.id)?.note as Note, seq: ++mirror.seq })
    const other = createSync(mirror.adapter())
    m.keepers.push(other)
    await other.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
    expect(Object.values(m.io.view).some(note => note.id !== made.id && note.text === 'grown far too long here')).toBe(true)
  })

  test("if the kept note can't be written, the refused text isn't replaced; the next pull tries again", async () => {
    const { m, sync, made } = await refusedThenEdited()
    const move = m.io.move
    // Every new note file fails to land; the note's own file would be fine.
    m.io.move = async (from, to) => (to.endsWith('.md') && !to.endsWith(`/${made.id}.md`) ? { exitCode: 1, stdout: '', stderr: 'disk full' } : move(from, to))
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('grown far too long here')
    m.io.move = move
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
    expect(Object.values(m.io.view).filter(note => note.text === 'grown far too long here')).toHaveLength(1)
  })

  test('the footer stops saying so once the kept note is edited', async () => {
    const { m, sync, made } = await refusedThenEdited()
    await sync.pull(m.sync)
    const kept = Object.values(m.io.view).find(note => note.id !== made.id) as Note
    m.dir.tick()
    await m.store.change(m.io, kept.id, note => ({ ...note, text: 'trimmed' }))
    await sync.push(m.sync)
    expect(last(m)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('a refused revision the hub took later is not kept when a newer copy replaces it', async () => {
    const { hub, m, sync, made } = await refusedThenEdited()
    // The hub restarts with a raised cap and takes the refused revision; then the phone edits it.
    hub.maxText = Infinity
    hub.restart(false)
    hub.notes.delete(made.id)
    await sync.pull(m.sync)
    expect(hub.notes.get(made.id)?.note.text).toBe('grown far too long here')
    phoneEdit(hub, made.id, 'short, fixed', m.dir.clock + 120_000)
    await sync.pull(m.sync)
    expect(Object.values(m.io.view).map(note => note.text)).toEqual(['short, fixed'])
    expect(last(m)?.kept).toBeUndefined()
    expect(JSON.parse(m.cache.text ?? '{}').refused).toEqual({})
  })

  test("if the note's own file can't be replaced once, the retry keeps the refused text only once", async () => {
    const { m, sync, made } = await refusedThenEdited()
    const move = m.io.move
    let failing = true
    m.io.move = async (from, to) => (failing && to.endsWith(`/${made.id}.md`) ? { exitCode: 1, stdout: '', stderr: 'disk full' } : move(from, to))
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('grown far too long here')
    failing = false
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
    expect(Object.values(m.io.view).filter(note => note.text === 'grown far too long here')).toHaveLength(1)
  })

  test('two machines keeping the same refused revision make the same note', async () => {
    const { m, made, phone } = await refusedThenEdited()
    const refused = m.io.view[made.id] as Note
    const keptOn = async (host: string) => {
      const other = machine(host)
      await other.store.loadAll(other.io)
      await other.store.absorb(other.io, [refused])
      const { kept } = await other.store.absorb(other.io, [phone], async () => true)
      return kept
    }
    const [laptop, desk] = [await keptOn('laptop'), await keptOn('desk')]
    expect(laptop).toHaveLength(1)
    expect(serializeNote(laptop[0] as Note)).toBe(serializeNote(desk[0] as Note))
    expect(laptop[0]).toMatchObject({ text: 'grown far too long here', status: 'open' })
  })

  test('a session that loaded before another saw the refusal still keeps the refused text', async () => {
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const hub = new FakeHub()
    // B starts first, with nothing refused yet.
    const b = await synced(hub, 'office', dir, cache)
    const { m, made } = await refusedThenEdited(dir, cache, hub)
    await b.m.store.scan(b.m.io)
    // B takes the phone's copy in before A does.
    await b.sync.pull(b.m.sync)
    await m.store.scan(m.io)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
    expect(Object.values(m.io.view).filter(note => note.text === 'grown far too long here')).toHaveLength(1)
  })

  test('a newer copy pulled while the push it beats is out waits for the answer, and keeps the text if refused', async () => {
    const hub = new FakeHub()
    const { m, sync } = await synced(hub)
    const made = await m.store.create(m.io, { text: 'short', by: 'you', project: CC })
    await sync.push(m.sync)
    hub.maxText = 10
    m.dir.tick()
    await m.store.change(m.io, made.id, note => ({ ...note, text: 'grown far too long here' }))
    let release = () => {}
    hub.hold = new Promise<void>(resolve => {
      release = resolve
    })
    const pushing = sync.push(m.sync)
    await settle()
    phoneEdit(hub, made.id, 'short, fixed', m.dir.clock + 60_000)
    await sync.pull(m.sync)
    // Not replaced while the answer is out.
    expect(m.io.view[made.id]?.text).toBe('grown far too long here')
    hub.hold = undefined
    release()
    await pushing
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('short, fixed')
    expect(Object.values(m.io.view).filter(note => note.text === 'grown far too long here')).toHaveLength(1)
  })

  test('a malformed entry in the cache is left out instead of stopping sync', async () => {
    const hub = new FakeHub()
    const office = machine('office', new MemDir(), { text: JSON.stringify({ hub: 'run-1', refused: { X: null, Y: { fingerprint: 3 } }, kept: { Z: 5 } }) })
    await office.store.loadAll(office.io)
    const made = await office.store.create(office.io, { text: 'x', by: 'you', project: null })
    const sync = createSync(hub.adapter())
    office.keepers.push(sync)
    await sync.pull(office.sync)
    expect(hub.notes.has(made.id)).toBe(true)
    expect(last(office)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })

  test('an idle session never puts back an older refusal over a newer one', async () => {
    const dir = new MemDir()
    const cache: { text?: string } = {}
    const hub = new FakeHub()
    hub.maxText = 10
    const a = await synced(hub, 'office', dir, cache)
    const b = await synced(hub, 'office', dir, cache)
    const long = await a.m.store.create(a.m.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    await b.m.store.scan(b.m.io)
    await b.sync.pull(b.m.sync)
    a.m.dir.tick()
    await a.m.store.change(a.m.io, long.id, note => ({ ...note, text: 'still far too long here' }))
    await a.sync.push(a.m.sync)
    await b.m.store.scan(b.m.io)
    // B's empty round saves what it holds: A's newer refusal stays.
    await b.sync.pull(b.m.sync)
    const fresh = await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(last(fresh.m)?.queued).toBe(1)
  })

  test('a newer copy of a note the hub took is written as usual, with nothing kept', async () => {
    const hub = new FakeHub()
    const { m, sync } = await synced(hub)
    const made = await m.store.create(m.io, { text: 'held', by: 'you', project: CC })
    await sync.push(m.sync)
    phoneEdit(hub, made.id, 'held, fixed', m.dir.clock + 60_000)
    await sync.pull(m.sync)
    expect(Object.values(m.io.view).map(note => note.text)).toEqual(['held, fixed'])
    expect(last(m)).toEqual({ isOnline: true, queued: 0, problem: '' })
  })
})

describe('hub adapter', () => {
  test("a refusal's reason comes as one short line, and one without a note id is left out", async () => {
    const rejected = [{ id: 'A', reason: `too long\n\u001b[31mred\u0007 ${'x'.repeat(100)}` }, { id: 'B' }, { reason: 'no id' }, null]
    const fetch = async () => ({ status: 200, ok: true, text: JSON.stringify({ notes: [], rejected }) })
    const answer = await hubAdapter(fetch, 'https://hub.test', 'secret').push([])
    expect(answer.rejected).toEqual([
      { id: 'A', reason: `too long [31mred ${'x'.repeat(63)}` },
      { id: 'B', reason: 'no reason given' },
    ])
  })
})

describe('two sessions saving the sync cache at once (#206)', () => {
  // Holds a session's next cache write, after it has read the cache, until the test lets it go.
  const holdSave = (m: Machine) => {
    let release = () => {}
    let reached = () => {}
    const isWaiting = new Promise<void>(resolve => (reached = resolve))
    const gate = new Promise<void>(resolve => (release = resolve))
    const save = m.sync.save
    m.sync.save = async (text, isHeld) => {
      m.sync.save = save
      reached()
      await gate
      await save(text, isHeld)
    }
    return { isWaiting, release }
  }

  // Lets the other session run as far as it can: to its end, or until it waits for the cache (the
  // fakes answer at once, so a session not waiting is done well within these rounds).
  const asFarAsItGoes = async (work: Promise<void>) => {
    let isDone = false
    void work.then(() => (isDone = true))
    for (let i = 0; i < 2000 && !isDone; i++) await Promise.resolve()
  }

  const savedOf = (cache: Cache) => JSON.parse(cache.text ?? '{}') as { refused?: Record<string, unknown>; kept?: Record<string, string> }

  test('a refusal one session records while another is saving is kept', async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: Cache = {}
    const a = await synced(hub, 'office', dir, cache)
    const b = await synced(hub, 'office', dir, cache)
    const long = await a.m.store.create(a.m.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await b.m.store.scan(b.m.io)
    // b reads the cache, then stalls before writing it back; a's refusal lands meanwhile.
    const held = holdSave(b.m)
    const bPulling = b.sync.pull(b.m.sync)
    await held.isWaiting
    const aPushing = a.sync.push(a.m.sync)
    await asFarAsItGoes(aPushing)
    held.release()
    await Promise.all([aPushing, bPulling])
    expect(Object.keys(savedOf(cache).refused ?? {})).toEqual([long.id])
  })

  test('a kept note one session records while another is saving is kept', async () => {
    const hub = new FakeHub()
    const dir = new MemDir()
    const cache: Cache = {}
    const b = await synced(hub, 'office', dir, cache)
    const { m, sync, made } = await refusedThenEdited(dir, cache, hub)
    await b.m.store.create(b.m.io, { text: 'mine', by: 'you', project: CC })
    // b reads the cache after its push, then stalls before writing it back; a keeps the refused
    // text as a new note meanwhile.
    const held = holdSave(b.m)
    const bPushing = b.sync.push(b.m.sync)
    await held.isWaiting
    // a's pull pushes the kept note after, and saves again: all of it before b writes.
    const aPulling = sync.pull(m.sync)
    await asFarAsItGoes(aPulling)
    held.release()
    await Promise.all([aPulling, bPushing])
    const kept = Object.values(m.io.view).find(note => note.id !== made.id && note.text === 'grown far too long here') as Note
    expect(Object.keys(savedOf(cache).kept ?? {})).toEqual([kept.id])
  })

  test("a session that hasn't yet read the note another one refused keeps that refusal when it saves", async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: Cache = {}
    const a = await synced(hub, 'office', dir, cache)
    const b = await synced(hub, 'office', dir, cache)
    const long = await a.m.store.create(a.m.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    // b's round saves before its next poll has read the new note.
    await b.sync.pull(b.m.sync)
    expect(Object.keys(savedOf(cache).refused ?? {})).toEqual([long.id])
    const fresh = await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([long.id])
    expect(last(fresh.m)?.queued).toBe(1)
  })

  test("a session that hasn't yet read the note another one kept keeps its entry when it saves", async () => {
    const hub = new FakeHub()
    const dir = new MemDir()
    const cache: Cache = {}
    const b = await synced(hub, 'office', dir, cache)
    const { m, sync, made } = await refusedThenEdited(dir, cache, hub)
    await sync.pull(m.sync)
    const kept = Object.values(m.io.view).find(note => note.id !== made.id && note.text === 'grown far too long here') as Note
    await b.m.store.create(b.m.io, { text: 'mine', by: 'you', project: CC })
    await b.sync.push(b.m.sync)
    expect(Object.keys(savedOf(cache).kept ?? {})).toEqual([kept.id])
  })

  test("a refusal by the hub's current run isn't replaced by another session's from an earlier run", async () => {
    const hub = new FakeHub()
    hub.maxText = 10
    const dir = new MemDir()
    const cache: Cache = {}
    const a = await synced(hub, 'office', dir, cache)
    const b = await synced(hub, 'office', dir, cache)
    const long = await a.m.store.create(a.m.io, { text: 'far too long for this hub', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    await b.m.store.scan(b.m.io)
    await b.sync.pull(b.m.sync)
    // A restart: b asks the new run once, which refuses too; a, idle, still holds the old run's.
    hub.restart(false)
    await b.sync.pull(b.m.sync)
    expect(hub.sent).toEqual([long.id, long.id])
    const fresh = await synced(hub, 'office', dir, cache)
    expect(hub.sent).toEqual([long.id, long.id])
    expect(last(fresh.m)?.queued).toBe(1)
  })
})

describe('text the hub may not hold is kept when a newer copy replaces it (#214)', () => {
  const LONG = 'grown far too long here'
  const extras = (m: Machine, id: string) =>
    Object.values(m.io.view)
      .filter(note => note.id !== id)
      .map(note => note.text)

  // A note in step everywhere, on one machine with two sessions (their own syncs, one folder, one cache).
  const twoSessions = async () => {
    const [dir, cache, hub] = [new MemDir(), {} as Cache, new FakeHub()]
    const a = await synced(hub, 'office', dir, cache)
    const made = await a.m.store.create(a.m.io, { text: 'short', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    const b = await synced(hub, 'office', dir, cache)
    hub.maxText = 10
    const edit = async (session: typeof a, text: string) => {
      dir.tick()
      return session.m.store.change(session.m.io, made.id, note => ({ ...note, text }))
    }
    // The other session reads the folder, as its poll does.
    const both = async () => {
      await a.m.store.scan(a.m.io)
      await b.m.store.scan(b.m.io)
    }
    return { dir, cache, hub, a, b, made, edit, both, phone: (text: string) => phoneEdit(hub, made.id, text, dir.clock + 60_000) }
  }

  test('another session takes the newer copy in while the push is out: kept once', async () => {
    const { hub, a, b, made, edit, both, phone } = await twoSessions()
    await edit(a, LONG)
    let answer = () => {}
    hub.hold = new Promise(resolve => (answer = resolve))
    const pushing = a.sync.push(a.m.sync)
    await settle()
    expect(hub.sent.filter(id => id === made.id)).toHaveLength(2)
    phone('fixed')
    await b.sync.pull(b.m.sync)
    expect(b.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(b.m, made.id)).toEqual([LONG])
    answer()
    await pushing
    await a.sync.pull(a.m.sync)
    await both()
    expect(extras(a.m, made.id)).toEqual([LONG])
  })

  test('a push starting while another session writes the newer copy waits, and then does not go', async () => {
    const { hub, a, b, made, edit, both, phone } = await twoSessions()
    await edit(a, LONG)
    phone('fixed')
    const { move } = b.m.io
    let pushing: Promise<void> | undefined
    // The other session has asked, and holds the note's lock, when this one says it sends.
    b.m.io.move = async (from, to) => {
      if (to.endsWith(`/${made.id}.md`) && !pushing) {
        pushing = a.sync.push(a.m.sync)
        await settle()
      }
      return move(from, to)
    }
    await b.sync.pull(b.m.sync)
    await pushing
    await both()
    expect(pushing).toBeDefined()
    expect(hub.sent.filter(id => id === made.id)).toHaveLength(1)
    expect(b.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(b.m, made.id)).toEqual([])
  })

  test('a note another session replaced just before it is said to be sent does not go', async () => {
    const { hub, a, b, made, edit, both, phone } = await twoSessions()
    await edit(a, LONG)
    const { exclusive } = a.m.sync
    let isFirst = true
    // The other session's turn with the cache comes first, and its copy is in before this one's.
    a.m.sync.exclusive = async work => {
      if (isFirst) {
        isFirst = false
        phone('fixed')
        await b.sync.pull(b.m.sync)
      }
      return exclusive(work)
    }
    await a.sync.push(a.m.sync)
    await both()
    expect(hub.sent.filter(id => id === made.id)).toHaveLength(1)
    expect(extras(a.m, made.id)).toEqual([])
  })

  test('refused, then edited again and not yet sent: the later text is kept', async () => {
    const { a, b, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    await b.m.store.scan(b.m.io)
    await edit(b, `${LONG}, and longer`)
    phone('fixed')
    await a.m.store.scan(a.m.io)
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(a.m, made.id)).toEqual([`${LONG}, and longer`])
  })

  test('a session that saw an older refusal keeps the text another saw refused since', async () => {
    const { a, b, made, edit, phone } = await twoSessions()
    await edit(b, LONG)
    await b.sync.push(b.m.sync)
    await a.m.store.scan(a.m.io)
    await edit(a, `${LONG}, twice`)
    await a.sync.push(a.m.sync)
    phone('fixed')
    // Not yet polled: this session still shows the older text.
    expect(b.m.io.view[made.id]?.text).toBe(LONG)
    await b.sync.pull(b.m.sync)
    expect(extras(b.m, made.id)).toEqual([`${LONG}, twice`])
  })

  test('sent and never answered: the next session keeps it', async () => {
    const { dir, cache, hub, a, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    hub.hold = Promise.reject(new Error('socket hang up'))
    await a.sync.push(a.m.sync)
    hub.hold = undefined
    phone('fixed')
    const next = await synced(hub, 'office', dir, cache)
    expect(next.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(next.m, made.id)).toEqual([LONG])
  })

  test('refused by a hub that restarted before it answered: kept', async () => {
    const { hub, a, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    // The answer names another run than the one last pulled from.
    hub.restart(false)
    await a.sync.push(a.m.sync)
    phone('fixed')
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(a.m, made.id)).toEqual([LONG])
  })

  // The cache's own trouble, met by a session that starts after the refusal.
  const afterRefusal = async (spoil: (cache: Cache) => void, isUnreadable = false) => {
    const { dir, cache, hub, a, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    spoil(cache)
    phone('fixed')
    const m = machine('office', dir, cache)
    if (isUnreadable) m.sync.load = async () => Promise.reject(new Error('EIO'))
    await m.store.loadAll(m.io)
    const sync = createSync(hub.adapter())
    m.keepers.push(sync)
    await sync.pull(m.sync)
    expect(m.io.view[made.id]?.text).toBe('fixed')
    return extras(m, made.id)
  }

  const setTo = (text: string | undefined) => (cache: Cache) => {
    cache.text = text
  }

  test("a cache that can't be read, or is damaged, may have said anything: the text is kept, and the newer copy taken in", async () => {
    expect(await afterRefusal(() => {}, true)).toEqual([LONG])
    expect(await afterRefusal(setTo('{"hub":"run'))).toEqual([LONG])
    expect(await afterRefusal(setTo(''))).toEqual([LONG])
    // Whole, but for the refusal's own entry.
    const unclear = (cache: Cache) => {
      const saved = JSON.parse(cache.text ?? '{}') as { refused: Record<string, { reason: unknown }> }
      for (const refusal of Object.values(saved.refused)) refusal.reason = 7
      cache.text = JSON.stringify({ ...saved, sent: {} })
    }
    expect(await afterRefusal(unclear)).toEqual([LONG])
  })

  test('a cache that was deleted says nothing was refused', async () => {
    expect(await afterRefusal(setTo(undefined))).toEqual([])
  })

  test('a damaged cache another session saves over still says which notes the hub may not hold', async () => {
    for (const text of ['{', '{"sent":null}', '{"refused":[]}']) {
      const { dir, cache, hub, a, b, made, edit, phone } = await twoSessions()
      await edit(a, LONG)
      await a.sync.push(a.m.sync)
      cache.text = text
      const sent = hub.sent.length
      // It has been running all along, knows of no refusal, and pulls nothing new.
      await b.sync.pull(b.m.sync)
      expect(JSON.parse(cache.text ?? '')).toMatchObject({ hub: hub.id, sent: { [made.id]: {} } })
      expect(hub.sent).toHaveLength(sent)
      phone('fixed')
      const c = await synced(hub, 'office', dir, cache)
      expect(extras(c.m, made.id)).toEqual([LONG])
    }
  })

  test('a session still knows what it sent when the cache is deleted under it', async () => {
    const { cache, hub, a, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    hub.hold = Promise.reject(new Error('socket hang up'))
    await a.sync.push(a.m.sync)
    hub.hold = undefined
    cache.text = undefined
    hub.refuse = 'hub refused the token'
    await a.sync.push(a.m.sync)
    cache.text = undefined
    phone('fixed')
    await a.sync.pull(a.m.sync)
    expect(extras(a.m, made.id)).toEqual([LONG])
  })

  test('text never sent, or that the hub took or judged older, is replaced with nothing kept', async () => {
    const { hub, a, b, made, edit, both, phone } = await twoSessions()
    // Never sent.
    await edit(a, 'mine')
    phone('fixed')
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    // Sent, and answered with a newer copy.
    a.m.dir.clock += 120_000
    await both()
    await edit(a, 'mine two')
    phone('fixed 2')
    await a.sync.push(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed 2')
    // Taken, then replaced, by a session that didn't send it.
    a.m.dir.clock += 120_000
    await both()
    await edit(a, 'mine 3')
    await a.sync.push(a.m.sync)
    expect(hub.notes.get(made.id)?.note.text).toBe('mine 3')
    phone('fixed 3')
    await b.sync.pull(b.m.sync)
    await both()
    expect(b.m.io.view[made.id]?.text).toBe('fixed 3')
    expect(extras(b.m, made.id)).toEqual([])
  })

  test('edits made while the hub is known to be away are not sent, so they count as never sent', async () => {
    const { hub, a, made, edit, phone } = await twoSessions()
    hub.down = true
    await expect(a.sync.pull(a.m.sync)).rejects.toThrow()
    await edit(a, 'mine')
    await a.sync.push(a.m.sync)
    hub.down = false
    phone('fixed')
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(a.m, made.id)).toEqual([])
    // Back again: what waits goes with the pull that found the hub.
    hub.down = true
    await expect(a.sync.pull(a.m.sync)).rejects.toThrow()
    a.m.dir.clock += 120_000
    await edit(a, 'mine two')
    await a.sync.push(a.m.sync)
    hub.down = false
    await a.sync.pull(a.m.sync)
    expect(hub.notes.get(made.id)?.note.text).toBe('mine two')
  })

  test('a newer copy with the same text (an archive) makes no extra note', async () => {
    const { hub, a, made, edit } = await twoSessions()
    const long = await edit(a, LONG)
    await a.sync.push(a.m.sync)
    hub.notes.set(made.id, { note: { ...long, status: 'archived', updated: new Date(a.m.dir.clock + 60_000).toISOString() }, seq: ++hub.seq })
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.status).toBe('archived')
    expect(extras(a.m, made.id)).toEqual([])
  })

  test("what is over leaves the shared cache: a note's later copies are never kept for it", async () => {
    const { cache, hub, a, b, made, edit, both, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    phone('fixed')
    await a.sync.pull(a.m.sync)
    await b.m.store.scan(b.m.io)
    a.m.dir.clock += 120_000
    phone('fixed 2')
    await b.sync.pull(b.m.sync)
    await a.sync.pull(a.m.sync)
    await both()
    expect(extras(b.m, made.id)).toEqual([LONG])
    expect(Object.keys((JSON.parse(cache.text ?? '{}') as { sent: object }).sent)).not.toContain(made.id)
    expect(hub.notes.get(made.id)?.note.text).toBe('fixed 2')
  })

  test("what can't be said in the cache isn't sent, and says why; it goes once it can be", async () => {
    const { hub, a, made, edit } = await twoSessions()
    const { save } = a.m.sync
    a.m.sync.save = async () => Promise.reject(new Error('ENOSPC'))
    await edit(a, 'mine')
    await a.sync.push(a.m.sync)
    expect(hub.sent.filter(id => id === made.id)).toHaveLength(1)
    expect(last(a.m)).toMatchObject({ queued: 1, problem: "couldn't save the sync record; trying again" })
    a.m.sync.save = save
    await a.sync.push(a.m.sync)
    expect(hub.notes.get(made.id)?.note.text).toBe('mine')
    expect(last(a.m)).toMatchObject({ queued: 0, problem: '' })
  })

  test("nothing is sent while the cache can't be read: another session may still read it", async () => {
    const { hub, a, b, made, edit, phone } = await twoSessions()
    const { load } = a.m.sync
    a.m.sync.load = async () => Promise.reject(new Error('EIO'))
    await edit(a, LONG)
    const sent = hub.sent.length
    await a.sync.push(a.m.sync)
    expect(hub.sent).toHaveLength(sent)
    expect(last(a.m)).toMatchObject({ queued: 1, problem: "couldn't save the sync record; trying again" })
    a.m.sync.load = load
    await a.sync.push(a.m.sync)
    phone('fixed')
    await b.sync.pull(b.m.sync)
    expect(extras(b.m, made.id)).toEqual([LONG])
  })

  for (const [when, turn] of [
    ['just before', 1],
    ['between its two tries at', 2],
  ] as const) {
    test(`a session taking back what it said leaves what another said ${when} saying it`, async () => {
      const { cache, hub, a, b, made, edit, both } = await twoSessions()
      await edit(a, LONG)
      await both()
      const { exclusive, save } = b.m.sync
      let turns = 0
      // Both are about to send it; the other goes first, and its answer never comes.
      b.m.sync.exclusive = async work => {
        turns += 1
        if (turns === turn) {
          hub.hold = Promise.reject(new Error('socket hang up'))
          await a.sync.push(a.m.sync)
          hub.hold = undefined
          hub.refuse = 'hub refused the token'
        }
        return exclusive(work)
      }
      b.m.sync.save = async (text, isHeld) => {
        if (turns < turn) throw new Error('ENOSPC')
        return save(text, isHeld)
      }
      await b.sync.push(b.m.sync)
      expect(turns).toBeGreaterThanOrEqual(turn)
      expect(Object.keys((JSON.parse(cache.text ?? '{}') as { sent: object }).sent)).toEqual([made.id])
    })
  }

  test('nor does a pull of its own, saving just as it starts to send, take that away', async () => {
    const { cache, hub, a, b, made, edit, both } = await twoSessions()
    await edit(a, LONG)
    await both()
    hub.hold = Promise.reject(new Error('socket hang up'))
    await a.sync.push(a.m.sync)
    hub.hold = undefined
    const { current } = b.m.sync
    let pushing: Promise<void> | undefined
    // The pull has read the other's entry, and hasn't written the file yet.
    b.m.sync.current = async () => {
      if (!pushing) {
        pushing = b.sync.push(b.m.sync)
        await settle()
      }
      return current()
    }
    hub.refuse = 'hub refused the token'
    await b.sync.pull(b.m.sync)
    await pushing
    expect(pushing).toBeDefined()
    expect(Object.keys((JSON.parse(cache.text ?? '{}') as { sent: object }).sent)).toEqual([made.id])
  })

  test('a refusal saved by a version from before this still covers an edit on top of it', async () => {
    const { dir, cache, hub, a, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    const { sent: _, ...older } = JSON.parse(cache.text ?? '{}') as Record<string, unknown>
    cache.text = JSON.stringify(older)
    await edit(a, `${LONG}, more`)
    phone('fixed')
    const c = await synced(hub, 'office', dir, cache)
    expect(extras(c.m, made.id)).toEqual([`${LONG}, more`])
  })

  test('an answer on its way is waited for: text the hub takes makes no extra note', async () => {
    const { hub, a, b, made, edit, both, phone } = await twoSessions()
    // The other session hasn't looked since this edit.
    await edit(a, 'mine')
    let answer = () => {}
    hub.hold = new Promise(resolve => (answer = resolve))
    const pushing = a.sync.push(a.m.sync)
    await settle()
    phone('fixed')
    const { sleep } = b.m.sync
    let naps = 0
    b.m.sync.sleep = async ms => {
      naps += 1
      if (naps === 2) {
        answer()
        await pushing
      }
      await sleep(ms)
    }
    await b.sync.pull(b.m.sync)
    await both()
    expect(naps).toBe(2)
    expect(b.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(b.m, made.id)).toEqual([])
  })

  test('sessions behind on what the hub took send nothing twice, nor unsay it', async () => {
    const { dir, cache, hub, a, b, made, edit, both, phone } = await twoSessions()
    const c = await synced(hub, 'office', dir, cache)
    await edit(a, 'mine')
    await both()
    await c.m.store.scan(c.m.io)
    await a.sync.push(a.m.sync)
    const sent = hub.sent.length
    // It hasn't pulled since: to it, the note still has to go.
    await b.sync.push(b.m.sync)
    expect(hub.sent).toHaveLength(sent)
    expect(last(b.m)?.queued ?? 0).toBe(0)
    phone('fixed')
    await c.sync.pull(c.m.sync)
    expect(c.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(c.m, made.id)).toEqual([])
  })

  test('a request refused as a whole says nothing of its notes, and leaves what was said before', async () => {
    const { cache, hub, a, b, made, edit, both, phone } = await twoSessions()
    const said = () => (JSON.parse(cache.text ?? '{}') as { sent: Record<string, unknown> }).sent
    await edit(a, 'mine')
    hub.refuse = 'hub refused the token'
    // Said on the second try.
    const { save } = a.m.sync
    a.m.sync.save = async () => {
      a.m.sync.save = save
      throw new Error('ENOSPC')
    }
    await a.sync.push(a.m.sync)
    expect(said()).toEqual({})
    await both()
    phone('fixed')
    await b.sync.pull(b.m.sync)
    await both()
    expect(extras(b.m, made.id)).toEqual([])
    // Refused for its length, then edited, and that edit's request refused whole.
    hub.refuse = ''
    a.m.dir.clock += 120_000
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    hub.refuse = 'hub refused the token'
    await edit(a, `${LONG}, more`)
    await a.sync.push(a.m.sync)
    expect(Object.keys(said())).toEqual([made.id])
  })

  test('a note edited again just before it is sent leaves nothing said of it', async () => {
    const { cache, a, b, made, edit } = await twoSessions()
    await edit(a, 'mine')
    const { free } = a.m.sync
    a.m.sync.free = async ids => {
      await b.m.store.change(b.m.io, made.id, note => ({ ...note, text: 'mine 2' }))
      return free(ids)
    }
    await a.sync.push(a.m.sync)
    expect((JSON.parse(cache.text ?? '{}') as { sent: object }).sent).toEqual({})
  })

  test("a refused note whose file can't be read for a while is still kept after", async () => {
    const { dir, a, b, made, edit, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    const file = `${DIR}/${made.id}.md`
    const whole = dir.get(file) ?? ''
    dir.put(file, 'not a note')
    await b.sync.pull(b.m.sync)
    await a.sync.pull(a.m.sync)
    dir.put(file, whole)
    await b.m.store.scan(b.m.io)
    phone('fixed')
    dir.clock += 5000
    await b.sync.pull(b.m.sync)
    expect(b.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(b.m, made.id)).toEqual([LONG])
  })

  test("with a cache that can't be read, text the hub was seen to hold is still replaced with nothing kept", async () => {
    const { a, made, edit, phone } = await twoSessions()
    await edit(a, 'mine')
    await a.sync.push(a.m.sync)
    a.m.sync.load = async () => Promise.reject(new Error('EIO'))
    phone('fixed')
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(a.m, made.id)).toEqual([])
  })

  test("a session that hasn't pulled a copy another took in doesn't keep it when a newer one comes", async () => {
    const { a, b, made, edit, both, phone } = await twoSessions()
    await edit(a, LONG)
    await a.sync.push(a.m.sync)
    phone('fixed')
    await b.sync.pull(b.m.sync)
    await both()
    a.m.dir.clock += 120_000
    phone('fixed 2')
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed 2')
    expect(extras(a.m, made.id)).toEqual([LONG])
  })

  test("the hub's newer answer, written only on a later try, still makes no extra note", async () => {
    const { a, made, edit, phone } = await twoSessions()
    await edit(a, 'mine')
    phone('fixed')
    const { move } = a.m.io
    a.m.io.move = async (from, to) => (to.endsWith(`/${made.id}.md`) ? { exitCode: 1, stderr: 'read-only' } : move(from, to))
    await a.sync.push(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('mine')
    a.m.io.move = move
    await a.sync.pull(a.m.sync)
    expect(a.m.io.view[made.id]?.text).toBe('fixed')
    expect(extras(a.m, made.id)).toEqual([])
  })

  test("a session a look behind on the mirror doesn't unsay what another saw it hold", async () => {
    const [dir, cache, folder] = [new MemDir(), {} as Cache, new FakeHub()]
    // A mirror: its own run in each session, so the shared record is never of this one's.
    const mirrored = async () => {
      const m = machine('office', dir, cache)
      await m.store.loadAll(m.io)
      const run = `run-${Math.random()}`
      const adapter = folder.adapter()
      const pull: SyncAdapter['pull'] = async (cursor, waitS) => ({ ...(await adapter.pull(cursor, waitS)), hub: run })
      const sync = createSync({ ...adapter, isFolder: true, pull, push: async notes => ({ ...(await adapter.push(notes)), hub: run }) })
      await sync.pull(m.sync)
      return { m, sync }
    }
    const a = await mirrored()
    const made = await a.m.store.create(a.m.io, { text: 'one', by: 'you', project: CC })
    await a.sync.push(a.m.sync)
    const b = await mirrored()
    // The other's look ends just before the edit, and it saves after this one has taken it in.
    const { exclusive } = b.m.sync
    b.m.sync.exclusive = async work => {
      folder.put({ ...made, text: 'two', updated: new Date(dir.clock + 60_000).toISOString() })
      await a.sync.pull(a.m.sync)
      return exclusive(work)
    }
    await b.sync.pull(b.m.sync)
    const two = a.m.io.view[made.id] as Note
    expect(two.text).toBe('two')
    expect((JSON.parse(cache.text ?? '{}') as { known: Record<string, string> }).known[made.id]).toBe(fingerprint(two))
  })
})
