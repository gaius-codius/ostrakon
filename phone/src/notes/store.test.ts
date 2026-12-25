import { describe, expect, test } from 'bun:test'
import { closeSync, openSync as openFile, readdirSync, writeSync } from 'node:fs'
import { join } from 'node:path'

import { toNote } from '../../../server/hub'
import type { Db } from './db'
import { type Files, MAIN, openNotes, RECOVERED } from './open'
import { CANT_SAVE, GONE, NEEDS_UPDATE, NewerDatabase, openStore, type Store, TOO_LONG } from './store'
import { bunDb, clock, DAY, filesIn, memoryStore, NOW, noteOf, options, tempDir } from './testing'

const RUN = 'run-1'
const CC = { key: 'github.com/example/cc', name: 'cc', path: '' }
const texts = (store: Store) => [...store.snapshot().notes.values()].filter(({ note }) => !note.deleted).map(({ note }) => note.text)
const queued = (store: Store) => store.unsent(1000, 1e9).map(({ note }) => note.text)
const page = (notes: ReturnType<typeof noteOf>[], cursor: number, run = RUN, unread: string[] = []) => ({ run, notes, unread, cursor })
const answer = (notes: ReturnType<typeof noteOf>[], rejected: { id: string; reason: string }[] = [], run = RUN) => ({ run, notes, unread: [], rejected })
// Everything the hub has, then the pull that finds nothing more.
const pullAll = (store: Store, notes: ReturnType<typeof noteOf>[], run = RUN) => {
  store.pulled(store.cursor(), page(notes, 10, run))
  if (store.cursor() !== 10) store.pulled(0, page(notes, 10, run))
  store.pulled(10, page([], 10, run))
}
const written = (store: Store, text: string) => {
  const kept = store.write(text, null)
  if (!kept.ok) throw new Error(kept.reason)
  return kept.note
}

// A database that fails where the test says.
const failing = (db: Db) => {
  let isFull = (_: string) => false
  const guard = (sql: string) => {
    if (isFull(sql)) throw new Error('database or disk is full')
  }
  return {
    db: {
      ...db,
      exec: (sql: string) => {
        guard(sql)
        db.exec(sql)
      },
      run: (sql: string, ...values: (string | number | null)[]) => {
        guard(sql)
        return db.run(sql, ...values)
      },
    } satisfies Db,
    failOn: (when: (sql: string) => boolean) => {
      isFull = when
    },
  }
}

describe('writing', () => {
  test('a note is there after the app is opened again, with its project', () => {
    const files = filesIn(tempDir())
    const first = openStore(files.open(MAIN), options())
    first.write('  check the cache \n', CC)
    first.close()
    const { notes, queued } = openStore(files.open(MAIN), options()).snapshot()
    expect([...notes.values()]).toMatchObject([
      { isQueued: true, note: { text: 'check the cache', project: CC, by: 'phone', origin: 'iphone', status: 'open' } },
    ])
    expect(queued).toBe(1)
  })

  test.each(['plain', '# a\r\nb\r', '---\nid: x\n---\n', 'tab\tand: colon', '\u0000 and \ud800', 'e\u0301 👩‍👩‍👧', '"quoted"'])(
    'the hub takes what was written: %j',
    text => {
      const note = written(memoryStore(), text)
      expect(toNote(JSON.parse(JSON.stringify(note)))).toMatchObject({ id: note.id, text: note.text })
    },
  )

  test('a note that is empty or too long is refused before it is kept', () => {
    const store = memoryStore()
    expect(store.write(' \n ', null).ok).toBe(false)
    expect(store.write('é'.repeat(32 * 1024 + 1), null)).toEqual({ ok: false, reason: TOO_LONG })
    expect(store.write('é'.repeat(32 * 1024), null).ok).toBe(true)
    expect(store.snapshot().queued).toBe(1)
  })

  test.each(['BEGIN', 'INSERT', 'COMMIT'])('a full disk at %s keeps nothing and says so, and the next save works', step => {
    const { db, failOn } = failing(bunDb(':memory:'))
    const store = openStore(db, options())
    let calls = 0
    store.subscribe(() => {
      calls += 1
    })
    store.setDraft({ text: 'typed', project: null })
    failOn(sql => sql.startsWith(step))
    expect(store.write('typed', null)).toEqual({ ok: false, reason: CANT_SAVE })
    expect(calls).toBe(0)
    failOn(() => false)
    expect(store.snapshot().queued).toBe(0)
    expect(store.draft()).toEqual({ text: 'typed', project: null })
    expect(store.write('typed', null).ok).toBe(true)
    expect(queued(store)).toEqual(['typed'])
  })

  test('saving takes the draft with it', () => {
    const store = memoryStore()
    store.setDraft({ text: 'half a note', project: CC.key })
    expect(store.draft()).toEqual({ text: 'half a note', project: CC.key })
    store.write('half a note', null)
    expect(store.draft()).toBeNull()
  })

  test('a listener that throws does not undo a save', () => {
    const store = memoryStore()
    store.subscribe(() => {
      throw new Error('drawing failed')
    })
    const { error } = console
    console.error = () => {}
    try {
      expect(store.write('kept', null).ok).toBe(true)
    } finally {
      console.error = error
    }
    expect(texts(store)).toEqual(['kept'])
  })
})

