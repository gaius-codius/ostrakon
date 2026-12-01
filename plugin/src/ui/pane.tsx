import type { Elements } from 'claude-code'

import type { Note, NoteProblem, NoteProject, PaneState } from '../../types'
import type { Action, Ctx, Focus, Key, Line, Page } from '../model'
import {
  ageOf,
  cells,
  cut,
  cutLine,
  fitFooter,
  fitStatuses,
  footerPairs,
  statusRoom,
  groupLabel,
  isSheetPair,
  labelOf,
  sheetLines,
  uniqueKeys,
  wrap,
} from '../model'
import { CHORD, COLOUR, GLYPH, SHARD, TEXT, WIDTH, colourOf } from './look'
import type { Tone } from './look'

// The launcher pane's drawing (SPEC §4). Pure: it gets the elements, a computed view and the
// handlers, and returns the tree. Everything that touches the engine lives in hooks/register.tsx.

type E = Elements['terminal']

export type Handlers = {
  action: (action: Action) => void
  // Returns the open, as the band's opener does: the press waits for it.
  switchKeys: () => Promise<unknown>
  digit: (n: number) => void
  pressSlot: (slot: number) => void
  searchInput: (value: string) => void
  searchSubmit: (value: string) => void
  captureInput: (value: string) => void
  captureSubmit: (value: string) => void
  targetInput: (value: string) => void
  targetSubmit: (value: string) => void
  targetPick: (value: string) => void
  editInput: (value: string) => void
  editSubmit: (value: string) => void
  editCancel: () => void
  moveInput: (value: string) => void
  moveSubmit: (value: string) => void
  movePick: (value: string) => void
}

export type PaneView = {
  ctx: Ctx
  pane: PaneState
  focus: Focus
  isInline: boolean
  width: number
  lines: Line[]
  page: Page
  // The note the preview shows: the selected one, or the top result while typing.
  preview: Note | undefined
  keys: Key[]
  problems: NoteProblem[]
  // Notes counted for the header: open in scope, and the total the query looked through.
  counts: { shown: number; total: number; searched: number }
  picksHidden: number
  bundle: Note[]
  // The note open in the reader; undefined off it, or once the note is gone.
  reading: Note | undefined
  projects: NoteProject[]
  captureLabel: string
  // What capture's target picker offers for what's typed, first the one Enter picks.
  targets: { value: string; label: string }[]
  // What the move picker offers for what's typed, the same way; the note's own place left out.
  places: { value: string; label: string }[]
  showLegend: boolean
  // The rows the engine gives the pane's body.
  bodyRows: number
  // One status each for the hub and the mirror: `hub offline · 3 queued` while a configured hub
  // can't be reached, or `hub refused: <reason> · 1 queued` while it refuses a note (SPEC §9.4);
  // then `refused edit kept as a new note` while one is. Empty while all is well.
  syncStatus: string[]
  // `0.10.0 out · ostrakon update` or `restart to use 0.10.0` (src/update.ts); empty otherwise.
  updateNotice: string
  // How the person's theme draws project colours.
  tone: Tone
}

export const SEARCH_KEY = 'q'
export const CAPTURE_KEY = 'capture'
export const EDIT_KEY = 'edit'
export const SEND_KEY = 'bundle-send'
export const MOVE_KEY = 'move'
// The reader's stop, where the ring rests, and its edges above and below it: the ring landing on
// an edge (↑ or ↓) scrolls a line and goes back to the stop.
export const READ_KEY = 'read'
export const READ_UP_KEY = 'read-up'
export const READ_DOWN_KEY = 'read-down'
export const TARGET_KEY = 'target'
export const slotKey = (slot: number) => `slot-${slot}`
// Capture's target picker draws its projects as rows the ring stops on: ↓ from the field, ↑ and ↓
// between them, Enter on one picks it.
export const PLACE_PREFIX = 'place-'
export const placeKey = (row: number) => `${PLACE_PREFIX}${row}`
export const UP_KEY = 'more-up'
export const DOWN_KEY = 'more-down'
export const LAYER_PREFIX = 'key-'
// The key sheet's `i` in the action layer: opened from a text field, the sheet takes the keys here.
export const SHEET_KEY = `${LAYER_PREFIX}i`
export const FOOTER_KEY = 'footer'

const markerOf = (note: Note, pane: PaneState): [string, string | undefined] => {
  if (pane.picks.length > 0) return pane.picks.includes(note.id) ? [GLYPH.picked, COLOUR.accent] : [GLYPH.unpicked, COLOUR.history]
  if (note.status === 'sent') return [GLYPH.sent, COLOUR.history]
  if (note.status === 'archived') return [GLYPH.archived, COLOUR.history]
  if (note.by === 'claude') return [GLYPH.claude, COLOUR.accent]
  if (note.by === 'phone') return [GLYPH.phone, undefined]
  return [' ', undefined]
}

