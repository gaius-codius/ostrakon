// ctrl+s's send (SPEC §14.6): through jot() with fake deps (a temp HOME, a fetch that fails or
// hangs), so no test reaches the real notes or hub. The project: @name, the starting folder's, none.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseNote, serializeNote } from '../plugin/src/frontmatter.ts'
import type { Note } from '../plugin/types'
import { MAX_BYTES, TOO_LONG } from '../plugin/src/cap.ts'
import type { JotDeps } from '../server/jot.ts'
import { folderProjectKey, type Git, gitIn, knownFolderProject, NOTHING, needsNote, send, textToSend } from './send.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-scratch-send-'))
  dirs.push(dir)
  return dir
}

const NOW = Date.parse('2026-12-01T10:00:00Z')
const offline: JotDeps['fetch'] = () => Promise.reject(new Error('no network'))
const cc = { key: 'github.com/me/cc', name: 'cc', path: '/w/cc' }
const tools = { key: 'path:/w/tools', name: 'tools', path: '/w/tools' }

const older = (id: string, project: Note['project']): Note => ({
  id,
  status: 'open',
  by: 'you',
  created: '2026-11-10T01:00:00.000Z',
  updated: '2026-11-10T01:00:00.000Z',
  origin: 'laptop',
  project,
  context: {},
  sentAt: null,
  deleted: false,
  text: 'older',
  extra: [],
})

const setup = (env: JotDeps['env'] = {}, fetch: JotDeps['fetch'] = offline) => {
  const home = temp()
  const dir = join(home, '.local/share/ostrakon/notes')
  mkdirSync(dir, { recursive: true })
  for (const [i, project] of [cc, tools].entries())
    writeFileSync(join(dir, `01JA7K2M3Q9X4ZB6C8D0EFGHJ${i}.md`), serializeNote(older(`01JA7K2M3Q9X4ZB6C8D0EFGHJ${i}`, project)))
  const deps: JotDeps = { home, env, host: 'desk', now: NOW, fetch }
  // The notes a send saved: every note but the seeded ones.
  const saved = () =>
    readdirSync(dir)
      .map(name => parseNote(readFileSync(join(dir, name), 'utf8')))
      .filter(note => note.text !== 'older')
  return { deps, saved }
}

describe('what ctrl+s takes', () => {
  test('the line the cursor is on, first, middle or last', () => {
    const page = 'first\nsecond line\nthird'
    expect(textToSend(page, 0, '')).toBe('first')
    expect(textToSend(page, 5, '')).toBe('first')
    expect(textToSend(page, 6, '')).toBe('second line')
    expect(textToSend(page, 17, '')).toBe('second line')
    expect(textToSend(page, page.length, '')).toBe('third')
    expect(textToSend('', 0, '')).toBe('')
  })

  test('the selection over the line, when there is one', () => {
    expect(textToSend('one\ntwo', 0, 'one\ntw')).toBe('one\ntw')
  })
})

