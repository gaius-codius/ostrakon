import { useCallback, useRef, useState } from 'react'
import { Alert } from 'react-native'

import type { Paired } from '../notes/pairing'
import { usePhone } from './use-phone'

export const countOf = (count: number) => `${count} note${count === 1 ? '' : 's'}`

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

// Connecting to the hub that `getting` comes back with. Another hub than now takes the notes with it,
// so any that only this phone has are asked about first. `run` resolves true once it's connected.
export const useConnect = () => {
  const { hub } = usePhone()
  const [isBusy, setIsBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const isRunning = useRef(false)
  const run = useCallback(
    async (getting: () => Promise<Paired>) => {
      if (isRunning.current) return false
      isRunning.current = true
      setIsBusy(true)
      setProblem('')
      try {
        const got = await getting()
        if (!got.ok) {
          setProblem(got.reason)
          return false
        }
        let moved = hub.connect(got.connection)
        if (!moved.ok && 'unsent' in moved) {
          const isSure = await confirm('Change hubs?', `${countOf(moved.unsent)} only on this phone will be deleted.`, 'Delete and connect')
          if (!isSure) return false
          moved = hub.connect(got.connection, true)
        }
        if (!moved.ok) setProblem('reason' in moved ? moved.reason : '')
        return moved.ok
      } finally {
        isRunning.current = false
        setIsBusy(false)
      }
    },
    [hub],
  )
  return { run, isBusy, problem, setProblem }
}

export const useDisconnect = () => {
  const { hub, store } = usePhone()
  return async () => {
    const unsent = store.onlyHere()
    const isSure = await confirm(
      'Disconnect from this hub?',
      unsent > 0 ? `${countOf(unsent)} only on this phone will be deleted. The rest stay on the hub.` : 'The notes leave this phone and stay on the hub.',
      'Disconnect',
    )
    if (!isSure) return
    const left = hub.disconnect(true)
    if (!left.ok && 'reason' in left) Alert.alert('Not disconnected', left.reason)
  }
}