const Hits = ({ el, text, hits, isDim }: { el: E; text: string; hits: number[]; isDim: boolean }) => {
  const { Text } = el
  if (hits.length === 0) return <Text dimColor={isDim}>{text}</Text>
  const marks = new Set(hits)
  const runs: [string, boolean][] = []
  for (let i = 0; i < text.length; i++) {
    const isHit = marks.has(i)
    const last = runs[runs.length - 1]
    if (last && last[1] === isHit) last[0] += text[i]
    else runs.push([text[i] ?? '', isHit])
  }
  return (
    <Text dimColor={isDim}>
      {runs.map(([part, isHit]) =>
        isHit ? (
          <Text bold color={COLOUR.accent}>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

// A row's focus target: a one-space Button in column 0 that the ring inverts. While the move
// picker or the edit card has the ring, the rows draw a plain space instead. The terminal keeps
// the ring at its place among the controls across a redraw, so a row added or dropped above them
// (a poll, a sync) would otherwise leave the ring on a row: the picker closed and what was typed
// in it gone, or the card's typing going to the list.
const Target = ({ el, view, id, isDim, onPress }: { el: E; view: PaneView; id: string; isDim?: boolean; onPress: () => void }) => {
  const { Button, Text } = el
  const isHeld = view.pane.mode === 'move' || view.pane.mode === 'edit'
  return isHeld ? <Text> </Text> : <Button key={id} plain dimColor={isDim} label=' ' onPress={onPress} />
}

// A note sits indented under its heading, which names its project.
const NOTE_INDENT = 2
// The column a note row's text starts in: the focus target, the indent, the number and the marker.
export const TEXT_COLUMN = WIDTH.lead + NOTE_INDENT

const NoteRow = ({ el, view, line, slot, handlers }: { el: E; view: PaneView; line: Extract<Line, { kind: 'note' }>; slot: number; handlers: Handlers }) => {
  const { Box, Text } = el
  const { note } = line
  const { pane, ctx } = view
  const isSelected = (view.focus.kind === 'line' || view.focus.kind === 'move') && pane.cursor === note.id
  const number = view.page.numbers.get(note.id)
  const isHistory = note.status === 'sent' || note.status === 'archived'
  const [marker, markerColour] = markerOf(note, pane)
  const right = 1 + WIDTH.age
  const textWidth = view.width - TEXT_COLUMN - right
  const text = cutLine(note.text, textWidth)
  return (
    <Box key={`row-${slot}`} width={view.width} backgroundColor={isSelected ? COLOUR.band : undefined}>
      <Target el={el} view={view} id={slotKey(slot)} onPress={() => handlers.pressSlot(slot)} />
      <Text>{' '.repeat(NOTE_INDENT)}</Text>
      {number !== undefined ? (
        <Text color={isSelected ? undefined : COLOUR.accent} bold>
          {String(number)}
        </Text>
      ) : (
        <Text dimColor>{GLYPH.pastNine}</Text>
      )}
      <Text color={markerColour}> {marker} </Text>
      <Box width={textWidth}>
        <Hits el={el} text={text} hits={line.hits.filter(at => at < text.length)} isDim={isHistory} />
      </Box>
      <Text> </Text>
      <Text dimColor>{ageOf(note.updated, ctx.now).padStart(WIDTH.age)}</Text>
    </Box>
  )
}

const GroupRow = ({ el, view, line, slot, handlers }: { el: E; view: PaneView; line: Extract<Line, { kind: 'group' }>; slot: number; handlers: Handlers }) => {
  const { Box, Text } = el
  const isSelected = view.focus.kind === 'line' && view.pane.cursor === line.key
  // A heading reads apart from its notes: dot and dim name at the left edge, the notes indented
  // below. Only proposed and the current project are bold accent.
  const isProposed = line.group === 'proposed'
  const isAccent = isProposed || (line.project !== null && line.project.key === view.ctx.current.key)
  const mark = isProposed ? GLYPH.claude : line.project === null ? GLYPH.unfiledDot : GLYPH.dot
  return (
    <Box key={`row-${slot}`} width={view.width} backgroundColor={isSelected ? COLOUR.band : undefined}>
      <Target el={el} view={view} id={slotKey(slot)} onPress={() => handlers.pressSlot(slot)} />
      <Text color={isProposed ? COLOUR.accent : colourOf(line.project?.key ?? null, view.ctx.current.key, view.tone)}>{mark} </Text>
      <Text color={isAccent ? COLOUR.accent : undefined} bold={isAccent} dimColor={!isAccent}>
        {cut(groupLabel(view.ctx, line), WIDTH.label)}
      </Text>
      {line.isFolded && <Text dimColor> {GLYPH.folded}</Text>}
      <Box flexGrow={1} />
      {(line.count > 0 || line.group === view.ctx.current.key) && <Text dimColor>{String(line.count)}</Text>}
    </Box>
  )
}

const ProblemRow = ({
  el,
  view,
  line,
  slot,
  handlers,
}: {
  el: E
  view: PaneView
  line: Extract<Line, { kind: 'problem' }>
  slot: number
  handlers: Handlers
}) => {
  const { Box, Text } = el
  const isSelected = view.focus.kind === 'line' && view.pane.cursor === line.key
  return (
    <Box key={`row-${slot}`} width={view.width} backgroundColor={isSelected ? COLOUR.band : undefined}>
      <Target el={el} view={view} id={slotKey(slot)} onPress={() => handlers.pressSlot(slot)} />
      <Text color={COLOUR.problem} bold>
        {GLYPH.problem} {line.count} unreadable file{line.count === 1 ? '' : 's'}
      </Text>
      <Text dimColor> · ⏎ details</Text>
    </Box>
  )
}

const Sentinel = ({ el, view, id, glyph, count, handlers }: { el: E; view: PaneView; id: string; glyph: string; count: number; handlers: Handlers }) => {
  const { Box, Text } = el
  return (
    <Box>
      <Target el={el} view={view} id={id} isDim onPress={() => handlers.action(id === UP_KEY ? 'up' : 'down')} />
      <Text dimColor>
        {glyph} {count} more
      </Text>
    </Box>
  )
}

// The search row's right side, within `room` cells. The scope always shows; inline, a selected
// row's meta leads it, dropping the path, then the age, then the branch to fit.
const rightText = (view: PaneView, room: number) => {
  const { pane, counts } = view
  const scope = pane.scope === 'project' ? 'this project' : 'all'
  const counted =
    pane.query.trim() === '' ? `${scope} · ${counts.total} open${pane.history ? ' + history' : ''}` : `${scope} · ${counts.shown} of ${counts.searched}`
  if (!(view.isInline && view.focus.kind === 'line' && view.preview)) return cut(counted, room)
  const { who, path, branch, age } = metaParts(view, view.preview)
  const mark = who === 'you' ? undefined : who
  const tries = [[mark, path, branch, age], [mark, branch, age], [mark, branch], [mark]]
  for (const parts of tries) {
    const text = [...parts, counted].filter(Boolean).join(' · ')
    if (cells(text) <= room) return text
  }
  return cut(counted, room)
}

// A query that matches nothing: Enter saves it as a note, so the field's "to list" would be wrong.
// Note rows only: a storage problem's row doesn't count as a match (searchSubmit saves past it).
const isNoMatch = (view: PaneView) => !view.lines.some(line => line.kind === 'note') && view.pane.query.trim() !== ''

// The search field's width: what the glyph and the right side leave, so the row never runs past
// the pane. Then the room its text has beside the cursor and the field's hint, which keeps its ⏎
// with no label.
const searchWidth = (view: PaneView) => Math.max(1, view.width - 2 - 1 - cells(rightText(view, Math.max(10, Math.floor(view.width / 2)))))
const searchRoom = (view: PaneView) => searchWidth(view) - 1 - cells(isNoMatch(view) ? ` ${GLYPH.enter}` : ` ${GLYPH.enter} ${TEXT.toList}`)

const SearchRow = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Text, Input } = el
  const isFocused = view.focus.kind === 'search' || view.focus.kind === 'empty'
  const right = rightText(view, Math.max(10, Math.floor(view.width / 2)))
  return (
    <Box width={view.width}>
      <Text color={isFocused ? COLOUR.accent : COLOUR.history} bold>
        {GLYPH.search}{' '}
      </Text>
      {/* An explicit width, as capture's: left to flex, the field's "⏎ to list" wraps onto a second row. */}
      <Box width={searchWidth(view)}>
        <Input
          key={SEARCH_KEY}
          placeholder={TEXT.placeholder}
          value={view.pane.drawn.q ?? undefined}
          submitLabel={isNoMatch(view) ? '' : TEXT.toList}
          autoFocus={view.pane.mode === 'browse' ? true : undefined}
          onInput={value => handlers.searchInput(value)}
          onSubmit={value => handlers.searchSubmit(value)}
        />
      </Box>
      <Box flexGrow={1} />
      <Text dimColor> {right}</Text>
    </Box>
  )
}

// A field being typed in sits between accent rules, the top one naming it: a multi-line field
// draws right only across the pane's whole width (SPEC §2.3), so it can't have a frame or a label
// beside it. Inline, there's only the top rule.
const Rule = ({ el, width, label, right }: { el: E; width: number; label?: string; right?: string }) => {
  const { Text } = el
  const lead = label === undefined ? '' : `${GLYPH.rule.repeat(2)} `
  const name = label === undefined ? '' : `${label} `
  // The right label gives up its end to fit, and goes when there's no room for it.
  const room = width - cells(lead) - cells(name) - 1 - 2 - 2
  const tail = right === undefined || room < 1 ? '' : ` ${cut(right, room)} `
  const end = tail === '' ? '' : GLYPH.rule.repeat(2)
  const fill = Math.max(0, width - cells(lead) - cells(name) - cells(tail) - cells(end))
  return (
    <Text>
      <Text color={COLOUR.accent} dimColor>
        {lead}
      </Text>
      <Text color={COLOUR.accent} bold>
        {name}
      </Text>
      <Text color={COLOUR.accent} dimColor>
        {GLYPH.rule.repeat(fill)}
      </Text>
      <Text color={COLOUR.accent}>{tail}</Text>
      <Text color={COLOUR.accent} dimColor>
        {end}
      </Text>
    </Text>
  )
}

// The rows a field takes: as many as its text wraps to beside the field's own hint, up to a few.
// Never fewer than two: a field of one row holds one line, so Shift+Enter would start none.
export const fieldRows = (text: string, width: number, isInline: boolean) => {
  const most = isInline ? WIDTH.fieldRowsInline : WIDTH.fieldRows
  return Math.min(most, Math.max(2, wrap(text, width - WIDTH.fieldHint, most).length))
}

// Docked, capture's field gives up rows before the footer does, down to two: its rules, the blank
// under them, capture's top padding and the footer take six rows, and the hint keeps one.
const captureRows = (view: { pane: PaneState; isInline: boolean; width: number; bodyRows: number }) => {
  const rows = fieldRows(view.pane.capture.draft, view.width, view.isInline)
  return view.isInline ? rows : Math.max(2, Math.min(rows, view.bodyRows - 7))
}

const CaptureRow = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Input } = el
  return (
    <Box flexDirection='column' width={view.width} flexShrink={0}>
      <Rule el={el} width={view.width} label={`${GLYPH.capture} ${TEXT.captureLabel}`} right={cut(view.captureLabel, WIDTH.label)} />
      <Box width={view.width}>
        <Input
          key={CAPTURE_KEY}
          placeholder='write a note'
          value={view.pane.drawn.capture ?? undefined}
          submitLabel=''
          rows={captureRows(view)}
          autoFocus
          onInput={value => handlers.captureInput(value)}
          onSubmit={value => handlers.captureSubmit(value)}
        />
      </Box>
      {!view.isInline && <Rule el={el} width={view.width} />}
    </Box>
  )
}

// Capture's target picker (ctrl+s) takes capture's place, between the same rules: typing narrows
// the projects under it, and Enter picks the first.
const TargetRow = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Input } = el
  return (
    <Box flexDirection='column' width={view.width} flexShrink={0}>
      <Rule el={el} width={view.width} label={`${GLYPH.capture} ${TEXT.targetLabel}`} />
      <Box width={view.width}>
        <Input
          key={TARGET_KEY}
          placeholder={TEXT.targetPlaceholder}
          value={view.pane.drawn.target ?? undefined}
          submitLabel=''
          autoFocus
          onInput={value => handlers.targetInput(value)}
          onSubmit={value => handlers.targetSubmit(value)}
        />
      </Box>
      {!view.isInline && <Rule el={el} width={view.width} />}
    </Box>
  )
}

