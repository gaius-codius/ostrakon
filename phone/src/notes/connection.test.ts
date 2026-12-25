import { afterEach, describe, expect, test } from 'bun:test'

import { BAD_ADDRESS, hubAddress, type HubLink, NO_TOKEN, openConnection, type Secrets } from './connection'
import type { Fetch } from './hub'
import { ADDRESS, memoryStore, noteOf, testHub, TOKEN, until } from './testing'

const open: HubLink[] = []
afterEach(() => {
  for (const link of open.splice(0)) link.stop()
})

const vault = (kept: string | null = null) => {
  const state = { kept, isLocked: false, isFull: false }
  const secrets: Secrets = {
    get: () => {
      if (state.isLocked) throw new Error('locked')
      return state.kept
    },
    set: value => {
      if (state.isFull) throw new Error('full')
      state.kept = value
    },
    clear: () => {
      state.kept = null
    },
  }
  return { state, secrets }
}

const start = ({ hub = testHub(), store = memoryStore(), safe = vault() } = {}) => {
  // Every token that left the phone, and where it went.
  const shown: string[] = []
  const fetch: Fetch = (url, init) => {
    shown.push(`${new URL(url).host} ${init.headers?.authorization}`)
    return hub.fetch(url, init)
  }
  const link = openConnection(store, safe.secrets, fetch, { pace: { first: 5, most: 20 } })
  open.push(link)
  link.wake()
  return { hub, store, safe, link, shown }
}

test.each([
  ['https://hub.example', 'https://hub.example'],
  ['  https://Hub.Example:8443/  ', 'https://hub.example:8443'],
  ['https://hub.example/notes/?pair=x#y', 'https://hub.example/notes'],
  ['http://hub.example', null],
  ['hub.example', null],
  ['https://me:pass@hub.example', null],
  ['', null],
])('the address %j is kept as %j', (typed, kept) => {
  expect(hubAddress(typed)).toBe(kept)
})

test('notes written before there is a hub go to the first one', async () => {
  const { hub, store, link } = start()
  store.write('early', null)
  expect(link.link()).toEqual({ kind: 'none' })
  expect(link.connect({ address: ADDRESS, token: TOKEN })).toEqual({ ok: true })
  expect(link.link()).toEqual({ kind: 'paired', address: ADDRESS })
  await until(() => store.snapshot().queued === 0)
  expect(hub.hub().changes(0).notes).toHaveLength(1)
})

test('it is still connected when the app is opened again', async () => {
  const first = start()
  first.link.connect({ address: ADDRESS, token: TOKEN })
  first.link.stop()
  const { link, store } = start(first)
  expect(link.link().kind).toBe('paired')
  store.write('one', null)
  await until(() => store.snapshot().queued === 0)
})

describe('the token', () => {
  test('without a hub in the database it is from before, and goes', () => {
    const safe = vault(JSON.stringify({ address: ADDRESS, token: TOKEN }))
    expect(start({ safe }).link.link()).toEqual({ kind: 'none' })
    expect(safe.state.kept).toBeNull()
  })

  test('is never shown to a hub it is not for', async () => {
    const store = memoryStore()
    store.moveTo('https://old.example')
    const { link, shown } = start({ store, safe: vault(JSON.stringify({ address: 'https://new.example', token: TOKEN })) })
    expect(link.link()).toEqual({ kind: 'unpaired', address: 'https://old.example' })
    await Bun.sleep(20)
    expect(shown).toEqual([])
  })

  test('that cannot be read yet is kept, and used once it can be', async () => {
    const store = memoryStore()
    store.moveTo(ADDRESS)
    const safe = vault(JSON.stringify({ address: ADDRESS, token: TOKEN }))
    safe.state.isLocked = true
    const { link } = start({ store, safe })
    expect(link.link().kind).toBe('locked')
    safe.state.isLocked = false
    link.wake()
    expect(link.link().kind).toBe('paired')
    await until(() => link.status().isOnline === true)
  })

  test('a new one for the same hub keeps everything', async () => {
    const { hub, store, link } = start()
    link.connect({ address: ADDRESS, token: 'wrong' })
    store.write('one', null)
    await until(() => link.status().needsToken)
    expect(link.connect({ address: `${ADDRESS}/`, token: ` ${TOKEN}\n` })).toEqual({ ok: true })
    await until(() => store.snapshot().queued === 0)
    expect(hub.hub().changes(0).notes).toHaveLength(1)
  })

  test('left empty changes nothing', () => {
    const { safe, link } = start()
    link.connect({ address: ADDRESS, token: TOKEN })
    const { kept } = safe.state
    expect(link.connect({ address: ADDRESS, token: ' ' })).toEqual({ ok: false, reason: NO_TOKEN })
    expect([safe.state.kept, link.link().kind]).toEqual([kept, 'paired'])
  })

  test('that cannot be kept leaves the old hub connected', async () => {
    const { store, safe, link } = start()
    link.connect({ address: ADDRESS, token: TOKEN })
    safe.state.isFull = true
    expect(link.connect({ address: 'https://b.example', token: 'b' }).ok).toBe(false)
    expect(link.link()).toEqual({ kind: 'paired', address: ADDRESS })
    store.write('one', null)
    await until(() => store.snapshot().queued === 0)
  })
})

describe('leaving a hub', () => {
  test('with notes only this phone has, it asks first and keeps syncing', async () => {
    const { hub, store, link } = start()
    link.connect({ address: ADDRESS, token: TOKEN })
    await until(() => link.status().isOnline === true)
    hub.meddle(() => Promise.reject(new Error('gone')))
    store.write('unsent', null)
    expect(link.connect({ address: 'https://b.example', token: 'b' })).toEqual({ ok: false, unsent: 1 })
    expect(link.disconnect()).toEqual({ ok: false, unsent: 1 })
    hub.meddle(null)
    await until(() => store.snapshot().queued === 0)
  })

  test('confirmed, neither its notes nor its token reach the next', async () => {
    const { hub, store, link, shown } = start()
    link.connect({ address: ADDRESS, token: TOKEN })
    hub.hub().push([noteOf()])
    await until(() => store.snapshot().notes.size === 1)
    hub.meddle(() => Promise.reject(new Error('gone')))
    store.write('unsent', null)
    const { length } = shown
    expect(link.connect({ address: 'https://b.example', token: 'b' }, true)).toEqual({ ok: true })
    expect(store.snapshot().notes.size).toBe(0)
    await until(() => shown.length > length)
    expect(new Set(shown.slice(length))).toEqual(new Set(['b.example Bearer b']))
  })

  test('disconnected, the notes and the token are gone and nothing is asked', async () => {
    const { hub, store, safe, link } = start()
    link.connect({ address: ADDRESS, token: TOKEN })
    hub.hub().push([noteOf()])
    await until(() => store.snapshot().notes.size === 1)
    expect(link.disconnect()).toEqual({ ok: true })
    expect([link.link(), safe.state.kept, store.snapshot().notes.size]).toEqual([{ kind: 'none' }, null, 0])
    await Bun.sleep(20)
    const { length } = hub.asked
    await Bun.sleep(40)
    expect(hub.asked).toHaveLength(length)
  })

  test('an address that is not https changes nothing', () => {
    const { link } = start()
    expect(link.connect({ address: 'http://hub.example', token: TOKEN })).toEqual({ ok: false, reason: BAD_ADDRESS })
    expect(link.link()).toEqual({ kind: 'none' })
  })
})
