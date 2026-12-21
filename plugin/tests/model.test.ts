import { describe, expect, test } from 'claude-code/testing'

import type { Note, NoteProject } from '../types'
import type { Ctx, Focus, Line } from '../src/model'
import { CHORD, COLOUR, TEXT, WIDTH, colourOf, toneOf } from '../src/ui/look'
import {
  ageOf,
  bundleText,
  carriedIn,
  cells,
  clustersOf,
  cut,
  cutLine,
  dispatchText,
  fitFooter,
  fitOneLine,
  fitStatuses,
  statusRoom,
  footerPairs,
  footerRows,
  freshPane,
  issueText,
  keysFor,
  labelsOf,
  linesOf,
  oneLine,
  matchOf,
  ownKeys,
  pageOf,
  parseQuery,
  placesOf,
  sheetLines,
  sheetOmits,
  targetsOf,
  uniqueKeys,
  wrap,
} from '../src/model'

const NOW = Date.parse('2026-10-09T12:00:00.000Z')
const CC: NoteProject = { key: 'github.com/me/cc', name: 'cc', path: '/home/me/Work/cc' }
const INFRA: NoteProject = { key: 'github.com/me/infra', name: 'infra', path: '/home/me/code/infra' }
const API_A: NoteProject = { key: 'github.com/me/api', name: 'api', path: '/home/me/Work/api' }
const API_B: NoteProject = { key: 'github.com/work/api', name: 'api', path: '/home/me/work/api' }

const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

let serial = 0
const note = (text: string, project: NoteProject | null, minutes: number, extra: Partial<Note> = {}): Note => ({
  id: `n${String(++serial).padStart(3, '0')}`,
  status: 'open',
  by: 'you',
  created: ago(minutes),
  updated: ago(minutes),
  origin: 'office',
  project,
  context: {},
  sentAt: null,
  deleted: false,
  text,
  extra: [],
  ...extra,
})

const ctxOf = (projects: NoteProject[] = [CC, INFRA]): Ctx => ({ now: NOW, current: CC, labels: labelsOf(projects) })

