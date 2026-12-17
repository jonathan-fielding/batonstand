import { statSync, utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { git } from './git.ts'
import { fixtureDir, initRepo, runGit } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

describe('git', () => {
  it('survives git exiting before it reads its input', async () => {
    // Many quick runs: some exit before stdin is closed, which used to throw EPIPE.
    const results = await Promise.all(
      Array.from({ length: 50 }, () => git('/', ['--version'], { input: 'x'.repeat(256 * 1024) })),
    )
    expect(results.every((result) => result.ok && result.stdout.startsWith('git version'))).toBe(
      true,
    )
  })

  it('reports a failure without throwing', async () => {
    const result = await git('/nonexistent-folder', ['status'])
    expect(result).toMatchObject({ ok: false })
    expect(result.code).not.toBe(0)
  })

  it('reads status without writing the index, which would take its lock', async () => {
    const repo = initRepo(dir.path('status'))
    const worktree = dir.path('status-worktree')
    runGit(repo, 'worktree', 'add', '--quiet', '-b', 'work', worktree)
    const index = resolve(worktree, runGit(worktree, 'rev-parse', '--git-path', 'index'))
    // Touched, unchanged: git status would refresh the index for it, taking its lock.
    const later = new Date(Date.now() + 5_000)
    utimesSync(join(worktree, 'README.md'), later, later)
    const before = statSync(index).mtimeMs
    expect(await git(worktree, ['status', '--porcelain'])).toMatchObject({ ok: true, stdout: '' })
    expect(statSync(index).mtimeMs).toBe(before)
  })
})
