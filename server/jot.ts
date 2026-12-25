// `ostrakon jot [--project <name>] <text>` (bin/ostrakon): saves a note of yours from outside Claude
// Code, a launcher or a script. `-` in place of the text reads it from stdin (bin/jot-selection pipes
// the desktop selection in that way). It goes into this machine's notes folder the way the pane writes one,
// so sessions here pick it up, and straight to the hub when one is set up, so the phone and other
// machines have it at once. A hub that can't be reached is no failure: a session sends it later, when
// the mod has that hub.
//
// The folder and the hub come from Claude Code's settings, as the mod sees them (bin/doctor reads
// them the same way): settings.json in CLAUDE_CONFIG_DIR, else ~/.claude, from the plugin entry the
// sessions read. OSTRAKON_HUB_URL and OSTRAKON_HUB_TOKEN go over the settings' hub.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import type { Note, NoteProject } from '../plugin/types'
import { parseNote, serializeNote } from '../plugin/src/frontmatter'
import { projectNamed, unknownProject } from '../plugin/src/harvest'
import { mergeAll } from '../plugin/src/merge'
import { labelOf, labelsOf } from '../plugin/src/model'
import { AWAY_HELP, awayText, memoPathOf, randomTag, saysUsed, usedMemo } from '../plugin/src/store'
import { ulid } from '../plugin/src/ulid'
import { MAX_BYTES, TOO_LONG, isTooLong } from '../plugin/src/cap'

export { MAX_BYTES }

const HUB_TIMEOUT_MS = 3000
const REFUSED = 'the hub refused the token'
const USAGE = 'usage: ostrakon jot [--project|-p <name>] <text | - | --selection>'
const PREVIEW = 80

export type JotDeps = {
  home: string
  env: Record<string, string | undefined>
  host: string
  now: number
  fetch: (url: string, init: RequestInit) => Promise<Response>
  // Read only for `-`: a caller that leaves stdin open (a hotkey daemon) would otherwise hang jot.
  stdin?: () => ReadableStream<Uint8Array>
  // Told once the note's file is in place, before the hub post: the scratchpad's ctrl+q waits only
  // for this, since a session sends a note the hub missed later.
  written?: () => void
}

export type Settings = { envDir?: string; envCache?: string; notesDir?: string; mirrorDir?: string; hubUrl?: string; hubToken?: string }

// Trimmed, as the mod reads its hub options (register.tsx).
const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
// A folder as given: the mod doesn't trim notesDir or OSTRAKON_DIR.
const path = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)

// A value that isn't an object (a leftover null) counts as empty, so it hides nothing.
const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

// As Claude Code reads a folder in the list: a leading ~ is home; a relative one loads nothing.
const isModFolder = (home: string, entry: string) => {
  const dir = entry.replace(/^~(?=\/|$)/, home)
  if (!dir.startsWith('/')) return false
  try {
    return record(JSON.parse(readFileSync(`${dir.replace(/\/+$/, '')}/.claude-plugin/plugin.json`, 'utf8'))).name === 'ostrakon'
  } catch {
    return false
  }
}

// Which plugin entry the sessions here read their options from (SPEC §9.5). A copy loaded from a
// folder (CLAUDE_CODE_PLUGIN_DIRS, `:`-separated, the settings' over the shell's) reads `ostrakon`, then
// `ostrakon@inline`, and Claude Code then skips an installed copy; one installed with `claude plugin
// install` alone reads `ostrakon@ostrakon`. A `--plugin-dir` on the command line can't be seen here.
const entriesOf = (home: string, settings: { env?: unknown; enabledPlugins?: unknown }, shellDirs: string | undefined) => {
  const fromSettings = record(settings.env).CLAUDE_CODE_PLUGIN_DIRS
  const dirs = typeof fromSettings === 'string' ? fromSettings : (shellDirs ?? '')
  const folder = dirs.split(':').some(dir => dir !== '' && isModFolder(home, dir))
  const market = Boolean(record(settings.enabledPlugins)['ostrakon@ostrakon'])
  return market && !folder ? ['ostrakon@ostrakon'] : ['ostrakon', 'ostrakon@inline']
}

