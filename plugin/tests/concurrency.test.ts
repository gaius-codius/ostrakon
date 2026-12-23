// Regression tests for the P1 review (Claude and Codex lanes): interleavings that could lose or
// hide a change, and copies of one note that must merge the same way everywhere.

import { describe, expect, test } from 'claude-code/testing'

import type { Note } from '../types'
import { parseNote, serializeNote } from '../src/frontmatter'
import { mergeAll } from '../src/merge'
import { createStore, spaceOf } from '../src/store'
import { MemDir, memIO } from './memdir'

const DIR = '/data/ostrakon/notes'
const LOCKS = '/home/me/.cache/ostrakon/locks'
const CC = { key: 'github.com/example/cc', name: 'cc', path: '/home/user/work/cc' }

const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

const gate = () => {
  let open = () => {}
  const opened = new Promise<void>(resolve => (open = resolve))
  return { opened, open }
}

const onDisk = (dir: MemDir, id: string) => parseNote(dir.get(`${DIR}/${id}.md`) ?? '')

describe('two sessions changing one note', () => {
  test('a change held mid-write never overwrites the other session’s change', async () => {
    const dir = new MemDir()
    const [a, b] = [memIO(dir, { host: 'office' }), memIO(dir, { host: 'mac' })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'original', by: 'you', project: CC })
    await two.loadAll(b)

    // B reads, then stalls before its rename. A asks for the lock meanwhile and has to wait.
    const bStalled = gate()
    const moveB = b.move
    b.move = async (from, to) => {
      await bStalled.opened
      return moveB(from, to)
    }
    const aWaits = gate()
    a.sleep = () => aWaits.opened
    dir.tick()
    const archiving = two.change(b, made.id, note => ({ ...note, status: 'archived' }))
    await settle()
    const editing = one.change(a, made.id, note => ({ ...note, text: 'edited by A' }))
    await settle()
    expect(onDisk(dir, made.id).text).toBe('original')

    bStalled.open()
    await archiving
    aWaits.open()
    await editing

    const final = onDisk(dir, made.id)
    expect(final.text).toBe('edited by A')
    expect(final.status).toBe('archived')
    expect(dir.names(DIR).filter(name => name.endsWith('.tmp'))).toEqual([])
    expect(dir.dirs.size).toBe(0)
  })

  test('a lock is taken over only from an owner that has exited', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    const lock = `${LOCKS}/${made.id}`
    const holdLock = (owner: string | undefined, age = 0) => {
      dir.dirs.set(lock, dir.clock - age)
      if (owner === undefined) dir.files.delete(`${lock}/owner`)
      else dir.put(`${lock}/owner`, owner, dir.clock - age)
    }
    const attempt = () =>
      store
        .change(io, made.id, note => ({ ...note, text: `${note.text}+` }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        )

    holdLock('tok 999 boot') // process 999 isn't running
    expect(await attempt()).toBe('saved')
    holdLock('tok 4242 earlier') // pid 4242 runs, but it's a later process that reused the pid
    expect(await attempt()).toBe('saved')
    holdLock('tok 4242 boot', 24 * 60 * 60_000) // a live owner, however old: never taken
    expect(await attempt()).toContain('being changed by another session')
    expect(dir.get(`${lock}/owner`)).toBe('tok 4242 boot')
    holdLock(undefined) // ownerless and fresh: its owner may be about to write the file
    expect(await attempt()).toContain('being changed by another session')
    holdLock(undefined, 2 * 60_000) // ownerless and old: a crash between mkdir and the owner file
    expect(await attempt()).toBe('saved')
    expect(onDisk(dir, made.id).text).toBe('x+++')
    expect([...dir.dirs.keys()]).toEqual([])
  })

  test('a stalled live owner keeps its lock; one that exited loses it and saves nothing', async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const [a, b] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'original', by: 'you', project: CC })
    await two.loadAll(b)
    const stall = () => {
      const stalled = gate()
      const write = b.write
      b.write = async (path, text) => {
        await write(path, text)
        if (path.endsWith('.tmp')) {
          b.write = write
          await stalled.opened
        }
      }
      return stalled
    }

    let stalled = stall()
    let bChange = two
      .change(b, made.id, note => ({ ...note, text: 'from B' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    dir.clock += 60 * 60_000
    expect(
      await one
        .change(a, made.id, note => ({ ...note, text: 'from A' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toContain('being changed')
    stalled.open()
    expect(await bChange).toBe('saved')
    expect(onDisk(dir, made.id).text).toBe('from B')

    stalled = stall()
    bChange = two
      .change(b, made.id, note => ({ ...note, text: 'from B again' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    dir.running.delete(2) // B's process is gone
    await one.change(a, made.id, note => ({ ...note, text: 'from A' }))
    stalled.open()
    expect(await bChange).toContain('taken over')
    expect(onDisk(dir, made.id).text).toBe('from A')
    expect(dir.names(DIR).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  test('a recoverer never clears a lock someone took after it judged the old one abandoned', async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const [a, b] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'original', by: 'you', project: CC })
    await two.loadAll(b)
    dir.dirs.set(`${LOCKS}/${made.id}`, dir.clock)
    dir.put(`${LOCKS}/${made.id}/owner`, 'dead 999 gone')

    // A judges the lock abandoned, then stalls before its recovery guard.
    const aPaused = gate()
    const mkdir = a.mkdir
    a.mkdir = async path => {
      if (path.includes('.recovering-')) {
        a.mkdir = mkdir
        await aPaused.opened
      }
      return mkdir(path)
    }
    const aWaits = gate()
    a.sleep = () => aWaits.opened
    const aChange = one
      .change(a, made.id, note => ({ ...note, status: 'archived' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    // Meanwhile B recovers it, takes a fresh lock and stalls mid-write holding it.
    const bStalled = gate()
    const write = b.write
    b.write = async (path, text) => {
      await write(path, text)
      if (path.endsWith('.tmp')) {
        b.write = write
        await bStalled.opened
      }
    }
    const bChange = two
      .change(b, made.id, note => ({ ...note, text: 'from B' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    aPaused.open()
    await settle()
    bStalled.open()
    expect(await bChange).toBe('saved')
    aWaits.open()
    expect(await aChange).toBe('saved')
    const final = onDisk(dir, made.id)
    expect(final.text).toBe('from B')
    expect(final.status).toBe('archived')
  })

  test('a stalled recoverer keeps its guard; nobody else clears the lock it is recovering', async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const [a, b] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'original', by: 'you', project: CC })
    await two.loadAll(b)
    dir.dirs.set(`${LOCKS}/${made.id}`, dir.clock)
    dir.put(`${LOCKS}/${made.id}/owner`, 'dead 999 gone')
    // A has judged the dead lock abandoned under its guard and stalls just before moving it away.
    const aPaused = gate()
    const move = a.move
    a.move = async (from, to) => {
      if (to.includes('.abandoned-')) {
        a.move = move
        await aPaused.opened
      }
      return move(from, to)
    }
    const aChange = one
      .change(a, made.id, note => ({ ...note, status: 'archived' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    dir.clock += 24 * 60 * 60_000
    const bChange = await two
      .change(b, made.id, note => ({ ...note, text: 'from B' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    expect(bChange).toContain('being changed')
    aPaused.open()
    expect(await aChange).toBe('saved')
    expect(onDisk(dir, made.id).status).toBe('archived')
    expect(onDisk(dir, made.id).text).toBe('original')
  })

  test('a recoverer that died holding its guard doesn’t strand the lock', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    dir.dirs.set(`${LOCKS}/${made.id}`, dir.clock)
    dir.put(`${LOCKS}/${made.id}/owner`, 'dead 999 gone')
    dir.dirs.set(`${LOCKS}/${made.id}.recovering-dead`, dir.clock)
    dir.put(`${LOCKS}/${made.id}.recovering-dead/owner`, 'alsodead 998 gone')
    expect(
      await store
        .change(io, made.id, note => ({ ...note, text: 'y' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toBe('saved')
    expect(onDisk(dir, made.id).text).toBe('y')
  })

  test('any chain of dead recoverers is unwound', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    const lock = `${LOCKS}/${made.id}`
    dir.dirs.set(lock, dir.clock)
    dir.put(`${lock}/owner`, 't0 900 gone')
    for (let i = 1; i <= 6; i++) {
      dir.dirs.set(`${lock}.recovering-t${i - 1}`, dir.clock)
      dir.put(`${lock}.recovering-t${i - 1}/owner`, `t${i} ${900 + i} gone`)
    }
    expect(
      await store
        .change(io, made.id, note => ({ ...note, text: 'y' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toBe('saved')
  })

  test('an owner whose state can’t be looked up is never taken over', async () => {
    const dir = new MemDir()
    dir.running.set(1, 'a').set(2, 'b')
    const [a, b] = [memIO(dir, { pid: 1 }), memIO(dir, { pid: 2 })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'original', by: 'you', project: CC })
    await two.loadAll(b)
    const bStalled = gate()
    const write = b.write
    b.write = async (path, text) => {
      await write(path, text)
      if (path.endsWith('.tmp')) {
        b.write = write
        await bStalled.opened
      }
    }
    const bChange = two
      .change(b, made.id, note => ({ ...note, text: 'from B' }))
      .then(
        () => 'saved',
        (e: Error) => e.message,
      )
    await settle()
    dir.unknowable.add(2)
    expect(
      await one
        .change(a, made.id, note => ({ ...note, text: 'from A' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toContain('being changed')
    bStalled.open()
    expect(await bChange).toBe('saved')
    expect(onDisk(dir, made.id).text).toBe('from B')
  })

  test('a session that can’t identify its own process doesn’t lock', async () => {
    const dir = new MemDir()
    dir.unknowable.add(4242)
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    expect(
      await store
        .change(io, made.id, note => note)
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toContain("couldn't identify")
    expect([...dir.dirs.keys()]).toEqual([])
  })

  test('a lock whose owner file can’t be written is rolled back, not leaked', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    const write = io.write
    io.write = async (path, text) => {
      if (path.endsWith('/owner')) {
        io.write = write
        throw new Error('disk full')
      }
      return write(path, text)
    }
    expect(
      await store
        .change(io, made.id, note => note)
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toContain('disk full')
    expect(
      await store
        .change(io, made.id, note => ({ ...note, text: 'y' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toBe('saved')
  })

  test('a release whose cleanup fails is logged and still frees the lock', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'x', by: 'you', project: CC })
    const rmdir = io.rmdir
    io.rmdir = async () => false
    await store.change(io, made.id, note => ({ ...note, text: 'y' }))
    io.rmdir = rmdir
    expect(dir.warnings.join('\n')).toContain("couldn't remove")
    expect(
      await store
        .change(io, made.id, note => ({ ...note, text: 'z' }))
        .then(
          () => 'saved',
          (e: Error) => e.message,
        ),
    ).toBe('saved')
  })

  test('a file replaced right after our rename is re-read, not cached as ours', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'mine', by: 'you', project: CC })
    const move = io.move
    io.move = async (from, to) => {
      const moved = await move(from, to)
      // Another writer lands between our rename and our stat.
      dir.put(to, serializeNote({ ...made, text: 'theirs', updated: new Date(dir.clock + 5000).toISOString() }))
      return moved
    }
    await store.change(io, made.id, note => ({ ...note, text: 'mine, edited' }))
    io.move = move
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('theirs')
  })
})

describe('one session', () => {
  test('a poll in flight can’t roll back a write that lands during it', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const first = await store.create(io, { text: 'existing', by: 'you', project: CC })
    const held = gate()
    const list = io.list
    io.list = async path => {
      const listed = await list(path)
      await held.opened
      return listed
    }
    const polling = store.scan(io)
    await settle()
    dir.tick()
    const creating = store.create(io, { text: 'just made', by: 'you', project: CC })
    const changing = store.change(io, first.id, note => ({ ...note, text: 'changed' }))
    await settle()
    held.open()
    io.list = list
    const [, made] = await Promise.all([polling, creating, changing])
    expect(io.view[made.id]?.text).toBe('just made')
    expect(io.view[first.id]?.text).toBe('changed')
  })

  test('a same-size rewrite within one mtime tick is still seen', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    await store.scan(io)
    const file = dir.files.get(`${DIR}/${made.id}.md`)
    if (!file) throw new Error('no file')
    dir.files.set(`${DIR}/${made.id}.md`, { text: file.text.replace('original', 'replaced'), mtimeMs: file.mtimeMs })
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('replaced')
  })

  test('problems come back after a reset even when no note parses', async () => {
    const dir = new MemDir()
    dir.put(`${DIR}/only.md`, 'not a note')
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    expect(io.problems).toHaveLength(1)
    io.problems = []
    await store.scan(io)
    expect(io.problems).toHaveLength(1)
  })
})

describe('copies of one note', () => {
  test('a change applies to the winning copy, not the first file found', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    const newer = { ...made, text: 'newer copy', updated: new Date(dir.clock + 1).toISOString() }
    dir.put(`${DIR}/${made.id} (conflicted copy).md`, serializeNote(newer))
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('newer copy')
    dir.tick()
    const archived = await store.change(io, made.id, note => ({ ...note, status: 'archived' }))
    expect(archived.text).toBe('newer copy')
    expect(io.view[made.id]?.status).toBe('archived')
    expect(io.view[made.id]?.text).toBe('newer copy')
  })

  test('a copy under any name that arrives just before the lock is merged in', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    const mkdir = io.mkdir
    io.mkdir = async path => {
      io.mkdir = mkdir
      dir.put(`${DIR}/renamed.md`, serializeNote({ ...made, text: 'newer, renamed', updated: new Date(dir.clock + 5).toISOString() }))
      return mkdir(path)
    }
    dir.tick()
    const archived = await store.change(io, made.id, note => ({ ...note, status: 'archived' }))
    expect(archived.text).toBe('newer, renamed')
    expect(io.view[made.id]?.status).toBe('archived')
  })

  test('a stale copy with a late mtime never outranks a newer revision', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'stale', by: 'you', project: CC })
    dir.tick()
    await store.change(io, made.id, note => ({ ...note, text: 'newest edit' }))
    dir.put(`${DIR}/${made.id}.sync-conflict.md`, serializeNote(made), dir.clock + 60_000)
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('newest edit')
  })

  test('an edit in place (Obsidian) is promoted to its mtime and written back', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'mine', by: 'you', project: CC })
    const later = dir.clock + 60_000
    dir.put(`${DIR}/${made.id}.md`, serializeNote({ ...made, text: 'edited in obsidian' }), later)
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('edited in obsidian')
    expect(io.view[made.id]?.updated).toBe(new Date(later).toISOString())
    expect(onDisk(dir, made.id).updated).toBe(new Date(later).toISOString())

    // A second edit in place before the next poll still survives a change from this session.
    const promoted = onDisk(dir, made.id)
    dir.put(`${DIR}/${made.id}.md`, serializeNote({ ...promoted, text: 'edited again' }), later + 60_000)
    dir.clock = later + 61_000
    const archived = await store.change(io, made.id, note => ({ ...note, status: 'archived' }))
    expect(archived.text).toBe('edited again')
  })

  test('a promotion never overwrites a save that lands before its lock', async () => {
    const dir = new MemDir()
    const [a, b] = [memIO(dir, { host: 'office' }), memIO(dir, { host: 'office' })]
    const [one, two] = [createStore(), createStore()]
    await one.loadAll(a)
    const made = await one.create(a, { text: 'mine', by: 'you', project: CC })
    await two.loadAll(b)
    dir.put(`${DIR}/${made.id}.md`, serializeNote({ ...made, text: 'external' }), dir.clock + 60_000)
    dir.clock += 61_000
    // Session B saves between session A's read of the edit and A taking the lock to write it back.
    const mkdir = a.mkdir
    let isFirst = true
    a.mkdir = async path => {
      if (isFirst) {
        isFirst = false
        await two.change(b, made.id, note => ({ ...note, text: 'saved by B', status: 'archived' }))
      }
      return mkdir(path)
    }
    await one.scan(a)
    a.mkdir = mkdir
    expect(onDisk(dir, made.id).text).toBe('saved by B')
    await one.scan(a)
    expect(a.view[made.id]?.text).toBe('saved by B')
    expect(a.view[made.id]?.status).toBe('archived')
  })

  test('a promotion that can’t be written back is kept and retried', async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'mine', by: 'you', project: CC })
    const later = dir.clock + 60_000
    dir.put(`${DIR}/${made.id}.md`, serializeNote({ ...made, text: 'external' }), later)
    const mkdir = io.mkdir
    io.mkdir = async () => false
    dir.dirs.set(`${LOCKS}/${made.id}`, dir.clock)
    dir.put(`${LOCKS}/${made.id}/owner`, 'tok 4242 boot')
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(new Date(later).toISOString())
    expect(onDisk(dir, made.id).updated).toBe(made.updated)
    io.mkdir = mkdir
    dir.dirs.clear()
    dir.files.delete(`${LOCKS}/${made.id}/owner`)
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(new Date(later).toISOString())
    expect(onDisk(dir, made.id).updated).toBe(new Date(later).toISOString())
  })

  test('copies that differ in any field merge to one winner in every order', () => {
    const base: Note = {
      id: '01JA7K2M3Q9X4ZB6C8D0EFGHJK',
      status: 'open',
      by: 'you',
      created: '2026-10-09T14:02:11.000Z',
      updated: '2026-10-09T14:02:11.000Z',
      origin: 'office',
      project: CC,
      context: {},
      sentAt: null,
      deleted: false,
      text: 'same',
      extra: [],
    }
    const copies: Note[] = [
      base,
      { ...base, extra: ['tags: [x]'] },
      { ...base, project: { ...CC, key: 'github.com/example/other' } },
      { ...base, by: 'phone' },
      { ...base, deleted: true, status: 'open' },
      { ...base, deleted: true, status: 'archived' },
    ]
    const winners = new Set<string>()
    for (let shift = 0; shift < copies.length; shift++) {
      const order = [...copies.slice(shift), ...copies.slice(0, shift)]
      winners.add(serializeNote(mergeAll(order).get(base.id) as Note))
      winners.add(serializeNote(mergeAll([...order].reverse()).get(base.id) as Note))
    }
    expect(winners.size).toBe(1)
    expect([...winners][0]).toContain('status: archived')
  })
})

describe('front matter written by other tools', () => {
  const good = serializeNote({
    id: '01JA7K2M3Q9X4ZB6C8D0EFGHJK',
    status: 'open',
    by: 'you',
    created: '2026-10-09T14:02:11.000Z',
    updated: '2026-10-09T14:02:11.000Z',
    origin: 'office',
    project: CC,
    context: { branch: 'main' },
    sentAt: null,
    deleted: false,
    text: 'body',
    extra: [],
  })
  const withExtra = (lines: string) => good.replace('deleted: false\n', `deleted: false\n${lines}\n`)
  // The nested form written before P6.
  const nested = good.replace(
    'project: cc\nprojectKey: github.com/example/cc\nprojectPath: /home/user/work/cc\nbranch: main\n',
    'project:\n  key: github.com/example/cc\n  name: cc\n  path: /home/user/work/cc\ncontext:\n  branch: main\n',
  )

  test('the project and context are flat keys; the nested form before them reads the same', () => {
    expect(good).toContain('project: cc\nprojectKey: github.com/example/cc\nprojectPath: /home/user/work/cc\nbranch: main\n')
    expect(nested).not.toBe(good)
    expect(parseNote(nested)).toEqual(parseNote(good))
    expect(serializeNote(parseNote(nested))).toBe(good)
    // The name cleared in Obsidian: the key still says which project.
    expect(parseNote(good.replace('project: cc\n', 'project:\n')).project).toEqual({ key: 'github.com/example/cc', name: 'cc', path: '/home/user/work/cc' })
    // A property of the person's own that shares a context key's name, as a list, stays theirs.
    const theirs = parseNote(good.replace('branch: main\n', 'branch:\n  - one\n  - two\n'))
    expect(theirs.context.branch).toBeUndefined()
    expect(serializeNote(theirs)).toContain('branch:\n  - one\n  - two')
    expect(() => parseNote(nested.replace('deleted: false\n', 'deleted: false\nbranch: other\n'))).toThrow('both flat and under context')
  })

  test('accepts and keeps what Obsidian and YAML tools write', () => {
    const accepted = [
      withExtra('date created: 2026-10-09'),
      withExtra('überschrift: x'),
      withExtra('tags:\n- ostrakon\n- cc'),
      withExtra('notes: |\n  line one\n\n  line three'),
      nested.replace('  key: github.com/example/cc', '  # a comment\n  key: github.com/example/cc'),
      good.replace('origin: office', 'origin: "office" # host'),
      nested.replace('  path: /home/user/work/cc', '  path: /home/user/work/cc\n  host: gh'),
    ]
    for (const source of accepted) {
      const note = parseNote(source)
      expect(note.text).toBe('body')
      expect(parseNote(serializeNote(note))).toEqual(note)
    }
    expect(parseNote(accepted[2] ?? '').extra).toEqual(['tags:\n- ostrakon\n- cc'])
    expect(serializeNote(parseNote(accepted[6] ?? ''))).toContain('  host: gh')
    expect(parseNote(nested.replace(/project:\n( {2}.*\n)+/, 'project:\n')).project).toBeNull()
    expect(parseNote(nested.replace(/project:\n( {2}.*\n)+/, 'project: null\n  # no project yet\n')).project).toBeNull()
  })

  test('rejects timestamps without a zone and unsupported values', () => {
    const rejected = [
      good.replace('updated: 2026-10-09T14:02:11.000Z', 'updated: 2026-10-09T14:02:11'),
      good.replace('updated: 2026-10-09T14:02:11.000Z', 'updated: 1'),
      good.replace('origin: office', 'origin: [office'),
      good.replace('origin: office', 'origin: &anchor office'),
      good.replace('origin: office', 'origin: office: laptop'),
      good.replace('id: 01JA7K2M3Q9X4ZB6C8D0EFGHJK', 'id: ../../etc/x'),
    ]
    for (const source of rejected) expect(() => parseNote(source)).toThrow()
  })

  test('values other YAML readers would retype stay strings, and CRLF in the body is kept', () => {
    for (const origin of ['0x1F', '+1', '.5', '1_000', '2026-10-09', 'yes', '12:30']) {
      const note = parseNote(good.replace('origin: office', `origin: ${JSON.stringify(origin)}`))
      expect(serializeNote(note)).toContain(`origin: "${origin}"`)
    }
    const crlf = parseNote(good.replace('body', 'a\r\nb'))
    expect(parseNote(serializeNote(crlf)).text).toBe('a\r\nb')
  })
})

// A lock planted as another process left it: `owner` as every version writes it, and `owner.v2`.
const plant = (dir: MemDir, id: string, owner: string, v2?: string) => {
  dir.dirs.set(`${LOCKS}/${id}`, dir.clock)
  dir.put(`${LOCKS}/${id}/owner`, owner)
  if (v2 !== undefined) dir.put(`${LOCKS}/${id}/owner.v2`, v2)
}

const changed = async (store: ReturnType<typeof createStore>, io: ReturnType<typeof memIO>, id: string) =>
  store
    .change(io, id, note => ({ ...note, text: 'changed' }))
    .then(
      () => 'saved',
      (e: Error) => e.message,
    )

describe('lock owners across time zones and versions (#210)', () => {
  const setUp = async () => {
    const dir = new MemDir()
    dir.running.set(1, { started: 'Mon-Dec-21-21:57:21-2026', utc: 'Mon-Dec-21-10:57:21-2026' })
    const io = memIO(dir, { pid: 1 })
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    return { dir, io, store, id: made.id }
  }

  test('a live owner whose zone prints its start another way keeps its lock', async () => {
    const { dir, io, store, id } = await setUp()
    // Process 7 wrote its start in its own zone; this session reads it in another, but UTC agrees.
    dir.running.set(7, { started: 'Mon-Dec-21-11:57:21-2026', utc: 'Mon-Dec-21-10:57:00-2026' })
    plant(dir, id, 'tok 7 Mon-Dec-21-12:57:00-2026\n', 'ostrakon-lock 2\ntok 7 Mon-Dec-21-10:57:00-2026\n')
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('an older version’s lock is live when its start matches in either form', async () => {
    const { dir, io, store, id } = await setUp()
    dir.running.set(7, { started: 'Mon-Dec-21-21:00:00-2026', utc: 'Mon-Dec-21-10:00:00-2026' })
    // An older session that ran with TZ=UTC wrote only `owner`.
    plant(dir, id, 'tok 7 Mon-Dec-21-10:00:00-2026\n')
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('a lock whose owner has exited is taken over, whichever files it has', async () => {
    const { dir, io, store, id } = await setUp()
    plant(dir, id, 'tok 7 Mon-Dec-21-12:57:00-2026\n', 'ostrakon-lock 2\ntok 7 Mon-Dec-21-10:57:00-2026\n')
    expect(await changed(store, io, id)).toBe('saved')
    expect(dir.get(`${LOCKS}/${id}/owner.v2`)).toBeUndefined()
  })

  test('another version’s lock is kept while its owner runs, whatever its start says', async () => {
    const { dir, io, store, id } = await setUp()
    dir.running.set(7, { started: 'Tue', utc: 'Tue' })
    plant(dir, id, 'tok 7 Mon\n', 'ostrakon-lock 4\nwhatever comes next\n')
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('another version’s lock is freed once its owner looks gone and it’s over a minute old', async () => {
    const { dir, io, store, id } = await setUp()
    io.sleep = async ms => {
      dir.clock += ms
    }
    plant(dir, id, 'tok 7 Mon\n', 'ostrakon-lock 4\nwhatever comes next\n')
    expect(await changed(store, io, id)).toContain('being changed')
    dir.clock += 60_000
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('an owner.v2 that is there but can’t be read is judged as another version’s', async () => {
    const { dir, io, store, id } = await setUp()
    dir.running.set(7, { started: 'Tue', utc: 'Tue' })
    plant(dir, id, 'tok 7 Mon\n', 'ostrakon-lock 2\ntok 7 Mon\n')
    const read = io.read
    io.read = async path => (path.endsWith('/owner.v2') ? Promise.reject(new Error('EACCES')) : read(path))
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('an owner.v2 whose start is cut short is never read as a mismatch', async () => {
    const { dir, io, store, id } = await setUp()
    dir.running.set(7, { started: 'Mon-Dec-21-21:00:00-2026', utc: 'Mon-Dec-21-10:00:00-2026' })
    plant(dir, id, 'tok 7 Mon-Dec-21-21:00:00-2026\n', 'ostrakon-lock 2\ntok 7 Mon-Dec-21-10')
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('owner files that name different owners are never cleared on that', async () => {
    const { dir, io, store, id } = await setUp()
    dir.running.set(8, { started: 'L8', utc: 'U8' })
    plant(dir, id, 'new 8 L8\n', 'ostrakon-lock 2\nold 7 U7\n')
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('owner files that name different owners are freed once both owners have exited', async () => {
    const { dir, io, store, id } = await setUp()
    plant(dir, id, 'new 8 L8\n', 'ostrakon-lock 2\nold 7 U7\n')
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('an unreadable owner.v2 with no owner is freed as an ownerless lock, once it’s old', async () => {
    const { dir, io, store, id } = await setUp()
    dir.dirs.set(`${LOCKS}/${id}`, dir.clock)
    dir.put(`${LOCKS}/${id}/owner.v2`, 'ostrakon-lock 2\ntok 7 U7\n')
    const read = io.read
    io.read = async path => (path.endsWith('/owner.v2') ? Promise.reject(new Error('EACCES')) : read(path))
    expect(await changed(store, io, id)).toContain('being changed')
    dir.clock += 61_000
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('an owner.v2 cut short leaves the call to owner', async () => {
    const { dir, io, store, id } = await setUp()
    plant(dir, id, 'tok 7 Mon-Dec-21-12:57:00-2026\n', 'ostrakon-lock 2\ntok 7')
    expect(await changed(store, io, id)).toBe('saved')
  })

  // Killed between making `owner` and filling it, or partway through.
  for (const [how, cut] of [
    ['empty', ''],
    ['cut short', 'tok 7 Mon-Dec'],
  ] as const) {
    test(`an owner left ${how} by a kill never keeps a dead process’s lock, nor frees a live one’s`, async () => {
      const { dir, io, store, id } = await setUp()
      dir.running.set(7, { started: 'x', utc: 'U7' })
      plant(dir, id, cut, 'ostrakon-lock 2\ntok 7 U7\n')
      expect(await changed(store, io, id)).not.toBe('saved')
      dir.running.delete(7)
      expect(await changed(store, io, id)).toBe('saved')
    })
  }

  test('a lock this version takes names its owner in both files, and leaves nothing when released', async () => {
    const { dir, io, store, id } = await setUp()
    let seen: { owner?: string; v2?: string } = {}
    const write = io.write
    io.write = async (path, text) => {
      if (path.endsWith('.tmp') && dir.dirs.has(`${LOCKS}/${id}`)) seen = { owner: dir.get(`${LOCKS}/${id}/owner`), v2: dir.get(`${LOCKS}/${id}/owner.v2`) }
      await write(path, text)
    }
    expect(await changed(store, io, id)).toBe('saved')
    expect(seen.owner).toMatch(/^\w+ 1 Mon-Dec-21-21:57:21-2026\n$/)
    expect(seen.v2).toMatch(/^ostrakon-lock 3\n\w+ 1 Mon-Dec-21-10:57:21-2026 -\n$/)
    expect(seen.owner?.split(' ')[0]).toBe(seen.v2?.split('\n')[1]?.split(' ')[0])
    expect(dir.names(LOCKS)).toEqual([])
  })
})

describe('lock owners in other process namespaces (#216)', () => {
  // Outside (`host`), process 7 runs. In container `a`, process 1 does, and in `b` another process 1.
  // Each sees only its own, as `ps` does.
  const setUp = async (space: string) => {
    const dir = new MemDir()
    dir.spaces.set(
      'host',
      new Map([
        [1, { started: 'init', utc: 'init' }],
        [7, { started: 'L7', utc: 'U7' }],
      ]),
    )
    dir.spaces.set('a', new Map([[1, { started: 'La', utc: 'Ua' }]]))
    dir.spaces.set('b', new Map([[1, { started: 'Lb', utc: 'Ub' }]]))
    const io = memIO(dir, { pid: space === 'host' ? 7 : 1, space })
    // Waiting takes time, as it does outside a test.
    io.sleep = async ms => {
      dir.clock += ms
    }
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    return { dir, io, store, id: made.id, path: `${LOCKS}/${made.id}` }
  }
  const HELD = {
    host: ['tok 7 L7\n', 'ostrakon-lock 3\ntok 7 U7 host\n'],
    a: ['tok 1 La\n', 'ostrakon-lock 3\ntok 1 Ua a\n'],
  } as const
  const locksIn = (dir: MemDir) => [...dir.dirs.keys(), ...dir.files.keys()].filter(path => path.startsWith(LOCKS))
  // As `plant`, at a path of its own.
  const hold = (dir: MemDir, path: string, [owner, v2]: readonly [string, string]) => {
    dir.dirs.set(path, dir.clock)
    dir.files.set(`${path}/owner.v2`, { text: v2, mtimeMs: dir.clock })
    dir.files.set(`${path}/owner`, { text: owner, mtimeMs: dir.clock })
  }

  for (const [here, there, says] of [
    ['a', 'host', 'a container never takes a lock held outside it'],
    ['host', 'a', 'a session outside never takes a container’s lock'],
    ['b', 'a', 'two containers never take each other’s'],
  ] as const) {
    test(`${says}, until it’s over a minute old`, async () => {
      const { dir, io, store, id, path } = await setUp(here)
      hold(dir, path, HELD[there])
      expect(await changed(store, io, id)).toContain('being changed')
      dir.clock += 50_000
      expect(await changed(store, io, id)).toContain('being changed')
      dir.clock += 10_000
      expect(await changed(store, io, id)).toBe('saved')
      expect(locksIn(dir)).toEqual([])
    })
  }

  test('a lock old at once (the machine was suspended) stays with an owner that carries on', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock += 8 * 3_600_000
    // The owner finishes on this session's 39th look, and another session outside takes the lock.
    let looks = 0
    io.sleep = async ms => {
      dir.clock += ms
      looks += 1
      if (looks === 39) hold(dir, path, ['new 7 L7\n', 'ostrakon-lock 3\nnew 7 U7 host\n'])
    }
    expect(await changed(store, io, id)).toContain('being changed')
    expect(dir.get(`${path}/owner`)).toBe('new 7 L7\n')
  })

  test('a suspend in the middle of a wait starts the count again', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock += 61_000
    // Asleep after 38 looks; the owner, awake again too, finishes 38 looks later.
    let looks = 0
    io.sleep = async ms => {
      dir.clock += ms
      looks += 1
      if (looks === 38) dir.clock += 8 * 3_600_000
      if (looks === 76) hold(dir, path, ['new 7 L7\n', 'ostrakon-lock 3\nnew 7 U7 host\n'])
    }
    expect(await changed(store, io, id)).toContain('being changed')
    expect(dir.get(`${path}/owner`)).toBe('new 7 L7\n')
  })

  test('in one namespace a dead owner’s lock is freed at once, and a live one’s never', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, ['tok 9 L9\n', 'ostrakon-lock 3\ntok 9 U9 a\n'])
    io.sleep = async () => undefined
    const before = dir.clock
    expect(await changed(store, io, id)).toBe('saved')
    expect(dir.clock - before).toBeLessThan(60_000)
    hold(dir, path, HELD.a)
    dir.clock += 24 * 3_600_000
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('recoverers that died in other namespaces don’t strand the lock, even for a session that tries once', async () => {
    const { dir, io, store, id, path } = await setUp('b')
    hold(dir, path, HELD.a)
    hold(dir, `${path}.recovering-tok`, ['dead 7 L7\n', 'ostrakon-lock 3\ndead 7 U7 host\n'])
    hold(dir, `${path}.recovering-dead`, ['gone 1 La\n', 'ostrakon-lock 3\ngone 1 Ua a\n'])
    dir.clock += 61_000
    expect(await changed(store, io, id)).toBe('saved')
    expect(locksIn(dir)).toEqual([])
  })

  test('a live recoverer’s guard in another namespace is left alone', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, ['tok 9 L9\n', 'ostrakon-lock 3\ntok 9 U9 a\n'])
    hold(dir, `${path}.recovering-tok`, ['rec 7 L7\n', 'ostrakon-lock 3\nrec 7 U7 host\n'])
    expect(await changed(store, io, id)).toContain('being changed')
    expect(dir.get(`${path}.recovering-tok/owner`)).toBe('rec 7 L7\n')
  })

  test('where a namespace can’t be told, a lock whose owner looks alive is kept, and any other waited out', async () => {
    for (const [mark, isSure] of [
      ['?', true],
      ['a', false],
    ] as const) {
      const { dir, io, store, id, path } = await setUp('a')
      if (!isSure) io.processSpace = async () => undefined
      const fresh = isSure ? store : createStore()
      hold(dir, path, ['tok 1 La\n', `ostrakon-lock 3\ntok 1 Ua ${mark}\n`])
      dir.clock += 3_600_000
      expect(await changed(fresh, io, id)).toContain('being changed')
      dir.dirs.delete(path)
      hold(dir, path, ['tik 9 L9\n', `ostrakon-lock 3\ntik 9 U9 ${mark}\n`])
      expect(await changed(fresh, io, id)).toContain('being changed')
      dir.clock += 60_000
      expect(await changed(fresh, io, id)).toBe('saved')
    }
  })

  test('a lock whose owner.v2 can’t be read isn’t taken from a live owner in another namespace', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    const read = io.read
    io.read = async file => (file === `${path}/owner.v2` ? Promise.reject(new Error('EACCES')) : read(file))
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('a lock whose files disagree is kept while `owner` names a process running here', async () => {
    const { dir, io, store, id, path } = await setUp('host')
    hold(dir, path, ['mine 7 L7\n', 'ostrakon-lock 3\ntok 1 Ua a\n'])
    dir.clock += 3_600_000
    expect(await changed(store, io, id)).toContain('being changed')
    dir.spaces.get('host')?.delete(7)
    dir.spaces.get('host')?.set(8, { started: 'L8', utc: 'U8' })
    expect(await changed(createStore(), { ...io, processId: async () => 8 }, id)).toBe('saved')
  })

  test('two waiters in one session wait as long as one', async () => {
    const { dir, io, store, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock += 3_600_000
    const start = dir.clock
    // Time passes for both at once: each wait ends 25 ms after it began.
    const waits: { at: number; wake: () => void }[] = []
    io.sleep = ms => new Promise<void>(wake => void waits.push({ at: dir.clock + ms, wake }))
    // When this session first moves to clear the lock.
    let clearedAt = 0
    const { mkdir } = io
    io.mkdir = async made => {
      if (made.includes('.recovering-')) clearedAt ||= dir.clock
      return mkdir(made)
    }
    let isOver = false
    const name = path.slice(LOCKS.length + 1)
    const both = [1, 2].map(() => store.exclusive(io, name, async () => (isOver ||= true), 'busy'))
    for (let i = 0; i < 5000 && !isOver; i++) {
      await settle()
      if (i % 2 === 0) dir.clock += 12
      for (const wait of waits.splice(0)) {
        if (wait.at > dir.clock) waits.push(wait)
        else wait.wake()
      }
    }
    expect(isOver).toBe(true)
    expect(clearedAt - start).toBeGreaterThanOrEqual(1000)
    io.sleep = async () => undefined
    for (const wait of waits) wait.wake()
    await Promise.all(both)
  })

  test('an owner whose lock is cleared as it takes it is refused, never half in', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock += 61_000
    // Another session outside, about to write under a lock it takes just before this one moves it.
    const other = memIO(dir, { pid: 7, space: 'host' })
    const theirs = createStore()
    await theirs.loadAll(other)
    let writing: Promise<string> | undefined
    let goOn = () => {}
    const cleared = new Promise<void>(resolve => (goOn = resolve))
    const { write } = other
    other.write = async (file, text) => {
      if (file.endsWith('.tmp')) await cleared
      await write(file, text)
    }
    const move = io.move
    io.move = async (from, to) => {
      if (from === path && to.includes('.abandoned-') && !writing) {
        for (const file of ['owner', 'owner.v2']) dir.files.delete(`${path}/${file}`)
        dir.dirs.delete(path)
        writing = theirs
          .change(other, id, note => ({ ...note, text: 'theirs' }))
          .then(
            () => 'saved',
            (e: Error) => e.message,
          )
        await settle()
        expect(dir.get(`${path}/owner`)).toContain(' 7 L7')
      }
      return move(from, to)
    }
    expect(await changed(store, io, id)).toBe('saved')
    goOn()
    expect(await writing).toContain('taken over')
    expect(onDisk(dir, id).text).toBe('changed')
    expect(locksIn(dir)).toEqual([])
  })

  test('after the clock is set back, a lock is as old as this session has known it', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock -= 2 * 3_600_000
    expect(await changed(store, io, id)).toContain('being changed')
    dir.clock += 50_000
    expect(await changed(store, io, id)).toContain('being changed')
    dir.clock += 10_000
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('a clock set back by about a minute doesn’t double the wait', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    hold(dir, path, HELD.host)
    dir.clock -= 62_000
    expect(await changed(store, io, id)).toContain('being changed')
    dir.clock += 60_000
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('a lock from before namespaces were named is judged as before', async () => {
    const { dir, io, store, id, path } = await setUp('a')
    io.sleep = async () => undefined
    hold(dir, path, ['tok 9 L9\n', 'ostrakon-lock 2\ntok 9 U9\n'])
    expect(await changed(store, io, id)).toBe('saved')
    hold(dir, path, ['tok 1 La\n', 'ostrakon-lock 2\ntok 1 Ua\n'])
    dir.clock += 3_600_000
    expect(await changed(store, io, id)).toContain('being changed')
  })

  test('a process namespace’s name', () => {
    expect(spaceOf('pid:[4026531836]\n', true)).toBe('4026531836')
    expect(spaceOf(undefined, false)).toBe('-')
    expect(spaceOf(undefined, true)).toBeUndefined()
    expect(spaceOf('nonsense', true)).toBeUndefined()
  })
})

describe('edits in the same tick as the store’s own write (#215)', () => {
  const setUp = async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    await store.scan(io)
    return { dir, io, store, made, path: `${DIR}/${made.id}.md` }
  }
  // Another program's save, with the time the file already had.
  const editInTick = (dir: MemDir, path: string, from: string, to: string) => {
    const file = dir.files.get(path)
    if (!file?.text.includes(from)) throw new Error('nothing to edit')
    dir.files.set(path, { text: file.text.replace(from, to), mtimeMs: file.mtimeMs })
  }

  test('one counts as an edit: it gets a newer stamp, on disk too', async () => {
    const { dir, io, store, made, path } = await setUp()
    editInTick(dir, path, 'original', 'edited')
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('edited')
    expect((io.view[made.id]?.updated ?? '') > made.updated).toBe(true)
    expect(onDisk(dir, made.id).updated).toBe(io.view[made.id]?.updated ?? '')
  })

  test('one found as a note is changed is counted too', async () => {
    const { dir, io, store, made, path } = await setUp()
    // It lands once the change has its lock: the poll before the change saw nothing.
    const write = io.write
    io.write = async (to, text) => {
      await write(to, text)
      if (!to.endsWith('/owner')) return
      io.write = write
      editInTick(dir, path, 'original', 'edited')
    }
    let base = made
    await store.change(io, made.id, note => {
      base = note
      return undefined
    })
    expect(base.text).toBe('edited')
    expect(base.updated > made.updated).toBe(true)
  })

  test('one that lands before the store reads its write back is counted', async () => {
    const { dir, io, store, made, path } = await setUp()
    const move = io.move
    io.move = async (from, to) => {
      const moved = await move(from, to)
      if (to === path) editInTick(dir, path, 'changed', 'edited')
      return moved
    }
    dir.tick()
    const saved = await store.change(io, made.id, note => ({ ...note, text: 'changed' }))
    io.move = move
    await store.scan(io)
    expect(io.view[made.id]?.text).toBe('edited')
    expect((io.view[made.id]?.updated ?? '') > saved.updated).toBe(true)
  })

  test('one that lands on a new note before it’s read back is counted', async () => {
    const { dir, io, store } = await setUp()
    const move = io.move
    io.move = async (from, to) => {
      const moved = await move(from, to)
      if (to.startsWith(DIR)) editInTick(dir, to, 'new one', 'edited')
      return moved
    }
    const saved = await store.create(io, { text: 'new one', by: 'you', project: CC })
    io.move = move
    expect(dir.warnings).toEqual([])
    await store.scan(io)
    expect(io.view[saved.id]?.text).toBe('edited')
    expect((io.view[saved.id]?.updated ?? '') > saved.updated).toBe(true)
  })

  test('the store’s own write is never an edit, whatever time the file has', async () => {
    const { dir, io, store, made, path } = await setUp()
    // A text that doesn't read back as given: its last \r goes.
    const saved = await store.change(io, made.id, note => ({ ...note, text: 'changed\r' }))
    expect(onDisk(dir, made.id).text).toBe('changed')
    const file = dir.files.get(path)
    if (!file) throw new Error('no file')
    dir.files.set(path, { text: file.text, mtimeMs: file.mtimeMs + 60_000 })
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(saved.updated)
    expect(dir.get(path)).toBe(file.text)
  })
})

describe('what the store knows of its own writes (#215)', () => {
  const setUp = async () => {
    const dir = new MemDir()
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    return { dir, io, store, made, path: `${DIR}/${made.id}.md` }
  }
  // What another program does to the file right after the store's rename, before it's read back.
  const afterRename = (io: ReturnType<typeof memIO>, path: string, edit: () => void) => {
    const move = io.move
    io.move = async (from, to) => {
      const moved = await move(from, to)
      if (to === path) {
        io.move = move
        edit()
      }
      return moved
    }
  }

  for (const [how, next] of [
    ['a reload', () => undefined],
    ['a restart', () => createStore()],
  ] as const)
    test(`an edit before the read-back is counted after ${how} too`, async () => {
      const { dir, io, store, made, path } = await setUp()
      dir.tick()
      afterRename(io, path, () => dir.put(path, (dir.get(path) ?? '').replace('saved', 'edited')))
      const saved = await store.change(io, made.id, note => ({ ...note, text: 'saved' }))
      const later = next() ?? store
      await later.loadAll(io)
      expect(io.view[made.id]?.text).toBe('edited')
      expect((io.view[made.id]?.updated ?? '') > saved.updated).toBe(true)
    })

  test('new line endings alone, before the read-back, are no edit', async () => {
    const { dir, io, store, made, path } = await setUp()
    dir.tick()
    afterRename(io, path, () => dir.put(path, (dir.get(path) ?? '').replaceAll('\n', '\r\n')))
    const saved = await store.change(io, made.id, note => ({ ...note, text: 'saved' }))
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(saved.updated)
  })

  test('an older write of its own that comes back in other bytes keeps its stamp, so it can’t outrank what came since', async () => {
    const { dir, io, store, made, path } = await setUp()
    const old = dir.get(path) ?? ''
    dir.put(path, serializeNote({ ...made, text: 'newer', updated: new Date(dir.clock + 1000).toISOString() }))
    await store.scan(io)
    dir.clock += 60_000
    dir.put(path, old.replaceAll('\n', '\r\n'))
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(made.updated)
  })

  test('half an emoji, which the disk holds as a replacement character, is no edit', async () => {
    const { dir, io, store } = await setUp()
    const write = io.write
    io.write = (path, text) => write(path, text.replace(/\p{Surrogate}/gu, '\ufffd'))
    const made = await store.create(io, { text: 'cut \ud83d', by: 'claude', project: CC })
    dir.clock += 60_000
    await store.scan(io)
    await store.scan(io)
    expect(io.view[made.id]?.updated).toBe(made.updated)
    expect(onDisk(dir, made.id).updated).toBe(made.updated)
  })

  test('a file that went with its edit not yet written back comes back as a new one: its stamp stays', async () => {
    const { dir, io, store, made, path } = await setUp()
    const other = await store.create(io, { text: 'other', by: 'you', project: CC })
    dir.put(path, serializeNote({ ...made, text: 'edited' }))
    dir.dirs.set(`${LOCKS}/${made.id}`, dir.clock)
    dir.put(`${LOCKS}/${made.id}/owner`, 'tok 4242 boot')
    await store.scan(io)
    dir.files.delete(path)
    await store.scan(io)
    dir.put(path, serializeNote({ ...made, text: 'a stale copy' }))
    await store.scan(io)
    expect(io.view[other.id]?.text).toBe('other')
    expect(io.view[made.id]?.updated).toBe(made.updated)
  })
})

describe('a process that stalls while naming its lock (#215)', () => {
  const OTHER = ['other 7 L7\n', 'ostrakon-lock 3\nother 7 U7 -\n'] as const
  const setUp = async () => {
    const dir = new MemDir()
    dir.running.set(4242, { started: 'L', utc: 'U' }).set(7, { started: 'L7', utc: 'U7' })
    const io = memIO(dir)
    const store = createStore()
    await store.loadAll(io)
    const made = await store.create(io, { text: 'original', by: 'you', project: CC })
    const path = `${LOCKS}/${made.id}`
    // The lock was cleared meanwhile, and process 7 made it anew, naming itself in `files`.
    const pass = (files: readonly ('owner' | 'owner.v2')[]) => {
      for (const name of ['owner', 'owner.v2']) dir.files.delete(`${path}/${name}`)
      dir.dirs.set(path, dir.clock)
      for (const name of files) dir.put(`${path}/${name}`, name === 'owner' ? OTHER[0] : OTHER[1])
    }
    const names = () => [dir.get(`${path}/owner`), dir.get(`${path}/owner.v2`)]
    return { dir, io, store, id: made.id, path, pass, names }
  }
  const stallAfterMkdir = (dir: MemDir, io: ReturnType<typeof memIO>, path: string, meanwhile: () => void, ms = 61_000) => {
    const mkdir = io.mkdir
    io.mkdir = async made => {
      const isMade = await mkdir(made)
      if (made === path && isMade) {
        io.mkdir = mkdir
        dir.clock += ms
        meanwhile()
      }
      return isMade
    }
  }
  const stallAfterV2 = (dir: MemDir, io: ReturnType<typeof memIO>, path: string, meanwhile: () => void) => {
    const write = io.write
    io.write = async (to, text) => {
      await write(to, text)
      if (to !== `${path}/owner.v2`) return
      io.write = write
      dir.clock += 61_000
      meanwhile()
    }
  }

  for (const [when, stall] of [
    ['before it names itself', stallAfterMkdir],
    ['between its two names', stallAfterV2],
  ] as const)
    for (const files of [['owner', 'owner.v2'], ['owner.v2'], ['owner']] as const)
      test(`${when}: the next owner’s ${files.join(' and ')} stays, and nothing is saved`, async () => {
        const { dir, io, store, id, path, pass, names } = await setUp()
        stall(dir, io, path, () => pass(files))
        expect(await changed(store, io, id)).toContain('being changed')
        expect(names()).toEqual([files.some(name => name === 'owner') ? OTHER[0] : undefined, files.some(name => name === 'owner.v2') ? OTHER[1] : undefined])
        expect(onDisk(dir, id).text).toBe('original')
      })

  test('between its two names, a folder made anew and not named yet is left to its maker', async () => {
    const { dir, io, store, id, path, pass, names } = await setUp()
    stallAfterV2(dir, io, path, () => pass([]))
    expect(await changed(store, io, id)).toContain('being changed')
    expect(names()).toEqual([undefined, undefined])
    expect(onDisk(dir, id).text).toBe('original')
  })

  for (const [when, stall] of [
    ['before it names itself', stallAfterMkdir],
    ['between its two names', stallAfterV2],
  ] as const)
    test(`${when}, a lock cleared and not taken again is taken anew`, async () => {
      const { dir, io, store, id, path } = await setUp()
      const write = io.write
      let strays = 0
      io.write = async (to, text) => {
        if (to.startsWith(`${path}/`) && !dir.dirs.has(path)) strays += 1
        return write(to, text)
      }
      stall(dir, io, path, () => {
        for (const name of ['owner', 'owner.v2']) dir.files.delete(`${path}/${name}`)
        dir.dirs.delete(path)
      })
      expect(await changed(store, io, id)).toBe('saved')
      expect(strays).toBe(0)
      expect([...dir.dirs.keys()]).toEqual([])
    })

  test('a stall of over a minute, then a turn each with the next maker of the folder: both changes are kept', async () => {
    const { dir, io: a, store: one, id, path } = await setUp()
    const b = memIO(dir, { pid: 7 })
    const two = createStore()
    await two.loadAll(b)
    const [aStalled, bStalled] = [gate(), gate()]
    const { mkdir: mkdirA } = a
    a.mkdir = async made => {
      const isMade = await mkdirA(made)
      a.mkdir = mkdirA
      await aStalled.opened
      return isMade
    }
    // B has made the folder anew and looked in it; it stops right before it writes its first name.
    const { write: writeB } = b
    b.write = async (to, text) => {
      if (to === `${path}/owner.v2`) {
        b.write = writeB
        await bStalled.opened
      }
      return writeB(to, text)
    }
    a.sleep = settle
    const first = one.change(a, id, note => ({ ...note, text: `${note.text} A` }))
    await settle()
    dir.clock += 61_000
    const second = two.change(b, id, note => ({ ...note, text: `${note.text} B` }))
    for (let i = 0; i < 5; i++) await settle()
    aStalled.open()
    await settle()
    bStalled.open()
    await Promise.all([first, second])
    expect(onDisk(dir, id).text).toBe('original B A')
  })

  test('a stall of ten seconds before its first name: it leaves the folder, and has the lock once that is old', async () => {
    const { dir, io, store, id, path } = await setUp()
    stallAfterMkdir(dir, io, path, () => {}, 11_000)
    expect(await changed(store, io, id)).toContain('being changed')
    expect(dir.names(path)).toEqual([])
    dir.clock += 50_000
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('a clock set back during the stall never makes the folder look just made', async () => {
    const { dir, io, store, id, path, pass, names } = await setUp()
    stallAfterMkdir(dir, io, path, () => pass(['owner', 'owner.v2']), -5000)
    expect(await changed(store, io, id)).toContain('being changed')
    expect(names()).toEqual([...OTHER])
  })

  test('a first name written whole, but said to have failed ten seconds later, is cleared', async () => {
    const { dir, io, store, id, path } = await setUp()
    const write = io.write
    io.write = async (to, text) => {
      await write(to, text)
      if (to !== `${path}/owner.v2`) return
      io.write = write
      dir.clock += 11_000
      throw new Error('EIO')
    }
    expect(await changed(store, io, id)).toContain('EIO')
    expect([...dir.dirs.keys()]).toEqual([])
    expect(await changed(store, io, id)).toBe('saved')
  })

  test('a second name that fails once the folder was made anew leaves that one to its maker', async () => {
    const { dir, io, store, id, path, pass } = await setUp()
    const write = io.write
    io.write = async (to, text) => {
      if (to !== `${path}/owner`) return write(to, text)
      io.write = write
      pass([])
      throw new Error('ENOENT')
    }
    expect(await changed(store, io, id)).toContain('being changed')
    expect(dir.dirs.has(path)).toBe(true)
  })

  for (const name of ['owner', 'owner.v2'])
    test(`an ${name} cut short by a full disk is cleared, and says why`, async () => {
      const { dir, io, store, id, path } = await setUp()
      const write = io.write
      io.write = async (to, text) => {
        if (to !== `${path}/${name}`) return write(to, text)
        io.write = write
        await write(to, text.slice(0, 5))
        throw new Error('ENOSPC')
      }
      expect(await changed(store, io, id)).toContain('ENOSPC')
      expect([...dir.dirs.keys()]).toEqual([])
      expect(await changed(store, io, id)).toBe('saved')
    })

  test('a write that fails once the lock is another’s doesn’t clear it', async () => {
    const { dir, io, store, id, path, pass, names } = await setUp()
    const write = io.write
    io.write = async (to, text) => {
      if (to !== `${path}/owner.v2`) return write(to, text)
      io.write = write
      pass(['owner', 'owner.v2'])
      throw new Error('ENOENT')
    }
    expect(await changed(store, io, id)).toContain('being changed')
    expect(names()).toEqual([...OTHER])
    expect(onDisk(dir, id).text).toBe('original')
  })

  test('once the other lets go, the change is saved', async () => {
    const { dir, io, store, id, path, pass } = await setUp()
    stallAfterMkdir(dir, io, path, () => pass(['owner', 'owner.v2']))
    let waits = 0
    io.sleep = async () => {
      if (++waits !== 3) return
      expect([dir.get(`${path}/owner`), dir.get(`${path}/owner.v2`)]).toEqual([...OTHER])
      for (const name of ['owner', 'owner.v2']) dir.files.delete(`${path}/${name}`)
      dir.dirs.delete(path)
    }
    expect(await changed(store, io, id)).toBe('saved')
    expect(waits).toBeGreaterThanOrEqual(3)
    expect([...dir.dirs.keys()]).toEqual([])
  })
})
