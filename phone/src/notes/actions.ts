// What a note's actions do, each with the way to undo it. The words are the web app's (SPEC §9.3).
import type { Note, NoteProject } from '../../../plugin/types'
import type { Change, Store } from './store'

export const CHANGED_SINCE = 'Changed since; not undone'

// `undo` returns why it couldn't, or null.
export type Done = { ok: true; said: string; undo: () => string | null } | { ok: false; reason: string }

type Notes = Pick<Store, 'change' | 'snapshot'>

// An Undo puts back what a change replaced, but only while the note still shows that change: a newer
// one (from elsewhere, or another action here) is never overwritten.
const act = (store: Notes, id: string, said: string, change: Change, isStill: (note: Note) => boolean, back: Change): Done => {
  const kept = store.change(id, change)
  if (!kept.ok) return kept
  return {
    ok: true,
    said,
    undo: () => {
      const now = store.snapshot().notes.get(id)?.note
      if (!now || now.deleted || !isStill(now)) return CHANGED_SINCE
      const undone = store.change(id, back)
      return undone.ok ? null : undone.reason
    },
  }
}

const noteOf = (store: Notes, id: string) => store.snapshot().notes.get(id)?.note

export const archive = (store: Notes, id: string): Done =>
  act(store, id, 'Archived', { status: 'archived' }, now => now.status === 'archived', { status: noteOf(store, id)?.status ?? 'open' })

export const markSent = (store: Notes, id: string, now = Date.now): Done => {
  const was = noteOf(store, id)
  const sentAt = new Date(now()).toISOString()
  const isStill = (note: Note) => note.status === 'sent' && note.sentAt === sentAt
  return act(store, id, 'Marked sent', { status: 'sent', sentAt }, isStill, { status: was?.status ?? 'open', sentAt: was?.sentAt ?? null })
}

const isSame = (a: NoteProject | null, b: NoteProject | null) => a?.key === b?.key && a?.name === b?.name && a?.path === b?.path

// `name`: the project as the app shows it.
export const move = (store: Notes, id: string, project: NoteProject | null, name: string): Done =>
  act(store, id, `Moved to ${name}`, { project }, now => isSame(now.project, project), {
    project: noteOf(store, id)?.project ?? null,
  })
