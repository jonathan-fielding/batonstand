import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHECKPOINT_REFS } from '../checkpoints/checkpointer.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createSpotlightService, type SpotlightService } from './service.ts'

/** Against real repositories: above all, that nothing in the folder is ever lost. */
let dir: ReturnType<typeof fixtureDir>
let db: Database
let spotlight: SpotlightService
/** The repository's own folder, and the workspaces' worktrees. */
let root: string
let tree: string
let repoId: string
let id: string
/** What a watched change would call, per folder; tests call it, or use `sync`. */
let watched: Map<string, () => void>

const write = (path: string, content: string, folder = tree) => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), content)
}
const read = (path: string, folder = root) => readFileSync(join(folder, path), 'utf8')
const there = (path: string, folder = root) => existsSync(join(folder, path))
const git = (folder: string, ...args: string[]) => String(runGit(folder, ...args)).trim()
const tip = (branch: string) => git(root, 'rev-parse', `refs/heads/${branch}`)
const status = () => git(root, 'status', '--porcelain')
const headBranch = () => {
  try {
    return git(root, 'symbolic-ref', '--quiet', 'HEAD')
  } catch {
    return 'detached'
  }
}
const lines = () =>
  spotlight
    .status(repoId)
    .lines.map((line) => line.text)
    .join('\n')
const refs = (kind: string) =>
  git(root, 'for-each-ref', '--format=%(refname)', CHECKPOINT_REFS)
    .split('\n')
    .filter((ref) => ref.includes(`spotlight-${repoId}-${kind}`))
/** A file as a copy kept it. */
const copied = (ref: string, path: string) => git(root, 'show', `${ref}:${path}`)

const service = () =>
  createSpotlightService({
    db,
    watch: async (folder, onChange) => {
      watched.set(folder, onChange)
      return () => watched.delete(folder)
    },
  })

async function addWorkspace(name: string) {
  const folder = dir.path(name)
  runGit(root, 'worktree', 'add', '--quiet', '-b', name, folder)
  const workspace = await db.write('createWorkspace', {
    repoId,
    name,
    branch: name,
    directoryPath: folder,
    targetBranch: 'main',
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  return { id: workspace.id, folder }
}

beforeEach(async () => {
  dir = fixtureDir()
  root = initRepo(dir.path('repo'))
  write('.gitignore', '.env\nnode_modules/\n', root)
  write('app.txt', 'app\n', root)
  write('old.txt', 'old\n', root)
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'Files')
  write('.env', 'SECRET=root\n', root)
  write('node_modules/dep/index.js', 'dep\n', root)

  db = await openDatabase({
    path: dir.path('app.db'),
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const added = await db.write('addRepo', {
    name: 'repo',
    rootPath: root,
    remoteUrl: null,
    defaultBranch: 'main',
  })
  repoId = added.repo.id
  await db.write('updateRepo', { id: repoId, spotlightTesting: true })
  ;({ id, folder: tree } = await addWorkspace('oak'))
  watched = new Map()
  spotlight = service()
})

afterEach(async () => {
  await spotlight.close()
  await db.close()
  dir.cleanup()
})

/** The folder with work of its own: committed, staged, unstaged and untracked. */
function dirtyRoot() {
  write('app.txt', 'staged in root\n', root)
  runGit(root, 'add', 'app.txt')
  write('app.txt', 'unstaged in root\n', root)
  write('notes/mine.txt', 'untracked\n', root)
  rmSync(join(root, 'old.txt'))
}

function work() {
  write('feature.txt', 'feature\n')
  runGit(tree, 'add', 'feature.txt')
  runGit(tree, 'commit', '--quiet', '-m', 'Feature')
  write('app.txt', 'changed in oak\n')
  write('fresh.txt', 'untracked in oak\n')
  write('.env', 'SECRET=oak\n')
}

const rootState = () => ({
  head: headBranch(),
  commit: git(root, 'rev-parse', 'HEAD'),
  status: status(),
  staged: git(root, 'diff', '--cached'),
  unstaged: git(root, 'diff'),
})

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

    spotlight = service()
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

    spotlight = service()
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
