// The page's lock (SPEC §14.5): one window writes, a second opens read-only at once, a lock whose
// owner is confirmed gone is taken over, and a failed lookup never counts as gone.
import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { GUARD_MS, LOCK, type Lookup, type Me, OWNERLESS_MS, type ProcessState, psLookup, takeLock } from './lock.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-scratch-lock-'))
  dirs.push(dir)
  return dir
}

// Processes by pid: running with a start time, or gone. A pid not listed can't be told.
const world =
  (procs: Record<number, ProcessState>): Lookup =>
  async pid =>
    procs[pid]
const self = (pid: number, lookup: Lookup, host = 'here'): Me => ({ pid, host, lookup, now: Date.now })
const ownerFile = (dir: string) => readFileSync(join(dir, LOCK, 'owner'), 'utf8')
const leftovers = (dir: string) => readdirSync(dir).filter(name => name !== LOCK)

test('the first window takes the lock, naming its pid, host and start time; release gives it back', async () => {
  const dir = join(temp(), 'new')
  const lookup = world({ 10: { isRunning: true, started: 'Mon-Nov-30-10:00:00-2026' } })
  const taken = await takeLock(dir, self(10, lookup))
  expect(taken.isOwner).toBe(true)
  expect(ownerFile(dir)).toMatch(/^[0-9a-f]{12} 10 here Mon-Nov-30-10:00:00-2026\n$/)
  if (taken.isOwner) taken.release()
  expect(existsSync(join(dir, LOCK))).toBe(false)
  expect(leftovers(dir)).toEqual([])
})

test('a second window, while the first is running, does not get the lock and never waits', async () => {
  const dir = temp()
  const lookup = world({ 10: { isRunning: true, started: 'a' }, 11: { isRunning: true, started: 'b' } })
  const first = await takeLock(dir, self(10, lookup))
  const start = performance.now()
  const second = await takeLock(dir, self(11, lookup))
  expect(performance.now() - start).toBeLessThan(100)
  expect(second).toEqual({ isOwner: false, holder: { host: 'here', isHere: true } })
  // The first still holds it.
  expect(ownerFile(dir)).toContain(' 10 here a')
  if (first.isOwner) first.release()
})

test('a lock whose owner is gone is taken over', async () => {
  const dir = temp()
  await takeLock(dir, self(10, world({ 10: { isRunning: true, started: 'a' } })))
  const taken = await takeLock(dir, self(11, world({ 10: { isRunning: false }, 11: { isRunning: true, started: 'b' } })))
  expect(taken.isOwner).toBe(true)
  expect(ownerFile(dir)).toContain(' 11 here b')
  // The old lock is cleared, not left beside it.
  expect(leftovers(dir)).toEqual([])
})

test('a reused pid (running, but started at another time) is not the owner: the lock is taken over', async () => {
  const dir = temp()
  await takeLock(dir, self(10, world({ 10: { isRunning: true, started: 'then' } })))
  const taken = await takeLock(dir, self(11, world({ 10: { isRunning: true, started: 'now' }, 11: { isRunning: true, started: 'b' } })))
  expect(taken.isOwner).toBe(true)
})

test("an owner that can't be looked up, or one on another machine, keeps the lock", async () => {
  const dir = temp()
  await takeLock(dir, self(10, world({ 10: { isRunning: true, started: 'a' } })))
  // pid 10 unknown to this lookup: a failed lookup is never "gone".
  expect((await takeLock(dir, self(11, world({})))).isOwner).toBe(false)
  expect(
    (
      await takeLock(
        dir,
        self(11, async () => Promise.reject(new Error('ps'))),
      )
    ).isOwner,
  ).toBe(false)
  // Another host's pid 10 says nothing about this one's.
  const elsewhere = await takeLock(dir, self(11, world({ 10: { isRunning: false } }), 'there'))
  expect(elsewhere).toEqual({ isOwner: false, holder: { host: 'here', isHere: false } })
})

test('an owner with no start time is taken over only once its pid is confirmed gone', async () => {
  const dir = temp()
  // Its own lookup failed when it took the lock, so it wrote no start time.
  await takeLock(dir, self(10, world({})))
  expect(ownerFile(dir)).toMatch(/ 10 here \n$/)
  expect((await takeLock(dir, self(11, world({ 10: { isRunning: true, started: 'x' } })))).isOwner).toBe(false)
  expect((await takeLock(dir, self(11, world({ 10: { isRunning: false } })))).isOwner).toBe(true)
})

test('a lock with no owner file is left alone for a minute, then taken over', async () => {
  const dir = temp()
  mkdirSync(join(dir, LOCK))
  const lookup = world({ 11: { isRunning: true, started: 'b' } })
  expect((await takeLock(dir, self(11, lookup))).isOwner).toBe(false)
  const old = (Date.now() - OWNERLESS_MS - 5000) / 1000
  utimesSync(join(dir, LOCK), old, old)
  expect((await takeLock(dir, self(11, lookup))).isOwner).toBe(true)
})

test('a garbled owner file counts as no owner file', async () => {
  const dir = temp()
  mkdirSync(join(dir, LOCK))
  writeFileSync(join(dir, LOCK, 'owner'), 'nonsense')
  const old = (Date.now() - OWNERLESS_MS - 5000) / 1000
  utimesSync(join(dir, LOCK), old, old)
  expect((await takeLock(dir, self(11, world({})))).isOwner).toBe(true)
})

test('two windows opening at once over a dead lock: exactly one takes it', async () => {
  for (let round = 0; round < 20; round += 1) {
    const dir = temp()
    await takeLock(dir, self(10, world({ 10: { isRunning: true, started: 'a' } })))
    const lookup = world({ 10: { isRunning: false }, 11: { isRunning: true, started: 'b' }, 12: { isRunning: true, started: 'c' } })
    const both = await Promise.all([takeLock(dir, self(11, lookup)), takeLock(dir, self(12, lookup))])
    expect(both.filter(t => t.isOwner)).toHaveLength(1)
  }
})

test('a takeover guard a crash left behind is cleared once it is old', async () => {
  const dir = temp()
  await takeLock(dir, self(10, world({ 10: { isRunning: true, started: 'a' } })))
  const token = ownerFile(dir).split(' ')[0]
  const guard = join(dir, `${LOCK}.recovering-${token}`)
  mkdirSync(guard)
  const lookup = world({ 10: { isRunning: false }, 11: { isRunning: true, started: 'b' } })
  // A fresh guard: another window is taking over right now.
  expect((await takeLock(dir, self(11, lookup))).isOwner).toBe(false)
  const old = (Date.now() - GUARD_MS - 5000) / 1000
  utimesSync(guard, old, old)
  expect((await takeLock(dir, self(11, lookup))).isOwner).toBe(true)
  expect(leftovers(dir)).toEqual([])
})

test('release leaves a lock that is no longer ours', async () => {
  const dir = temp()
  const lookup = world({ 10: { isRunning: true, started: 'a' } })
  const taken = await takeLock(dir, self(10, lookup))
  writeFileSync(join(dir, LOCK, 'owner'), 'othertoken 12 here z\n')
  if (taken.isOwner) taken.release()
  expect(ownerFile(dir)).toBe('othertoken 12 here z\n')
})

test("psLookup: this process is running with a start time, and a pid that can't exist is gone", async () => {
  const mine = await psLookup(process.pid)
  expect(mine?.isRunning).toBe(true)
  // Above Linux's pid_max (4194304) and macOS's (99999).
  expect(await psLookup(99_999_999)).toEqual({ isRunning: false })
})
