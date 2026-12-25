import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

import { openDraft } from '../notes/draft'
import type { Store } from '../notes/store'

// What's being typed, kept as it's typed and when the app leaves the screen. `isKept` is false while
// the phone can't store it.
export const useDraft = (store: Store) => {
  const [isKept, setIsKept] = useState(true)
  const [draft] = useState(() => openDraft(store, setIsKept))
  useEffect(() => {
    const follow = AppState.addEventListener('change', state => {
      if (state !== 'active') draft.flush()
    })
    return () => {
      follow.remove()
      draft.flush()
    }
  }, [draft])
  return { keep: draft.keep, drop: draft.drop, isKept }
}
