import { describe, expect, test } from 'bun:test'

import { type Group, listOf } from './list'
import { noteOf } from './notes/testing'
import { matching, piecesOf, wordsOf } from './search'

const project = (name: string) => ({ key: `github.com/example/${name}`, name, path: '' })
const { groups } = listOf(
  new Map(
    [
      noteOf({ text: 'check the Cache test', project: project('cc') }),
      noteOf({ text: 'rename the helpers', project: project('cc') }),
      noteOf({ text: "it doesn't start", project: project('nota') }),
      noteOf({ text: 'an old cache', project: project('nota'), status: 'archived' }),
      noteOf({ text: 'loose cache', project: null }),
    ].map(note => [note.id, { note, isQueued: false }]),
  ),
)
const found = (typed: string) => matching(groups, wordsOf(typed)).map(({ name, rows }: Group) => [name, ...rows.map(({ note }) => note.text).sort()])
// The pieces as one string, with the matches in brackets.
const drawn = (text: string, typed: string) =>
  piecesOf(text, wordsOf(typed))
    .map(piece => (piece.isHit ? `[${piece.text}]` : piece.text))
    .join('')

describe('what a search finds', () => {
  test('open notes with the words in their text, in any case, under their projects', () => {
    expect(found(' CACHE ').sort()).toEqual([
      ['cc', 'check the Cache test'],
      ['unfiled', 'loose cache'],
    ])
  })

  test("every open note of a project with the words in its name, and unfiled's", () => {
    expect(found('cc')).toEqual([['cc', 'check the Cache test', 'rename the helpers']])
    expect(found('unfiled')).toEqual([['unfiled', 'loose cache']])
    expect(found('helpers cc')).toEqual([['cc', 'rename the helpers']])
  })

  test('everything open while nothing is typed, and nothing when nothing matches', () => {
    expect(matching(groups, wordsOf('  '))).toEqual(groups)
    expect(found('nowhere')).toEqual([])
  })

  test('curly quotes and straight ones are the same', () => {
    expect(found('doesn’t')).toEqual([['nota', "it doesn't start"]])
    expect(drawn('say “hi” now', '"hi"')).toBe('say [“hi”] now')
  })
})

describe('how a match is shown', () => {
  test('every place it matches is marked, in the note’s own letters', () => {
    expect(drawn('Cache the cache', 'cache')).toBe('[Cache] the [cache]')
    expect(drawn('cachecache', 'cache')).toBe('[cache][cache]')
  })

  test('a note found by its project, or with nothing typed, is shown from its start', () => {
    expect(drawn('rename the helpers', 'cc')).toBe('rename the helpers')
    expect(drawn('rename the helpers', '')).toBe('rename the helpers')
  })

  test('letters that get longer in lower case don’t move the marks', () => {
    expect(drawn('İİİ cache İ', 'cache')).toBe('İİİ [cache] İ')
    expect(drawn('😀İ cache', 'cache')).toBe('😀İ [cache]')
    expect(drawn('İstanbul', 'i')).toBe('[İ]stanbul')
    expect(drawn('ab İ', 'b i')).toBe('a[b İ]')
  })

  test('a match far into the text is shown from just before it', () => {
    expect(drawn(`${'word '.repeat(40)}then the cache broke`, 'cache')).toBe('…word word then the [cache] broke')
  })

  test('in larger text, sooner', () => {
    const text = `${'word '.repeat(8)}then cache`
    expect(piecesOf(text, 'cache').map(piece => piece.text)).toEqual([`${'word '.repeat(8)}then `, 'cache'])
    expect(piecesOf(text, 'cache', 3)[0]).toEqual({ text: '…', isHit: false })
  })

  test('a match on a later line is shown from the start of its line', () => {
    expect(drawn('Title\n\nthe cache', 'cache')).toBe('…the [cache]')
    expect(drawn('cache\nthen cache', 'cache')).toBe('[cache]\nthen [cache]')
  })

  test('a match in one long word is shown from itself', () => {
    expect(drawn(`${'x'.repeat(90)}cache`, 'cache')).toBe('…[cache]')
  })

  test('a long note is cut, also one that matches everywhere', () => {
    const pieces = piecesOf('a '.repeat(30_000), 'a')
    expect(pieces.map(piece => piece.text).join('').length).toBeLessThanOrEqual(401)
    expect(pieces.at(-1)?.text.endsWith('…')).toBe(true)
  })

  test('a match longer than a row is still marked whole', () => {
    const long = 'y'.repeat(600)
    expect(piecesOf(`${long} end`, long)[0]).toEqual({ text: long, isHit: true })
  })
})