describe('changing', () => {
  test('a change beats the copy it changed even when this phone is behind', () => {
    const store = memoryStore({ now: () => NOW - DAY })
    const note = noteOf()
    pullAll(store, [note])
    const kept = store.change(note.id, { status: 'archived' })
    expect(kept).toMatchObject({ ok: true, note: { status: 'archived', origin: 'iphone', text: note.text } })
    expect(store.snapshot().notes.get(note.id)).toMatchObject({ isQueued: true, note: { status: 'archived' } })
  })

  test('a note is queued once, as it is now', () => {
    const store = memoryStore()
    const { id } = written(store, 'one')
    written(store, 'other')
    store.change(id, { text: 'two' })
    expect(queued(store)).toEqual(['other', 'two'])
  })

  test('one that is gone or deleted is not changed', () => {
    const store = memoryStore()
    const note = noteOf({ deleted: true })
    pullAll(store, [note])
    expect(store.change(note.id, { text: 'x' })).toEqual({ ok: false, reason: GONE })
    expect(store.change('01NOTHERE', { text: 'x' })).toEqual({ ok: false, reason: GONE })
  })

  test('text that changed while the person was typing is not replaced by what they typed', () => {
    const store = memoryStore()
    const shown = noteOf({ text: 'v1', project: CC })
    pullAll(store, [shown])
    store.pulled(10, page([{ ...shown, text: 'v2', updated: new Date(NOW + DAY).toISOString() }], 11))
    expect(store.change(shown.id, { text: 'v1 and more' }, shown)).toMatchObject({ ok: true, note: { project: CC } })
    expect(texts(store).sort()).toEqual(['v1 and more', 'v2'])
    // Saved without typing: no copy of the old text.
    expect(store.change(shown.id, { text: 'v1' }, shown).ok).toBe(true)
    expect(texts(store).sort()).toEqual(['v1 and more', 'v2'])
    // Unchanged since, it's the same note.
    const now = store.snapshot().notes.get(shown.id)?.note
    expect(store.change(shown.id, { text: 'v3' }, now)).toMatchObject({ ok: true, note: { id: shown.id } })
  })

  test('a note the hub holds over the cap may shrink, and can be archived, but not grow', () => {
    const store = memoryStore()
    const note = noteOf({ text: 'x'.repeat(70_000) })
    pullAll(store, [note])
    expect(store.change(note.id, { text: 'x'.repeat(70_001) })).toEqual({ ok: false, reason: TOO_LONG })
    expect(store.change(note.id, { text: 'x'.repeat(69_000) }).ok).toBe(true)
    expect(store.change(note.id, { status: 'archived' }).ok).toBe(true)
  })
})

