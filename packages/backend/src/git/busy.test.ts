import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { gitOperation, requireGitIdle } from './busy.ts'
import { fixtureDir, initRepo, runGit } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

let count = 0
/** A worktree whose branch and `side` changed the same line. */
function conflicting() {
  const root = initRepo(dir.path(`repo-${++count}`))
  const commit = (cwd: string, text: string) => {
    writeFileSync(join(cwd, 'README.md'), `${text}\n`)
    runGit(cwd, 'commit', '--quiet', '-am', text)
  }
  const worktree = `${root}-worktree`
  runGit(root, 'worktree', 'add', '--quiet', '-b', 'work', worktree)
  commit(worktree, 'ours')
  commit(root, 'theirs')
  return worktree
}
const attempt = (cwd: string, ...args: string[]) => expect(() => runGit(cwd, ...args)).toThrow()

describe('the git busy check', () => {
  it('finds nothing in a clean checkout, or outside one', async () => {
    expect(await gitOperation(conflicting())).toBeUndefined()
    expect(await gitOperation(dir.root)).toBeUndefined()
    expect(await gitOperation(dir.path('missing'))).toBeUndefined()
    await expect(requireGitIdle(conflicting(), 'rewinding')).resolves.toBeUndefined()
  })

  it.each([
    ['rebase', ['rebase', 'main']],
    ['rebase', ['rebase', '--apply', 'main']],
    ['merge', ['merge', 'main']],
    ['squash merge', ['merge', '--squash', 'main']],
    ['cherry-pick', ['cherry-pick', 'main']],
  ])('finds a %s stopped by a conflict', async (operation, args) => {
    const cwd = conflicting()
    attempt(cwd, ...args)
    expect(await gitOperation(cwd)).toBe(operation)
    await expect(requireGitIdle(cwd, 'rewinding')).rejects.toThrow(
      `A ${operation} is in progress in this workspace. Finish or abort it before rewinding.`,
    )
  })

  it('finds a revert, and lets a resolved squash be', async () => {
    const cwd = conflicting()
    writeFileSync(join(cwd, 'README.md'), 'later\n')
    runGit(cwd, 'commit', '--quiet', '-am', 'later')
    attempt(cwd, 'revert', '--no-edit', 'HEAD~1')
    expect(await gitOperation(cwd)).toBe('revert')
    runGit(cwd, 'revert', '--abort')

    const squashed = conflicting()
    rmSync(join(squashed, 'README.md'))
    runGit(squashed, 'checkout', '--quiet', 'HEAD', '--', 'README.md')
    attempt(squashed, 'merge', '--squash', 'main')
    runGit(squashed, 'add', 'README.md')
    expect(await gitOperation(squashed)).toBeUndefined()
  })
})
