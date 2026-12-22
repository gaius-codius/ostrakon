// `ostrakon hub` (bin/ostrakon): what reaches the hub from the env file and from your shell. A
// stub `bun` prints the environment it was started with instead of running the hub.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const hub = (envFile: string, shell: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'bun'), '#!/usr/bin/env bash\nenv | grep -E "^(HUB_TOKEN|GH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)=" | sort\n')
  chmodSync(join(dir, 'bun'), 0o755)
  writeFileSync(join(dir, 'env'), envFile)
  const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'hub'], {
    env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, OSTRAKON_HUB_ENV: join(dir, 'env'), ...shell },
  })
  return run.stdout.toString().trim().split('\n').filter(Boolean)
}

test("takes the filing tokens from the env file only, never your shell's", () => {
  const shell = { GH_TOKEN: 'github_pat_yours', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-yours' }
  expect(hub('HUB_TOKEN=t\n', shell)).toEqual(['HUB_TOKEN=t'])
  expect(hub("HUB_TOKEN=t\nGH_TOKEN='github_pat_hub'\nCLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-hub\n", shell)).toEqual([
    'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-hub',
    'GH_TOKEN=github_pat_hub',
    'HUB_TOKEN=t',
  ])
  // HUB_* settings from the shell still go over the file's.
  expect(hub('HUB_TOKEN=t\n', { HUB_TOKEN: 'mine' })).toEqual(['HUB_TOKEN=mine'])
})

test('reads the env file as systemd and doctor do: the last line for a key wins, spaces and quotes dropped', () => {
  const file = 'HUB_TOKEN=t\nGH_TOKEN=ghp_old\nGH_TOKEN=github_pat_new\nCLAUDE_CODE_OAUTH_TOKEN="sk-ant-oat01-hub"  \n'
  expect(hub(file, {})).toEqual(['CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-hub', 'GH_TOKEN=github_pat_new', 'HUB_TOKEN=t'])
})

// `ostrakon scratch`: its packages are installed the first time, and again only when an update
// changes scratch/bun.lock. Run from a copy of the command with a stub `bun` that logs its calls.
const scratch = (root: string, installFails = false, bunVersion = '1.4.5') => {
  const run = Bun.spawnSync(['bash', join(root, 'bin/ostrakon'), 'scratch', '--x'], {
    cwd: root,
    env: {
      HOME: root,
      PATH: `${join(root, 'stubs')}:/usr/bin:/bin`,
      LOG: join(root, 'calls'),
      BUN_VERSION: bunVersion,
      ...(installFails ? { FAIL_INSTALL: '1' } : {}),
    },
  })
  const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean) : []
  rmSync(join(root, 'calls'), { force: true })
  return { code: run.exitCode, err: run.stderr.toString(), calls }
}

test('scratch installs its packages the first time, and again only when the lock changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(root)
  for (const dir of ['bin', 'scratch', 'stubs']) mkdirSync(join(root, dir))
  cpSync(join(import.meta.dir, '../bin/ostrakon'), join(root, 'bin/ostrakon'))
  writeFileSync(join(root, 'scratch/bun.lock'), 'lock 1\n')
  // install makes node_modules, as bun does; anything else is the scratchpad itself.
  writeFileSync(
    join(root, 'stubs/bun'),
    '#!/usr/bin/env bash\n[ "$1" = --version ] && { echo "$BUN_VERSION"; exit; }\necho "bun $* in $(basename "$PWD")" >> "$LOG"\nif [ "$1" = install ]; then [ -z "$FAIL_INSTALL" ] || exit 1; mkdir -p node_modules; fi\n',
  )
  chmodSync(join(root, 'stubs/bun'), 0o755)
  const main = `bun --no-env-file --config=/dev/null ${join(root, 'scratch/main.ts')} --x in ${root.split('/').pop()}`

  // A Bun too old for the scratchpad is named before anything is installed.
  const old = scratch(root, false, '1.3.14')
  expect(old.code).toBe(1)
  expect(old.calls).toEqual([])
  expect(old.err).toBe("ostrakon: the scratchpad isn't available on this platform: it needs Bun 1.4.0 or newer, and this is 1.3.14\n")

  const failed = scratch(root, true)
  expect(failed.code).toBe(1)
  expect(failed.calls).toEqual(['bun install --frozen-lockfile --production --silent in scratch'])
  expect(failed.err).toContain("couldn't install the scratchpad's packages")

  expect(scratch(root).calls).toEqual(['bun install --frozen-lockfile --production --silent in scratch', main])
  expect(scratch(root).calls).toEqual([main])
  writeFileSync(join(root, 'scratch/bun.lock'), 'lock 2\n')
  expect(scratch(root).calls).toEqual(['bun install --frozen-lockfile --production --silent in scratch', main])
  expect(scratch(root).calls).toEqual([main])
})

