import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderSurface } from 'claude-code'

import { listText, typedOf } from '../src/typed'
import { MemDir } from './memdir'
import { CC, INFRA, noteIn, put, run, startSession } from './world'

const FLAKY = '01JA7K2M3Q9X4ZB6C8D0EFGH01'
const RENAME = '01JA7K2M3Q9X4ZB6C8D0EFGH02'

const fixture = () => {
  const dir = new MemDir()
  put(dir, FLAKY, 'check why the cache test is flaky', CC, 12)
  put(dir, RENAME, 'rename the store helpers', CC, 60)
  put(dir, '01JA7K2M3Q9X4ZB6C8D0EFGH03', 'add a cache invalidation metric', INFRA, 90)
  return dir
}

const start = async ($: Engine, on: On, dir: MemDir, entrypoint = 't3-code', surfaces: RenderSurface[] = []) => {
  on('session.surfaces', () => ({ value: surfaces }))
  return startSession($, on, dir, '', undefined, { CLAUDE_CODE_ENTRYPOINT: entrypoint })
}

const send = ($: Engine, text: string, turnId?: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'sdk' }, ...(turnId === undefined ? {} : { turnId }) })

test('reads // and ;n, and leaves everything else alone', () => {
  expect(typedOf('// call the plumber')).toEqual({ kind: 'jot', text: 'call the plumber' })
  expect(typedOf('//call')).toEqual({ kind: 'jot', text: 'call' })
  expect(typedOf('//')).toEqual({ kind: 'jot', text: '' })
  expect(typedOf(';2')).toEqual({ kind: 'note', n: 2, rest: '' })
  expect(typedOf(';2 and add a test')).toEqual({ kind: 'note', n: 2, rest: 'and add a test' })
  for (const text of ['// a comment\nconst a = 1', '/// docs', 'see // here', ';0', ';12', '; 2', ';2x', '2', '/jot x']) expect(typedOf(text)).toBeUndefined()
})

test('an empty list says how to save a note', () => {
  expect(listText('cc', [], 0, true)).toBe('No open notes in cc. Save one with `/jot <text>`.')
})

test('in T3 Code, /jot alone lists the notes and opens no pane', async ($, on) => {
  const { world } = await start($, on, fixture())
  const { text } = await run($, 'jot', '')
  expect(world.opened).toBe(0)
  expect(text).toContain('- `;1` check why the cache test is flaky\n- `;2` rename the store helpers')
  expect(text).not.toContain('metric')
})

test('in T3 Code, // saves a note and the message ends there', async ($, on) => {
  const dir = fixture()
  const { world } = await start($, on, dir)
  expect(await send($, '// call the plumber')).toMatchObject({ drop: '✓ saved to cc' })
  expect(world.submitted).toEqual([])
  expect([...dir.files.values()].some(file => file.text.includes('call the plumber') && file.text.includes('by: you'))).toBe(true)
})

test('in T3 Code, ;n sends the note the list numbered, whatever was saved since', async ($, on) => {
  const dir = fixture()
  const { world } = await start($, on, dir)
  // Nothing numbered yet: nothing is sent.
  expect(await send($, ';1')).toMatchObject({ drop: expect.stringContaining('Send /jot first') })
  await run($, 'jot', '')
  await send($, '// newer than both')
  await send($, ';1 and fix it')
  expect(world.submitted).toEqual(['check why the cache test is flaky\n\nand fix it'])
  expect(noteIn(dir, FLAKY).status).toBe('sent')
  expect(noteIn(dir, RENAME).status).toBe('open')
  // Sent already.
  expect(await send($, ';1 again')).toMatchObject({ drop: expect.stringContaining('No open note 1 in the last list') })
  expect(world.submitted.length).toBe(1)
})

test('a dropped ;n leaves its note open', async ($, on) => {
  const dir = fixture()
  const { world } = await start($, on, dir)
  await run($, 'jot', '')
  world.drop = 'no'
  await send($, ';1')
  expect(noteIn(dir, FLAKY).status).toBe('open')
})

