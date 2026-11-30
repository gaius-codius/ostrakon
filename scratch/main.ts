// `ostrakon scratch` (bin/ostrakon): the terminal scratchpad, SPEC §14. `--check` only says whether
// it can run here, for `ostrakon doctor`.

import { homedir } from 'node:os'

import { loadNative, platformProblem, UNAVAILABLE } from './platform.ts'

const problem = await platformProblem(Bun.version, loadNative)
if (process.argv[2] === '--check') {
  console.log(problem ?? 'ok')
  process.exit(problem ? 1 : 0)
}
if (problem) {
  console.error(`${UNAVAILABLE}: ${problem}`)
  process.exit(1)
}

// Only now: run.tsx imports OpenTUI's renderer, which needs the native package.
const { run } = await import('./run.tsx')
await run(process.env, homedir())
