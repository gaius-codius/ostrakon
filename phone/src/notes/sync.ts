// Keeps the phone and one hub the same (SPEC §9.6): sends what's in the outbox, and waits on the hub
// for what changes elsewhere. Every answer goes to the store in one step, and what couldn't be sent
// stays in the outbox, so it can be stopped or killed anywhere and picks up from there.

import { type HubClient, MOST_NOTES, Trouble, TurnedDown, Unauthorized } from './hub'
import { openListeners } from './listeners'
import { CANT_SAVE, type Store, StorageError } from './store'

const WAIT_S = 25
// Per push: well under what the hub takes (500), and small enough for a slow connection and for a
// proxy's size limit.
const MOST = 200
const MOST_BYTES = 256 * 1024

export type Pace = { first: number; most: number }

// `isOnline`: null until the hub has answered or failed to. `problem`: what to say, '' for nothing.
export type SyncStatus = { isOnline: boolean | null; needsToken: boolean; problem: string }

export const openSync = (store: Store, hub: HubClient, { first, most }: Pace = { first: 1000, most: 30_000 }) => {
  let status: SyncStatus = { isOnline: null, needsToken: false, problem: '' }
  const listeners = openListeners()
  const say = (next: Partial<SyncStatus>) => {
    const now = { ...status, ...next }
    if (now.isOnline === status.isOnline && now.needsToken === status.needsToken && now.problem === status.problem) return
    status = now
    listeners.tell()
  }

  let isStopped = false
  let isAwake = false
  let isPushing = false
  let failures = 0
  let room = MOST
  let retry: ReturnType<typeof setTimeout> | undefined
  // The pull under way. Each wake starts another and ends the last.
  let pulling: AbortController | undefined

  const backoff = (count: number) => Math.min(first * 2 ** count, most)

  const failed = (error: unknown) => {
    if (error instanceof Unauthorized) {
      // Nothing gets through until there's a new token, so nothing is tried until then or the next wake.
      pulling?.abort()
      say({ isOnline: true, needsToken: true, problem: '' })
    } else if (error instanceof StorageError) say({ isOnline: true, problem: CANT_SAVE })
    else say({ isOnline: false, problem: error instanceof Trouble || error instanceof TurnedDown ? error.message : '' })
  }

  // One push at a time, until the outbox is empty.
  const push = async () => {
    if (isStopped || isPushing || status.needsToken) return
    isPushing = true
    clearTimeout(retry)
    try {
      for (;;) {
        const batch = store.unsent(room, MOST_BYTES)
        if (batch.length === 0) return
        try {
          const answer = await hub.push(batch.map(({ note }) => note))
          if (isStopped) return
          if (store.settle(batch, answer) === 0) throw new Trouble('the hub answered without the notes it was sent')
        } catch (error) {
          if (isStopped) return
          // One that's answered with an error of its own waits behind the others from now on.
          if (error instanceof Trouble && batch.length === 1 && batch[0]) store.stepAside(batch[0])
          if (!(error instanceof TurnedDown)) throw error
          // Which note it was about isn't said, so fewer are sent until there's only one it can be.
          if (batch.length === 1 && batch[0]) store.refuse(batch[0], error.message)
          else {
            room = Math.ceil(batch.length / 2)
            continue
          }
        }
        failures = 0
        room = Math.min(MOST, room * 2)
        say({ isOnline: true, problem: '' })
      }
    } catch (error) {
      failed(error)
      // A batch that's too much for this connection gets smaller each time.
      room = Math.max(1, Math.ceil(room / 2))
      if (isAwake && !status.needsToken) retry = setTimeout(push, backoff(failures))
      failures += 1
    } finally {
      isPushing = false
    }
  }

  const pull = async () => {
    pulling?.abort()
    const mine = new AbortController()
    pulling = mine
    const isOver = () => isStopped || mine.signal.aborted
    const sleep = (ms: number) =>
      new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms)
        mine.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    // The first answer comes at once, to know that the hub is there.
    let wait = 0
    let misses = 0
    // Notes per answer: fewer after each miss, for a connection too slow for a whole page.
    let limit = MOST_NOTES
    while (!isOver()) {
      try {
        store.catchUp()
        const since = store.cursor()
        const asked = Date.now()
        const page = await hub.pull(since, store.isRebuilding() ? 0 : wait, { limit, patience: Math.min(4, 2 ** misses), signal: mine.signal })
        if (isOver()) return
        const isTaken = store.pulled(since, page)
        misses = 0
        limit = Math.min(MOST_NOTES, limit * 2)
        say({ isOnline: true, problem: '' })
        push()
        // An answer that should have waited and didn't: something between is cutting it short.
        if (isTaken && wait > 0 && page.cursor === since && Date.now() - asked < first) await sleep(first)
        wait = WAIT_S
      } catch (error) {
        if (isOver()) return
        failed(error)
        if (isOver()) return
        await sleep(backoff(misses))
        misses += 1
        limit = Math.max(1, Math.floor(limit / 2))
        wait = 0
      }
    }
  }

  // A change the person made goes out at once.
  const unsubscribe = store.subscribe(() => {
    if (isAwake && !isPushing && store.snapshot().queued > 0 && failures === 0) push()
  })

  return {
    status: () => status,
    subscribe: listeners.add,
    // The app is in front: try everything now, whatever failed before.
    wake: () => {
      if (isStopped) return
      isAwake = true
      failures = 0
      say({ needsToken: false })
      pull()
      push()
    },
    // The app is out of sight. A push under way may finish.
    rest: () => {
      isAwake = false
      clearTimeout(retry)
      pulling?.abort()
    },
    // For good: no answer still on its way changes anything after this.
    stop: () => {
      isStopped = true
      isAwake = false
      clearTimeout(retry)
      pulling?.abort()
      unsubscribe()
      listeners.clear()
    },
  }
}

export type Sync = ReturnType<typeof openSync>
