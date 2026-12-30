import { describe, expect, it } from 'vitest'
import { runGit } from '../git/test-repos.ts'
import {
  addWorkspace,
  copied,
  db,
  dir,
  dirtyRoot,
  git,
  headBranch,
  id,
  lines,
  read,
  refs,
  repoId,
  restart,
  root,
  rootState,
  spotlight,
  status,
  there,
  tip,
  tree,
  watched,
  work,
  write,
} from './test-fixture.ts'

/**
 * Against real repositories: above all, that nothing in the folder is ever lost. Following a
 * workspace while it’s on is in following.test.ts, so that the two run side by side.
 */

describe('starting', () => {
  it('copies the workspace into the folder without moving any branch', async () => {
    work()
    const main = tip('main')
    await spotlight.start(id)

    expect(read('app.txt')).toBe('changed in oak\n')
    expect(read('feature.txt')).toBe('feature\n')
    expect(read('fresh.txt')).toBe('untracked in oak\n')
    expect(git(root, 'rev-parse', 'HEAD')).toBe(tip('oak'))
    expect(headBranch()).toBe('detached')
    expect(tip('main')).toBe(main)
    // Ignored files are each folder's own.
    expect(read('.env')).toBe('SECRET=root\n')
    expect(read('node_modules/dep/index.js')).toBe('dep\n')
    expect(spotlight.status(repoId).workspaceId).toBe(id)
    expect(watched.has(tree)).toBe(true)
  })

  it('is refused while the repository setting is off', async () => {
    await db.write('updateRepo', { id: repoId, spotlightTesting: false })
    expect(() => spotlight.start(id)).toThrow(/settings/)
    expect(headBranch()).toBe('refs/heads/main')
  })

  it('is refused, changing nothing, while the folder is mid-merge', async () => {
    runGit(root, 'branch', 'side')
    write('app.txt', 'main\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'Main')
    runGit(root, 'switch', '--quiet', 'side')
    write('app.txt', 'side\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'Side')
    expect(() => runGit(root, 'merge', 'main')).toThrow()
    const before = read('app.txt')

    await expect(spotlight.start(id)).rejects.toThrow(/merge is in progress/)
    expect(read('app.txt')).toBe(before)
    expect(spotlight.status(repoId).workspaceId).toBeNull()
    expect(refs('original')).toEqual([])
  })

  it('is refused, changing nothing, while the workspace is mid-merge', async () => {
    work()
    runGit(tree, 'commit', '--quiet', '-am', 'More')
    write('app.txt', 'main\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'Main')
    expect(() => runGit(tree, 'merge', 'main')).toThrow()

    await expect(spotlight.start(id)).rejects.toThrow(/merge\/rebase in progress/)
    expect(read('app.txt')).toBe('main\n')
    expect(headBranch()).toBe('refs/heads/main')
    expect(refs('original')).toEqual([])
  })
})

describe('stopping', () => {
  it('puts the folder back exactly: branch, staged, unstaged, untracked and deleted', async () => {
    dirtyRoot()
    const original = rootState()
    const main = tip('main')
    work()
    await spotlight.start(id)
    write('app.txt', 'more\n')
    await spotlight.sync(repoId)
    await spotlight.stop(repoId)

    expect(rootState()).toEqual(original)
    expect(read('app.txt')).toBe('unstaged in root\n')
    expect(read('notes/mine.txt')).toBe('untracked\n')
    expect(there('old.txt')).toBe(false)
    expect(there('feature.txt')).toBe(false)
    expect(there('fresh.txt')).toBe(false)
    expect(read('.env')).toBe('SECRET=root\n')
    expect(tip('main')).toBe(main)
    expect(spotlight.status(repoId).workspaceId).toBeNull()
    expect(watched.size).toBe(0)
    expect(refs('sync')).toEqual([])
    expect(lines()).toContain('back as it was, on main')
  })

  it('keeps a copy of what was changed in the folder since the last sync', async () => {
    await spotlight.start(id)
    write('made-here.txt', 'mine\n', root)
    await spotlight.stop(repoId)
    expect(there('made-here.txt')).toBe(false)
    expect(copied(refs('copy')[0] as string, 'made-here.txt')).toBe('mine')
  })

  it('puts back a committed file even though the ignore rules cover it', async () => {
    write('node_modules/tracked.js', 'committed\n', root)
    runGit(root, 'add', '--force', 'node_modules/tracked.js')
    runGit(root, 'commit', '--quiet', '-m', 'Vendor')
    const pine = await addWorkspace('pine')
    await spotlight.start(pine.id)
    write('node_modules/tracked.js', 'edited during spotlight\n', root)
    await spotlight.stop(repoId)

    expect(read('node_modules/tracked.js')).toBe('committed\n')
    expect(copied(refs('copy')[0] as string, 'node_modules/tracked.js')).toBe(
      'edited during spotlight',
    )
    expect(status()).toBe('')
  })

  it('doesn’t drag back a branch that has moved meanwhile', async () => {
    dirtyRoot()
    await spotlight.start(id)
    // Main moves on from elsewhere.
    const other = dir.path('other')
    runGit(root, 'worktree', 'add', '--quiet', other, 'main')
    write('later.txt', 'later\n', other)
    runGit(other, 'add', 'later.txt')
    runGit(other, 'commit', '--quiet', '-m', 'Later')
    const moved = tip('main')
    runGit(root, 'worktree', 'remove', other)
    await spotlight.stop(repoId)

    expect(tip('main')).toBe(moved)
    expect(headBranch()).toBe('detached')
    expect(read('app.txt')).toBe('unstaged in root\n')
    expect(read('notes/mine.txt')).toBe('untracked\n')
    expect(lines()).toContain('git switch main')
    expect(spotlight.status(repoId).workspaceId).toBeNull()
  })

  it('doesn’t take a branch that another worktree has checked out', async () => {
    await spotlight.start(id)
    runGit(root, 'worktree', 'add', '--quiet', dir.path('other'), 'main')
    await spotlight.stop(repoId)
    expect(headBranch()).toBe('detached')
    expect(lines()).toContain('git switch main')
  })

  it('stays on, changing nothing, while the folder is mid-merge; or can be left', async () => {
    await spotlight.start(id)
    runGit(root, 'switch', '--quiet', '-c', 'a', 'main')
    write('app.txt', 'a\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'A')
    runGit(root, 'switch', '--quiet', '-c', 'b', 'main')
    write('app.txt', 'b\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'B')
    expect(() => runGit(root, 'merge', 'a')).toThrow()
    const before = read('app.txt')

    await expect(spotlight.stop(repoId)).rejects.toThrow(/merge is in progress/)
    expect(spotlight.status(repoId).workspaceId).toBe(id)
    expect(db.reads.getSpotlight(repoId)?.stopping).toBe(false)
    expect(watched.has(tree)).toBe(true)
    expect(read('app.txt')).toBe(before)

    await spotlight.stop(repoId, { leave: true })
    expect(spotlight.status(repoId).workspaceId).toBeNull()
    expect(read('app.txt')).toBe(before)
    expect(lines()).toContain(refs('original')[0])
  })

  it('happens when the followed workspace is stopped, as for an archive', async () => {
    await spotlight.start(id)
    expect(spotlight.activeIn(id)).toBe(true)
    await spotlight.stopWorkspace(id)
    expect(headBranch()).toBe('refs/heads/main')
    expect(spotlight.activeIn(id)).toBe(false)
  })
})

describe('after the app restarts', () => {
  it('carries on following, and can still put the folder back', async () => {
    dirtyRoot()
    const original = rootState()
    await spotlight.start(id)
    await spotlight.close()
    write('app.txt', 'while closed\n')

    restart()
    await spotlight.resume()
    expect(read('app.txt')).toBe('while closed\n')
    expect(watched.has(tree)).toBe(true)
    expect(refs('copy')).toEqual([])
    await spotlight.stop(repoId)
    expect(rootState()).toEqual(original)
  })

  it('finishes putting the folder back if it quit during that', async () => {
    dirtyRoot()
    const original = rootState()
    await spotlight.start(id)
    await spotlight.close()
    const row = db.reads.getSpotlight(repoId)
    if (!row) throw new Error('no spotlight')
    await db.write('setSpotlight', { ...row, stopping: true })

    restart()
    await spotlight.resume()
    expect(rootState()).toEqual(original)
    expect(db.reads.getSpotlight(repoId)).toBeUndefined()
  })
})

it('tells an agent what Spotlight is doing', async () => {
  expect(spotlight.output(id)).toBe('Spotlight testing is off.')
  await spotlight.start(id)
  expect(spotlight.output(id)).toContain('follows this workspace')
  const pine = await addWorkspace('pine')
  expect(spotlight.output(pine.id)).toContain('on for oak')
})
