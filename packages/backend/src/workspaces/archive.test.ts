import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DELETE_BRANCH_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { archiveHeadRef, createArchiver, type WorkspaceUsers } from './archive.ts'
import { createWorkspace, type WorkspacePaths } from './create.ts'
import { isSetupRunning } from './setup.ts'

/** Against real repositories. */
const dir = fixtureDir()
let db: Database
let paths: WorkspacePaths
const shellEnv = async () => ({ PATH: '/usr/bin:/bin', HOME: dir.root })
const stopped: string[] = []
const users: WorkspaceUsers = {
  agentsRunning: () => false,
  actionsRunning: () => false,
  stop: async (id) => {
    stopped.push(id)
  },
}
const archiver = (overrides: Partial<WorkspaceUsers> = {}) =>
  createArchiver({ db, paths, users: { ...users, ...overrides }, shellEnv })

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

let count = 0
/** A ready workspace of a fresh repository with a few committed files. */
async function setup(settings: { setupScript?: string; archiveScript?: string } = {}) {
  const root = initRepo(dir.path(`repo-${++count}`))
  writeFileSync(join(root, '.gitignore'), '.env\nbuild/\n')
  writeFileSync(join(root, 'kept.txt'), 'kept\n')
  writeFileSync(join(root, 'edited.txt'), 'one\n')
  writeFileSync(join(root, 'removed.txt'), 'going\n')
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'Files')
  writeFileSync(join(root, '.env'), 'SECRET=root\n')
  const { repo } = await db.write('addRepo', await inspectRepository(root))
  if (Object.keys(settings).length) await db.write('updateRepo', { id: repo.id, ...settings })
  const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
  const workspace = await created.initialized
  return { root, repo, workspace, folder: workspace.directoryPath }
}

/** Work of every kind: committed, staged, unstaged, untracked, deleted, and in `.context`. */
function doWork(folder: string) {
  writeFileSync(join(folder, 'committed.txt'), 'in a commit\n')
  runGit(folder, 'add', 'committed.txt')
  runGit(folder, 'commit', '--quiet', '-m', 'Work')
  writeFileSync(join(folder, 'edited.txt'), 'staged\n')
  runGit(folder, 'add', 'edited.txt')
  writeFileSync(join(folder, 'edited.txt'), 'not staged\n')
  rmSync(join(folder, 'removed.txt'))
  mkdirSync(join(folder, 'new dir'))
  writeFileSync(join(folder, 'new dir', 'untracked.bin'), Buffer.from([0, 1, 2, 255]))
  writeFileSync(join(folder, 'run.sh'), '#!/bin/sh\n')
  chmodSync(join(folder, 'run.sh'), 0o755)
  symlinkSync('kept.txt', join(folder, 'link'))
  mkdirSync(join(folder, '.context', 'notes'), { recursive: true })
  writeFileSync(join(folder, '.context', 'notes', 'plan.md'), '# Plan\n')
}

/** Every file of a folder except git's own and ignored ones, with its mode and contents. */
function files(folder: string, below = ''): Record<string, string> {
  const found: Record<string, string> = {}
  for (const name of readdirSync(join(folder, below))) {
    const path = below ? `${below}/${name}` : name
    if (path === '.git' || path === '.env' || path === 'build') continue
    const info = lstatSync(join(folder, path))
    if (info.isDirectory()) Object.assign(found, files(folder, path))
    else if (info.isSymbolicLink()) found[path] = `link ${readlinkSync(join(folder, path))}`
    else {
      const mode = info.mode & 0o111 ? 'executable' : 'file'
      found[path] = `${mode} ${readFileSync(join(folder, path)).toString('base64')}`
    }
  }
  return found
}

const state = (folder: string) => ({
  files: files(folder),
  head: runGit(folder, 'rev-parse', 'HEAD'),
  branch: runGit(folder, 'rev-parse', '--abbrev-ref', 'HEAD'),
  status: runGit(folder, 'status', '--porcelain', '--untracked-files=all'),
  staged: runGit(folder, 'diff', '--cached'),
})

