import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Addresses a browser reaches as `localhost`. */
const LOCAL = new Set(['*', '127.0.0.1', '[::1]', '[::]'])

/** The processes `ps` lists that are `roots`, in their process groups, or descended from them. */
export function familyOf(ps: string, roots: readonly number[]): number[] {
  const processes = ps.split('\n').flatMap((line) => {
    const [pid, parent, group] = line.trim().split(/\s+/).map(Number)
    return pid && parent !== undefined && group !== undefined ? [{ pid, parent, group }] : []
  })
  const found = new Set(roots)
  for (const { pid, group } of processes) if (roots.includes(group)) found.add(pid)
  // Children can be listed before their parents: go round until nothing new turns up.
  for (let size = -1; size !== found.size; ) {
    size = found.size
    for (const { pid, parent } of processes) if (found.has(parent)) found.add(pid)
  }
  return [...found]
}

/** The ports in `lsof -F pn` output that are listened on for this Mac. */
export function localPorts(lsof: string): number[] {
  const ports = new Set<number>()
  for (const line of lsof.split('\n')) {
    const at = line.lastIndexOf(':')
    if (!line.startsWith('n') || at === -1 || !LOCAL.has(line.slice(1, at))) continue
    const port = Number(line.slice(at + 1))
    if (port) ports.add(port)
  }
  return [...ports].sort((a, b) => a - b)
}

/** The TCP ports these processes, or ones they started, listen on. */
export async function listeningPorts(roots: readonly number[]): Promise<number[]> {
  if (roots.length === 0) return []
  // Without the process list, nothing can be found: none rather than an error.
  const ps = await run('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=']).then(
    ({ stdout }) => stdout,
    () => '',
  )
  if (!ps) return []
  const pids = familyOf(ps, roots).join(',')
  const lsof = await run('/usr/sbin/lsof', [
    '-nP',
    '-a',
    '-iTCP',
    '-sTCP:LISTEN',
    '-p',
    pids,
    '-F',
    'pn',
  ]).then(
    ({ stdout }) => stdout,
    // It exits with 1 when there are none, or a process ended meanwhile.
    (error: { stdout?: string }) => error.stdout ?? '',
  )
  return localPorts(lsof)
}
