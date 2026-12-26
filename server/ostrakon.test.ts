// `ostrakon hub` (bin/ostrakon): what reaches the hub from the env file and from your shell. A
// stub `bun` prints the environment it was started with instead of running the hub.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

test('ostrakon scratch says it was removed, and where the page is if there is one', () => {
  const home = mkdtempSync(join(tmpdir(), 'ostrakon-test-'))
  dirs.push(home)
  const scratch = (env: Record<string, string> = {}) => {
    const run = Bun.spawnSync(['bash', join(import.meta.dir, '../bin/ostrakon'), 'scratch'], { env: { HOME: home, PATH: '/usr/bin:/bin', ...env } })
    return { code: run.exitCode, err: run.stderr.toString() }
  }
  const gone = 'ostrakon: ostrakon scratch was removed. To save a note from the terminal: ostrakon jot <text>\n'
  expect(scratch()).toEqual({ code: 1, err: gone })
  // Found where the scratchpad kept it, and left as it was.
  for (const [dir, env] of [
    [join(home, '.local/share/ostrakon/scratch'), { XDG_DATA_HOME: 'relative' }],
    [join(home, 'data/ostrakon/scratch'), { XDG_DATA_HOME: join(home, 'data') }],
    [join(home, 'mine'), { OSTRAKON_SCRATCH_DIR: join(home, 'mine') }],
  ] as const) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'scratch.md'), 'a thought\n')
    expect(scratch(env)).toEqual({ code: 1, err: `${gone}Your page is still there, for any editor: ${dir}/scratch.md\n` })
    expect(readFileSync(join(dir, 'scratch.md'), 'utf8')).toBe('a thought\n')
  }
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
