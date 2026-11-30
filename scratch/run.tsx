// Opens the page in the terminal and runs it until ctrl+q or a signal. Imported only once the
// platform check has passed (main.ts).
//
// Every way out (ctrl+q, SIGINT, SIGTERM, SIGHUP, SIGQUIT) goes through `exit`: save, give the lock
// back, restore the terminal, exit 0 (SPEC §14.4). SIGKILL can't be caught.

import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'

import { STATUS, Scratch } from './app.tsx'
import { createKeeper, type Editor, type KeeperEvent, type Opened, openPage } from './keeper.ts'
import { takeLock } from './lock.ts'
import { forEditor, readCursor, scratchDir } from './page.ts'

// The signals that save and quit. OpenTUI's own handler for them only tears the screen down, before
// any of ours could read the page, so it keeps only the others.
const QUIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const
const OPENTUI_SIGNALS: NodeJS.Signals[] = ['SIGABRT', 'SIGPIPE', 'SIGBUS']

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export const run = async (env: Record<string, string | undefined>, home: string) => {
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
  let release = () => {}
  try {
    const taken = await takeLock(dir)
    if (taken.isOwner) release = taken.release
    else readOnly = taken.holder.isHere ? STATUS.readOnlyHere : STATUS.readOnlyOn(taken.holder.host)
  } catch (e) {
    readOnly = STATUS.readOnlyNoLock(message(e))
  }
  // A backstop: whatever ends the process from here on gives the lock back.
  process.on('exit', () => release())

  const text = forEditor(opened.raw ?? '')
  // The textarea, once it's mounted; the keeper reads the page through it.
  let editor: Editor | undefined
  let show: (event: KeeperEvent) => void = () => {}
  const keeper = createKeeper({
    dir,
    opened,
    readOnly: readOnly !== undefined,
    report: event => show(event),
    editor: {
      text: () => editor?.text() ?? text,
      cursor: () => editor?.cursor() ?? 0,
      replace: page => editor?.replace(page),
    },
  })

  // The mouse is on so a drag selects in the page (SPEC §14.7). ctrl+c never quits.
  const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true, exitSignals: OPENTUI_SIGNALS })
  const root = createRoot(renderer)
  let exiting = false
  const exit = () => {
    if (exiting) return
    exiting = true
    keeper.stop()
    release()
    // Puts the terminal back: the normal screen, the mouse off, the cursor shown. OpenTUI's exit
    // handler finishes the restore. Awaiting `renderer.closed` before exiting, as its docs suggest,
    // left the next `ostrakon scratch` in the same tmux pane drawing nothing (0.8.4, seen in
    // tools/screens/scratch.sh), so it exits at once. After SIGHUP there's no terminal left to
    // restore; the page is saved by then.
    try {
      root.unmount()
      renderer.destroy()
    } catch {}
    process.exit(0)
  }
  const quit = (force: boolean) => {
    if (!force) {
      const why = keeper.finish()
      if (why !== undefined) return why
    }
    exit()
    return undefined
  }
  // A signal can't ask: it saves if it can and quits either way.
  for (const signal of QUIT_SIGNALS) {
    process.on(signal, () => {
      try {
        keeper.finish()
      } finally {
        exit()
      }
    })
  }

  root.render(
    <Scratch
      initial={text}
      cursor={readCursor(dir, text)}
      readOnly={readOnly}
      onReady={(page, news) => {
        editor = page
        show = news
        keeper.watch()
      }}
      onChange={keeper.changed}
      onQuit={quit}
    />,
  )
}
