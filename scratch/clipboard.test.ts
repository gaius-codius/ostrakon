// Copying (clipboard.ts) and the helper runner (helper.ts), with fake tools on a PATH of their own,
// so no test reaches the real clipboard.
import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { copyTools, createCopy } from './clipboard.ts'
import { cleanUp, fakeTool, hanging, lingering, pids } from './fake-tools.ts'
import { runHelper } from './helper.ts'

afterEach(cleanUp)

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('a helper that leaves a child holding stdout open is done when it exits, not when the child does', async () => {
  const dir = fakeTool('wl-copy', lingering)
  const started = performance.now()
  expect(await runHelper(['wl-copy'], 'copied text', { PATH: dir })).toBeUndefined()
  expect(performance.now() - started).toBeLessThan(1000)
  expect(readFileSync(join(dir, 'got'), 'utf8')).toBe('copied text')
  pids.push(Number(readFileSync(join(dir, 'child'), 'utf8')))
})

test('a helper that never exits is killed after the time given, and says so', async () => {
  const dir = fakeTool('wl-copy', hanging)
  expect(await runHelper(['wl-copy'], 'x', { PATH: dir }, 200)).toBe("wl-copy didn't finish in 0.2 s")
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  pids.push(pid)
  await Bun.sleep(50)
  expect(alive(pid)).toBe(false)
})

test('a helper that fails or is missing says why', async () => {
  const dir = fakeTool('wl-copy', () => 'exit 3')
  expect(await runHelper(['wl-copy'], 'x', { PATH: dir })).toBe('wl-copy exited 3')
  expect(await runHelper(['pbcopy'], 'x', { PATH: dir })).toBe('pbcopy not found')
})

test('the clipboard tool: wl-copy (and -p) on Wayland, pbcopy on macOS, xclip on X11, else none', () => {
  expect(copyTools({ WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':0' }, 'linux')).toEqual([['wl-copy'], ['wl-copy', '-p']])
  expect(copyTools({}, 'darwin')).toEqual([['pbcopy']])
  expect(copyTools({ DISPLAY: ':0' }, 'linux')).toEqual([['xclip', '-selection', 'clipboard']])
  expect(copyTools({}, 'linux')).toEqual([])
})

test('a copy sends OSC 52 and runs the tools, the clipboard and the primary selection', async () => {
  const runs: string[][] = []
  const osc: string[] = []
  const copy = createCopy({
    env: { WAYLAND_DISPLAY: 'wayland-1' },
    platform: 'linux',
    osc: text => osc.push(text) > 0,
    run: async cmd => void runs.push(cmd),
  })
  expect(await copy('hello')).toBeUndefined()
  expect(osc).toEqual(['hello'])
  expect(runs).toEqual([['wl-copy', '-p'], ['wl-copy']])
})

test("a copy fails with the clipboard tool's reason; a missing tool is fine when OSC 52 went out", async () => {
  const copy = (sent: boolean, why: string, env = { WAYLAND_DISPLAY: 'w' }) =>
    createCopy({ env, platform: 'linux', osc: () => sent, run: async cmd => (cmd.length === 1 ? why : undefined) })('x')
  expect(await copy(true, "wl-copy didn't finish in 2 s")).toBe("wl-copy didn't finish in 2 s")
  expect(await copy(true, 'wl-copy not found')).toBeUndefined()
  expect(await copy(false, 'wl-copy not found')).toBe('wl-copy not found')
  expect(await copy(true, 'unused', {} as { WAYLAND_DISPLAY: string })).toBeUndefined()
  expect(await copy(false, 'unused', {} as { WAYLAND_DISPLAY: string })).toBe("no clipboard tool here, and the terminal doesn't take OSC 52")
})
