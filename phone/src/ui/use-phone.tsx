import { createContext, type ReactNode, useContext, useSyncExternalStore } from 'react'

import type { Phone } from '../notes/phone'
import { hubState } from '../state'

const Opened = createContext<Phone | null>(null)

export const PhoneProvider = ({ phone, children }: { phone: Phone; children: ReactNode }) => <Opened.Provider value={phone}>{children}</Opened.Provider>

// The notes and the hub, for any screen.
export const usePhone = () => {
  const phone = useContext(Opened)
  if (!phone) throw new Error('no phone above this screen')
  return phone
}

export const useNotes = () => {
  const { store } = usePhone()
  return useSyncExternalStore(store.subscribe, store.snapshot)
}

export const useHub = () => {
  const { hub, store } = usePhone()
  const { queued, refused } = useNotes()
  const link = useSyncExternalStore(hub.subscribe, hub.link)
  const status = useSyncExternalStore(hub.subscribe, hub.status)
  const hasAll = useSyncExternalStore(store.subscribe, store.hasAll)
  return { link, status, hasAll, state: hubState({ link, status, queued, refused: refused.length, hasAll }) }
}
