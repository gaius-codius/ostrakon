import { describe, expect, test } from 'bun:test'

import type { Note } from '../../../plugin/types'
import { openDraft } from './draft'
import { isChanged, saveEdit, startEdit } from './editing'
import { MAIN, openNotes } from './open'
import { openStore, type Store, TOO_LONG } from './store'
import { filesIn, memoryStore, noteOf, options, tempDir } from './testing'

const CC = { key: 'github.com/example/cc', name: 'cc', path: '' }
const later = (note: Note, more: Partial<Note>): Note => ({ ...note, ...more, updated: new Date(Date.parse(note.updated) + 60_000).toISOString() })
const pull = (store: Store, ...notes: Note[]) => store.pulled(store.cursor(), { run: 'run-1', notes, unread: [], cursor: store.cursor() + 1 })
const texts = (store: Store) => [...store.snapshot().notes.values()].filter(({ note }) => !note.deleted).map(({ note }) => note.text)
// A store with one note from the hub, being edited.
const editing = (store = memoryStore()) => {
  const note = noteOf({ text: 'as it was', project: CC })
  // The first page of a run is asked for again, from the start.
  pull(store, note)
  pull(store, note)
  const edit = startEdit(store, { id: note.id })
  if (!edit) throw new Error('nothing to edit')
  return { store, note, edit }
}
const refusing = (store: Store, text: string) => {
  store.write(text, CC)
  const sent = store.unsent(1, 1e6)
  store.settle(sent, { run: 'run-1', notes: [], unread: [], rejected: [{ id: sent[0]?.note.id ?? '', reason: 'no' }] })
  return store.snapshot().refused.at(-1)?.key ?? -1
}

describe('saving an edit', () => {
  test('changes the note, and leaves nothing of the edit behind', () => {
    const { store, note, edit } = editing()
    store.setEdit({ ...edit, text: 'as it is' })
    expect(saveEdit(store, edit, ' as it is ')).toEqual({ ok: true, isOwn: false })
    expect(store.snapshot().notes.get(note.id)).toMatchObject({ isQueued: true, note: { text: 'as it is', project: CC } })
    expect(store.edit()).toBeNull()
  })

  test('with nothing changed sends nothing', () => {
    const { store, note, edit } = editing()
    store.setEdit(edit)
    expect(isChanged(edit, 'as it was\n')).toBe(false)
    expect(saveEdit(store, edit, 'as it was\n')).toEqual({ ok: true, isOwn: false })
    expect(store.snapshot().queued).toBe(0)
    expect(store.snapshot().notes.get(note.id)?.note.updated).toBe(note.updated)
    expect(store.edit()).toBeNull()
  })

  test('of a note that has other text by now makes a new one', () => {
    const { store, note, edit } = editing()
    store.setEdit({ ...edit, text: 'mine' })
    pull(store, later(note, { text: 'theirs' }))
    expect(saveEdit(store, edit, 'mine')).toEqual({ ok: true, isOwn: true })
    expect(texts(store).sort()).toEqual(['mine', 'theirs'])
    expect(store.edit()).toBeNull()
  })

  test('of a note deleted meanwhile keeps what was typed, in its project', () => {
    const { store, note, edit } = editing()
    store.setEdit({ ...edit, text: 'mine' })
    pull(store, later(note, { deleted: true }))
    expect(saveEdit(store, edit, 'mine')).toEqual({ ok: true, isOwn: true })
    expect(texts(store)).toEqual(['mine'])
    expect(store.unsent(9, 1e6)).toMatchObject([{ note: { text: 'mine', project: CC } }])
    expect(store.edit()).toBeNull()
  })

  test('keeps what else changed meanwhile', () => {
    const { store, note, edit } = editing()
    pull(store, later(note, { status: 'archived', project: null }))
    expect(saveEdit(store, edit, 'mine')).toEqual({ ok: true, isOwn: false })
    expect(store.snapshot().notes.get(note.id)?.note).toMatchObject({ text: 'mine', status: 'archived', project: null })
  })

  test('that is too long leaves the edit and the note as they were', () => {
    const { store, note, edit } = editing()
    const text = 'x'.repeat(70_000)
    store.setEdit({ ...edit, text })
    expect(saveEdit(store, edit, text)).toEqual({ ok: false, reason: TOO_LONG })
    expect(store.edit()?.text).toBe(text)
    // Nor as a new note, however long the hub's copy is.
    pull(store, later(note, { text: 'y'.repeat(80_000) }))
    expect(saveEdit(store, edit, text)).toEqual({ ok: false, reason: TOO_LONG })
    expect(store.snapshot().queued).toBe(0)
  })

  test('of a refused note sends it again', () => {
    const store = memoryStore()
    const key = refusing(store, 'refused')
    const edit = startEdit(store, { refused: key })
    if (!edit) throw new Error('nothing to edit')
    expect(edit).toMatchObject({ text: 'refused', refused: key })
    store.setEdit({ ...edit, text: 'better' })
    expect(saveEdit(store, edit, 'better')).toEqual({ ok: true, isOwn: false })
    expect(store.snapshot()).toMatchObject({ queued: 1, refused: [] })
    expect(texts(store)).toEqual(['better'])
    expect(store.edit()).toBeNull()
  })
})