describe('send', () => {
  test('saves the trimmed line as a note of yours, unfiled with no folder project', async () => {
    const { deps, saved } = setup()
    expect(await send('  call the plumber  ', deps, undefined)).toEqual({ kind: 'saved', saved: 'Saved.', sendTo: null })
    expect(saved().map(note => [note.text, note.by, note.origin, note.project])).toEqual([['call the plumber', 'you', 'desk', null]])
  })

  test('keeps the newlines of a selection spanning lines, in one note', async () => {
    const { deps, saved } = setup()
    await send('first\n  second\nthird\n', deps, undefined)
    expect(saved().map(note => note.text)).toEqual(['first\n  second\nthird'])
  })

  test('a leading @name files it under that project and drops the @name', async () => {
    const { deps, saved } = setup()
    expect(await send('@cc fix the flaky test\nand the next', deps, tools.key)).toEqual({ kind: 'saved', saved: 'Saved to cc.' })
    expect(saved().map(note => [note.text, note.project?.key])).toEqual([['fix the flaky test\nand the next', cc.key]])
  })

  test("without @name, it goes to the starting folder's project when the notes know it", async () => {
    const { deps, saved } = setup()
    expect(await send('rename the flag', deps, tools.key)).toEqual({ kind: 'saved', saved: 'Saved to tools.', sendTo: 'tools' })
    expect(saved().map(note => note.project?.key)).toEqual([tools.key])
  })

  test("the folder's project goes by its exact key: another project whose key differs only in case doesn't make it ambiguous", async () => {
    const { deps, saved } = setup()
    const shouty = { key: 'github.com/Me/cc', name: 'cc', path: '/x/cc' }
    const dir = join(deps.home, '.local/share/ostrakon/notes')
    writeFileSync(join(dir, '01JA7K2M3Q9X4ZB6C8D0EFGHJ9.md'), serializeNote(older('01JA7K2M3Q9X4ZB6C8D0EFGHJ9', shouty)))
    const result = await send('call the plumber', deps, cc.key)
    expect(result.kind).toBe('saved')
    expect(saved().map(note => note.project?.key)).toEqual([cc.key])
  })

  test("a starting folder the notes don't know sends it unfiled", async () => {
    const { deps, saved } = setup()
    expect(await send('rename the flag', deps, 'github.com/me/new')).toEqual({ kind: 'saved', saved: 'Saved.', sendTo: null })
    expect(saved().map(note => note.project)).toEqual([null])
  })

  test('an unknown @name is refused with the known names, and nothing is saved', async () => {
    const { deps, saved } = setup()
    const refused = await send('@nope call the plumber', deps, tools.key)
    expect(refused.kind).toBe('refused')
    // The known names in the order the notes folder lists them.
    expect('why' in refused && refused.why.replace('tools, cc', 'cc, tools')).toBe('No single project named "nope". Known: cc, tools.')
    expect(await send('@cc', deps, undefined)).toEqual({ kind: 'refused', why: needsNote('@cc') })
    expect(saved()).toEqual([])
  })

  test('empty and oversized text are refused, and nothing is saved', async () => {
    const { deps, saved } = setup()
    expect(await send(' \n\t ', deps, undefined)).toEqual({ kind: 'refused', why: NOTHING })
    expect(await send('x'.repeat(MAX_BYTES + 1), deps, undefined)).toEqual({ kind: 'refused', why: TOO_LONG })
    expect(await send(`@cc ${'é'.repeat(MAX_BYTES / 2 + 1)}`, deps, undefined)).toEqual({ kind: 'refused', why: TOO_LONG })
    expect(saved()).toEqual([])
    expect(await send('x'.repeat(MAX_BYTES), deps, undefined)).toMatchObject({ kind: 'saved', saved: 'Saved.' })
  })

  test("an unreachable hub: the note is saved here, and the hub's message comes back", async () => {
    const { deps, saved } = setup({ OSTRAKON_HUB_URL: 'http://127.0.0.1:9', OSTRAKON_HUB_TOKEN: 't' })
    const result = await send('call the plumber', deps, undefined)
    expect(result).toMatchObject({ kind: 'saved', saved: 'Saved.', hub: expect.stringContaining('the hub is unreachable') })
    expect(saved().map(note => note.text)).toEqual(['call the plumber'])
  })

  test('a hub that never answers is given up on after 3 s, with the note saved here', async () => {
    // Answers only when jot()'s own bound aborts the request.
    const hanging: JotDeps['fetch'] = (_, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    const { deps, saved } = setup({ OSTRAKON_HUB_URL: 'http://hub.invalid', OSTRAKON_HUB_TOKEN: 't' }, hanging)
    const started = performance.now()
    const result = await send('call the plumber', deps, undefined)
    expect(performance.now() - started).toBeLessThan(4000)
    expect(result).toMatchObject({ kind: 'saved', hub: expect.stringContaining('the hub is unreachable') })
    expect(saved().map(note => note.text)).toEqual(['call the plumber'])
  }, 6000)

  test('says the note is written once its file is in place, before the hub answers', async () => {
    // The hub answers only when told, so the note is written well before the send finishes.
    let answerHub = () => {}
    const held: JotDeps['fetch'] = () => new Promise(resolve => (answerHub = () => resolve(Response.json({}, { status: 500 }))))
    const { deps, saved } = setup({ OSTRAKON_HUB_URL: 'http://hub.invalid', OSTRAKON_HUB_TOKEN: 't' }, held)
    let onDisk: string[] | undefined
    const sending = send('call the plumber', { ...deps, written: () => (onDisk = saved().map(note => note.text)) }, undefined)
    while (onDisk === undefined) await Bun.sleep(5)
    expect(onDisk).toEqual(['call the plumber'])
    answerHub()
    expect(await sending).toMatchObject({ kind: 'saved' })
  })

  test('a refused send never says a note is written', async () => {
    const { deps } = setup()
    let written = 0
    await send('@nope call the plumber', { ...deps, written: () => written++ }, undefined)
    expect(written).toBe(0)
  })
})

describe("the starting folder's project", () => {
  const fakeGit =
    (answers: Record<string, string>): Git =>
    async args =>
      answers[args.join(' ')]

  test('the origin remote, normalized, as a session there keys it', async () => {
    const git = fakeGit({
      'rev-parse --path-format=absolute --git-common-dir': '/w/cc/.git',
      'remote get-url --push origin': 'git@github.com:me/cc.git',
    })
    expect(await folderProjectKey('/w/cc/src', git)).toBe(cc.key)
  })

  test("a repository with no origin is its main working tree's path; a worktree is its main checkout's", async () => {
    const git = fakeGit({ 'rev-parse --path-format=absolute --git-common-dir': '/w/tools/.git' })
    expect(await folderProjectKey('/w/tools-wt/sub', git)).toBe('path:/w/tools')
  })

  test('the remote counts even when the repository lookup fails', async () => {
    expect(await folderProjectKey('/w/cc', fakeGit({ 'remote get-url --push origin': 'git@github.com:me/cc.git' }))).toBe(cc.key)
  })

  test("a folder that isn't a repository is its own path", async () => {
    expect(await folderProjectKey('/home/me/notes', fakeGit({}))).toBe('path:/home/me/notes')
  })

  test('with real git: a repository with an origin, and a plain folder', async () => {
    const repo = temp()
    const env = { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: '1' }
    expect(await folderProjectKey(repo, gitIn(repo, env))).toBe(`path:${repo}`)
    Bun.spawnSync(['git', 'init', '-q', repo], { env })
    Bun.spawnSync(['git', '-C', repo, 'remote', 'add', 'origin', 'https://github.com/me/cc.git'], { env })
    mkdirSync(join(repo, 'sub'))
    expect(await folderProjectKey(join(repo, 'sub'), gitIn(join(repo, 'sub'), env))).toBe(cc.key)
  })

  test("a send with a NUL is refused with jot's reason, and nothing is saved", async () => {
    const { deps, saved } = setup()
    expect(await send('a\u0000b', deps, undefined)).toEqual({ kind: 'refused', why: "that isn't text", sendTo: null })
    expect(saved()).toEqual([])
  })

  test('notes settings that cannot be parsed are refused with the file named', async () => {
    const { deps, saved } = setup()
    mkdirSync(join(deps.home, '.claude'), { recursive: true })
    writeFileSync(join(deps.home, '.claude/settings.json'), '{ not json')
    const result = await send('call the plumber', deps, cc.key)
    expect(result).toEqual({ kind: 'refused', why: `${join(deps.home, '.claude/settings.json')} isn't valid JSON`, sendTo: null })
    expect(saved()).toEqual([])
  })

  test('with no git on the PATH, the folder is its own path and the send still goes through', async () => {
    const folder = temp()
    expect(await folderProjectKey(folder, gitIn(folder, { PATH: temp() }))).toBe(`path:${folder}`)
    const { deps, saved } = setup({ PATH: temp() })
    expect(await send('call the plumber', deps, `path:${folder}`)).toEqual({ kind: 'saved', saved: 'Saved.', sendTo: null })
    expect(saved().map(note => note.project)).toEqual([null])
  })

  test('is known only when a note has it, with its label', () => {
    const { deps } = setup()
    expect(knownFolderProject(deps, tools.key)).toEqual({ project: tools, label: 'tools' })
    expect(knownFolderProject(deps, 'github.com/me/new')).toBeUndefined()
    expect(knownFolderProject(deps, undefined)).toBeUndefined()
  })
})
