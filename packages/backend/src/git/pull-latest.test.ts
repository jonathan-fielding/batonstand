import { writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { gitOperation } from './busy.ts'
import { pullLatest } from './pull-latest.ts'
import { fixtureDir, runGit } from './test-repos.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

function setup(name: string, rebase?: boolean) {
  const origin = dir.path(`${name}-origin`)
  runGit(dir.root, 'init', '--quiet', '--bare', '-b', 'main', origin)
  const clone = dir.path(name)
  runGit(dir.root, 'clone', '--quiet', origin, clone)
  const commit = (cwd: string, file: string, text = 'x\n') => {
    writeFileSync(`${cwd}/${file}`, text)
    runGit(cwd, 'add', '.')
    runGit(cwd, 'commit', '--quiet', '-m', file)
  }
  commit(clone, 'base.txt')
  runGit(clone, 'push', '--quiet', 'origin', 'HEAD:main')
  runGit(clone, 'checkout', '--quiet', '-b', 'feature')
  if (rebase !== undefined) runGit(clone, 'config', 'pull.rebase', String(rebase))
  const other = dir.path(`${name}-other`)
  runGit(dir.root, 'clone', '--quiet', origin, other)
  return { clone, other, commit }
}

describe('pullLatest', () => {
  it('merges the target in by default, and says when there is nothing to pull', async () => {
    const { clone, other, commit } = setup('merge', false)
    commit(clone, 'mine.txt')
    commit(other, 'theirs.txt')
    runGit(other, 'push', '--quiet')
    expect(await pullLatest(clone, 'main')).toEqual({ result: 'updated', how: 'merge' })
    expect(runGit(clone, 'rev-list', '--merges', '--count', 'HEAD')).toBe('1')
    expect(await pullLatest(clone, 'main')).toEqual({ result: 'upToDate', how: 'merge' })
  })

  it('rebases when pull.rebase says so', async () => {
    const { clone, other, commit } = setup('rebase', true)
    commit(clone, 'mine.txt')
    commit(other, 'theirs.txt')
    runGit(other, 'push', '--quiet')
    expect(await pullLatest(clone, 'main')).toEqual({ result: 'updated', how: 'rebase' })
    expect(runGit(clone, 'rev-list', '--merges', '--count', 'HEAD')).toBe('0')
  })

  it('leaves conflicts in place, and refuses while they are', async () => {
    const { clone, other, commit } = setup('conflict', false)
    commit(clone, 'base.txt', 'mine\n')
    commit(other, 'base.txt', 'theirs\n')
    runGit(other, 'push', '--quiet')
    expect(await pullLatest(clone, 'main')).toEqual({ result: 'conflict', how: 'merge' })
    expect(await gitOperation(clone)).toBe('merge')
    await expect(pullLatest(clone, 'main')).rejects.toThrow(/merge is in progress/)
  })
})
