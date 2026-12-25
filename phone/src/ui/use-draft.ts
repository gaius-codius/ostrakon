import { useCallback, useEffect, useRef } from 'react'
import { AppState } from 'react-native'

import type { Draft, Store } from '../notes/store'

// Long enough that typing isn't held up by a write per letter.
const PAUSE_MS = 400

// Keeps what's being typed: after a pause, and at once when the app leaves the screen.
export const useDraft = (store: Store) => {
  const waiting = useRef<{ draft: Draft; timer: ReturnType<typeof setTimeout> } | null>(null)
  const flush = useCallback(() => {
    if (!waiting.current) return
    clearTimeout(waiting.current.timer)
    store.setDraft(waiting.current.draft)
    waiting.current = null
  }, [store])
  useEffect(() => {
    const follow = AppState.addEventListener('change', state => {
      if (state !== 'active') flush()
    })
    return () => {
      follow.remove()
      flush()
    }
  }, [flush])
  const keep = useCallback(
    (draft: Draft) => {
      if (waiting.current) clearTimeout(waiting.current.timer)
      waiting.current = { draft, timer: setTimeout(flush, PAUSE_MS) }
    },
    [flush],
  )
  // Once saved, the note's own transaction has taken the draft away: an older one mustn't come back.
  const drop = useCallback(() => {
    if (waiting.current) clearTimeout(waiting.current.timer)
    waiting.current = null
  }, [])
  return { keep, drop }
}
