// Saves notes until it's killed, and prints each once it's kept (store.test.ts).
import { openNotes } from './open'
import { filesIn, noteOf, options } from './testing'

const { store } = openNotes(filesIn(process.argv[2] ?? ''), options())
for (let i = 0; ; i++) {
  const kept = store.write(`note ${i}`, null)
  if (!kept.ok) throw new Error(kept.reason)
  await Bun.write(Bun.stdout, `note ${i}\n`)
  store.pulled(store.cursor(), { run: 'run-1', notes: [noteOf()], unread: [], cursor: store.cursor() + 1 })
  if (i % 3 !== 0) continue
  const sent = store.unsent(1, 1e6)
  store.settle(sent, { run: 'run-1', notes: sent.map(({ note }) => note), unread: [], rejected: [] })
}
