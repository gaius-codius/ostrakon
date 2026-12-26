// Builds panel/dist from panel/src: `bun run build` here, after any change to the page or to the
// plugin files it imports. dist is committed, and CI fails when it doesn't match (`--check`).
import { join } from 'node:path'

const here = import.meta.dir
const built = await Bun.build({
  entrypoints: [join(here, 'src/panel.tsx'), join(here, 'src/panel.css')],
  target: 'browser',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  // Served from the server's own folders, not bundled.
  external: ['/fonts/*'],
})
if (!built.success) throw new AggregateError(built.logs, 'the build failed')
let isStale = false
for (const output of built.outputs) {
  const file = join(here, 'dist', output.path.replace(/^.*\//, ''))
  const text = await output.text()
  if (process.argv.includes('--check')) {
    if (
      (await Bun.file(file)
        .text()
        .catch(() => '')) !== text
    )
      isStale = true
  } else await Bun.write(file, text)
}
if (isStale) {
  console.error('panel/dist is out of date: cd panel && bun install && bun run build')
  process.exit(1)
}
