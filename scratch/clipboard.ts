// Copying for the scratch page (SPEC §14.7). The page has the mouse, so the terminal never sees a
// selection: the page puts it on the clipboard itself, two ways. OSC 52 asks the terminal to set
// the clipboard, which works over ssh but a multiplexer may drop; the platform's tool sets it
// directly.

import { type Env, runHelper } from './helper.ts'

const XCLIP = ['xclip', '-selection', 'clipboard']

// The platform's clipboard tools, the clipboard's first; `wl-copy -p` also sets the primary
// selection (middle-click).
export const copyTools = (env: Env, platform: string): string[][] => {
  if (env.WAYLAND_DISPLAY) return [['wl-copy'], ['wl-copy', '-p']]
  if (platform === 'darwin') return [['pbcopy']]
  if (env.DISPLAY) return [XCLIP]
  return []
}

// A copy that went out only through the terminal (OSC 52), with no clipboard tool to take it: the
// terminal or a multiplexer may have dropped it, so the page says to check.
export const TERMINAL_ONLY = { terminalOnly: true } as const

// Undefined when the text is on the clipboard, TERMINAL_ONLY when only the terminal was asked, else
// why not.
export type Copied = string | undefined | typeof TERMINAL_ONLY
export type Copy = (text: string) => Promise<Copied>

type CopyDeps = {
  env: Env
  platform: string
  // Writes OSC 52; false when the terminal is known not to take it.
  osc: (text: string) => boolean
  run?: typeof runHelper
}

// Copies the text (Copied says how it went). One copy at a time, so a slow tool can't put an older
// copy on the clipboard after a newer one.
export const createCopy = ({ env, platform, osc, run = runHelper }: CopyDeps): Copy => {
  const once = async (text: string): Promise<Copied> => {
    let sent = false
    try {
      sent = osc(text)
    } catch {}
    const [main, ...others] = copyTools(env, platform)
    if (!main) return sent ? TERMINAL_ONLY : "no clipboard tool here, and the terminal doesn't take OSC 52"
    // The primary selection is a bonus: the clipboard's tool decides.
    const extras = others.map(cmd => run(cmd, text, env))
    let why = await run(main, text, env)
    // Wayland without wl-copy: XWayland's clipboard is the same one.
    if (why === `${main[0]} not found` && main[0] === 'wl-copy' && env.DISPLAY) why = await run(XCLIP, text, env)
    await Promise.all(extras)
    if (why === undefined) return undefined
    // A missing tool is no failure when OSC 52 went out instead, but nothing confirms it arrived.
    if (sent && why.endsWith(' not found')) return TERMINAL_ONLY
    return why
  }
  let queue: Promise<unknown> = Promise.resolve()
  return text => {
    const done = queue.then(() => once(text))
    queue = done
    return done
  }
}
