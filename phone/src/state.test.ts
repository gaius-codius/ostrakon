import { expect, test } from 'bun:test'

import { ADDRESS, memoryStore } from './notes/testing'
import { CANT_SAVE } from './notes/store'
import { hubState } from './state'

const good = {
  link: { kind: 'paired' as const, address: ADDRESS },
  status: { isOnline: true, needsToken: false, problem: '' },
  queued: 0,
  refused: 0,
  hasAll: true,
}
const text = (more: Partial<Parameters<typeof hubState>[0]>) => hubState({ ...good, ...more }).text
const status = (more: object) => ({ status: { ...good.status, ...more } })

test('says synced only when everything is', () => {
  expect(text({})).toBe('synced')
  expect(text({ queued: 2 })).toBe('syncing · 2 queued')
  expect(text({ refused: 1 })).toBe('synced · 1 refused')
  expect(text({ hasAll: false })).toBe('getting your notes')
  expect(text(status({ isOnline: null }))).toBe('connecting')
  expect(text(status({ problem: CANT_SAVE }))).toBe(CANT_SAVE)
})

test('says what is wrong, and when pairing is the way on', () => {
  expect(hubState({ ...good, ...status({ isOnline: false, problem: 'why' }), queued: 1 })).toEqual({
    text: 'hub offline · 1 queued',
    detail: 'why',
    isWrong: true,
    needsPairing: false,
  })
  for (const more of [
    { link: { kind: 'none' as const } },
    { link: { kind: 'unpaired' as const, address: ADDRESS } },
    { link: { kind: 'locked' as const, address: ADDRESS } },
    status({ needsToken: true }),
  ])
    expect(hubState({ ...good, ...more })).toMatchObject({ isWrong: true, needsPairing: true })
})

test('the phone has everything once a pull has led nowhere further', () => {
  const store = memoryStore()
  store.moveTo(ADDRESS)
  expect(store.hasAll()).toBe(false)
  store.pulled(0, { run: 'a', cursor: 3, notes: [], unread: [] })
  store.pulled(store.cursor(), { run: 'a', cursor: 3, notes: [], unread: [] })
  store.pulled(store.cursor(), { run: 'a', cursor: 3, notes: [], unread: [] })
  expect(store.hasAll()).toBe(true)
  store.moveTo('https://b.example')
  expect(store.hasAll()).toBe(false)
})
