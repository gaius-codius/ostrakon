// Fake clipboard tools for the tests, each in a folder of its own that becomes the whole PATH, so
// no test reaches the real clipboard. `cleanUp` (in afterEach) kills what they left running.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dirs: string[] = []
// Processes a test saw a fake leave behind.
export const pids: number[] = []

export const cleanUp = () => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

// The fake runs with only its own folder on PATH, so it names the real tools it uses in full.
const tool = (name: string) => {
  const path = Bun.which(name)
  if (!path) throw new Error(`${name} isn't installed`)
  return path
}

// A folder holding a fake `name`, whose script is `body(folder)`.
export const fakeTool = (name: string, body: (dir: string) => string) => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-clip-'))
  dirs.push(dir)
  writeFileSync(join(dir, name), `#!/bin/sh\n${body(dir)}\n`)
  chmodSync(join(dir, name), 0o755)
  return dir
}

// Like wl-copy: writes what it was given to `got`, leaves a child holding stdout open (each one's
// PID a line in `children`), and exits.
export const lingering = (dir: string) => `${tool('cat')} > ${dir}/got\n${tool('sleep')} 30 &\necho $! >> ${dir}/children\nexit 0`

// The PIDs a lingering fake left, for cleanUp to kill.
export const leftBehind = (dir: string) => {
  for (const line of readFileSync(join(dir, 'children'), 'utf8').split('\n')) if (line) pids.push(Number(line))
}

// Never exits; `pid` is the PID the runner spawned.
export const hanging = (dir: string) => `echo $$ > ${dir}/pid\nexec ${tool('sleep')} 30`
