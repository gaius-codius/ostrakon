// A session's sync (SPEC §7): the hub's and the mirror's syncs over one notes store, the push a
// second after each local change, refusals checked across both before a note is taken in, and the
// machine's shared sync cache. Engine-free: the mod runs it through `$` (plugin/hooks/register.tsx),
// and a process outside Claude Code can run it through its own calls (#210, #44).

import type { Note, NoteProblem, SyncState } from '../../types'
import { createMirrorStore } from '../mirror'
import { FolderAway, cacheDirOf } from '../store'
import type { Store, StoreIO } from '../store'
import { SyncRefused, createSync, hashOf } from './core'
import type { Sync, SyncAdapter, SyncIO } from './core'
import { ARCHIVE_FOLDER, folderAdapter } from './folder'
import type { MirrorIO } from './folder'
import { hubAdapter } from './hub'
import type { Fetch } from './hub'

// How soon after a local change it goes out (SPEC §7.1).
export const PUSH_DEBOUNCE_MS = 1000

export type SyncName = 'hub' | 'mirror'

export type SyncOptions = { hubUrl: string; hubToken: string; mirrorDir: string }

// What the coordinator needs from whoever runs it.
export type SyncHost = {
  // The store's view of the machine, built per call (the mod's holds `$`).
  storeIO: () => Promise<StoreIO>
  // The merged notes the store last published.
  local: () => Promise<Record<string, Note>>
  fetch: Fetch
  // `realpath -m` of a path, or undefined when it can't say.
  realpath: (path: string) => Promise<string | undefined>
  // Runs a short command.
  run: (argv: string[]) => Promise<{ exitCode: number; stdout: string }>
  // Runs `fn` after `ms`; a timer that stops (the module reloaded) ends the loops.
  after: (ms: number, fn: () => void) => void
  // Each sync's status (the mod's footer).
  setState: (name: SyncName, fn: (state: SyncState) => SyncState) => Promise<void>
  // A pull or a push just ended: with the error, when it failed.
  done?: (name: SyncName, error?: unknown) => void
  // A refusal worth a line in the load report; being offline isn't one.
  report: (where: SyncName, message: string) => void
  // Something went wrong that nothing could act on.
  warn: (where: string, error: unknown) => void
}

// A path with ~ expanded, symlinks and `.`/`..` resolved (realpath -m: parts that don't exist yet
// are fine); as written, less a trailing slash, where realpath can't say. Every process names a
// mirror's locks and memory by it, so they must all resolve it this way.
export const resolvePath = async (path: string, home: string | undefined, realpath: (path: string) => Promise<string | undefined>) => {
  const root = (home ?? '').replace(/\/+$/, '')
  const expanded = path.replace(/^~(?=\/|$)/, root).replace(/(?<=.)\/+$/, '')
  const real = (await realpath(expanded).catch(() => undefined))?.trim()
  return real?.startsWith('/') ? real : expanded
}

// A short name for a hub or mirror (kept as it was in P4, so the hub's cache file keeps its name).
const tagOf = (text: string) => {
  let tag = 0
  for (const char of text) tag = (Math.imul(tag, 31) + char.charCodeAt(0)) >>> 0
  return tag.toString(36)
}

type Syncing = { name: SyncName; target: string; sync: Sync }
type MirrorView = { notes: Record<string, Note>; problems: NoteProblem[] }

