import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Note } from '../plugin/types'
import { parseNote, serializeNote } from '../plugin/src/frontmatter'
import { memoPathOf } from '../plugin/src/store'
import { handler, openHub } from './hub'
import { type JotDeps, MAX_BYTES, jot, parseArgs, previewOf, readUpTo } from './jot'
import { ulid } from '../plugin/src/ulid'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'jot-test-'))
  dirs.push(dir)
  return dir
}

const NOW = Date.parse('2026-10-24T10:00:00Z')
const offline: JotDeps['fetch'] = () => Promise.reject(new Error('no network'))

const setup = (settings?: unknown, env: JotDeps['env'] = {}, fetch: JotDeps['fetch'] = offline) => {
  const home = temp()
  if (settings !== undefined) {
    mkdirSync(join(home, '.claude'))
    writeFileSync(join(home, '.claude', 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings))
  }
  const deps: JotDeps = { home, env, host: 'desk', now: NOW, fetch }
  const notes = (dir = join(home, '.local/share/ostrakon/notes')) =>
    readdirSync(dir).map(name => ({ name, note: parseNote(readFileSync(join(dir, name), 'utf8')) }))
  return { home, deps, notes }
}

const cc = { key: 'github.com/me/cc', name: 'cc', path: '/w/cc' }
const existing = (id: string, project: Note['project'], fields: Partial<Note> = {}): Note => ({
  id,
  status: 'open',
  by: 'you',
  created: '2026-10-10T01:00:00.000Z',
  updated: '2026-10-10T01:00:00.000Z',
  origin: 'laptop',
  project,
  context: {},
  sentAt: null,
  deleted: false,
  text: 'older',
  extra: [],
  ...fields,
})
const seed = (dir: string, notes: Note[]) => {
  mkdirSync(dir, { recursive: true })
  for (const note of notes) writeFileSync(join(dir, `${note.id}.md`), serializeNote(note))
}

