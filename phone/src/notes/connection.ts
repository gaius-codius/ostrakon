// Which hub the phone is connected to, and syncing with it. The address is in the database; the token
// is in the phone's secure storage, together with the address it's for. The two can't be written in
// one step, so a token counts only while its address is the database's: killed in between, the phone
// asks to be paired again rather than show one hub's token to another.

import { type Connection, type Fetch, hubClient } from './hub'
import { openListeners } from './listeners'
import type { Store } from './store'
import { openSync, type Pace, type Sync, type SyncStatus } from './sync'

// The phone's secure storage. Any of these may throw.
export type Secrets = { get: () => string | null; set: (value: string) => void; clear: () => void }

// `unpaired`: it knows its hub but has no token for it (a new phone set up from a backup).
// `locked`: the secure storage couldn't be read. That isn't the same as holding no token, so nothing is removed.
export type Link = { kind: 'none' } | { kind: 'unpaired' | 'locked' | 'paired'; address: string }

// `unsent`: how many notes only this phone has, which would go. Nothing was changed.
export type Moved = { ok: true } | { ok: false; unsent: number } | { ok: false; reason: string }

export const NO_TOKEN = 'The hub needs its token'
export const BAD_ADDRESS = 'The hub needs an address that starts with https://'
const CANT_KEEP = "Can't save on this phone; nothing was changed"

// An address as it's kept: https, without a trailing slash, a query or a login. Null when it isn't one.
// `isHttpAllowed` is for a test hub.
export const hubAddress = (text: string, isHttpAllowed = false) => {
  try {
    const url = new URL(text.trim())
    if (url.protocol !== 'https:' && !(isHttpAllowed && url.protocol === 'http:')) return null
    if (url.host === '' || url.username !== '' || url.password !== '') return null
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

const readToken = (kept: string | null): Connection | null => {
  try {
    const value = JSON.parse(kept ?? 'null') as Partial<Connection> | null
    return typeof value?.address === 'string' && typeof value.token === 'string' && value.token !== '' ? { address: value.address, token: value.token } : null
  } catch {
    return null
  }
}

const quietly = (work: () => void) => {
  try {
    work()
  } catch {}
}

const NOT_SYNCING: SyncStatus = { isOnline: null, needsToken: false, problem: '' }

export const openConnection = (
  store: Store,
  secrets: Secrets,
  fetch: Fetch,
  { pace, isHttpAllowed = false }: { pace?: Pace; isHttpAllowed?: boolean } = {},
) => {
  let sync: Sync | undefined
  let link: Link = { kind: 'none' }
  let isAwake = false
  const listeners = openListeners()

  const stop = () => {
    sync?.stop()
    sync = undefined
  }
  // Reads which hub and token there are now, and starts syncing when they belong together.
  const load = () => {
    stop()
    const address = store.address()
    if (address === null) {
      // iOS keeps a deleted app's token: without a hub in the database, it's from before.
      quietly(secrets.clear)
      link = { kind: 'none' }
    } else {
      try {
        const kept = readToken(secrets.get())
        if (kept?.address === address) {
          link = { kind: 'paired', address }
          sync = openSync(store, hubClient(fetch, kept), pace)
          sync.subscribe(listeners.tell)
          if (isAwake) sync.wake()
        } else link = { kind: 'unpaired', address }
      } catch {
        link = { kind: 'locked', address }
      }
    }
    listeners.tell()
  }
  load()

  return {
    link: () => link,
    status: () => sync?.status() ?? NOT_SYNCING,
    subscribe: listeners.add,

    // Connects to a hub, or gives the one it has a new token, which keeps everything. Another hub
    // takes the place of this one: with notes only this phone has, only when
    // the person agreed to lose that many (`agreed`): more may have come since they were asked.
    connect: ({ address: typed, token: typedToken }: Connection, agreed = 0): Moved => {
      const address = hubAddress(typed, isHttpAllowed)
      if (address === null) return { ok: false, reason: BAD_ADDRESS }
      const token = typedToken.trim()
      if (token === '') return { ok: false, reason: NO_TOKEN }
      const from = store.address()
      const unsent = from === null || from === address ? 0 : store.onlyHere()
      if (unsent > agreed) return { ok: false, unsent }
      stop()
      let before: string | null = null
      try {
        before = secrets.get()
      } catch {}
      try {
        secrets.set(JSON.stringify({ address, token } satisfies Connection))
        store.moveTo(address, unsent > 0)
      } catch {
        const kept = before
        if (kept !== null) quietly(() => secrets.set(kept))
        load()
        return { ok: false, reason: CANT_KEEP }
      }
      load()
      return { ok: true }
    },

    // Leaves the hub. Its notes go from the phone, and up to `agreed` that are only here do too.
    disconnect: (agreed = 0): Moved => {
      const unsent = store.address() === null ? 0 : store.onlyHere()
      if (unsent > agreed) return { ok: false, unsent }
      stop()
      try {
        store.moveTo(null, unsent > 0)
      } catch {
        load()
        return { ok: false, reason: CANT_KEEP }
      }
      load()
      return { ok: true }
    },

    // The app came to the front, or left it.
    wake: () => {
      isAwake = true
      // The phone may have been locked when the token was last asked for.
      if (link.kind === 'locked') load()
      else sync?.wake()
    },
    rest: () => {
      isAwake = false
      sync?.rest()
    },
    stop,
  }
}

export type HubLink = ReturnType<typeof openConnection>
