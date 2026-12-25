import { afterEach, describe, expect, test } from 'bun:test'

import type { Note } from '../../../plugin/types'
import { hubClient } from './hub'
import type { Store } from './store'
import { openSync, type Sync } from './sync'
import { ADDRESS, DAY, memoryStore, noteOf, testHub, TOKEN, until } from './testing'

const PACE = { first: 5, most: 20 }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const open: Sync[] = []
afterEach(() => {
  for (const sync of open.splice(0)) sync.stop()
})

const start = ({ hub = testHub(), store = memoryStore(), token = TOKEN, askMs = 1000 } = {}) => {
  const sync = openSync(store, hubClient(hub.fetch, { address: ADDRESS, token }, askMs), PACE)
  open.push(sync)
  return { hub, store, sync }
}
const texts = (store: Store) => [...store.snapshot().notes.values()].map(({ note }) => note.text).sort()
const atHub = (hub: ReturnType<typeof testHub>) =>
  hub
    .hub()
    .changes(0)
    .notes.map(note => note.text)
    .sort()
const isSynced = (store: Store) => () => store.snapshot().queued === 0
const pushes = (hub: ReturnType<typeof testHub>) => hub.asked.filter(({ method }) => method === 'POST').map(({ notes }) => notes)
const failing = (isSo: (request: Request) => boolean, how: () => Promise<Response> | Response) => async (request: Request, get: () => Promise<Response>) =>
  isSo(request) ? how() : get()

describe('syncing', () => {
  test('notes go both ways, and a change elsewhere arrives without asking again', async () => {
    const { hub, store, sync } = start()
    hub.hub().push([noteOf({ text: 'from the laptop' })])
    store.write('from the phone', null)
    sync.wake()
    await until(() => texts(store).length === 2 && isSynced(store)())
    expect(atHub(hub)).toEqual(['from the laptop', 'from the phone'])
    expect(sync.status()).toEqual({ isOnline: true, needsToken: false, problem: '' })
    hub.hub().push([noteOf({ text: 'later' })])
    await until(() => texts(store).includes('later'))
    store.write('at once', null)
    await until(() => atHub(hub).includes('at once'))
  })

  test('more than a page is pulled whole', async () => {
    const { hub, store, sync } = start()
    hub.hub().push(Array.from({ length: 1201 }, () => noteOf()))
    sync.wake()
    await until(() => store.snapshot().notes.size === 1201 && !store.isRebuilding())
  })

  test('a long offline spell is sent in batches, oldest first', async () => {
    const { hub, store, sync } = start()
    for (let i = 0; i < 450; i++) store.write(`note ${i}`, null)
    sync.wake()
    await until(isSynced(store))
    expect(pushes(hub)).toEqual([200, 200, 50])
    expect(atHub(hub)).toHaveLength(450)
  })

  test('long notes are sent a few at a time', async () => {
    const { hub, store, sync } = start()
    for (let i = 0; i < 9; i++) store.write(`${i}${'x'.repeat(60_000)}`, null)
    sync.wake()
    await until(isSynced(store))
    expect(Math.max(...pushes(hub))).toBe(4)
  })

  test('the later of two edits is kept on both', async () => {
    const { hub, store, sync } = start()
    const note = noteOf({ text: 'first' })
    hub.hub().push([note])
    sync.wake()
    await until(() => texts(store).length === 1)
    sync.rest()
    store.change(note.id, { text: 'phone' })
    hub.hub().push([{ ...note, text: 'laptop, later', updated: new Date(Date.now() + DAY).toISOString() }])
    sync.wake()
    await until(isSynced(store))
    expect([texts(store), atHub(hub)]).toEqual([['laptop, later'], ['laptop, later']])
  })

  test('nothing is asked of the hub while the app is out of sight', async () => {
    const { hub, store, sync } = start()
    sync.wake()
    await until(() => sync.status().isOnline === true)
    sync.rest()
    await Bun.sleep(20)
    const { length } = hub.asked
    store.write('later', null)
    await Bun.sleep(60)
    expect(hub.asked).toHaveLength(length)
    sync.wake()
    await until(isSynced(store))
  })
})