type Picker = {
  options: { value: string; label: string }[]
  rows: number
  width: number
  now?: string
  paddingY?: number
  paddingLeft?: number
  height?: number
  // Rows the ring stops on, each picking its project on Enter; `at`, the row the ring is on.
  onPick?: (value: string) => void
  at?: number
}

// The projects a picker offers, as many as `rows` take: the one Enter picks in the accent (the
// first, or the row the ring is on); `now`, the one capture saves to, marked.
const Places = ({ el, options, rows, width, now, paddingY, paddingLeft, height, onPick, at }: Picker & { el: E }) => {
  const { Box, Button, Text } = el
  const shown = options.slice(0, Math.max(1, rows))
  const lead = onPick ? 2 : 0
  const room = width - lead - (now === undefined ? 0 : cells(' · now'))
  const chosen = at ?? 0
  return (
    <Box flexDirection='column' paddingY={paddingY} paddingLeft={paddingLeft} height={height} flexShrink={0}>
      {shown.length === 0 ? (
        <Text dimColor>{TEXT.noTarget}</Text>
      ) : (
        shown.map((option, i) => (
          <Box>
            {onPick && <Button key={placeKey(i)} plain label=' ' onPress={() => onPick(option.value)} />}
            {onPick && <Text> </Text>}
            <Text>
              <Text color={i === chosen ? COLOUR.accent : undefined} bold={i === chosen}>
                {cut(option.label, room)}
              </Text>
              {option.value === now && <Text dimColor> · now</Text>}
            </Text>
          </Box>
        ))
      )}
    </Box>
  )
}

const Targets = ({ el, view, rows, handlers }: { el: E; view: PaneView; rows: number; handlers: Handlers }) => (
  <Places
    el={el}
    options={view.targets}
    rows={rows - (view.isInline ? 0 : 2)}
    width={view.width - 8}
    now={view.pane.capture.target ?? view.ctx.current.key}
    paddingY={view.isInline ? 0 : 1}
    onPick={value => handlers.targetPick(value)}
    at={view.pane.capture.at}
  />
)

