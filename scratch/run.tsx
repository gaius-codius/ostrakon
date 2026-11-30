// Opens the page in the terminal and runs it until ctrl+q. Imported only once the platform check
// has passed (main.ts).

import { createCliRenderer } from '@opentui/core'
import { createRoot } from '@opentui/react'

import { Scratch } from './app.tsx'
import { forEditor, readCursor, readPage, savePage, scratchDir } from './page.ts'

export const run = async (env: Record<string, string | undefined>, home: string) => {
  const dir = scratchDir(env, home)
  let onDisk: string
  try {
    onDisk = readPage(dir)
  } catch (e) {
    console.error(`ostrakon: can't open the scratch page in ${dir}: ${e instanceof Error ? e.message : e}`)
    process.exit(1)
  }
  // The mouse is on so a drag selects in the page (SPEC §14.7). ctrl+c never quits.
  const renderer = await createCliRenderer({ exitOnCtrlC: false, useMouse: true })
  const root = createRoot(renderer)
  const quit = (page: string, cursor: number) => {
    savePage(dir, page, cursor, onDisk)
    root.unmount()
    // Puts the terminal back: the normal screen, the mouse off, the cursor shown. OpenTUI's exit
    // handler finishes the restore. Awaiting `renderer.closed` before exiting, as its docs suggest,
    // left the next `ostrakon scratch` in the same tmux pane drawing nothing (0.8.4, seen in
    // tools/screens/scratch.sh), so it exits at once.
    renderer.destroy()
    process.exit(0)
  }
  const text = forEditor(onDisk)
  root.render(<Scratch initial={text} cursor={readCursor(dir, text)} onQuit={quit} />)
}