describe('when the hub is not there', () => {
  test('changes wait, and go once it is back', async () => {
    const { hub, store, sync } = start()
    hub.meddle(() => Promise.reject(new Error('no route')))
    store.write('one', null)
    sync.wake()
    await until(() => sync.status().isOnline === false)
    store.write('two', null)
    expect(store.snapshot().queued).toBe(2)
    hub.meddle(null)
    await until(isSynced(store))
    expect(atHub(hub)).toEqual(['one', 'two'])
    expect(sync.status().isOnline).toBe(true)
  })

  test('an answer lost on its way is asked for again, and the note is there once', async () => {
    const { hub, store, sync } = start()
    let isLost = false
    hub.meddle(async (request, get) => {
      const answer = await get()
      if (request.method !== 'POST' || isLost) return answer
      isLost = true
      throw new Error('connection lost')
    })
    store.write('one', null)
    sync.wake()
    await until(isSynced(store))
    expect(isLost).toBe(true)
    expect(atHub(hub)).toEqual(['one'])
  })

  test('a hub that never answers is given up on', async () => {
    const { hub, store, sync } = start({ askMs: 20 })
    hub.meddle(
      failing(
        ({ method }) => method === 'POST',
        () => new Promise(() => {}),
      ),
    )
    store.write('one', null)
    sync.wake()
    await until(() => pushes(hub).length > 1)
    hub.meddle(null)
    await until(isSynced(store))
  })

  test.each([
    ['a login page', () => new Response('<html>Sign in</html>')],
    ['some other service', () => json({ ok: true })],
    ['a hub that names none of the notes', () => json({ hub: 'x', notes: [], cursor: 0 })],
    ['a broken hub', () => json({ error: 'the hub failed; see its log' }, 500)],
    ['a proxy', () => new Response('Bad gateway', { status: 502 })],
    ['a missing page', () => json({ error: 'not found' }, 404)],
    ['a 400 without a reason', () => new Response('Bad request', { status: 400 })],
  ])('%s takes no note from the outbox, and is not asked in a rush', async (_, how) => {
    const { hub, store, sync } = start()
    hub.meddle(failing(({ method }) => method === 'POST', how))
    store.write('one', null)
    store.write('two', null)
    sync.wake()
    await until(() => pushes(hub).length > 2)
    expect(store.snapshot()).toMatchObject({ queued: 2, refused: [] })
    const before = pushes(hub).length
    await Bun.sleep(100)
    // Not more often than the pace, with room for the pull that also tries.
    expect(pushes(hub).length - before).toBeLessThan(25)
  })
})

describe('asking', () => {
  test.each([[{ notes: [], cursor: 0 }], [{ hub: 'x', cursor: 0 }], [{ hub: 'x', notes: [] }], [{ hub: 'x', notes: [], cursor: -1 }], [null], [[]]])(
    '%j is not a hub',
    async body => {
      const { hub, store, sync } = start()
      hub.meddle(() => Promise.resolve(json(body)))
      sync.wake()
      await until(() => sync.status().isOnline === false)
      expect(sync.status().problem).toBe("that address didn't answer as a hub")
      expect(store.isRebuilding()).toBe(false)
    },
  )

  test('the token goes in a header, and no redirect is followed with it', async () => {
    const seen: unknown[] = []
    const client = hubClient(
      async (url, { signal, ...init }) => {
        seen.push([url, init])
        return json({ hub: 'x', notes: [], cursor: 0 })
      },
      { address: `${ADDRESS}/under`, token: TOKEN },
    )
    await client.pull(7, 0)
    expect(seen).toMatchObject([
      [
        `${ADDRESS}/under/api/changes?since=7&wait=0`,
        { redirect: 'error', cache: 'no-store', credentials: 'omit', headers: { authorization: `Bearer ${TOKEN}` } },
      ],
    ])
  })
})

