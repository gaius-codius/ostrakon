// Runs an outside program for the scratch page (SPEC §14.7): the clipboard tools now, sending
// later. Never blocks the page: it's spawned async with stdout and stderr ignored, and killed after
// HELPER_MS. `wl-copy` leaves a child serving the clipboard that holds any pipe it inherited, so
// waiting on its pipes (or spawnSync) froze the page until the clipboard changed.

export const HELPER_MS = 2000

export type Env = Record<string, string | undefined>

// Helpers still running, killed on exit so none outlives its 2 s.
const running = new Set<ReturnType<typeof Bun.spawn>>()
export const killHelpers = () => {
  for (const proc of running) proc.kill('SIGKILL')
}

// Undefined when it ran and exited 0, else why not.
export const runHelper = async (cmd: string[], input: string, env: Env, ms = HELPER_MS): Promise<string | undefined> => {
  const [name = '', ...args] = cmd
  const path = Bun.which(name, { PATH: env.PATH ?? '' })
  if (!path) return `${name} not found`
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn([path, ...args], { stdin: new Blob([input]), stdout: 'ignore', stderr: 'ignore', env })
  } catch (e) {
    return `${name}: ${e instanceof Error ? e.message : String(e)}`
  }
  running.add(proc)
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>(resolve => {
    timer = setTimeout(() => resolve('late'), ms)
  })
  const code = await Promise.race([proc.exited, late])
  clearTimeout(timer)
  running.delete(proc)
  if (code === 'late') {
    proc.kill('SIGKILL')
    return `${name} didn't finish in ${ms / 1000} s`
  }
  return code === 0 ? undefined : `${name} exited ${code}`
}
