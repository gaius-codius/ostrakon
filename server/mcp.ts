// `ostrakon mcp` (bin/ostrakon): Claude's jot, notes and archive tools (SPEC §8) for a coding agent
// that isn't Claude Code, over MCP on stdin and stdout. The agent starts it in the project's folder.
// To the store it's one more session, with the same locks. It syncs nothing: a Claude Code session or
// `ostrakon sync` does that.

import type { Note, NoteProject } from '../plugin/types'
import {
  ARCHIVE_DESCRIPTION,
  ARCHIVE_REPLY,
  ARCHIVE_SCHEMA,
  ARCHIVE_TOOL,
  JOT_DESCRIPTION,
  JOT_REPLY,
  JOT_SCHEMA,
  JOT_TOOL,
  NOTES_DESCRIPTION,
  NOTES_SCHEMA,
  NOTES_TOOL,
  duplicateOf,
  jotText,
  notesReply,
  projectNamed,
  unknownProject,
} from '../plugin/src/harvest'
import { labelsOf } from '../plugin/src/model'
import { createStore, message } from '../plugin/src/store'
import manifest from '../plugin/.claude-plugin/plugin.json'
import { folderProject, gitIn } from './folder'
import { settingsFileOf, settingsOf } from './jot'
import { createIO, planOf } from './sync'

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const TOOLS = [
  { name: JOT_TOOL, description: JOT_DESCRIPTION, inputSchema: JOT_SCHEMA },
  { name: NOTES_TOOL, description: NOTES_DESCRIPTION, inputSchema: NOTES_SCHEMA },
  { name: ARCHIVE_TOOL, description: ARCHIVE_DESCRIPTION, inputSchema: ARCHIVE_SCHEMA },
]

type Reply = { text: string; isError?: true }
const refused = (text: string): Reply => ({ text, isError: true })
const isWaiting = (note: Note) => !note.deleted && (note.status === 'open' || note.status === 'proposed')

export type Env = Record<string, string | undefined>

// The three tools over this machine's notes, for the project of `cwd`.
export const createTools = (home: string, env: Env, cwd: string) => {
  const plan = planOf(home, env, settingsOf(settingsFileOf(home, env), home, env.CLAUDE_CODE_PLUGIN_DIRS))
  const store = createStore(plan.notesDir)
  const io = createIO({ dir: plan.root, home, cache: plan.cache }, console.error, () => {})
  let found: Promise<NoteProject> | undefined
  let loaded = false

  const view = async () => {
    found ??= folderProject(cwd, gitIn(cwd, env))
    const current = await found
    if (loaded) await store.scan(io)
    else await store.loadAll(io)
    loaded = true
    const all = Object.values(io.view.notes)
    const byKey = new Map([[current.key, current]])
    for (const note of all) if (note.project !== null && !byKey.has(note.project.key)) byKey.set(note.project.key, note.project)
    const projects = [...byKey.values()]
    return { all, projects, ctx: { now: Date.now(), current, labels: labelsOf(projects) } }
  }

  return async (name: string, input: Record<string, unknown>): Promise<Reply> => {
    const { all, projects, ctx } = await view()
    if (name === ARCHIVE_TOOL) {
      const id = String(input.id ?? '').trim()
      const note = io.view.notes[id]
      if (!note || note.deleted) return refused(ARCHIVE_REPLY.missing(id))
      // Decided on the note as read under its lock: a session may have sent or archived it.
      let isAllowed = false
      const changed = await store.change(io, id, fresh => {
        isAllowed = isWaiting(fresh)
        return isAllowed ? { ...fresh, status: 'archived' } : undefined
      })
      if (!changed) return refused(ARCHIVE_REPLY.failed)
      if (changed.deleted) return refused(ARCHIVE_REPLY.missing(id))
      return isAllowed ? { text: ARCHIVE_REPLY.archived(id) } : refused(ARCHIVE_REPLY.notOpen(id, changed.status))
    }
    let project: NoteProject | null = ctx.current
    if (typeof input.project === 'string' && input.project.trim() !== '') {
      const named = projectNamed(ctx, projects, input.project)
      if (named === undefined) return refused(unknownProject(ctx, projects, input.project))
      project = named
    }
    if (name === NOTES_TOOL) return { text: notesReply(ctx, all, project, typeof input.query === 'string' ? input.query : '') }
    // As Claude's jot: "all" is no project, so the note is unfiled.
    const text = jotText(input.note)
    if (text === '') return refused(JOT_REPLY.empty)
    const same = duplicateOf(all, text, project)
    if (same) return { text: JOT_REPLY.already(same.id) }
    // A machine's first note: the folder is made, unless one that held notes is away.
    await store.checkHere(io)
    await io.mkdirs(plan.dir)
    return { text: JOT_REPLY.saved((await store.create(io, { text, by: 'claude', project })).id) }
  }
}

type Request = { id?: unknown; method?: unknown; params?: Record<string, unknown> }

// One line of JSON-RPC in, the answer out; undefined for a notification, which gets none.
export const answer = async (line: string, call: ReturnType<typeof createTools>): Promise<object | undefined> => {
  const error = (id: unknown, code: number, text: string) => ({ jsonrpc: '2.0', id, error: { code, message: text } })
  let request: Request
  try {
    request = JSON.parse(line) as Request
  } catch {
    return error(null, -32700, 'not JSON')
  }
  if (typeof request !== 'object' || request === null || Array.isArray(request) || typeof request.method !== 'string')
    return error(null, -32600, 'not a request')
  const { id, method, params = {} } = request
  if (id === undefined) return undefined
  const result = (value: object) => ({ jsonrpc: '2.0', id, result: value })
  if (method === 'initialize') {
    const asked = String(params.protocolVersion)
    return result({
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'ostrakon', version: manifest.version },
    })
  }
  if (method === 'ping') return result({})
  if (method === 'tools/list') return result({ tools: TOOLS })
  if (method !== 'tools/call') return error(id, -32601, `no method ${method}`)
  const name = String(params.name)
  if (!TOOLS.some(tool => tool.name === name)) return error(id, -32602, `no tool ${name}`)
  const input = typeof params.arguments === 'object' && params.arguments !== null ? (params.arguments as Record<string, unknown>) : {}
  const reply = await call(name, input).catch(why => refused(`ostrakon: ${message(why)}`))
  return result({ content: [{ type: 'text', text: reply.text }], ...(reply.isError ? { isError: true } : {}) })
}

if (import.meta.main) {
  let call: ReturnType<typeof createTools>
  try {
    call = createTools(process.env.HOME ?? '', process.env, process.cwd())
  } catch (error) {
    console.error(`ostrakon mcp: ${settingsFileOf(process.env.HOME ?? '', process.env)}: ${message(error)}`)
    process.exit(1)
  }
  // In turn, so two jots at once can't both save the same text. Ends when the agent closes stdin.
  for await (const line of console) {
    if (line.trim() === '') continue
    const said = await answer(line, call)
    if (said) process.stdout.write(`${JSON.stringify(said)}\n`)
  }
}
