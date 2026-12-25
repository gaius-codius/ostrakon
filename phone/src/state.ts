// What the screens say about the hub, from the link and how syncing goes. One thing at a time, the
// one that matters most first.

import type { Link } from './notes/connection'
import { CANT_SAVE } from './notes/store'
import type { SyncStatus } from './notes/sync'

type Facts = { link: Link; status: SyncStatus; queued: number; refused: number; hasAll: boolean }

// `isWrong`: shown above the list too. `needsPairing`: a new code or token is the way on.
export type HubState = { text: string; detail: string; isWrong: boolean; needsPairing: boolean }

export const hubState = ({ link, status, queued, refused, hasAll }: Facts): HubState => {
  const waiting = queued === 0 ? '' : ` · ${queued} queued`
  const wrong = (text: string, needsPairing = false, detail = ''): HubState => ({ text: text + waiting, detail, isWrong: true, needsPairing })
  const fine = (text: string): HubState => ({ text, detail: '', isWrong: false, needsPairing: false })
  if (link.kind === 'none') return wrong('not connected to a hub', true)
  if (link.kind === 'unpaired') return wrong('needs pairing again', true)
  if (link.kind === 'locked') return wrong("can't read the hub's token", true)
  if (status.needsToken) return wrong('hub refused the token', true)
  if (status.problem === CANT_SAVE) return { ...wrong(''), text: CANT_SAVE }
  if (status.isOnline === false) return wrong('hub offline', false, status.problem)
  if (status.isOnline === null) return fine(`connecting${waiting}`)
  if (!hasAll) return fine(`getting your notes${waiting}`)
  if (queued > 0) return fine(`syncing${waiting}`)
  return fine(refused > 0 ? `synced · ${refused} refused` : 'synced')
}
