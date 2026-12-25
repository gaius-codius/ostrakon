// ctrl+s (SPEC §14.6): sends the selection, or the cursor's line, to ostrakon as a note, through
// `jot()` in server/jot.ts, the code behind `ostrakon jot`: the same notes folder, file write and
// hub post (bounded at 3 s there). The page never writes note files itself.
//
// The project: a leading `@name` (matched as `jot --project` matches, and dropped from the note),
// else the project of the folder the scratchpad started in when the notes know it, else none.

import { labelsOf } from '../plugin/src/model.ts'
import { basename, folderKey, normalizeRemote } from '../plugin/src/project.ts'
import { isTooLong, TOO_LONG } from '../plugin/src/cap.ts'
import { type Filed, type JotDeps, jot, knownProjects, notesDirOf, settingsFileOf, settingsOf } from '../server/jot.ts'
import { HELPER_MS } from './helper.ts'

export type SendResult =
  // Saved: `Saved.` or `Saved to <project>.`, and what the hub said, if anything.
  (
    | { kind: 'saved'; saved: string; hub?: string }
    // Not saved, and why.
    | { kind: 'refused'; why: string }
  ) & {
    // Where a send without @name goes now, read for this one: the folder project's label, or null for
    // unfiled. Absent when this send didn't read it (an @name, empty text). The hint follows it.
    sendTo?: string | null
  }

export const NOTHING = 'nothing to send'
export const needsNote = (at: string) => `${at} needs a note after it`

// What ctrl+s takes: the selection when there is one, else the logical line the cursor is on.
export const textToSend = (page: string, cursor: number, selection: string) => {
  if (selection !== '') return selection
  const start = page.lastIndexOf('\n', cursor - 1) + 1
  const end = page.indexOf('\n', cursor)
  return page.slice(start, end === -1 ? page.length : end)
}

// A leading `@name`, as `jot --ask` reads one: `@cc fix it` files "fix it" under cc.
const AT = /^@(\S+)(?:\s+([\s\S]*))?$/

// Runs git in `cwd` and answers its trimmed output, or undefined when it fails. git leaves no child
// behind, so its stdout can be read (helper.ts says why a clipboard tool's can't); killed after 2 s.
export type Git = (args: string[]) => Promise<string | undefined>
export const gitIn =
  (cwd: string, env: Record<string, string | undefined>): Git =>
  async args => {
    const path = Bun.which('git', { PATH: env.PATH ?? '' })
    if (!path) return undefined
    try {
      const proc = Bun.spawn([path, '-C', cwd, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env, timeout: HELPER_MS })
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
      return code === 0 && out.trim() !== '' ? out.trim() : undefined
    } catch {
      return undefined
    }
  }

// The project key of the folder, as a session there would have it (plugin/hooks/register.tsx
// currentProject): the `origin` remote (push URL first), normalized, else the repository's root (the
// main working tree's, for a worktree), else the folder itself. The remote first, so a repository
// lookup that fails or times out still finds a project the notes know by its remote.
export const folderProjectKey = async (cwd: string, git: Git) => {
  const remote = await git(['remote', 'get-url', '--push', 'origin'])
  if (remote !== undefined) return normalizeRemote(remote)
  const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (common === undefined) return folderKey(cwd)
  const root = common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : await git(['rev-parse', '--show-toplevel'])
  return folderKey(root ?? cwd)
}

// The notes folder jot() writes to, or undefined when the settings can't be read (jot then says why).
const notesDir = (deps: JotDeps) => {
  try {
    return notesDirOf(deps.home, deps.env, settingsOf(settingsFileOf(deps.home, deps.env), deps.home, deps.env.CLAUDE_CODE_PLUGIN_DIRS))
  } catch {
    return undefined
  }
}

// The folder's project when the notes know it, with its label as the pane shows it; else undefined
// (a send goes unfiled). Read at each send, so a project the notes learn meanwhile counts.
export const knownFolderProject = (deps: JotDeps, key: string | undefined): Filed | undefined => {
  if (key === undefined) return undefined
  const dir = notesDir(deps)
  const projects = dir === undefined ? [] : knownProjects(dir)
  const known = projects.find(project => project.key === key)
  return known === undefined ? undefined : { project: known, label: labelsOf(projects).get(key) ?? (known.name || basename(key)) }
}

// Sends the text as a note. Never throws: every outcome is a result for the status line.
export const send = async (text: string, deps: JotDeps, folderKeyOf: string | undefined): Promise<SendResult> => {
  const trimmed = text.trim()
  if (trimmed === '') return { kind: 'refused', why: NOTHING }
  const at = AT.exec(trimmed)
  let args: string[]
  let body = trimmed
  // The folder's project goes to jot() as itself, never as a name to match.
  let filed: Filed | undefined
  let to: { sendTo?: string | null } = {}
  if (at) {
    body = (at[2] ?? '').trim()
    if (body === '') return { kind: 'refused', why: needsNote(`@${at[1]}`) }
  }
  if (isTooLong(body)) return { kind: 'refused', why: TOO_LONG }
  if (at) args = ['--project', at[1] ?? '', '--', body]
  else {
    filed = knownFolderProject(deps, folderKeyOf)
    to = { sendTo: filed?.label ?? null }
    args = ['--', body]
  }
  try {
    const result = await jot(args, deps, filed)
    if (result.code !== 0) return { kind: 'refused', why: (result.err[0] ?? 'not saved').replace(/^ostrakon jot: /, ''), ...to }
    const hub = result.err.join(' ')
    const saved = result.out[0] ?? 'Saved.'
    return hub === '' ? { kind: 'saved', saved, ...to } : { kind: 'saved', saved, hub, ...to }
  } catch (e) {
    return { kind: 'refused', why: e instanceof Error ? e.message : String(e), ...to }
  }
}
