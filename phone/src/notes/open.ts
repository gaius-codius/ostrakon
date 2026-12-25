// Opening the notes, also when the file is damaged: it's set aside, never deleted, and what only this
// phone had is read out of it into a new one. The new one is complete before the damaged one moves,
// so being killed, or a full disk, at any step leaves one or the other to open.
import type { Note } from '../../../plugin/types'
import type { Db } from './db'
import { openStore, type Refused, type Store, type StoreOptions } from './store'

// The database's folder, by name, with its -wal and -shm files in it.
export type Files = {
  exists: (name: string) => boolean
  open: (name: string) => Db
  // In one step, with everything in it.
  rename: (from: string, to: string) => void
  remove: (name: string) => void
}

export const MAIN = 'ostrakon'
export const RECOVERED = 'ostrakon-recovered'
const DAMAGED = 'ostrakon-damaged'

// SQLite's own words for SQLITE_CORRUPT and SQLITE_NOTADB. `expo-sqlite` passes on the message only.
const isDamage = (error: unknown) => /malformed|not a database/i.test(error instanceof Error ? error.message : String(error))

const check = (db: Db) => {
  const [row] = db.all<{ quick_check: string }>('PRAGMA quick_check(1)')
  if (row?.quick_check !== 'ok') throw new Error(`database disk image is malformed: ${row?.quick_check}`)
}

type Row = { at: number; doc: string }

// The rows a damaged table still gives up: from the start until one can't be read, then from the end.
const rowsOf = <T extends Row>(db: Db, columns: string, table: 'outbox' | 'refused') => {
  const rows = new Map<number, T>()
  let isWhole = true
  const inOrder = () => [...rows.values()].sort((a, b) => a.at - b.at)
  for (const [compare, order, from] of [
    ['>', 'ASC', -1],
    ['<', 'DESC', Number.MAX_SAFE_INTEGER],
  ] as const) {
    let at: number = from
    try {
      for (;;) {
        const [row] = db.all<T>(`SELECT ${columns} FROM ${table} WHERE rowid ${compare} ? ORDER BY rowid ${order} LIMIT 1`, at)
        if (!row) return { rows: inOrder(), isWhole }
        if (rows.has(row.at)) break
        JSON.parse(row.doc)
        rows.set(row.at, row)
        at = row.at
      }
    } catch {
      isWhole = false
    }
  }
  return { rows: inOrder(), isWhole }
}

const metaOf = (db: Db, key: string) => {
  try {
    return db.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value ?? null
  } catch {
    return null
  }
}

const noteOf = (doc: string | null) => {
  try {
    return doc === null ? null : (JSON.parse(doc) as Note)
  } catch {
    return null
  }
}

const quietly = (work: () => void) => {
  try {
    work()
  } catch {}
}

const salvage = (db: Db | undefined) => {
  if (!db) return { saved: { outbox: [], refused: [], address: null, draft: null }, damage: { kept: 0, isWhole: false } }
  const outbox = rowsOf<Row>(db, 'seq AS at, doc', 'outbox')
  const refused = rowsOf<Row & { reason: string; base: string | null }>(db, 'key AS at, doc, reason, base', 'refused')
  return {
    saved: {
      outbox: outbox.rows.map(row => JSON.parse(row.doc) as Note),
      refused: refused.rows.map(({ doc, reason, base }): Omit<Refused, 'key'> => ({ note: JSON.parse(doc) as Note, reason, base: noteOf(base) })),
      address: metaOf(db, 'address'),
      draft: metaOf(db, 'draft'),
    },
    damage: { kept: outbox.rows.length + refused.rows.length, isWhole: outbox.isWhole && refused.isWhole },
  }
}

// Throws when the notes can't be opened (a full disk, or a database from a newer app). Nothing is
// lost by that, and it can be asked again.
export const openNotes = (files: Files, options: StoreOptions): Store => {
  // Killed between the two renames below.
  if (!files.exists(MAIN) && files.exists(RECOVERED)) files.rename(RECOVERED, MAIN)
  let db: Db | undefined
  try {
    db = files.open(MAIN)
    check(db)
    return openStore(db, options)
  } catch (error) {
    const damaged = db
    if (!isDamage(error)) {
      if (damaged) quietly(damaged.close)
      throw error
    }
    try {
      const { saved, damage } = salvage(damaged)
      // One left from a recovery that didn't finish.
      if (files.exists(RECOVERED)) files.remove(RECOVERED)
      const recovered = openStore(files.open(RECOVERED), options)
      try {
        recovered.takeBack(saved, damage)
      } finally {
        recovered.close()
      }
    } finally {
      if (damaged) quietly(damaged.close)
    }
    files.rename(MAIN, `${DAMAGED}-${(options.now ?? Date.now)()}`)
    files.rename(RECOVERED, MAIN)
    return openStore(files.open(MAIN), options)
  }
}
