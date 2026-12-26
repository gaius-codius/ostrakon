import { expect, test } from 'bun:test'

import { openDraft } from './draft'
import type { Draft } from './store'
import { memoryStore } from './testing'

const typed = (text: string): Draft => ({ text, project: null })

test('is stored after a pause, or at once when asked', async () => {
  const store = memoryStore()
  const draft = openDraft(store.setDraft, () => {}, 10)
  draft.keep(typed('h'))
  draft.keep(typed('hello'))
  expect(store.draft()).toBeNull()
  await Bun.sleep(40)
  expect(store.draft()).toEqual(typed('hello'))
  draft.keep(typed('hello you'))
  draft.flush()
  expect(store.draft()).toEqual(typed('hello you'))
})

test("a saved note doesn't come back as a draft", async () => {
  const store = memoryStore()
  const draft = openDraft(store.setDraft, () => {}, 10)
  draft.keep(typed('note'))
  store.write('note', null)
  draft.drop()
  draft.flush()
  await Bun.sleep(40)
  expect(store.draft()).toBeNull()
})

test("one that couldn't be stored is said, held and tried again", () => {
  let isFull = true
  const stored: (Draft | null)[] = []
  const said: boolean[] = []
  const setDraft = (value: Draft | null) => {
    if (!isFull) stored.push(value)
    return !isFull
  }
  const draft = openDraft(setDraft, isKept => said.push(isKept))
  draft.keep(typed('long'))
  draft.flush()
  isFull = false
  draft.flush()
  draft.flush()
  expect(stored).toEqual([typed('long')])
  expect(said).toEqual([false, true])
})