describe('starting an edit', () => {
  test('goes on with the one that was left, and only that one', () => {
    const { store, note, edit } = editing()
    const other = noteOf({ text: 'other' })
    pull(store, other)
    store.setEdit({ ...edit, text: 'half' })
    expect(startEdit(store, {})?.text).toBe('half')
    expect(startEdit(store, { id: note.id })?.text).toBe('half')
    expect(startEdit(store, { id: other.id })?.text).toBe('other')
    const key = refusing(store, 'refused')
    expect(startEdit(store, { refused: key })?.text).toBe('refused')
  })

  test('there is none for a note that is gone', () => {
    const { store, note } = editing()
    pull(store, later(note, { deleted: true }))
    expect(startEdit(store, { id: note.id })).toBeNull()
    expect(startEdit(store, { id: 'nothing' })).toBeNull()
    expect(startEdit(store, { refused: 99 })).toBeNull()
    expect(startEdit(store, {})).toBeNull()
  })
})

describe('an edit that was not saved', () => {
  test('is there after a kill, with the note it began from', () => {
    const files = filesIn(tempDir())
    const { store, note, edit } = editing(openStore(files.open(MAIN), options()))
    const typing = openDraft(store.setEdit, () => {})
    typing.keep({ ...edit, text: 'half' })
    typing.flush()
    store.close()
    const again = openNotes(files, options())
    expect(again.edit()).toEqual({ text: 'half', note, refused: null })
  })

  test('comes out of a damaged file, still naming its refusal; one that cannot be read does not stop the app', () => {
    const files = filesIn(tempDir())
    const store = openNotes(files, options())
    refusing(store, 'first')
    const key = refusing(store, 'second')
    store.discard(key - 1)
    const edit = startEdit(store, { refused: key })
    if (!edit) throw new Error('nothing to edit')
    store.setEdit({ ...edit, text: 'better' })
    store.setDraft({ text: 'typed', project: null })
    store.close()
    // Reports damage once, as SQLite would.
    const damaged = (change: (db: ReturnType<typeof files.open>) => void) => {
      const db = files.open(MAIN)
      change(db)
      db.close()
      let isFirst = true
      const opened = openNotes(
        {
          ...files,
          open: name => {
            const real = files.open(name)
            if (name !== MAIN || !isFirst) return real
            isFirst = false
            return {
              ...real,
              all: <Row>(sql: string, ...values: (string | number | null)[]) => {
                if (sql.includes('quick_check')) throw new Error('database disk image is malformed')
                return real.all<Row>(sql, ...values)
              },
            }
          },
        },
        options(),
      )
      return opened
    }
    const recovered = damaged(() => {})
    const left = startEdit(recovered, {})
    expect(left).toMatchObject({ text: 'better', refused: key })
    expect(recovered.snapshot().refused.map(item => item.key)).toEqual([key])
    recovered.close()
    const broken = damaged(db => db.run("UPDATE meta SET value = '{\"te' WHERE key IN ('edit', 'draft')"))
    expect([broken.edit(), broken.draft()]).toEqual([null, null])
    broken.close()
  })

  test('does not go to another hub', () => {
    const store = memoryStore()
    store.moveTo('https://a')
    const { edit } = editing(store)
    store.setEdit({ ...edit, text: 'half' })
    store.moveTo('https://b', true)
    expect(store.edit()).toBeNull()
  })
})
