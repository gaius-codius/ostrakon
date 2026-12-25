// What the app asks of the hub (SPEC §9.2), over the plugin's own adapter. The adapter reads the
// answers; this holds each one to being the hub's (a Wi-Fi login page answers too), gives up on one
// that never comes, and tells apart what the sync loop treats differently.

import type { Note } from '../../../plugin/types'
import { hubAdapter } from '../../../plugin/src/sync/hub'
import type { Answer, Page } from './store'

// The hub doesn't take this phone's token.
export class Unauthorized extends Error {}
// The hub turned the whole request down: sending the same one again won't help.
export class TurnedDown extends Error {}
// Something answered, but not with what was asked for.
export class Trouble extends Error {}

export type Fetch = (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error'; cache: 'no-store'; credentials: 'omit' },
) => Promise<{ status: number; ok: boolean; text: () => Promise<string> }>

export type Connection = { address: string; token: string }

export const ASK_MS = 20_000
// Notes in one answer: the hub's own limit.
export const MOST_NOTES = 500
const MAX_REASON = 200

const sayWhy = (text: string) => {
  try {
    const { error } = JSON.parse(text) as { error?: unknown }
    return typeof error === 'string' && error !== '' ? error.slice(0, MAX_REASON) : null
  } catch {
    return null
  }
}

const idsOf = (value: unknown) =>
  Array.isArray(value) ? value.map(note => (note as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string') : []

export const hubClient = (fetch: Fetch, { address, token }: Connection, askMs = ASK_MS) => {
  // One request, given up after `ms` or when `signal` says so.
  const ask = async (ms: number, signal: AbortSignal | undefined, work: (fetch: Parameters<typeof hubAdapter>[0]) => Promise<void>) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    const timer = setTimeout(stop, ms)
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop, { once: true })
    let body: Record<string, unknown> = {}
    try {
      await work(async (url, init) => {
        // A redirect is refused: the hub never sends one, and the token isn't for anyone else.
        const response = await fetch(url, { ...init, signal: controller.signal, redirect: 'error', cache: 'no-store', credentials: 'omit' })
        const text = await response.text()
        if (response.status === 401) throw new Unauthorized('hub refused the token')
        // 413: too much for a proxy in front of the hub. Any other 4xx isn't about the notes.
        const why = sayWhy(text)
        if (response.status === 413 || (response.status === 400 && why !== null)) throw new TurnedDown(why ?? 'too large to send')
        if (!response.ok) throw new Trouble(why ?? `hub answered ${response.status}`)
        try {
          body = (JSON.parse(text) ?? {}) as Record<string, unknown>
        } catch {
          body = {}
        }
        if (typeof body.hub !== 'string' || body.hub === '' || !Array.isArray(body.notes)) throw new Trouble("that address didn't answer as a hub")
        return { status: response.status, ok: true, text }
      })
      return body
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
  }
  const unreadOf = (body: Record<string, unknown>, notes: readonly Note[]) => {
    const read = new Set(notes.map(note => note.id))
    return idsOf(body.notes).filter(id => !read.has(id))
  }

  return {
    // `patience`: how many times the usual time to allow, for a hub from before `limit`.
    pull: async (
      since: number,
      waitS: number,
      { limit = MOST_NOTES, patience = 1, signal }: { limit?: number; patience?: number; signal?: AbortSignal } = {},
    ): Promise<Page> => {
      let notes: Note[] = []
      const body = await ask(waitS * 1000 + askMs * patience, signal, async through => {
        const limited: typeof through = (url, init) => through(limit < MOST_NOTES ? `${url}&limit=${limit}` : url, init)
        notes = (await hubAdapter(limited, address, token).pull(String(since), waitS)).notes
      })
      const { cursor } = body
      if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) throw new Trouble("that address didn't answer as a hub")
      return { run: String(body.hub), notes, unread: unreadOf(body, notes), cursor }
    },
    push: async (sent: readonly Note[]): Promise<Answer> => {
      let answer: Awaited<ReturnType<ReturnType<typeof hubAdapter>['push']>> = { notes: [] }
      const body = await ask(askMs, undefined, async through => {
        answer = await hubAdapter(through, address, token).push([...sent])
      })
      // One this app can't read answers for a note only when it holds text and is as new as what was sent.
      const stamps = new Map(sent.map(note => [note.id, Date.parse(note.updated)]))
      const isWinner = (id: string) =>
        (body.notes as ({ id?: unknown; text?: unknown; updated?: unknown } | null)[]).some(
          raw => raw?.id === id && typeof raw.text === 'string' && typeof raw.updated === 'string' && Date.parse(raw.updated) >= (stamps.get(id) ?? 0),
        )
      return { run: String(body.hub), notes: answer.notes, unread: unreadOf(body, answer.notes).filter(isWinner), rejected: answer.rejected ?? [] }
    },
  }
}

export type HubClient = ReturnType<typeof hubClient>
