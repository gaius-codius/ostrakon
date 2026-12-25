// Opening the notes, also when the file is damaged: it's set aside, never deleted, and what only this
// phone had is read out of it into a new one.
import type { Db } from './db'
import { openStore, type Store, type StoreOptions } from './store'

export type Files = {
  open: () => Db
  // Moves the database, with its -wal and -shm files, out of the way in one step.
  setAside: () => void
}

// `kept`: how many unsent and refused notes came out of a damaged file. `isWhole`: whether that's all of them.
export type Opened = { store: Store; damage: { kept: number; isWhole: boolean } | null }

// SQLite's own words for SQLITE_CORRUPT and SQLITE_NOTADB. `expo-sqlite` passes on the message only.
const isDamage = (error: unknown) => /malformed|not a database/i.test(error instanceof Error ? error.message : String(error))

const check = (db: Db) => {
  const [row] = db.all<{ quick_check: string }>('PRAGMA quick_check(1)')
  if (row?.quick_check !== 'ok') throw new Error(`database disk image is malformed: ${row?.quick_check}`)
}

type Row = { at: number; doc: string; reason: string }

// The rows a damaged table still gives up: from the start until one can't be read, then from the end.
const rowsOf = (db: Db, columns: string, table: 'outbox' | 'refused') => {
  const rows = new Map<number, Row>()
  let isWhole = true
  for (const [compare, order, from] of [
    ['>', 'ASC', -1],
    ['<', 'DESC', Number.MAX_SAFE_INTEGER],
  ] as const) {
    let at: number = from
    try {
      for (;;) {
        const [row] = db.all<Row>(`SELECT ${columns} FROM ${table} WHERE rowid ${compare} ? ORDER BY rowid ${order} LIMIT 1`, at)
        if (!row) return { rows: [...rows.values()].sort((a, b) => a.at - b.at), isWhole }
        if (rows.has(row.at)) break
        JSON.parse(row.doc)
        rows.set(row.at, row)
        at = row.at
      }
    } catch {
      isWhole = false
    }
  }
  return { rows: [...rows.values()].sort((a, b) => a.at - b.at), isWhole }
}

const metaOf = (db: Db, key: string) => {
  try {
    return db.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value ?? null
  } catch {
    return null
  }
}

const quietly = (work: () => void) => {
  try {
    work()
  } catch {}
}

export const openNotes = (files: Files, options: StoreOptions): Opened => {
  let db: Db | undefined
  try {
    db = files.open()
    check(db)
    return { store: openStore(db, options), damage: null }
  } catch (error) {
    const damaged = db
    if (!isDamage(error)) {
      if (damaged) quietly(damaged.close)
      throw error
    }
    const none = { rows: [] as Row[], isWhole: false }
    const outbox = damaged ? rowsOf(damaged, "seq AS at, doc, '' AS reason", 'outbox') : none
    const refused = damaged ? rowsOf(damaged, 'key AS at, doc, reason', 'refused') : none
    const [address, draft] = damaged ? [metaOf(damaged, 'address'), metaOf(damaged, 'draft')] : [null, null]
    if (damaged) quietly(damaged.close)
    files.setAside()
    const store = openStore(files.open(), options)
    store.takeBack({ outbox: outbox.rows.map(row => row.doc), refused: refused.rows, address, draft })
    return { store, damage: { kept: outbox.rows.length + refused.rows.length, isWhole: outbox.isWhole && refused.isWhole } }
  }
}
