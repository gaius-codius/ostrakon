import type { Note } from '../types'
import { cut, oneLine } from './model'

// ostrakon with nowhere to draw (SPEC §4.4): T3 Code runs Claude Code with no display, so there is
// no pane, no chips and no typing for the mod to see. What the person sends is read instead: `//` as a jot, and
// `;2` as the note of that number in the list `/jot` answers with.

export type Typed = { kind: 'jot'; text: string } | { kind: 'note'; n: number; rest: string }

// One line only for `//`: pasted code can open with a comment, and it must reach Claude. A third
// slash is a comment too. `;2` may have more after it, which goes in under the note.
export const typedOf = (prompt: string): Typed | undefined => {
  const jot = /^\/\/(?!\/)(.*)$/.exec(prompt.trimEnd())
  if (jot) return { kind: 'jot', text: (jot[1] ?? '').trim() }
  const note = /^;([1-9])(?:\s+([\s\S]*))?$/.exec(prompt.trimEnd())
  if (note) return { kind: 'note', n: Number(note[1]), rest: (note[2] ?? '').trim() }
  return undefined
}

// The notes the list numbers: this project's open ones, newest first, as the chips are.
export const listedOf = (notes: Note[], projectKey: string) =>
  notes
    .filter(note => !note.deleted && note.status === 'open' && note.project?.key === projectKey)
    .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, 9)

const WIDTH = 100

// Markdown, for a chat window. `hasKeys`: whether `;1` is read here.
export const listText = (project: string, listed: Note[], total: number, hasKeys: boolean) => {
  if (listed.length === 0) return `No open notes in ${project}. Save one with \`/jot <text>\`.`
  const rows = listed.map((note, at) => `- ${hasKeys ? `\`;${at + 1}\` ` : ''}${cut(oneLine(note.text), WIDTH)}`)
  const more = total > listed.length ? [`- … and ${total - listed.length} more`] : []
  const help = hasKeys ? ['', 'Send `;1` to give Claude that note, or `/jot <text>` to save one.'] : []
  return [`Open notes in ${project}:`, '', ...rows, ...more, ...help].join('\n')
}

// Replies to a dropped message are one line: the engine garbles a newline in a drop's reason.
export const TYPED = {
  saved: (project: string) => `✓ saved to ${project}`,
  noText: 'Nothing to save: put the note after //, or send /jot to list your notes',
  noList: 'Send /jot first: it numbers your open notes',
  noNote: (n: number) => `No open note ${n} in the last list: send /jot for a new one`,
} as const