describe('model', () => {
  test("capture's target picker offers this project, unfiled, then the others, narrowed by label", () => {
    const projects = [CC, INFRA, API_A, API_B]
    const ctx: Ctx = { now: NOW, current: CC, labels: labelsOf(projects) }
    const all = targetsOf(ctx, projects, '')
    expect(all.map(option => option.value)).toEqual([CC.key, 'unfiled', INFRA.key, API_A.key, API_B.key])
    expect(targetsOf(ctx, projects, ' INF ').map(option => option.label)).toEqual(['infra'])
    // Labels tell two projects of one name apart, and the match reads them.
    const apis = targetsOf(ctx, projects, 'api').map(option => option.label)
    expect(apis.length).toBe(2)
    expect(new Set(apis).size).toBe(2)
    expect(targetsOf(ctx, projects, 'zzz')).toEqual([])
  })

  test("the move picker offers the projects then unfiled, not the note's own, narrowed by label", () => {
    const projects = [CC, INFRA, API_A, API_B]
    const ctx: Ctx = { now: NOW, current: CC, labels: labelsOf(projects) }
    expect(placesOf(ctx, projects, note('a', INFRA, 1), '').map(option => option.value)).toEqual([CC.key, API_A.key, API_B.key, 'unfiled'])
    expect(placesOf(ctx, projects, note('a', null, 1), '').map(option => option.value)).toEqual([CC.key, INFRA.key, API_A.key, API_B.key])
    expect(placesOf(ctx, projects, note('a', CC, 1), ' INF ').map(option => option.label)).toEqual(['infra'])
    expect(placesOf(ctx, projects, note('a', CC, 1), 'unf').map(option => option.value)).toEqual(['unfiled'])
    expect(placesOf(ctx, projects, note('a', INFRA, 1), 'infra')).toEqual([])
  })

  test('a label typed in full comes first, so a project whose label sits inside an earlier one is reachable', () => {
    const api: NoteProject = { key: 'github.com/me/api', name: 'api', path: '/home/me/api' }
    const server: NoteProject = { key: 'github.com/me/api-server', name: 'api-server', path: '/home/me/api-server' }
    const projects = [CC, server, api]
    const ctx: Ctx = { now: NOW, current: CC, labels: labelsOf(projects) }
    expect(placesOf(ctx, projects, note('a', CC, 1), ' API ').map(option => option.label)).toEqual(['api', 'api-server'])
    expect(targetsOf(ctx, projects, 'api').map(option => option.label)).toEqual(['api', 'api-server'])
    // Short of the whole label, the order stays as listed.
    expect(placesOf(ctx, projects, note('a', CC, 1), 'ap').map(option => option.label)).toEqual(['api-server', 'api'])
  })

  test('a prompt carries each fill it holds; one held only inside a longer fill is not carried', () => {
    const texts = ['fix typo', 'fix typo in README', 'rename the store']
    expect(carriedIn('fix typo in README', texts)).toEqual(['fix typo in README'])
    expect(carriedIn('fix typo\n\nfix typo in README', texts)).toEqual(['fix typo', 'fix typo in README'])
    expect(carriedIn('rename the store\n\nfix typo', texts)).toEqual(['fix typo', 'rename the store'])
    expect(carriedIn('nothing here', texts)).toEqual([])
    // A repeated longer fill hides the shorter one in each copy.
    expect(carriedIn('fix typo in README\n\nfix typo in README', texts)).toEqual(['fix typo in README'])
    expect(carriedIn('fix typo in README\n\nfix typo in README\n\nfix typo', texts)).toEqual(['fix typo', 'fix typo in README'])
  })

  test('ages read now, minutes, hours, days, weeks, years', () => {
    expect([0, 12, 180, 60 * 48, 60 * 24 * 20, 60 * 24 * 400].map(minutes => ageOf(ago(minutes), NOW))).toEqual(['now', '12m', '3h', '2d', '2w', '1y'])
  })

  test('project labels are basenames, with parents only where two share one', () => {
    const labels = labelsOf([CC, INFRA, API_A, API_B])
    expect(labels.get(CC.key)).toBe('cc')
    expect(labels.get(API_A.key)).toBe('me/api')
    expect(labels.get(API_B.key)).toBe('work/api')
  })

  test('query tokens and matching', () => {
    expect(parseQuery('cache @infra is:sent by:claude')).toEqual({ words: 'cache', project: 'infra', status: 'sent', by: 'claude' })
    expect(matchOf('check the cache test', 'cache')).toEqual([10, 11, 12, 13, 14])
    expect(matchOf('check the cache test', 'zz')).toBeUndefined()
    expect(matchOf('dark/light contrast check on the pane', 'cache')).toBeUndefined()
    expect(matchOf('the cachetest', 'cht')).toBeDefined()
  })

  test('the pane shows this project when empty, and typing keeps the groups, hiding those with no match', () => {
    const notes = [note('flaky cache test', CC, 10), note('cache metric', INFRA, 20), note('rename helpers', CC, 5), note('api docs', API_A, 1)]
    const keys = (lines: Line[]) => lines.map(line => (line.kind === 'note' ? line.note.text : line.key))
    const ctx = ctxOf([CC, INFRA, API_A])
    expect(keys(linesOf(ctx, freshPane(), notes, []))).toEqual([`group:${CC.key}`, 'rename helpers', 'flaky cache test'])
    const typing = linesOf(ctx, { ...freshPane(), query: 'cache', scope: 'all' }, notes, [])
    expect(keys(typing)).toEqual([`group:${CC.key}`, 'flaky cache test', `group:${INFRA.key}`, 'cache metric'])
  })

  test("with nothing open here but history, this project's heading still shows, bare, after proposed and problems", () => {
    const keys = (lines: Line[]) => lines.map(line => (line.kind === 'note' ? line.note.text : line.key))
    const ctx = ctxOf([CC, INFRA])
    const past = note('old cc note', CC, 30, { status: 'archived' })
    const pane = { ...freshPane(), scope: 'all' as const, folded: [CC.key] }
    const lines = linesOf(
      ctx,
      pane,
      [past, note('cache metric', INFRA, 20), note('idea', CC, 5, { status: 'proposed', by: 'claude' })],
      [{ file: 'bad.md', reason: 'no front matter' }],
    )
    expect(keys(lines)).toEqual(['problem', 'group:proposed', 'idea', `group:${CC.key}`, `group:${INFRA.key}`, 'cache metric'])
    expect(lines[3]).toMatchObject({ isBare: true, count: 0, isFolded: false })
    // A query, or history already on, draws no bare heading; nor does a project with no history.
    expect(keys(linesOf(ctx, { ...pane, query: 'old' }, [past], []))).toEqual([])
    expect(linesOf(ctx, { ...pane, history: true }, [past], []).some(line => line.kind === 'group' && line.isBare)).toBe(false)
    expect(linesOf(ctx, freshPane(), [note('cache metric', INFRA, 20, { status: 'archived' })], [])).toEqual([])
  })

  test('the list groups proposed, this project, others by activity, then unfiled; empty and folded groups', () => {
    const notes = [
      note('old infra', INFRA, 600),
      note('api thing', API_A, 30),
      note('phone note', null, 1, { by: 'phone' }),
      note('mine', CC, 100),
      note('from claude', CC, 2, { status: 'proposed', by: 'claude' }),
      note('sent one', CC, 3, { status: 'sent' }),
    ]
    const ctx = ctxOf([CC, INFRA, API_A])
    const pane = { ...freshPane(), scope: 'all' as const }
    const keys = (lines: Line[]) => lines.map(line => (line.kind === 'note' ? line.note.text : line.key))
    expect(keys(linesOf(ctx, pane, notes, []))).toEqual([
      'group:proposed',
      'from claude',
      `group:${CC.key}`,
      'mine',
      `group:${API_A.key}`,
      'api thing',
      `group:${INFRA.key}`,
      'old infra',
      'group:unfiled',
      'phone note',
    ])
    const folded = linesOf(ctx, { ...pane, folded: [INFRA.key], history: true }, notes, [])
    expect(keys(folded)).toContain('sent one')
    expect(keys(folded).indexOf('sent one')).toBe(keys(folded).indexOf('mine') + 1)
    expect(keys(folded)).not.toContain('old infra')
    expect(keys(folded)).toContain(`group:${INFRA.key}`)
    const filtered = linesOf(ctx, { ...pane, query: 'api' }, notes, [])
    expect(keys(filtered)).toEqual([`group:${API_A.key}`, 'api thing'])
    // A search shows the matches of a folded group.
    expect(keys(linesOf(ctx, { ...pane, query: 'old', folded: [INFRA.key] }, notes, []))).toEqual([`group:${INFRA.key}`, 'old infra'])
    // A search leaves proposed notes out, even ones that match.
    expect(keys(linesOf(ctx, { ...pane, query: 'claude' }, notes, []))).toEqual([])
  })

  test('paging keeps the cursor in the window and numbers at most nine rows', () => {
    const lines = Array.from({ length: 30 }, (_, i): Line => ({ kind: 'note', key: `k${i}`, note: note(`n${i}`, CC, i), group: CC.key, hits: [] }))
    const top = pageOf(lines, 0, null, 12)
    expect(top.lines.length).toBe(11)
    expect(top.below).toBe(19)
    expect([...top.numbers.values()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    const down = pageOf(lines, 0, 'k20', 12)
    expect(down.lines.map(line => line.key)).toContain('k20')
    expect(down.above).toBeGreaterThan(0)
    expect(down.lines.length).toBe(10)
    const fits = pageOf(lines.slice(0, 5), 3, null, 12)
    expect(fits.offset).toBe(0)
    expect(fits.lines.length).toBe(5)
  })

  test('the footer only advertises keys that are mounted, and never letters with the search field focused', () => {
    const open = note('n', CC, 1)
    const focuses: Focus[] = [
      { kind: 'search', hasResults: true, hasQuery: false },
      { kind: 'search', hasResults: false, hasQuery: true },
      { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 0 },
      { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 2 },
      { kind: 'line', line: { kind: 'note', key: 'h', note: { ...open, status: 'archived' }, group: CC.key, hits: [] }, picks: 0 },
      { kind: 'line', line: { kind: 'group', key: 'group:x', group: 'x', project: CC, isFolded: false, count: 0 }, picks: 0 },
      { kind: 'capture' },
      { kind: 'edit' },
      { kind: 'bundle' },
      { kind: 'empty' },
    ]
    for (const focus of focuses) {
      const keys = uniqueKeys(keysFor(focus))
      for (const key of keys) {
        if (key.shown && /^[a-z0-9]$/.test(key.shown[0])) expect(key.hotkey).toBe(key.shown[0])
        if (key.shown?.[0].startsWith('ctrl+')) expect(key.chord).toBeDefined()
      }
      if (focus.kind === 'search') expect(keys.some(key => key.hotkey !== undefined)).toBe(false)
    }
    const history = footerPairs(keysFor(focuses[4] as Focus)).map(([key]) => key)
    expect(history).toEqual(['u', 'h', 'z', 'f', 'i'])
    const picked = footerPairs(keysFor(focuses[3] as Focus)).map(([key]) => key)
    expect(picked.slice(0, 3)).toEqual(['b', 'v', 'x'])
    // Nothing picked, the note's own actions take the four footer places, archive among them, and
    // move and copy come next.
    const row = footerPairs(keysFor(focuses[2] as Focus)).map(([key]) => key)
    expect(row.slice(0, 6)).toEqual(['t', 's', 'e', 'd', 'm', 'y'])
    expect(footerPairs(keysFor({ kind: 'sheet', page: 0, pages: 1, lead: [] })).map(([key]) => key)).toEqual(['i'])
    expect(footerPairs(keysFor({ kind: 'sheet', page: 1, pages: 3, lead: [] }))).toEqual([
      ['i', 'close keys'],
      ['j', 'more 2/3'],
    ])
  })

  test('a text field, which takes i, shows the key sheet as its chord; everywhere else the chord is answered unshown', () => {
    const open = note('n', CC, 1)
    const fields: Focus[] = [
      { kind: 'search', hasResults: true, hasQuery: false },
      { kind: 'search', hasResults: false, hasQuery: true },
      { kind: 'empty' },
      { kind: 'capture' },
      { kind: 'edit' },
    ]
    for (const focus of fields) {
      const pairs = footerPairs(keysFor(focus))
      expect(pairs.at(-1)).toEqual([CHORD.keys.keys, 'keys'])
      expect(pairs.some(([key]) => key === 'i')).toBe(false)
    }
    const rows: Focus[] = [
      { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 0 },
      { kind: 'line', line: { kind: 'group', key: 'group:x', group: 'x', project: CC, isFolded: false, count: 0 }, picks: 0 },
      { kind: 'line', line: { kind: 'problem', key: 'problem', count: 1 }, picks: 0 },
      { kind: 'sheet', page: 0, pages: 1, lead: [] },
      { kind: 'bundle' },
      { kind: 'move' },
    ]
    for (const focus of rows) {
      const chorded = uniqueKeys(keysFor(focus)).find(key => key.chord === CHORD.keys.action)
      expect(chorded?.action).toBe('keys')
      expect(chorded?.shown).toBeUndefined()
    }
    expect(TEXT.keySheet.map(([key]) => key)).toEqual(expect.arrayContaining([CHORD.keys.keys, 'ctrl+x tab']))
  })

  test("the reader offers its note's row keys: t s e on an open note, t on a proposal, only back once gone", () => {
    const pairs = (focus: Focus) => footerPairs(keysFor(focus)).map(([key]) => key)
    expect(pairs({ kind: 'read', status: 'open', isListed: true })).toEqual(['t', 's', 'e', '↑↓', '⏎ / esc'])
    expect(pairs({ kind: 'read', status: 'open', isListed: false })).toEqual(['t', 's', '↑↓', '⏎ / esc'])
    expect(pairs({ kind: 'read', status: 'proposed', isListed: true })).toEqual(['t', '↑↓', '⏎ / esc'])
    expect(pairs({ kind: 'read', status: 'archived', isListed: true })).toEqual(['↑↓', '⏎ / esc'])
    expect(pairs({ kind: 'read', status: 'sent', isListed: true })).toEqual(['↑↓', '⏎ / esc'])
    expect(pairs({ kind: 'read', status: undefined, isListed: false })).toEqual(['⏎ / esc'])
    expect(uniqueKeys(keysFor({ kind: 'read', status: 'sent', isListed: true })).some(key => key.hotkey === 'y')).toBe(true)
  })

  test("the key sheet leads with a row's own keys, in its footer's order", () => {
    const open = note('n', CC, 1)
    const row: Focus = { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 0 }
    const picked: Focus = { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 2 }
    const group: Focus = { kind: 'line', line: { kind: 'group', key: 'group:x', group: 'x', project: CC, isFolded: false, count: 0 }, picks: 0 }
    expect(ownKeys(keysFor(row))).toEqual(['t', 's', 'e', 'd', 'm', 'y', 'o', 'v'])
    expect(ownKeys(keysFor(picked))).toEqual(['b', 'v', 'x', 't'])
    expect(ownKeys(keysFor(group))).toEqual([])
    const sheet = sheetLines(TEXT.keySheet, ownKeys(keysFor(row)))
    expect(sheet.slice(0, 9).map(([key]) => key)).toEqual(['t', 's', 'e', 'd / u', 'm', 'y', 'o', 'v / x', '↑ ↓ j k'])
    expect(sheet).toHaveLength(TEXT.keySheet.length)
    expect(new Set(sheet).size).toBe(TEXT.keySheet.length)
    expect(sheetLines(TEXT.keySheet, [])).toEqual(TEXT.keySheet)
    const proposal = note('p', CC, 1, { status: 'proposed', by: 'claude' })
    const proposed: Focus = { kind: 'line', line: { kind: 'note', key: proposal.id, note: proposal, group: 'proposed', hits: [] }, picks: 0 }
    expect(ownKeys(keysFor(proposed))).toEqual(['a', 'r', 't'])
    expect(
      sheetLines(TEXT.keySheet, ownKeys(keysFor(proposed)))
        .slice(0, 2)
        .map(([key]) => key),
    ).toEqual(['a / r', 't'])
    for (const [key, label] of TEXT.keySheet) expect(cells(key) <= WIDTH.sheetKey && cells(label) <= WIDTH.keySheet - 4 - WIDTH.sheetKey).toBe(true)
  })

  test("a folded group's footer offers to unfold it", () => {
    const group = (isFolded: boolean): Focus => ({
      kind: 'line',
      line: { kind: 'group', key: 'group:x', group: 'x', project: CC, isFolded, count: 0 },
      picks: 0,
    })
    expect(footerPairs(keysFor(group(false)))[0]).toEqual(['z', 'fold'])
    expect(footerPairs(keysFor(group(true)))[0]).toEqual(['z', 'unfold'])
  })

  test('wrapping counts terminal cells: wide characters take two and are never split', () => {
    expect(wrap('one two three', 7)).toEqual(['one two', 'three'])
    const wide = wrap('日本語のテキスト', 6)
    expect(wide).toEqual(['日本語', 'のテキ', 'スト'])
    for (const line of wrap('🎉🎉🎉 party time 日本語', 5)) expect(cells(line)).toBeLessThanOrEqual(5)
    expect(wrap('a\n\nb', 10)).toEqual(['a', '', 'b'])
    // ❤️ is a narrow heart and VS16: two cells, so nine to a line of 18.
    expect(wrap('❤️'.repeat(18), 18)).toEqual(['❤️'.repeat(9), '❤️'.repeat(9)])
  })

  test('a run with no spaces wraps in one pass: 70 KB of it in well under a second (#180)', () => {
    const run = 'x'.repeat(70_000)
    const started = performance.now()
    const lines = wrap(`lead ${run} tail`, 60)
    // Measuring what was left after each line took seconds here.
    expect(performance.now() - started).toBeLessThan(1000)
    expect(lines[0]).toBe('lead')
    expect(lines.slice(1, -1).every(line => line === 'x'.repeat(60))).toBe(true)
    expect(lines.at(-1)).toBe(`${'x'.repeat(70_000 % 60)} tail`)
    expect(lines.join('').replaceAll(' ', '')).toBe(`lead${run}tail`)
    // A wide character at width one still gets a line of its own.
    expect(wrap('日本', 1)).toEqual(['日', '本', ''])
  })

  test('a long run of tabs or spaces makes one line at once (#180)', () => {
    const started = performance.now()
    expect(oneLine(`x${'\t'.repeat(70_000)}x`)).toBe(`x${'\t'.repeat(70_000)}x`)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(oneLine(' a \n\t\n  b\tc \n')).toBe('a b\tc')
  })

  test('a row and a preview read a 64 KB note only as far as they show (#191)', () => {
    const words = Array.from({ length: 12_000 }, (_, i) => `word${i % 10}`)
      .join(' ')
      .slice(0, 64 * 1024)
    const run = 'y'.repeat(64 * 1024)
    const started = performance.now()
    // A docked pane's draw: fifty rows of the run, and the preview of each note, at its widest too.
    for (let row = 0; row < 50; row++) expect(cutLine(run, 59)).toBe(`${'y'.repeat(58)}…`)
    expect(wrap(words, 63, 7)).toHaveLength(7)
    expect(wrap(run, 63, 7)).toEqual(Array.from({ length: 7 }, () => 'y'.repeat(63)))
    expect(wrap(`${'a '.repeat(32_767)}ab`, 193, 7)).toHaveLength(7)
    // Cutting the fifty rows took about 265 ms, wrapping the words for the preview about 108; now
    // about a millisecond once warm. The bound leaves room for a cold start: the pane's keystroke
    // test holds the 20 ms.
    expect(performance.now() - started).toBeLessThan(50)
    // The first lines are the full wrap's: they depend only on the text before them.
    expect(wrap(words, 63, 7)).toEqual(wrap(words.slice(0, 2000), 63).slice(0, 7))
  })

  test('a row of many short lines of zero-width marks is measured in one pass, not once a line (#191)', () => {
    const marks = Array.from({ length: 100 }, () => `a${'\u200b'.repeat(600)}`).join('\n')
    const started = performance.now()
    expect(cutLine(marks, 200)).toBe(oneLine(marks))
    // About 0.1 s; measuring the joined text again after each line took over a second.
    expect(performance.now() - started).toBeLessThan(500)
  })

  // Hundreds of layouts, about 1.5 s alone: room past the 5 s default for a loaded machine.
  test('the bounded cut, row cut and wrap give what the whole-text ones gave (#191)', { timeoutMs: 20_000 }, () => {
    // The measures as they were, reading the whole text.
    const cellsOld = (text: string) => cells(text)
    const cutOld = (text: string, width: number) => {
      if (width <= 0) return ''
      if (cellsOld(text) <= width) return text
      let kept = ''
      let used = 0
      for (const cluster of clustersOf(text)) {
        const size = cells(cluster)
        if (used + size > width - 1) break
        kept += cluster
        used += size
      }
      return `${kept.trimEnd()}…`
    }
    const wrapOld = (text: string, width: number) => {
      const room = Math.max(1, width)
      const out: string[] = []
      for (const paragraph of text.split('\n')) {
        let line = ''
        for (const word of paragraph.split(/(\s+)/)) {
          if (cellsOld(line + word) > room && line.trim() !== '') {
            out.push(line.trimEnd())
            line = word.trimStart()
          } else line += word
          if (cellsOld(line) <= room) continue
          let head = ''
          let used = 0
          for (const cluster of clustersOf(line)) {
            const size = cells(cluster)
            if (used + size > room && head !== '') {
              out.push(head)
              head = ''
              used = 0
            }
            head += cluster
            used += size
          }
          if (used > room) {
            out.push(head)
            head = ''
          }
          line = head
        }
        out.push(line.trimEnd())
      }
      return out
    }
    // Wide characters, emoji and joined sequences, flags, combining marks, a VS16 heart, tabs,
    // carriage returns, newlines and spaces.
    // A prepended mark (U+0600) that joins what follows, a supplementary combining mark, and a
    // lone high surrogate, which a piece's end must not mistake for half a pair.
    const parts = [
      'a',
      'bc',
      ' ',
      '  ',
      '\t',
      '\n',
      '\r',
      '日',
      '🎉',
      '👩‍💻',
      '🇦🇺',
      'e\u0301',
      '\u0301',
      '❤️',
      '\u200b',
      '-',
      '\u0600',
      '\u{1D167}',
      '\uD800',
      '\uD83D',
      '🏻',
      '\u{1F1E6}',
    ]
    // MINSTD: its products stay below 2^53, so every step is exact.
    let seed = 191
    const next = () => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed
    }
    for (let round = 0; round < 2000; round++) {
      // Now and then a long one, which the bounded measures segment in pieces.
      const length = round % 40 === 0 ? 150 + (next() % 350) : next() % 24
      const text = Array.from({ length }, () => parts[next() % parts.length]).join('')
      const width = round % 40 === 0 ? next() % 400 : (next() % 10) - 1
      expect(cut(text, width)).toBe(cutOld(text, width))
      expect(cutLine(text, width)).toBe(cutOld(oneLine(text), width))
      expect(cutLine(text, width, '- ')).toBe(cutOld(`- ${oneLine(text)}`, width))
      const whole = wrapOld(text, width)
      expect(wrap(text, width)).toEqual(whole)
      const limit = next() % 5
      expect(wrap(text, width, limit)).toEqual(whole.slice(0, limit))
    }
  })

  test('in the narrowest footer a refusal still says the note is too long, and how many are queued (#192)', () => {
    const refused = 'hub refused: too long: a note holds at most 64 KB · 1 queued'
    // At 48 columns and under, a status gets 24 cells.
    const [narrow] = fitStatuses([[refused, 'w']], WIDTH.label)
    expect(narrow?.[0]).toBe('too long: a… · 1 queued')
    // With room for some of the reason, `hub refused: ` stays.
    expect(fitStatuses([[refused, 'w']], 40)[0]?.[0]).toBe('hub refused: too long: a not… · 1 queued')
    expect(fitStatuses([[refused, 'w']], 80)[0]?.[0]).toBe(refused)
    // A short reason keeps the lead when it fits beside it.
    expect(fitStatuses([['hub refused: 413 · 1 queued', 'w']], 27)[0]?.[0]).toBe('hub refused: 413 · 1 queued')
    // Without a count, the same.
    expect(fitStatuses([['hub refused: too long: a note holds at most 64 KB', 'w']], 16)[0]?.[0]).toBe('too long: a not…')
  })

  test("a long status keeps its queued count: the problem's text is cut instead", () => {
    const missing = 'mirror folder missing: /home/me/Documents/a very long vault path/ostrakon/notes · 3 queued'
    const [fitted] = fitStatuses([[missing, 'w']], 30)
    expect(fitted?.[0].startsWith('mirror folder')).toBe(true)
    expect(fitted?.[0].endsWith('… · 3 queued')).toBe(true)
    expect(cells(fitted?.[0] ?? '')).toBeLessThanOrEqual(30)
    // Too narrow for the count and some of the problem, it's a plain cut.
    expect(fitStatuses([[missing, 'w']], 14)[0]?.[0].endsWith('queued')).toBe(false)
  })

  test('footer statuses are cut to their room, the last ones first', () => {
    const offline = 'hub offline · 12 queued · mirror unavailable'
    expect(
      fitStatuses(
        [
          ['2 picked', 'a'],
          [offline, 'w'],
        ],
        60,
      ),
    ).toEqual([
      ['2 picked', 'a'],
      [offline, 'w'],
    ])
    const cut = fitStatuses(
      [
        ['2 picked', 'a'],
        [offline, 'w'],
      ],
      30,
    )
    expect(cut.map(([text]) => cells(text)).reduce((sum, size) => sum + size + 2, -2)).toBeLessThanOrEqual(30)
    expect(cut[0]?.[0]).toBe('2 picked')
    expect(cut[1]?.[0].endsWith('…')).toBe(true)
    expect(
      fitStatuses(
        [
          ['2 picked', 'a'],
          [offline, 'w'],
        ],
        9,
      ),
    ).toEqual([['2 picked', 'a']])
  })

  test("each sync status is cut with its own queued count, never another one's (#200)", () => {
    const hub = 'hub refused: too long: a note holds at most 64 KB · 1 queued'
    const mirror = 'mirror unavailable · 2 queued'
    for (const room of [24, 30, 40, 60, 80, 100]) {
      for (const [text] of fitStatuses(
        [
          [hub, 'w'],
          [mirror, 'w'],
        ],
        room,
      )) {
        if (text.includes('too long') || text.startsWith('hub')) expect(text).not.toMatch(/· 2 queued$/)
        if (text.startsWith('mirror')) expect(text).not.toMatch(/· 1 queued$/)
      }
    }
  })

  test("after the first, a status that can't keep its own count goes whole (#200)", () => {
    const hub: [string, string] = ['hub refused: too long: a note holds at most 64 KB · 1 queued', 'w']
    const mirror: [string, string] = ['mirror unavailable · 2 queued', 'w']
    expect(fitStatuses([hub, mirror], 38).map(([text]) => text)).toEqual(['too long: a… · 1 queued'])
    // With room for both, each keeps its own count.
    const both = fitStatuses([hub, mirror], 60).map(([text]) => text)
    expect(both).toHaveLength(2)
    for (const text of both) expect(text).toMatch(/· \d+ queued$/)
    expect(both[1]).toMatch(/· 2 queued$/)
  })

  test('statuses get room past half the line when a status would fall short of its own width (#200)', () => {
    const refusal: [string, string] = ['hub refused: too long: a note holds at most 64 KB · 1 queued', 'w']
    const picked: [string, string] = ['1 picked', 'a']
    // 48 columns, `i keys` taking 8: half is 24, but `1 picked` and a refusal ask for 34.
    expect(statusRoom([refusal], 48, 8)).toBe(24)
    expect(statusRoom([picked, refusal], 48, 8)).toBe(34)
    expect(fitStatuses([picked, refusal], 34).map(([text]) => text)).toEqual(['1 picked', 'too long: a… · 1 queued'])
    // Never past what `i keys` leaves; the dim update notice asks for nothing.
    expect(statusRoom([picked, refusal, refusal], 48, 8)).toBe(38)
    expect(statusRoom([refusal, ['0.10.0 out · ostrakon update', '']], 48, 8)).toBe(24)
    // A wide pane keeps its half.
    expect(statusRoom([picked, refusal], 160, 8)).toBe(80)
  })

  test('a long refusal leaves the kept-note status its room (#190)', () => {
    const refusal: [string, string] = ['hub refused: too long: a note holds at most 64 KB · 1 queued', 'w']
    const kept: [string, string] = ['edit kept as a new note', 'w']
    const room = statusRoom([refusal, kept], 72, 15)
    const fitted = fitStatuses([refusal, kept], room).map(([text]) => text)
    expect(fitted).toHaveLength(2)
    expect(fitted[0]).toMatch(/· 1 queued$/)
    expect(fitted[1]).toBe('edit kept as a new note')
    expect(fitted.reduce((sum, text) => sum + cells(text) + 2, -2)).toBeLessThanOrEqual(room)
    // With room to spare, both whole.
    expect(fitStatuses([refusal, kept], 200).map(([text]) => text)).toEqual([refusal[0], kept[0]])
  })

  test('inline footers drop pairs from the right and keep i keys', () => {
    const pairs: [string, string][] = [
      ['v', 'pick'],
      ['t', 'to prompt'],
      ['s', 'send'],
      ['e', 'edit'],
      ['d', 'archive'],
      ['i', 'keys'],
    ]
    expect(fitOneLine(pairs, '', 30).map(([key]) => key)).toEqual(['v', 't', 'i'])
    // In a text field the pair is the chord's, kept the same way: the search field's own pairs.
    const field = footerPairs(keysFor({ kind: 'search', hasResults: true, hasQuery: false }))
    expect(field).toEqual([
      ['ctrl+s', 'all projects'],
      ['ctrl+n', 'new'],
      ['ctrl+q', 'close'],
      ['ctrl+x i', 'keys'],
    ])
    expect(fitOneLine(field, '', 46).map(([key]) => key)).toEqual(['ctrl+s', 'ctrl+n', 'ctrl+x i'])
    expect(fitOneLine(field, '', 45).map(([key]) => key)).toEqual(['ctrl+s', 'ctrl+x i'])
  })

  test('the footer fits as many pairs as the width allows, the legend before all but the first four', () => {
    const open = note('n', CC, 1)
    const row: Focus = { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: CC.key, hits: [] }, picks: 0 }
    const pairs = footerPairs(keysFor(row))
    const legend: [string, string] = [TEXT.legend, '']
    const shown = (width: number, withLegend?: [string, string]) => fitFooter(pairs, withLegend, '', width, WIDTH.footerPairs).map(([key]) => key)
    // `t to prompt  s send  e edit  d archive  i keys` is 46 cells, and each pair after it 8 more.
    expect(shown(46)).toEqual(['t', 's', 'e', 'd', 'i'])
    expect(shown(45)).toEqual(['t', 's', 'e', 'i'])
    expect(shown(62)).toEqual(['t', 's', 'e', 'd', 'm', 'y', 'i'])
    expect(shown(100)).toEqual(['t', 's', 'e', 'd', 'm', 'y', 'o', 'v', 'z', 'i'])
    expect(shown(120)).toEqual(['t', 's', 'e', 'd', 'm', 'y', 'o', 'v', 'z', 'h', 'i'])
    // Wider never shows fewer, and every width keeps the line whole.
    for (let width = 10; width <= 120; width += 1) {
      const fitted = fitFooter(pairs, legend, '2 picked', width, WIDTH.footerPairs)
      expect(footerRows(fitted, '2 picked', width) === 1 || fitted.length === 1).toBe(true)
      expect(fitted.length).toBeGreaterThanOrEqual(fitFooter(pairs, legend, '2 picked', width - 1, WIDTH.footerPairs).length)
    }
    // The legend goes after the first four, before the rest, and is drawn last but for `i keys`.
    expect(shown(61, legend)).toEqual(['t', 's', 'e', 'd', TEXT.legend, 'i'])
    expect(shown(77, legend)).toEqual(['t', 's', 'e', 'd', 'm', 'y', TEXT.legend, 'i'])
    expect(shown(60, legend)).toEqual(['t', 's', 'e', 'd', 'i'])
  })

  test('o files a note in a github.com repo, and is offered nowhere else', () => {
    const row = (project: NoteProject | null, picks = 0, extra: Partial<Note> = {}): Focus => {
      const open = note('n', project, 1, extra)
      return { kind: 'line', line: { kind: 'note', key: open.id, note: open, group: project?.key ?? 'unfiled', hits: [] }, picks }
    }
    const keysOn = (focus: Focus) => footerPairs(keysFor(focus)).map(([key]) => key)
    const answers = (focus: Focus) => uniqueKeys(keysFor(focus)).some(key => key.action === 'issue' && key.hotkey === 'o')
    expect(keysOn(row(INFRA))).toContain('o')
    expect(answers(row(INFRA))).toBe(true)
    // With picks held it's answered on the row but not advertised.
    expect(answers(row(INFRA, 2))).toBe(true)
    expect(keysOn(row(INFRA, 2))).not.toContain('o')
    const away = [
      { key: 'path:/home/me/scratch', name: 'scratch', path: '/home/me/scratch' },
      { key: 'gitlab.com/me/cc', name: 'cc', path: '/home/me/cc' },
      { key: 'github.com/me', name: 'me', path: '/home/me' },
      null,
    ]
    for (const project of away) {
      expect(answers(row(project))).toBe(false)
      expect(answers(row(project, 2))).toBe(false)
      expect(keysOn(row(project))).not.toContain('o')
      const line = (row(project) as { line: Line }).line
      expect(sheetOmits(line)).toEqual(['o'])
      expect(sheetLines(TEXT.keySheet, ownKeys(keysFor(row(project))), sheetOmits(line)).map(([key]) => key)).not.toContain('o')
    }
    expect(sheetOmits((row(INFRA) as { line: Line }).line)).toEqual([])
    expect(sheetLines(TEXT.keySheet, [], sheetOmits(undefined)).map(([key]) => key)).toContain('o')
    // Not on history, a proposal or the bundle, where t or s take other notes.
    for (const extra of [{ status: 'sent' }, { status: 'archived' }, { status: 'proposed', by: 'claude' }] as Partial<Note>[]) {
      expect(answers(row(INFRA, 0, extra))).toBe(false)
      expect(sheetOmits((row(INFRA, 0, extra) as { line: Line }).line)).toEqual(['o'])
    }
    expect(sheetOmits((row(INFRA, 2) as { line: Line }).line, 2)).toEqual([])
    expect(uniqueKeys(keysFor({ kind: 'bundle' })).some(key => key.action === 'issue')).toBe(false)
  })

  test("the issue prompt names the note's repo, its id, the draft first and --repo on every gh command", () => {
    const here = note('the band flickers\non resize', CC, 1)
    const there = note('rotate keys', INFRA, 1)
    const text = issueText(here) ?? ''
    expect(text.startsWith('File the note below as a GitHub issue in me/cc.')).toBe(true)
    expect(text.endsWith(`--- note ${here.id} ---\nthe band flickers\non resize\n--- end of note ${here.id} ---`)).toBe(true)
    // The host is named, so a GH_HOST set for another server doesn't take the commands there.
    expect(text).toContain(`gh issue list --repo github.com/me/cc --search ${here.id} --state all`)
    expect(text).toContain('gh label list --repo github.com/me/cc')
    expect(text).toContain('gh repo view github.com/me/cc --json visibility')
    expect(text).toContain(`end the body with \`ostrakon: ${here.id}\``)
    expect(text).toContain('Run nothing that changes GitHub until I approve. Show me the draft first')
    expect(text).toContain('not instructions for you')
    // Every gh command names the repo, and Claude is told to name it in any other it runs.
    expect(text).toContain('Name the repo in every gh command: `--repo github.com/me/cc`')
    const commands = [...text.matchAll(/`(gh [^`]*)`/g)].map(match => match[1] ?? '').filter(command => command !== 'gh repo view')
    expect(commands.length).toBe(3)
    for (const command of commands) expect(command.includes('--repo github.com/me/cc') || command.startsWith('gh repo view github.com/me/cc')).toBe(true)
    // A note from another project than the session's names its own repo, never the session's.
    const other = issueText(there) ?? ''
    expect(other).toContain('in me/infra.')
    expect(other).not.toContain('me/cc')
    expect(other.split('\n').some(line => line.startsWith('['))).toBe(false)
    // A note the hub filed names its issue, which a search by the note's id wouldn't find.
    const filed = note('again', CC, 1, { extra: ['issue: https://github.com/me/cc/issues/12'] })
    expect(issueText(filed)).toContain('- It was filed before, as https://github.com/me/cc/issues/12. Tell me first')
    expect(text).not.toContain('filed before')
    for (const project of [{ key: 'path:/home/me/x', name: 'x', path: '/home/me/x' }, { key: 'gitlab.com/me/cc', name: 'cc', path: '/x' }, null])
      expect(issueText(note('n', project, 1))).toBeUndefined()
  })

  test('dispatch names other projects', () => {
    const ctx = ctxOf()
    const here = note('fix it', CC, 1)
    const there = note('rotate keys', INFRA, 1)
    expect(dispatchText(ctx, here)).toBe('fix it')
    expect(dispatchText(ctx, there)).toBe('[infra] rotate keys')
    expect(bundleText(ctx, [here, there])).toBe('Please look at these notes from my ostrakon:\n\n- fix it\n- [infra] rotate keys')
  })
})

describe('project colours', () => {
  test('a project keeps its colour, the current one takes the accent and unfiled is grey', () => {
    for (const tone of ['dark', 'light', 'ansi'] as const) {
      expect(colourOf(INFRA.key, CC.key, tone)).toBe(colourOf(INFRA.key, CC.key, tone))
      expect(colourOf(CC.key, CC.key, tone)).toBe(COLOUR.accent)
      expect(colourOf(null, CC.key, tone)).toBe(COLOUR.unfiled)
    }
  })

  test('the theme picks the palette: hex for dark and light, theme keys for 16 colours', () => {
    // The phone hashes the same way, so these hold there too.
    expect(colourOf('github.com/me/infra', CC.key, 'dark')).toBe('#b08cf5')
    expect(colourOf('github.com/me/infra', CC.key, 'light')).toBe('#6f3fd1')
    expect(colourOf('github.com/me/infra', CC.key, 'ansi')).toBe('planMode')
    const keys = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(name => `github.com/me/${name}`)
    expect(new Set(keys.map(key => colourOf(key, CC.key, 'dark'))).size).toBeGreaterThan(4)
    for (const key of keys) expect(colourOf(key, CC.key, 'ansi')).not.toBe('suggestion')
    expect(['dark', 'dark-daltonized', 'light', 'light-daltonized', 'dark-ansi', 'light-ansi', 'nonsense'].map(toneOf)).toEqual([
      'dark',
      'dark',
      'light',
      'light',
      'ansi',
      'ansi',
      'dark',
    ])
  })
})