async function archive(
  id: string,
  options?: Parameters<ReturnType<typeof archiver>['archive']>[1],
) {
  const result = await archiver().archive(id, options)
  await result.finished
  return db.reads.getWorkspace(id) as NonNullable<ReturnType<Database['reads']['getWorkspace']>>
}

async function restore(id: string, options?: { newBranch?: boolean }) {
  const result = await archiver().restore(id, options)
  if ('conflict' in result) throw new Error(`conflict: ${result.conflict.reason}`)
  await result.initialized
  return db.reads.getWorkspace(id) as NonNullable<ReturnType<Database['reads']['getWorkspace']>>
}

const conflictOf = async (id: string) => {
  const result = await archiver().restore(id)
  return 'conflict' in result ? result.conflict.reason : undefined
}

describe('archiving part of a change', () => {
  it('keeps the change going until its last workspace is archived, and brings it back with one', async () => {
    const change = await db.write('createChange', { title: 'Pair' })
    const member = async () => {
      const { repo } = await setup()
      return (
        await createWorkspace(db, paths, { repoId: repo.id, changeId: change.id }, { shellEnv })
      ).initialized
    }
    const one = { workspace: await member() }
    const two = { workspace: await member() }
    const live = () => db.reads.getChange(change.id)?.archivedAt ?? null
    expect(live()).toBeNull()
    await (await archiver().archive(one.workspace.id)).finished
    expect(live()).toBeNull()
    await (await archiver().archive(two.workspace.id)).finished
    expect(live()).not.toBeNull()
    const back = await archiver().restore(one.workspace.id)
    if ('initialized' in back) await back.initialized
    expect(live()).toBeNull()
  })
})

