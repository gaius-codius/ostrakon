// Copying for the scratch page (SPEC §14.7). The page has the mouse, so the terminal never sees a
// selection: the page puts it on the clipboard itself, two ways. OSC 52 asks the terminal to set
// the clipboard, which works over ssh but a multiplexer may drop; the platform's tool sets it
// directly.

import { type Env, runHelper } from './helper.ts'

// The platform's clipboard tools, the clipboard's first; `wl-copy -p` also sets the primary
// selection (middle-click).
export const copyTools = (env: Env, platform: string): string[][] => {
  if (env.WAYLAND_DISPLAY) return [['wl-copy'], ['wl-copy', '-p']]
  if (platform === 'darwin') return [['pbcopy']]
  if (env.DISPLAY) return [['xclip', '-selection', 'clipboard']]
  return []
}

export type Copy = (text: string) => Promise<string | undefined>

type CopyDeps = {
  env: Env
  platform: string
  // Writes OSC 52; false when the terminal is known not to take it.
  osc: (text: string) => boolean
  run?: typeof runHelper
}

// Copies the text; undefined when it's on the clipboard, else why not.
export const createCopy =
  ({ env, platform, osc, run = runHelper }: CopyDeps): Copy =>
  async text => {
    const sent = osc(text)
    const [main, ...others] = copyTools(env, platform)
    if (!main) return sent ? undefined : "no clipboard tool here, and the terminal doesn't take OSC 52"
    // The primary selection is a bonus: the clipboard's tool decides.
    for (const cmd of others) void run(cmd, text, env)
    const why = await run(main, text, env)
    // A missing tool is no failure when OSC 52 went out instead.
    if (why === undefined || (sent && why === `${main[0]} not found`)) return undefined
    return why
  }
