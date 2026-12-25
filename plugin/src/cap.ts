// The longest note text ostrakon takes, in UTF-8 bytes: `ostrakon jot` and the hub refuse longer
// text, so a pasted log doesn't reach every machine and the phone. The phone app reads it from here;
// the web app (server/public/app.js) keeps its own copy of the number.
export const MAX_BYTES = 64 * 1024
export const TOO_LONG = `too long: a note holds at most ${MAX_BYTES / 1024} KB`

export const bytesOf = (text: string) => new TextEncoder().encode(text).length

// Whether `text` is over the cap for a note whose stored text is `before` (none for a new note). A
// note already over it (from before the cap) may keep its text or shrink, never grow, so a machine
// that holds it can still sync.
export const isTooLong = (text: string, before?: string) => {
  const size = bytesOf(text)
  if (size <= MAX_BYTES) return false
  return before === undefined || size > Math.max(MAX_BYTES, bytesOf(before))
}
