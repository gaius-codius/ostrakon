// The scratch page's undo (SPEC §14.8). OpenTUI's textarea undoes one edit per step and can't
// group steps, so the page keeps its own history, fed from every content change. A step is a word:
// it ends after typing whitespace, at a pause of PAUSE_MS, when the cursor jumps, or when typing
// turns into deleting. A paste, a cut and another editor's version are each a step of their own.
// Steps are kept as diffs, not copies of the page, and only the last MAX_STEPS.

export const PAUSE_MS = 1000
export const MAX_STEPS = 500

// One step: at `at`, `removed` became `inserted`. Cursors are indexes into the text.
export type Step = { at: number; removed: string; inserted: string; cursorBefore: number; cursorAfter: number }
type Kind = 'insert' | 'delete' | 'replace'

// The smallest change from `a` to `b`. Where it could sit in more than one place ("hello" to
// "helllo"), it's put where the cursor that ended at `cursor` made it, so a typed letter is seen at
// the cursor. The cursor only breaks that tie: a change far from it stays small.
export const diffOf = (a: string, b: string, cursor = b.length) => {
  const shorter = Math.min(a.length, b.length)
  let prefix = 0
  while (prefix < shorter && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < shorter && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  let p = prefix
  // Prefix and suffix overlap: the change can start anywhere from shorter - suffix to prefix.
  if (prefix + suffix >= shorter) p = Math.max(shorter - suffix, Math.min(prefix, cursor - Math.max(0, b.length - a.length)))
  const s = Math.min(suffix, shorter - p)
  return { at: p, removed: a.slice(p, a.length - s), inserted: b.slice(p, b.length - s) }
}

const apply = (text: string, at: number, removed: string, inserted: string) => text.slice(0, at) + inserted + text.slice(at + removed.length)

// A copy of a slice that doesn't hold on to the string it came from. A slice of a page that was
// built by joining strings keeps the whole page alive: 500 five-letter steps on a 400 KB page held
// ~200 MB until each was copied.
const own = (s: string): string => JSON.parse(JSON.stringify(s))

export type Restore = { text: string; cursor: number }

export const createHistory = (initial: string, cursor = 0, now: () => number = Date.now) => {
  // The text and cursor where the open step began, and as the last change left them.
  let base = initial
  let baseCursor = cursor
  let last = initial
  let lastCursor = cursor
  let lastAt = Number.NEGATIVE_INFINITY
  let openKind: Kind | undefined
  // Counts every change, undo and redo, so a caller can tell whether anything came after a step.
  let version = 0
  const undos: Step[] = []
  let redos: Step[] = []

  // Closes the open step, if anything changed in it.
  const seal = () => {
    openKind = undefined
    if (base === last) return
    const d = diffOf(base, last, lastCursor)
    undos.push({ at: d.at, removed: own(d.removed), inserted: own(d.inserted), cursorBefore: baseCursor, cursorAfter: lastCursor })
    if (undos.length > MAX_STEPS) undos.shift()
    base = last
    baseCursor = lastCursor
  }

  const restore = (text: string, at: number): Restore => {
    last = base = text
    lastCursor = baseCursor = at
    lastAt = Number.NEGATIVE_INFINITY
    openKind = undefined
    version++
    return { text, cursor: at }
  }

  return {
    // The text and cursor as they are now, after an edit or not. `alone` makes an edit a step of its
    // own (a paste, a cut, another editor's version).
    change(text: string, at: number, alone = false) {
      // setText reports its change afterwards: the text an undo put back is no new edit. The same
      // text with the cursor elsewhere is a jump (an arrow, a click): the next edit starts a step.
      if (text === last) {
        if (at !== lastCursor) {
          seal()
          lastCursor = baseCursor = at
        }
        return
      }
      const d = diffOf(last, text, at)
      const kind: Kind = d.removed === '' ? 'insert' : d.inserted === '' ? 'delete' : 'replace'
      // Typing goes on at the cursor; backspace ends there, delete starts there.
      const inPlace = kind === 'insert' ? d.at === lastCursor : kind === 'delete' && (d.at === lastCursor || d.at + d.removed.length === lastCursor)
      const t = now()
      if (alone || kind === 'replace' || !inPlace || kind !== openKind || t - lastAt >= PAUSE_MS) seal()
      // A new step's cursor before is where this edit was made.
      if (base === last) baseCursor = lastCursor >= d.at && lastCursor <= d.at + d.removed.length ? lastCursor : d.at + d.removed.length
      last = text
      lastCursor = at
      lastAt = t
      openKind = kind
      redos = []
      version++
      if (alone || kind === 'replace' || (kind === 'insert' && d.inserted.length === 1 && /\s/.test(d.inserted))) seal()
    },
    // The text before the last step, or undefined when there's none.
    undo(): Restore | undefined {
      seal()
      const step = undos.pop()
      if (!step) return undefined
      redos.push(step)
      return restore(apply(last, step.at, step.inserted, step.removed), step.cursorBefore)
    },
    redo(): Restore | undefined {
      const step = redos.pop()
      if (!step) return undefined
      undos.push(step)
      return restore(apply(last, step.at, step.removed, step.inserted), step.cursorAfter)
    },
    // How many steps undo can take, and how many characters the history holds.
    get steps() {
      return undos.length + (base === last ? 0 : 1)
    },
    get version() {
      return version
    },
    get held() {
      return [...undos, ...redos].reduce((sum, step) => sum + step.removed.length + step.inserted.length, 0)
    },
  }
}