describe('archiving and restoring a workspace', () => {
  it('gives back the same files, commits and staged changes, and `.context`', async () => {
    const { root, workspace, folder } = await setup()
    doWork(folder)
    const before = state(folder)

    const archived = await archive(workspace.id)
    expect(archived).toMatchObject({ state: 'archived', warnings: [] })
    expect(archived.archivedAt).toBeGreaterThan(0)
    expect(existsSync(folder)).toBe(false)
    expect(runGit(root, 'worktree', 'list')).not.toContain(folder)
    // The branch stays, and the commit is kept even without it.
    expect(runGit(root, 'rev-parse', workspace.branch)).toBe(before.head)
    expect(runGit(root, 'rev-parse', archiveHeadRef(workspace.id))).toBe(before.head)
    expect(stopped).toContain(workspace.id)
    expect(db.reads.listWorkspaces().map((w) => w.id)).not.toContain(workspace.id)

    const restored = await restore(workspace.id)
    expect(restored).toMatchObject({
      state: 'ready',
      archivedAt: null,
      archive: null,
      warnings: [],
      branch: workspace.branch,
    })
    expect(state(folder)).toEqual(before)
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('SECRET=root\n')
    expect(runGit(folder, 'config', 'push.autoSetupRemote')).toBe('true')

    // And a second time round.
    writeFileSync(join(folder, 'again.txt'), 'more\n')
    const second = state(folder)
    await archive(workspace.id)
    await restore(workspace.id)
    expect(state(folder)).toEqual(second)
  })

  it.each([
    ['branchDeleted', (root: string, branch: string) => runGit(root, 'branch', '-D', branch)],
    [
      'branchDiverged',
      (root: string, branch: string) => {
        const tree = runGit(root, 'rev-parse', `${branch}^{tree}`)
        const commit = runGit(root, 'commit-tree', tree, '-p', branch, '-m', 'Elsewhere')
        runGit(root, 'update-ref', `refs/heads/${branch}`, commit)
      },
    ],
    [
      'branchTaken',
      (root: string, branch: string) =>
        runGit(root, 'worktree', 'add', '--quiet', `${root}-other`, branch),
    ],
  ])('says %s, and restores on a new branch leaving the old one alone', async (reason, meddle) => {
    const { root, workspace, folder } = await setup()
    doWork(folder)
    const before = state(folder)
    await archive(workspace.id)
    meddle(root, workspace.branch)
    const old = () => runGit(root, 'for-each-ref', `refs/heads/${workspace.branch}`)
    const left = old()

    expect(await conflictOf(workspace.id)).toBe(reason)
    expect(db.reads.getWorkspace(workspace.id)?.state).toBe('archived')
    expect(existsSync(folder)).toBe(false)

    const restored = await restore(workspace.id, { newBranch: true })
    expect(restored.branch).toBe(`${workspace.branch}-restored`)
    expect(state(folder)).toEqual({ ...before, branch: `${workspace.branch}-restored` })
    expect(old()).toBe(left)
  })

  it('deletes the branch when asked to, and brings its commits back on a new one', async () => {
    const { root, workspace, folder } = await setup()
    doWork(folder)
    const before = state(folder)
    await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: true })
    try {
      const archived = await archive(workspace.id)
      expect(archived.warnings).toEqual([])
      expect(runGit(root, 'branch', '--list', workspace.branch)).toBe('')
      expect(runGit(root, 'rev-parse', archiveHeadRef(workspace.id))).toBe(before.head)
      expect(await conflictOf(workspace.id)).toBe('branchDeleted')
      const restored = await restore(workspace.id, { newBranch: true })
      expect(restored.branch).toBe(`${workspace.branch}-restored`)
      expect(state(folder)).toEqual({ ...before, branch: restored.branch })
    } finally {
      await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: false })
    }
  })

  it.each([
    // The repository's own choice, the user's setting, and whether the branch goes.
    [null, false, false],
    [true, false, true],
    [false, true, false],
  ])('with the repository set to %s and the setting %s, deletes: %s', async (own, all, goes) => {
    const { root, repo, workspace } = await setup()
    await db.write('updateRepo', { id: repo.id, deleteBranchOnArchive: own })
    await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: all })
    try {
      await archive(workspace.id)
      expect(runGit(root, 'branch', '--list', workspace.branch) === '').toBe(goes)
    } finally {
      await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: false })
    }
  })

  it.each([
    ['the repo default branch', 'main'],
    ['the workspace’s target branch', 'release'],
  ])('never deletes %s', async (why, branch) => {
    const { root, repo, workspace, folder } = await setup()
    await db.write('updateRepo', { id: repo.id, deleteBranchOnArchive: true })
    // The workspace has that branch checked out (the repository's own folder moves off main).
    runGit(root, 'checkout', '--quiet', '-b', 'elsewhere')
    if (branch === 'release') {
      runGit(root, 'branch', 'release')
      await db.write('updateWorkspace', { id: workspace.id, targetBranch: 'release' })
    }
    runGit(folder, 'checkout', '--quiet', branch)
    const archived = await archive(workspace.id)
    expect(archived.warnings).toEqual([`Skipped deleting ${branch} because it is ${why}.`])
    expect(runGit(root, 'branch', '--list', branch)).not.toBe('')
  })

  it('keeps a detached HEAD detached', async () => {
    const { workspace, folder } = await setup()
    runGit(folder, 'checkout', '--quiet', '--detach')
    writeFileSync(join(folder, 'loose.txt'), 'x\n')
    runGit(folder, 'add', '.')
    runGit(folder, 'commit', '--quiet', '-m', 'Detached')
    const before = state(folder)
    await archive(workspace.id)
    await restore(workspace.id)
    expect(state(folder)).toEqual(before)
  })

  it('follows the branch that was checked out', async () => {
    const { workspace, folder } = await setup()
    runGit(folder, 'switch', '--quiet', '-c', 'renamed-by-the-agent')
    const archived = await archive(workspace.id)
    expect(archived.branch).toBe('renamed-by-the-agent')
    await restore(workspace.id)
    expect(runGit(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('renamed-by-the-agent')
  })

  it('won’t discard a git operation in progress unless asked', async () => {
    const { workspace, folder } = await setup()
    runGit(folder, 'switch', '--quiet', '-c', 'side')
    writeFileSync(join(folder, 'edited.txt'), 'side\n')
    runGit(folder, 'commit', '--quiet', '-am', 'Side')
    runGit(folder, 'switch', '--quiet', workspace.branch)
    writeFileSync(join(folder, 'edited.txt'), 'ours\n')
    runGit(folder, 'commit', '--quiet', '-am', 'Ours')
    expect(() => runGit(folder, 'merge', 'side')).toThrow()
    const conflicted = readFileSync(join(folder, 'edited.txt'), 'utf8')

    expect(await archiver().check(workspace.id)).toMatchObject({ gitOperation: 'merge' })
    await expect(archiver().archive(workspace.id)).rejects.toThrow('A merge is in progress')
    expect(db.reads.getWorkspace(workspace.id)?.state).toBe('ready')
    expect(existsSync(join(folder, 'edited.txt'))).toBe(true)

    await archive(workspace.id, { discardGitState: true })
    await restore(workspace.id)
    // The files are as they were, conflict markers and all.
    expect(readFileSync(join(folder, 'edited.txt'), 'utf8')).toBe(conflicted)
    expect(existsSync(join(folder, 'removed.txt'))).toBe(true)
  })

  it('won’t delete work in a nested repository unless agreed', async () => {
    const { workspace, folder } = await setup()
    initRepo(join(folder, 'vendor', 'lib'))
    mkdirSync(join(folder, 'build'))
    initRepo(join(folder, 'build', 'ignored'))
    // A clean clone holds nothing that isn't elsewhere.
    runGit(folder, 'clone', '--quiet', initRepo(dir.path(`upstream-${count}`)), 'vendor/clone')
    expect(await archiver().check(workspace.id)).toMatchObject({ unsaved: ['vendor/lib'] })
    await expect(archiver().archive(workspace.id)).rejects.toThrow('vendor/lib')
    expect(existsSync(join(folder, 'vendor', 'lib', 'README.md'))).toBe(true)
    await archive(workspace.id, { discardUnsaved: true })
    expect(existsSync(folder)).toBe(false)
  })

  it('runs the archive script in the workspace, and carries on if it fails', async () => {
    const out = dir.path('script.out')
    const { workspace, folder } = await setup({
      archiveScript: `echo "$BATONSTAND_WORKSPACE_NAME $PWD $(cat .env)" > ${out}; exit 3`,
    })
    const archived = await archive(workspace.id)
    expect(readFileSync(out, 'utf8')).toBe(`${workspace.name} ${folder} SECRET=root\n`)
    expect(archived.warnings).toEqual([expect.stringContaining('The archive script failed (3)')])
    expect(existsSync(folder)).toBe(false)
  })

  it('cancels a running setup first', async () => {
    const root = initRepo(dir.path(`repo-${++count}`))
    const { repo } = await db.write('addRepo', await inspectRepository(root))
    await db.write('updateRepo', { id: repo.id, setupScript: 'sleep 30' })
    const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
    const id = created.workspace.id
    while (!isSetupRunning(id)) await new Promise((resolve) => setTimeout(resolve, 10))
    const archived = await archive(id)
    await created.initialized
    expect(db.reads.getWorkspace(id)?.state).toBe('archived')
    expect(archived.archive).toMatchObject({ files: true })
  })

  it('leaves the workspace as it was if stopping or saving fails', async () => {
    const { workspace, folder } = await setup()
    const failing = archiver({
      stop: async () => {
        throw new Error('an agent wouldn’t stop')
      },
    })
    await expect(failing.archive(workspace.id)).rejects.toThrow('wouldn’t stop')
    expect(db.reads.getWorkspace(workspace.id)).toMatchObject({
      state: 'ready',
      archivedAt: null,
    })
    expect(existsSync(folder)).toBe(true)
  })

  it('never removes a folder that isn’t the workspace’s worktree', async () => {
    const { root, workspace, folder } = await setup()
    runGit(root, 'worktree', 'remove', '--force', folder)
    initRepo(folder)
    await expect(archiver().archive(workspace.id)).rejects.toThrow('isn’t this workspace’s')
    expect(existsSync(join(folder, 'README.md'))).toBe(true)
    // The repository itself is never taken for a workspace.
    await db.write('createWorkspace', {
      repoId: workspace.repoId,
      name: 'rooted',
      branch: 'main',
      directoryPath: root,
    })
    const rooted = db.reads.listWorkspaces().find((w) => w.name === 'rooted')
    await db.write('updateWorkspace', { id: rooted?.id ?? '', state: 'ready' })
    await expect(archiver().archive(rooted?.id ?? '')).rejects.toThrow('isn’t this workspace’s')
  })

  it('archives a workspace whose folder is gone, and brings the branch back', async () => {
    const { workspace, folder } = await setup()
    doWork(folder)
    const head = runGit(folder, 'rev-parse', 'HEAD')
    rmSync(folder, { recursive: true, force: true })
    const archived = await archive(workspace.id)
    expect(archived.archive).toEqual({ commit: head, detached: false, files: false })
    await restore(workspace.id)
    expect(runGit(folder, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(folder, 'committed.txt'))).toBe(true)
  })

  it('finishes an archive the app didn’t, and undoes one that had saved nothing', async () => {
    const first = await setup()
    doWork(first.folder)
    const before = state(first.folder)
    // The app closes while the archive script runs.
    await db.write('updateRepo', { id: first.repo.id, archiveScript: 'sleep 30' })
    const closing = archiver()
    await closing.archive(first.workspace.id)
    await closing.close()
    expect(existsSync(first.folder)).toBe(true)

    const second = await setup()
    await db.write('updateWorkspace', {
      id: second.workspace.id,
      state: 'archived',
      archivedAt: 1,
    })

    await archiver().recover()
    expect(existsSync(first.folder)).toBe(false)
    expect(db.reads.getWorkspace(second.workspace.id)).toMatchObject({
      state: 'ready',
      archivedAt: null,
    })
    expect(existsSync(second.folder)).toBe(true)
    await restore(first.workspace.id)
    expect(state(first.folder)).toEqual(before)
  })

  it('goes back to archived after a restore the app didn’t finish', async () => {
    const { workspace, folder } = await setup()
    doWork(folder)
    const before = state(folder)
    const archived = await archive(workspace.id)
    // As a restore leaves it just before it ends.
    await restore(workspace.id)
    await db.write('updateWorkspace', {
      id: workspace.id,
      state: 'initializing',
      archive: archived.archive,
    })
    await archiver().recover()
    expect(db.reads.getWorkspace(workspace.id)?.state).toBe('archived')
    expect(existsSync(folder)).toBe(false)
    await restore(workspace.id)
    expect(state(folder)).toEqual(before)
  })

  it('keeps the saved changes under another name if they can’t be put back', async () => {
    const { root, workspace, folder } = await setup()
    doWork(folder)
    await archive(workspace.id)
    // The checkpoint can't be read.
    const ref = `refs/batonstand-checkpoints/workspace-${workspace.id}-archive`
    runGit(root, 'update-ref', ref, 'HEAD')
    const restored = await restore(workspace.id)
    expect(restored.state).toBe('ready')
    const kept = /saved in (\S+?)\. /.exec(restored.warnings.join(' '))?.[1] ?? ''
    expect(runGit(root, 'rev-parse', kept)).toBe(runGit(root, 'rev-parse', ref))
  })

  it('gives a restored workspace other ports if its own were taken', async () => {
    const first = await setup()
    await archive(first.workspace.id)
    const next = await createWorkspace(db, paths, { repoId: first.repo.id }, { shellEnv })
    await next.initialized
    expect(next.workspace.port).toBe(first.workspace.port)
    const restored = await restore(first.workspace.id)
    expect(restored.port).not.toBe(next.workspace.port)
  })
})