describe('ostrakon jot', () => {
  test('saves an open note of yours, with this machine as its origin, in the default folder', async () => {
    const { deps, notes } = setup()
    const result = await jot(['call', 'the', 'plumber'], deps)
    expect(result).toEqual({ out: ['Saved.'], err: [], code: 0 })
    const [saved] = notes()
    expect(saved?.name).toBe(`${saved?.note.id}.md`)
    expect(saved?.note).toMatchObject({
      text: 'call the plumber',
      by: 'you',
      origin: 'desk',
      status: 'open',
      project: null,
      created: '2026-10-24T10:00:00.000Z',
    })
  })

  test('files it under a project the notes already know, by name or key, and refuses one they do not', async () => {
    const { home, deps, notes } = setup()
    const dir = join(home, '.local/share/ostrakon/notes')
    seed(dir, [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect((await jot(['--project', 'cc', 'fix the flaky test'], deps)).out).toEqual(['Saved to cc.'])
    expect((await jot(['--project=github.com/me/cc', 'second'], deps)).code).toBe(0)
    expect(notes().filter(({ note }) => note.project?.key === cc.key)).toHaveLength(3)
    const refused = await jot(['-p', 'nope', 'third'], deps)
    expect(refused.code).toBe(1)
    expect(refused.err[0]).toContain('Known: cc')
    expect(notes()).toHaveLength(3)
  })

  test('refuses a project when no note has one yet', async () => {
    const { deps } = setup()
    expect((await jot(['-p', 'cc', 'x'], deps)).err).toEqual(['ostrakon jot: No project named "cc": no note here has a project yet.'])
  })

  test('a conflict copy that lost the merge brings no project of its own', async () => {
    const { deps, home } = setup()
    const other = { key: 'github.com/old/cc', name: 'cc', path: '/old/cc' }
    const dir = join(home, '.local/share/ostrakon/notes')
    seed(dir, [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc, { updated: '2026-10-11T00:00:00.000Z' })])
    writeFileSync(join(dir, '01JA7K2M3Q9X4ZB6C8D0EFGHJK (conflict).md'), serializeNote(existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', other)))
    expect((await jot(['-p', 'cc', 'x'], deps)).out).toEqual(['Saved to cc.'])
  })

  test('trims the hub settings, as the mod does', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const { deps } = setup({ pluginConfigs: { ostrakon: { options: { hubUrl: ' https://hub/ ', hubToken: ' t ' } } } }, {}, spy)
    await jot(['x'], deps)
    expect(seen).toEqual(['https://hub/api/notes'])
  })

  test('uses the folder the mod uses: the settings env, the shell env, then the notesDir option', async () => {
    const custom = temp()
    const fromOption = setup({ pluginConfigs: { ostrakon: { options: { notesDir: custom } } } })
    await jot(['a'], fromOption.deps)
    expect(fromOption.notes(join(custom, 'notes'))).toHaveLength(1)

    const shell = temp()
    const fromShell = setup({ pluginConfigs: { ostrakon: { options: { notesDir: custom } } } }, { OSTRAKON_DIR: shell })
    await jot(['b'], fromShell.deps)
    expect(fromShell.notes(join(shell, 'notes'))).toHaveLength(1)

    const settingsEnv = temp()
    const fromSettings = setup({ env: { OSTRAKON_DIR: settingsEnv } }, { OSTRAKON_DIR: shell })
    await jot(['c'], fromSettings.deps)
    expect(fromSettings.notes(join(settingsEnv, 'notes'))).toHaveLength(1)
  })

  test('sends the note to the hub at once when one is set up', async () => {
    const hub = openHub(temp())
    const serve = handler(hub, { token: 'secret' })
    const fetch: JotDeps['fetch'] = (url, init) => serve(new Request(url, init))
    const { deps, notes } = setup(
      { enabledPlugins: { 'ostrakon@ostrakon': true }, pluginConfigs: { 'ostrakon@ostrakon': { options: { hubUrl: 'https://hub/', hubToken: 'secret' } } } },
      {},
      fetch,
    )
    const result = await jot(['from the desk'], deps)
    expect(result).toEqual({ out: ['Saved.'], err: [], code: 0 })
    const [local] = notes()
    expect(hub.changes(0).notes).toEqual(local ? [local.note] : [])
    expect(local).toBeDefined()
  })

  test('keeps the note here and says so when the hub is down or refuses it', async () => {
    const { deps, notes } = setup({}, { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 'secret' })
    const down = await jot(['one'], deps)
    expect(down.code).toBe(0)
    expect(down.err[0]).toContain('the hub is unreachable')

    const refusing = setup(
      {},
      { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 'wrong' },
      async () => new Response('{"error":"unauthorized"}', { status: 401 }),
    )
    expect((await jot(['two'], refusing.deps)).err[0]).toContain('refused the token')
    expect(notes()).toHaveLength(1)
    expect(refusing.notes()).toHaveLength(1)
  })

  test('refuses an empty note and unknown options without saving', async () => {
    const { deps, home } = setup()
    expect((await jot([], deps)).code).toBe(2)
    expect((await jot(['--project', 'cc'], deps)).code).toBe(2)
    expect((await jot(['--force', 'x'], deps)).code).toBe(2)
    expect(() => readdirSync(join(home, '.local/share/ostrakon/notes'))).toThrow()
  })

  test('takes the hub URL and token as a pair: the settings token never goes to an env URL', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async (url, init) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`)
      return new Response('{}', { status: 500 })
    }
    const settings = { pluginConfigs: { ostrakon: { options: { hubUrl: 'https://real', hubToken: 'real-token' } } } }
    const halfEnv = setup(settings, { OSTRAKON_HUB_URL: 'https://test' }, spy)
    expect((await jot(['x'], halfEnv.deps)).err[0]).toContain('go together')
    expect(seen).toEqual([])
    const fromSettings = setup(settings, {}, spy)
    const down = await jot(['y'], fromSettings.deps)
    expect(seen).toEqual(['https://real/api/notes Bearer real-token'])
    expect(down.err[0]).toContain('here sends it later')
  })

  test("reads the hub from one plugin entry: a leftover entry's URL never gets another's token", async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async (url, init) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`)
      return new Response('{}', { status: 500 })
    }
    const settings = {
      pluginConfigs: {
        ostrakon: { options: { hubUrl: 'https://old' } },
        'ostrakon@inline': { options: { hubUrl: 'https://current', hubToken: 'live-token' } },
      },
    }
    const { deps } = setup(settings, {}, spy)
    await jot(['x'], deps)
    expect(seen).toEqual(['https://current/api/notes Bearer live-token'])
  })

  test("a leftover entry with only a folder doesn't hide another entry's hub", async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const old = temp()
    const settings = { pluginConfigs: { ostrakon: { options: { notesDir: old } }, 'ostrakon@inline': { options: { hubUrl: 'https://hub', hubToken: 't' } } } }
    const { deps, notes } = setup(settings, {}, spy)
    await jot(['x'], deps)
    expect(seen).toEqual(['https://hub/api/notes'])
    expect(readdirSync(join(old, 'notes'))).toHaveLength(1)
    expect(() => notes()).toThrow()
  })

  // The issue's case: installed from the marketplace, with an `ostrakon` entry left over from install.sh.
  const leftover = (extra: object = {}, old: object = {}) => ({
    enabledPlugins: { 'ostrakon@ostrakon': true },
    pluginConfigs: {
      ostrakon: { options: { hubUrl: 'https://old', hubToken: 'old-token', ...old } },
      'ostrakon@ostrakon': { options: { hubUrl: 'https://current', hubToken: 'live-token' } },
    },
    ...extra,
  })
  const MOD = join(import.meta.dir, '../plugin')

  test('installed from the marketplace and loaded from no folder, reads only ostrakon@ostrakon', async () => {
    const seen: string[] = []
    const refusing: JotDeps['fetch'] = async (url, init) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization}`)
      return new Response('{"error":"unauthorized"}', { status: 401 })
    }
    const old = temp()
    const { deps, notes } = setup(leftover({}, { notesDir: old }), {}, refusing)
    const result = await jot(['x'], deps)
    expect(seen).toEqual(['https://current/api/notes Bearer live-token'])
    expect(notes()).toHaveLength(1)
    expect(() => readdirSync(join(old, 'notes'))).toThrow()
    // The token the sessions use, so the advice to fix hubToken points at the entry they read.
    expect(result.err[0]).toContain('Sessions here use that token too')
  })

  test('loaded from a folder, reads ostrakon then ostrakon@inline and never ostrakon@ostrakon', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    // The folder in the settings, with the marketplace copy also installed: Claude Code skips that one.
    const inSettings = setup(leftover({ env: { CLAUDE_CODE_PLUGIN_DIRS: `/nowhere:${MOD}/` } }), {}, spy)
    await jot(['x'], inSettings.deps)
    // From the shell, with an ostrakon@inline entry and nothing installed.
    const fromShell = setup(
      {
        pluginConfigs: {
          'ostrakon@inline': { options: { hubUrl: 'https://inline', hubToken: 't' } },
          'ostrakon@ostrakon': { options: { hubUrl: 'https://market', hubToken: 't' } },
        },
      },
      { CLAUDE_CODE_PLUGIN_DIRS: MOD },
      spy,
    )
    await jot(['y'], fromShell.deps)
    expect(seen).toEqual(['https://old/api/notes', 'https://inline/api/notes'])
  })

  test('reads a ~ in the plugin folders as home, and a relative folder as none, as Claude Code does', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const tilde = setup(leftover({ env: { CLAUDE_CODE_PLUGIN_DIRS: '~/mod' } }), {}, spy)
    mkdirSync(join(tilde.home, 'mod'))
    cpSync(join(MOD, '.claude-plugin'), join(tilde.home, 'mod', '.claude-plugin'), { recursive: true })
    await jot(['x'], tilde.deps)
    const relative = setup(leftover({ env: { CLAUDE_CODE_PLUGIN_DIRS: 'plugin' } }), {}, spy)
    const was = process.cwd()
    process.chdir(join(MOD, '..'))
    try {
      await jot(['y'], relative.deps)
    } finally {
      process.chdir(was)
    }
    expect(seen).toEqual(['https://old/api/notes', 'https://current/api/notes'])
  })

  test("the settings' plugin folders go over the shell's, an empty list included", async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const { deps } = setup(leftover({ env: { CLAUDE_CODE_PLUGIN_DIRS: '' } }), { CLAUDE_CODE_PLUGIN_DIRS: MOD }, spy)
    await jot(['x'], deps)
    expect(seen).toEqual(['https://current/api/notes'])
  })

  test('with CLAUDE_CONFIG_DIR set but empty, reads settings.json in the working directory, as Claude Code does', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const cwd = temp()
    writeFileSync(join(cwd, 'settings.json'), JSON.stringify({ pluginConfigs: { ostrakon: { options: { hubUrl: 'https://here', hubToken: 't' } } } }))
    const { deps } = setup({ pluginConfigs: { ostrakon: { options: { hubUrl: 'https://home', hubToken: 't' } } } }, { CLAUDE_CONFIG_DIR: '' }, spy)
    const was = process.cwd()
    process.chdir(cwd)
    try {
      await jot(['x'], deps)
    } finally {
      process.chdir(was)
    }
    expect(seen).toEqual(['https://here/api/notes'])
  })

  test("says the settings aren't a JSON object when they parse as something else", async () => {
    for (const body of ['[1]', 'null', '"x"']) {
      const { deps, home } = setup(body)
      expect((await jot(['x'], deps)).err).toEqual([`ostrakon jot: ${join(home, '.claude', 'settings.json')} isn't a JSON object`])
    }
  })

  test("with an env hub other than the mod's, says a session sends it to the mod's hub", async () => {
    const down: JotDeps['fetch'] = async () => new Response('{}', { status: 500 })
    const settings = { pluginConfigs: { ostrakon: { options: { hubUrl: 'https://mods', hubToken: 't' } } } }
    const other = setup(settings, { OSTRAKON_HUB_URL: 'https://other', OSTRAKON_HUB_TOKEN: 'u' }, down)
    expect((await jot(['x'], other.deps)).err[0]).toContain("send it to the mod's hub")
    const same = setup(settings, { OSTRAKON_HUB_URL: 'https://mods/', OSTRAKON_HUB_TOKEN: 'u' }, down)
    expect((await jot(['x'], same.deps)).err[0]).toContain('here sends it later')
  })

  test('reads the settings from CLAUDE_CONFIG_DIR when it is set, as the sessions do', async () => {
    const seen: string[] = []
    const spy: JotDeps['fetch'] = async url => {
      seen.push(url)
      return new Response('{}', { status: 500 })
    }
    const moved = temp()
    const folder = temp()
    writeFileSync(
      join(moved, 'settings.json'),
      JSON.stringify({ pluginConfigs: { ostrakon: { options: { notesDir: folder, hubUrl: 'https://moved', hubToken: 't' } } } }),
    )
    const { deps, notes } = setup({ pluginConfigs: { ostrakon: { options: { hubUrl: 'https://home', hubToken: 't' } } } }, { CLAUDE_CONFIG_DIR: moved }, spy)
    expect((await jot(['x'], deps)).out).toEqual(['Saved.'])
    expect(readdirSync(join(folder, 'notes'))).toHaveLength(1)
    expect(seen).toEqual(['https://moved/api/notes'])
    expect(() => notes()).toThrow()

    writeFileSync(join(moved, 'settings.json'), '{')
    expect((await jot(['y'], deps)).err).toEqual([`ostrakon jot: ${join(moved, 'settings.json')} isn't valid JSON`])
  })

  test("doesn't say a session sends it later when the hub refused the token the sessions use", async () => {
    const refusing: JotDeps['fetch'] = async () => new Response('{"error":"unauthorized"}', { status: 401 })
    const settings = { pluginConfigs: { ostrakon: { options: { hubUrl: 'https://hub', hubToken: 'stale' } } } }
    const fromSettings = setup(settings, {}, refusing)
    const refused = await jot(['x'], fromSettings.deps)
    expect(refused.code).toBe(0)
    expect(refused.err[0]).toContain('refused the token')
    expect(refused.err[0]).not.toContain('here sends it later')
    expect(refused.err[0]).toContain('copy HUB_TOKEN')

    const otherToken = setup(settings, { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 'typo' }, refusing)
    const envRefused = (await jot(['y'], otherToken.deps)).err[0]
    expect(envRefused).not.toContain('here sends it later')
    expect(envRefused).toContain('sends it with the hubToken in the settings, if the hub takes that one')
  })

  test('keeps the notesDir option as given, as the mod does', async () => {
    const custom = `${temp()} `
    const { deps } = setup({ pluginConfigs: { ostrakon: { options: { notesDir: custom } } } })
    await jot(['x'], deps)
    expect(readdirSync(join(custom, 'notes'))).toHaveLength(1)
  })

  test('says something else answered when the reply is not the hub', async () => {
    const html: JotDeps['fetch'] = async () => new Response('<html>tailscale</html>', { status: 200 })
    const { deps } = setup({}, { OSTRAKON_HUB_URL: 'https://wrong', OSTRAKON_HUB_TOKEN: 't' }, html)
    const result = await jot(['x'], deps)
    expect(result.err[0]).toContain("https://wrong didn't answer as a hub (200)")
    expect(result.err[0]).toContain('No session here uses that hub')
  })

  test('refuses an empty project name and "all"', async () => {
    const { deps, home } = setup()
    seed(join(home, '.local/share/ostrakon/notes'), [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect((await jot(['--project=', 'x'], deps)).code).toBe(2)
    expect((await jot(['--project', 'all', 'x'], deps)).err).toEqual(['ostrakon jot: a note goes in one project, not "all".'])
  })

  test('the command keeps text that starts with a dash after --', async () => {
    const home = temp()
    const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', '--', '-5 degrees outside'], {
      env: { HOME: home, PATH: process.env.PATH ?? '' },
    })
    expect(run.stdout.toString()).toBe('Saved.\n')
    const dir = join(home, '.local/share/ostrakon/notes')
    const [name] = readdirSync(dir)
    expect(parseNote(readFileSync(join(dir, name ?? ''), 'utf8')).text).toBe('-5 degrees outside')
  })

  test('says why when the hub answers but rejects the note, and keeps it here', async () => {
    const rejecting: JotDeps['fetch'] = async () => new Response('{"notes":[],"rejected":[{"reason":"too old"}]}', { status: 200 })
    const { deps, notes } = setup({}, { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 't' }, rejecting)
    const result = await jot(['x'], deps)
    expect(result.code).toBe(0)
    expect(result.out).toEqual(['Saved.'])
    expect(result.err[0]).toContain('the hub refused it: too old')
    expect(notes()).toHaveLength(1)

    const silent = setup({}, { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 't' }, async () => new Response('{"notes":[]}', { status: 200 }))
    expect((await jot(['y'], silent.deps)).err[0]).toContain('the hub refused it: no reason given')
  })

  test("an unreadable note file doesn't hide the projects of the others", async () => {
    const { deps, home } = setup()
    const dir = join(home, '.local/share/ostrakon/notes')
    seed(dir, [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    writeFileSync(join(dir, '01JA7K2M3Q9X4ZB6C8D0EFGHJM.md'), 'not a note\n')
    expect((await jot(['-p', 'cc', 'x'], deps)).out).toEqual(['Saved to cc.'])
  })

  test("says where it couldn't save when the folder can't be made", async () => {
    const { deps, home } = setup()
    // A file where the notes folder goes: no permission bits involved, so it fails as root too.
    const dir = join(home, '.local/share/ostrakon/notes')
    mkdirSync(join(home, '.local/share/ostrakon'), { recursive: true })
    writeFileSync(dir, '')
    const result = await jot(['x'], deps)
    expect(result.code).toBe(1)
    expect(result.out).toEqual([])
    expect(result.err[0]).toStartWith(`ostrakon jot: couldn't save to ${dir}: `)
  })

  test('removes the temp file when the rename into place fails', async () => {
    const { deps, home } = setup()
    const dir = join(home, '.local/share/ostrakon/notes')
    // A time no other test uses, its random part zeroed: the note's id is the next one in that millisecond.
    const now = NOW + 7
    const first = ulid(now, n => new Uint8Array(n))
    const id = `${first.slice(0, -1)}1`
    // A folder where the note goes, with something in it, so the rename can't replace it.
    mkdirSync(join(dir, `${id}.md`), { recursive: true })
    writeFileSync(join(dir, `${id}.md`, 'keep'), '')
    const result = await jot(['x'], { ...deps, now })
    expect(result.code).toBe(1)
    expect(result.err[0]).toStartWith(`ostrakon jot: couldn't save to ${dir}: `)
    expect(readdirSync(dir)).toEqual([`${id}.md`])
  })

  test('reads text after -- as it is', () => {
    expect(parseArgs(['--', '--project', 'is', 'text'])).toEqual({ text: '--project is text' })
  })
})

