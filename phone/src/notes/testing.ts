// What the tests stand in for the phone with: a database in Bun, and the hub's own code.
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Note } from '../../../plugin/types'
import { type Hub, handler, openHub } from '../../../server/hub'
import type { Db } from './db'
import type { Fetch } from './hub'
import { type Files, MAIN } from './open'
import { openStore, type StoreOptions } from './store'

export const TOKEN = 'made-up-token'
export const ADDRESS = 'https://hub.example'
export const NOW = Date.parse('2026-12-01T10:00:00.000Z')
export const DAY = 24 * 60 * 60 * 1000

export const tempDir = () => mkdtempSync(join(tmpdir(), 'ostrakon-phone-'))

export const bunDb = (path: string): Db => {
  const db = new Database(path, { create: true })
  return {
    exec: sql => {
      db.run(sql)
    },
    run: (sql, ...values) => db.query(sql).run(...values).changes,
    all: <Row>(sql: string, ...values: (string | number | null)[]) => db.query(sql).all(...values) as Row[],
    close: () => db.close(),
  }
}

export const filesIn = (dir: string): Files & { path: string } => ({
  path: join(dir, MAIN, 'notes.db'),
  exists: name => existsSync(join(dir, name)),
  open: name => {
    mkdirSync(join(dir, name), { recursive: true })
    return bunDb(join(dir, name, 'notes.db'))
  },
  rename: (from, to) => renameSync(join(dir, from), join(dir, to)),
  remove: name => rmSync(join(dir, name), { recursive: true }),
})

export const options = (more: Partial<StoreOptions> = {}): StoreOptions => ({
  origin: 'iphone',
  app: '0.1.0',
  random: n => crypto.getRandomValues(new Uint8Array(n)),
  ...more,
})

// A clock the test moves.
export const clock = (at = NOW) => {
  let now = at
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms
    },
  }
}

export const memoryStore = (more: Partial<StoreOptions> = {}) => openStore(bunDb(':memory:'), options(more))

let made = 0
export const noteOf = (more: Partial<Note> = {}): Note => {
  made += 1
  const stamp = new Date(NOW + made).toISOString()
  return {
    id: `01TEST${String(made).padStart(20, '0')}`,
    status: 'open',
    by: 'you',
    created: stamp,
    updated: stamp,
    origin: 'laptop',
    project: null,
    context: {},
    sentAt: null,
    deleted: false,
    text: `note ${made}`,
    extra: [],
    ...more,
  }
}

type Meddle = (request: Request, answer: () => Promise<Response>) => Promise<Response>

// A hub the phone can reach. `meddle` stands in for the network, and can fail, delay or change an answer.
export const testHub = (now?: () => number) => {
  let hub: Hub = openHub(tempDir(), { now, origin: 'hub' })
  let answer = handler(hub, { token: TOKEN })
  let meddle: Meddle = (_, get) => get()
  const asked: { method: string; path: string; notes: number }[] = []
  const fetch: Fetch = async (url, { signal, headers, method, body }) => {
    const request = new Request(url, { method, headers, body })
    const { pathname, search } = new URL(url)
    asked.push({ method: request.method, path: pathname + search, notes: body ? ((JSON.parse(body) as { notes?: unknown[] }).notes?.length ?? 0) : 0 })
    const gone = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Error('aborted'))
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    })
    return Promise.race([meddle(request, () => answer(request)), gone])
  }
  return {
    fetch,
    asked,
    hub: () => hub,
    // Another run: with its own data, or (as after a wipe or a restore) with only `notes`.
    restart: (notes: Note[]) => {
      hub = openHub(tempDir(), { now, origin: 'hub' })
      hub.push(notes)
      answer = handler(hub, { token: TOKEN })
    },
    meddle: (next: Meddle | null) => {
      meddle = next ?? ((_, get) => get())
    },
  }
}

export const until = async (isSo: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!isSo()) {
    if (Date.now() > end) throw new Error(`still not so after ${ms} ms: ${isSo}`)
    await Bun.sleep(2)
  }
}
