// Which project a folder is, for what runs outside a session: `ostrakon scratch` and `ostrakon mcp`.

import type { NoteProject } from '../plugin/types'
import { basename, folderKey, normalizeRemote } from '../plugin/src/project'

const GIT_MS = 2000

// Runs git in `cwd` and answers its trimmed output, or undefined when it fails. git leaves no child
// behind, so its stdout can be read (scratch/helper.ts says why a clipboard tool's can't); killed after 2 s.
export type Git = (args: string[]) => Promise<string | undefined>
export const gitIn =
  (cwd: string, env: Record<string, string | undefined>): Git =>
  async args => {
    const path = Bun.which('git', { PATH: env.PATH ?? '' })
    if (!path) return undefined
    try {
      const proc = Bun.spawn([path, '-C', cwd, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env, timeout: GIT_MS })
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

// The folder's project whole, as a session there would save it.
export const folderProject = async (cwd: string, git: Git): Promise<NoteProject> => {
  const key = await folderProjectKey(cwd, git)
  if (key.startsWith('path:')) {
    const path = key.slice('path:'.length)
    return { key, name: basename(path), path }
  }
  const common = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const root = common?.endsWith('/.git') ? common.slice(0, -'/.git'.length) : await git(['rev-parse', '--show-toplevel'])
  return { key, name: basename(key), path: root ?? cwd }
}
