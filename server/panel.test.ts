// The notes panel's server (panel.ts): who it answers, which thread a page gets, what goes into T3.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseNote } from '../plugin/src/frontmatter'
import { cacheDirOf } from '../plugin/src/store'
import { fillPathOf, parseFills } from '../plugin/src/t3'
import type { Note } from '../plugin/types'
import { createPanel, isElsewhere, keyOf, promptLink } from './panel'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const KEY = 'test-key'
const THREAD = 'mcp:thread-1'
const setUp = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ostrakon-panel-')))
  dirs.push(home)
  for (const name of ['cc', 'infra']) {
    mkdirSync(join(home, name))
    Bun.spawnSync(['git', 'init', '-q', join(home, name)])
  }
  const env = { HOME: home, PATH: process.env.PATH, OSTRAKON_DIR: join(home, 'data'), OSTRAKON_CACHE: join(home, 'cache') }
  const opened: string[] = []
  const desk = { isBroken: false }
  const make = () =>
    createPanel(home, env, KEY, {
      open: async link => {
        if (desk.isBroken) throw new Error('no desktop')
        opened.push(link)
      },
    })
  let handle = make()
  const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
    const response = await handle(
      new Request(`http://127.0.0.1:8791${path}`, {
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        headers: { authorization: `Bearer ${KEY}`, ...headers },
      }),
    )
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown> & { note: Note; notes: Note[]; error?: string; prompt?: string },
    }
  }
  const register = (thread = THREAD, project = 'cc') => call('/api/register', { thread, environment: 'env-1', cwd: join(home, project), desktop: {} })
  const jot = async (text: string, thread = THREAD) => (await call('/api/jot', { thread, text })).body.note
  const onDisk = () =>
    readdirSync(join(home, 'data/notes'))
      .filter(name => name.endsWith('.md'))
      .map(name => parseNote(readFileSync(join(home, 'data/notes', name), 'utf8')))
  const restart = () => {
    handle = make()
  }
  return { home, env, opened, desk, call, register, jot, onDisk, restart, raw: (request: Request) => handle(request) }
}

test('answers only with the key, from its own page, by this machine’s own name', async () => {
  const { call, register, raw } = setUp()
  await register()
  const path = `/api/notes?thread=${THREAD}`
  expect((await call(path)).status).toBe(200)
  expect((await call(path, undefined, { authorization: 'Bearer wrong' })).status).toBe(401)
  expect((await call(path, undefined, { origin: 'https://example.com' })).status).toBe(403)
  expect((await call(path, undefined, { origin: 'http://127.0.0.1:3000' })).status).toBe(403)
  expect((await call(path, undefined, { origin: 'http://127.0.0.1:8791' })).status).toBe(200)
  const rebound = await raw(new Request(`http://evil.example:8791${path}`, { headers: { authorization: `Bearer ${KEY}` } }))
  expect(rebound.status).toBe(403)
})

test('serves the page and its files, and nothing else', async () => {
  const { raw } = setUp()
  const get = (path: string) => raw(new Request(`http://127.0.0.1:8791${path}`))
  for (const path of ['/', '/t/mcp%3Aabc', '/panel.js', '/panel.css', '/sw.js', '/favicon.svg']) expect((await get(path)).status).toBe(200)
  const css = await (await get('/panel.css')).text()
  const fonts = [...css.matchAll(/\/fonts\/[a-z0-9-]+\.woff2/g)].map(match => match[0])
  expect(fonts.length).toBeGreaterThan(0)
  for (const font of fonts) expect((await get(font)).status).toBe(200)
  for (const path of ['/fonts/../app.js', '/fonts/%2e%2e/app.js', '/server/panel.ts', '/api', '/t/a/b']) expect((await get(path)).status).toBe(404)
  expect(await (await get('/')).text()).not.toContain(KEY)
})

test('the key is made once, for the person only', () => {
  const { home } = setUp()
  const key = keyOf(home)
  expect(key.length).toBeGreaterThan(30)
  expect(keyOf(home)).toBe(key)
  expect(statSync(join(home, '.config/ostrakon-panel/key')).mode & 0o777).toBe(0o600)
})

test('a page gets the thread its action ran in, whichever comes first', async () => {
  const { call, register } = setUp()
  await register('early')
  expect((await call('/api/claim', { wait: 0 })).body.thread).toBe('early')
  const page = call('/api/claim', { wait: 2000 })
  await register('late')
  expect((await page).body.thread).toBe('late')
  // Taken already.
  expect((await call('/api/claim', { wait: 10 })).status).toBe(404)

  // T3 loads the action's address again: the same tab gets its thread again, and one page waits, not two.
  const gone = call('/api/claim', { tab: 'a', wait: 50 })
  const again = call('/api/claim', { tab: 'a', wait: 2000 })
  await register('mine')
  expect((await again).body.thread).toBe('mine')
  expect((await gone).status).toBe(404)
  expect((await call('/api/claim', { tab: 'a', wait: 0 })).body.thread).toBe('mine')
  await register('theirs')
  expect((await call('/api/claim', { tab: 'b', wait: 0 })).body.thread).toBe('theirs')
})

