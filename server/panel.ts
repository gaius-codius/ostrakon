// The notes panel in T3 Code (SPEC §9.8): a small server on 127.0.0.1 that serves the page
// (panel/) and works on this machine's notes for it, as one more session of the store's.
//
//   ostrakon t3           what the T3 action runs, in a thread's terminal: says which thread and
//                         folder the page it opens is for, and starts the server if none runs
//   ostrakon t3 --setup   prints what to put in the T3 action
//   ostrakon t3 --serve   the server, in the foreground
//
// A page in T3's browser can't write to T3's message box, so it asks this server, which opens one of
// T3's own prompt links (t3code://threads/…?prompt=…) the way the desktop opens any link.
// Every /api call carries the key in ~/.config/ostrakon-panel/key: other people on this machine can
// reach the port, and so can any web page.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import manifest from '../plugin/.claude-plugin/plugin.json'
import { TOO_LONG, isTooLong } from '../plugin/src/cap'
import { bundleText, dispatchText, labelsOf } from '../plugin/src/model'
import { cacheDirOf, createStore, message } from '../plugin/src/store'
import { MAX_FILLS, fillPathOf, parseFills } from '../plugin/src/t3'
import type { Note, NoteProject, NoteStatus } from '../plugin/types'
import { folderProject, gitIn } from './folder'
import { settingsFileOf, settingsOf } from './jot'
import { createIO, planOf } from './sync'

// Out of the way of the ports people's own servers take.
export const DEFAULT_PORT = 47913
// T3 Code refuses a longer prompt in a link (PROMPT_LINK_MAX_PROMPT_LENGTH).
export const MAX_PROMPT = 8000
const CLAIM_MS = 20_000
// How long another T3 Code app can still take a thread one has taken: short, so its own next action isn't given this one's.
const SHARE_MS = 5000
const MAX_THREADS = 200
const ROOT = join(import.meta.dir, '..')
const TYPES: Record<string, string> = { js: 'text/javascript', css: 'text/css', html: 'text/html', woff2: 'font/woff2', svg: 'image/svg+xml' }
const FILES: Record<string, string> = {
  'panel.js': 'panel/dist/panel.js',
  'panel.css': 'panel/dist/panel.css',
  'favicon.svg': 'server/public/favicon.svg',
  'sw.js': 'panel/sw.js',
}
// What opening a link needs of the desktop. The thread's terminal has it; a service may not.
const DESKTOP = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS']

export type Env = Record<string, string | undefined>
// What /healthz answers: the version, and the commit for a checkout that follows main.
const hello = () => {
  const commit = Bun.spawnSync(['git', '-C', ROOT, 'rev-parse', '--short', 'HEAD'], { stderr: 'ignore' }).stdout.toString().trim()
  return `ok ${manifest.version}${commit && ` ${commit}`}`
}
export type Thread = { thread: string; environment: string; project: NoteProject }
type Registration = { thread: string; environment: string; cwd: string; desktop: Record<string, string> }

const keyFileOf = (home: string) => join(home, '.config/ostrakon-panel/key')
const portOf = (env: Env) => Number(env.OSTRAKON_PANEL_PORT) || DEFAULT_PORT