// bin/jot-ask with a stand-in prompt and notifier first on PATH: the prompt prints ASKED, or exits 1
// when DISMISSED is set; the notifier prints its title and body.
describe('ostrakon jot --ask', () => {
  const ask = (asked: string | undefined, seeded: Note[] = []) => {
    const home = temp()
    const fakes = temp()
    writeFileSync(join(fakes, 'omarchy-menu-input'), '#!/bin/sh\n[ -z "$DISMISSED" ] || exit 1\nprintf \'%s\\n\' "$ASKED"\n', { mode: 0o755 })
    writeFileSync(join(fakes, 'notify-send'), '#!/bin/sh\nshift 2\nprintf \'%s\\n\' "$@"\n', { mode: 0o755 })
    const dir = join(home, '.local/share/ostrakon/notes')
    if (seeded.length > 0) seed(dir, seeded)
    const env: Record<string, string> = { HOME: home, PATH: `${fakes}:${process.env.PATH ?? ''}` }
    if (asked === undefined) env.DISMISSED = '1'
    else env.ASKED = asked
    const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', '--ask'], { env })
    const saved = () => {
      try {
        return readdirSync(dir).map(name => parseNote(readFileSync(join(dir, name), 'utf8')))
      } catch {
        return []
      }
    }
    return { code: run.exitCode, shown: run.stdout.toString(), saved: saved().filter(note => note.text !== 'older') }
  }

  test('files a line starting with @name under that project', () => {
    const run = ask('@cc fix the flaky test', [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect(run.code).toBe(0)
    expect(run.shown).toBe('ostrakon\nSaved to cc.\n')
    expect(run.saved.map(note => [note.text, note.project?.key])).toEqual([['fix the flaky test', cc.key]])
  })

  test('saves any other line unfiled, as typed', () => {
    const run = ask('  -5 degrees, @cc later  ')
    expect(run.shown).toBe('ostrakon\nSaved.\n')
    expect(run.saved.map(note => [note.text, note.project])).toEqual([['-5 degrees, @cc later', null]])
  })

  test('a bare @name saves nothing and says a note goes after it', () => {
    const run = ask('@cc', [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect(run.code).toBe(1)
    expect(run.shown).toBe('ostrakon: not saved\n@cc needs a note after it\n')
    expect(run.saved).toEqual([])
  })

  test('a dismissed or empty prompt saves nothing, quietly', () => {
    for (const asked of [undefined, '', '   ']) {
      const run = ask(asked)
      expect(run).toEqual({ code: 0, shown: '', saved: [] })
    }
  })

  test('a refused note shows why and the text, so it is not lost', () => {
    const run = ask('@nope call the plumber', [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect(run.code).toBe(1)
    expect(run.shown).toBe('ostrakon: not saved\nNo single project named "nope". Known: cc.\n@nope call the plumber\n')
    expect(run.saved).toEqual([])
  })
})

const stream = (...chunks: (string | Uint8Array)[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
      controller.close()
    },
  })

describe('ostrakon jot -', () => {
  const piped = (deps: JotDeps, ...chunks: (string | Uint8Array)[]): JotDeps => ({ ...deps, stdin: () => stream(...chunks) })

  test('parses - as stdin, with or without a project, and - after -- as text', () => {
    expect(parseArgs(['-'])).toEqual({ stdin: true })
    expect(parseArgs(['-p', 'cc', '-'])).toEqual({ stdin: true, project: 'cc' })
    expect(parseArgs(['-', '--project=cc'])).toEqual({ stdin: true, project: 'cc' })
    expect(parseArgs(['--', '-'])).toEqual({ text: '-' })
    expect(parseArgs(['-', 'more'])).toEqual({ error: '- reads stdin; to save a lone - as text, put -- before the text' })
  })

  test('parses --selection as stdin, refusing text or - with it', () => {
    expect(parseArgs(['--selection'])).toEqual({ stdin: true, selection: true })
    expect(parseArgs(['-p', 'cc', '--selection', '--'])).toEqual({ stdin: true, selection: true, project: 'cc' })
    expect(parseArgs(['--selection', '--', 'more'])).toEqual({ error: '--selection takes no text' })
    expect(parseArgs(['--selection', '-'])).toEqual({ error: '--selection takes no text' })
  })

  test('drops a trailing CRLF as one newline, and keeps a leading BOM', async () => {
    const { deps, notes } = setup()
    await jot(['-'], piped(deps, '\uFEFFa\r\nb\r\n'))
    expect(notes().map(saved => saved.note.text)).toEqual(['\uFEFFa\r\nb'])
  })

  test('drops a trailing CR, so the note reads back as saved and the hub takes it', async () => {
    for (const [input, text] of [
      ['foo\r', 'foo'],
      ['foo\r\r\n', 'foo'],
      ['a\r\n\r', 'a\r\n'],
    ] as const) {
      const hub = openHub(temp())
      const serve = handler(hub, { token: 't' })
      const fetch: JotDeps['fetch'] = (url, init) => serve(new Request(url, init))
      const { deps, notes } = setup({}, { OSTRAKON_HUB_URL: 'https://hub', OSTRAKON_HUB_TOKEN: 't' }, fetch)
      expect(await jot(['-'], piped(deps, input))).toEqual({ out: ['Saved.'], err: [], code: 0 })
      const [saved] = notes()
      expect(saved?.note.text).toBe(text)
      expect(hub.changes(0).notes.map(note => note.text)).toEqual([text])
    }
  })

  test("says it couldn't read stdin rather than throwing", async () => {
    const { deps } = setup()
    const broken = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error('EISDIR')
      },
    })
    expect(await jot(['-'], { ...deps, stdin: () => broken })).toEqual({ out: [], err: ["ostrakon jot: couldn't read stdin: EISDIR"], code: 1 })
  })

  test('with --selection, says nothing selected, and prints the start of the text after the answer', async () => {
    const { deps } = setup()
    expect((await jot(['--selection'], piped(deps, ' \n'))).err).toEqual(['ostrakon jot: nothing selected'])
    expect((await jot(['--selection'], piped(deps, 'one\n\ttwo\n'))).out).toEqual(['Saved.', 'one two'])
  })

  test('the start of the text is 80 characters on one line, cut by character', () => {
    expect(previewOf('  a\n\n b  ')).toBe('a b')
    expect(previewOf('é'.repeat(81))).toBe(`${'é'.repeat(80)}…`)
    expect(previewOf('😀'.repeat(80))).toBe('😀'.repeat(80))
  })

  test('saves stdin with one trailing newline dropped and the other newlines kept', async () => {
    const { deps, notes } = setup()
    expect(await jot(['-'], piped(deps, 'a\nb\n'))).toEqual({ out: ['Saved.'], err: [], code: 0 })
    expect(notes().map(saved => saved.note.text)).toEqual(['a\nb'])

    const blank = setup()
    await jot(['-'], piped(blank.deps, '  indented\n\n'))
    expect(blank.notes().map(saved => saved.note.text)).toEqual(['  indented\n'])
  })

  test('files it under a project with -p', async () => {
    const { home, deps, notes } = setup()
    seed(join(home, '.local/share/ostrakon/notes'), [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)])
    expect((await jot(['-p', 'cc', '-'], piped(deps, 'build log line\n'))).out).toEqual(['Saved to cc.'])
    const saved = notes().find(entry => entry.note.text === 'build log line')
    expect(saved?.note.project?.key).toBe(cc.key)
  })

  test("doesn't read stdin without -", async () => {
    const { deps, notes } = setup()
    const untouched: JotDeps = {
      ...deps,
      stdin: () => {
        throw new Error('read stdin')
      },
    }
    expect((await jot(['call', 'the', 'plumber'], untouched)).code).toBe(0)
    expect(notes().map(saved => saved.note.text)).toEqual(['call the plumber'])
  })

  test('refuses empty or blank input, and saves nothing', async () => {
    for (const input of ['', '\n', '  \n\t\n']) {
      const { home, deps } = setup()
      expect(await jot(['-'], piped(deps, input))).toEqual({ out: [], err: ['ostrakon jot: nothing to save'], code: 1 })
      expect(() => readdirSync(join(home, '.local/share/ostrakon/notes'))).toThrow()
    }
  })

  test('refuses input over 64 KB, from stdin or as words, and saves nothing', async () => {
    const tooLong = { out: [], err: ['ostrakon jot: too long: a note holds at most 64 KB'], code: 1 }
    const { home, deps } = setup()
    expect(MAX_BYTES).toBe(65536)
    expect(await jot(['-'], piped(deps, 'x'.repeat(MAX_BYTES + 1)))).toEqual(tooLong)
    // Counted in bytes: 32769 two-byte letters are over.
    expect(await jot(['-'], piped(deps, 'é'.repeat(MAX_BYTES / 2 + 1)))).toEqual(tooLong)
    expect(await jot(['x'.repeat(MAX_BYTES + 1)], deps)).toEqual(tooLong)
    expect(() => readdirSync(join(home, '.local/share/ostrakon/notes'))).toThrow()
  })

  test('saves exactly 64 KB, with its trailing newline dropped', async () => {
    const { deps, notes } = setup()
    expect((await jot(['-'], piped(deps, `${'x'.repeat(MAX_BYTES)}\n`))).code).toBe(0)
    expect(notes()[0]?.note.text).toHaveLength(MAX_BYTES)
  })

  test("refuses input that isn't text", async () => {
    const { deps } = setup()
    expect((await jot(['-'], piped(deps, new Uint8Array([0xff, 0xfe, 0x00])))).err).toEqual(["ostrakon jot: that isn't text"])
    expect((await jot(['-'], piped(deps, 'a\0b'))).err).toEqual(["ostrakon jot: that isn't text"])
  })

  test('refuses a NUL in a note from the arguments too', async () => {
    const { deps } = setup()
    const result = await jot(['--', 'a\0b'], deps)
    expect(result.code).toBe(1)
    expect(result.err).toEqual(["ostrakon jot: that isn't text"])
  })

  test('stops reading a stream that never ends once it is over the limit', async () => {
    let pulls = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        controller.enqueue(new Uint8Array(1024).fill(121))
      },
    })
    expect((await readUpTo(endless, MAX_BYTES + 1)).over).toBe(true)
    expect(pulls).toBeLessThan(MAX_BYTES / 1024 + 10)
    expect(await readUpTo(stream('ab', 'c'), 3)).toEqual({ bytes: new Uint8Array([97, 98, 99]), over: false })
  })

  test('the command saves what is piped in', () => {
    const home = temp()
    const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', '-'], {
      env: { HOME: home, PATH: process.env.PATH ?? '' },
      stdin: new TextEncoder().encode('a\nb\n'),
    })
    expect(run.stdout.toString()).toBe('Saved.\n')
    const dir = join(home, '.local/share/ostrakon/notes')
    const [name] = readdirSync(dir)
    expect(parseNote(readFileSync(join(dir, name ?? ''), 'utf8')).text).toBe('a\nb')
  })

  test('the command with text and a stdin left open saves the text and exits', async () => {
    const home = temp()
    const run = Bun.spawn(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', 'from', 'a', 'key'], {
      env: { HOME: home, PATH: process.env.PATH ?? '' },
      stdin: 'pipe',
      stdout: 'pipe',
    })
    run.stdin.write('never read\n')
    const code = await Promise.race([run.exited, Bun.sleep(5000).then(() => 'hung')])
    if (code === 'hung') run.kill()
    expect(code).toBe(0)
    const dir = join(home, '.local/share/ostrakon/notes')
    const [name] = readdirSync(dir)
    expect(parseNote(readFileSync(join(dir, name ?? ''), 'utf8')).text).toBe('from a key')
  })
})

