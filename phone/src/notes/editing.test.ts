import { describe, expect, test } from 'bun:test'

import type { Note } from '../../../plugin/types'
import { openDraft } from './draft'
import { isChanged, saveEdit, startEdit } from './editing'
import { MAIN, openNotes } from './open'
import { openStore, type Store, TOO_LONG } from './store'
import { bunDb, filesIn, memoryStore, noteOf, options, tempDir } from './testing'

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
  test('goes on with the one that was left, also when another is asked for', () => {
    const { store, note, edit } = editing()
    const other = noteOf({ text: 'other' })
    pull(store, other)
    store.setEdit({ ...edit, text: 'half' })
    expect(startEdit(store, {})?.text).toBe('half')
    expect(startEdit(store, { id: note.id })?.text).toBe('half')
    const key = refusing(store, 'refused')
    for (const asked of [{ id: other.id }, { refused: key }]) expect(startEdit(store, asked)?.text).toBe('half')
    store.setEdit(null)
    expect(startEdit(store, { id: other.id })?.text).toBe('other')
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
    expect(broken.damage()?.isWhole).toBe(false)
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

describe('an edit that has ended', () => {
  test('is not stored again by a key that comes late', () => {
    const { store, edit } = editing()
    const typing = openDraft(store.setEdit, () => {})
    typing.keep({ ...edit, text: 'mine' })
    saveEdit(store, edit, 'mine')
    typing.end()
    typing.keep({ ...edit, text: 'mine.' })
    typing.flush()
    expect(store.edit()).toBeNull()
  })

  test('stays ended when the disk is too full to remove it, and goes with the next save', () => {
    const real = bunDb(':memory:')
    let isFull = false
    const store = openStore(
      {
        ...real,
        run: (sql, ...values) => {
          if (isFull) throw new Error('database or disk is full')
          return real.run(sql, ...values)
        },
      },
      options(),
    )
    const { note, edit } = editing(store)
    store.setEdit({ ...edit, text: 'half' })
    isFull = true
    expect(store.setEdit(null)).toBe(false)
    expect(startEdit(store, {})).toBeNull()
    expect(startEdit(store, { id: note.id })?.text).toBe('as it was')
    isFull = false
    store.write('another', null)
    expect(real.all("SELECT value FROM meta WHERE key = 'edit'")).toEqual([])
  })
})

describe('an edit whose note is not as it was', () => {
  test('never takes the place of another refused note', () => {
    const store = memoryStore()
    const edit = { text: 'mine', note: noteOf({ project: CC }), refused: 1 }
    expect(saveEdit(store, edit, 'mine')).toEqual({ ok: true, isOwn: false })
    expect(texts(store)).toEqual(['mine'])
    const other = memoryStore()
    const key = refusing(other, 'other')
    expect(saveEdit(other, { ...edit, refused: key }, 'mine').ok).toBe(true)
    expect(other.snapshot().refused).toMatchObject([{ note: { text: 'other' } }])
    expect(texts(other)).toEqual(['mine'])
  })

  test('nor of a later refusal of the same note', () => {
    const { store, note } = editing()
    const refuseChange = (text: string) => {
      store.change(note.id, { text })
      store.settle(store.unsent(1, 1e6), { run: 'run-1', notes: [], unread: [], rejected: [{ id: note.id, reason: 'no' }] })
      return store.snapshot().refused.at(-1)
    }
    const [one, two] = [refuseChange('one'), refuseChange('two')]
    if (!one || !two) throw new Error('not refused')
    // The first one's row was lost, and the second has its key.
    expect(saveEdit(store, { text: 'one, better', note: one.note, refused: two.key }, 'one, better').ok).toBe(true)
    expect(store.snapshot().refused.at(-1)?.note.text).toBe('two')
    expect(texts(store)).toContain('one, better')
  })

  test('a refused note with no other copy here takes a new id, and leaves room for one the hub may have', () => {
    const store = memoryStore()
    const note = noteOf({ text: 'mine' })
    store.restore({ key: 1, note, reason: 'no', base: null })
    const edit = startEdit(store, { refused: 1 })
    if (!edit) throw new Error('nothing to edit')
    expect(saveEdit(store, edit, 'better')).toEqual({ ok: true, isOwn: false })
    const theirs = { ...note, text: 'theirs' }
    pull(store, theirs)
    pull(store, theirs)
    expect(texts(store).sort()).toEqual(['better', 'theirs'])
  })

  test("a refused change to a hub note that isn't here is sent as a new one", () => {
    const { store, note } = editing()
    store.change(note.id, { text: 'mine' })
    store.settle(store.unsent(1, 1e6), { run: 'run-1', notes: [], unread: [], rejected: [{ id: note.id, reason: 'no' }] })
    const [item] = store.snapshot().refused
    if (!item) throw new Error('not refused')
    // As after a recovery, which keeps none of the hub's copies.
    const recovered = memoryStore()
    recovered.restore(item)
    expect(recovered.retry(item.key)).toMatchObject({ ok: true })
    expect(recovered.unsent(9, 1e6).map(sent => sent.note.id)).not.toContain(note.id)
  })

  test("one this app can't read by now keeps what was typed as a new note", () => {
    const { store, note, edit } = editing()
    store.pulled(store.cursor(), { run: 'run-1', notes: [], unread: [note.id], cursor: store.cursor() + 1 })
    expect(saveEdit(store, edit, 'mine')).toEqual({ ok: true, isOwn: true })
    expect(texts(store).sort()).toEqual(['as it was', 'mine'])
  })

  test('spaces around a note from elsewhere are not a change', () => {
    const store = memoryStore()
    const note = noteOf({ text: ' line\n' })
    pull(store, note)
    pull(store, note)
    const edit = startEdit(store, { id: note.id })
    if (!edit) throw new Error('nothing to edit')
    expect(isChanged(edit, edit.text)).toBe(false)
    expect(store.change(note.id, { text: 'line' }, note)).toMatchObject({ ok: true, note: { text: ' line\n' } })
  })
})
