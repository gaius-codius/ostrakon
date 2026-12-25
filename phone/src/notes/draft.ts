// Keeps what's being typed: after a pause, and at once when asked (the app leaves the screen). One that
// couldn't be stored is held and tried again, and `say` hears whether the last try worked.

import type { Draft, Store } from './store'

// Long enough that typing isn't held up by a write per letter.
const PAUSE_MS = 400

export const openDraft = (store: Pick<Store, 'setDraft'>, say: (isKept: boolean) => void, pause = PAUSE_MS) => {
  let waiting: Draft | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(timer)
    if (waiting === null) return
    const isKept = store.setDraft(waiting)
    if (isKept) waiting = null
    say(isKept)
  }
  return {
    keep: (draft: Draft) => {
      waiting = draft
      clearTimeout(timer)
      timer = setTimeout(flush, pause)
    },
    // Once saved, the note's own transaction has taken the draft away: an older one mustn't come back.
    drop: () => {
      clearTimeout(timer)
      waiting = null
      say(true)
    },
    flush,
  }
}
