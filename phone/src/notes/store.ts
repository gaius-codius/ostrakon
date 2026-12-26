// The notes on the phone (SPEC §9.6): the hub's copies, the changes the hub hasn't taken yet and the
// ones it refused, in one SQLite database. A change is kept only once its transaction has committed,
// and what belongs together (a pull and its cursor, a refusal and the note it's about) is written in
// one. Which of two copies wins is always merge.ts, never SQL.

import type { Note, NoteProject } from '../../../plugin/types'
import { bytesOf, isTooLong } from '../../../plugin/src/cap'
import { compareNotes, isPurgeable, nextStamp, PURGE_AFTER_MS, winner } from '../../../plugin/src/merge'
import { ulid } from '../../../plugin/src/ulid'
import type { Db } from './db'
import { openListeners } from './listeners'

export const CANT_SAVE = "Can't save on this phone (storage full or blocked)"
export const TOO_LONG = 'Too long: a note holds at most 64 KB'
export const GONE = 'This note is no longer there'
export const NEEDS_UPDATE = 'This note was changed by a newer ostrakon. Update the app to change it.'

// Each entry takes the database from its index to the next version. Add to the end; never change one
// that has shipped.
const VERSIONS = [
  `CREATE TABLE notes (id TEXT PRIMARY KEY, doc TEXT NOT NULL, pass INTEGER NOT NULL, newer INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, doc TEXT NOT NULL);
   CREATE TABLE refused (key INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL, reason TEXT NOT NULL, base TEXT);
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
]

// The database couldn't be written: nothing of the change was kept.
export class StorageError extends Error {}
// The database is from a newer release of the app, which this one can't read safely.
export class NewerDatabase extends Error {}

// One unsent change: the note, and the exact text of its row, which says whether the row is still
// the revision that was sent.
export type Unsent = { note: Note; doc: string }
// `base`: what the phone showed for the note once this was refused, which says whether it has changed since.
export type Refused = { key: number; note: Note; reason: string; base: Note | null }
export type Draft = { text: string; project: string | null }
// A note being edited: what's typed, the note as it was when that started, and which refusal it is, if one.
export type Edit = { text: string; note: Note; refused: number | null }
// `isQueued`: a change to it hasn't reached the hub.
export type Shown = { note: Note; isQueued: boolean }
export type Snapshot = { notes: ReadonlyMap<string, Shown>; refused: readonly Refused[]; queued: number }
export type Kept = { ok: true; note: Note } | { ok: false; reason: string }
export type Change = Partial<Pick<Note, 'text' | 'status' | 'sentAt' | 'project' | 'deleted'>>

// What came out of a damaged database (open.ts): how many unsent and refused notes, and whether that's all of them.
export type Damage = { kept: number; isWhole: boolean }

// `run`: the hub's run the cursor belongs to. `pass`: counts the full pulls; `rebuilding` is set while
// one is under way, and `reached` is then the furthest the cursor had been. `seenAt`: when the phone
// last had everything the hub had.
type Meta = 'address' | 'run' | 'cursor' | 'pass' | 'rebuilding' | 'reached' | 'seenAt' | 'draft' | 'edit' | 'app' | 'damage'

// What the hub sent: the notes, and the ids of any this app can't read (from a newer hub).
export type Page = { run: string; notes: readonly Note[]; unread: readonly string[]; cursor: number }
export type Answer = { run: string; notes: readonly Note[]; unread: readonly string[]; rejected: readonly { id: string; reason: string }[] }

export type StoreOptions = {
  // Which phone made a change, in its notes' `origin`.
  origin: string
  // The app's release. A new one pulls everything again: the last may have skipped notes it couldn't read.
  app: string
  random: (n: number) => Uint8Array
  now?: () => number
}

// `seenAt` is written this often at most: it's only ever compared with 60 days.
const SEEN_EVERY_MS = 60 * 60 * 1000

const parse = (doc: string) => JSON.parse(doc) as Note

export const openStore = (db: Db, { origin, app, random, now = Date.now }: StoreOptions) => {
  db.exec('PRAGMA busy_timeout = 3000')
  db.exec('PRAGMA journal_mode = WAL')
  // A commit is on the disk when it returns; on Apple's systems that takes `fullfsync` as well.
  db.exec('PRAGMA synchronous = FULL')
  db.exec('PRAGMA fullfsync = ON')

  let seen: Snapshot | undefined
  const listeners = openListeners()
  // The stored edit was ended, and couldn't be removed: the next transaction takes it along.
  let isEditOver = false

  // Everything in `work` is kept, or none of it.
  const commit = <T>(work: () => T): T => {
    let result: T
    try {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (isEditOver) db.run("DELETE FROM meta WHERE key = 'edit'")
        result = work()
        db.exec('COMMIT')
      } catch (error) {
        // SQLite may have rolled back already (a full disk).
        try {
          db.exec('ROLLBACK')
        } catch {}
        throw error
      }
    } catch (error) {
      throw new StorageError(error instanceof Error ? error.message : String(error))
    }
    isEditOver = false
    seen = undefined
    listeners.tell()
    return result
  }

  const version = db.all<{ user_version: number }>('PRAGMA user_version')[0]?.user_version ?? 0
  if (version > VERSIONS.length) throw new NewerDatabase(`database version ${version}, this app reads up to ${VERSIONS.length}`)
  if (version < VERSIONS.length)
    commit(() => {
      for (const step of VERSIONS.slice(version)) db.exec(step)
      db.exec(`PRAGMA user_version = ${VERSIONS.length}`)
    })

  const get = (key: Meta) => db.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value ?? null
  const set = (key: Meta, value: string | null) =>
    value === null ? db.run('DELETE FROM meta WHERE key = ?', key) : db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, value)

  const hubRow = (id: string) => db.all<{ doc: string; pass: number; newer: number }>('SELECT doc, pass, newer FROM notes WHERE id = ?', id)[0]
  const outboxRow = (id: string) => db.all<{ doc: string }>('SELECT doc FROM outbox WHERE id = ?', id)[0]
  const queue = (note: Note) => db.run('INSERT OR REPLACE INTO outbox (id, doc) VALUES (?, ?)', note.id, JSON.stringify(note))

  // What the phone shows for a note: the unsent copy, or the hub's when that has since won.
  const current = (id: string) => {
    const [mine, theirs] = [outboxRow(id), hubRow(id)]
    if (!mine) return theirs && parse(theirs.doc)
    return theirs ? winner(parse(mine.doc), parse(theirs.doc)) : parse(mine.doc)
  }

  const refuse = (note: Note, reason: string) => {
    const base = current(note.id)
    db.run('INSERT INTO refused (doc, reason, base) VALUES (?, ?, ?)', JSON.stringify(note), reason, base ? JSON.stringify(base) : null)
  }
  const putRefused = ({ key, note, reason, base }: Refused) =>
    db.run('INSERT OR IGNORE INTO refused (key, doc, reason, base) VALUES (?, ?, ?, ?)', key, JSON.stringify(note), reason, base && JSON.stringify(base))
  const refusedRow = (key: number): Refused | null => {
    const row = db.all<{ doc: string; reason: string; base: string | null }>('SELECT doc, reason, base FROM refused WHERE key = ?', key)[0]
    return row ? { key, note: parse(row.doc), reason: row.reason, base: row.base === null ? null : parse(row.base) } : null
  }

  const cursor = () => Number(get('cursor') ?? 0)

  const pass = () => Number(get('pass') ?? 0)
  const seenAt = () => Number(get('seenAt') ?? 0)

  // Pulls everything again, from the start. The copies the phone has stay on screen until that's done
  // (`pulled`), so one that goes offline or is killed halfway still has them.
  const rebuild = () => {
    set('pass', String(pass() + 1))
    set('reached', String(Math.max(cursor(), Number(get('reached') ?? 0))))
    set('cursor', '0')
    set('rebuilding', '1')
  }
  // Another run of the hub (restarted, restored, wiped): the cursor means nothing there.
  const adopt = (run: string) => {
    if (get('run') === run) return
    set('run', run)
    rebuild()
  }

  // Queues a copy the hub turned out not to have, as it is.
  const giveBack = (note: Note) => {
    const mine = outboxRow(note.id)
    if (!mine || compareNotes(note, parse(mine.doc)) > 0) queue(note)
  }

  // The hub's copy of a note. One the phone already had can win only if it's from before this pass:
  // the hub was restored to an earlier state, and gets it back.
  const putHub = (note: Note) => {
    const row = hubRow(note.id)
    const had = row && parse(row.doc)
    const best = had ? winner(had, note) : note
    if (row && row.pass !== pass() && best === had && compareNotes(best, note) > 0) giveBack(best)
    if (isPurgeable(best, now())) db.run('DELETE FROM notes WHERE id = ?', best.id)
    else db.run('INSERT OR REPLACE INTO notes (id, doc, pass) VALUES (?, ?, ?)', best.id, JSON.stringify(best), pass())
  }

  // Longer than the hub keeps deletions (SPEC §6.3), so some may have been missed.
  const wasAway = () => seenAt() !== 0 && now() - seenAt() > PURGE_AFTER_MS

  // Everything has been pulled again. A note the hub didn't send is one it lost, and gets it back; but
  // after a long time away it's one that was deleted, unless the hub is behind where it was: that
  // never happens to one that has only been running.
  const finishRebuild = () => {
    const isLost = !wasAway() || cursor() < Number(get('reached') ?? 0)
    for (const { doc } of db.all<{ doc: string }>('SELECT doc FROM notes WHERE pass <> ?', pass())) {
      const note = parse(doc)
      if (isLost && !note.deleted) giveBack(note)
    }
    db.run('DELETE FROM notes WHERE pass <> ?', pass())
    set('rebuilding', null)
    set('reached', null)
  }

  // A change the person makes: kept, or the reason it wasn't.
  const keep = (work: () => Kept): Kept => {
    try {
      return commit(work)
    } catch (error) {
      if (error instanceof StorageError) return { ok: false, reason: CANT_SAVE }
      throw error
    }
  }
  const stamped = (note: Note, after: string): Note => ({ ...note, updated: nextStamp(now(), after), origin })
  const freshNote = (text: string, project: NoteProject | null): Note => {
    const stamp = nextStamp(now())
    return {
      id: ulid(now(), random),
      status: 'open',
      by: 'phone',
      created: stamp,
      updated: stamp,
      origin,
      project,
      context: {},
      sentAt: null,
      deleted: false,
      text,
      extra: [],
    }
  }

  if (get('app') !== app)
    commit(() => {
      set('app', app)
      if (get('run') !== null) rebuild()
    })

  // Parsed notes by row, so a change to one doesn't parse the rest again.
  let parsed = new Map<string, Note>()
  const snapshot = (): Snapshot => {
    if (seen) return seen
    const used = new Map<string, Note>()
    const read = (doc: string) => {
      const note = parsed.get(doc) ?? parse(doc)
      used.set(doc, note)
      return note
    }
    const notes = new Map<string, Shown>()
    for (const row of db.all<{ doc: string }>('SELECT doc FROM notes')) {
      const note = read(row.doc)
      notes.set(note.id, { note, isQueued: false })
    }
    const waiting = db.all<{ doc: string }>('SELECT doc FROM outbox ORDER BY seq')
    for (const row of waiting) {
      const note = read(row.doc)
      const theirs = notes.get(note.id)?.note
      notes.set(note.id, { note: theirs ? winner(note, theirs) : note, isQueued: true })
    }
    const refused = db
      .all<{ key: number; doc: string; reason: string; base: string | null }>('SELECT key, doc, reason, base FROM refused ORDER BY key')
      .map(({ key, doc, reason, base }) => ({ key, note: read(doc), reason, base: base === null ? null : read(base) }))
    parsed = used
    seen = { notes, refused, queued: waiting.length }
    return seen
  }

  // Notes and changes that are only on this phone.
  const onlyHere = () => db.all<{ n: number }>('SELECT (SELECT count(*) FROM outbox) + (SELECT count(*) FROM refused) AS n')[0]?.n ?? 0

  return {
    snapshot,
    // Calls back after every change. Returns the way to stop.
    subscribe: listeners.add,

    // ---- what the person does ----

    // A new note. The draft it was typed in goes with it, so a kill right after never offers it again.
    write: (text: string, project: NoteProject | null): Kept => {
      const said = text.trim()
      if (said === '') return { ok: false, reason: 'Nothing to save' }
      if (isTooLong(said)) return { ok: false, reason: TOO_LONG }
      return keep(() => {
        const note = freshNote(said, project)
        queue(note)
        set('draft', null)
        return { ok: true, note }
      })
    },

    // `shown`: the note as it was when the person started typing. If its text has changed since, or the
    // note isn't here or is one this app can't read, what they typed becomes a new note, so neither replaces the other. The stored
    // edit goes with it.
    change: (id: string, asked: Change, shown?: Note): Kept => {
      // Saved as it was: not a change to the text.
      const { text: _, ...rest } = asked
      const change: Change = shown && asked.text !== undefined && asked.text.trim() === shown.text.trim() ? rest : asked
      const said = change.text?.trim()
      if (said === '') return { ok: false, reason: 'Nothing to save' }
      return keep(() => {
        const before = current(id)
        const latest = before?.deleted ? undefined : before
        const theirs = hubRow(id)
        if (said !== undefined && shown && (!latest || theirs?.newer || (latest.text !== shown.text && latest.text !== said))) {
          if (isTooLong(said)) return { ok: false, reason: TOO_LONG }
          const own = freshNote(said, change.project === undefined ? (latest ?? shown).project : change.project)
          queue(own)
          set('edit', null)
          return { ok: true, note: own }
        }
        if (!latest) return { ok: false, reason: GONE }
        // Measured against the hub's copy, as the hub will.
        if (said !== undefined && isTooLong(said, theirs && parse(theirs.doc).text)) return { ok: false, reason: TOO_LONG }
        if (theirs?.newer) return { ok: false, reason: NEEDS_UPDATE }
        const note = stamped({ ...latest, ...change, text: said ?? latest.text }, latest.updated)
        queue(note)
        if (shown) set('edit', null)
        return { ok: true, note }
      })
    },

    // Sends a refused note again, with `text` when it was edited. If the note's text has changed since,
    // the refused text becomes a new note, so neither replaces the other. `shown`: the note that was
    // edited, for when its refusal didn't come out of a damaged database.
    retry: (key: number, text?: string, shown?: Note): Kept =>
      keep(() => {
        const item = refusedRow(key)
        if (shown && text !== undefined && (!item || compareNotes(item.note, shown) !== 0 || item.note.id !== shown.id)) {
          const own = freshNote(text.trim(), shown.project)
          if (own.text === '') return { ok: false, reason: 'Nothing to save' }
          if (isTooLong(own.text)) return { ok: false, reason: TOO_LONG }
          queue(own)
          set('edit', null)
          return { ok: true, note: own }
        }
        if (!item) return { ok: false, reason: GONE }
        const { note, base } = item
        const said = text === undefined ? note.text : text.trim()
        if (said === '') return { ok: false, reason: 'Nothing to save' }
        const theirs = hubRow(note.id)
        if (isTooLong(said, theirs && parse(theirs.doc).text)) return { ok: false, reason: TOO_LONG }
        // Compared with what was there, not by time: the phone's clock may have been set back.
        const latest = current(note.id)
        // Without a copy here, the hub may still have one: after a damaged database, or before a pull.
        const isSame = latest && base !== null && !theirs?.newer && compareNotes(latest, base) === 0
        const isTextSame = latest && !latest.deleted && !theirs?.newer && (latest.text === base?.text || latest.text === said)
        const again = isSame
          ? stamped({ ...note, text: said }, latest && compareNotes(latest, note) > 0 ? latest.updated : note.updated)
          : isTextSame
            ? stamped({ ...latest, text: said }, compareNotes(latest, note) > 0 ? latest.updated : note.updated)
            : freshNote(said, note.project)
        queue(again)
        db.run('DELETE FROM refused WHERE key = ?', key)
        if (text !== undefined) set('edit', null)
        return { ok: true, note: again }
      }),

    // Drops the only copy of a refused note. `restore` with what it returns brings it back.
    discard: (key: number): Refused | null => {
      const item = refusedRow(key)
      if (!item) return null
      try {
        commit(() => db.run('DELETE FROM refused WHERE key = ?', key))
      } catch {
        return null
      }
      return item
    },
    restore: (item: Refused) => {
      try {
        commit(() => putRefused(item))
        return true
      } catch {
        return false
      }
    },

    // What's typed and not saved. False when it couldn't be kept.
    draft: (): Draft | null => {
      const value = get('draft')
      return value === null ? null : (JSON.parse(value) as Draft)
    },
    setDraft: (draft: Draft | null) => {
      try {
        set('draft', draft === null || draft.text === '' ? null : JSON.stringify(draft))
        return true
      } catch {
        return false
      }
    },

    // The edit that was open and not saved, for when the app was killed. False when it couldn't be kept.
    edit: (): Edit | null => {
      const value = isEditOver ? null : get('edit')
      return value === null ? null : (JSON.parse(value) as Edit)
    },
    setEdit: (edit: Edit | null) => {
      try {
        set('edit', edit && JSON.stringify(edit))
        isEditOver = false
        return true
      } catch {
        isEditOver ||= edit === null
        return false
      }
    },

    // ---- what the hub says ----

    cursor,
    // Everything is being pulled again after the hub changed runs.
    isRebuilding: () => get('rebuilding') === '1',
    // Whether everything the hub has arrived, at least once since the last hub or run.
    hasAll: () => get('seenAt') !== null && get('rebuilding') === null,

    // The unsent changes, oldest first: at most `count`, and about `bytes` of text, but always one.
    unsent: (count: number, bytes: number): Unsent[] => {
      const out: Unsent[] = []
      let size = 0
      for (const { doc } of db.all<{ doc: string }>('SELECT doc FROM outbox ORDER BY seq LIMIT ?', count)) {
        size += bytesOf(doc)
        if (out.length > 0 && size > bytes) break
        out.push({ note: parse(doc), doc })
      }
      return out
    },

    // The hub's answer to a push of `sent`. A change leaves the outbox only when the answer names it,
    // and only if it's still the revision that was sent. Resolves how many of `sent` were answered.
    settle: (sent: readonly Unsent[], answer: Answer) =>
      commit(() => {
        adopt(answer.run)
        const taken = new Map(answer.notes.map(note => [note.id, note]))
        const reasons = new Map(answer.rejected.map(({ id, reason }) => [id, reason]))
        let answered = 0
        for (const { note, doc } of sent) {
          const reason = reasons.get(note.id)
          const theirs = taken.get(note.id)
          if (reason === undefined && !answer.unread.includes(note.id)) {
            // Merged, the hub's copy is this one or one that beats it. Anything else isn't an answer.
            if (!theirs || compareNotes(theirs, note) < 0) continue
            putHub(theirs)
            // It moved the hub's cursor on by one, which says nothing about where the hub was.
            if (get('rebuilding') !== null && compareNotes(theirs, note) === 0) set('reached', String(Number(get('reached') ?? 0) + 1))
          }
          // The hub has merged it into a copy this app can't read. What was sent is the nearest to it, and
          // isn't changed here again: that would replace what can't be seen.
          if (answer.unread.includes(note.id) && reason === undefined) {
            const held = hubRow(note.id)
            const nearest = held && compareNotes(parse(held.doc), note) > 0 ? held.doc : doc
            db.run('INSERT OR REPLACE INTO notes (id, doc, pass, newer) VALUES (?, ?, ?, 1)', note.id, nearest, pass())
          }
          const isStill = db.run('DELETE FROM outbox WHERE id = ? AND doc = ?', note.id, doc) > 0
          if (reason !== undefined && isStill) refuse(note, reason)
          answered += 1
        }
        return answered
      }),
    // The hub turned down a push of this one note outright.
    refuse: ({ note, doc }: Unsent, reason: string) =>
      commit(() => {
        if (db.run('DELETE FROM outbox WHERE id = ? AND doc = ?', note.id, doc) > 0) refuse(note, reason)
      }),

    // Moves a change to the back of the outbox, so one that never gets through doesn't hold up the rest.
    stepAside: ({ note, doc }: Unsent) =>
      commit(() => {
        if (outboxRow(note.id)?.doc === doc) queue(note)
      }),

    // Called before the first pull after a while: past the time the hub keeps deletions, the changes
    // since the cursor no longer say what was deleted.
    catchUp: () => {
      if (get('run') !== null && get('rebuilding') === null && wasAway()) commit(rebuild)
    },

    // A page of changes after `since`, with the cursor it leads to. False when it was asked for with
    // a cursor that no longer stands, and none of it was taken: ask again from `cursor()`.
    pulled: (since: number, page: Page) => {
      const isRebuilding = get('rebuilding') === '1'
      const isEnd = page.cursor === since
      // The usual quiet answer changes nothing, so nothing is written or drawn.
      if (get('run') === page.run && cursor() === since && isEnd && !isRebuilding && page.notes.length === 0) {
        // Either way round: the clock may have been ahead, and set back.
        if (Math.abs(now() - seenAt()) > SEEN_EVERY_MS) {
          try {
            set('seenAt', String(now()))
          } catch {}
        }
        return true
      }
      return commit(() => {
        adopt(page.run)
        if (cursor() !== since) return false
        for (const note of page.notes) putHub(note)
        for (const id of page.unread) db.run('UPDATE notes SET pass = ?, newer = 1 WHERE id = ?', pass(), id)
        set('cursor', String(page.cursor))
        // Nothing further, so the phone has everything.
        if (isEnd) {
          if (get('rebuilding') === '1') finishRebuild()
          set('seenAt', String(now()))
        }
        return true
      })
    },

    // ---- which hub ----

    address: () => get('address'),
    onlyHere,

    // Moves to the hub at `address`, or to none. Leaving a hub drops its notes, and with
    // `isDiscarding` the changes it never took; without it, a phone holding any stays where it is and
    // the answer is how many. Notes written before the first hub go to it.
    moveTo: (address: string | null, isDiscarding = false) => {
      const from = get('address')
      if (from === address) return 0
      const count = onlyHere()
      if (from !== null && count > 0 && !isDiscarding) return count
      commit(() => {
        if (from !== null) {
          for (const table of ['notes', 'outbox', 'refused']) db.run(`DELETE FROM ${table}`)
          // It's of one of those notes, and saved it would go to the next hub as a new one.
          set('edit', null)
        }
        for (const key of ['run', 'cursor', 'pass', 'rebuilding', 'reached', 'seenAt'] as const) set(key, null)
        set('address', address)
      })
      return 0
    },

    // Puts back what was read from a damaged database (open.ts).
    takeBack: (saved: { outbox: Note[]; refused: Refused[]; address: string | null; draft: string | null; edit: string | null }, damage: Damage) =>
      commit(() => {
        for (const note of saved.outbox) queue(note)
        // With their keys, which the edit may name.
        for (const item of saved.refused) putRefused(item)
        set('damage', JSON.stringify(damage))
        set('address', saved.address)
        set('draft', saved.draft)
        set('edit', saved.edit)
      }),

    // Kept until the person has been told, however often the app is opened before that.
    damage: () => {
      const value = get('damage')
      return value === null ? null : (JSON.parse(value) as Damage)
    },
    forgetDamage: () => commit(() => set('damage', null)),

    close: db.close,
  }
}

export type Store = ReturnType<typeof openStore>
