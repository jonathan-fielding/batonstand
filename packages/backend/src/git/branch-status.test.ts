import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { branchStatus } from './branch-status.ts'
import { fixtureDir, initRepo, runGit } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

/** A clone of a bare "remote", on branch `feature`, pushed with its upstream set. */
function setup(name: string) {
  const remote = dir.path(`${name}-remote.git`)
  const seed = initRepo(dir.path(`${name}-seed`))
  runGit(dir.root, 'clone', '--quiet', '--bare', seed, remote)
  const clone = dir.path(name)
  runGit(dir.root, 'clone', '--quiet', remote, clone)
  runGit(clone, 'switch', '--quiet', '-c', 'feature')
  runGit(clone, 'push', '--quiet', '-u', 'origin', 'feature')
  return { clone, seed, remote }
}

const commit = (cwd: string, file: string) => {
  writeFileSync(join(cwd, file), `${file}\n`)
  runGit(cwd, 'add', file)
  runGit(cwd, 'commit', '--quiet', '-m', file)
}

describe('branchStatus', () => {
  it('counts uncommitted files, leaving out .context and counting a rename once', async () => {
    const { clone } = setup('dirty')
    commit(clone, 'old.txt')
    runGit(clone, 'mv', 'old.txt', 'new.txt')
    writeFileSync(join(clone, 'untracked.txt'), 'x\n')
    mkdirSync(join(clone, '.context'))
    writeFileSync(join(clone, '.context/notes.md'), 'x\n')
    expect(await branchStatus(clone, 'main')).toMatchObject({
      uncommitted: 2,
      hasRemote: true,
      upstream: 'origin/feature',
      ahead: 1,
      behind: 0,
      commitsAhead: 1,
      operation: null,
    })
  })

  it('sees a branch that diverged from its upstream', async () => {
    const { clone, remote } = setup('diverged')
    // Someone else pushes to the branch, and this clone commits too.
    const other = dir.path('diverged-other')
    runGit(dir.root, 'clone', '--quiet', '--branch', 'feature', remote, other)
    commit(other, 'theirs.txt')
    runGit(other, 'push', '--quiet')
    commit(clone, 'mine.txt')
    runGit(clone, 'fetch', '--quiet')
    expect(await branchStatus(clone, 'main')).toMatchObject({ ahead: 1, behind: 1, uncommitted: 0 })
  })

  it('works without a remote or an upstream', async () => {
    const repo = initRepo(dir.path('local'))
    runGit(repo, 'switch', '--quiet', '-c', 'feature')
    commit(repo, 'a.txt')
    expect(await branchStatus(repo, 'main')).toMatchObject({
      hasRemote: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      commitsAhead: 1,
    })
  })
})
