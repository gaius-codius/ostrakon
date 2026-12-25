// Pairing from start to end: asks before notes would go, trades the code or tries the token, and
// connects. One at a time in the whole app: starting another, or leaving the screen, ends the one
// before it, which then changes nothing.

import type { HubLink } from './connection'
import type { Paired, Scanned } from './pairing'

// `declined`: the person said no. `gone`: they left, or started another.
export type Outcome = { kind: 'connected' | 'declined' | 'gone' } | { kind: 'failed'; reason: string }
// Asked before another hub takes the place of this one: `unsent` notes are only on this phone and would go.
export type Leaving = { from: string; to: string; unsent: number }
export type Ask = (leaving: Leaving) => Promise<boolean>

const WENT_WRONG = "Couldn't connect. Try again."

export const openConnecting = (hub: HubLink, get: (found: Scanned) => Promise<Paired>, unsent: () => number) => {
  let current: object | undefined
  const start = (found: Scanned, ask: Ask) => {
    const mine = {}
    current = mine
    const isGone = () => current !== mine
    const run = async (): Promise<Outcome> => {
      let agreed = 0
      const link = hub.link()
      // Before the code is used up: it works once.
      if (link.kind !== 'none' && link.address !== found.address) {
        agreed = unsent()
        const isSure = await ask({ from: link.address, to: found.address, unsent: agreed })
        if (isGone()) return { kind: 'gone' }
        if (!isSure) return { kind: 'declined' }
      }
      const got = await get(found)
      if (isGone()) return { kind: 'gone' }
      if (!got.ok) return { kind: 'failed', reason: got.reason }
      for (;;) {
        const now = hub.link()
        const moved = hub.connect(got.connection, agreed)
        if (moved.ok) return { kind: 'connected' }
        if ('reason' in moved) return { kind: 'failed', reason: moved.reason }
        agreed = moved.unsent
        const isSure = await ask({ from: now.kind === 'none' ? '' : now.address, to: found.address, unsent: agreed })
        if (isGone()) return { kind: 'gone' }
        if (!isSure) return { kind: 'declined' }
      }
    }
    const cancel = () => {
      if (current === mine) current = undefined
    }
    return {
      outcome: run()
        // The database couldn't be read.
        .catch((): Outcome => (isGone() ? { kind: 'gone' } : { kind: 'failed', reason: WENT_WRONG }))
        .finally(cancel),
      cancel,
    }
  }
  return { start }
}

export type Connecting = ReturnType<typeof openConnecting>