test("ostrakon jot doesn't read a .env in the folder it runs from, so the note goes where your setup says", () => {
  const home = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  const elsewhere = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  const cwd = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(home, elsewhere, cwd)
  writeFileSync(join(cwd, '.env'), `OSTRAKON_DIR=${elsewhere}\n`)
  const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', 'call the plumber'], {
    cwd,
    env: { HOME: home, PATH: process.env.PATH ?? '' },
  })
  expect(run.stdout.toString()).toBe('Saved.\n')
  expect(existsSync(join(elsewhere, 'notes'))).toBe(false)
  expect(existsSync(join(home, '.local/share/ostrakon/notes'))).toBe(true)
})

test("ostrakon jot doesn't load a bunfig.toml from the folder it runs from", () => {
  const home = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  const cwd = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(home, cwd)
  writeFileSync(join(cwd, 'bunfig.toml'), 'preload = ["./p.ts"]\n')
  writeFileSync(join(cwd, 'p.ts'), `require('node:fs').writeFileSync(${JSON.stringify(join(cwd, 'marker'))}, 'ran')\n`)
  const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'jot', 'call the plumber'], {
    cwd,
    env: { HOME: home, PATH: process.env.PATH ?? '' },
  })
  expect(run.stdout.toString()).toBe('Saved.\n')
  expect(existsSync(join(cwd, 'marker'))).toBe(false)
})

// `install.sh --sync` in a home of its own, with a stub systemctl that writes down what it was asked.
const install = (env: Record<string, string> = {}, isActive = true, config?: string) => {
  const home = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(home)
  mkdirSync(join(home, 'stubs'))
  writeFileSync(join(home, 'stubs/systemctl'), `#!/usr/bin/env bash\necho "$*" >> "$HOME/calls"\ncase "$*" in *is-active*) exit ${isActive ? 0 : 3} ;; esac\n`)
  chmodSync(join(home, 'stubs/systemctl'), 0o755)
  const run = Bun.spawnSync(['bash', join(import.meta.dir, '../install.sh'), '--sync', '--no-keys', '--no-update-check'], {
    cwd: home,
    env: {
      HOME: home,
      PATH: `${join(home, 'stubs')}:${process.env.PATH ?? ''}`,
      ...(config === undefined ? {} : { CLAUDE_CONFIG_DIR: join(home, config) }),
      ...env,
    },
  })
  const calls = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
  return { home, out: run.stdout.toString(), calls, env: readFileSync(join(home, '.config/ostrakon-sync/env'), 'utf8') }
}

test('install.sh --sync enables and starts the unit, and gives it where this shell says things are, never a token', () => {
  const made = install({ OSTRAKON_DIR: '/mnt/my "own"\\notes', OSTRAKON_HUB_TOKEN: 'secret' }, true, 'claude-x')
  expect(made.env.split('\n').slice(1)).toEqual([`CLAUDE_CONFIG_DIR="${made.home}/claude-x"`, 'OSTRAKON_DIR="/mnt/my \\"own\\"\\\\notes"', ''])
  expect(existsSync(join(made.home, '.config/systemd/user/ostrakon-sync.service'))).toBe(true)
  expect(made.calls).toEqual(['--user daemon-reload', '--user enable ostrakon-sync', '--user restart ostrakon-sync', '--user is-active --quiet ostrakon-sync'])
  expect(made.out).toContain('ostrakon-sync is running')
  expect(made.out).not.toContain('== hub')
})

test('install.sh --sync says when the unit stopped at once', () => {
  expect(install({}, false).out).toContain("! ostrakon-sync isn't running: ostrakon sync --status")
})
