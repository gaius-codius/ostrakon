// The engine's fs and process ops answered from a MemDir, for hook tests: the same semantics as
// memIO, reached through the real StoreIO in hooks/register.tsx.

import type { On } from 'claude-code'

import { type MemDir, memIO } from './memdir'

const ran = (exitCode: number, stdout = '', stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

export const engineOver = (on: On, dir: MemDir) => {
  const io = memIO(dir)
  on('fs.exists', async ($, e) => ({ value: await io.exists(e.path) }))
  on('fs.read', ($, e) => {
    const text = dir.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
  })
  on('fs.write', async ($, e) => {
    await dir.writeGate
    await dir.holdWrite?.(e.path)
    if (dir.failWrites) return { deny: 'EROFS: read-only file system' }
    dir.put(e.path, e.text)
    return { value: undefined }
  })
  on('fs.list', ($, e) => ({ value: dir.entries(e.path).map(entry => ({ ...entry, isLink: false })) }))
  on('fs.stat', async ($, e) => {
    try {
      const stat = await io.stat(e.path)
      return { value: { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isLink: false } }
    } catch {
      return { deny: 'ENOENT' }
    }
  })
  on('process.run', async ($, e) => {
    const [command = '', ...args] = e.argv
    const last = args[args.length - 1] ?? ''
    switch (command) {
      case 'mv': {
        if (dir.failMovesTo.has(last)) return ran(1, '', `mv: cannot move '${args[1]}' to '${last}': Read-only file system`)
        const moved = await io.move(args[1] ?? '', args[2] ?? '')
        return ran(moved.exitCode, '', moved.stderr)
      }
      case 'mkdir':
        return ran(args[0] === '-p' || (await io.mkdir(last)) ? 0 : 1)
      case 'rmdir':
        return ran((await io.rmdir(last)) ? 0 : 1)
      case 'rm':
        await io.remove(last)
        return ran(0)
      case 'sh':
        // The mirror's check that its folders are three, or this process's own id.
        return args[1]?.includes(' -ef ') ? ran(0, 'done\n') : ran(0, '4242\n')
      case 'readlink':
        return last === '/proc/self/ns/pid' ? ran(0, 'pid:[4026531836]\n') : ran(1)
      case 'uname':
        return ran(0, 'office\n')
      case 'git': {
        if (!dir.git) return ran(127, '', 'git: not mocked')
        const answered = dir.git(args, e.init?.env ?? {})
        return ran(answered.exitCode, answered.stdout)
      }
      case 'ps': {
        // In UTC and the C locale only when asked for both, as a caller pinning them would.
        const state = await io.processState(Number(last))
        const isUtc = e.init?.env?.TZ === 'UTC' && e.init?.env?.LC_ALL === 'C'
        return state?.isRunning ? ran(0, `${isUtc ? (state.utc ?? state.started) : state.started}\n`) : ran(1)
      }
      default:
        return ran(127, '', `${command}: not mocked`)
    }
  })
}