// The plugin's options from the entries the sessions read. The hub's URL and token as a pair, from
// the first entry that has both, so a leftover entry's URL never meets another's token. Throws a
// SyntaxError for a file that isn't JSON, and a TypeError for JSON that isn't an object (`[1]`),
// which Claude Code can't read either.
export const settingsOf = (file: string, home: string, shellDirs?: string): Settings => {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  const parsed = JSON.parse(raw) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new TypeError('not an object')
  const s = parsed as { env?: unknown; enabledPlugins?: unknown; pluginConfigs?: unknown }
  const entries = entriesOf(home, s, shellDirs).map(name => record(record(record(s.pluginConfigs)[name]).options))
  const hub = entries.find(options => text(options.hubUrl) !== undefined && text(options.hubToken) !== undefined)
  const notesDir = entries.map(options => path(options.notesDir)).find(value => value !== undefined)
  const mirrorDir = entries.map(options => text(options.mirrorDir)).find(value => value !== undefined)
  const env = record(s.env)
  return { envDir: path(env.OSTRAKON_DIR), envCache: path(env.OSTRAKON_CACHE), notesDir, mirrorDir, hubUrl: text(hub?.hubUrl), hubToken: text(hub?.hubToken) }
}

// Where Claude Code keeps its settings: CLAUDE_CONFIG_DIR when set, as the sessions here see it. Set
// but empty, Claude Code keeps it as it is, so its settings.json is the one in the working directory.
// Appended as given, not join()ed: join would fold a `..` the filesystem resolves after a symlink.
export const settingsFileOf = (home: string, env: JotDeps['env']) => {
  const dir = env.CLAUDE_CONFIG_DIR ?? `${home}/.claude`
  return dir === '' ? 'settings.json' : `${dir}/settings.json`
}

// As the mod picks it (store.ts): OSTRAKON_DIR as a session sees it (the settings' env over the
// shell's), else the notesDir option, else the default; the notes are in its notes/.
export const notesDirOf = (home: string, env: JotDeps['env'], settings: Settings) => {
  const chosen = settings.envDir || env.OSTRAKON_DIR || settings.notesDir || `${home}/.local/share/ostrakon`
  return `${chosen.replace(/^~(?=\/)/, home).replace(/\/+$/, '')}/notes`
}

// Why the notes folder can't be written now, as the store judges it (FolderAway): it held notes
// before and is missing or empty (a drive not mounted). Undefined when it can.
export const awayOf = (home: string, env: JotDeps['env'], settings: Settings, dir: string) => {
  const isThere = existsSync(dir)
  if (isThere && readdirSync(dir).length > 0) return undefined
  const memo = memoPathOf({ home, cache: settings.envCache || env.OSTRAKON_CACHE }, dir)
  if (!existsSync(memo)) return undefined
  let text = ''
  try {
    text = readFileSync(memo, 'utf8')
  } catch {}
  return saysUsed(text, dir) ? awayText('notes folder', dir, isThere) : undefined
}

// Remembers that the folder has held notes, for a machine where only `ostrakon jot` has written there.
// Never over a memory file that's there: that one is the sessions' (store.ts).
const rememberUsed = (home: string, env: JotDeps['env'], settings: Settings, dir: string) => {
  const memo = memoPathOf({ home, cache: settings.envCache || env.OSTRAKON_CACHE }, dir)
  try {
    mkdirSync(memo.replace(/\/[^/]+$/, ''), { recursive: true })
    writeFileSync(memo, usedMemo(dir), { flag: 'wx' })
  } catch {}
}

// The projects the notes here know, each as its newest live note has it. Copies of one note (a
// sync's conflict copy) are merged first, as the store does, so a losing copy's project doesn't count.
export const knownProjects = (dir: string): NoteProject[] => {
  const newest = new Map<string, { project: NoteProject; updated: string }>()
  const read: Note[] = []
  let names: string[] = []
  try {
    names = readdirSync(dir).filter(name => name.endsWith('.md') && !name.startsWith('.'))
  } catch {
    return []
  }
  for (const name of names) {
    try {
      read.push(parseNote(readFileSync(join(dir, name), 'utf8')))
    } catch {}
  }
  for (const note of mergeAll(read).values()) {
    if (note.deleted || note.project === null) continue
    const seen = newest.get(note.project.key)
    if (seen === undefined || seen.updated < note.updated) newest.set(note.project.key, { project: note.project, updated: note.updated })
  }
  return [...newest.values()].map(entry => entry.project)
}

// `--selection` is what bin/jot-selection pipes in: stdin, with its own words when it's empty and
// the start of the text on a second line out, for the notification.
type Parsed = (({ text: string } | { stdin: true; selection?: true }) & { project?: string }) | { error: string }

export const parseArgs = (args: string[]): Parsed => {
  const words: string[] = []
  let project: string | undefined
  let stdin = false
  let selection = false
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? ''
    if (arg === '--') {
      words.push(...args.slice(at + 1))
      break
    }
    if (arg === '--project' || arg === '-p' || arg.startsWith('--project=')) {
      project = arg.startsWith('--project=') ? arg.slice('--project='.length) : args[++at]
      if (project === undefined || project.trim() === '') return { error: '--project needs a project name' }
    } else if (arg === '-') stdin = true
    else if (arg === '--selection') selection = true
    else if (arg.startsWith('-')) return { error: `unknown option: ${arg}` }
    else words.push(arg)
  }
  const joined = words.join(' ').trim()
  if (selection && (stdin || joined !== '')) return { error: '--selection takes no text' }
  if (stdin && joined !== '') return { error: '- reads stdin; to save a lone - as text, put -- before the text' }
  if (!stdin && !selection && joined === '') return { error: 'nothing to save' }
  const source = selection ? { stdin: true as const, selection: true as const } : stdin ? { stdin: true as const } : { text: joined }
  return project === undefined ? source : { ...source, project }
}

