// A message sent right after a reply starts its turn at once, and a one-shot run exits at once, while
// the hub holds the long poll. A headless Claude Code waits for a plugin's $.http.fetch at the end of
// each turn, but not for its $.http.stream; that isn't documented, so this runs the real one, against
// a stub model and a stub hub: no login, no model calls. CLAUDE_BIN names another `claude`.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CLAUDE = process.env.CLAUDE_BIN ?? 'claude'
const PLUGIN = process.env.PLUGIN_DIR ?? join(import.meta.dir, '../plugin')
// How long the hub holds a poll, and the most a turn or an exit may take: far enough apart that a
// slow machine isn't taken for a wait.
const HOLD_MS = 12_000
const SOON_MS = 5000
// How long the stub model takes: the first long poll is out before the turn ends.
const REPLY_MS = 1000

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

const startHub = () => {
  const polls = { held: 0 }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/changes' && url.searchParams.get('wait') !== '0') {
        polls.held += 1
        await Bun.sleep(HOLD_MS)
        polls.held -= 1
      }
      return Response.json({ notes: [], cursor: 1, hub: 'stub' })
    },
  })
  cleanups.push(() => void server.stop(true))
  return { url: `http://127.0.0.1:${server.port}`, polls }
}

const startModel = () => {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const { model = 'stub', stream = false } = (await request.json().catch(() => ({}))) as { model?: string; stream?: boolean }
      const usage = { input_tokens: 1, output_tokens: 1 }
      const message = { id: 'msg_stub', type: 'message', role: 'assistant', model, stop_sequence: null, usage }
      if (!stream) return Response.json({ ...message, content: [{ type: 'text', text: 'one' }], stop_reason: 'end_turn' })
      await Bun.sleep(REPLY_MS)
      const events = [
        { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'one' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
        { type: 'message_stop' },
      ]
      const body = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  cleanups.push(() => void server.stop(true))
  return `http://127.0.0.1:${server.port}`
}

// `claude -p` with a home, notes folder and cache of its own, syncing with the stub hub.
const startClaude = (hubUrl: string, args: string[]) => {
  const home = mkdtempSync(join(tmpdir(), 'ostrakon-turns-'))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  for (const name of ['config', 'notes', 'cache', 'work']) mkdirSync(join(home, name))
  const options = { hubUrl, hubToken: 'stub', mirrorDir: '' }
  const settings = JSON.stringify({ pluginConfigs: { 'ostrakon@inline': { options }, ostrakon: { options } } })
  const claude = Bun.spawn(
    [CLAUDE, '-p', '--output-format', 'stream-json', '--verbose', '--model', 'sonnet', '--plugin-dir', PLUGIN, '--settings', settings, ...args],
    {
      cwd: join(home, 'work'),
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, 'config'),
        OSTRAKON_CACHE: join(home, 'cache'),
        OSTRAKON_DIR: join(home, 'notes'),
        ANTHROPIC_BASE_URL: startModel(),
        ANTHROPIC_API_KEY: 'stub',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    },
  )
  cleanups.push(() => claude.kill())
  return claude
}

type Line = { type?: string; subtype?: string; is_error?: boolean }

async function* linesOf(output: ReadableStream<Uint8Array>): AsyncGenerator<{ line: Line; text: string }> {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of output) {
    rest += decoder.decode(chunk, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const text of lines) if (text !== '') yield { line: JSON.parse(text) as Line, text }
  }
}

test('a message sent right after a reply starts while the hub still holds the long poll', async () => {
  const hub = startHub()
  const claude = startClaude(hub.url, ['--input-format', 'stream-json'])
  let id = ''
  let sentAt = 0
  const send = () => {
    id = crypto.randomUUID()
    sentAt = performance.now()
    claude.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Say one.' }, uuid: id })}\n`)
    claude.stdin.flush()
  }
  // The waits of the messages sent while a poll was held: any other proves nothing.
  const waits: number[] = []
  let isHeld = false
  send()
  for await (const { line, text } of linesOf(claude.stdout)) {
    if (isHeld && text.includes('command_lifecycle') && text.includes('"started"') && text.includes(id)) {
      waits.push(Math.round(performance.now() - sentAt))
      if (waits.length === 2) break
    }
    if (line.type === 'result') {
      expect(line.is_error).toBe(false)
      isHeld = hub.polls.held > 0
      send()
    }
  }
  expect(waits).toHaveLength(2)
  expect(Math.max(...waits)).toBeLessThan(SOON_MS)
}, 90_000)

test('a one-shot run exits while the hub still holds the long poll', async () => {
  const hub = startHub()
  const claude = startClaude(hub.url, ['Say one.'])
  claude.stdin.end()
  let endedAt = 0
  for await (const { line } of linesOf(claude.stdout)) {
    if (line.type !== 'result') continue
    expect(line.is_error).toBe(false)
    endedAt = performance.now()
  }
  await claude.exited
  expect(endedAt).toBeGreaterThan(0)
  expect(hub.polls.held).toBeGreaterThan(0)
  expect(Math.round(performance.now() - endedAt)).toBeLessThan(SOON_MS)
}, 90_000)