describe("the hub's answer to a push", () => {
  test('a note leaves the outbox once the hub has it', () => {
    const store = memoryStore()
    const note = written(store, 'one')
    expect(store.settle(store.unsent(10, 1e6), answer([note]))).toBe(1)
    expect(store.snapshot()).toMatchObject({ queued: 0 })
    expect(store.snapshot().notes.get(note.id)).toMatchObject({ isQueued: false, note: { text: 'one' } })
  })

  test('an edit made while it was being sent stays', () => {
    const store = memoryStore()
    const note = written(store, 'one')
    const sent = store.unsent(10, 1e6)
    store.change(note.id, { text: 'two' })
    store.settle(sent, answer([note]))
    expect(queued(store)).toEqual(['two'])
    expect(texts(store)).toEqual(['two'])
    // Refused, the older revision is superseded, not kept as a refusal.
    store.settle(sent, answer([], [{ id: note.id, reason: 'no' }]))
    expect(queued(store)).toEqual(['two'])
    expect(store.snapshot().refused).toEqual([])
  })

  test('an answer that leaves a note out, or has an older one, is no answer', () => {
    const store = memoryStore()
    const note = written(store, 'one')
    const sent = store.unsent(10, 1e6)
    expect(store.settle(sent, answer([]))).toBe(0)
    expect(store.settle(sent, answer([{ ...note, text: 'old', updated: '2020-01-01T00:00:00.000Z' }]))).toBe(0)
    expect(queued(store)).toEqual(['one'])
  })

  test("a newer copy from elsewhere wins, by the plugin's order", () => {
    const store = memoryStore()
    const note = written(store, 'mine')
    const theirs = { ...note, text: 'theirs', updated: new Date(Date.now() + DAY).toISOString() }
    store.settle(store.unsent(10, 1e6), answer([theirs]))
    expect(texts(store)).toEqual(['theirs'])
    expect(store.snapshot().queued).toBe(0)
  })

  test("one merged into a copy this app can't read stays as it was sent, and isn't changed over it", () => {
    const store = memoryStore()
    const note = written(store, 'one')
    expect(store.settle(store.unsent(10, 1e6), { ...answer([]), unread: [note.id] })).toBe(1)
    expect(store.snapshot().queued).toBe(0)
    expect(texts(store)).toEqual(['one'])
    expect(store.change(note.id, { status: 'archived' })).toEqual({ ok: false, reason: NEEDS_UPDATE })
    // Once the hub sends one it can read, it can be changed again.
    store.pulled(0, page([{ ...note, text: 'read', updated: new Date(Date.now() + DAY).toISOString() }], 4))
    expect(store.change(note.id, { status: 'archived' }).ok).toBe(true)
  })
})

test("a copy this app can't read does not hide a newer one it could", () => {
  const store = memoryStore()
  const note = written(store, 'mine')
  const sent = store.unsent(10, 1e6)
  store.pulled(0, page([{ ...note, text: 'newer', updated: new Date(Date.now() + DAY).toISOString() }], 4))
  store.settle(sent, { ...answer([]), unread: [note.id] })
  expect(texts(store)).toEqual(['newer'])
})

test('a batch is measured in bytes, not characters', () => {
  const store = memoryStore()
  for (let i = 0; i < 3; i++) written(store, '✓'.repeat(1000))
  expect(store.unsent(10, 5000)).toHaveLength(1)
})