// The start of a note on one line, for a notification.
export const previewOf = (text: string) => {
  const flat = [...text.replace(/\s+/g, ' ').trim()]
  return flat.length > PREVIEW ? `${flat.slice(0, PREVIEW).join('')}…` : flat.join('')
}

// Reads a stream to its end, or until it holds more than `max` bytes; past that it stops reading,
// so `yes | ostrakon jot -` ends.
export const readUpTo = async (stream: ReadableStream<Uint8Array>, max: number) => {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
    if (size > max) {
      await reader.cancel()
      return { bytes: new Uint8Array(0), over: true }
    }
  }
  return { bytes: Buffer.concat(chunks), over: false }
}

// The note's text from stdin: one trailing newline (LF or CRLF) dropped, the rest kept as it is.
const fromStdin = async (deps: JotDeps, empty: string): Promise<{ text: string } | { error: string }> => {
  if (deps.stdin === undefined) return { error: 'no stdin to read' }
  let read: Awaited<ReturnType<typeof readUpTo>>
  try {
    // Room for the newline that's dropped.
    read = await readUpTo(deps.stdin(), MAX_BYTES + 2)
  } catch (error) {
    return { error: `couldn't read stdin: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (read.over) return { error: TOO_LONG }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(read.bytes)
  } catch {
    return { error: "that isn't text" }
  }
  if (text.includes('\0')) return { error: "that isn't text" }
  // A trailing CR goes too: the note file can't keep one (frontmatter.ts reads the end as a newline).
  text = text.replace(/\r?\n$/, '').replace(/\r+$/, '')
  if (text.trim() === '') return { error: empty }
  return { text }
}

// What the hub said, or why it said nothing; undefined when it took the note.
const sendToHub = async (deps: JotDeps, url: string, token: string, note: Note) => {
  try {
    const response = await deps.fetch(`${url.replace(/\/+$/, '')}/api/notes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ notes: [note] }),
      signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
    })
    if (response.status === 401) return REFUSED
    // A body that isn't the hub's JSON is something else answering at that address (a wrong URL).
    const body = (await response.json().catch(() => undefined)) as
      | { notes?: { id?: unknown }[]; rejected?: { reason?: unknown }[]; error?: unknown }
      | undefined
    if (typeof body !== 'object' || body === null) return `${url} didn't answer as a hub (${response.status})`
    if (!response.ok) return `the hub answered ${typeof body.error === 'string' ? body.error : response.status}`
    if (Array.isArray(body.notes) && body.notes.some(sent => sent?.id === note.id)) return undefined
    return `the hub refused it: ${String(body.rejected?.[0]?.reason ?? 'no reason given')}`
  } catch {
    return 'the hub is unreachable'
  }
}

// A project already picked by its exact key, with its label, for a caller that has one (the
// scratchpad's starting folder): no name matching, which could pick another project whose label or
// key matches it case-insensitively. A --project in the args goes over it.
export type Filed = { project: NoteProject; label: string }

