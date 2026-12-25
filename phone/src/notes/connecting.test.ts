import { expect, test } from 'bun:test'

import { type Ask, type Leaving, openConnecting } from './connecting'
import { openConnection } from './connection'
import type { Paired } from './pairing'
import { ADDRESS, memoryStore, TOKEN, testHub } from './testing'

const B = 'https://b.example'

// A phone connected to a hub it can't send to, with one note only it has.
const phone = () => {
  const hub = testHub()
  hub.meddle(async () => new Response('', { status: 502 }))
  const store = memoryStore()
  let kept: string | null = null
  const link = openConnection(
    store,
    {
      get: () => kept,
      set: value => {
        kept = value
      },
      clear: () => {
        kept = null
      },
    },
    hub.fetch,
  )
  link.connect({ address: ADDRESS, token: TOKEN })
  store.write('only here', null)
  let traded = 0
  const get = async (found: { address: string }): Promise<Paired> => {
    traded += 1
    return { ok: true, connection: { address: found.address, token: 'b' } }
  }
  return { store, link, connecting: openConnecting(link, get, store.onlyHere), traded: () => traded }
}
const answers = (...given: boolean[]) => {
  const asked: Leaving[] = []
  const ask: Ask = async leaving => {
    asked.push(leaving)
    return given.shift() ?? false
  }
  return { asked, ask }
}

test('another hub is asked about before its code is used up, and no changes nothing', async () => {
  const { store, link, connecting, traded } = phone()
  const { asked, ask } = answers(false)
  expect(await connecting.start({ address: B, code: 'x' }, ask).outcome).toEqual({ kind: 'declined' })
  expect(asked).toEqual([{ from: ADDRESS, to: B, unsent: 1 }])
  expect(traded()).toBe(0)
  expect(link.link()).toEqual({ kind: 'paired', address: ADDRESS })
  expect(store.onlyHere()).toBe(1)
  link.stop()
})

test('a new token for the same hub asks nothing', async () => {
  const { store, link, connecting } = phone()
  const { asked, ask } = answers()
  expect(await connecting.start({ address: ADDRESS, code: 'x' }, ask).outcome).toEqual({ kind: 'connected' })
  expect(asked).toEqual([])
  expect(store.onlyHere()).toBe(1)
  link.stop()
})

test('a note written after the answer is asked about again, not deleted', async () => {
  const { store, link, connecting } = phone()
  const asked: number[] = []
  const ask: Ask = async ({ unsent }) => {
    asked.push(unsent)
    if (asked.length > 1) return false
    store.write('meanwhile', null)
    return true
  }
  expect(await connecting.start({ address: B, code: 'x' }, ask).outcome).toEqual({ kind: 'declined' })
  expect(asked).toEqual([1, 2])
  expect(store.onlyHere()).toBe(2)
  expect(link.disconnect(1)).toEqual({ ok: false, unsent: 2 })
  expect(store.onlyHere()).toBe(2)
  link.stop()
})

test('leaving the screen, or starting another, ends it', async () => {
  const { link, connecting, traded } = phone()
  const first = connecting.start({ address: B, code: 'x' }, async () => true)
  const second = connecting.start({ address: ADDRESS, code: 'y' }, async () => true)
  expect((await first.outcome).kind).toBe('gone')
  expect((await second.outcome).kind).toBe('connected')
  const third = connecting.start({ address: B, code: 'z' }, async () => true)
  third.cancel()
  expect((await third.outcome).kind).toBe('gone')
  expect(link.link()).toEqual({ kind: 'paired', address: ADDRESS })
  expect(traded()).toBe(1)
  // Left while the code is being traded, for a hub that needs no question.
  const trading = connecting.start({ address: ADDRESS, code: 'v' }, async () => true)
  expect(traded()).toBe(2)
  trading.cancel()
  expect((await trading.outcome).kind).toBe('gone')
  // One that ended doesn't take the next one with it.
  const last = connecting.start({ address: B, code: 'z' }, async () => true)
  third.cancel()
  expect((await last.outcome).kind).toBe('connected')
  link.stop()
})

test('says so when the notes cannot be read', async () => {
  const { link } = phone()
  const connecting = openConnecting(
    link,
    async found => ({ ok: true, connection: { address: found.address, token: 'b' } }),
    () => {
      throw new Error('disk')
    },
  )
  expect((await connecting.start({ address: B, code: 'x' }, async () => true).outcome).kind).toBe('failed')
  expect(link.link()).toEqual({ kind: 'paired', address: ADDRESS })
  link.stop()
})
