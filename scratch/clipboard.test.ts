// Copying (clipboard.ts) and the helper runner (helper.ts), with fake tools on a PATH of their own,
// so no test reaches the real clipboard.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { copyTools, createCopy, TERMINAL_ONLY } from './clipboard.ts'
import { cleanUp, fakeTool, hanging, leftBehind, lingering, pids } from './fake-tools.ts'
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
  leftBehind(dir)
})

test('a helper that never exits is killed after the time given, and says so', async () => {
  const dir = fakeTool('wl-copy', hanging)
  expect(await runHelper(['wl-copy'], 'x', { PATH: dir }, 1000)).toBe("wl-copy didn't finish in 1 s")
  // The shell writes its pid file a moment after it starts, and the kill lands a moment after the timeout.
  const waitFor = async (done: () => boolean) => {
    for (const deadline = Date.now() + 2000; !done() && Date.now() < deadline; ) await Bun.sleep(20)
  }
  await waitFor(() => existsSync(join(dir, 'pid')) && readFileSync(join(dir, 'pid'), 'utf8').trim() !== '')
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  pids.push(pid)
  await waitFor(() => !alive(pid))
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

test("a copy fails with the clipboard tool's reason; with a missing tool, OSC 52 alone counts as gone through the terminal only", async () => {
  const copy = (sent: boolean, why: string, env = { WAYLAND_DISPLAY: 'w' }) =>
    createCopy({ env, platform: 'linux', osc: () => sent, run: async cmd => (cmd.length === 1 ? why : undefined) })('x')
  expect(await copy(true, "wl-copy didn't finish in 2 s")).toBe("wl-copy didn't finish in 2 s")
  expect(await copy(true, 'wl-copy not found')).toBe(TERMINAL_ONLY)
  expect(await copy(false, 'wl-copy not found')).toBe('wl-copy not found')
  expect(await copy(true, 'unused', {} as { WAYLAND_DISPLAY: string })).toBe(TERMINAL_ONLY)
  expect(await copy(false, 'unused', {} as { WAYLAND_DISPLAY: string })).toBe("no clipboard tool here, and the terminal doesn't take OSC 52")
})

test('copies run one at a time: a slow older copy never lands after a newer one', async () => {
  const landed: string[] = []
  const copy = createCopy({
    env: { DISPLAY: ':0' },
    platform: 'linux',
    osc: () => false,
    run: async (_cmd, text) => {
      await Bun.sleep(text === 'older' ? 50 : 0)
      landed.push(text)
      return undefined
    },
  })
  await Promise.all([copy('older'), copy('newer')])
  expect(landed).toEqual(['older', 'newer'])
})

test('OSC 52 that throws is a copy that went nowhere, not a crash', async () => {
  const copy = createCopy({
    env: {},
    platform: 'linux',
    osc: () => {
      throw new Error('closed')
    },
  })
  expect(await copy('x')).toBe("no clipboard tool here, and the terminal doesn't take OSC 52")
})

test('on Wayland without wl-copy, xclip copies when XWayland is there', async () => {
  const runs: string[][] = []
  const copy = createCopy({
    env: { WAYLAND_DISPLAY: 'w', DISPLAY: ':0' },
    platform: 'linux',
    osc: () => false,
    run: async cmd => {
      runs.push(cmd)
      return cmd[0] === 'wl-copy' ? 'wl-copy not found' : undefined
    },
  })
  expect(await copy('x')).toBeUndefined()
  expect(runs.at(-1)).toEqual(['xclip', '-selection', 'clipboard'])
})