const metaParts = (view: PaneView, note: Note) => {
  const age = ageOf(note.updated, view.ctx.now)
  return {
    who: note.by === 'claude' ? `${GLYPH.claude} claude` : note.by === 'phone' ? 'phone' : 'you',
    path: note.project?.path ? note.project.path.replace(/^\/home\/[^/]+/, '~') : 'unfiled',
    branch: note.context.branch,
    age: age === 'now' ? 'just now' : `${age} ago`,
  }
}

// Within `width` cells: a long path is cut, then dropped, before the age is.
const metaOf = (view: PaneView, note: Note, width: number) => {
  const { who, path, branch, age } = metaParts(view, note)
  const rest = [who, branch, age].filter(Boolean).join(' · ')
  const room = width - cells(rest) - cells(' · ')
  if (room < 8) return cut(rest, width)
  return [who, cut(path, room), branch, age].filter(Boolean).join(' · ')
}

// Docked, the preview and the footer keep fixed heights, so the rows' window never changes size
// as the selection moves (and the footer doesn't jump).
export const PREVIEW_ROWS = 1 + WIDTH.previewLines + 1
export const FOOTER_ROWS = 1
// Docked in a body too short for the preview and three rows (one between the ↑ and ↓ counts)
// besides, the preview goes, as inline, so the footer stays on screen.
const hasPreview = (view: { isInline: boolean; bodyRows: number }) => !view.isInline && view.bodyRows >= 2 + PREVIEW_ROWS + 3 + 1 + FOOTER_ROWS
// The edit card is taller than its row by its rules (the bottom one docked only), its buttons and
// the field's rows past the first. Editing, the preview goes: the field holds the note's text.
const editRows = (view: Sized) => (view.isInline ? 1 : 2) + editFieldRows(view)
// Docked, the edit field gives up rows before the footer does, down to two: the header, ↑ and ↓
// above and below the card, its rules and buttons, and the footer take nine rows.
const editFieldRows = (view: Sized) => {
  const rows = view.pane.edit ? fieldRows(view.pane.edit.draft, view.width, view.isInline) : 2
  return view.isInline ? rows : Math.max(2, Math.min(rows, view.bodyRows - 9))
}
// The move picker lists places on as many rows as there are places, up to a few, and keeps them
// while typing narrows the list, so the rows above keep their window. In a short body the preview
// gives up text lines first, then the places give up rows, down to one.
const MOVE_PLACES = 5
type Sized = { pane: PaneState; bodyRows: number; isInline: boolean; projects: NoteProject[]; width: number }
const wantedPlaces = (view: Sized) => Math.max(1, Math.min(MOVE_PLACES, view.projects.length))
// Docked: the header, three rows, the field, the places, the preview's frame and the footer.
const movePreviewLines = (view: Sized) => Math.max(1, Math.min(WIDTH.previewLines, view.bodyRows - (2 + 3 + 1 + wantedPlaces(view) + 2 + 1 + FOOTER_ROWS)))
const placeRows = (view: Sized) => {
  const preview = hasPreview(view) ? 2 + movePreviewLines(view) : 0
  const chrome = view.isInline ? 1 + 3 + 1 + FOOTER_ROWS : 2 + 3 + 1 + preview + 1 + FOOTER_ROWS
  return Math.max(1, Math.min(wantedPlaces(view), view.bodyRows - chrome))
}
const previewLinesOf = (view: Sized) => {
  if (view.pane.mode === 'move') return movePreviewLines(view)
  return WIDTH.previewLines
}
const previewRows = (view: Sized) => 1 + previewLinesOf(view) + 1

// A query being typed, wrapped: the one-line search field cuts it off, so this is where it reads
// whole. Too long for `rows`, it shows its end (where the typing is), led by …
const draftLines = (text: string, width: number, rows: number) => {
  const lines = wrap(text, width)
  if (lines.length <= rows) return lines
  const tail = lines.slice(-rows)
  tail[0] = `${GLYPH.more}${cut(tail[0] ?? '', width - 1)}`
  return tail
}

const Preview = ({ el, view, note }: { el: E; view: PaneView; note: Note }) => {
  const { Box, Text } = el
  // Quoted: a dim bar down the left, the way the bundle shows what it will send. The bar sits
  // under the rows' text, so the preview reads as the selected row's.
  const width = Math.max(1, view.width - TEXT_COLUMN - 2)
  const rows = previewLinesOf(view)
  // One line past what shows says whether there's more, without wrapping the whole note.
  const lines = wrap(note.text, width, rows + 1)
  const shown = lines.slice(0, rows)
  // A last line that fills the width gives up its end to the … rather than run past it.
  if (lines.length > rows) shown[shown.length - 1] = cut(`${shown[shown.length - 1] ?? ''}${GLYPH.more}`, width)
  return (
    <Box flexDirection='column' width={view.width} height={previewRows(view)} paddingLeft={TEXT_COLUMN}>
      <Box height={1} />
      {shown.map(line => (
        <Text>
          <Text dimColor>{GLYPH.quote} </Text>
          {line === '' ? ' ' : line}
        </Text>
      ))}
      <Text dimColor>
        {GLYPH.quote} {metaOf(view, note, width)}
      </Text>
    </Box>
  )
}