test('T3 Code open on two computers opens the tab in both, and each gets the thread', async () => {
  const { call, register } = setUp()
  const claim = async (client: string, tab: string, wait = 0) => (await call('/api/claim', { client, tab, wait })).body.thread
  // Both ask before the command says the thread.
  const both = [claim('office', 'o1', 2000), claim('mac', 'm1', 2000)]
  await register('one')
  expect(await Promise.all(both)).toEqual(['one', 'one'])
  // One asks before, one after.
  const first = claim('office', 'o2', 2000)
  await register('two')
  expect(await first).toBe('two')
  expect(await claim('mac', 'm2')).toBe('two')
  // Two actions in a row: each app's tabs get them in order.
  await register('three')
  await register('four')
  expect(await claim('mac', 'm3')).toBe('three')
  expect(await claim('office', 'o3')).toBe('three')
  expect(await claim('office', 'o4')).toBe('four')
  expect(await claim('mac', 'm4')).toBe('four')
  // Another tab of the same app isn't this action's.
  expect(await claim('mac', 'm5', 10)).toBeUndefined()
  // One waiting tab of an app gets it, not all of them.
  const waiting = [claim('mac', 'm6', 2000), claim('mac', 'm7', 50)]
  await register('five')
  expect(await Promise.all(waiting)).toEqual(['five', undefined])
})

test('a page still knows its thread after the server restarts', async () => {
  const { call, register, restart } = setUp()
  await register()
  restart()
  expect((await call(`/api/notes?thread=${THREAD}`)).body.project).toMatchObject({ name: 'cc' })
  expect((await call('/api/notes?thread=other')).status).toBe(404)
})

test('saves a note to the thread’s project', async () => {
  const { register, jot, call, onDisk } = setUp()
  await register()
  await jot('  call the plumber ')
  expect(onDisk()).toMatchObject([{ text: 'call the plumber', by: 'you', status: 'open', project: { name: 'cc' } }])
  expect((await call('/api/jot', { thread: THREAD, text: ' ' })).status).toBe(400)
  expect((await call('/api/jot', { thread: THREAD, text: 'x'.repeat(70_000) })).status).toBe(413)
})

test('puts notes in the message box, and tells the mod which', async () => {
  const { home, register, jot, call, opened, onDisk } = setUp()
  await register()
  await register('infra-thread', 'infra')
  const mine = await jot('fix the test\nthen rename & ship 100%')
  const other = await jot('bump the cert', 'infra-thread')
  expect((await call('/api/put', { thread: THREAD, ids: [mine.id] })).status).toBe(200)
  expect(opened[0]).toBe(promptLink({ environment: 'env-1', thread: THREAD }, mine.text))
  expect(new URL(opened[0] ?? '').searchParams.get('prompt')).toBe(mine.text)
  await call('/api/put', { thread: THREAD, ids: [mine.id, other.id] })
  const both = new URL(opened[1] ?? '').searchParams.get('prompt') ?? ''
  expect(both).toStartWith('Please look at these notes from my ostrakon:')
  expect(both).toContain('- [infra] bump the cert')
  const fills = parseFills(readFileSync(fillPathOf(cacheDirOf({ home, cache: join(home, 'cache') }), THREAD), 'utf8'))
  expect(fills).toEqual([
    { text: mine.text, ids: [mine.id] },
    { text: '[infra] bump the cert', ids: [other.id] },
    { text: both, ids: [mine.id, other.id] },
  ])
  // Not sent: only put there.
  expect(onDisk().every(note => note.status === 'open')).toBe(true)
})

test('hands the text back when T3 can’t take it', async () => {
  const { register, jot, call, opened, desk } = setUp()
  await register()
  const long = await jot('x'.repeat(8001))
  expect(await call('/api/put', { thread: THREAD, ids: [long.id] })).toMatchObject({ status: 413, body: { prompt: long.text } })
  const note = await jot('short')
  desk.isBroken = true
  expect(await call('/api/put', { thread: THREAD, ids: [note.id] })).toMatchObject({ status: 502, body: { prompt: 'short' } })
  expect(opened).toEqual([])
  expect((await call('/api/put', { thread: THREAD, ids: ['gone'] })).status).toBe(409)
})

