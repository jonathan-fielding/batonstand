import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DELETE_BRANCH_SETTING, repoEnvironmentSetting } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { archiveHeadRef, createArchiver, type WorkspaceUsers } from './archive.ts'
import { createWorkspace, type WorkspacePaths } from './create.ts'
import { createRepoRemover } from './remove.ts'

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

const remover = () =>
  createRepoRemover({ db, archiver: createArchiver({ db, paths, users, shellEnv }) })

let count = 0
async function repository() {
  const root = initRepo(dir.path(`repo-${++count}`))
  writeFileSync(join(root, 'file.txt'), 'one\n')
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'Files')
  const { repo } = await db.write('addRepo', await inspectRepository(root))
  return { root, repo }
}

async function workspaceIn(repoId: string) {
  const created = await createWorkspace(db, paths, { repoId }, { shellEnv })
  return created.initialized
}

const branches = (root: string) => runGit(root, 'branch', '--format=%(refname:short)')

describe('removing a repository', () => {
  it('archives its workspaces, keeping branches and the folder, and forgets it', async () => {
    const { root, repo } = await repository()
    const open = await workspaceIn(repo.id)
    const gone = await workspaceIn(repo.id)
    await createArchiver({ db, paths, users, shellEnv })
      .archive(gone.id)
      .then(({ finished }) => finished)
    writeFileSync(join(open.directoryPath, 'unsaved.txt'), 'not committed\n')
    const session = await db.write('createSession', { workspaceId: open.id, agentType: 'claude' })
    await db.write('setSetting', { key: repoEnvironmentSetting(repo.id), value: 'A=1' })
    // Even for someone who has archiving delete branches: this isn't what they asked for.
    await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: true })

    await remover().remove(repo.id)
    await db.write('setSetting', { key: DELETE_BRANCH_SETTING, value: false })

    expect(db.reads.getRepo(repo.id)).toBeUndefined()
    expect(db.reads.getWorkspace(open.id)).toBeUndefined()
    expect(db.reads.getWorkspace(gone.id)).toBeUndefined()
    expect(db.reads.getSession(session.id)).toBeUndefined()
    expect(db.reads.getStoredSetting(repoEnvironmentSetting(repo.id))).toBeUndefined()
    expect(stopped).toContain(open.id)
    expect(existsSync(open.directoryPath)).toBe(false)
    expect(existsSync(join(root, 'file.txt'))).toBe(true)
    expect(branches(root)).toContain(open.branch)
    // The commit and files that were saved can still be reached.
    expect(runGit(root, 'for-each-ref', archiveHeadRef(open.id))).not.toBe('')
    // And it can be added again.
    expect((await db.write('addRepo', await inspectRepository(root))).existing).toBe(false)
  })

  it('changes nothing when a workspace needs the user’s say first', async () => {
    const { root, repo } = await repository()
    const first = await workspaceIn(repo.id)
    const merging = await workspaceIn(repo.id)
    const head = runGit(root, 'rev-parse', 'HEAD').trim()
    const gitDir = runGit(merging.directoryPath, 'rev-parse', '--absolute-git-dir').trim()
    writeFileSync(join(gitDir, 'MERGE_HEAD'), `${head}\n`)

    await expect(remover().remove(repo.id)).rejects.toThrow('can’t be archived yet')
    expect(db.reads.getRepo(repo.id)).toBeDefined()
    expect(db.reads.getWorkspace(first.id)?.state).toBe('ready')
    expect(existsSync(first.directoryPath)).toBe(true)
  })

  it('leaves workspace folders alone when the repository’s folder has gone', async () => {
    const { root, repo } = await repository()
    const workspace = await workspaceIn(repo.id)
    rmSync(root, { recursive: true })

    await remover().remove(repo.id)
    expect(db.reads.getRepo(repo.id)).toBeUndefined()
    expect(existsSync(join(workspace.directoryPath, 'file.txt'))).toBe(true)
  })

  it('keeps a change of several going without the repository, and drops one left empty', async () => {
    const a = await repository()
    const b = await repository()
    const change = await db.write('createChange', { title: 'Both' })
    const inChange = async (repoId: string) =>
      (await createWorkspace(db, paths, { repoId, changeId: change.id }, { shellEnv })).initialized
    await inChange(a.repo.id)
    const joined = await inChange(b.repo.id)
    const told: string[] = []
    const withNote = () =>
      createRepoRemover({
        db,
        archiver: createArchiver({ db, paths, users, shellEnv }),
        changeLost: (id, name) => told.push(`${id}:${name}`),
      })
    await withNote().remove(a.repo.id)
    expect(db.reads.getChange(change.id)).toBeDefined()
    expect(db.reads.listChangeWorkspaces(change.id).map((w) => w.id)).toEqual([joined.id])
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(':')

    await withNote().remove(b.repo.id)
    expect(db.reads.getChange(change.id)).toBeUndefined()
  })

  it('says when it’s already gone', async () => {
    await expect(remover().remove('nothing')).rejects.toThrow('no longer exists')
  })
})