describe('refusals', () => {
  const refusedStore = (now?: () => number) => {
    const store = memoryStore({ now })
    const note = noteOf({ text: 'at the hub' })
    pullAll(store, [note])
    store.change(note.id, { text: 'refused edit' })
    store.settle(store.unsent(10, 1e6), answer([], [{ id: note.id, reason: 'too long' }]))
    const [refused] = store.snapshot().refused
    if (!refused) throw new Error('nothing refused')
    return { store, note, refused }
  }

  test("the text is kept with the reason, and the hub's copy shows in the list", () => {
    const { store, refused } = refusedStore()
    expect(refused).toMatchObject({ reason: 'too long', note: { text: 'refused edit' } })
    expect(texts(store)).toEqual(['at the hub'])
    expect(store.snapshot().queued).toBe(0)
  })

  test('a second refusal of the same note leaves the first', () => {
    const { store, note } = refusedStore()
    store.change(note.id, { text: 'another' })
    store.settle(store.unsent(10, 1e6), answer([], [{ id: note.id, reason: 'no' }]))
    expect(store.snapshot().refused.map(item => item.note.text)).toEqual(['refused edit', 'another'])
  })

  test('retried, it is queued as the same note', () => {
    const { store, note, refused } = refusedStore()
    expect(store.retry(refused.key, 'shorter')).toMatchObject({ ok: true, note: { id: note.id, text: 'shorter' } })
    expect(store.snapshot()).toMatchObject({ refused: [], queued: 1 })
    expect(texts(store)).toEqual(['shorter'])
  })

  test('retried after the note changed, it becomes a note of its own', () => {
    const { store, note, refused } = refusedStore()
    store.change(note.id, { text: 'changed since' })
    const again = store.retry(refused.key)
    expect(again.ok && again.note.id !== note.id).toBe(true)
    expect(texts(store).sort()).toEqual(['changed since', 'refused edit'])
  })

  test('and so it does when the clock was set back in between, or has not moved', () => {
    const time = clock(NOW + DAY)
    const { store, note, refused } = refusedStore(time.now)
    time.pass(-DAY / 2)
    store.change(note.id, { text: 'a changed since' })
    // The hub takes the change before the refused text is tried again.
    store.settle(store.unsent(10, 1e6), answer(store.unsent(10, 1e6).map(sent => sent.note)))
    store.retry(refused.key)
    expect(texts(store).sort()).toEqual(['a changed since', 'refused edit'])
  })

  test('retried after the note was only archived, it keeps that', () => {
    const { store, note, refused } = refusedStore()
    store.change(note.id, { status: 'archived' })
    expect(store.retry(refused.key)).toMatchObject({ ok: true, note: { id: note.id, status: 'archived', text: 'refused edit' } })
  })

  test('still too long, it stays', () => {
    const { store, refused } = refusedStore()
    expect(store.retry(refused.key, 'x'.repeat(70_000))).toEqual({ ok: false, reason: TOO_LONG })
    expect(store.snapshot().refused).toHaveLength(1)
  })

  test('discarded, it can be brought back', () => {
    const { store, refused } = refusedStore()
    const gone = store.discard(refused.key)
    expect(store.snapshot().refused).toEqual([])
    expect(gone && store.restore(gone)).toBe(true)
    expect(store.snapshot().refused).toEqual([refused])
  })

  test('a disk that fills as a refusal is stored leaves the note in the outbox', () => {
    const { db, failOn } = failing(bunDb(':memory:'))
    const store = openStore(db, options())
    const note = written(store, 'one')
    failOn(sql => sql.startsWith('INSERT INTO refused'))
    expect(() => store.settle(store.unsent(10, 1e6), answer([], [{ id: note.id, reason: 'no' }]))).toThrow('full')
    expect(queued(store)).toEqual(['one'])
    expect(store.snapshot().refused).toEqual([])
  })
})

describe('pulling', () => {
  test('notes and their cursor are kept together', () => {
    const { db, failOn } = failing(bunDb(':memory:'))
    const store = openStore(db, options())
    failOn(sql => sql.startsWith('COMMIT'))
    expect(() => store.pulled(0, page([noteOf()], 5))).toThrow('full')
    failOn(() => false)
    expect(store.cursor()).toBe(0)
    expect(store.snapshot().notes.size).toBe(0)
  })

  test('an answer to an old cursor is not taken', () => {
    const store = memoryStore()
    store.pulled(0, page([noteOf({ text: 'a' })], 5))
    expect(store.pulled(0, page([noteOf({ text: 'late' })], 3))).toBe(false)
    expect(store.cursor()).toBe(5)
    expect(texts(store)).toEqual(['a'])
  })

  test('a quiet answer draws nothing', () => {
    const store = memoryStore()
    pullAll(store, [noteOf()])
    let calls = 0
    store.subscribe(() => {
      calls += 1
    })
    expect(store.pulled(10, page([], 10))).toBe(true)
    expect(calls).toBe(0)
  })

  test('a queued change shows over the older copy, and gives way to a newer one', () => {
    const store = memoryStore({ now: () => NOW })
    const note = noteOf({ text: 'hub' })
    pullAll(store, [note])
    store.change(note.id, { text: 'mine' })
    expect(texts(store)).toEqual(['mine'])
    store.pulled(10, page([{ ...note, text: 'newer', updated: new Date(NOW + DAY).toISOString() }], 11))
    expect(texts(store)).toEqual(['newer'])
    expect(store.snapshot().queued).toBe(1)
  })

  test('old deletions are dropped, as on the hub', () => {
    const store = memoryStore({ now: () => NOW + 100 * DAY })
    pullAll(store, [noteOf({ deleted: true })])
    expect(store.snapshot().notes.size).toBe(0)
  })
})

