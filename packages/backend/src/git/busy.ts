import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ProtocolError } from '@batonstand/protocol'
import { git } from './git.ts'

/** The git busy check: is a checkout mid-operation? */
export type GitOperation = 'rebase' | 'merge' | 'squash merge' | 'cherry-pick' | 'revert'

/**
 * The operation in progress in a checkout, if any, detected as git's own prompt does it.
 * A folder that isn't a checkout has none.
 */
export async function gitOperation(cwd: string): Promise<GitOperation | undefined> {
  // A worktree has a git folder of its own, where these live.
  const found = await git(cwd, ['rev-parse', '--absolute-git-dir'])
  if (!found.ok) return undefined
  const has = (name: string) => existsSync(join(found.stdout, name))
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase'
  if (has('MERGE_HEAD')) return 'merge'
  // A squash with nothing left to resolve is just staged changes.
  if (has('SQUASH_MSG') && (await git(cwd, ['ls-files', '-u'])).stdout) return 'squash merge'
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick'
  if (has('REVERT_HEAD')) return 'revert'
  return undefined
}

/** What the user is told: `before` finishes "…before …", as in "rewinding". */
export const busyMessage = (operation: GitOperation, before: string) =>
  `A ${operation} is in progress in this workspace. Finish or abort it before ${before}.`

/** Stops a git action, saying why, while the checkout is mid-operation. */
export async function requireGitIdle(cwd: string, before: string): Promise<void> {
  const operation = await gitOperation(cwd)
  if (operation) throw new ProtocolError('invalid_input', busyMessage(operation, before))
}
