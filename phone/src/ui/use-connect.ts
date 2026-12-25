import { useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Alert, Platform } from 'react-native'

import type { Ask } from '../notes/connecting'
import type { Scanned } from '../notes/pairing'
import { usePhone } from './use-phone'

export const countOf = (count: number) => `${count} note${count === 1 ? '' : 's'}`
export const hostOf = (address: string) => address.replace(/^https:\/\//, '')

// VoiceOver doesn't follow a text that changes by itself, as TalkBack does.
export const useAnnounced = (text: string) => {
  useEffect(() => {
    if (Platform.OS === 'ios' && text !== '') AccessibilityInfo.announceForAccessibility(text)
  }, [text])
}

const confirm = (title: string, message: string, action: string) =>
  new Promise<boolean>(resolve => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: action, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })

const goes = (unsent: number) => (unsent > 0 ? `${countOf(unsent)} only on this phone will be deleted.` : '')

const askToLeave: Ask = ({ from, to, unsent }) =>
  confirm(
    'Change hubs?',
    `From ${hostOf(from)} to ${hostOf(to)}. ${goes(unsent) || "The first hub's notes leave this phone."}`,
    unsent > 0 ? 'Delete and change' : 'Change',
  )

// Pairing from a screen; leaving the screen ends it. Null while another run is under way.
export const useConnect = () => {
  const { connecting } = usePhone()
  const [isBusy, setIsBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const cancel = useRef<(() => void) | null>(null)
  useAnnounced(isBusy ? 'Connecting…' : problem)
  useEffect(() => () => cancel.current?.(), [])
  const run = useCallback(
    async (found: Scanned) => {
      if (cancel.current) return null
      const started = connecting.start(found, askToLeave)
      cancel.current = started.cancel
      setIsBusy(true)
      setProblem('')
      const outcome = await started.outcome
      cancel.current = null
      setIsBusy(false)
      if (outcome.kind === 'failed') setProblem(outcome.reason)
      return outcome
    },
    [connecting],
  )
  return { run, isBusy, problem, setProblem }
}

export const useDisconnect = () => {
  const { hub, store } = usePhone()
  return async () => {
    let agreed = store.onlyHere()
    for (;;) {
      const rest = store.hasAll() ? 'The rest stay on the hub.' : "This phone hasn't finished checking that the hub has the rest."
      const all = store.hasAll()
        ? 'The notes leave this phone and stay on the hub.'
        : `The notes leave this phone. It hasn't finished checking that the hub has them all.`
      if (!(await confirm('Disconnect from this hub?', agreed > 0 ? `${goes(agreed)} ${rest}` : all, 'Disconnect'))) return
      const left = hub.disconnect(agreed)
      if (left.ok) return
      if ('reason' in left) {
        Alert.alert('Not disconnected', left.reason)
        return
      }
      // More would go than was agreed to: ask again.
      agreed = left.unsent
    }
  }
}
