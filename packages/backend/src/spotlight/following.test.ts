import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runGit } from '../git/test-repos.ts'
import {
  addWorkspace,
  copied,
  dirtyRoot,
  git,
  headBranch,
  id,
  lines,
  read,
  refs,
  repoId,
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

/** Spotlight following a workspace while it’s on, against real repositories. */

describe('while it’s on', () => {
  it('follows later changes: edits, deletions and commits', async () => {
    await spotlight.start(id)
    work()
    rmSync(join(tree, 'old.txt'))
    await spotlight.sync(repoId)

    expect(read('app.txt')).toBe('changed in oak\n')
    expect(there('old.txt')).toBe(false)
    expect(git(root, 'rev-parse', 'HEAD')).toBe(tip('oak'))
    expect(lines()).toContain('Synced 4 files.')

    rmSync(join(tree, 'fresh.txt'))
    await spotlight.sync(repoId)
    expect(there('fresh.txt')).toBe(false)
    // All of it Spotlight's own doing, so nothing needed keeping.
    expect(refs('copy')).toEqual([])
  })

  it('syncs when the watcher says something changed', async () => {
    await spotlight.start(id)
    write('app.txt', 'seen\n')
    watched.get(tree)?.()
    await spotlight.sync(repoId)
    expect(read('app.txt')).toBe('seen\n')
  })

  it('does nothing when nothing in the workspace changed', async () => {
    await spotlight.start(id)
    const before = spotlight.status(repoId).lines.length
    write('app.txt', 'edited in root\n', root)
    await spotlight.sync(repoId)
    expect(read('app.txt')).toBe('edited in root\n')
    expect(spotlight.status(repoId).lines).toHaveLength(before)
  })

  it('keeps a copy of changes made in the folder before replacing them', async () => {
    await spotlight.start(id)
    write('app.txt', 'edited in root\n', root)
    write('made-here.txt', 'mine\n', root)
    write('app.txt', 'oak again\n')
    await spotlight.sync(repoId)

    expect(read('app.txt')).toBe('oak again\n')
    expect(there('made-here.txt')).toBe(false)
    const [copy, ...more] = refs('copy')
    expect(more).toEqual([])
    expect(copied(copy as string, 'app.txt')).toBe('edited in root')
    expect(copied(copy as string, 'made-here.txt')).toBe('mine')
    expect(lines()).toContain(copy)
  })

  it('keeps a commit made in the folder', async () => {
    await spotlight.start(id)
    write('app.txt', 'committed in root\n', root)
    runGit(root, 'commit', '--quiet', '-am', 'In the root')
    const made = git(root, 'rev-parse', 'HEAD')
    write('app.txt', 'oak again\n')
    await spotlight.sync(repoId)

    const [copy] = refs('copy')
    expect(git(root, 'rev-parse', `${copy}^1`)).toBe(made)
    expect(tip('main')).not.toBe(made)
  })

  it('leaves a branch alone that someone switched the folder to', async () => {
    runGit(root, 'branch', 'side')
    await spotlight.start(id)
    runGit(root, 'switch', '--quiet', 'side')
    const side = tip('side')
    work()
    await spotlight.sync(repoId)

    expect(headBranch()).toBe('detached')
    expect(tip('side')).toBe(side)
  })

  it('leaves what the folder ignored, whatever the workspace ignores', async () => {
    await spotlight.start(id)
    write('.gitignore', 'build/\n')
    await spotlight.sync(repoId)
    // Made in the folder after the workspace's rules took over, but ignored before them.
    write('node_modules/late.js', 'late\n', root)
    write('app.txt', 'again\n')
    await spotlight.sync(repoId)
    write('app.txt', 'and again\n')
    await spotlight.sync(repoId)

    expect(read('app.txt')).toBe('and again\n')
    expect(read('.env')).toBe('SECRET=root\n')
    expect(read('node_modules/dep/index.js')).toBe('dep\n')
    expect(read('node_modules/late.js')).toBe('late\n')
    expect(refs('copy')).toEqual([])

    await spotlight.stop(repoId)
    expect(read('.env')).toBe('SECRET=root\n')
    expect(read('node_modules/late.js')).toBe('late\n')
    expect(status()).toBe('')
  })

  it('never writes a workspace’s file over one the folder ignored', async () => {
    write('.gitignore', 'node_modules/\n')
    write('.env', 'SECRET=committed\n')
    runGit(tree, 'add', '.')
    runGit(tree, 'commit', '--quiet', '-m', 'Commit an env file')
    await spotlight.start(id)
    write('app.txt', 'again\n')
    await spotlight.sync(repoId)
    write('.env', 'SECRET=changed\n')
    await spotlight.sync(repoId)
    expect(read('.env')).toBe('SECRET=root\n')

    await spotlight.stop(repoId)
    expect(read('.env')).toBe('SECRET=root\n')
  })

  it('updates an ignored-before file that it put there itself', async () => {
    write('.gitignore', '.env\n')
    mkdirSync(join(tree, 'node_modules'), { recursive: true })
    write('node_modules/vendored.js', 'one\n')
    await spotlight.start(id)
    expect(read('node_modules/vendored.js')).toBe('one\n')
    write('node_modules/vendored.js', 'two\n')
    await spotlight.sync(repoId)
    expect(read('node_modules/vendored.js')).toBe('two\n')
  })

  it('skips syncing while either side is mid-merge, saying so once', async () => {
    await spotlight.start(id)
    write('app.txt', 'oak\n')
    runGit(tree, 'commit', '--quiet', '-am', 'Oak')
    write('other.txt', 'x\n', root)
    runGit(root, 'switch', '--quiet', '-c', 'theirs', 'main')
    write('app.txt', 'theirs\n', root)
    runGit(root, 'add', 'app.txt')
    runGit(root, 'commit', '--quiet', '-m', 'Theirs')
    expect(() => runGit(tree, 'merge', 'theirs')).toThrow()

    const before = read('app.txt')
    await spotlight.sync(repoId)
    await spotlight.sync(repoId)
    expect(read('app.txt')).toBe(before)
    expect(
      lines().match(/Skipping sync: merge\/rebase in progress in the workspace/g),
    ).toHaveLength(1)

    runGit(tree, 'merge', '--abort')
    await spotlight.sync(repoId)
    expect(read('app.txt')).toBe('oak\n')
  })

  it('switches to another workspace, keeping what the folder first held', async () => {
    dirtyRoot()
    const original = rootState()
    await spotlight.start(id)
    const pine = await addWorkspace('pine')
    write('app.txt', 'pine\n', pine.folder)
    await spotlight.start(pine.id)

    expect(read('app.txt')).toBe('pine\n')
    expect(spotlight.status(repoId).workspaceId).toBe(pine.id)
    expect(watched.has(tree)).toBe(false)
    expect(watched.has(pine.folder)).toBe(true)
    expect(refs('original')).toHaveLength(1)

    await spotlight.stop(repoId)
    expect(rootState()).toEqual(original)
  })
})
