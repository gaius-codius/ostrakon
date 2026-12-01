// One window writes the page (SPEC §14.5): `scratch.lock` in the page's folder, taken with an
// atomic mkdir and named by an `owner` file, as the store's locks are (§6.2). A second window
// opens read-only and never waits. A lock is taken over only when its owner is confirmed gone; a
// failed lookup never counts as gone.

import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

export const LOCK = 'scratch.lock'
const OWNER = 'owner'
// A lock with no owner file is left by a crash between the mkdir and the owner write (microseconds);
// after this long nobody can still be about to write it.
export const OWNERLESS_MS = 60_000

// A process on this machine: running, with its start time (a pid plus its start time names one
// process for good, even once the pid is reused), confirmed gone, or undefined when it can't be told.
export type ProcessState = { isRunning: true; started: string } | { isRunning: false }
export type Lookup = (pid: number) => Promise<ProcessState | undefined>

export type Me = { pid: number; host: string; lookup: Lookup; now: () => number }

// Who holds the page, for the status line: another window here, or one on another machine. `lock`
// is the lock's path when its owner can't be confirmed alive (another host's, or a failed lookup),
// so the status line can name it: a lock a crash left there would otherwise keep the page read-only
// for good.
export type Holder = { host: string; isHere: boolean; lock?: string }
export type Taken = { isOwner: true; release: () => void } | { isOwner: false; holder: Holder }

type Owner = { token: string; pid: number; host: string; started: string }

const randomTag = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('')

// `ps` as the mod asks it (plugin/hooks/register.tsx): procps exits 1 with no output for a pid that
// doesn't exist; anything else is unknown. Async, killed after 2 s (§14.7's rule for helpers). In
// UTC and the C locale: `lstart` is printed in the caller's zone, so two windows started with
// another TZ would read one live owner's start differently and take its lock.
export const psLookup: Lookup = async pid => {
  try {
    const ps = Bun.spawn(['ps', '-o', 'lstart=', '-p', String(pid)], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 2000,
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' },
    })
    const [out, err, code] = await Promise.all([new Response(ps.stdout).text(), new Response(ps.stderr).text(), ps.exited])
    const started = out.trim().replaceAll(/\s+/g, '-')
    if (code === 0 && started !== '') return { isRunning: true, started }
    if (code === 1 && started === '' && err.trim() === '') return { isRunning: false }
    return undefined
  } catch {
    return undefined
  }
}

export const me = (): Me => ({ pid: process.pid, host: hostname(), lookup: psLookup, now: Date.now })

const readOwner = (path: string): Owner | undefined => {
  try {
    const [token = '', pid = '', host = '', started = ''] = readFileSync(join(path, OWNER), 'utf8').trim().split(' ')
    const n = Number(pid)
    return token !== '' && Number.isInteger(n) && n > 0 && host !== '' ? { token, pid: n, host, started } : undefined
  } catch {
    return undefined
  }
}

const madeAt = (path: string) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return undefined
  }
}

// Moves a lock directory out of the way, then clears it. The rename is what frees the name; the
// leftovers are only cleared, so a failure there can't block anyone.
const clear = (path: string, why: string) => {
  const away = `${path}.${why}-${randomTag()}`
  try {
    renameSync(path, away)
  } catch {
    return false
  }
  try {
    rmSync(join(away, OWNER), { force: true })
    rmdirSync(away)
  } catch {}
  return true
}

// What a lock is: abandoned (named by its dead owner's token, or the mtime of an old ownerless
// one), in use (its owner confirmed running, or an ownerless one still young), or unknown: its owner
// can't be confirmed alive or gone.
type Verdict = { is: 'abandoned'; instance: string } | { is: 'inUse' } | { is: 'unknown' }

const judge = async (path: string, self: Me): Promise<Verdict> => {
  const owner = readOwner(path)
  if (!owner) {
    const made = madeAt(path)
    return made !== undefined && self.now() - made > OWNERLESS_MS ? { is: 'abandoned', instance: `ownerless${made}` } : { is: 'inUse' }
  }
  // Another machine's processes can't be looked up from here (the folder may be synced).
  if (owner.host !== self.host) return { is: 'unknown' }
  const state = await self.lookup(owner.pid).catch(() => undefined)
  if (state === undefined) return { is: 'unknown' }
  if (!state.isRunning) return { is: 'abandoned', instance: owner.token }
  // The pid is running: it's the owner unless its start time says the pid was reused. With no start
  // time written, a running pid may be the owner or a reuse.
  if (owner.started === '') return { is: 'unknown' }
  return state.started !== owner.started ? { is: 'abandoned', instance: owner.token } : { is: 'inUse' }
}