test('another undrawn session keeps its prompts, and lists without keys', async ($, on) => {
  const { world } = await start($, on, fixture(), 'sdk-ts')
  await send($, '// a comment to explain')
  await send($, ';1')
  expect(world.submitted).toEqual(['// a comment to explain', ';1'])
  const { text } = await run($, 'jot', '')
  expect(world.opened).toBe(0)
  expect(text).not.toContain(';1')
})

test('drawn, even by T3 Code, the pane opens and prompts are left alone', async ($, on) => {
  const { world } = await start($, on, fixture(), 't3-code', ['desktop'])
  await run($, 'jot', '')
  expect(world.opened).toBe(1)
  await send($, '// hello')
  expect(world.submitted).toEqual(['// hello'])
})

test('sent mid-turn, ;n marks its note sent only once it enters the conversation', async ($, on) => {
  const dir = fixture()
  const { clock } = await start($, on, dir)
  await run($, 'jot', '')
  await $.turn.start({ text: 'working on something', turnId: 'turn-3' })
  await send($, ';2 today', 'turn-3')
  expect(noteIn(dir, RENAME).status).toBe('open')
  await $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'rename the store helpers\n\ntoday' }] },
    door: 'delivery',
    origin: { kind: 'sdk' },
    uuid: 'row-1',
  })
  await clock.advance(10)
  expect(noteIn(dir, RENAME).status).toBe('sent')
})

const FILL = '/cache/t3/fill-mcp%3Aone.json'
const inThread = async ($: Engine, on: On, dir: MemDir, fills: object[]) => {
  on('session.surfaces', () => ({ value: [] }))
  const started = await startSession($, on, dir, '', undefined, { CLAUDE_CODE_ENTRYPOINT: 't3-code', T3CODE_THREAD_ID: 'mcp:one', OSTRAKON_CACHE: '/cache' })
  dir.files.set(FILL, { text: JSON.stringify(fills), mtimeMs: 1 })
  return started
}

test('in T3 Code, a note the panel put in the message is sent once the message goes out with it', async ($, on) => {
  const dir = fixture()
  const { world } = await inThread($, on, dir, [
    { text: 'check why the cache test is flaky', ids: [FLAKY] },
    { text: 'rename the store helpers', ids: [RENAME] },
  ])
  await send($, 'please check why the cache test is flaky today')
  expect(world.submitted).toEqual(['please check why the cache test is flaky today'])
  expect(noteIn(dir, FLAKY).status).toBe('sent')
  // Taken out of the message before it was sent, so a later message with the same words isn't it.
  expect(dir.files.has(FILL)).toBe(false)
  await send($, 'rename the store helpers')
  expect(noteIn(dir, RENAME).status).toBe('open')
})

test('in T3 Code, a dropped message leaves the panel’s note open until the retry', async ($, on) => {
  const dir = fixture()
  const { world } = await inThread($, on, dir, [{ text: 'rename the store helpers', ids: [RENAME] }])
  world.drop = 'no'
  await send($, 'rename the store helpers')
  expect(noteIn(dir, RENAME).status).toBe('open')
  world.drop = undefined
  await send($, 'rename the store helpers')
  expect(noteIn(dir, RENAME).status).toBe('sent')
})

const LIST = '/cache/t3/list-mcp%3Aone.json'
test('in T3 Code, /jot leaves its numbers for the Claude Code that takes the next message', async ($, on) => {
  const dir = fixture()
  await inThread($, on, dir, [])
  await run($, 'jot', '')
  expect(JSON.parse(dir.files.get(LIST)?.text ?? '')).toEqual([FLAKY, RENAME])
})

test('in T3 Code, ;n reads the numbers an earlier Claude Code left', async ($, on) => {
  const dir = fixture()
  dir.files.set(LIST, { text: JSON.stringify([RENAME, FLAKY]), mtimeMs: 1 })
  const { world } = await inThread($, on, dir, [])
  await send($, ';1 and fix it')
  expect(world.submitted).toEqual(['rename the store helpers\n\nand fix it'])
  expect(noteIn(dir, RENAME).status).toBe('sent')
})
