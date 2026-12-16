import { ProtocolError, type PullLatestResult } from '@batonstand/protocol'
import { gitOperation, requireGitIdle } from './busy.ts'
import { git } from './git.ts'
import { findRemote } from './repository.ts'

/** Does git's `pull.rebase` setting say to rebase rather than merge? */
export async function prefersRebase(cwd: string): Promise<boolean> {
  const setting = await git(cwd, ['config', 'pull.rebase'])
  return /^(true|yes|on|1|merges|interactive|preserve)$/i.test(setting.stdout.trim())
}

/**
 * Fetches and brings the checkout's branch up to date with its target, by rebase or merge as
 * `pull.rebase` says. Refuses mid-operation. On conflicts it stops and leaves them in place, for
 * Resolve conflicts to take over.
 */
export async function pullLatest(cwd: string, targetBranch: string): Promise<PullLatestResult> {
  await requireGitIdle(cwd, 'pulling the latest')
  const remote = await findRemote(cwd)
  if (remote) {
    const fetched = await git(cwd, ['fetch', '--quiet', remote.remote], { timeoutMs: 120_000 })
    if (!fetched.ok) {
      throw new ProtocolError(
        'invalid_input',
        `Couldn’t fetch from ${remote.remote}: ${fetched.stderr.trim() || fetched.reason || 'git failed'}`,
      )
    }
  }
  const target = remote ? `${remote.remote}/${targetBranch}` : targetBranch
  const how = (await prefersRebase(cwd)) ? 'rebase' : 'merge'
  const missing = await git(cwd, ['rev-list', '--count', `HEAD..${target}`])
  if (!missing.ok) {
    throw new ProtocolError('invalid_input', `There’s no ${target} to pull from.`)
  }
  if ((Number(missing.stdout) || 0) === 0) return { result: 'upToDate', how }
  const done = await git(
    cwd,
    how === 'rebase' ? ['rebase', target] : ['merge', '--no-edit', target],
    { timeoutMs: 120_000 },
  )
  if (done.ok) return { result: 'updated', how }
  if (await gitOperation(cwd)) return { result: 'conflict', how }
  throw new ProtocolError(
    'invalid_input',
    done.stderr.trim() || done.stdout.trim() || `The ${how} failed.`,
  )
}