// bin/jot-selection with only the tools it needs on PATH, and stand-ins for the selection tools and
// the notifier: each stand-in logs its name and prints the file `selection`, exiting 1 with "No
// selection" when that's empty (as wl-paste does), or prints it and then fails as `fails` says. The
// notifier prints its title and body, and refuses an option it doesn't know, as notify-send does.
describe('ostrakon jot --selection', () => {
  const NEEDED = ['bash', 'bun', 'dirname', 'readlink', 'grep', 'uname', 'mktemp', 'rm', 'cat', 'head', 'wc']
  const NOTIFY = `#!/bin/sh
[ "$1" = -a ] && shift 2
if [ "$1" = -- ]; then shift
else for arg in "$@"; do case $arg in -*) echo "Unknown option $arg" >&2; exit 1 ;; esac; done; fi
printf '%s\\n' "$@"
`
  type Options = {
    tools: string[]
    selected?: string | Uint8Array
    fails?: { code: number; message: string }
    wayland?: boolean
    darwin?: boolean
    notifier?: boolean
    args?: string[]
    seeded?: Note[]
  }
  const select = (opts: Options) => {
    const home = temp()
    const bin = temp()
    const log = join(home, 'used')
    const selection = join(home, 'selection')
    writeFileSync(selection, opts.selected ?? '')
    for (const name of NEEDED) {
      const found = Bun.which(name)
      if (found !== null && !(opts.darwin && name === 'uname')) symlinkSync(found, join(bin, name))
    }
    const ending = opts.fails
      ? `cat "${selection}"\necho "${opts.fails.message}" >&2\nexit ${opts.fails.code}\n`
      : `[ -s "${selection}" ] || { echo "No selection" >&2; exit 1; }\ncat "${selection}"\n`
    for (const tool of opts.tools) writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${log}"\n${ending}`, { mode: 0o755 })
    if (opts.darwin) writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 })
    if (opts.notifier !== false) writeFileSync(join(bin, 'notify-send'), NOTIFY, { mode: 0o755 })
    const dir = join(home, '.local/share/ostrakon/notes')
    if (opts.seeded) seed(dir, opts.seeded)
    const env: Record<string, string> = { HOME: home, PATH: bin }
    if (opts.wayland) env.WAYLAND_DISPLAY = 'wayland-1'
    const started = Date.now()
    const run = Bun.spawnSync([join(bin, 'bash'), join(import.meta.dir, '../bin/ostrakon'), 'jot', ...(opts.args ?? ['--selection'])], { env })
    const took = Date.now() - started
    let used = ''
    try {
      used = readFileSync(log, 'utf8')
    } catch {}
    let saved: Note[] = []
    try {
      saved = readdirSync(dir)
        .map(name => parseNote(readFileSync(join(dir, name), 'utf8')))
        .filter(note => note.text !== 'older')
    } catch {}
    return { code: run.exitCode, shown: run.stdout.toString(), stderr: run.stderr.toString(), used, saved, took }
  }

  test('on Wayland reads the primary selection with wl-paste, keeps its newlines, and shows its start', () => {
    const run = select({ tools: ['wl-paste', 'xclip', 'xsel'], wayland: true, selected: 'line one\nline two\n\n' })
    expect(run.used).toBe('wl-paste -p -n -t text\n')
    expect(run.code).toBe(0)
    expect(run.shown).toBe('ostrakon\nSaved.\nline one line two\n')
    expect(run.saved.map(note => note.text)).toEqual(['line one\nline two\n'])
  })

  test('on X11 uses xclip, else xsel, and never wl-paste', () => {
    expect(select({ tools: ['wl-paste', 'xclip', 'xsel'], selected: 'x' }).used).toBe('xclip -o -selection primary\n')
    expect(select({ tools: ['wl-paste', 'xsel'], selected: 'x' }).used).toBe('xsel -p -o\n')
  })

  test('on macOS takes the clipboard with pbpaste, and never pbpaste elsewhere', () => {
    expect(select({ tools: ['pbpaste'], darwin: true, selected: 'x' }).used).toBe('pbpaste \n')
    const linux = select({ tools: ['pbpaste'], selected: 'x' })
    expect(linux.used).toBe('')
    expect(linux.shown).toBe('ostrakon: not saved\njot --selection needs wl-paste (Wayland), or xclip or xsel (X11)\n')
    expect(linux.saved).toEqual([])
  })

  test('with nothing selected says so and saves nothing', () => {
    for (const selected of ['', ' \n ', ' ']) {
      const run = select({ tools: ['xclip'], selected })
      expect(run).toMatchObject({ code: 1, shown: 'ostrakon: not saved\nnothing selected\n', saved: [] })
    }
  })

  test('files it under a project with -p, given before or after --selection', () => {
    const seeded = [existing('01JA7K2M3Q9X4ZB6C8D0EFGHJK', cc)]
    for (const args of [
      ['--selection', '-p', 'cc'],
      ['-p', 'cc', '--selection'],
    ]) {
      const run = select({ tools: ['xclip'], selected: 'fix the flaky test', args, seeded })
      expect(run.shown).toBe('ostrakon\nSaved to cc.\nfix the flaky test\n')
      expect(run.saved.map(note => [note.text, note.project?.key])).toEqual([['fix the flaky test', cc.key]])
    }
  })

  test('saves the selection, not a -, with -- after it, and refuses text with it', () => {
    const dashes = select({ tools: ['xclip'], selected: 'take notes', args: ['--selection', '--'] })
    expect(dashes.saved.map(note => note.text)).toEqual(['take notes'])
    const extra = select({ tools: ['xclip'], selected: 'take notes', args: ['--selection', '--', 'extra'] })
    expect(extra).toMatchObject({ code: 1, shown: 'ostrakon: not saved\n--selection takes no text\n', saved: [] })
  })

  test("doesn't read the selection when --selection is -p's value", () => {
    const run = select({ tools: ['xclip'], selected: 'x', args: ['-p', '--selection', 'typed'] })
    expect(run.used).toBe('')
    expect(run.saved).toEqual([])
  })

  test('cuts a long start short, and escapes markup in the notification', () => {
    expect(select({ tools: ['xclip'], selected: 'y'.repeat(100) }).shown).toBe(`ostrakon\nSaved.\n${'y'.repeat(80)}…\n`)
    const markup = select({ tools: ['xclip'], selected: '<b>x</b> & y' })
    expect(markup.shown).toBe('ostrakon\nSaved.\n&lt;b&gt;x&lt;/b&gt; &amp; y\n')
    expect(markup.saved.map(note => note.text)).toEqual(['<b>x</b> & y'])
  })

  test('with no notifier, writes the answer to stderr but not the text', () => {
    const run = select({ tools: ['xclip'], selected: 'hunter2', notifier: false })
    expect(run.code).toBe(0)
    expect(run.stderr).toBe('ostrakon Saved.\n')
    expect(run.saved.map(note => note.text)).toEqual(['hunter2'])
  })

  test('refuses a selection over 64 KB, or one that is not text, and says why', () => {
    const tooLong = select({ tools: ['xclip'], selected: 'z'.repeat(MAX_BYTES + 1) })
    expect(tooLong).toMatchObject({ code: 1, shown: 'ostrakon: not saved\ntoo long: a note holds at most 64 KB\n', saved: [] })
    const binary = select({ tools: ['xclip'], selected: new Uint8Array([97, 0, 98]) })
    expect(binary).toMatchObject({ code: 1, shown: "ostrakon: not saved\nthat isn't text\n", saved: [] })
  })

  test('saves nothing when the tool stops partway, timed out or failed, and says why', () => {
    const timedOut = select({ tools: ['xclip'], selected: 'first line of a password\n', fails: { code: 124, message: '' } })
    expect(timedOut).toMatchObject({ code: 1, shown: "ostrakon: not saved\nCouldn't read the selection: no answer in 5 s\n", saved: [] })
    const broken = select({ tools: ['xclip'], selected: 'partial', fails: { code: 1, message: 'Error: connection lost' } })
    expect(broken).toMatchObject({ code: 1, shown: "ostrakon: not saved\nCouldn't read the selection: Error: connection lost\n", saved: [] })
  })

  test("names the tool's failure when it reads nothing for a reason other than an empty selection", () => {
    const run = select({ tools: ['xclip'], fails: { code: 1, message: "Error: Can't open display: (null)" } })
    expect(run).toMatchObject({ code: 1, shown: "ostrakon: not saved\nCouldn't read the selection: Error: Can't open display: (null)\n", saved: [] })
    const quiet = select({ tools: ['xclip'], fails: { code: 3, message: '' } })
    expect(quiet.shown).toBe("ostrakon: not saved\nCouldn't read the selection: exit status 3\n")
  })

  test('shows a message that starts with a dash', () => {
    const run = select({ tools: ['xclip'], selected: 'x', args: ['--selection', '-p'] })
    expect(run).toMatchObject({ code: 1, shown: 'ostrakon: not saved\n--project needs a project name\n', saved: [] })
  })

  test('refuses a very large selection quickly', () => {
    const run = select({ tools: ['xclip'], selected: 'z'.repeat(20 * 1024 * 1024) })
    expect(run).toMatchObject({ code: 1, shown: 'ostrakon: not saved\ntoo long: a note holds at most 64 KB\n', saved: [] })
    expect(run.took).toBeLessThan(3000)
  })
})

