// Keeps the page on disk (SPEC §14.4, §14.5): saves 500 ms after the last change (and at least once
// a second while typing goes on), retries a failed save every 5 s, and polls the file every 2 s for
// edits made in another editor. Neither side of a clash is ever lost: before any write the disk is
// checked, and another editor's version is copied aside before ours goes over it. Each read on a
// poll or a save is checked (`readPageSteady`): a page that changes while we read it is read again.
// A conflict copy is a hard link to their file, so an editor still writing in place finishes into it.

import {
  forDisk,
  forEditor,
  detachConflictCopy,
  linkConflictCopy,
  readPageIfThere,
  readPageSteady,
  type Stamp,
  statPage,
  writeConflictCopy,
  writeCursor,
  writePage,
} from './page.ts'

export const DELAY = {
  // After the last change.
  save: 500,
  // After the first unsaved change, however long typing goes on.
  saveAtMost: 1000,
  retry: 5000,
  poll: 2000,
  // A file changed this recently is read again on each poll whatever its stamp: a second write in
  // one mtime tick (coarse on some filesystems) with the same size would go unseen (§6.4).
  recent: 3000,
} as const

export type Timers = { after: (ms: number, run: () => void) => () => void }
export const realTimers: Timers = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

// The page as the window holds it.
export type Editor = {
  text: () => string
  // An index into the text.
  cursor: () => number
  // Puts another editor's version in, keeping the cursor's line where it can.
  replace: (text: string) => void
}

// What the status line says about the page.
export type KeeperEvent = { kind: 'failed'; why: string } | { kind: 'saved' } | { kind: 'reloaded' } | { kind: 'conflict'; copy: string }

// The page as it was opened: the stamp is taken before the read, so a write between the two shows
// as a change on the first poll rather than going unseen.
export type Opened = { raw: string | undefined; stamp: Stamp | undefined }
export const openPage = (dir: string): Opened => {
  const stamp = statPage(dir)
  return { raw: readPageIfThere(dir), stamp }
}

