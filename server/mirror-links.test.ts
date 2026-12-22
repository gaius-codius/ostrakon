// The mirror's folders on a real disk: links between them are found, and nothing is touched (#214).
import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SyncState } from '../plugin/types'
import { createStore } from '../plugin/src/store'
import { createSyncCoordinator } from '../plugin/src/sync/coordinator'
import { createIO, run } from './sync'

const undo: (() => void)[] = []
afterAll(() => {
  for (const step of undo.reverse()) step()
})

const filesIn = (dir: string) =>
  readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => `${name}\n${readFileSync(join(dir, name), 'utf8')}`)

const until = async (what: string, isSo: () => boolean) => {
  const end = Date.now() + 15_000
  while (!isSo()) {
    if (Date.now() > end) throw new Error(`never: ${what}`)
    await Bun.sleep(50)
  }
}

// A session with a mirror; `lay` makes the links once the folders are there. `sh` answers the check;
// `realpath` by default as where it has no -m: the paths stay as written.
const start = async (
  lay: (paths: { notes: string; vault: string; root: string }) => string,
  sh = run,
  realpath: (path: string) => Promise<string | undefined> = async () => undefined,
) => {
  const root = mkdtempSync(join(tmpdir(), 'links-test-'))
  undo.push(() => rmSync(root, { recursive: true, force: true }))
  const [notes, vault] = [join(root, 'data/notes'), join(root, 'vault')]
  mkdirSync(notes, { recursive: true })
  mkdirSync(vault)
  let isOver = false
  undo.push(() => {
    isOver = true
  })
  const store = createStore()
  const io = createIO(
    { dir: join(root, 'data'), home: root, cache: join(root, 'cache') },
    () => {},
    () => {},
  )
  await store.loadAll(io)
  for (const text of ['one', 'two', 'three']) await store.create(io, { text, by: 'you', project: null })
  await store.create(io, { text: 'old', by: 'you', project: null, status: 'archived' })
  const mirrorDir = lay({ notes, vault, root })
  let state: SyncState = { isOn: false, isOnline: false, queued: 0, problem: '' }
  const sync = createSyncCoordinator(
    () => store,
    () => ({ hubUrl: '', hubToken: '', mirrorDir }),
    {
      storeIO: async () => io,
      local: async () => io.view.notes,
      fetch: async () => Promise.reject(new Error('no hub')),
      realpath,
      run: sh,
      after: (ms, fn) => void setTimeout(() => !isOver && fn(), ms),
      setState: async (_name, fn) => {
        state = fn(state)
      },
      report: () => {},
      warn: () => {},
    },
  )
  const before = filesIn(notes)
  await sync.start()
  return { notes, vault, before, state: () => state }
}

test.concurrent.each([
  [
    'the mirror is a link to the notes folder',
    'mirror folder is the notes folder',
    ({ notes, root }: { notes: string; root: string }) => {
      symlinkSync(notes, join(root, 'link'))
      return join(root, 'link')
    },
  ],
  [
    "the mirror's Archive is a link to the notes folder",
    "mirror's Archive folder is the notes folder",
    ({ notes, vault }: { notes: string; vault: string }) => {
      symlinkSync(notes, join(vault, 'Archive'))
      return vault
    },
  ],
  [
    "the mirror's Archive is a link to the mirror",
    "mirror's Archive folder is the mirror folder itself",
    ({ vault }: { vault: string }) => {
      symlinkSync(vault, join(vault, 'Archive'))
      return vault
    },
  ],
] as const)('%s: refused, and no file is touched', async (_name, problem, lay) => {
  const s = await start(lay as Parameters<typeof start>[0])
  await until('the reason is said', () => s.state().problem !== '')
  expect(s.state().problem).toBe(problem)
  await Bun.sleep(1500)
  expect(filesIn(s.notes)).toEqual(s.before)
  expect(filesIn(s.vault)).toEqual([])
})

test.concurrent('a link made while the sync runs is found on the next look, and it carries on once the link is gone', async () => {
  const s = await start(({ vault }) => vault)
  const archive = join(s.vault, 'Archive')
  // The archived note goes last: until it's there, the folder may not be either.
  await until('it is in step', () => filesIn(s.vault).length === 3 && existsSync(archive) && filesIn(archive).length === 1 && s.state().isOnline)
  rmSync(archive, { recursive: true })
  symlinkSync(s.notes, archive)
  await until('the reason is said', () => s.state().problem !== '')
  expect(s.state().problem).toBe("mirror's Archive folder is the notes folder")
  expect(filesIn(s.notes)).toEqual(s.before)
  rmSync(archive)
  await until('it carries on', () => s.state().isOnline)
  expect(filesIn(s.notes)).toEqual(s.before)
}, 40_000)

test.concurrent('an Archive that links to some other folder is used', async () => {
  const s = await start(({ vault, root }) => {
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(vault, 'Archive'))
    return vault
  })
  await until('it is in step', () => filesIn(join(s.vault, 'Archive')).length === 1 && filesIn(s.vault).length === 3)
  expect(s.state().problem).toBe('')
})

test.concurrent("folders that can't be checked are left alone", async () => {
  const s = await start(
    ({ vault }) => vault,
    async () => ({ exitCode: 127, stdout: '', stderr: '' }),
  )
  await until('the reason is said', () => s.state().problem !== '')
  expect(s.state().problem).toBe("couldn't check the mirror folder isn't the notes folder")
  expect(filesIn(s.vault)).toEqual([])
})

test.concurrent.each([
  ['leads nowhere', ({ vault, root }: { vault: string; root: string }) => symlinkSync(join(root, 'nothing'), join(vault, 'Archive'))],
  [
    "can't be entered",
    ({ vault }: { vault: string }) => {
      mkdirSync(join(vault, 'Archive'))
      chmodSync(join(vault, 'Archive'), 0)
      undo.push(() => chmodSync(join(vault, 'Archive'), 0o755))
    },
  ],
] as const)('an Archive that %s is no known folder: nothing is touched', async (_name, spoil) => {
  const s = await start(paths => {
    spoil(paths)
    return paths.vault
  })
  await until('the reason is said', () => s.state().problem !== '')
  expect(s.state().problem).toBe("couldn't check the mirror folder isn't the notes folder")
  expect(filesIn(s.vault)).toEqual([])
  expect(filesIn(s.notes)).toEqual(s.before)
})

test.concurrent('a mirror path linked to the notes folder, then to another, carries on there without a restart', async () => {
  const s = await start(
    ({ notes, root }) => {
      symlinkSync(notes, join(root, 'link'))
      return join(root, 'link')
    },
    run,
    async path => (await run(['realpath', '-m', '--', path])).stdout.trim(),
  )
  await until('the reason is said', () => s.state().problem !== '')
  const link = join(s.vault, '../link')
  rmSync(link)
  symlinkSync(s.vault, link)
  await until('it is in step', () => filesIn(s.vault).length === 3 && s.state().isOnline)
  expect(filesIn(s.notes)).toEqual(s.before)
}, 40_000)