const Footer = ({ el, view }: { el: E; view: PaneView }) => {
  const { Box, Text } = el
  const { pane, focus } = view
  const statuses: [string, string][] = []
  const picked = `${pane.picks.length} picked`
  if (pane.picks.length > 0 && focus.kind === 'line') statuses.push([`${picked}${view.picksHidden > 0 ? ` (${view.picksHidden} hidden)` : ''}`, COLOUR.accent])
  if (view.problems.length > 0 && focus.kind !== 'line')
    statuses.push([`${view.problems.length} unreadable file${view.problems.length === 1 ? '' : 's'}`, COLOUR.problem])
  for (const status of view.syncStatus) statuses.push([status, COLOUR.offline])
  // Last, so it gives way first; dim, with no colour: nothing is wrong (colour '' draws dim).
  if (view.updateNotice !== '') statuses.push([view.updateNotice, ''])
  // One line: as many actions as fit, the legend before any past the first WIDTH.footerPairs, and
  // `i keys` on the right.
  const all: [string, string][] = focus.kind === 'unfocused' ? TEXT.unfocused : footerPairs(view.keys)
  const keySheet = all.find(isSheetPair)
  // Statuses are cut, never wrapped, and leave room for `i keys` (two gaps: the spacer's and its own).
  const keysCells = keySheet ? 2 + cells(keySheet.join(' ')) : 0
  const fit = (list: [string, string][]) => fitStatuses(list, statusRoom(list, view.width, keysCells))
  // A sync status that loses its queued count to `(2 hidden)` gets it back: the picks say only `2 picked`.
  const counted = (list: [string, string][]) => list.filter(([text]) => / · \d+ queued$/.test(text)).length
  const full = fit(statuses)
  const short = statuses.map(([text, colour]): [string, string] => (text.startsWith(`${picked} (`) ? [picked, colour] : [text, colour]))
  const shown = counted(full) < counted(statuses) && counted(fit(short)) > counted(full) ? fit(short) : full
  const lead = shown.map(([text]) => text).join('  ')
  const legend: [string, string] | undefined = view.showLegend && !view.isInline ? [TEXT.legend, ''] : undefined
  // The spacer before `i keys` takes one more gap than fitFooter counts.
  const fitted = fitFooter(all, legend, lead, view.width - 2, WIDTH.footerPairs)
  const pairs = fitted.filter(pair => !isSheetPair(pair))
  const Pair = ({ pair: [key, label] }: { pair: [string, string] }) =>
    key === TEXT.legend ? (
      <Text dimColor>{key}</Text>
    ) : (
      <Text>
        <Text bold>{key}</Text>
        {label !== '' && <Text dimColor> {label}</Text>}
      </Text>
    )
  return (
    <Box key={FOOTER_KEY} flexDirection='column' width={view.width} flexShrink={0}>
      {!view.isInline && <Box height={1} />}
      <Box columnGap={2} width={view.width} height={FOOTER_ROWS}>
        {shown.map(([text, colour]) =>
          colour === '' ? (
            <Text dimColor>{text}</Text>
          ) : (
            <Text color={colour} bold>
              {text}
            </Text>
          ),
        )}
        {pairs.map(pair => (
          <Pair pair={pair} />
        ))}
        <Box flexGrow={1} />
        {keySheet && fitted.includes(keySheet) && <Pair pair={keySheet} />}
      </Box>
    </Box>
  )
}

// The keys no control shows: hidden Buttons whose hotkeys and chords the pane answers.
const ActionLayer = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Button } = el
  const keys = uniqueKeys(view.keys).filter(key => key.hotkey !== undefined || key.chord !== undefined)
  const digits = view.focus.kind === 'line' ? [...view.page.numbers.values()] : []
  // With a row or Button focused, a letter no Button answers would go to the prompt and take the
  // keyboard with it. Every other letter and digit is answered here and does nothing.
  const holdsKeys =
    view.focus.kind === 'line' ||
    view.focus.kind === 'bundle' ||
    view.focus.kind === 'read' ||
    view.focus.kind === 'sheet' ||
    (view.focus.kind === 'edit' && view.pane.focus === 'control') ||
    (view.focus.kind === 'target' && view.pane.capture.at !== undefined) ||
    (view.focus.kind === 'move' && view.pane.moveAt !== undefined)
  const taken = new Set([...keys.map(key => key.hotkey), ...digits.map(String)])
  const idle = holdsKeys ? [...'abcdefghijklmnopqrstuvwxyz0123456789'].filter(char => !taken.has(char)) : []
  return (
    <Box display='none'>
      {keys.map(key => (
        <Button
          key={`${LAYER_PREFIX}${key.hotkey ?? key.chord}`}
          plain
          hotkey={key.hotkey}
          action={key.chord}
          label={key.action}
          onPress={() => handlers.action(key.action)}
        />
      ))}
      {digits.map(n => (
        <Button key={`${LAYER_PREFIX}digit-${n}`} plain hotkey={String(n)} label={`row ${n}`} onPress={() => handlers.digit(n)} />
      ))}
      {/* ctrl+x s closes the pane from anywhere while it's mounted; the band (P3) opens it. */}
      <Button key={`${LAYER_PREFIX}toggle`} plain action={CHORD.toggle.action} label='toggle' onPress={() => handlers.action('toggle')} />
      {/* ctrl+x tab, from the pane or the prompt: the keyboard goes to the other. */}
      <Button key={`${LAYER_PREFIX}switch`} plain action={CHORD.switch.action} label='switch' onPress={() => handlers.switchKeys()} />
      {idle.map(char => (
        <Button key={`${LAYER_PREFIX}idle-${char}`} plain hotkey={char} label='' onPress={() => undefined} />
      ))}
    </Box>
  )
}

const Rows = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Text, Input, Button } = el
  const { page } = view
  return (
    <Box flexDirection='column' width={view.width}>
      {page.above > 0 && <Sentinel el={el} view={view} id={UP_KEY} glyph={GLYPH.up} count={page.above} handlers={handlers} />}
      {page.lines.map((line, slot) => {
        if (view.pane.mode === 'edit' && view.pane.edit && line.key === view.pane.edit.id) {
          return (
            <Box key={`row-${slot}`} width={view.width} flexDirection='column'>
              <Rule el={el} width={view.width} label={TEXT.editLabel} />
              <Box width={view.width}>
                <Input
                  key={EDIT_KEY}
                  value={view.pane.drawn.edit ?? undefined}
                  submitLabel=''
                  rows={editFieldRows(view)}
                  onInput={value => handlers.editInput(value)}
                  onSubmit={value => handlers.editSubmit(value)}
                />
              </Box>
              <Box gap={2}>
                <Button key='edit-cancel' label={TEXT.editBack} onPress={() => handlers.editCancel()} />
                <Button key='edit-save' variant='primary' label={TEXT.editSave} onPress={() => handlers.editSubmit(view.pane.edit?.draft ?? '')} />
                <Box flexGrow={1} />
                {/* Only when it fits: wrapped, it adds a row the paging doesn't budget for. */}
                {editHintFits(view.width) && <Text dimColor>{TEXT.editHint}</Text>}
              </Box>
              {!view.isInline && <Rule el={el} width={view.width} />}
            </Box>
          )
        }
        if (line.kind === 'note') return <NoteRow el={el} view={view} line={line} slot={slot} handlers={handlers} />
        if (line.kind === 'group') return <GroupRow el={el} view={view} line={line} slot={slot} handlers={handlers} />
        return <ProblemRow el={el} view={view} line={line} slot={slot} handlers={handlers} />
      })}
      {page.below > 0 && <Sentinel el={el} view={view} id={DOWN_KEY} glyph={GLYPH.down} count={page.below} handlers={handlers} />}
    </Box>
  )
}

