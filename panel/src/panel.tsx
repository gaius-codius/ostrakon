import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { type Ctx, type Line, PROPOSED, UNFILED, ageOf, freshPane, groupLabel, labelsOf, linesOf, oneLine } from '../../plugin/src/model'
import { COLOUR, GLYPH, colourOf } from '../../plugin/src/ui/look'
import type { Note, NoteStatus } from '../../plugin/types'
import { type Board, Refused, change, jot, notesOf, put, threadOf } from './api'

const POLL_MS = 2000
const TOAST_MS = 6000
// Long enough to finish the message and send it: outside Claude, marking it sent comes after that.
const PUT_TOAST_MS = 60_000

type NoteLine = Extract<Line, { kind: 'note' }>
type GroupLine = Extract<Line, { kind: 'group' }>
// `ids`: the notes it's about, for one that goes once they have.
type Toast = { text: string; label?: string; act?: () => void; ids?: string[] }

// Kept for the thread: T3 gives the page the keyboard by loading it again, and opens a new tab each
// time the action runs (SPEC §9.8). Nothing typed or picked may be lost to either.
const keptAt = (name: string) => `ostrakon.${location.pathname}.${name}`
const useKept = <T,>(name: string, first: T) => {
  const [value, setValue] = useState<T>(() => {
    try {
      const kept = localStorage.getItem(keptAt(name))
      return kept === null ? first : (JSON.parse(kept) as T)
    } catch {
      return first
    }
  })
  const blank = JSON.stringify(first)
  useEffect(() => {
    const now = JSON.stringify(value)
    // Threads come and go: one with nothing to keep leaves nothing behind.
    if (now === blank) localStorage.removeItem(keptAt(name))
    else localStorage.setItem(keptAt(name), now)
  }, [name, value, blank])
  return [value, setValue] as const
}

// For every thread, and only when it's all projects: this project is where a panel starts, as in the pane (SPEC §4.2).
const SCOPE = 'ostrakon.scope'
type Scope = 'project' | 'all'

const Icon = ({ children }: { children: ReactNode }) => (
  <svg
    width='16'
    height='16'
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth='1.8'
    strokeLinecap='round'
    strokeLinejoin='round'
    aria-hidden='true'
  >
    {children}
  </svg>
)
const ICONS = {
  put: <path d='M20 5v7a3 3 0 0 1-3 3H5M9 11l-4 4 4 4' />,
  edit: <path d='M4 20h4L19 9l-4-4L4 16z' />,
  copy: <path d='M9 11a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2zM5 15V6a2 2 0 0 1 2-2h8' />,
  archive: <path d='M4 8h16v11H4zM3 4h18v4H3zM10 12h4' />,
  search: <path d='M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zM20 20l-4.9-4.9' />,
}

const KEYS: [string, string][] = [
  ['j k ↑ ↓', 'move'],
  ['1–9', 'jump to a note'],
  ['g', 'top, then bottom'],
  ['⏎', 'read the whole note'],
  ['t', 'put in message'],
  ['v', 'pick'],
  ['b', 'put the picked notes in the message'],
  ['x', 'clear picks'],
  ['e', 'edit (⏎ saves, shift+⏎ new line)'],
  ['d', 'archive'],
  ['u', 'undo'],
  ['y', 'copy'],
  ['a r', 'keep or dismiss a proposed note'],
  ['z', 'fold'],
  ['f ctrl+f', 'search'],
  ['n ctrl+n', 'new note'],
  ['ctrl+s', 'all projects, or only this one'],
  ['esc', 'back'],
]

const copy = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

// The text with what the search matched marked. `hits` index the note's text on one line.
const Marked = ({ text, hits }: { text: string; hits: number[] }) => {
  if (hits.length === 0) return text
  const line = oneLine(text)
  const at = new Set(hits)
  const parts: { text: string; isHit: boolean; from: number }[] = []
  for (let i = 0; i < line.length; i++) {
    const last = parts.at(-1)
    if (last && last.isHit === at.has(i)) last.text += line[i]
    else parts.push({ text: line[i] ?? '', isHit: at.has(i), from: i })
  }
  return parts.map(part => (part.isHit ? <mark key={part.from}>{part.text}</mark> : part.text))
}

