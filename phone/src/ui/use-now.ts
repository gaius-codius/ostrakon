import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

// The time that ages and dates are counted from: again each minute, and when the app comes back.
export const useNow = () => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, 60_000)
    const back = AppState.addEventListener('change', state => {
      if (state === 'active') tick()
    })
    return () => {
      clearInterval(timer)
      back.remove()
    }
  }, [])
  return now
}
