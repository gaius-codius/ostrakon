import type { Note, NoteProject, NoteStatus } from '../../plugin/types'

// The panel's server (server/panel.ts), with the key it asks for. The action's address carries the
// key after `#`, which browsers never send; it's kept for this page's own origin and taken out of the address.

const KEY = 'ostrakon.key'
if (location.hash.length > 1) {
  localStorage.setItem(KEY, location.hash.slice(1))
  history.replaceState(null, '', location.pathname)
}

export class Refused extends Error {
  constructor(
    text: string,
    readonly status: number,
    readonly prompt?: string,
  ) {
    super(text)
  }
}

const call = async <T>(path: string, body?: object, wait = 15_000): Promise<T> => {
  const response = await fetch(path, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { authorization: `Bearer ${localStorage.getItem(KEY) ?? ''}` },
    signal: AbortSignal.timeout(wait),
  })
  const answer = (await response.json()) as T & { error?: string; prompt?: string }
  if (!response.ok) throw new Refused(answer.error ?? `The panel answered ${response.status}`, response.status, answer.prompt)
  return answer
}

export type Board = { project: NoteProject; notes: Note[]; problems: number }

// This tab, so asking again gets it the same thread: T3 gives the page the keyboard by loading the
// action's address again, which can be before the first answer is in.
const TAB = 'ostrakon.tab'
const tabOf = () => {
  const tab = sessionStorage.getItem(TAB) ?? crypto.randomUUID()
  sessionStorage.setItem(TAB, tab)
  return tab
}

// This T3 Code app: another one open on the same thread, on another computer, opens the tab too.
const CLIENT = 'ostrakon.client'
const clientOf = () => {
  const client = localStorage.getItem(CLIENT) ?? crypto.randomUUID()
  localStorage.setItem(CLIENT, client)
  return client
}

// The thread this page is for: in its address once known, else the one whose action just opened it.
let claimed: Promise<string> | undefined
const claim = async () => {
  // The action's command may still be starting the server.
  for (const until = Date.now() + 5000; ; await new Promise(done => setTimeout(done, 100)))
    try {
      return await call<{ thread: string }>('/api/claim', { client: clientOf(), tab: tabOf(), wait: 10_000 })
    } catch (error) {
      if (error instanceof Refused || Date.now() > until) throw error
    }
}
export const threadOf = (): Promise<string> => {
  const known = /^\/t\/([^/]+)$/.exec(location.pathname)?.[1]
  if (known !== undefined) return Promise.resolve(decodeURIComponent(known))
  claimed ??= claim().then(
    ({ thread }) => {
      history.replaceState(null, '', `/t/${encodeURIComponent(thread)}`)
      return thread
    },
    error => {
      // Not reached: ask again. Answered "no thread": asking again could take a newer tab's.
      if (!(error instanceof Refused)) claimed = undefined
      throw error
    },
  )
  return claimed
}

export const notesOf = (thread: string) => call<Board>(`/api/notes?thread=${encodeURIComponent(thread)}`)
export const put = (thread: string, ids: string[]) => call<{ link?: string }>('/api/put', { thread, ids })
export const jot = (thread: string, text: string) => call<{ note: Note }>('/api/jot', { thread, text })
export const change = (thread: string, note: Note, edit: { status?: NoteStatus; text?: string }) =>
  call<{ note: Note }>('/api/change', { thread, id: note.id, seen: note.updated, ...edit })
