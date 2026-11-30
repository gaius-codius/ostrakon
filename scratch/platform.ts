// Whether the scratchpad can run here (SPEC §14.2): Bun new enough for OpenTUI, and OpenTUI's
// native package for this platform. Checked before anything imports OpenTUI's renderer, so a
// missing package is one plain message, not a stack trace.

// OpenTUI needs 1.3.14; scratch/bun.lock (lockfile version 2) needs 1.4.0 to install.
export const MIN_BUN = '1.4.0'
export const UNAVAILABLE = "ostrakon: the scratchpad isn't available on this platform"

// What stops it, or undefined when it can run. `load` loads the native library and throws when it
// can't.
export const platformProblem = async (bunVersion: string, load: () => Promise<unknown>) => {
  if (!Bun.semver.satisfies(bunVersion, `>=${MIN_BUN}`)) return `it needs Bun ${MIN_BUN} or newer, and this is ${bunVersion}`
  try {
    await load()
    return undefined
  } catch (e) {
    const why = e instanceof Error ? e.message.split('\n')[0] : String(e)
    return `OpenTUI's native package for ${process.platform}-${process.arch} didn't load (${why})`
  }
}

// OpenTUI's own loader: its import resolves the package for this platform, and resolveRenderLib
// opens the library in it.
export const loadNative = async () => {
  const core = await import('@opentui/core')
  core.resolveRenderLib()
}
