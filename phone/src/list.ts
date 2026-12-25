// What the list shows, from the notes on the phone: open notes grouped and ordered as the web app has
// them (SPEC §9.3), and the projects a note can go to.
import type { Note, NoteProject } from '../../plugin/types'
import type { Shown } from './notes/store'
import type { Place } from './places'

export type Group = { key: string | null; name: string; rows: Shown[] }
// `last`: the project the phone last filed a note under.
export type List = { groups: Group[]; places: Place[]; projects: ReadonlyMap<string, NoteProject>; last: string | null }

const newestFirst = (a: Note, b: Note) => Date.parse(b.updated) - Date.parse(a.updated) || (a.id < b.id ? 1 : -1)

export const listOf = (notes: ReadonlyMap<string, Shown>): List => {
  const kept = [...notes.values()].filter(({ note }) => !note.deleted).sort((a, b) => newestFirst(a.note, b.note))
  // By the latest note of each, archived ones too: a project with nothing open can still be filed under.
  const projects = new Map<string, NoteProject>()
  const names = new Map<string, number>()
  let latest: Note | undefined
  for (const { note } of kept) {
    if (!note.project) continue
    if (!projects.has(note.project.key)) {
      projects.set(note.project.key, note.project)
      names.set(note.project.name, (names.get(note.project.name) ?? 0) + 1)
    }
    if (note.by === 'phone' && (!latest || Date.parse(note.created) > Date.parse(latest.created))) latest = note
  }
  // Two projects of one name go by their keys.
  const nameOf = (project: NoteProject) => ((names.get(project.name) ?? 0) > 1 ? project.key.replace(/^path:/, '') : project.name)

  const groups = new Map<string | null, Group>()
  for (const shown of kept) {
    if (shown.note.status !== 'open') continue
    const key = shown.note.project?.key ?? null
    const project = key === null ? undefined : projects.get(key)
    const group = groups.get(key)
    if (group) group.rows.push(shown)
    else groups.set(key, { key, name: project ? nameOf(project) : 'unfiled', rows: [shown] })
  }
  const unfiled = groups.get(null)
  groups.delete(null)
  return {
    groups: unfiled ? [...groups.values(), unfiled] : [...groups.values()],
    places: [...projects.values()].map(project => ({ key: project.key, name: nameOf(project), open: groups.get(project.key)?.rows.length ?? 0 })),
    projects,
    last: latest?.project?.key ?? null,
  }
}
