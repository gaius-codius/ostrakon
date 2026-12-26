// Editing a note: what the editor starts with, and what saving it does.
import type { Edit, Store } from './store'

// One left from before the app was killed goes on where it was. With nothing asked for, that's the
// one meant. Null when the note isn't there to edit.
export const startEdit = (store: Pick<Store, 'edit' | 'snapshot'>, asked: { id?: string; refused?: number }): Edit | null => {
  const left = store.edit()
  if (asked.id === undefined && asked.refused === undefined) return left
  const isLeft = left && (asked.refused === undefined ? left.refused === null && left.note.id === asked.id : left.refused === asked.refused)
  if (isLeft) return left
  const { notes, refused } = store.snapshot()
  const note = asked.refused === undefined ? notes.get(asked.id ?? '')?.note : refused.find(item => item.key === asked.refused)?.note
  return note && !note.deleted ? { text: note.text, note, refused: asked.refused ?? null } : null
}

export const isChanged = ({ note }: Edit, text: string) => text.trim() !== note.text.trim()

// `isOwn`: the note has changed meanwhile, or isn't here, so what was typed is a new note.
export type Saved = { ok: true; isOwn: boolean } | { ok: false; reason: string }

export const saveEdit = (store: Pick<Store, 'change' | 'retry' | 'setEdit'>, edit: Edit, text: string): Saved => {
  // As it was: nothing to send, and its age stays. A refused note is sent again all the same.
  if (edit.refused === null && !isChanged(edit, text)) {
    store.setEdit(null)
    return { ok: true, isOwn: false }
  }
  const kept = edit.refused === null ? store.change(edit.note.id, { text }, edit.note) : store.retry(edit.refused, text, edit.note)
  return kept.ok ? { ok: true, isOwn: kept.note.id !== edit.note.id } : kept
}