// The abandoned instance a lock is, or undefined while it may be in use, or that can't be told.
const abandonedAs = async (path: string, self: Me): Promise<string | undefined> => {
  const verdict = await judge(path, self)
  return verdict.is === 'abandoned' ? verdict.instance : undefined
}

// The instance a lock is now, as abandonedAs names it, read again just before it's cleared: a lock
// taken while a lookup ran is someone's live one.
const instanceAt = (path: string) => {
  const owner = readOwner(path)
  if (owner) return owner.token
  const made = madeAt(path)
  return made === undefined ? undefined : `ownerless${made}`
}

const tryTake = (path: string, owner: string) => {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  }
  try {
    // Exclusive: a window stopped between its mkdir and this write, whose ownerless lock was taken
    // over meanwhile, finds the new owner's file here and backs off rather than writing over it.
    writeFileSync(join(path, OWNER), owner, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    clear(path, 'unowned')
    throw e
  }
  return true
}

// Clears an abandoned lock under a guard named after that very instance, so of two windows opening
// at once only one clears it, and never a lock taken since. The guard is a lock itself: one a
// crash left behind is cleared as any abandoned lock is, once its owner is confirmed gone, never
// by age, so a window that stalls mid-takeover keeps its guard.
const takeOver = async (path: string, instance: string, owner: string, self: Me) => {
  const guard = `${path}.recovering-${instance}`
  const stale = await abandonedAs(guard, self)
  if (stale !== undefined && instanceAt(guard) === stale) clear(guard, 'stale')
  if (!tryTake(guard, owner)) return
  try {
    if ((await abandonedAs(path, self)) === instance && instanceAt(path) === instance) clear(path, 'abandoned')
  } finally {
    // Only our own guard: another window's, taken after ours was cleared as stale, stays.
    release(guard, owner.split(' ')[0] ?? '')
  }
}

// Takes the page's lock, or says who holds it. Throws when the lock can't be made at all (no
// permission): the caller opens read-only then.
export const takeLock = async (dir: string, self: Me = me()): Promise<Taken> => {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, LOCK)
  const state = await self.lookup(self.pid).catch(() => undefined)
  const started = state?.isRunning ? state.started : ''
  const token = randomTag()
  const owner = `${token} ${self.pid} ${self.host} ${started}\n`
  // Twice: once as it is, once after clearing an abandoned lock.
  // The last verdict, and the lock instance it was about.
  let verdict: Verdict | undefined
  let judged: string | undefined
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (tryTake(path, owner)) {
      return { isOwner: true, release: () => release(path, token) }
    }
    const before = instanceAt(path)
    const seen = await judge(path, self)
    if (seen.is !== 'abandoned') {
      verdict = seen
      judged = before
      break
    }
    await takeOver(path, seen.instance, owner, self)
  }
  // Once more: the holder may have quit, or a takeover cleared the lock, since the last try.
  if (tryTake(path, owner)) return { isOwner: true, release: () => release(path, token) }
  // Judged again if the lock changed hands since (its holder quit and another window took it while
  // the lookup ran), so the line never tells anyone to remove a lock it didn't look at.
  if (verdict === undefined || instanceAt(path) !== judged) verdict = await judge(path, self)
  const holder = readOwner(path)
  const host = holder?.host ?? self.host
  // Only a lock whose owner was confirmed running goes unnamed. One still abandoned after two
  // takeovers (it can't be moved: no permission) is named too.
  return { isOwner: false, holder: verdict.is === 'inUse' ? { host, isHere: host === self.host } : { host, isHere: host === self.host, lock: path } }
}

// Gives the lock back if it's still ours. Synchronous: it runs on every exit path, `process.exit`
// included.
const release = (path: string, token: string) => {
  try {
    if (readOwner(path)?.token !== token) return
    clear(path, 'released')
  } catch {}
}
