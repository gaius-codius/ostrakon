// Whether the scratchpad can run here (SPEC §14.2), and what `ostrakon scratch` says when it can't.
import { expect, test } from 'bun:test'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadNative, MIN_BUN, platformProblem, UNAVAILABLE } from './platform.ts'

const loads = async () => {}

test('runs on Bun 1.4.0 or newer with the native package', async () => {
  expect(await platformProblem('1.4.0', loads)).toBeUndefined()
  expect(await platformProblem('1.4.5', loads)).toBeUndefined()
  // This machine is a supported platform, with the package installed.
  expect(await platformProblem(Bun.version, loadNative)).toBeUndefined()
})

test('an older Bun is named', async () => {
  // 1.3.14 runs OpenTUI but can't read the lockfile.
  expect(await platformProblem('1.3.14', loads)).toBe(`it needs Bun ${MIN_BUN} or newer, and this is 1.3.14`)
})

test("a native package that doesn't load is named, with the platform", async () => {
  const missing = async () => {
    throw new Error('Cannot find package "@opentui/core-plan9-mips"\n  at resolve')
  }
  expect(await platformProblem('1.4.5', missing)).toBe(
    `OpenTUI's native package for ${process.platform}-${process.arch} didn't load (Cannot find package "@opentui/core-plan9-mips")`,
  )
})

// A copy of the repo's parts that `ostrakon scratch` and `ostrakon doctor` use, whose node_modules
// has OpenTUI's core but no native package, as on a platform OpenTUI doesn't build for.
const withoutNative = () => {
  const root = mkdtempSync(join(tmpdir(), 'ostrakon-scratch-'))
  const dir = join(root, 'scratch')
  const modules = join(import.meta.dir, 'node_modules')
  mkdirSync(join(dir, 'node_modules', '@opentui'), { recursive: true })
  for (const name of readdirSync(modules)) {
    if (name !== '@opentui' && !name.startsWith('.')) symlinkSync(join(modules, name), join(dir, 'node_modules', name))
  }
  cpSync(join(modules, '@opentui', 'core'), join(dir, 'node_modules', '@opentui', 'core'), { recursive: true })
  for (const file of ['main.ts', 'platform.ts', 'package.json']) cpSync(join(import.meta.dir, file), join(dir, file))
  for (const file of ['bin/doctor', 'bin/tested-with', 'plugin/.claude-plugin/plugin.json']) {
    cpSync(join(import.meta.dir, '..', file), join(root, file), { recursive: true })
  }
  return { root, dir }
}

test('without the native package, `ostrakon scratch` says so and exits 1; --check says why', () => {
  const { root, dir } = withoutNative()
  try {
    const run = Bun.spawnSync(['bun', join(dir, 'main.ts')], { cwd: dir, stdin: 'ignore' })
    expect(run.exitCode).toBe(1)
    expect(run.stderr.toString()).toStartWith(`${UNAVAILABLE}: OpenTUI's native package for ${process.platform}-${process.arch}`)
    const check = Bun.spawnSync(['bun', join(dir, 'main.ts'), '--check'], { cwd: dir })
    expect(check.exitCode).toBe(1)
    expect(check.stdout.toString()).toStartWith("OpenTUI's native package")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// doctor's scratchpad section, from the same copy: a problem where OpenTUI builds for the platform,
// a note where it doesn't (uname stubbed).
test('`ostrakon doctor` reports a native package that does not load', () => {
  const { root } = withoutNative()
  try {
    const home = join(root, 'home')
    const stubs = join(root, 'stubs')
    mkdirSync(home)
    mkdirSync(stubs)
    // Nothing outside: no Claude Code, no hub, no systemd (as server/doctor.test.ts stubs them).
    const outside = { claude: '[ "$1" = --version ] && echo \'2.1.0 (Claude Code)\'', curl: 'printf 000', systemctl: 'exit 1', loginctl: 'echo yes' }
    for (const [name, body] of Object.entries(outside)) {
      writeFileSync(join(stubs, name), `#!/usr/bin/env bash\n${body}\n`)
      chmodSync(join(stubs, name), 0o755)
    }
    const doctor = (uname?: string) => {
      rmSync(join(stubs, 'uname'), { force: true })
      if (uname) {
        writeFileSync(join(stubs, 'uname'), `#!/usr/bin/env bash\ncase $1 in -s) echo ${uname.split('-')[0]} ;; -m) echo ${uname.split('-')[1]} ;; esac\n`)
        chmodSync(join(stubs, 'uname'), 0o755)
      }
      const run = Bun.spawnSync(['bash', join(root, 'bin/doctor')], {
        cwd: home,
        env: { HOME: home, PATH: `${stubs}:${process.env.PATH ?? ''}`, OSTRAKON_CACHE: join(root, 'cache') },
      })
      return run.stdout.toString()
    }
    const section = (out: string) => out.slice(out.indexOf('== the scratchpad')).split('\n')[1]
    const native = `OpenTUI's native package for ${process.platform}-${process.arch} didn't load`
    expect(section(doctor('Linux-x86_64'))).toStartWith(`  !!  ostrakon scratch can't run: ${native}`)
    expect(section(doctor('Linux-x86_64'))).toEndWith(`To reinstall its packages: cd ${join(root, 'scratch')} && bun install --frozen-lockfile --production`)
    expect(section(doctor('FreeBSD-amd64'))).toStartWith(`  --  ostrakon scratch isn't available on this platform: ${native}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('--check says ok where it can run', () => {
  const check = Bun.spawnSync(['bun', join(import.meta.dir, 'main.ts'), '--check'])
  expect(check.stdout.toString()).toBe('ok\n')
  expect(check.exitCode).toBe(0)
})
