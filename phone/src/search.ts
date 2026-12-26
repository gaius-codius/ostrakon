// Searching the open notes: by their text or their project's name, as the web app does (SPEC §9.3).
import type { Group } from './list'

export type Piece = { text: string; isHit: boolean }

// iPhone's keyboard types curly quotes where a laptop's types straight ones.
const plainOf = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase()

export const wordsOf = (typed: string) => plainOf(typed.trim())

// `words` as `wordsOf` gives them, here and below.
export const matching = (groups: readonly Group[], words: string): Group[] => {
  if (words === '') return [...groups]
  return groups.flatMap(group => {
    // Together, as the web app matches them: words that run from a note's end into its project's name.
    const rows = group.rows.filter(({ note }) => plainOf(`${note.text} ${group.name}`).includes(words))
    return rows.length > 0 ? [{ ...group, rows }] : []
  })
}

// Where each match starts and ends in the text. A few letters get longer in lower case (İ), so a
// place in the one isn't always the same place in the other.
const hitsIn = (text: string, words: string): [number, number][] => {
  if (words === '') return []
  const plain = plainOf(text)
  let from = (at: number) => at
  if (plain.length !== text.length) {
    const starts: number[] = []
    let at = 0
    for (const letter of text) {
      for (let i = plainOf(letter).length; i > 0; i--) starts.push(at)
      at += letter.length
    }
    starts.push(at)
    from = place => starts[place] ?? at
  }
  const hits: [number, number][] = []
  for (let at = plain.indexOf(words); at >= 0; at = plain.indexOf(words, at + words.length)) hits.push([from(at), from(at + words.length)])
  return hits
}

// A row shows three lines. A first match further in than `FAR` may not be on them, so the text then
// starts just before it. `MOST` is more than three lines hold.
const FAR = 60
const LEAD = 24
const MOST = 400

const startOf = (text: string, hit: number) => {
  if (hit <= FAR && !text.slice(0, hit).includes('\n')) return 0
  const near = text.slice(Math.max(0, hit - LEAD), hit)
  // From the start of its line or of a word, if there's one that near.
  const line = near.lastIndexOf('\n')
  if (line >= 0) return hit - near.length + line + 1
  const word = near.search(/\s\S/)
  return word >= 0 ? hit - near.length + word + 1 : hit
}

// A note's text as a search shows it: in pieces, those that match apart, and from near the first one.
export const piecesOf = (text: string, words: string): Piece[] => {
  const hits = hitsIn(text, words)
  const start = hits[0] ? startOf(text, hits[0][0]) : 0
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