describe('another run of the hub', () => {
  const [a, b, c] = [noteOf({ text: 'a' }), noteOf({ text: 'b' }), noteOf({ text: 'c' })]

  test('the notes stay on screen until everything is pulled again, also when the app is killed halfway', () => {
    const files = filesIn(tempDir())
    let store = openStore(files.open(MAIN), options())
    pullAll(store, [a, b, c])
    // The first answer from the new run was asked for with the old cursor: none of it is taken.
    expect(store.pulled(10, page([], 2, 'run-2'))).toBe(false)
    store.pulled(0, page([a], 1, 'run-2'))
    store = openStore(files.open(MAIN), options())
    expect(texts(store).sort()).toEqual(['a', 'b', 'c'])
    expect(store.isRebuilding()).toBe(true)
    store.pulled(1, page([b, c], 3, 'run-2'))
    store.pulled(3, page([], 3, 'run-2'))
    expect(store.isRebuilding()).toBe(false)
    expect(store.snapshot()).toMatchObject({ queued: 0 })
    expect(store.snapshot().notes.size).toBe(3)
  })

  test('a hub that lost notes, or has older copies, gets them back as they were', () => {
    const store = memoryStore()
    const edited = { ...b, text: 'b edited', updated: new Date(NOW + DAY).toISOString() }
    pullAll(store, [a, edited, c])
    pullAll(store, [a, b], 'run-2')
    expect(texts(store).sort()).toEqual(['a', 'b edited', 'c'])
    expect(store.unsent(10, 1e6).map(({ note }) => note)).toEqual([edited, c])
  })

  test('a phone away longer than deletions are kept does not bring deleted notes back', () => {
    const time = clock()
    const store = memoryStore({ now: time.now })
    pullAll(store, [a, b])
    time.pass(61 * DAY)
    store.catchUp()
    expect(store.cursor()).toBe(0)
    pullAll(store, [a])
    expect(texts(store)).toEqual(['a'])
    expect(store.snapshot().queued).toBe(0)
  })

  test('unless the hub is behind where it was: then it lost them', () => {
    const time = clock()
    const store = memoryStore({ now: time.now })
    pullAll(store, [a, b])
    time.pass(61 * DAY)
    store.catchUp()
    store.pulled(0, page([a], 1, 'run-2'))
    store.pulled(1, page([], 1, 'run-2'))
    expect(queued(store)).toEqual(['b'])
  })

  test('what this phone sends meanwhile does not make up for where the hub was', () => {
    const time = clock()
    const store = memoryStore({ now: time.now })
    pullAll(store, [a, b])
    const mine = [written(store, 'one'), written(store, 'two')]
    time.pass(61 * DAY)
    store.catchUp()
    store.settle(store.unsent(10, 1e6), answer(mine, [], 'run-2'))
    store.pulled(0, page([a, ...mine], 11, 'run-2'))
    store.pulled(11, page([], 11, 'run-2'))
    expect(queued(store)).toEqual(['b'])
  })

  test('nor makes a hub that was only restarted look behind', () => {
    const time = clock()
    const store = memoryStore({ now: time.now })
    pullAll(store, [a, b])
    const mine = [written(store, 'one')]
    time.pass(61 * DAY)
    store.catchUp()
    store.settle(store.unsent(10, 1e6), answer(mine, [], 'run-2'))
    store.pulled(0, page([a, ...mine], 11, 'run-2'))
    store.pulled(11, page([], 11, 'run-2'))
    expect(queued(store)).toEqual([])
  })

  test('a hub restored before the phone ever had everything gets back what it had taken', () => {
    const store = memoryStore()
    store.pulled(0, page([a], 1))
    const note = written(store, 'said saved')
    store.settle(store.unsent(10, 1e6), answer([note]))
    store.pulled(1, page([], 0, 'run-2'))
    store.pulled(0, page([], 0, 'run-2'))
    expect(queued(store).sort()).toEqual(['a', 'said saved'])
  })

  test('a clock that was ahead and is set back does not hide a long absence', () => {
    const time = clock(NOW + 365 * DAY)
    const store = memoryStore({ now: time.now })
    pullAll(store, [a])
    time.pass(-365 * DAY)
    store.pulled(10, page([], 10))
    time.pass(90 * DAY)
    store.catchUp()
    expect(store.isRebuilding()).toBe(true)
  })

  test('changes waiting to be sent stay', () => {
    const store = memoryStore()
    pullAll(store, [a])
    written(store, 'mine')
    pullAll(store, [a], 'run-2')
    expect(queued(store)).toEqual(['mine'])
  })

  test("a note this app can't read is not taken for lost", () => {
    const store = memoryStore()
    pullAll(store, [a, b])
    store.pulled(10, page([], 2, 'run-2'))
    store.pulled(0, page([a], 2, 'run-2', [b.id]))
    store.pulled(2, page([], 2, 'run-2'))
    expect(store.snapshot().queued).toBe(0)
    expect(store.snapshot().notes.size).toBe(2)
  })

  test('a new release of the app pulls everything again', () => {
    const files = filesIn(tempDir())
    pullAll(openStore(files.open(MAIN), options()), [a])
    expect(openStore(files.open(MAIN), options()).cursor()).toBe(10)
    const newer = openStore(files.open(MAIN), options({ app: '0.2.0' }))
    expect(newer.cursor()).toBe(0)
    pullAll(newer, [a])
    expect(newer.snapshot()).toMatchObject({ queued: 0 })
  })
})

