// The store's locks between real processes in two process namespaces, as between a session in a
// container and one outside it (SPEC §6.2, #216). Skipped where a new namespace can't be made.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createStore } from '../plugin/src/store'
import { createIO } from './sync'

const APART = ['unshare', '--user', '--map-current-user', '--pid', '--fork', '--kill-child', '--mount-proc']
// Never skipped in CI: ci.yml lets the runner make one.
const canPart =
  process.env.CI !== undefined || (process.platform === 'linux' && Bun.which('unshare') !== null && Bun.spawnSync([...APART, 'true']).exitCode === 0)
const LIMIT = 30_000

const homes: string[] = []
afterAll(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true })
})

// Takes the lock in a namespace of its own, says how that went, and holds it until its stdin ends.
const apart = (home: string) => {
  const script = `
    import { createStore } from ${JSON.stringify(join(import.meta.dir, '../plugin/src/store.ts'))}
    import { createIO } from ${JSON.stringify(join(import.meta.dir, 'sync.ts'))}
    const io = createIO({ home: ${JSON.stringify(home)} }, text => console.log('warned', text), () => {})
    await createStore().exclusive(io, 'shared', async () => {
      console.log('held')
      await Bun.stdin.text()
    }, 'busy').catch(error => console.log(error.message))
    console.log('done')`
  const child = Bun.spawn([...APART, process.execPath, '-e', script], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
  const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let said = ''
  const until = async (text: string) => {
    while (!said.includes(text)) {
      const { value, done } = await lines.read()
      if (done) throw new Error(`ended after: ${said}`)
      said += value
    }
    return said
  }
  // Lets go of the lock if it has it, and waits for the end.
  const end = async () => {
    await child.stdin.end()
    await child.exited
  }
  return { until, end }
}

const machine = () => {
  const home = mkdtempSync(join(tmpdir(), 'locks-test-'))
  homes.push(home)
  const warnings: string[] = []
  const io = createIO(
    { home },
    text => void warnings.push(text),
    () => {},
  )
  return { home, io, warnings, owner: join(home, '.cache/ostrakon/locks/shared/owner') }
}

describe.skipIf(!canPart)('a lock held across process namespaces', () => {
  test.concurrent(
    'one held outside is never taken from inside',
    async () => {
      const { home, io, warnings, owner } = machine()
      await createStore().exclusive(
        io,
        'shared',
        async () => {
          const before = readFileSync(owner, 'utf8')
          const other = apart(home)
          try {
            expect(await other.until('\n')).toStartWith('busy\n')
            expect(readFileSync(owner, 'utf8')).toBe(before)
          } finally {
            await other.end()
          }
        },
        'busy',
      )
      expect(warnings).toEqual([])
      expect(existsSync(owner)).toBe(false)
    },
    LIMIT,
  )

  test.concurrent(
    'one held inside is never taken from outside',
    async () => {
      const { home, io, owner } = machine()
      const other = apart(home)
      try {
        await other.until('held')
        const before = readFileSync(owner, 'utf8')
        const tried = await createStore()
          .exclusive(io, 'shared', async () => 'taken', 'busy')
          .catch((error: Error) => error.message)
        expect(tried).toBe('busy')
        expect(readFileSync(owner, 'utf8')).toBe(before)
      } finally {
        await other.end()
      }
      expect(await other.until('done')).toBe('held\ndone\n')
      expect(existsSync(owner)).toBe(false)
    },
    LIMIT,
  )
})