// The edit card's button row: both buttons, three gaps of 2, the hint.
const editHintFits = (width: number) => width >= cells(`[ ${TEXT.editBack} ]`) + cells(`[ ${TEXT.editSave} ]`) + 3 * 2 + cells(TEXT.editHint)

// Enter saves the query as a note, so this is capture's start: a query the field cuts off reads
// whole here, and one that fits isn't repeated. The footer has the keys.
const NoMatch = ({ el, view }: { el: E; view: PaneView }) => {
  const { Box, Text } = el
  const query = view.pane.query.trim()
  // The field shows the query untrimmed, so its spaces count toward the cut. A body too short for
  // the preview takes one line, as inline, so the footer stays on screen.
  const rows = !view.isInline && hasPreview(view) ? WIDTH.previewLines : 1
  // Indented one, past the rows' focus column, as the note rows are.
  const width = view.width - 1
  const draft = cells(view.pane.query) > searchRoom(view) ? draftLines(query, width, rows) : []
  return (
    <Box flexDirection='column' paddingY={view.isInline ? 0 : 1} paddingLeft={1}>
      {draft.map(line => (
        <Text>{line === '' ? ' ' : line}</Text>
      ))}
      {draft.length > 0 && !view.isInline && <Box height={1} />}
      <Text dimColor>{cut(TEXT.noMatch(view.ctx.current.name), width)}</Text>
    </Box>
  )
}