describe('an answer this app cannot read', () => {
  const answering = async (raw: Record<string, unknown>) => {
    const { hub, store, sync } = start()
    const kept = store.write('mine', null)
    if (!kept.ok) throw new Error(kept.reason)
    let posts = 0
    hub.meddle(async (request, get) => {
      if (request.method !== 'POST') return get()
      posts += 1
      return new Response(JSON.stringify({ hub: 'x', cursor: 1, notes: [{ ...kept.note, ...raw, status: 'from-the-future' }] }))
    })
    sync.wake()
    await until(() => posts > 1 || store.snapshot().queued === 0)
    return store
  }

  // The second is an hour from now, in a time zone where it reads as earlier.
  test.each([[{}], [{ updated: new Date(Date.now() - 4 * 3_600_000).toISOString().replace('Z', '-05:00') }]])(
    'counts when it is as new as what was sent: %j',
    async raw => {
      const store = await answering(raw)
      expect([store.snapshot().queued, texts(store)]).toEqual([0, ['mine']])
    },
  )

  test.each([[{ text: undefined }], [{ updated: undefined }], [{ updated: '2000-01-01T00:00:00.000Z' }]])('not with %j', async raw => {
    const store = await answering(raw)
    expect([store.snapshot().queued, texts(store)]).toEqual([1, ['mine']])
  })
})

describe('a poor connection', () => {
  test('a page too large to arrive in time is asked for in smaller ones', async () => {
    const { hub, store, sync } = start({ askMs: 40 })
    hub.hub().push(Array.from({ length: 300 }, () => noteOf()))
    // A millisecond a note.
    hub.meddle(async (_, get) => {
      const text = await (await get()).text()
      await Bun.sleep((JSON.parse(text) as { notes: unknown[] }).notes.length)
      return new Response(text)
    })
    sync.wake()
    await until(() => store.snapshot().notes.size === 300 && !store.isRebuilding(), 8000)
  }, 10_000)

  test('one note that never gets through does not hold up the others', async () => {
    const { hub, store, sync } = start()
    for (let i = 0; i < 6; i++) store.write(i === 0 ? 'blocked' : `note ${i}`, null)
    hub.meddle(async (request, get) =>
      request.method === 'POST' && (await request.clone().text()).includes('blocked') ? new Response('Forbidden', { status: 403 }) : get(),
    )
    sync.wake()
    await until(() => atHub(hub).length === 5)
    expect(store.unsent(10, 1e6).map(({ note }) => note.text)).toEqual(['blocked'])
    expect(store.snapshot().refused).toEqual([])
  })

  test('a screen that throws does not stop the sync', async () => {
    const { hub, store, sync } = start()
    const { error } = console
    console.error = () => {}
    try {
      sync.subscribe(() => {
        throw new Error('drawing failed')
      })
      sync.wake()
      await until(() => sync.status().isOnline === true)
      hub.hub().push([noteOf({ text: 'later' })])
      await until(() => texts(store).includes('later'))
    } finally {
      console.error = error
    }
  })
})

describe('what the hub refuses', () => {
  test('one note is refused with the reason, and the rest go', async () => {
    const { hub, store, sync } = start()
    store.write('no project like this', { key: '', name: 'x', path: '' })
    store.write('fine', null)
    sync.wake()
    await until(isSynced(store))
    expect(store.snapshot().refused).toMatchObject([{ reason: 'projectKey: expected text', note: { text: 'no project like this' } }])
    expect(atHub(hub)).toEqual(['fine'])
  })

  test('a wiped hub that will not take its own old copy back leaves both texts on the phone', async () => {
    const { hub, store, sync } = start()
    const note = noteOf({ text: 'x'.repeat(70_000) })
    hub.hub().push([note])
    sync.wake()
    await until(() => texts(store).length === 1 && !store.isRebuilding())
    sync.rest()
    hub.restart([])
    store.change(note.id, { text: 'y'.repeat(69_000) })
    sync.wake()
    await until(() => isSynced(store)() && !store.isRebuilding())
    expect(store.snapshot().refused.map(item => item.note.text[0])).toEqual(['y', 'x'])
  })

  test('a batch turned down whole is split until only the note at fault is left out', async () => {
    const { hub, store, sync } = start()
    for (let i = 0; i < 30; i++) store.write(i === 17 ? 'at fault' : `note ${i}`, null)
    hub.meddle(async (request, get) => {
      const isBad = request.method === 'POST' && (await request.clone().text()).includes('at fault')
      return isBad ? json({ error: 'cannot take this' }, 400) : get()
    })
    sync.wake()
    await until(isSynced(store))
    expect(store.snapshot().refused).toMatchObject([{ reason: 'cannot take this', note: { text: 'at fault' } }])
    expect(atHub(hub)).toHaveLength(29)
    expect(pushes(hub).length).toBeLessThan(20)
  })

  test('a refused token stops everything and keeps everything, until the app is opened again', async () => {
    const { hub, store, sync } = start()
    hub.meddle(() => Promise.resolve(json({ error: 'unauthorized' }, 401)))
    store.write('one', null)
    sync.wake()
    await until(() => sync.status().needsToken)
    await Bun.sleep(30)
    const { length } = hub.asked
    store.write('two', null)
    await Bun.sleep(50)
    expect(hub.asked).toHaveLength(length)
    expect(store.snapshot().queued).toBe(2)
    hub.meddle(null)
    sync.wake()
    await until(isSynced(store))
    expect(sync.status().needsToken).toBe(false)
  })
})

