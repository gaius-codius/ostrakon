import { describe, expect, test } from 'bun:test'

import { pairLink } from '../../../server/hub'
import { BAD_ADDRESS, NO_TOKEN } from './connection'
import type { Fetch } from './hub'
import { CODE_USED, NO_HUB, pair, readScan, readTyped, TOKEN_REFUSED } from './pairing'
import { ADDRESS, TOKEN, testHub } from './testing'

// The code `ostrakon pair` would put in its QR.
const mint = async (hub: ReturnType<typeof testHub>) => {
  const response = await hub.fetch(`${ADDRESS}/api/pair`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    signal: new AbortController().signal,
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
  })
  return (JSON.parse(await response.text()) as { code: string }).code
}

describe('a scanned code', () => {
  test('is read from the link the hub makes', () => {
    expect(readScan(pairLink('https://hub.example', { pair: 'a b+c' }))).toEqual({ address: ADDRESS, code: 'a b+c' })
    expect(readScan(pairLink('https://hub.example/under/', { token: TOKEN }))).toEqual({ address: `${ADDRESS}/under`, token: TOKEN })
  })

  test.each([
    '',
    'hello',
    'https://hub.example/',
    'https://hub.example/?pair=',
    'http://hub.example/?pair=x',
    'https://me:pw@hub.example/?pair=x',
    'ostrakon:?pair=x',
    'WIFI:S:home;;',
  ])('is not one: %j', text => {
    expect(readScan(text)).toBeNull()
  })

  test('is traded for the token, once, without a token of its own', async () => {
    const hub = testHub()
    const scanned = { address: ADDRESS, code: await mint(hub) }
    let sent: Record<string, string> | undefined
    const fetch: Fetch = (url, init) => {
      sent = init.headers
      return hub.fetch(url, init)
    }
    expect(await pair(fetch, scanned)).toEqual({ ok: true, connection: { address: ADDRESS, token: TOKEN } })
    expect(sent).toEqual({ 'content-type': 'application/json' })
    expect(await pair(fetch, scanned)).toEqual({ ok: false, reason: CODE_USED })
  })

  test('says what went wrong', async () => {
    const answering =
      (status: number, body: string): Fetch =>
      async () =>
        new Response(body, { status })
    const scanned = { address: ADDRESS, code: 'x' }
    const reason = async (fetch: Fetch, ms?: number) => {
      const got = await pair(fetch, scanned, ms)
      return got.ok ? 'paired' : got.reason
    }
    expect(await reason(answering(500, ''))).toContain('500')
    for (const body of ['<html>', 'null', '{}', '{"token":""}', '{"token":7}']) expect(await reason(answering(200, body))).toContain("didn't answer as a hub")
    expect(await reason(() => Promise.reject(new Error('offline')))).toContain("Couldn't reach the hub")
    const never: Fetch = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    expect(await reason(never, 5)).toContain("Couldn't reach the hub")
  })
})

describe('an address and token typed in', () => {
  const pairTyped = async (fetch: Fetch, connection: { address: string; token: string }) => {
    const read = readTyped(connection)
    return 'reason' in read ? { ok: false as const, reason: read.reason } : pair(fetch, read.found)
  }
  const typed = (address: string, token = TOKEN) => pairTyped(testHub().fetch, { address, token })
  const paired = { ok: true as const, connection: { address: ADDRESS, token: TOKEN } }

  test('are tried on the hub first', async () => {
    expect(await typed(' https://hub.example/ ', ` ${TOKEN} `)).toEqual(paired)
    expect(await typed(ADDRESS, 'wrong')).toEqual({ ok: false, reason: TOKEN_REFUSED })
    const page: Fetch = async () => new Response('<html>sign in</html>')
    expect(await pairTyped(page, { address: ADDRESS, token: TOKEN })).toEqual({ ok: false, reason: NO_HUB })
  })

  test('https:// may be left out, and a pairing link pasted', async () => {
    expect(await typed('hub.example')).toEqual(paired)
    expect(await typed(`${ADDRESS}/?token=${TOKEN}`, '')).toEqual(paired)
    const hub = testHub()
    expect(await pairTyped(hub.fetch, { address: `${ADDRESS}/?pair=${await mint(hub)}`, token: '' })).toEqual(paired)
    // A link that has expired, with the right token under it.
    expect(await typed(`${ADDRESS}/?pair=old`)).toEqual(paired)
  })

  test('nothing is asked with one of them missing, or over http', async () => {
    const none: Fetch = () => {
      throw new Error('asked')
    }
    expect(await pairTyped(none, { address: '', token: TOKEN })).toEqual({ ok: false, reason: BAD_ADDRESS })
    expect(await pairTyped(none, { address: 'http://hub.example', token: TOKEN })).toEqual({ ok: false, reason: BAD_ADDRESS })
    expect(await pairTyped(none, { address: ADDRESS, token: ' ' })).toEqual({ ok: false, reason: NO_TOKEN })
  })
})