// The key, made on first use; only the person can read its file.
export const keyOf = (home: string) => {
  const file = keyFileOf(home)
  try {
    const key = readFileSync(file, 'utf8').trim()
    if (key !== '') return key
  } catch {}
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
  try {
    // Exclusive: of two first runs at once, one makes it and the other reads it.
    writeFileSync(file, `${Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' })
  } catch {
    chmodSync(file, 0o600)
  }
  const key = readFileSync(file, 'utf8').trim()
  if (key === '') throw new Error(`${file} is empty: delete it and try again`)
  return key
}

export const promptLink = (at: Pick<Thread, 'environment' | 'thread'>, text: string) =>
  `t3code://threads/${encodeURIComponent(at.environment)}/${encodeURIComponent(at.thread)}?prompt=${encodeURIComponent(text)}`

const openLink = async (link: string, env: Env) => {
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const child = Bun.spawn([command, link], { env, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  // Left to run past this wait, never killed: with T3 closed, it's T3 itself.
  if ((await Promise.race([child.exited, Bun.sleep(10_000)])) || child.exitCode) throw new Error(`${command} couldn't open T3 Code`)
}

// Whether the page is on another computer: T3 Code there, connected to this one, loads it through its
// own tunnel, so only the system the browser names tells. Two computers with the same system look like one.
const SYSTEMS: Partial<Record<NodeJS.Platform, RegExp>> = { darwin: /Macintosh/, linux: /Linux/, win32: /Windows/ }
export const isElsewhere = (agent: string, platform = process.platform) =>
  Object.values(SYSTEMS).some(system => system.test(agent)) && !(SYSTEMS[platform]?.test(agent) ?? true)

const isWaiting = (note: Note) => !note.deleted && (note.status === 'open' || note.status === 'proposed')
const STATUSES: NoteStatus[] = ['open', 'proposed', 'sent', 'archived', 'dismissed']
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const sameText = (a: string, b: string) => {
  const [x, y] = [a, b].map(value => new Bun.CryptoHasher('sha256').update(value).digest())
  return x !== undefined && y !== undefined && crypto.timingSafeEqual(x, y)
}

export const createPanel = (home: string, env: Env, key: string, { open = openLink, stop = () => {} }: { open?: typeof openLink; stop?: () => void } = {}) => {
  const plan = planOf(home, env, settingsOf(settingsFileOf(home, env), home, env.CLAUDE_CODE_PLUGIN_DIRS))
  const store = createStore(plan.notesDir)
  const io = createIO({ dir: plan.root, home, cache: plan.cache }, console.error, () => {})
  const cache = cacheDirOf({ home, cache: plan.cache })
  const threadsFile = join(cache, 't3/threads.json')
  // As it was when this server started, not as it is now.
  const started = hello()
  let isLoaded = false
  let desktop: Record<string, string> = {}

  // Whole or not at all: the mod reads these files while they're written.
  const save = (file: string, value: unknown) => {
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
    const staged = `${file}.${process.pid}`
    writeFileSync(staged, JSON.stringify(value), { mode: 0o600 })
    renameSync(staged, file)
  }

  // The threads pages were opened in, kept so a page still works after this server restarts.
  const threads = new Map<string, Thread>()
  try {
    for (const thread of JSON.parse(readFileSync(threadsFile, 'utf8')) as Thread[]) threads.set(thread.thread, thread)
  } catch {}

  // T3's action has one fixed address, so a page starts without knowing its thread. The action's
  // command says it, just before or after the page loads; pages and threads are matched in order.
  // T3 Code open on two computers opens the tab in both, so they're matched for each app (`client`) apart.
  let said: { thread: string; at: number; takenBy: Set<string> }[] = []
  let waiting: { client: string; tab: string; take: (thread: string) => void }[] = []
  // A tab that asks again gets the thread it had: T3 can load the action's address twice.
  const claimed = new Map<string, string>()
  const register = async ({ thread, environment, cwd, desktop: names }: Registration) => {
    const project = await folderProject(cwd, gitIn(cwd, env))
    threads.delete(thread)
    threads.set(thread, { thread, environment, project })
    for (const old of [...threads.keys()].slice(0, -MAX_THREADS)) threads.delete(old)
    save(threadsFile, [...threads.values()])
    desktop = Object.fromEntries(DESKTOP.flatMap(name => (typeof names?.[name] === 'string' ? [[name, names[name]]] : [])))
    // The first waiting page of each app.
    const next = waiting.filter((page, i) => waiting.findIndex(other => other.client === page.client) === i)
    waiting = waiting.filter(page => !next.includes(page))
    said.push({ thread, at: Date.now(), takenBy: new Set(next.map(page => page.client)) })
    for (const page of next) page.take(thread)
  }
  const claim = (client: string, tab: string, waitMs: number) =>
    new Promise<string | undefined>(resolve => {
      const had = claimed.get(tab)
      if (had !== undefined) return resolve(had)
      const give = (thread: string) => {
        if (tab !== '') claimed.set(tab, thread)
        for (const old of [...claimed.keys()].slice(0, -MAX_THREADS)) claimed.delete(old)
        resolve(thread)
      }
      // The page that asked before this one is gone.
      if (tab !== '') waiting = waiting.filter(other => other.tab !== tab)
      said = said.filter(({ at, takenBy }) => Date.now() - at < (takenBy.size === 0 ? CLAIM_MS : SHARE_MS))
      const ready = said.find(({ takenBy }) => !takenBy.has(client))
      if (ready) {
        ready.takenBy.add(client)
        return give(ready.thread)
      }
      const take = (thread: string) => {
        clearTimeout(timer)
        give(thread)
      }
      const timer = setTimeout(() => {
        waiting = waiting.filter(other => other.take !== take)
        resolve(undefined)
      }, waitMs)
      waiting.push({ client, tab, take })
    })

  const read = async () => {
    if (isLoaded) await store.scan(io)
    else await store.loadAll(io)
    isLoaded = true
    return Object.values(io.view.notes)
  }
  const ctxOf = (all: Note[], current: NoteProject) => {
    const projects = new Map([[current.key, current]])
    for (const note of all) if (note.project && !projects.has(note.project.key)) projects.set(note.project.key, note.project)
    return { now: Date.now(), current, labels: labelsOf([...projects.values()]) }
  }

  // The picked notes as one prompt, worded as the pane words them, into the thread's message box.
  const put = async (at: Thread, ids: unknown[], agent: string) => {
    const all = await read()
    const picked = ids.flatMap(id => all.filter(note => note.id === id && isWaiting(note)))
    if (picked.length === 0 || picked.length !== ids.length) return json({ error: 'A note is no longer open' }, 409)
    const ctx = ctxOf(all, at.project)
    const [first] = picked
    const prompt = (picked.length === 1 && first ? dispatchText(ctx, first) : bundleText(ctx, picked)).trim()
    // For the page to copy instead.
    if (prompt.length > MAX_PROMPT) return json({ error: 'Too long for T3 Code', prompt }, 413)
    // Before the link: once it's open, the person can send. The mod marks the notes sent from this.
    const file = fillPathOf(cache, at.thread)
    // Each on its own too: T3 leaves the cursor at the top, so the person's words can land inside.
    const each = picked.length === 1 ? [] : picked.map(note => ({ text: dispatchText(ctx, note).trim(), ids: [note.id] }))
    const puts = [...each, { text: prompt, ids: picked.map(note => note.id) }]
    const held = parseFills(await io.read(file).catch(() => '')).filter(fill => !puts.some(({ text }) => text === fill.text))
    save(file, [...held, ...puts].slice(-MAX_FILLS))
    // Opened here, it would fill the message box of this computer's T3 Code.
    if (isElsewhere(agent)) return json({ link: promptLink(at, prompt) })
    try {
      await open(promptLink(at, prompt), { ...env, ...desktop })
    } catch (error) {
      return json({ error: message(error), prompt }, 502)
    }
    return json({ ok: true })
  }

  const jot = async (at: Thread, said: unknown) => {
    const note = text(said).trim()
    if (note === '') return json({ error: 'Nothing to save' }, 400)
    if (isTooLong(note)) return json({ error: TOO_LONG }, 413)
    // A machine's first note: the folder is made, unless one that held notes is away.
    await store.checkHere(io)
    await io.mkdirs(plan.dir)
    return json({ note: await store.create(io, { text: note, by: 'you', project: at.project }) })
  }

  // `seen` is the note's `updated` as the page has it: a change made elsewhere since isn't undone or
  // written over, and the page is told.
  const change = async (body: Record<string, unknown>) => {
    const { id, seen, status } = body
    if (typeof id !== 'string' || typeof seen !== 'string') return json({ error: 'expected { id, seen }' }, 400)
    if (status !== undefined && !STATUSES.includes(status as NoteStatus)) return json({ error: 'no such status' }, 400)
    const edited = body.text === undefined ? undefined : text(body.text)
    if (edited !== undefined && edited.trim() === '') return json({ error: 'A note needs some text' }, 400)
    let why: string | undefined
    const note = await store.change(io, id, fresh => {
      if (fresh.deleted || fresh.updated !== seen) why = 'Changed elsewhere since'
      else if (edited !== undefined && isTooLong(edited, fresh.text)) why = TOO_LONG
      if (why !== undefined) return undefined
      const next = { ...fresh, ...(edited === undefined ? {} : { text: edited }) }
      if (status === undefined) return next
      return { ...next, status: status as NoteStatus, sentAt: status === 'sent' ? new Date().toISOString() : null }
    })
    return why === undefined ? json({ note }) : json({ error: why }, 409)
  }

  const api = async (request: Request, path: string): Promise<Response> => {
    const body = request.method === 'POST' ? (((await request.json()) ?? {}) as Record<string, unknown>) : {}
    if (path === '/api/register' && request.method === 'POST') {
      if (![body.thread, body.environment, body.cwd].every(value => typeof value === 'string' && value !== ''))
        return json({ error: 'expected { thread, environment, cwd }' }, 400)
      await register(body as Registration)
      return json({ version: manifest.version })
    }
    // From a newer ostrakon, which starts its own in this one's place.
    if (path === '/api/stop' && request.method === 'POST') {
      setTimeout(stop, 50)
      return json({ ok: true })
    }
    if (path === '/api/claim' && request.method === 'POST') {
      const thread = await claim(text(body.client), text(body.tab), Math.min(CLAIM_MS, Number(body.wait) || 0))
      return thread === undefined ? json({ error: 'no thread' }, 404) : json({ thread })
    }
    const at = threads.get(text(body.thread) || (new URL(request.url).searchParams.get('thread') ?? ''))
    if (!at) return json({ error: 'no such thread' }, 404)
    if (path === '/api/notes' && request.method === 'GET') {
      const all = await read()
      return json({ project: at.project, notes: all.filter(isWaiting), problems: io.view.problems.length })
    }
    if (request.method !== 'POST') return json({ error: 'not found' }, 404)
    if (path === '/api/put') return put(at, Array.isArray(body.ids) ? body.ids : [], request.headers.get('user-agent') ?? '')
    if (path === '/api/jot') return jot(at, body.text)
    if (path === '/api/change') return change(body)
    return json({ error: 'not found' }, 404)
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    // By this machine's own name only, so a web page can't reach it through a name of its own (DNS rebinding).
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return new Response('forbidden', { status: 403 })
    const path = url.pathname
    if (path === '/healthz') return new Response(`${started}\n`)
    if (path.startsWith('/api/')) {
      const origin = request.headers.get('origin')
      if (origin !== null && origin !== url.origin) return json({ error: 'forbidden' }, 403)
      if (!sameText(request.headers.get('authorization') ?? '', `Bearer ${key}`)) return json({ error: 'unauthorized' }, 401)
      try {
        return await api(request, path)
      } catch (error) {
        if (error instanceof SyntaxError) return json({ error: 'invalid JSON body' }, 400)
        console.error(`${request.method} ${path} failed: ${message(error)}`)
        return json({ error: message(error) }, 500)
      }
    }
    if (request.method !== 'GET') return new Response('method not allowed', { status: 405 })
    const name = path.slice(1)
    const font = /^fonts\/[a-z0-9-]+\.woff2$/.test(name) ? `server/public/${name}` : undefined
    // A thread's page is /t/<thread>, so a reload stays in its thread.
    const found = path === '/' || /^\/t\/[^/]+$/.test(path) ? 'panel/index.html' : (font ?? FILES[name])
    const file = found === undefined ? undefined : Bun.file(join(ROOT, found))
    if (!file || !(await file.exists())) return new Response('not found', { status: 404 })
    const type = TYPES[(found ?? '').slice((found ?? '').lastIndexOf('.') + 1)] ?? 'application/octet-stream'
    return new Response(file, {
      headers: {
        'content-type': type.startsWith('text/') ? `${type}; charset=utf-8` : type,
        'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    })
  }
}

const running = async (port: number) =>
  fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })
    .then(async response => (await response.text()).trim())
    .catch(() => undefined)
// `ok <version> <commit>` is ours. Another program's answer never gets the key.
const isOurs = (answer: string | undefined) => answer === undefined || /^ok \d+\.\d+\.\d+\S*( \w+)?$/.test(answer)

const fail = (why: string): never => {
  console.error(`ostrakon t3: ${why}`)
  process.exit(1)
}

const post = (home: string, port: number, path: string, body: object) =>
  fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${keyOf(home)}` }, body: JSON.stringify(body) })

// The server up, as this checkout has it. The key goes only to one that's ours.
const start = async (home: string, env: Env, port: number) => {
  // After an update, the one running is the old code.
  const found = await running(port)
  const taken = `another program uses port ${port}: set OSTRAKON_PANEL_PORT to a free one, and run ostrakon t3 --setup again`
  if (!isOurs(found)) return fail(taken)
  if (found !== undefined && found !== hello()) {
    await post(home, port, '/api/stop', {}).catch(() => undefined)
    for (let tries = 0; tries < 20 && (await running(port)) !== undefined; tries++) await Bun.sleep(50)
  }
  if ((await running(port)) === undefined) {
    // Its own session, so it outlives the thread's terminal.
    const child = Bun.spawn([process.execPath, '--no-env-file', '--config=/dev/null', import.meta.path, '--serve'], {
      cwd: home,
      env,
      detached: true,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    })
    child.unref()
    for (let tries = 0; tries < 50 && (await running(port)) === undefined; tries++) await Bun.sleep(100)
  }
  if (!isOurs(await running(port))) return fail(taken)
}

// The action's command: quick, and quiet when it works.
const register = async (home: string, env: Env) => {
  const thread = env.T3CODE_THREAD_ID?.trim()
  if (!thread) return fail('run this from a T3 Code action (ostrakon t3 --setup says how)')
  const file = join(env.T3CODE_HOME || join(home, '.t3'), 'userdata/environment-id')
  let environment = ''
  try {
    environment = readFileSync(file, 'utf8').trim()
  } catch {}
  if (environment === '') return fail(`couldn't read T3 Code's environment id: ${file}`)
  const port = portOf(env)
  await start(home, env, port)
  const response = await post(home, port, '/api/register', {
    thread,
    environment,
    cwd: process.cwd(),
    desktop: Object.fromEntries(DESKTOP.flatMap(name => (env[name] ? [[name, env[name]]] : []))),
  }).catch(() => undefined)
  if (!response) return fail(`the panel didn't start: ostrakon t3 --serve says why (port ${port})`)
  if (!response.ok)
    return fail(response.status === 401 ? 'the key changed: run ostrakon t3 --setup again, and close the old panel' : `the panel answered ${response.status}`)
}

const setup = async (home: string, env: Env) => {
  // Up before the action's first run, which opens the page before it can start this.
  await start(home, env, portOf(env))
  console.log(`For T3 Code threads that run on this computer, ${hostname()}.

In T3 Code: Settings → Projects → Default actions → Add action.

  Name         Notes
  Keybinding   your choice, such as alt+n
  Command      ostrakon t3; exit
  Preview URL  http://127.0.0.1:${portOf(env)}/#${keyOf(home)}

  Turn on      Open preview automatically when this action runs
  Leave off    everything else

Running it on worktree creation can open the panel on the wrong thread.

The preview URL holds the key to your notes on ${hostname()}: don't put it in a file you share, such as t3.json.`)
}

if (import.meta.main) {
  const [flag] = process.argv.slice(2)
  const home = process.env.HOME ?? ''
  if (flag === undefined) await register(home, process.env)
  else if (flag === '--setup') await setup(home, process.env)
  else if (flag === '--serve') {
    const port = portOf(process.env)
    try {
      Bun.serve({ hostname: '127.0.0.1', port, idleTimeout: 60, fetch: createPanel(home, process.env, keyOf(home), { stop: () => process.exit(0) }) })
      console.log(`ostrakon panel ${manifest.version} on 127.0.0.1:${port}`)
    } catch (error) {
      fail(message(error))
    }
  } else fail(`unknown option ${flag}: use --setup or --serve`)
}
