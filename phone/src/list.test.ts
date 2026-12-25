import { describe, expect, test } from 'bun:test'

import type { Note } from '../../plugin/types'
import { listOf } from './list'
import { noteOf } from './notes/testing'

const project = (name: string, key = `github.com/example/${name}`) => ({ key, name, path: '' })
const at = (minute: number) => new Date(Date.parse('2026-12-26T08:00:00.000Z') + minute * 60_000).toISOString()
const list = (...notes: Partial<Note>[]) => listOf(new Map(notes.map(note => noteOf(note)).map(note => [note.id, { note, isQueued: false }])))
const drawn = ({ groups }: ReturnType<typeof listOf>) => groups.map(({ name, rows }) => [name, ...rows.map(({ note }) => note.text)])

describe('the list', () => {
  test('groups open notes by project, latest first, unfiled last', () => {
    expect(
      drawn(
        list(
          { text: 'old', project: project('cc'), updated: at(1) },
          { text: 'loose', project: null, updated: at(9) },
          { text: 'other', project: project('nota'), updated: at(5) },
          { text: 'new', project: project('cc'), updated: at(7) },
        ),
      ),
    ).toEqual([
      ['cc', 'new', 'old'],
      ['nota', 'other'],
      ['unfiled', 'loose'],
    ])
  })

  test('leaves out what is not open', () => {
    expect(
      drawn(
        list(
          { text: 'kept' },
          { text: 'gone', deleted: true },
          ...(['archived', 'sent', 'proposed', 'dismissed'] as const).map(status => ({ status, text: status })),
        ),
      ).flat(),
    ).toEqual(['unfiled', 'kept'])
  })

  test('two projects of one name go by their keys', () => {
    const found = list({ project: project('app', 'path:/home/a/app'), updated: at(2) }, { project: project('app'), updated: at(1) })
    expect(found.groups.map(group => group.name)).toEqual(['/home/a/app', 'github.com/example/app'])
    expect(found.places.map(place => place.name)).toEqual(['/home/a/app', 'github.com/example/app'])
  })
})

describe('where a note can go', () => {
  test('every project with a note, most recently active first, with its open count', () => {
    const { places } = list(
      { project: project('cc'), updated: at(1) },
      { project: project('cc'), updated: at(2) },
      { project: project('done'), status: 'archived', updated: at(3) },
      { project: project('gone'), deleted: true, updated: at(4) },
    )
    expect(places).toEqual([
      { key: 'github.com/example/done', name: 'done', open: 0 },
      { key: 'github.com/example/cc', name: 'cc', open: 2 },
    ])
  })

  test('the last one filed under is where the phone last wrote', () => {
    const { last } = list(
      { by: 'phone', project: project('first'), created: at(1), updated: at(9) },
      { by: 'phone', project: project('second'), created: at(2), updated: at(2) },
      { by: 'phone', project: null, created: at(3) },
      { by: 'you', project: project('laptop'), created: at(4) },
    )
    expect(last).toBe('github.com/example/second')
    expect(list({ by: 'you', project: project('laptop') }).last).toBeNull()
  })
})