describe('changing hubs', () => {
  test('notes from before the first hub go to it', () => {
    const store = memoryStore()
    written(store, 'early')
    expect(store.moveTo('https://a', false)).toBe(0)
    expect(queued(store)).toEqual(['early'])
  })

  test('with unsent notes nothing moves until that is confirmed, and then none reach the next hub', () => {
    const store = memoryStore()
    store.moveTo('https://a')
    pullAll(store, [noteOf()])
    written(store, 'unsent')
    expect(store.moveTo('https://b')).toBe(1)
    expect(store.address()).toBe('https://a')
    expect(store.snapshot()).toMatchObject({ queued: 1 })
    expect(store.moveTo('https://b', true)).toBe(0)
    expect(store.snapshot()).toMatchObject({ queued: 0, refused: [] })
    expect(store.snapshot().notes.size).toBe(0)
    expect([store.address(), store.cursor()]).toEqual(['https://b', 0])
  })
})

describe('opening', () => {
  // Overwrites part of the file, as failing storage would.
  const spoil = (path: string, at: number, size: number) => {
    const file = openFile(path, 'r+')
    writeSync(file, Buffer.alloc(size, 0x5a), 0, size, at)
    closeSync(file)
  }
  const filled = (count: number) => {
    const dir = tempDir()
    const files = filesIn(dir)
    const store = openNotes(files, options())
    store.moveTo('https://a')
    const note = noteOf({ text: 'at the hub' })
    pullAll(store, [note])
    store.change(note.id, { text: 'refused edit' })
    store.settle(store.unsent(1, 1e6), answer([], [{ id: note.id, reason: 'too long' }]))
    store.change(note.id, { text: 'later edit' })
    for (let i = 0; i < count; i++) written(store, `unsent ${i} ${'x'.repeat(2000)}`)
    store.close()
    return { dir, files, note }
  }
  const asides = (dir: string) => readdirSync(dir).filter(name => name.startsWith('ostrakon-damaged-'))
  // Past the first pages, which hold the tables' roots.
  const spoilOnePage = (files: { path: string }) => spoil(files.path, Bun.file(files.path).size - 4096 * 6, 4096)

  test('a commit is on the disk when it returns', () => {
    const { files } = filled(1)
    const db = files.open(MAIN)
    openStore(db, options())
    expect(db.all('PRAGMA synchronous')).toEqual([{ synchronous: 2 }])
    expect(db.all('PRAGMA journal_mode')).toEqual([{ journal_mode: 'wal' }])
    expect(db.all('PRAGMA fullfsync')).toEqual([{ fullfsync: 1 }])
  })

  test('a file that is not a database is set aside, not deleted', () => {
    const { dir, files } = filled(1)
    spoil(files.path, 0, 100)
    const store = openNotes(files, options())
    expect(store.damage()).toEqual({ kept: 0, isWhole: false })
    expect(asides(dir)).toHaveLength(1)
    expect(store.write('works again', null).ok).toBe(true)
    store.close()
    // Said until the person has seen it.
    const again = openNotes(files, options())
    expect(again.damage()).not.toBeNull()
    again.forgetDamage()
    expect(again.damage()).toBeNull()
    expect(asides(dir)).toHaveLength(1)
  })

  test('what only this phone had is read out of a damaged file, refusals with what they were made against', () => {
    const { files } = filled(40)
    spoilOnePage(files)
    const store = openNotes(files, options())
    const { queued, refused } = store.snapshot()
    expect(queued).toBeGreaterThan(20)
    expect(refused).toMatchObject([{ note: { text: 'refused edit' }, base: { text: 'at the hub' } }])
    expect(store.damage()).toEqual({ kept: queued + 1, isWhole: false })
    expect(store.address()).toBe('https://a')
    store.retry(refused[0]?.key ?? -1)
    expect(texts(store)).toContain('later edit')
    expect(texts(store)).toContain('refused edit')
  })

  test('rows that are not notes any more do not stop the rest from being kept', () => {
    const { files } = filled(40)
    const db = files.open(MAIN)
    db.run("UPDATE outbox SET doc = '7' WHERE seq = (SELECT max(seq) FROM outbox)")
    db.run("UPDATE outbox SET doc = '{}' WHERE seq = (SELECT min(seq) FROM outbox)")
    // As a damaged page can: a refusal without its reason.
    db.exec('CREATE TABLE bare AS SELECT key, doc, NULL AS reason, base FROM refused; DROP TABLE refused; ALTER TABLE bare RENAME TO refused')
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    spoilOnePage(files)
    const store = openNotes(files, options())
    expect(store.snapshot().queued).toBeGreaterThan(20)
    expect(store.snapshot().refused).toMatchObject([{ note: { text: 'refused edit' }, reason: '' }])
    expect(store.damage()?.isWhole).toBe(false)
  })

  // Every step of a recovery in turn: the disk fills or the app is killed there, and it's opened again.
  test.each([0, 1, 2, 3, 4, 5])('stopped at step %d of a recovery, nothing more is lost', at => {
    const { files } = filled(40)
    spoilOnePage(files)
    let step = 0
    const stopping = <T>(work: () => T) => {
      if (step++ === at) throw new Error('database or disk is full')
      return work()
    }
    const broken: Files = {
      ...files,
      open: name => {
        const db = files.open(name)
        return name === MAIN
          ? db
          : {
              ...db,
              exec: sql => (sql === 'COMMIT' ? stopping(() => db.exec(sql)) : db.exec(sql)),
            }
      },
      rename: (from, to) => stopping(() => files.rename(from, to)),
    }
    let isDone = false
    try {
      openNotes(broken, options()).close()
      isDone = true
    } catch (error) {
      expect(String(error)).toContain('full')
    }
    expect(isDone).toBe(step <= at)
    const store = openNotes(files, options())
    expect(store.snapshot().queued).toBeGreaterThan(20)
    expect(store.snapshot().refused).toHaveLength(1)
    expect(store.damage()?.kept).toBe(store.snapshot().queued + 1)
    expect(files.exists(RECOVERED)).toBe(false)
  })

  test('a database from a newer app is left alone', () => {
    const { dir, files } = filled(1)
    const db = files.open(MAIN)
    db.exec('PRAGMA user_version = 99')
    db.close()
    expect(() => openNotes(files, options())).toThrow(NewerDatabase)
    expect(asides(dir)).toEqual([])
  })

  test('a disk error is not damage', () => {
    const { dir, files } = filled(1)
    const broken = () => ({
      ...files.open(MAIN),
      all: () => {
        throw new Error('disk I/O error')
      },
    })
    expect(() => openNotes({ ...files, open: broken }, options())).toThrow('disk I/O error')
    expect(asides(dir)).toEqual([])
  })
})