describe('another run of the hub', () => {
  test('a restored hub gets back what it lost', async () => {
    const { hub, store, sync } = start()
    const old = noteOf({ text: 'in the backup' })
    hub.hub().push([old, noteOf({ text: 'after the backup' })])
    store.write('from the phone', null)
    sync.wake()
    await until(() => texts(store).length === 3 && isSynced(store)() && !store.isRebuilding())
    // The long poll that is out ends with the old run.
    sync.rest()
    hub.restart([old])
    sync.wake()
    await until(() => atHub(hub).length === 3)
    await until(isSynced(store))
    expect(texts(store)).toEqual(['after the backup', 'from the phone', 'in the backup'])
  })

  test('a restart in the middle of everything ends the same on both sides', async () => {
    const { hub, store, sync } = start()
    let kept: Note[] = []
    let isCut = false
    // One request in three fails, before or after the hub acted on it.
    let n = 0
    hub.meddle(async (_, get) => {
      n += 1
      if (n % 3 === 0) throw new Error('cut')
      const answer = await get()
      if (n % 4 === 0) throw new Error('cut after')
      return answer
    })
    sync.wake()
    for (let i = 0; i < 40; i++) {
      const saved = store.write(`note ${i}`, null)
      if (i % 5 === 0 && saved.ok) store.change(saved.note.id, { text: `note ${i} edited` })
      if (i === 20) {
        kept = hub.hub().changes(0).notes.slice(0, 5)
        hub.restart(kept)
        isCut = true
        // As a real restart ends the requests that were out.
        sync.rest()
        sync.wake()
      }
      await Bun.sleep(1)
    }
    hub.meddle(null)
    await until(() => isSynced(store)() && !store.isRebuilding() && atHub(hub).length === 40, 5000)
    expect(isCut).toBe(true)
    expect(atHub(hub)).toEqual(texts(store))
  })
})

test('once stopped, an answer still on its way changes nothing', async () => {
  const { hub, store, sync } = start()
  let answer = () => {}
  hub.meddle(async (request, get) => {
    const response = await get()
    if (request.method === 'POST')
      await new Promise<void>(resolve => {
        answer = resolve
      })
    return response
  })
  store.write('one', null)
  sync.wake()
  await until(() => atHub(hub).length === 1)
  sync.stop()
  answer()
  await Bun.sleep(20)
  expect(store.snapshot().queued).toBe(1)
})

test('a database that cannot be written says so, and loses nothing', async () => {
  const { hub, store, sync } = start()
  store.write('one', null)
  const { settle } = store
  let isFull = true
  const { StorageError, CANT_SAVE } = await import('./store')
  store.settle = (...args) => {
    if (isFull) throw new StorageError('full')
    return settle(...args)
  }
  let said = ''
  sync.subscribe(() => {
    said ||= sync.status().problem
  })
  sync.wake()
  await until(() => said === CANT_SAVE)
  expect(store.snapshot().queued).toBe(1)
  isFull = false
  await until(isSynced(store))
  expect(atHub(hub)).toEqual(['one'])
})
