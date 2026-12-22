// The sync core (SPEC §7.1): the local folder is always the truth for the UI; an adapter only
// reconciles it with somewhere else. The core owns what every adapter shares: which notes the
// other side already has, the change queue, backoff, and the status the pane shows.

import type { Note } from '../../types'
import { parseNote, serializeNote } from '../frontmatter'
import { winner } from '../merge'

export type SyncAdapter = {
  name: string
  // Changes after `cursor` (null: everything), waiting up to `waitS` seconds for one to arrive.
  // `hub` names the other side's current run: when it changes, the cursor means nothing any more.
  pull: (cursor: string | null, waitS: number) => Promise<{ notes: Note[]; cursor: string; hub?: string }>
  // Sends changed notes; resolves the other side's copy of each after its merge, and its run.
  // `rejected` names the notes it took the batch without, each with its reason (the hub's size cap).
  push: (notes: Note[]) => Promise<{ notes: Note[]; hub?: string; rejected?: Rejected[] }>
  // A folder on this machine: it never refuses a note, and its files are edited in place.
  isFolder?: boolean
}

export type Rejected = { id: string; reason: string }

// The other side answered, and said no (a refused token, a refused batch): not a network problem.
export class SyncRefused extends Error {}

// `kept`: refused edits saved as new notes when a newer copy replaced them, still as they were
// saved; absent when none.
export type SyncStatus = { isOnline: boolean; queued: number; problem: string; kept?: number }

export type SyncIO = {
  // The session's merged view of the local folder.
  local: () => Promise<Record<string, Note>>
  // The same view, after reading what changed in the folder since the last poll: what another
  // session just wrote is in it, so a cache save judges that session's entries by it (#206).
  current: () => Promise<Record<string, Note>>
  // Writes the notes that win against the local copies; resolves the ids it couldn't write, and
  // the new notes it saved local text in (`keep` in src/store.ts) that the hub may not hold.
  // `isNext` says a note is the local one edited further, so nothing of it is lost.
  absorb: (notes: Note[], isNext: (local: Note, note: Note) => boolean) => Promise<{ failed: string[]; kept?: Note[] }>
  // Which revisions the other side holds, kept between sessions (machine-local), so the queue
  // count is right before the first pull. Several sessions share it.
  load: () => Promise<string | undefined>
  // `isHeld` is asked right before the file is replaced (`exclusive`).
  save: (text: string, isHeld: () => Promise<boolean>) => Promise<void>
  // Runs `work` while no other session on this machine saves the same cache: each save reads what
  // the others wrote and writes it back with its own, so two at once would lose one's (#206).
  // `isHeld` says whether the turn is still this session's: one that stalled can lose it.
  exclusive: <T>(work: (isHeld: () => Promise<boolean>) => Promise<T>) => Promise<T>
  status: (status: SyncStatus) => Promise<void>
  warn: (text: string) => void
}

const WAIT_S = 25
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 15_000]
const backoff = (failures: number) => BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)] ?? 15_000
// Notes per push: well under what the hub takes in one request (500).
export const PUSH_BATCH = 200

// A short fingerprint of a note's file (cyrb53): enough to tell "the other side has this exact
// revision" without keeping every note twice.
export const fingerprint = (note: Note) => hashOf(serializeNote(note))