describe('a notes folder that held notes and is away (#44)', () => {
  // As a session remembers a folder it has seen notes in.
  const used = (home: string, dir: string, cache = join(home, '.cache/ostrakon')) => {
    mkdirSync(cache, { recursive: true })
    writeFileSync(memoPathOf({ home, cache }, dir), JSON.stringify({ v: 2, dir, isUsed: true, files: {} }))
  }

  test('saves nothing there and says why, missing or empty; any file in it says to go on', async () => {
    const { home, deps } = setup()
    const dir = join(home, '.local/share/ostrakon/notes')
    used(home, dir)
    const missing = await jot(['milk'], deps)
    expect(missing).toMatchObject({ out: [], code: 1 })
    expect(missing.err[0]).toBe(`ostrakon jot: not saved: notes folder missing: ${dir}`)
    expect(existsSync(dir)).toBe(false)
    mkdirSync(dir, { recursive: true })
    expect((await jot(['milk'], deps)).err[0]).toBe(`ostrakon jot: not saved: notes folder empty: ${dir}`)
    expect(readdirSync(dir)).toEqual([])
    writeFileSync(join(dir, 'readme.txt'), 'mine')
    expect((await jot(['milk'], deps)).code).toBe(0)
  })

  test('a folder never used is made, and OSTRAKON_CACHE in the settings says where to look', async () => {
    const cache = temp()
    const { home, deps } = setup({ env: { OSTRAKON_CACHE: cache } })
    expect((await jot(['first'], deps)).code).toBe(0)
    const dir = join(home, '.local/share/ostrakon/notes')
    // Jot's own note says the folder has been used, where no session ever ran.
    rmSync(dir, { recursive: true })
    expect((await jot(['second'], deps)).code).toBe(1)
  })
})
