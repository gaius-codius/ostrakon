// What the notes panel in T3 Code (server/panel.ts) tells the mod (SPEC §9.8): the text it put in a
// thread's message box, and the notes that text is.

export type T3Fill = { text: string; ids: string[] }

// One file per thread, under the machine's cache folder. The thread's id is T3's (`mcp:<uuid>`).
export const fillPathOf = (cache: string, thread: string) => `${cache}/t3/fill-${encodeURIComponent(thread)}.json`

// The ids `/jot` last numbered in the thread. On disk: T3 starts Claude Code again after a turn that
// only ran a command, and the numbers must outlive that.
export const listPathOf = (cache: string, thread: string) => `${cache}/t3/list-${encodeURIComponent(thread)}.json`

export const parseList = (raw: string): string[] => {
  try {
    const ids = JSON.parse(raw) as unknown
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch {
    return []
  }
}

// Newest last. Several wait when the person puts notes in one after another before sending; a thread
// of another agent's never reads them, so only the last few are kept.
export const MAX_FILLS = 20

export const parseFills = (raw: string): T3Fill[] => {
  try {
    const fills = JSON.parse(raw) as unknown
    if (!Array.isArray(fills)) return []
    return (fills as (Partial<T3Fill> | null)[]).flatMap(fill =>
      typeof fill?.text === 'string' && fill.text !== '' && Array.isArray(fill.ids)
        ? [{ text: fill.text, ids: fill.ids.filter(id => typeof id === 'string') }]
        : [],
    )
  } catch {
    return []
  }
}