// cyrb53: 53 bits, so names made from it (a folder's memory, its locks) don't collide in practice.
export const hashOf = (text: string) => {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

// A note from the other side, held to the file format like any file; undefined when it isn't one.
export const checked = (value: unknown): Note | undefined => {
  try {
    const note = parseNote(serializeNote(value as Note))
    return serializeNote(note) === serializeNote(value as Note) ? note : undefined
  } catch {
    return undefined
  }
}

// A note the other side refused: the local revision (`fingerprint`), the run that refused it and
// the revision that run held then (`held`, absent when it held none), and its reason.
type Refusal = { fingerprint: string; hub?: string; held?: string; reason: string }

// `sent`: id → fingerprint of a revision sent and not (yet) answered, or refused. It stands for the
// note's later edits too, until the other side holds what's here. `isDamaged`: there was a cache,
// but what it said is lost.
type Saved = {
  hub?: string
  known?: Record<string, string>
  refused?: Record<string, Refusal>
  sent?: Record<string, string>
  kept?: Record<string, string>
  isDamaged?: boolean
}

export const createSync = (adapter: SyncAdapter) => {
  // id → fingerprint of a revision the other side has held in its current run. Within a run the
  // other side only ever moves a note to a merge winner, so a local copy with this fingerprint
  // never needs sending. Rebuilt from scratch by every full pull.
  let known = new Map<string, string>()
  let hub: string | undefined
  let cursor: string | null = null
  // Bumped when the other side's run changes: an answer to a request made before then is about
  // another run and is dropped.
  let epoch = 0
  let isLoaded = false
  let isSeeded = false
  // Pull and push fail separately: pulls can work while one batch keeps being refused.
  let isReachable = false
  let pullProblem = ''
  let pushProblem = ''
  let pushFailures = 0
  let isRetryScheduled = false
  let retryGeneration = 0
  let isPushing = false
  let isPushAgain = false
  // id → the revision the other side refused, and its reason: not sent again until the note
  // changes here, the other side's copy of it does, or the other side's run changes. Still queued,
  // and its reason shown. Kept between sessions, so a new one doesn't send it again; kept past
  // those changes too while the revision is the local one, since its text is nowhere else.
  let refused = new Map<string, Refusal>()
  // id → fingerprint of a note made to keep a refused edit a newer copy replaced, as it was made:
  // said in the footer until it changes. Kept between sessions.
  let kept = new Map<string, string>()
  // This session's own part of the cache's `sent`; the others' is read from the file when it matters.
  const sent = new Map<string, string>()
  // id → fingerprint of a sent revision the other side answered for without refusing it: its entry
  // in the file is over, and goes with the next save.
  const settled = new Map<string, string>()
  // id → the revision the other side held before the copy being taken in now.
  const prior = new Map<string, string | undefined>()
  // Pulled notes that won but couldn't be written here (a lock held too long, a full disk): tried
  // again with every pull, so the cursor moving past them doesn't lose them.
  const unwritten = new Map<string, Note>()
  // id → fingerprint of each revision in a push not yet answered: a newer copy pulled meanwhile
  // waits (as unwritten) until the answer says whether the other side took it (#190).
  const inFlight = new Map<string, string>()
  let after: ((ms: number, fn: () => void) => void) | undefined
  let status: SyncStatus = { isOnline: false, queued: 0, problem: '' }

  const isText = (value: unknown): value is string => typeof value === 'string'
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

  // The cache as written by any version of this mod, or by hand: what isn't the right shape is
  // left out, so one bad entry can't stop sync.
  const parse = (text: string | undefined): Saved => {
    let value: unknown
    try {
      value = JSON.parse(text ?? '{}')
    } catch {
      return { isDamaged: true }
    }
    if (!isObject(value)) return { isDamaged: true }
    const texts = (field: unknown) =>
      Object.fromEntries(Object.entries(isObject(field) ? field : {}).filter((entry): entry is [string, string] => isText(entry[1])))
    const refusals = Object.entries(isObject(value.refused) ? value.refused : {}).flatMap(([id, entry]): [string, Refusal][] => {
      if (!isObject(entry) || !isText(entry.fingerprint) || !isText(entry.reason)) return []
      if ((entry.hub !== undefined && !isText(entry.hub)) || (entry.held !== undefined && !isText(entry.held))) return []
      const { fingerprint, reason, hub, held } = entry as Refusal
      return [[id, { fingerprint, reason, ...(hub !== undefined ? { hub } : {}), ...(held !== undefined ? { held } : {}) }]]
    })
    // A refusal that can't be made out still says the other side may not hold the note.
    const unclear = Object.keys(isObject(value.refused) ? value.refused : {}).filter(id => !refusals.some(([known]) => known === id))
    return {
      ...(isText(value.hub) ? { hub: value.hub } : {}),
      known: texts(value.known),
      refused: Object.fromEntries(refusals),
      sent: { ...Object.fromEntries(unclear.map(id => [id, ''])), ...texts(value.sent) },
      kept: texts(value.kept),
    }
  }

  const load = async (io: SyncIO) => {
    if (isLoaded) return
    isLoaded = true
    const saved = parse(await io.load().catch(() => undefined))
    known = new Map(Object.entries(saved.known ?? {}))
    hub = saved.hub
    refused = new Map(Object.entries(saved.refused ?? {}))
    kept = new Map(Object.entries(saved.kept ?? {}))
  }

  // What other sessions saw refused and kept, taken in from the shared file (this session's own
  // entries win). Stale ones are dropped against the notes as they are now (prune).
  // Where both have a refusal of a note, the one about the local revision wins: an idle session's
  // older one never replaces a newer one.
  const adopt = (disk: Saved, local?: Record<string, Note>) => {
    const mine = refused
    refused = new Map([...Object.entries(disk.refused ?? {}), ...refused])
    // Where both are about it, the one said by the hub's current run wins, so a session that saw
    // the same revision refused by an earlier run doesn't make this one send it again.
    for (const [id, theirs] of Object.entries(disk.refused ?? {})) {
      const note = local?.[id]
      const own = mine.get(id)
      if (note === undefined || own === undefined || theirs.fingerprint !== fingerprint(note)) continue
      if (own.fingerprint !== theirs.fingerprint || (own.hub !== hub && theirs.hub === hub)) refused.set(id, theirs)
    }
    kept = new Map([...Object.entries(disk.kept ?? {}), ...kept])
  }

  // Whether a `sent` entry has nothing left to say: the note is gone, or the other side holds the
  // revision sent or the one here now.
  const isOver = (id: string, print: string, local: Record<string, Note>) => {
    const note = local[id]
    return note === undefined || known.get(id) === print || known.get(id) === fingerprint(note)
  }

  // A refusal stays while its revision is the local one and the other side doesn't hold it; a kept
  // note's entry while the note is as it was made. Without the notes, nothing is dropped.
  const prune = (local: Record<string, Note> | undefined) => {
    if (local === undefined) return
    for (const [id, print] of sent) if (isOver(id, print, local)) sent.delete(id)
    for (const [id, refusal] of refused) {
      const note = local[id]
      if (note === undefined || fingerprint(note) !== refusal.fingerprint || known.get(id) === refusal.fingerprint) refused.delete(id)
    }
    for (const [id, print] of kept) {
      const note = local[id]
      if (note === undefined || fingerprint(note) !== print) kept.delete(id)
    }
  }

  // Before a newer copy may replace a local note: what any session has seen refused since this one
  // loaded, so a refusal another session got still keeps the text (#190).
  const ready = async (io: SyncIO) => {
    await load(io)
    adopt(parse(await io.load().catch(() => undefined)), await io.local().catch(() => undefined))
  }

  // Other sessions save the same file: what they learned about this run of the hub is kept too,
  // except right after a full pull, whose snapshot replaces it. One session at a time reads and
  // writes it back; one that can't get its turn saves next time, all it knows still in memory.
  // Resolves whether it was saved.
  const save = async (io: SyncIO, isSnapshot = false) => {
    try {
      const over = new Map(settled)
      await io.exclusive(async isHeld => {
        const disk = parse(await io.load())
        const merged = !isSnapshot && disk.hub !== undefined && disk.hub === hub ? { ...disk.known, ...Object.fromEntries(known) } : Object.fromEntries(known)
        // Refusals and kept notes aren't about the hub's run: a snapshot keeps the other sessions' too.
        // Judged by the folder as it is now: a view from before the last poll may lack the note
        // another session refused or kept, and would drop its entry.
        const local = await io.current().catch(() => undefined)
        adopt(disk, local)
        prune(local)
        const others = Object.entries(disk.sent ?? {}).filter(([id, print]) => over.get(id) !== print && (local === undefined || !isOver(id, print, local)))
        await io.save(
          JSON.stringify({
            hub,
            known: merged,
            refused: Object.fromEntries(refused),
            sent: { ...Object.fromEntries(others), ...Object.fromEntries(sent) },
            kept: Object.fromEntries(kept),
          }),
          isHeld,
        )
      })
      for (const [id, print] of over) if (settled.get(id) === print) settled.delete(id)
      return true
    } catch (error) {
      io.warn(`sync cache: ${String(error)}`)
      return false
    }
  }

  const dirtyOf = (local: Record<string, Note>) => Object.values(local).filter(note => known.get(note.id) !== fingerprint(note))

  // A refusal holds only the revision it was about, against the copy and run it was said by: a
  // note that changed since here or there, or another run (a raised cap), goes out again.
  const refusalOf = (note: Note) => {
    const refusal = refused.get(note.id)
    return refusal !== undefined && refusal.fingerprint === fingerprint(note) && refusal.hub === hub && refusal.held === known.get(note.id)
      ? refusal
      : undefined
  }

  // Whether replacing this local revision may lose its text: the other side refused it or what it
  // was edited from, or never answered for it, and isn't known to hold it. Reads the shared cache
  // as it is now, since another session may have sent it; one that can't be read says nothing, so
  // then it may.
  const mayLose = async (io: SyncIO, note: Note) => {
    if (adapter.isFolder) return false
    await load(io)
    const { id } = note
    const print = fingerprint(note)
    if (known.get(id) === print || prior.get(id) === print) return false
    const disk = await io.load().then(parse, (): Saved => ({ isDamaged: true }))
    if (disk.hub !== undefined && disk.hub === hub && disk.known?.[id] === print) return false
    if (disk.isDamaged || sent.has(id)) return true
    const theirs = disk.sent?.[id]
    if (theirs !== undefined && theirs !== settled.get(id)) return true
    return refused.get(id)?.fingerprint === print || disk.refused?.[id]?.fingerprint === print
  }

  const problemOf = (error: unknown) => (error instanceof SyncRefused ? error.message : 'offline')

  const report = async (io: SyncIO) => {
    const local = await io.local().catch(() => undefined)
    const dirty = dirtyOf(local ?? {})
    const queued = dirty.length
    // Nothing left to send (a pull brought the same revisions, or only refused notes are left):
    // an old push error is moot.
    if (local !== undefined && dirty.every(note => refusalOf(note) !== undefined)) {
      pushProblem = ''
      pushFailures = 0
      isRetryScheduled = false
      retryGeneration += 1
    }
    // A note the other side refused leaves it reachable (the rest syncs) but is said, like a
    // refused batch.
    const refusal = dirty.map(refusalOf).find(found => found !== undefined)
    const problem = !isReachable ? pullProblem : pushProblem || (refusal ? `${adapter.name} refused: ${refusal.reason}` : '')
    // Unread, the kept notes can't be checked: they stand.
    prune(local)
    const count = kept.size
    const next: SyncStatus = { isOnline: isReachable && pushProblem === '', queued, problem, ...(count > 0 ? { kept: count } : {}) }
    if (next.isOnline === status.isOnline && next.queued === status.queued && next.problem === status.problem && next.kept === status.kept) return
    status = next
    await io.status(next)
  }

  // Takes the other side's notes in: remembered as held there, and written locally where they win.
  // Resolves whether any lost to the local copy: then the other side holds an older revision (a
  // folder can move backwards: a restored file, a winning conflict copy removed) and needs ours.
  // `held` is what the other side was known to hold before.
  const take = async (io: SyncIO, notes: Note[], held: ReadonlyMap<string, string> = known) => {
    for (const note of notes) prior.set(note.id, held.get(note.id))
    // A refused revision the other side holds after all (taken since) isn't only here any more.
    for (const note of notes) if (known.get(note.id) === refused.get(note.id)?.fingerprint) refused.delete(note.id)
    // The other side's copy moving (a trim elsewhere, a restored database) lifts a refusal of the
    // note: what it refused may be taken now (refusalOf).
    for (const note of notes) known.set(note.id, fingerprint(note))
    // A revision still waiting to be written is replaced only by one that beats it.
    const incoming = new Map(unwritten)
    for (const note of notes) {
      const waiting = incoming.get(note.id)
      incoming.set(note.id, waiting ? winner(waiting, note) : note)
    }
    const local = await io.local()
    // A local revision still out for a push stays until its answer: a refusal must be known first.
    const isWaiting = (id: string) => {
      const mine = local[id]
      return mine !== undefined && inFlight.get(id) === fingerprint(mine)
    }
    const isBehind = notes.some(note => {
      const mine = local[note.id]
      return mine !== undefined && fingerprint(mine) !== fingerprint(note) && winner(mine, note) === mine
    })
    const differ = [...incoming.values()].filter(note => {
      const mine = local[note.id]
      return mine === undefined || fingerprint(mine) !== fingerprint(note)
    })
    const waiting = differ.filter(note => isWaiting(note.id))
    const free = differ.filter(note => !isWaiting(note.id))
    // A folder's file changed from the very revision here, by no other machine's session (which
    // would have named itself in it): someone edited it in another app.
    const isNext = (mine: Note, note: Note) => adapter.isFolder === true && prior.get(note.id) === fingerprint(mine) && note.origin === mine.origin
    const absorbed = free.length > 0 ? await io.absorb(free, isNext) : { failed: [] }
    for (const note of notes) prior.delete(note.id)
    const failed = new Set([...absorbed.failed, ...waiting.map(note => note.id)])
    for (const note of absorbed.kept ?? []) kept.set(note.id, fingerprint(note))
    // A pull and a push can take notes in at once: settle each note against the waiting list as it
    // is now, never against the copy taken above, so neither drops what the other just queued.
    for (const note of incoming.values()) {
      const waiting = unwritten.get(note.id)
      if (failed.has(note.id)) unwritten.set(note.id, waiting ? winner(waiting, note) : note)
      else if (waiting && winner(waiting, note) === note) unwritten.delete(note.id)
    }
    return isBehind
  }

  const retryPush = (io: SyncIO) => {
    if (!after || isRetryScheduled) return
    isRetryScheduled = true
    const mine = ++retryGeneration
    after(backoff(pushFailures++), () => {
      // Called off when the queue emptied meanwhile; a later failure arms its own.
      if (mine !== retryGeneration) return
      isRetryScheduled = false
      push(io).catch(error => io.warn(`push: ${String(error)}`))
    })
  }

  // Says in the shared cache what is about to be sent, so whoever replaces one of these notes before
  // the answer is known keeps its text. Resolves those still as they were once that's said: a
  // session that replaced one just before didn't see it, and one that does so after will.
  const announce = async (io: SyncIO, batch: Note[]) => {
    if (adapter.isFolder) return batch
    for (const note of batch) {
      settled.delete(note.id)
      sent.set(note.id, fingerprint(note))
    }
    // Sent all the same when it can't be saved twice over: a cache nobody can write must not stop
    // sync, and one nobody can read keeps every such text anyway.
    if (!(await save(io))) await save(io)
    const now = await io.current()
    return batch.filter(note => {
      const mine = now[note.id]
      const isSame = mine !== undefined && fingerprint(mine) === fingerprint(note)
      if (!isSame && sent.get(note.id) === fingerprint(note)) sent.delete(note.id)
      return isSame
    })
  }

  // Sends every local note the other side doesn't have, a batch at a time. One push at a time; a
  // call while one runs makes it go round again. A failure retries on its own backoff.
  const push = async (io: SyncIO): Promise<void> => {
    await load(io)
    if (isPushing) {
      isPushAgain = true
      return
    }
    isPushing = true
    try {
      do {
        isPushAgain = false
        // The notes can't be read now (their folder is away): what's waiting goes once they can.
        const local = await io.local().catch(error => {
          retryPush(io)
          throw error
        })
        const dirty = dirtyOf(local)
        // A refusal goes once its revision is no longer the local one waiting to be sent.
        for (const [id, refusal] of refused) {
          if (!dirty.some(note => note.id === id && fingerprint(note) === refusal.fingerprint)) refused.delete(id)
        }
        const sending = dirty.filter(note => refusalOf(note) === undefined)
        // Not while the other side is known to be away: nothing would arrive, yet it would all count
        // as sent without an answer. The pull that finds it back pushes.
        if (isSeeded && sending.length > 0 && (isReachable || adapter.isFolder)) {
          try {
            for (let i = 0; i < sending.length; i += PUSH_BATCH) {
              const asked = epoch
              let batch = sending.slice(i, i + PUSH_BATCH)
              const held = new Map(batch.map(note => [note.id, known.get(note.id)]))
              const out = batch
              for (const note of out) inFlight.set(note.id, fingerprint(note))
              const answer = await (async () => {
                batch = await announce(io, out)
                return batch.length > 0 ? adapter.push(batch) : undefined
              })().finally(() => {
                for (const note of out) if (inFlight.get(note.id) === fingerprint(note)) inFlight.delete(note.id)
              })
              if (answer === undefined) continue
              // Answered by another run than the one pulled from: what it holds says nothing about
              // the current run. Start over with a full pull, which pushes again after.
              if (asked !== epoch || (answer.hub !== undefined && answer.hub !== hub)) {
                restart()
                break
              }
              // Before taking the rest in: a restart meanwhile clears them, and a failing write
              // here doesn't lose them. A pull that brought the hub's copy while this was out
              // already said to try again, so its refusal is dropped.
              const rejected = new Set((answer.rejected ?? []).map(({ id }) => id))
              for (const { id, reason } of answer.rejected ?? []) {
                const note = batch.find(sent => sent.id === id)
                if (note) refused.set(id, { fingerprint: fingerprint(note), hub, held: held.get(id), reason })
              }
              // On disk before anything else: a copy another process takes in, or this one's end,
              // mustn't find the refusal unsaid (#44).
              for (const note of batch) {
                if (rejected.has(note.id)) continue
                settled.set(note.id, fingerprint(note))
                if (sent.get(note.id) === fingerprint(note)) sent.delete(note.id)
              }
              if (rejected.size > 0) await save(io)
              // Taken this time: an old refusal of the note is over.
              for (const note of batch) if (!rejected.has(note.id) && refused.get(note.id)?.fingerprint === fingerprint(note)) refused.delete(note.id)
              await take(io, answer.notes)
            }
            pushProblem = ''
            pushFailures = 0
          } catch (error) {
            pushProblem = problemOf(error)
            retryPush(io)
          }
          await save(io)
        } else if (sending.length === 0) {
          // Nothing left to send (a pull brought the same revisions, or only refused notes are
          // left): an old push error is moot.
          pushProblem = ''
          pushFailures = 0
        }
        await report(io)
      } while (isPushAgain)
    } finally {
      isPushing = false
    }
  }

  // The other side's run changed: the next pull is a full one, and any answer in flight is dropped.
  // A new run may take what the old one refused (a raised cap, a fixed hub): each refusal names its
  // run, so it is asked once.
  const restart = () => {
    cursor = null
    epoch += 1
  }

  // One pull. A full one (each session's first, and after the other side restarted) takes
  // everything there is and rebuilds what's known about it, so a note missing on either side comes
  // back; the rest wait for changes, except while unreachable: then a quick look, so what's queued
  // goes out the moment the other side is back. Rejects when the other side can't be reached.
  const pull = async (io: SyncIO): Promise<void> => {
    await load(io)
    const isFull = cursor === null
    const asked = epoch
    let result: Awaited<ReturnType<SyncAdapter['pull']>>
    try {
      result = await adapter.pull(cursor, isFull || !isReachable ? 0 : WAIT_S)
    } catch (error) {
      isReachable = false
      pullProblem = problemOf(error)
      await report(io).catch(() => undefined)
      throw error
    }
    if (asked !== epoch) return pull(io)
    if (!isFull && result.hub !== undefined && result.hub !== hub) {
      // A restart, a restore, a wiped database: this cursor belongs to another run.
      restart()
      return pull(io)
    }
    const held = known
    // Rebuilt, not emptied: `held` still says what was held before.
    if (isFull) known = new Map()
    hub = result.hub ?? hub
    const isBehind = await take(io, result.notes, held)
    // A push saw the run change while this was being taken in: start over.
    if (asked !== epoch) return pull(io)
    cursor = result.cursor
    const isFirst = !isSeeded
    const wasReachable = isReachable
    isSeeded = true
    isReachable = true
    pullProblem = ''
    await save(io, isFull)
    await report(io)
    if (isFirst || isFull || !wasReachable || isBehind) await push(io)
  }

  // Pulls until `isAlive` says stop, backing off while the other side is unreachable. Each round is
  // scheduled through `schedule`, so a timer that stops (the module reloaded) ends the loop.
  const run = (io: SyncIO, schedule: (ms: number, fn: () => void) => void, isAlive: () => boolean) => {
    after = schedule
    let failures = 0
    const round = () => {
      if (!isAlive()) return
      pull(io).then(
        () => {
          failures = 0
          schedule(0, round)
        },
        () => schedule(backoff(failures++), round),
      )
    }
    round()
  }

  return { push, pull, run, mayLose, ready, status: () => status }
}

export type Sync = ReturnType<typeof createSync>
