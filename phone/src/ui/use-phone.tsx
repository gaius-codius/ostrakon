import { createContext, type ReactNode, useContext, useSyncExternalStore } from 'react'

import type { Phone } from '../notes/phone'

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
  const { hub } = usePhone()
  return { link: useSyncExternalStore(hub.subscribe, hub.link), status: useSyncExternalStore(hub.subscribe, hub.status) }
}