const Empty = ({ el, view, hasHub, hasHarvest }: { el: E; view: PaneView; hasHub: boolean; hasHarvest: boolean }) => {
  const { Box, Text } = el
  const ways: [string, string][] = [
    ['//', 'jot a note from the prompt, even mid-turn'],
    [CHORD.new.keys, 'new note'],
    ...(hasHub ? ([[`${GLYPH.phone} phone`, 'notes from your phone land here']] as [string, string][]) : []),
    ...(hasHarvest ? ([[GLYPH.claude, 'Claude can leave notes for you']] as [string, string][]) : []),
  ]
  // Docked, a small shard sits beside the ways in; the title and the keys share its right edge,
  // and the descriptions share one column after the keys. Too narrow for that, the shard goes first.
  const longest = Math.max(...ways.map(([, text]) => cells(text)))
  const hasShard = !view.isInline && view.width - 2 - WIDTH.shard - WIDTH.wayKey >= longest
  const indent = hasShard ? WIDTH.shard : 0
  return (
    <Box flexDirection='column' paddingY={view.isInline ? 0 : 1} paddingX={1}>
      <Box>
        <Box width={indent} />
        <Text bold>{TEXT.emptyTitle(view.pane.scope === 'project' ? view.ctx.current.name : 'any project')}</Text>
      </Box>
      {!view.isInline && <Box height={1} />}
      <Box>
        {hasShard && (
          <Box flexDirection='column' width={indent} flexShrink={0}>
            {SHARD.map(line => (
              <Text color={COLOUR.accent} dimColor>
                {line}
              </Text>
            ))}
          </Box>
        )}
        <Box flexDirection='column'>
          {ways.map(([key, text]) => (
            <Box>
              <Box width={WIDTH.wayKey} flexShrink={0}>
                <Text color={COLOUR.accent} bold>
                  {key}
                </Text>
              </Box>
              <Text dimColor>{cut(text, view.width - 2 - indent - WIDTH.wayKey)}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  )
}

const Capture = ({ el, view }: { el: E; view: PaneView }) => {
  const { Box, Text } = el
  const { capture } = view.pane
  // Docked, the rows between capture's and the footer's, inside the padding. A short body keeps the
  // hint (or the error) first, then the newest save, then the earlier saves.
  const room = view.bodyRows - topRows(view) - (1 + FOOTER_ROWS) - 2
  const newest = Math.min(1, capture.saved.length, room - 1)
  const keep = view.isInline ? WIDTH.savedInline : Math.max(0, newest, Math.min(WIDTH.savedDocked, room - 1))
  return (
    <Box flexDirection='column' paddingY={view.isInline ? 0 : 1}>
      {/* The newest save is bright; earlier ones step back. */}
      {capture.saved.slice(capture.saved.length - Math.min(keep, capture.saved.length)).map((text, i, saved) => (
        <Text>
          <Text color={i === saved.length - 1 ? COLOUR.saved : COLOUR.history}>{GLYPH.saved} </Text>
          <Text dimColor={i !== saved.length - 1}>{cutLine(text, view.width - 14)}</Text>
          <Text dimColor> · just now</Text>
        </Text>
      ))}
      {capture.error !== null ? (
        <Text color={COLOUR.problem}>{cut(capture.error, view.width)}</Text>
      ) : (
        <Text dimColor>{TEXT.captureHint(view.captureLabel)}</Text>
      )}
    </Box>
  )
}

// The bundle's rows: its header, the intro and the button, and blanks after the header, after the
// intro and (docked) before the button. In a short body the note list gives up lines first, down
// to one (`… and N more`), then the blanks go, the button's first, so the button stays on screen.
const bundleFit = (rows: number, count: number, isInline: boolean) => {
  const gaps = isInline ? 2 : 3
  const kept = Math.max(0, Math.min(gaps, rows - 3 - 1))
  return { room: Math.max(1, Math.min(count, rows - 3 - kept)), hasHeaderGap: kept >= 2, hasIntroGap: kept >= 1, hasSendGap: kept >= 3 }
}

const Bundle = ({ el, view, handlers, rows }: { el: E; view: PaneView; handlers: Handlers; rows: number }) => {
  const { Box, Text, Button } = el
  const others = view.bundle.filter(note => note.project !== null && note.project.key !== view.ctx.current.key)
  const fromOthers = [...new Set(others.map(note => labelOf(view.ctx, note.project)))]
  const { room, hasHeaderGap, hasIntroGap, hasSendGap } = bundleFit(rows, view.bundle.length, view.isInline)
  const lines = view.bundle.map(note =>
    cutLine(
      note.text,
      view.width - 2,
      `- ${note.project !== null && note.project.key !== view.ctx.current.key ? `[${labelOf(view.ctx, note.project)}] ` : ''}`,
    ),
  )
  const shown = lines.length > room ? [...lines.slice(0, room - 1), `${GLYPH.more} and ${lines.length - room + 1} more`] : lines
  return (
    <Box flexDirection='column' width={view.width}>
      <Box width={view.width}>
        <Text color={COLOUR.accent} bold>
          {GLYPH.bundle} bundle{' '}
        </Text>
        <Text>
          {view.bundle.length} note{view.bundle.length === 1 ? '' : 's'} into one prompt
        </Text>
        <Box flexGrow={1} />
        {fromOthers.length > 0 && (
          <Text dimColor>
            {others.length} from {fromOthers.join(', ')}
          </Text>
        )}
      </Box>
      {hasHeaderGap && <Box height={1} />}
      <Box borderStyle='quote' borderColor={COLOUR.history} flexDirection='column' width={view.width}>
        <Text>{TEXT.bundleIntro}</Text>
        {hasIntroGap && <Text> </Text>}
        {shown.map(line => (
          <Text>{cut(line, view.width - 2)}</Text>
        ))}
      </Box>
      {hasSendGap && <Box height={1} />}
      <Box gap={2}>
        <Button key={SEND_KEY} variant='primary' label='send' onPress={() => handlers.action('send')} />
      </Box>
    </Box>
  )
}

// The reader (⏎ on a row): the whole note, wrapped and scrolled, under a header naming its project
// and where it came from. Docked, a blank follows the header; the last row says what's below.
const readTextRows = (view: { isInline: boolean; bodyRows: number }) =>
  Math.max(1, view.bodyRows - (view.isInline ? FOOTER_ROWS : 1 + FOOTER_ROWS) - (view.isInline ? 2 : 3))
// The reader counts every line for its ↓ count, so it wraps the whole note: once per note and
// width, not on every key that scrolls it (#191).
let readWrap = { text: '', width: 0, lines: [''] }
const wrapForReading = (text: string, width: number) => {
  if (readWrap.text !== text || readWrap.width !== width) readWrap = { text, width, lines: wrap(text, width) }
  return readWrap.lines
}
export const readFit = (view: { isInline: boolean; bodyRows: number; width: number }, text: string, offset: number) => {
  const rows = readTextRows(view)
  const all = wrapForReading(text, Math.max(1, view.width - TEXT_COLUMN - 2))
  const max = Math.max(0, all.length - rows)
  const at = Math.max(0, Math.min(offset, max))
  return { lines: all.slice(at, at + rows), offset: at, max, above: at, below: Math.max(0, all.length - at - rows) }
}

const Read = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Text, Button } = el
  const note = view.reading
  const stop = <Button key={READ_KEY} plain label=' ' onPress={() => handlers.action('back')} />
  const gutter = (first: boolean) => (
    <Box width={TEXT_COLUMN} flexShrink={0}>
      {first ? stop : <Text> </Text>}
    </Box>
  )
  if (!note) {
    return (
      <Box width={view.width}>
        {gutter(true)}
        <Text dimColor>{TEXT.readGone}</Text>
      </Box>
    )
  }
  const fit = readFit(view, note.text, view.pane.readOffset ?? 0)
  // Cut to a third of the width, so the header stays one row and the meta keeps some room.
  const label = cut(labelOf(view.ctx, note.project), Math.max(4, Math.floor((view.width - TEXT_COLUMN) / 3)))
  const more = fit.above > 0 ? `${GLYPH.up} ${fit.above} more` : ''
  const room = Math.max(1, view.width - TEXT_COLUMN - cells(label) - cells(' · ') - (more === '' ? 0 : cells(more) + 2))
  return (
    <Box flexDirection='column' width={view.width}>
      <Box width={view.width}>
        <Box width={TEXT_COLUMN} flexShrink={0}>
          <Button key={READ_UP_KEY} plain dimColor label=' ' onPress={() => handlers.action('up')} />
        </Box>
        <Text color={COLOUR.accent} bold>
          {label}
        </Text>
        <Text dimColor> · {metaOf(view, note, room)}</Text>
        <Box flexGrow={1} />
        {more !== '' && <Text dimColor>{more}</Text>}
      </Box>
      {!view.isInline && <Box height={1} />}
      {fit.lines.map((line, i) => (
        <Box width={view.width}>
          {gutter(i === 0)}
          <Text>
            <Text dimColor>{GLYPH.quote} </Text>
            {line === '' ? ' ' : line}
          </Text>
        </Box>
      ))}
      <Box width={view.width}>
        <Box width={TEXT_COLUMN} flexShrink={0}>
          <Button key={READ_DOWN_KEY} plain dimColor label=' ' onPress={() => handlers.action('down')} />
        </Box>
        <Text dimColor>{fit.below > 0 ? `${GLYPH.down} ${fit.below} more` : ' '}</Text>
      </Box>
    </Box>
  )
}

// The move picker (m) sits under the rows, so the note being moved stays in view: a field, and
// the places it narrows to under it, as capture's target picker. Enter moves to the first.
const Move = ({ el, view, handlers }: { el: E; view: PaneView; handlers: Handlers }) => {
  const { Box, Text, Input } = el
  const lead = `${TEXT.moveLabel} `
  return (
    <Box flexDirection='column' width={view.width}>
      <Box>
        <Box flexShrink={0}>
          <Text color={COLOUR.accent} bold>
            {lead}
          </Text>
        </Box>
        <Box width={Math.max(10, view.width - cells(lead))}>
          <Input
            key={MOVE_KEY}
            placeholder={TEXT.targetPlaceholder}
            value={view.pane.drawn.move ?? undefined}
            submitLabel=''
            autoFocus
            onInput={value => handlers.moveInput(value)}
            onSubmit={value => handlers.moveSubmit(value)}
          />
        </Box>
      </Box>
      {/* The rows' focus targets sit in the label's last two columns, so the names line up under the field. */}
      <Places
        el={el}
        options={view.places}
        rows={placeRows(view)}
        width={view.width - cells(lead) + 2}
        paddingLeft={cells(lead) - 2}
        height={placeRows(view)}
        onPick={value => handlers.movePick(value)}
        at={view.pane.moveAt}
      />
    </Box>
  )
}

// The key sheet sits under the search row and above the footer, framed. It pages to fit the rows
// between (SPEC §4.5): the problems first, then the keys. Too short for a line inside the frame
// (5 rows docked, 4 inline), it drops the frame rather than cover the footer.
const sheetTop = (isInline: boolean) => (isInline ? 1 : 2)
// The rows above what the mode shows: the search row, or capture's field and its rules (the bottom
// one docked only), and a blank docked. The bundle has neither.
const topRows = (view: { pane: PaneState; isInline: boolean; width: number; bodyRows: number }) => {
  const { mode } = view.pane
  if (mode === 'bundle' || mode === 'read') return 0
  const field = mode === 'capture' ? captureRows(view) : mode === 'target' ? 1 : 0
  if (field > 0) return view.isInline ? 1 + field : 1 + field + 1 + 1
  return sheetTop(view.isInline)
}
const isSheetFramed = (bodyRows: number, isInline: boolean) => bodyRows - sheetTop(isInline) - FOOTER_ROWS - 2 >= 1
export const sheetRoom = (bodyRows: number, isInline: boolean) =>
  Math.max(1, bodyRows - sheetTop(isInline) - FOOTER_ROWS - (isSheetFramed(bodyRows, isInline) ? 2 : 0))
export const sheetPages = (bodyRows: number, isInline: boolean, problems: number, omit: string[] = []) =>
  Math.max(1, Math.ceil((problems + sheetLines(TEXT.keySheet, [], omit).length + 1 + TEXT.symbolSheet.length) / sheetRoom(bodyRows, isInline)))

const padCells = (text: string, width: number) => `${text}${' '.repeat(Math.max(0, width - cells(text)))}`

const KeySheet = ({ el, view }: { el: E; view: PaneView }) => {
  const { Box, Text } = el
  const width = Math.min(WIDTH.keySheet, view.width - 1)
  const inner = width - 4
  const keyWidth = Math.min(WIDTH.sheetKey, Math.floor(inner / 2))
  const room = sheetRoom(view.bodyRows, view.isInline)
  const isFramed = isSheetFramed(view.bodyRows, view.isInline)
  const page = view.focus.kind === 'sheet' ? view.focus.page : 0
  const lines = view.focus.kind === 'sheet' ? sheetLines(TEXT.keySheet, view.focus.lead, view.focus.omit) : TEXT.keySheet
  const entries = [
    ...view.problems.map(problem => ({ problem: `${problem.file}: ${problem.reason}`, key: '', label: '' })),
    ...lines.map(([key, label]) => ({ problem: '', key, label })),
    { problem: '', key: '', label: TEXT.symbolsTitle },
    ...TEXT.symbolSheet.map(([key, label]) => ({ problem: '', key, label })),
  ]
  return (
    <Box
      position='absolute'
      top={sheetTop(view.isInline)}
      left={Math.max(0, view.width - width)}
      width={width}
      borderStyle={isFramed ? 'round' : undefined}
      borderColor={COLOUR.accent}
      flexDirection='column'
      paddingX={1}
      backgroundColor={COLOUR.band}
    >
      {entries.slice(page * room, (page + 1) * room).map(({ problem, key, label }) =>
        problem !== '' ? (
          <Text color={COLOUR.problem}>{cut(problem, inner)}</Text>
        ) : key === '' ? (
          <Text bold>{cut(label, inner)}</Text>
        ) : (
          <Text>
            <Text bold>{padCells(cut(key, keyWidth - 1), keyWidth)}</Text>
            <Text dimColor>{cut(label, inner - keyWidth)}</Text>
          </Text>
        ),
      )}
    </Box>
  )
}

// Rows the chrome around the lines takes, so the mod can page the lines to fit (SPEC §4.8).
export const chromeRows = (view: Omit<PaneView, 'page'>) => {
  const header = view.isInline ? 1 : 2
  const preview = hasPreview(view) && view.pane.mode !== 'edit' ? previewRows(view) : 0
  const footer = view.isInline ? FOOTER_ROWS : 1 + FOOTER_ROWS
  const edit = view.pane.mode === 'edit' ? editRows(view) : 0
  const move = view.pane.mode === 'move' ? 1 + placeRows(view) : 0
  return header + preview + footer + edit + move
}

export const Pane = ({ el, view, handlers, hasHub, hasHarvest }: { el: E; view: PaneView; handlers: Handlers; hasHub: boolean; hasHarvest: boolean }) => {
  const { Box } = el
  const { pane } = view
  // Docked, and inline with the key sheet up, the pane takes the whole body and the footer its last
  // row, whether the list is full, short, has no match or is empty. What sits between is cut at the
  // rows left there: in a short body the empty block, a long query, capture's saves or the rows
  // under the sheet run taller than the room, and pushed the footer off the body. Inline otherwise,
  // the pane is only as tall as what it shows.
  const isSheet = pane.mode === 'sheet'
  const isFilled = isSheet || !view.isInline
  const middleRows = Math.max(0, view.bodyRows - topRows(view) - (view.isInline ? FOOTER_ROWS : 1 + FOOTER_ROWS))
  const hasNotes = view.lines.some(line => line.kind !== 'group')
  const body = () => {
    if (pane.mode === 'capture') return <Capture el={el} view={view} />
    if (pane.mode === 'target') return <Targets el={el} view={view} rows={middleRows} handlers={handlers} />
    if (pane.mode === 'bundle') return <Bundle el={el} view={view} handlers={handlers} rows={middleRows} />
    if (pane.mode === 'read') return <Read el={el} view={view} handlers={handlers} />
    // A storage problem's row stays above the no-match line.
    if (isNoMatch(view)) return [view.lines.length > 0 && <Rows el={el} view={view} handlers={handlers} />, <NoMatch el={el} view={view} />]
    if (view.lines.length === 0 && pane.query.trim() === '') return <Empty el={el} view={view} hasHub={hasHub} hasHarvest={hasHarvest} />
    return <Rows el={el} view={view} handlers={handlers} />
  }
  const showPreview = hasPreview(view) && (pane.mode === 'browse' || pane.mode === 'sheet' || pane.mode === 'move') && hasNotes
  const middle = [
    body(),
    pane.mode === 'move' && <Move el={el} view={view} handlers={handlers} />,
    showPreview && (view.preview ? <Preview el={el} view={view} note={view.preview} /> : <Box height={previewRows(view)} />),
  ]
  return (
    <Box flexDirection='column' width={view.width} height={isFilled ? view.bodyRows : undefined}>
      {pane.mode === 'bundle' || pane.mode === 'read' ? null : pane.mode === 'capture' ? (
        <CaptureRow el={el} view={view} handlers={handlers} />
      ) : pane.mode === 'target' ? (
        <TargetRow el={el} view={view} handlers={handlers} />
      ) : (
        <SearchRow el={el} view={view} handlers={handlers} />
      )}
      {pane.mode !== 'bundle' && pane.mode !== 'read' && !view.isInline && <Box height={1} />}
      {isFilled ? (
        <Box flexDirection='column' flexShrink={0} height={middleRows} overflow='hidden'>
          <Box flexDirection='column' flexShrink={0}>
            {middle}
          </Box>
        </Box>
      ) : (
        middle
      )}
      <Footer el={el} view={view} />
      {isSheet && <KeySheet el={el} view={view} />}
      <ActionLayer el={el} view={view} handlers={handlers} />
    </Box>
  )
}