type Options = {
  dir: string
  opened: Opened
  editor: Editor
  readOnly: boolean
  report: (event: KeeperEvent) => void
  timers?: Timers
  // The wall clock: conflict copies' names, and how recent a file's mtime is.
  now?: () => Date
  // False holds autosave off, so only quitting (ctrl+q, a signal) writes typing, polls included: for
  // tools/screens/scratch.sh, whose signal steps prove the signal's save (run.tsx, AUTOSAVE_OFF).
  autosave?: boolean
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const sameStamp = (a: Stamp | undefined, b: Stamp | undefined) => a?.size === b?.size && a?.mtimeMs === b?.mtimeMs

export const createKeeper = ({ dir, opened, editor, readOnly, report, timers = realTimers, now = () => new Date(), autosave = true }: Options) => {
  // What's on disk as last read or written: its bytes, its stamp, and its text as the editor holds
  // it. The page has unsaved changes while the editor's text differs from `base`; undefined means
  // the disk has nothing we hold (the file went), so any text is unsaved.
  let raw = opened.raw ?? ''
  let stamp = opened.stamp
  let base: string | undefined = forEditor(raw)
  let failing: string | undefined
  // A conflict copy made by a save whose write then failed: named again once a save works.
  let unsaid: string | undefined

  const timer: Record<'save' | 'saveAtMost' | 'retry' | 'poll', (() => void) | undefined> = {
    save: undefined,
    saveAtMost: undefined,
    retry: undefined,
    poll: undefined,
  }
  const cancel = (name: keyof typeof timer) => {
    timer[name]?.()
    timer[name] = undefined
  }
  const start = (name: keyof typeof timer, ms: number, run: () => void) => {
    cancel(name)
    timer[name] = timers.after(ms, () => {
      timer[name] = undefined
      run()
    })
  }

  // Whether the disk may hold something we haven't read: another stamp, or a recent mtime.
  const mayHaveChanged = (current: Stamp | undefined) =>
    !sameStamp(current, stamp) || (current !== undefined && now().getTime() - current.mtimeMs < DELAY.recent)

  const reload = (theirs: string, theirStamp: Stamp | undefined) => {
    const text = forEditor(theirs)
    // Set first: the editor reports the replace as a change, which must find nothing unsaved.
    raw = theirs
    stamp = theirStamp
    base = text
    editor.replace(text)
    report({ kind: 'reloaded' })
  }

  // Writes the editor's text if it has unsaved changes, after checking the disk: another editor's
  // version is reloaded when we have nothing unsaved, and copied aside before ours goes over it
  // when we do. True when the page on disk now holds what the editor does. `again`: a writer that
  // replaced ours between the rename and the read-back gets one more round at once, which copies
  // theirs aside; a second such clash is a failed save, so quitting asks rather than losing either.
  const save = (again = true): boolean => {
    cancel('save')
    cancel('saveAtMost')
    if (readOnly) return true
    const text = editor.text()
    try {
      let copy: string | undefined
      // A conflict copy made in this save as a hard link to the page's file.
      let linked: string | undefined
      const current = statPage(dir)
      // Before writing over the page, its content is read whatever its stamp says: a sync tool can
      // put back an older mtime.
      if (text !== base || mayHaveChanged(current)) {
        const read = readPageSteady(dir)
        if (read === undefined) {
          stamp = undefined
          if (base !== undefined && base !== '') base = undefined
        } else if (read.page === raw) {
          stamp = read.stamp
        } else if (text === base) {
          reload(read.page, read.stamp)
          return true
        } else {
          // Linked rather than copied where the filesystem allows: an editor still writing the
          // page in place finishes into the copy, not into a file nothing names once ours is in.
          const at = now()
          linked = linkConflictCopy(dir, at)
          copy = linked ?? writeConflictCopy(dir, read.page, at)
          unsaid = copy
          // Theirs is safe in the copy: a retry after a failed write below doesn't copy it again.
          raw = read.page
          stamp = read.stamp
          report({ kind: 'conflict', copy })
        }
      }
      if (text !== base) {
        const page = forDisk(text, raw)
        try {
          writePage(dir, page)
        } catch (e) {
          // The linked copy still shares the page's file, so their next save in place would
          // change it too: it gets a file of its own before the retry.
          if (linked !== undefined) {
            try {
              detachConflictCopy(dir, linked)
            } catch {
              // Theirs is still whole in the page and the copy; only the next save in place
              // would reach both.
            }
          }
          throw e
        }
        const written = statPage(dir)
        // Ours is on disk now, whatever the read-back finds: a retry after a read-back that
        // throws compares the disk with ours, so another editor's version is still copied aside.
        raw = page
        stamp = undefined
        if (readPageSteady(dir)?.page !== page) {
          if (again) return save(false)
          throw new Error('the page kept changing on disk while saving')
        }
        base = text
        stamp = written
        try {
          writeCursor(dir, editor.cursor())
        } catch {
          // The cursor isn't text: a failed write of it loses nothing.
        }
      }
      if (failing !== undefined) {
        failing = undefined
        cancel('retry')
        if (!copy) report(unsaid === undefined ? { kind: 'saved' } : { kind: 'conflict', copy: unsaid })
      }
      unsaid = undefined
      return true
    } catch (e) {
      failing = message(e)
      report({ kind: 'failed', why: failing })
      if (!timer.retry) start('retry', DELAY.retry, save)
      return false
    }
  }

  // Another editor's change: reloaded when we have nothing unsaved, else ours is saved over it
  // and theirs copied aside. A page removed from disk is written again from the window.
  const poll = () => {
    try {
      const current = statPage(dir)
      if (!mayHaveChanged(current)) return
      // A page still being written throws here, and the next poll reads it again.
      const read = readPageSteady(dir)
      if (read === undefined) {
        stamp = undefined
        if (readOnly || editor.text() === '' || !autosave) return
        base = undefined
        save()
        return
      }
      if (read.page === raw) {
        stamp = read.stamp
        return
      }
      if (readOnly || editor.text() === base) reload(read.page, read.stamp)
      // While saves fail, the retry has it: each poll trying again would only fail again.
      else if (failing === undefined && autosave) save()
    } catch {
      // Unreadable for now (a permission change mid-edit): the next save reports it.
    } finally {
      start('poll', DELAY.poll, poll)
    }
  }

  return {
    // The editor's text changed.
    changed: () => {
      if (readOnly || !autosave) return
      start('save', DELAY.save, save)
      if (!timer.saveAtMost) start('saveAtMost', DELAY.saveAtMost, save)
    },
    // Starts polling for other editors' changes.
    watch: () => start('poll', DELAY.poll, poll),
    // Saves now, for quitting: undefined once the page and cursor are on disk, else why not. A
    // read-only window writes nothing, the cursor included: it's the other window's.
    finish: (): string | undefined => {
      if (readOnly) return undefined
      if (!save()) return failing
      try {
        writeCursor(dir, editor.cursor())
      } catch {}
      return undefined
    },
    stop: () => {
      for (const name of Object.keys(timer) as (keyof typeof timer)[]) cancel(name)
    },
    // For tests.
    save,
    poll,
  }
}

export type Keeper = ReturnType<typeof createKeeper>
