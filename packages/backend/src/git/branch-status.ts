import type { BranchStatus } from '@batonstand/protocol'
import { gitOperation } from './busy.ts'
import { git } from './git.ts'
import { findRemote } from './repository.ts'

/**
 * Where a workspace's branch stands, for the git header's status button:
 * uncommitted files, how it compares with its upstream, and whether it has work the target
 * branch hasn't. Offline: it reads refs as last fetched.
 */
export async function branchStatus(directory: string, targetBranch: string): Promise<BranchStatus> {
  const [status, remote, operation] = await Promise.all([
    git(directory, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { raw: true }),
    findRemote(directory),
    gitOperation(directory),
  ])
  // `.context` is the app's and the agent's scratch space, never committed. With -z, a rename
  // or copy is followed by its old path as an entry of its own.
  const entries = status.stdout.split('\0')
  let uncommitted = 0
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] ?? ''
    if (entry.length < 4) continue
    if (entry[0] === 'R' || entry[0] === 'C') i++
    if (!entry.slice(3).startsWith('.context/')) uncommitted++
  }

  let ahead = 0
  let behind = 0
  const upstream = await git(directory, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{u}',
  ])
  if (upstream.ok && upstream.stdout) {
    const counts = await git(directory, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])
    const [left = '0', right = '0'] = counts.stdout.split(/\s+/)
    behind = Number(left) || 0
    ahead = Number(right) || 0
  }

  const target = remote ? `${remote.remote}/${targetBranch}` : targetBranch
  const commits = await git(directory, ['rev-list', '--count', `${target}..HEAD`])
  const missing = await git(directory, ['rev-list', '--count', `HEAD..${target}`])
  return {
    uncommitted,
    hasRemote: remote !== undefined,
    upstream: upstream.ok && upstream.stdout ? upstream.stdout : null,
    ahead,
    behind,
    commitsAhead: commits.ok ? Number(commits.stdout) || 0 : 0,
    behindTarget: missing.ok ? Number(missing.stdout) || 0 : 0,
    operation: operation ?? null,
  }
}
