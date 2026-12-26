// Searching the open notes: by their text or their project's name, as the web app does (SPEC §9.3).
import type { Note } from '../../plugin/types'
import type { Group } from './list'

export type Piece = { text: string; isHit: boolean }

// iPhone's keyboard types curly quotes where a laptop's types straight ones.
const plainOf = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase()

export const wordsOf = (typed: string) => plainOf(typed.trim())

// Kept with its note, so the next letter typed only has to look: some notes are long.
const plains = new WeakMap<Note, string>()
const plainText = (note: Note) => {
  const known = plains.get(note)
  if (known !== undefined) return known
  const plain = plainOf(note.text)
  plains.set(note, plain)
  return plain
}

// `words` as `wordsOf` gives them, here and below.
export const matching = (groups: readonly Group[], words: string): Group[] => {
  if (words === '') return [...groups]
  return groups.flatMap(group => {
    const name = plainOf(group.name)
    const isMatch = (note: Note) => {
      const plain = plainText(note)
      // Also words that run from a note's end into its project's name, as the web app has it.
      return plain.includes(words) || `${plain.slice(-words.length)} ${name}`.includes(words)
    }
    const rows = group.rows.filter(({ note }) => isMatch(note))
    return rows.length > 0 ? [{ ...group, rows }] : []
  })
}

// Where each match starts and ends in the text, up to `most` past the first. A few letters get longer
// in lower case (İ), so a place in the one isn't always the same place in the other.
const hitsIn = (text: string, words: string, most: number): [number, number][] => {
  if (words === '') return []
  const plain = plainOf(text)
  const first = plain.indexOf(words)
  if (first < 0) return []
  let startAt = (place: number) => place
  let endAt = (place: number) => place
  if (plain.length !== text.length) {
    // Which letter each place in `plain` comes from.
    const letters: [number, number][] = []
    let at = 0
    for (const letter of text) {
      for (let i = plainOf(letter).length; i > 0; i--) letters.push([at, at + letter.length])
      at += letter.length
    }
    startAt = place => letters[place]?.[0] ?? at
    endAt = place => letters[place - 1]?.[1] ?? at
  }
  const hits: [number, number][] = []
  for (let at = first; at >= 0 && at <= first + most; at = plain.indexOf(words, at + words.length)) hits.push([startAt(at), endAt(at + words.length)])
  return hits
}

// A row shows three lines. A first match further in than `FAR` may not be on them, so the text then
// starts just before it. In larger text (`scale`) less fits. `MOST` is more than three lines hold.
const FAR = 60
const LEAD = 24
const MOST = 400

const startOf = (text: string, hit: number, scale: number) => {
  if (hit <= FAR / scale && !text.slice(0, hit).includes('\n')) return 0
  const near = text.slice(Math.max(0, hit - Math.round(LEAD / scale)), hit)
  // From the start of its line or of a word, if there's one that near.
  const line = near.lastIndexOf('\n')
  if (line >= 0) return hit - near.length + line + 1
  const word = near.search(/\s\S/)
  return word >= 0 ? hit - near.length + word + 1 : hit
}

// A note's text as a search shows it: in pieces, those that match apart, and from near the first one.
export const piecesOf = (text: string, words: string, scale = 1): Piece[] => {
  const hits = hitsIn(text, words, MOST)
  const start = hits[0] ? startOf(text, hits[0][0], scale) : 0
  const end = Math.min(text.length, Math.max(start + MOST, hits[0]?.[1] ?? 0))
  const pieces: Piece[] = []
  const add = (piece: string, isHit: boolean) => {
    if (piece !== '') pieces.push({ text: piece, isHit })
  }
  if (start > 0) add('…', false)
  let at = start
  for (const [from, to] of hits) {
    if (to > end) break
    add(text.slice(at, from), false)
    add(text.slice(from, to), true)
    at = to
  }
  add(`${text.slice(at, end)}${end < text.length ? '…' : ''}`, false)
  return pieces
}
