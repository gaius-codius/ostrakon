// Getting a hub's address and token, from the code `ostrakon pair` shows or typed in. Nothing is kept
// here: what comes out goes to `connect` (connection.ts).

import { BAD_ADDRESS, hubAddress, NO_TOKEN } from './connection'
import { type Connection, type Fetch, hubClient, Unauthorized } from './hub'

// What a scan holds: the hub's address with a one-time code to trade for the token, or the token itself.
export type Scanned = { address: string; code: string } | { address: string; token: string }
export type Paired = { ok: true; connection: Connection } | { ok: false; reason: string }

export const NOT_A_CODE = "That isn't a code from ostrakon pair."
export const CODE_USED = 'That pairing code has expired or was already used. Run ostrakon pair again.'
export const TOKEN_REFUSED = 'The hub refused that token.'
export const NO_HUB = "Couldn't reach a hub at that address."
const NO_ANSWER = "Couldn't reach the hub to pair. Check this phone can reach it, then scan again."
const ODD_ANSWER = "That address didn't answer as a hub."

const PAIR_MS = 15_000

// The link in the QR code: `https://<hub>/?pair=<code>`, or `?token=<token>`. Null when it's anything else.
export const readScan = (text: string, isHttpAllowed = false): Scanned | null => {
  const address = hubAddress(text, isHttpAllowed)
  if (address === null) return null
  const query = new URL(text.trim()).searchParams
  const code = query.get('pair')?.trim()
  if (code) return { address, code }
  const token = query.get('token')?.trim()
  return token ? { address, token } : null
}

// Trades the one-time code for the token. The hub forgets the code as it answers.
const claim = async (fetch: Fetch, address: string, code: string, ms: number): Promise<Paired> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    const response = await fetch(`${address}/api/pair/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
    })
    const text = await response.text()
    if (response.status === 401) return { ok: false, reason: CODE_USED }
    if (!response.ok) return { ok: false, reason: `The hub refused the pairing code (${response.status}).` }
    let token: unknown
    try {
      token = (JSON.parse(text) as { token?: unknown } | null)?.token
    } catch {}
    if (typeof token !== 'string' || token.trim() === '') return { ok: false, reason: ODD_ANSWER }
    return { ok: true, connection: { address, token } }
  } catch {
    return { ok: false, reason: NO_ANSWER }
  } finally {
    clearTimeout(timer)
  }
}

// Asks the hub for one note, so a wrong address or token is said now, not once it's been kept.
const tryOut = async (fetch: Fetch, connection: Connection, ms: number): Promise<Paired> => {
  try {
    await hubClient(fetch, connection, ms).pull(0, 0, { limit: 1 })
    return { ok: true, connection }
  } catch (error) {
    return { ok: false, reason: error instanceof Unauthorized ? TOKEN_REFUSED : NO_HUB }
  }
}

export const pair = (fetch: Fetch, scanned: Scanned, ms = PAIR_MS): Promise<Paired> =>
  'code' in scanned ? claim(fetch, scanned.address, scanned.code, ms) : tryOut(fetch, scanned, ms)

// Typed in: `https://` may be left out, and a whole pairing link pasted as the address. A token of its
// own goes before whatever the link holds, which may have expired.
export const readTyped = (typed: Connection, isHttpAllowed = false): { found: Scanned } | { reason: string } => {
  const text = typed.address.trim()
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
  const address = text === '' ? null : hubAddress(url, isHttpAllowed)
  if (address === null) return { reason: BAD_ADDRESS }
  const token = typed.token.trim()
  if (token !== '') return { found: { address, token } }
  const link = readScan(url, isHttpAllowed)
  return link ? { found: link } : { reason: NO_TOKEN }
}