test('archives, restores, edits and marks sent, but never over a newer change', async () => {
  const { register, jot, call, onDisk } = setUp()
  await register()
  const note = await jot('first')
  const change = (seen: string, edit: object) => call('/api/change', { thread: THREAD, id: note.id, seen, ...edit })
  const archived = (await change(note.updated, { status: 'archived' })).body.note
  expect((await call(`/api/notes?thread=${THREAD}`)).body.notes).toEqual([])
  expect(await change(note.updated, { text: 'stale' })).toMatchObject({ status: 409, body: { error: 'Changed elsewhere since' } })
  const open = (await change(archived.updated, { status: 'open' })).body.note
  const edited = (await change(open.updated, { text: 'second' })).body.note
  await change(edited.updated, { status: 'sent' })
  expect(onDisk()).toMatchObject([{ text: 'second', status: 'sent', sentAt: expect.any(String) }])
  expect((await change(edited.updated, { status: 'nonsense' })).status).toBe(400)
})

test('the action’s command starts the server and names its thread', async () => {
  const { home, env } = setUp()
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port
  await probe.stop(true)
  mkdirSync(join(home, '.t3/userdata'), { recursive: true })
  const run = (extra: Record<string, string>) =>
    Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 't3'], {
      cwd: join(home, 'cc'),
      env: { ...env, OSTRAKON_PANEL_PORT: String(port), ...extra },
    })
  expect(run({}).stderr.toString()).toContain('run this from a T3 Code action')
  expect(run({ T3CODE_THREAD_ID: THREAD }).stderr.toString()).toContain('environment id')
  writeFileSync(join(home, '.t3/userdata/environment-id'), 'env-1\n')
  try {
    const ran = run({ T3CODE_THREAD_ID: THREAD })
    expect(ran.stderr.toString()).toBe('')
    expect(ran.exitCode).toBe(0)
    const response = await fetch(`http://127.0.0.1:${port}/api/claim`, {
      method: 'POST',
      headers: { authorization: `Bearer ${keyOf(home)}` },
      body: '{"wait":0}',
    })
    expect(await response.json()).toEqual({ thread: THREAD })
  } finally {
    await fetch(`http://127.0.0.1:${port}/api/stop`, { method: 'POST', headers: { authorization: `Bearer ${keyOf(home)}` }, body: '{}' }).catch(() => undefined)
  }
  expect(existsSync(join(home, 'cache'))).toBe(true)
})

test('never gives the key to another program on its port', async () => {
  const { home, env } = setUp()
  const asked: string[] = []
  const other = Bun.serve({
    port: 0,
    fetch: request => {
      asked.push(`${new URL(request.url).pathname} ${request.headers.get('authorization') ?? ''}`)
      return new Response('Not Found', { status: 404 })
    },
  })
  mkdirSync(join(home, '.t3/userdata'), { recursive: true })
  writeFileSync(join(home, '.t3/userdata/environment-id'), 'env-1')
  const child = Bun.spawn(['bash', join(import.meta.dir, '../bin/ostrakon'), 't3'], {
    cwd: join(home, 'cc'),
    env: { ...env, OSTRAKON_PANEL_PORT: String(other.port), T3CODE_THREAD_ID: THREAD },
    stderr: 'pipe',
  })
  const said = await new Response(child.stderr).text()
  await other.stop(true)
  expect(said).toContain('another program uses port')
  expect(asked).toEqual(['/healthz '])
})

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36'
const LINUX = MAC.replace('Macintosh; Intel Mac OS X 10_15_7', 'X11; Linux x86_64')
const WINDOWS = MAC.replace('Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64')

test('tells a page on another computer by its system, and takes one it can’t place as this one', () => {
  expect(isElsewhere(MAC, 'linux')).toBe(true)
  expect(isElsewhere(WINDOWS, 'linux')).toBe(true)
  expect(isElsewhere(LINUX, 'darwin')).toBe(true)
  expect(isElsewhere(LINUX, 'linux')).toBe(false)
  expect(isElsewhere(MAC, 'darwin')).toBe(false)
  expect(isElsewhere('', 'linux')).toBe(false)
  expect(isElsewhere(MAC, 'freebsd')).toBe(false)
})

test('for a page on another computer, gives it the link and opens nothing here', async () => {
  const { env, home, opened, call, register, jot } = setUp()
  await register()
  const note = await jot('from the laptop')
  const agent = process.platform === 'darwin' ? LINUX : MAC
  const { status, body } = await call('/api/put', { thread: THREAD, ids: [note.id] }, { 'user-agent': agent })
  expect(status).toBe(200)
  expect(body).toEqual({ link: promptLink({ environment: 'env-1', thread: THREAD }, note.text) } as never)
  expect(opened).toEqual([])
  // The mod still marks it sent: the thread runs here.
  const fills = parseFills(readFileSync(fillPathOf(cacheDirOf({ home, cache: env.OSTRAKON_CACHE }), THREAD), 'utf8'))
  expect(fills.map(fill => fill.ids)).toEqual([[note.id]])
})