export const createSyncCoordinator = (store: () => Store, options: () => SyncOptions, host: SyncHost) => {
  let syncs: Syncing[] = []
  let isRunning = false
  // True once start has added every sync it will run (the mirror's after a wait).
  let isSet = false
  let isPushScheduled = false
  // The mirror's stores: its folder's live notes and its Archive folder's archived ones (files in
  // the folders themselves, locks apart from the notes folder's), and what each last published.
  const mirror = { live: createMirrorStore(), archive: createMirrorStore() }
  const views: { live: MirrorView; archive: MirrorView } = { live: { notes: {}, problems: [] }, archive: { notes: {}, problems: [] } }

  const cacheEnv = (io: StoreIO) => ({ home: io.env.home, cache: io.env.cache })

  // Machine-local, per hub or mirror folder: which revisions it holds (src/sync/core.ts). Every
  // session on the machine shares it.
  const cachePath = (io: StoreIO, syncing: Syncing) => `${cacheDirOf(cacheEnv(io))}/sync-${syncing.name}-${tagOf(syncing.target)}.json`

  // The notes as last published. Not while the notes folder is away: a view with nothing in it (a
  // process started meanwhile) would read as every note gone, and drop what the cache holds of them.
  const local = async () => {
    if (store().isAway()) throw new FolderAway('the notes folder is away')
    return host.local()
  }

  // An adapter that waits while the notes folder is away, says so in its status, and tells the host
  // how each call ended.
  const whileHere = (name: SyncName, adapter: SyncAdapter): SyncAdapter => {
    const check = async () => {
      const [notes, io] = [store(), await host.storeIO()]
      // Back again: read before anything is judged by what the view holds.
      await (notes.isAway() ? notes.scan(io) : notes.checkHere(io)).catch(error => {
        throw error instanceof FolderAway ? new SyncRefused(error.message.slice(0, 80)) : error
      })
    }
    const said = async <T>(work: () => Promise<T>) => {
      try {
        await check()
        const result = await work()
        host.done?.(name)
        return result
      } catch (error) {
        host.done?.(name, error)
        throw error
      }
    }
    return {
      name: adapter.name,
      ...(adapter.isFolder ? { isFolder: true } : {}),
      pull: (cursor, waitS) => said(() => adapter.pull(cursor, waitS)),
      push: notes => said(() => adapter.push(notes)),
    }
  }

  const syncIO = (syncing: Syncing): SyncIO => ({
    local,
    current: async () => {
      await store().scan(await host.storeIO())
      return local()
    },
    // A local revision the hub may not hold is kept as a new note when a newer copy replaces it,
    // whichever sync brought that copy, and whichever session sent it (#190, #214).
    absorb: async (incoming, isNext) => {
      await Promise.all(syncs.map(other => other.sync.ready(syncIO(other), incoming)))
      return store().absorb(await host.storeIO(), incoming, async (local, note) => {
        if (await isNext(local, note)) return false
        for (const other of syncs) if (await other.sync.mayLose(syncIO(other), local)) return true
        return false
      })
    },
    free: async ids => store().free(await host.storeIO(), ids),
    now: async () => (await host.storeIO()).now(),
    sleep: async ms => (await host.storeIO()).sleep(ms),
    load: async () => {
      const io = await host.storeIO()
      const path = cachePath(io, syncing)
      return (await io.exists(path)) ? await io.read(path) : undefined
    },
    save: async (text, isHeld) => {
      const io = await host.storeIO()
      const path = cachePath(io, syncing)
      await io.mkdirs(path.replace(/\/[^/]+$/, ''))
      const tmp = `${path}.${Math.random().toString(36).slice(2)}.tmp`
      await io.write(tmp, text)
      if (!(await isHeld())) {
        await io.remove(tmp).catch(() => undefined)
        throw new Error('another session took over the cache meanwhile; saving it next round')
      }
      const moved = await io.move(tmp, path)
      if (moved.exitCode !== 0) {
        await io.remove(tmp).catch(() => undefined)
        throw new Error(`couldn't save ${path}: ${moved.stderr.trim()}`)
      }
    },
    // Under a lock named after the cache file, in the machine's lock folder (#206).
    exclusive: async work => {
      const io = await host.storeIO()
      return store().exclusive(io, `cache-${hashOf(cachePath(io, syncing))}`, work, 'another session kept the sync cache busy; saving it next round')
    },
    status: async status => {
      // A refusal (a wrong token, a note the hub won't take) goes in the load report too; being
      // offline is ordinary (a laptop away from home), so it stays in the footer only.
      if (status.problem !== '' && status.problem !== 'offline') host.report(syncing.name, status.problem)
      // The status as it stands when the write lands: a write that waited never puts back an older one.
      await host.setState(syncing.name, () => ({ isOn: true, ...syncing.sync.status() }))
    },
    warn: text => host.warn('sync', text),
  })

  const mirrorIO = async (which: 'live' | 'archive'): Promise<MirrorIO> => {
    const io = await host.storeIO()
    return {
      ...io,
      // OSTRAKON_DIR names the notes folder, never the mirror.
      env: cacheEnv(io),
      warn: text => host.warn('sync', text),
      shown: async () => views[which],
      publish: async (merged, broken) => {
        views[which] = { notes: merged, problems: broken }
      },
      view: () => views[which].notes,
      problems: () => views[which].problems,
    }
  }

  // A local change goes out a second after it lands; changes within that second go together.
  const schedulePush = () => {
    if (syncs.length === 0 || isPushScheduled) return
    isPushScheduled = true
    host.after(PUSH_DEBOUNCE_MS, () => {
      isPushScheduled = false
      for (const syncing of syncs) syncing.sync.push(syncIO(syncing)).catch(error => host.warn('sync', error))
    })
  }

  // Starts the hub's and the mirror's pull loops, once.
  const start = async () => {
    if (isRunning) return
    isRunning = true
    syncs = []
    const { hubUrl, hubToken, mirrorDir } = options()
    if (hubUrl !== '') syncs.push({ name: 'hub', target: hubUrl, sync: createSync(whileHere('hub', hubAdapter(host.fetch, hubUrl, hubToken))) })
    if (mirrorDir !== '') {
      const home = (await host.storeIO()).env.home
      // One name per folder however it's spelled (symlinks, `..`): its locks and memory go by it.
      const find = () => resolvePath(mirrorDir, home, host.realpath)
      const open = (dir: string) => {
        const live = createMirrorStore(dir, 'mirror folder')
        mirror.live = live
        mirror.archive = createMirrorStore(`${dir}/${ARCHIVE_FOLDER}`, undefined, io => live.stillHere(io))
        for (const which of ['live', 'archive'] as const) views[which] = { notes: {}, problems: [] }
        return folderAdapter(
          mirror.live,
          mirror.archive,
          () => mirrorIO('live'),
          () => mirrorIO('archive'),
          async () => `${store().root(await host.storeIO())}/notes`,
          async id => (await local())[id],
          host.run,
        )
      }
      let dir = await find()
      let folder = open(dir)
      let isRefused = false
      // Refused, the path may be a link since put right: it's followed again, and another folder is
      // started on afresh (its run differs, so the core pulls it whole).
      const followed = async <T>(work: () => Promise<T>) => {
        const now = isRefused ? await find() : dir
        if (now !== dir) {
          dir = now
          folder = open(dir)
        }
        try {
          const result = await work()
          isRefused = false
          return result
        } catch (error) {
          isRefused = error instanceof SyncRefused
          throw error
        }
      }
      const adapter: SyncAdapter = {
        name: folder.name,
        isFolder: true,
        pull: (cursor, waitS) => followed(() => folder.pull(cursor, waitS)),
        push: notes => followed(() => folder.push(notes)),
      }
      syncs.push({ name: 'mirror', target: mirrorDir, sync: createSync(whileHere('mirror', adapter)) })
    }
    for (const syncing of syncs) {
      void host.setState(syncing.name, state => ({ ...state, isOn: true }))
      syncing.sync.run(syncIO(syncing), host.after, () => true)
    }
    isSet = true
  }

  return {
    start,
    schedulePush,
    // Every sync it will run has started, and each has reached its other side.
    isEveryOnline: () => isSet && syncs.every(syncing => syncing.sync.status().isOnline),
    // Says each sync's status again: each publishes only when it changes.
    restate: () => {
      for (const syncing of syncs) void host.setState(syncing.name, () => ({ isOn: true, ...syncing.sync.status() }))
    },
  }
}

export type SyncCoordinator = ReturnType<typeof createSyncCoordinator>