const Editor = ({ id, note, onSave, onCancel }: { id: string; note: Note; onSave: (text: string) => void; onCancel: () => void }) => {
  const [draft, setDraft] = useKept(`edit.${id}`, note.text)
  const end = (done: () => void) => {
    done()
    localStorage.removeItem(keptAt(`edit.${id}`))
  }
  return (
    <div className='edit'>
      <textarea
        // biome-ignore lint/a11y/noAutofocus: opened by the person's own key or click
        autoFocus
        aria-label='Edit note'
        value={draft}
        onFocus={event => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          // As in the pane: back keeps the draft for the next `e`.
          if (event.key === 'Escape') onCancel()
          else if (event.key === 'Enter' && !event.shiftKey) onSave(draft)
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      />
      <div className='buttons'>
        <button type='button' className='quiet' onClick={() => end(onCancel)}>
          Cancel
        </button>
        <button type='button' className='primary' disabled={draft.trim() === ''} onClick={() => onSave(draft)}>
          Save
        </button>
      </div>
    </div>
  )
}

const Panel = ({ thread, board, refresh }: { thread: string; board: Board; refresh: () => Promise<void> }) => {
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<Scope | null>(() => (localStorage.getItem(SCOPE) === 'all' ? 'all' : null))
  const [draft, setDraft] = useKept('draft', '')
  const [picks, setPicks] = useKept<string[]>('picks', [])
  const [folded, setFolded] = useKept<string[]>('folded', [])
  const [cursor, setCursor] = useKept<string | null>('cursor', null)
  const [opened, setOpened] = useState<string | null>(null)
  const [editing, setEditing] = useKept<string | null>('editing', null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [isSheet, setSheet] = useState(false)
  const undo = useRef<(() => void) | null>(null)
  const isBusy = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const capture = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const { notes, project } = board
  const ctx: Ctx = useMemo(() => {
    const projects = new Map([[project.key, project]])
    for (const note of notes) if (note.project && !projects.has(note.project.key)) projects.set(note.project.key, note.project)
    return { now: Date.now(), current: project, labels: labelsOf([...projects.values()]) }
  }, [notes, project])
  // An edit still open from before a reload may be of another project's note: it stays on the list.
  const edited = notes.find(note => note.id === editing)
  const isElsewhere = edited !== undefined && edited.project?.key !== project.key
  const scope: Scope = chosen ?? (query.trim() !== '' || isElsewhere ? 'all' : 'project')
  const lines = useMemo(() => linesOf(ctx, { ...freshPane(), scope, query, folded }, notes, []), [ctx, scope, query, folded, notes])
  const rows = lines.filter((line): line is NoteLine => line.kind === 'note')
  // Headings are selected too, as in the pane, so a folded group can be opened again.
  const stops = lines.filter((line): line is NoteLine | GroupLine => line.kind === 'note' || (line.kind === 'group' && !line.isBare))
  const found = stops.findIndex(stop => stop.key === cursor)
  // A note that left the list: the line that took its place, or the last. At first, the first note.
  const place = useRef(1)
  const at = found >= 0 ? found : Math.min(place.current, stops.length - 1)
  const selected = stops[at]
  useEffect(() => {
    place.current = Math.max(0, at)
  }, [at])
  const picked = picks.filter(id => notes.some(note => note.id === id))

  // When the selection moves, not on every poll.
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [selected?.key])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.ids ? PUT_TOAST_MS : TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])

  const isDone = toast?.ids !== undefined && !toast.ids.some(id => notes.some(note => note.id === id))
  useEffect(() => {
    if (isDone) setToast(null)
  }, [isDone])

  // One at a time, so a key held down can't act twice on one note.
  const run = async (work: () => Promise<Toast | undefined>) => {
    if (isBusy.current) return
    isBusy.current = true
    try {
      const said = await work()
      if (said) setToast(said)
    } catch (error) {
      setToast({ text: error instanceof Refused ? error.message : 'ostrakon isn’t running. Run the Notes action again' })
    } finally {
      isBusy.current = false
      await refresh()
    }
  }
  const setStatus = (targets: Note[], status: NoteStatus, text: string) =>
    run(async () => {
      const changed: { before: Note; after: Note }[] = []
      for (const before of targets) changed.push({ before, after: (await change(thread, before, { status })).note })
      const act = () =>
        run(async () => {
          undo.current = null
          for (const { before, after } of changed) await change(thread, after, { status: before.status })
          return { text: 'Undone' }
        })
      undo.current = act
      setPicks(picks.filter(id => !targets.some(note => note.id === id)))
      return { text, label: 'Undo', act }
    })
  const putIn = (targets: Note[]) =>
    run(async () => {
      let isAsked = false
      try {
        const { link } = await put(
          thread,
          targets.map(note => note.id),
        )
        // T3 Code is on another computer than the notes: only this page can open it there, and T3 asks first.
        if (link !== undefined) location.assign(link)
        isAsked = link !== undefined
      } catch (error) {
        if (!(error instanceof Refused) || error.prompt === undefined) throw error
        return { text: `${error.message}. ${(await copy(error.prompt)) ? 'Copied: paste it instead' : 'Couldn’t copy'}` }
      }
      setPicks([])
      return {
        text: isAsked ? 'Choose Open, and T3 Code puts it in the message' : 'Passed to T3 Code. shift+f6 goes to it',
        label: 'Mark sent',
        act: () => setStatus(targets, 'sent', 'Marked sent'),
        ids: targets.map(note => note.id),
      }
    })
  const putPicked = () => putIn(picked.flatMap(id => notes.filter(note => note.id === id)))
  const copyNote = async (note: Note) => setToast({ text: (await copy(note.text)) ? 'Copied' : 'Couldn’t copy' })
  const pick = (id: string) => setPicks(picks.includes(id) ? picks.filter(other => other !== id) : [...picked, id])
  const fold = (group: string) => {
    setCursor(`group:${group}`)
    setFolded(folded.includes(group) ? folded.filter(other => other !== group) : [...folded, group])
  }
  // Not while a note is edited, as in the pane: it could leave the list.
  const flipScope = () => {
    if (edited) return
    const next = scope === 'project' ? 'all' : 'project'
    setChosen(next)
    if (next === 'all') localStorage.setItem(SCOPE, next)
    else localStorage.removeItem(SCOPE)
    // The first note, when the selected one isn't on the new list.
    place.current = 1
  }
  const saveEdit = (note: Note, text: string) =>
    run(async () => {
      if (text !== note.text) await change(thread, note, { text })
      localStorage.removeItem(keptAt(`edit.${note.id}`))
      setEditing(null)
      return undefined
    })
  const saveNew = () =>
    run(async () => {
      if (draft.trim() === '') return undefined
      const { note } = await jot(thread, draft)
      setDraft('')
      setCursor(note.id)
      return { text: `${GLYPH.saved} saved to ${project.name}` }
    })

  // The pane's keys (SPEC §4.5).
  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.altKey || event.isComposing) return
    const { key } = event
    const target = event.target as HTMLElement
    const act = event.ctrlKey ? chordOf(key) : target.closest('input, textarea') ? undefined : actOf(key, target)
    if (!act) return
    event.preventDefault()
    act()
  }
  const toField = (field: { current: HTMLInputElement | null }) => () => {
    setSheet(false)
    field.current?.focus()
  }
  const chordOf = (key: string) => (key === 'f' ? toField(search) : key === 'n' ? toField(capture) : key === 's' ? flipScope : undefined)
  const actOf = (key: string, target: HTMLElement): (() => unknown) | undefined => {
    if (isSheet) return key === 'i' || key === 'Escape' ? () => setSheet(false) : undefined
    // A focused button keeps its own Enter and Space.
    if (target.closest('button') && (key === 'Enter' || key === ' ')) return undefined
    const move = (to: number) => () => setCursor(stops[(to + stops.length) % Math.max(1, stops.length)]?.key ?? null)
    switch (key) {
      case 'j':
      case 'ArrowDown':
        return move(at + 1)
      case 'k':
        return move(at - 1)
      case 'ArrowUp':
        return at <= 0 ? toField(search) : move(at - 1)
      case 'g':
        return move(at === 0 ? -1 : 0)
      case 'f':
      case '/':
        return toField(search)
      case 'n':
        return toField(capture)
      case 'i':
        return () => setSheet(true)
      case 'x':
        return () => setPicks([])
      case 'u':
        return () => undo.current?.()
      case 'b':
        return picked.length > 0 ? putPicked : undefined
      case 'z':
        return selected && (() => fold(selected.group))
      case 'Escape':
        if (opened !== null) return () => setOpened(null)
        return toast?.ids ? () => setToast(null) : toField(search)
    }
    if (/^[1-9]$/.test(key)) {
      const to = rows[Number(key) - 1]
      return to && (() => setCursor(to.key))
    }
    if (selected?.kind === 'group') return key === 'Enter' ? () => fold(selected.group) : undefined
    const note = selected?.note
    if (!note) return undefined
    const isProposed = note.status === 'proposed'
    switch (key) {
      case 'Enter':
        return () => setOpened(opened === note.id ? null : note.id)
      case 't':
        return () => putIn([note])
      case 'v':
        return () => pick(note.id)
      case 'y':
        return () => copyNote(note)
      case 'e':
        return isProposed ? undefined : () => setEditing(note.id)
      case 'd':
        return isProposed ? undefined : () => setStatus([note], 'archived', 'Archived')
      case 'a':
        return isProposed ? () => setStatus([note], 'open', 'Kept') : undefined
      case 'r':
        return isProposed ? () => setStatus([note], 'dismissed', 'Dismissed') : undefined
    }
    return undefined
  }
  // On every draw: the keys act on what's drawn now.
  useEffect(() => {
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })
  const inField = (event: ReactKeyboardEvent<HTMLInputElement>, acts: Record<string, () => void>) => {
    const act = event.nativeEvent.isComposing ? undefined : acts[event.key]
    if (!act) return
    event.preventDefault()
    act()
  }
  const toList = () => {
    search.current?.blur()
    setCursor(rows[0]?.key ?? null)
  }

  const row = ({ note, hits }: NoteLine) => {
    if (editing === note.id)
      return (
        <li key={note.id}>
          <Editor id={note.id} note={note} onSave={text => saveEdit(note, text)} onCancel={() => setEditing(null)} />
        </li>
      )
    const isPicked = picks.includes(note.id)
    const isProposed = note.status === 'proposed'
    return (
      <li key={note.id} aria-current={selected?.key === note.id || undefined}>
        <button type='button' className='pick' aria-pressed={isPicked} aria-label={`Pick ${oneLine(note.text).slice(0, 60)}`} onClick={() => pick(note.id)}>
          <i>
            {isPicked && (
              <svg width='10' height='10' viewBox='0 0 10 10' fill='none' stroke='currentColor' strokeWidth='2' aria-hidden='true'>
                <path d='M2 5l2 2 4-4' />
              </svg>
            )}
          </i>
        </button>
        <button
          type='button'
          className={opened === note.id ? 'text full' : 'text'}
          aria-expanded={opened === note.id}
          onClick={event => {
            // The keys act on the note, not on this button.
            event.currentTarget.blur()
            setCursor(note.id)
            setOpened(opened === note.id ? null : note.id)
          }}
        >
          <Marked text={note.text} hits={hits} />
        </button>
        <div className='meta'>
          <span>{ageOf(note.updated, ctx.now)}</span>
          {note.by === 'claude' && !isProposed && <span className='claude'>{GLYPH.claude} from Claude</span>}
          {isProposed && note.project && <span className='name'>{ctx.labels.get(note.project.key) ?? note.project.name}</span>}
          <div className='acts'>
            {isProposed ? (
              <>
                <button type='button' className='word' title='Keep (a)' onClick={() => setStatus([note], 'open', 'Kept')}>
                  Keep
                </button>
                <button type='button' className='word' title='Dismiss (r)' onClick={() => setStatus([note], 'dismissed', 'Dismissed')}>
                  Dismiss
                </button>
              </>
            ) : (
              <>
                <button type='button' className='put' aria-label='Put in message' title='Put in message (t)' onClick={() => putIn([note])}>
                  <Icon>{ICONS.put}</Icon>
                </button>
                <button type='button' aria-label='Edit' title='Edit (e)' onClick={() => setEditing(note.id)}>
                  <Icon>{ICONS.edit}</Icon>
                </button>
                <button type='button' aria-label='Copy' title='Copy (y)' onClick={() => copyNote(note)}>
                  <Icon>{ICONS.copy}</Icon>
                </button>
                <button type='button' aria-label='Archive' title='Archive (d)' onClick={() => setStatus([note], 'archived', 'Archived')}>
                  <Icon>{ICONS.archive}</Icon>
                </button>
              </>
            )}
          </div>
        </div>
      </li>
    )
  }

  const here = scope === 'project' ? ` in ${project.name}` : ''
  const groups = stops.filter((line): line is GroupLine => line.kind === 'group')
  return (
    <>
      <header>
        <div className='field'>
          <Icon>{ICONS.search}</Icon>
          <input
            ref={search}
            value={query}
            placeholder='Search notes'
            aria-label='Search notes'
            spellCheck={false}
            onChange={event => {
              setQuery(event.target.value)
              setCursor(null)
              place.current = 1
            }}
            onKeyDown={event => inField(event, { Enter: toList, ArrowDown: toList, Escape: () => (query === '' ? search.current?.blur() : setQuery('')) })}
          />
          <kbd>f</kbd>
        </div>
        <div className='field'>
          <input
            ref={capture}
            value={draft}
            placeholder={`A note… saves to ${project.name}`}
            aria-label={`New note, saves to ${project.name}`}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => inField(event, { Enter: saveNew, Escape: () => search.current?.focus() })}
          />
          <kbd>n</kbd>
        </div>
        {board.problems > 0 && (
          <p className='problem' role='status'>
            {board.problems === 1 ? '1 unreadable file' : `${board.problems} unreadable files`}
          </p>
        )}
      </header>
      <main ref={list}>
        {groups.map(group => (
          <section key={group.key}>
            <h2 aria-current={selected?.key === group.key || undefined}>
              <button type='button' aria-expanded={!group.isFolded} onClick={() => fold(group.group)}>
                {group.group === PROPOSED ? (
                  <span className='claude'>{GLYPH.claude}</span>
                ) : (
                  <i className={group.group === UNFILED ? 'dot ring' : 'dot'} data-colour={colourName(group.project?.key ?? null, project.key)} />
                )}
                <span className='name'>{group.group === PROPOSED ? 'Proposed by Claude' : groupLabel(ctx, group)}</span>
                <span className='count'>{group.count}</span>
                {group.group === project.key && <span className='here'>this project</span>}
                {group.isFolded && <span className='fold'>›</span>}
              </button>
            </h2>
            {!group.isFolded && <ul>{rows.filter(line => line.group === group.group).map(row)}</ul>}
          </section>
        ))}
        {groups.length === 0 && (
          <div className='empty'>
            <h2>{query.trim() === '' ? `Nothing open${here}` : `No open notes${here} match “${query.trim()}”`}</h2>
            <p>{query.trim() === '' ? 'Write a note above, or send // and a note in a Claude thread.' : 'Archived and sent notes aren’t searched.'}</p>
          </div>
        )}
      </main>
      {picked.length > 0 && (
        <footer>
          <span>{picked.length} picked</span>
          <button type='button' className='quiet' onClick={() => setPicks([])}>
            Clear
          </button>
          <button type='button' className='primary' onClick={putPicked}>
            Put in message
          </button>
        </footer>
      )}
      {isSheet && (
        <section className='sheet' aria-label='Keys'>
          <h2>Keys</h2>
          <dl>
            {KEYS.map(([key, does]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{does}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <nav>
        <button
          type='button'
          disabled={edited !== undefined}
          onClick={event => {
            event.currentTarget.blur()
            flipScope()
          }}
        >
          <kbd>ctrl+s</kbd> {scope === 'project' ? 'all projects' : 'this project'}
        </button>
        <button type='button' aria-expanded={isSheet} onClick={() => setSheet(!isSheet)}>
          <kbd>i</kbd> {isSheet ? 'close keys' : 'keys'}
        </button>
      </nav>
      <div className='toasts' role='status'>
        {toast && (
          <div className='toast'>
            <span>{toast.text}</span>
            {toast.act && (
              <button type='button' onClick={toast.act}>
                {toast.label}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// The palette's name for a project, which panel.css colours for light and dark.
const colourName = (key: string | null, current: string) => {
  if (key === null) return undefined
  const colour = colourOf(key, current, 'dark')
  return COLOUR.palette.find(entry => entry.dark === colour)?.name ?? 'accent'
}

const App = () => {
  const [thread, setThread] = useState<string>()
  const [board, setBoard] = useState<Board>()
  const [why, setWhy] = useState<Refused | Error>()
  const refresh = useCallback(async () => {
    try {
      const id = await threadOf()
      const next = await notesOf(id)
      setThread(id)
      // The same notes draw nothing again.
      setBoard(last => (JSON.stringify(last) === JSON.stringify(next) ? last : next))
      setWhy(undefined)
    } catch (error) {
      setWhy(error instanceof Error ? error : new Error(String(error)))
    }
  }, [])
  useEffect(() => {
    let timer = 0
    let isOver = false
    const refreshSeen = async () => {
      if (document.visibilityState === 'visible') await refresh()
    }
    const poll = async () => {
      await refreshSeen()
      if (!isOver) timer = window.setTimeout(poll, POLL_MS)
    }
    // The first time even while hidden, so the panel is never shown blank.
    void refresh().then(poll)
    document.addEventListener('visibilitychange', refreshSeen)
    return () => {
      isOver = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshSeen)
    }
  }, [refresh])
  const isLost = why instanceof Refused && (why.status === 401 || why.status === 404)
  if (isLost)
    return (
      <div className='empty'>
        <h2>{why.status === 401 ? 'This address has no key, or an old one' : 'This page isn’t tied to a thread'}</h2>
        <p>
          {why.status === 401
            ? 'On the computer this thread runs on, run ostrakon t3 --setup. Put the preview URL it prints in the T3 Code action.'
            : 'Close this tab and run the Notes action in the thread.'}
        </p>
      </div>
    )
  if (!thread || !board) return why ? <Trouble why={why} /> : null
  return (
    <>
      {why && <Trouble why={why} />}
      <Panel thread={thread} board={board} refresh={refresh} />
    </>
  )
}
const Trouble = ({ why }: { why: Error }) => (
  <p className='problem' role='alert'>
    {why instanceof Refused ? why.message : 'ostrakon isn’t running. Run the Notes action again.'}
  </p>
)

// Without it (a browser that refuses), only the first open after a restart needs a second try.
navigator.serviceWorker?.register('/sw.js').catch(() => {})
const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
