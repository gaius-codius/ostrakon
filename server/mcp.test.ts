// `ostrakon mcp` as an agent runs it: the command, JSON-RPC lines in and out, a folder of its own.
import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseNote } from '../plugin/src/frontmatter'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setUp = (remote?: string) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ostrakon-mcp-')))
  dirs.push(home)
  const cwd = join(home, 'cc')
  mkdirSync(join(cwd, 'sub'), { recursive: true })
  Bun.spawnSync(['git', 'init', '-q', cwd])
  if (remote) Bun.spawnSync(['git', '-C', cwd, 'remote', 'add', 'origin', remote])
  return { home, cwd }
}

type Reply = { id: unknown; result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean }; error?: { code: number } }

const talk = async ({ home, cwd }: { home: string; cwd: string }, lines: (object | string)[]) => {
  const env = { HOME: home, PATH: process.env.PATH ?? '', OSTRAKON_DIR: join(home, 'data'), OSTRAKON_CACHE: join(home, 'cache') }
  const input = `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify({ jsonrpc: '2.0', ...line }))).join('\n')}\n`
  const child = Bun.spawn(['bash', join(import.meta.dir, '../bin/ostrakon'), 'mcp'], { cwd, env, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return {
    replies: out
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line) as Reply),
    err,
    code,
  }
}
const call = (id: number, name: string, args: object = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } })
const textOf = (reply: Reply | undefined) => reply?.result?.content?.[0]?.text ?? ''
const notesIn = (home: string) => {
  const dir = join(home, 'data/notes')
  return readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .map(name => parseNote(readFileSync(join(dir, name), 'utf8')))
}

test('greets, lists its tools, and answers what it does not know', async () => {
  const { replies, code } = await talk(setUp(), [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'resources/list' },
    'not json',
    call(4, 'nope'),
    { id: 5, method: 'ping' },
  ])
  expect(code).toBe(0)
  expect(replies.map(reply => reply.id)).toEqual([1, 2, 3, null, 4, 5])
  expect(replies[0]?.result?.protocolVersion).toBe('2025-06-18')
  expect(replies[1]?.result?.tools).toMatchObject([{ name: 'jot' }, { name: 'notes' }, { name: 'archive' }])
  expect([replies[2], replies[3], replies[4]].map(reply => reply?.error?.code)).toEqual([-32601, -32700, -32602])
})

test("jots under the folder's project, once, and lists and archives it", async () => {
  const world = setUp('git@github.com:me/cc.git')
  const { replies } = await talk({ ...world, cwd: join(world.cwd, 'sub') }, [
    call(1, 'jot', { note: 'fix the flaky test' }),
    call(2, 'jot', { note: 'Fix the  flaky test' }),
    call(3, 'notes'),
    call(4, 'jot', { note: ' ' }),
    call(5, 'jot', { note: 'x', project: 'nowhere' }),
  ])
  const [note, ...others] = notesIn(world.home)
  expect(others).toEqual([])
  expect(note).toMatchObject({ text: 'fix the flaky test', status: 'open', project: { key: 'github.com/me/cc', name: 'cc', path: world.cwd } })
  expect(textOf(replies[0])).toContain(note?.id ?? '?')
  expect(textOf(replies[1])).toContain('not saved again')
  expect(textOf(replies[2])).toContain('1 waiting in cc:')
  expect([replies[3], replies[4]].map(reply => reply?.result?.isError)).toEqual([true, true])

  const again = await talk(world, [
    call(1, 'archive', { id: note?.id }),
    call(2, 'archive', { id: note?.id }),
    call(3, 'archive', { id: 'none' }),
    call(4, 'notes'),
  ])
  expect(textOf(again.replies[0])).toBe(`Archived ${note?.id}.`)
  expect([again.replies[1], again.replies[2]].map(reply => reply?.result?.isError)).toEqual([true, true])
  expect(textOf(again.replies[3])).toBe('No notes waiting in cc.')
  expect(notesIn(world.home)[0]?.status).toBe('archived')
})

test('settings that are not JSON are named, and it stops', async () => {
  const world = setUp()
  mkdirSync(join(world.home, '.claude'))
  writeFileSync(join(world.home, '.claude/settings.json'), '{')
  const { err, code } = await talk(world, [])
  expect(code).toBe(1)
  expect(err).toContain('.claude/settings.json')
})
