// Opens the page in the terminal and runs it until ctrl+q or a signal. Imported only once the
// platform check has passed (main.ts).
//
// Every way out (ctrl+q, SIGINT, SIGTERM, SIGHUP, SIGQUIT and the rest below) goes through `exit`:
// save, give the lock back, restore the terminal, exit 0 (SPEC §14.4). SIGKILL can't be caught.

import { existsSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { type CliRenderer, createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'

import { STATUS, Scratch } from './app.tsx'
import { createCopy } from './clipboard.ts'
import { killHelpers } from './helper.ts'
import { createKeeper, type Editor, type KeeperEvent, type Opened, openPage } from './keeper.ts'
import { takeLock } from './lock.ts'
import { forEditor, readCursor, STATE, scratchDir } from './page.ts'
import { folderProjectKey, gitIn, knownFolderProject, send } from './send.ts'

// The signals that save and quit: OpenTUI's list. Its own handler only tears the screen down,
// before any of ours could read the page, and doesn't exit, so the poll would keep a window with
// no screen holding the lock: the scratchpad takes them all from it.
const QUIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGABRT', 'SIGPIPE', 'SIGBUS'] as const

// Set to 1, holds autosave off: tools/screens/scratch.sh only, so its signal steps can't race the
// 500 ms autosave. Not for people: without autosave a crash loses everything since the last quit.
export const AUTOSAVE_OFF = 'OSTRAKON_SCRATCH_AUTOSAVE_OFF'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const run = async (env: Record<string, string | undefined>, home: string) => {
  // Set up before anything else, so a signal at any point from here (taking the lock, setting the
  // terminal up) still saves what there is, gives the lock back and restores the terminal.
  let finish = (): string | undefined => undefined
  let release = () => {}
  let renderer: CliRenderer | undefined
  let unmount = () => {}
  let exiting = false
  const exit = () => {
    if (exiting) return
    exiting = true
    release()
    killHelpers()
    // Puts the terminal back: the normal screen, the mouse off, the cursor shown. OpenTUI's exit
    // handler finishes the restore. Awaiting `renderer.closed` before exiting, as its docs suggest,
    // left the next `ostrakon scratch` in the same tmux pane drawing nothing (0.8.4, seen in
    // tools/screens/scratch.sh), so it exits at once. After SIGHUP there's no terminal left to
    // restore; the page is saved by then.
    try {
      unmount()
      renderer?.destroy()
    } catch {}
    process.exit(0)
  }
  // A signal can't ask: it saves if it can and quits either way.
  for (const signal of QUIT_SIGNALS) {
    process.on(signal, () => {
      try {
        finish()
      } finally {
        exit()
      }
    })
  }
  // A backstop: whatever ends the process gives the lock back.
  process.on('exit', () => release())

  const dir = scratchDir(env, home)
  let opened: Opened
  try {
    opened = openPage(dir)
  } catch (e) {
    console.error(`ostrakon: can't open the scratch page in ${dir}: ${message(e)}`)
    process.exit(1)
  }
  // Never waits: a page another window holds opens read-only at once.
  let readOnly: string | undefined
  try {
    const taken = await takeLock(dir)
    if (taken.isOwner) release = taken.release
    else readOnly = taken.holder.isHere ? STATUS.readOnlyHere : STATUS.readOnlyOn(taken.holder.host)
  } catch (e) {
    readOnly = STATUS.readOnlyNoLock(message(e))
  }
  const text = forEditor(opened.raw ?? '')
  // No window has kept a cursor here yet: the first run, whose hint mentions Shift+drag.
  const firstRun = !existsSync(join(dir, STATE))
  // The textarea, once it's mounted; the keeper reads the page through it.
  let editor: Editor | undefined
  let show: (event: KeeperEvent) => void = () => {}
  const keeper = createKeeper({
    dir,
    opened,
    readOnly: readOnly !== undefined,
    autosave: env[AUTOSAVE_OFF] !== '1',
    report: event => show(event),
    editor: {
      text: () => editor?.text() ?? text,
      cursor: () => editor?.cursor() ?? 0,
      replace: page => editor?.replace(page),
    },
  })

  finish = () => {
    keeper.stop()
    return keeper.finish()
  }

  // The mouse is on so a drag selects in the page (SPEC §14.7). ctrl+c never quits.
  renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, exitSignals: [] })
  const root = createRoot(renderer)
  unmount = () => root.unmount()
  const quit = (force: boolean) => {
    if (!force) {
      const why = keeper.finish()
      if (why !== undefined) return why
    }
    keeper.stop()
    exit()
    return undefined
  }

  // What ctrl+s needs (send.ts): jot()'s deps, as `ostrakon jot` builds them, and the starting
  // folder's project, worked out after the page is up so git never delays it.
  const cwd = process.cwd()
  const copy = createCopy({ env, platform: process.platform, osc: t => renderer?.copyToClipboardOSC52(t) ?? false })
  // Read once: a redraw with another cursor would move it.
  const cursor = readCursor(dir, text)
  const deps = () => ({ home, env, host: hostname(), now: Date.now(), fetch })
  let folderKey: Promise<string | undefined> = Promise.resolve(undefined)
  const draw = (sendTo?: string) =>
    root.render(
      <Scratch
        initial={text}
        cursor={cursor}
        readOnly={readOnly}
        firstRun={firstRun}
        copy={copy}
        send={async page => {
          const result = await send(page, deps(), await folderKey)
          // The hint follows what this send found, so it never names a project the notes lost.
          if (result.sendTo !== undefined) draw(result.sendTo ?? undefined)
          return result
        }}
        sendTo={sendTo}
        onReady={(page, news) => {
          editor = page
          show = news
          keeper.watch()
        }}
        onChange={keeper.changed}
        onQuit={quit}
      />,
    )
  draw()
  folderKey = folderProjectKey(cwd, gitIn(cwd, env)).catch(() => undefined)
  void folderKey
    .then(key => {
      const project = knownFolderProject(deps(), key)
      if (project) draw(project.label)
    })
    .catch(() => {})
}
