import { describe, expect, test } from 'bun:test'

import type { Note } from '../../../plugin/types'
import { archive, CHANGED_SINCE, type Done, markSent, move } from './actions'
import type { Store } from './store'
import { memoryStore, noteOf } from './testing'

const CC = { key: 'github.com/example/cc', name: 'cc', path: '/home/a/cc' }
const API = { key: 'github.com/example/api', name: 'api', path: '' }
const pull = (store: Store, ...notes: Note[]) => store.pulled(store.cursor(), { run: 'run-1', notes, unread: [], cursor: store.cursor() + 1 })
const having = (more: Partial<Note> = {}) => {
  const store = memoryStore()
  const note = noteOf({ text: 'a note', project: CC, ...more })
  // The first page of a run is asked for again, from the start.
  pull(store, note)
  pull(store, note)
  return { store, note, now: () => store.snapshot().notes.get(note.id)?.note }
}
const undo = (done: Done) => {
  if (!done.ok) throw new Error(done.reason)
  return done.undo()
}
const elsewhere = (store: Store, note: Note | undefined, more: Partial<Note>) => {
  if (!note) throw new Error('no note')
  pull(store, { ...note, ...more, updated: new Date(Date.parse(note.updated) + 60_000).toISOString() })
}

describe('each action, and its undo', () => {
  test('archive', () => {
    const { store, note, now } = having()
    const done = archive(store, note.id)
    expect(done).toMatchObject({ ok: true, said: 'Archived' })
    expect(now()?.status).toBe('archived')
    expect(undo(done)).toBeNull()
    expect(now()).toMatchObject({ status: 'open', text: 'a note', project: CC })
    expect(store.snapshot().queued).toBe(1)
  })

  test('mark sent, with when', () => {
    const { store, note, now } = having()
    const done = markSent(store, note.id, () => Date.parse('2026-12-26T10:00:00.000Z'))
    expect(done).toMatchObject({ ok: true, said: 'Marked sent' })
    expect(now()).toMatchObject({ status: 'sent', sentAt: '2026-12-26T10:00:00.000Z' })
    expect(undo(done)).toBeNull()
    expect(now()).toMatchObject({ status: 'open', sentAt: null })
  })

  test('undoing mark sent puts back when it was sent before', () => {
    const { store, note, now } = having({ sentAt: '2026-01-01T00:00:00.000Z' })
    expect(undo(markSent(store, note.id))).toBeNull()
    expect(now()?.sentAt).toBe('2026-01-01T00:00:00.000Z')
  })

  test('move, to a project and to unfiled', () => {
    const { store, note, now } = having()
    const moved = move(store, note.id, API, 'api')
    expect(moved).toMatchObject({ ok: true, said: 'Moved to api' })
    expect(now()?.project).toEqual(API)
    expect(undo(moved)).toBeNull()
    expect(now()?.project).toEqual(CC)
    const unfiled = move(store, note.id, null, 'unfiled')
    expect(now()?.project).toBeNull()
    expect(undo(unfiled)).toBeNull()
    expect(now()?.project).toEqual(CC)
  })
})

describe('an undo after the note changed elsewhere', () => {
  test('leaves a note alone that no longer shows the change', () => {
    const sentAgain = { status: 'sent', sentAt: '2027-01-01T00:00:00.000Z' } as const
    const cases: [(store: Store, id: string) => Done, Partial<Note>][] = [
      [archive, { status: 'open' }],
      [markSent, sentAgain],
      [(store, id) => move(store, id, API, 'api'), { project: null }],
      [(store, id) => move(store, id, API, 'api'), { project: { ...API, name: 'renamed' } }],
      [(store, id) => move(store, id, API, 'api'), { project: { ...API, path: '/new' } }],
      [archive, { deleted: true }],
    ]
    for (const [act, change] of cases) {
      const { store, note, now } = having()
      const done = act(store, note.id)
      elsewhere(store, now(), change)
      expect(undo(done)).toBe(CHANGED_SINCE)
      expect(now()).toMatchObject(change)
    }
  })

  test('keeps text that changed elsewhere', () => {
    const { store, note, now } = having()
    const done = archive(store, note.id)
    elsewhere(store, now(), { text: 'theirs' })
    expect(undo(done)).toBeNull()
    expect(now()).toMatchObject({ status: 'open', text: 'theirs' })
  })
})

test("says why a note that isn't there can't be changed", () => {
  const { store } = having()
  for (const done of [archive(store, 'none'), markSent(store, 'none'), move(store, 'none', null, 'unfiled')]) expect(done.ok).toBe(false)
  expect(store.snapshot().queued).toBe(0)
})