describe('killed while saving', () => {
  test('every note it said was saved is there, and what belongs together is', async () => {
    const runs = Array.from({ length: 8 }, async (_, i) => {
      const dir = tempDir()
      const child = Bun.spawn(['bun', join(import.meta.dir, 'saver.ts'), dir], { stdout: 'pipe', stderr: 'inherit' })
      let said = ''
      const reading = (async () => {
        const decoder = new TextDecoder()
        for await (const chunk of child.stdout) said += decoder.decode(chunk, { stream: true })
      })()
      const end = Date.now() + 10_000
      while (!said.includes('\n') && Date.now() < end) await Bun.sleep(1)
      await Bun.sleep(20 + i * 17)
      child.kill('SIGKILL')
      await Promise.all([child.exited, reading])
      const store = openNotes(filesIn(dir), options())
      expect(store.damage()).toBeNull()
      const saved = said.split('\n').slice(0, -1)
      expect(saved.length).toBeGreaterThan(0)
      const kept = new Set(texts(store))
      expect(saved.filter(text => !kept.has(text))).toEqual([])
      // Each pull there brings one note and moves the cursor by one.
      const pulled = [...store.snapshot().notes.values()].filter(({ note }) => note.origin === 'laptop').length
      expect(store.cursor()).toBe(pulled)
      return saved.length
    })
    await Promise.all(runs)
  }, 20_000)
})
