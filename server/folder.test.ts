// Which project a folder is (server/folder.ts), for `ostrakon mcp` and `ostrakon t3`.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type Git, folderProjectKey, gitIn } from './folder'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-folder-'))
  dirs.push(dir)
  return dir
}
const cc = { key: 'github.com/me/cc' }

describe("a folder's project key", () => {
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

  test('with no git on the PATH, the folder is its own path', async () => {
    const folder = temp()
    expect(await folderProjectKey(folder, gitIn(folder, { PATH: temp() }))).toBe(`path:${folder}`)
  })
})