// Saves one note; resolves what to print and the exit code.
export const jot = async (args: string[], deps: JotDeps, filed?: Filed): Promise<{ out: string[]; err: string[]; code: number }> => {
  const parsed = parseArgs(args)
  if ('error' in parsed) return { out: [], err: [`ostrakon jot: ${parsed.error}`, USAGE], code: 2 }
  const selection = 'selection' in parsed
  const read = 'stdin' in parsed ? await fromStdin(deps, selection ? 'nothing selected' : 'nothing to save') : { text: parsed.text }
  if ('error' in read) return { out: [], err: [`ostrakon jot: ${read.error}`], code: 1 }
  // Every source: argv and the scratchpad's sends too, not only stdin.
  if (read.text.includes('\0')) return { out: [], err: ["ostrakon jot: that isn't text"], code: 1 }
  if (isTooLong(read.text)) return { out: [], err: [`ostrakon jot: ${TOO_LONG}`], code: 1 }
  const file = settingsFileOf(deps.home, deps.env)
  let settings: Settings
  try {
    settings = settingsOf(file, deps.home, deps.env.CLAUDE_CODE_PLUGIN_DIRS)
  } catch (error) {
    return { out: [], err: [`ostrakon jot: ${file} isn't ${error instanceof SyntaxError ? 'valid JSON' : 'a JSON object'}`], code: 1 }
  }
  const dir = notesDirOf(deps.home, deps.env, settings)

  let project: NoteProject | null = filed?.project ?? null
  let label = filed?.label ?? ''
  if (parsed.project !== undefined) {
    const projects = knownProjects(dir)
    const ctx = { now: deps.now, current: { key: '', name: '', path: '' }, labels: labelsOf(projects) }
    const named = projectNamed(ctx, projects, parsed.project)
    if (named === null) return { out: [], err: ['ostrakon jot: a note goes in one project, not "all".'], code: 1 }
    if (named === undefined)
      return {
        out: [],
        err: [
          `ostrakon jot: ${projects.length > 0 ? unknownProject(ctx, projects, parsed.project) : `No project named "${parsed.project.trim()}": no note here has a project yet.`}`,
        ],
        code: 1,
      }
    project = named
    label = labelOf(ctx, named)
  }

  const stamp = new Date(deps.now).toISOString()
  const note: Note = {
    id: ulid(deps.now),
    status: 'open',
    by: 'you',
    created: stamp,
    updated: stamp,
    origin: deps.host.trim() || 'unknown',
    project,
    context: {},
    sentAt: null,
    deleted: false,
    text: read.text,
    extra: [],
  }
  // A temp file of its own, then one rename, as the store writes (SPEC §6.2); dot files aren't read as notes.
  const tmp = join(dir, `.${note.id}.${randomTag()}.tmp`)
  try {
    const away = awayOf(deps.home, deps.env, settings, dir)
    if (away !== undefined) return { out: [], err: [`ostrakon jot: not saved: ${away}`, AWAY_HELP], code: 1 }
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, serializeNote(note))
    renameSync(tmp, join(dir, `${note.id}.md`))
    rememberUsed(deps.home, deps.env, settings, dir)
  } catch (error) {
    // Best effort: with no folder (a file in its place) there's no temp file, and rm throws ENOTDIR.
    try {
      rmSync(tmp, { force: true })
    } catch {}
    return { out: [], err: [`ostrakon jot: couldn't save to ${dir}: ${error instanceof Error ? error.message : String(error)}`], code: 1 }
  }

  // The note is saved whatever the caller does with this: a throw mustn't read as not saved.
  try {
    deps.written?.()
  } catch {}
  const saved = project === null ? 'Saved.' : `Saved to ${label}.`
  const out = selection ? [saved, previewOf(note.text)] : [saved]
  // The URL and token as a pair, from one place: the settings' token never goes to the env's URL.
  const fromEnv = Boolean(deps.env.OSTRAKON_HUB_URL || deps.env.OSTRAKON_HUB_TOKEN)
  const url = fromEnv ? text(deps.env.OSTRAKON_HUB_URL) : settings.hubUrl
  const token = fromEnv ? text(deps.env.OSTRAKON_HUB_TOKEN) : settings.hubToken
  if (!url || !token) return { out, err: fromEnv ? ['OSTRAKON_HUB_URL and OSTRAKON_HUB_TOKEN go together; the note is only in this folder.'] : [], code: 0 }
  const problem = await sendToHub(deps, url, token, note)
  if (problem === undefined) return { out, err: [], code: 0 }
  // Sessions here push it later only when the mod itself has that hub, and a token it takes.
  const same = (a: string | undefined) => a?.replace(/\/+$/, '')
  const sessionsHub = !fromEnv || same(url) === same(settings.hubUrl)
  const later =
    sessionsHub && problem === REFUSED
      ? token === settings.hubToken
        ? "Sessions here use that token too: copy HUB_TOKEN from the hub's env file into hubToken."
        : 'A session here sends it with the hubToken in the settings, if the hub takes that one.'
      : sessionsHub
        ? 'A session or `ostrakon sync` here sends it later.'
        : settings.hubUrl
          ? `Sessions here send it to the mod's hub, not that one.`
          : `No session here uses that hub, so it stays only in ${dir}.`
  return { out, err: [`Only on this machine for now: ${problem}. ${later}`], code: 0 }
}

if (import.meta.main) {
  // bin/ostrakon passes `jot` first, so Bun never takes a `--` the person typed as its own.
  const [first, ...rest] = Bun.argv.slice(2)
  const result = await jot(first === 'jot' ? rest : Bun.argv.slice(2), {
    home: process.env.HOME ?? '',
    env: process.env,
    host: hostname(),
    now: Date.now(),
    fetch,
    stdin: () => Bun.stdin.stream(),
  })
  for (const line of result.out) console.log(line)
  for (const line of result.err) console.error(line)
  process.exit(result.code)
}
