// Keeps what's being typed: after a pause, and at once when asked (the app leaves the screen). One that
// couldn't be stored is held and tried again, and `say` hears whether the last try worked.

// Long enough that typing isn't held up by a write per letter.
const PAUSE_MS = 400

// `store`: puts it in the database, and says whether that worked.
export const openDraft = <T>(store: (typed: T) => boolean, say: (isKept: boolean) => void, pause = PAUSE_MS) => {
  let waiting: { typed: T } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let isOver = false
  const flush = () => {
    clearTimeout(timer)
    if (waiting === null) return
    const isKept = store(waiting.typed)
    if (isKept) waiting = null
    say(isKept)
  }
  return {
    keep: (typed: T) => {
      if (isOver) return
      waiting = { typed }
      clearTimeout(timer)
      timer = setTimeout(flush, pause)
    },
    // Once saved, the note's own transaction has taken what was typed away: an older one mustn't come back.
    drop: () => {
      clearTimeout(timer)
      waiting = null
      say(true)
    },
    // For good: a key or a correction that arrives as the page goes away isn't stored again.
    end: () => {
      clearTimeout(timer)
      waiting = null
      isOver = true
    },
    flush,
  }
}
