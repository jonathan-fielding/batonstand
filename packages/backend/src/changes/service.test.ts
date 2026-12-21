import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createArchiver, type WorkspaceUsers } from '../workspaces/archive.ts'
import type { WorkspacePaths } from '../workspaces/create.ts'

/** Starting, changing, archiving and restoring a change, against real repositories. */
const dir = fixtureDir()
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
const users: WorkspaceUsers = {
  agentsRunning: () => false,
  actionsRunning: () => false,
  stop: async () => {},
}
let db: Database
let commands: ReturnType<typeof createCommandHandlers>
let api: string
let web: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const paths: WorkspacePaths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
  const archiver = createArchiver({ db, paths, users, shellEnv })
  commands = createCommandHandlers({ db, secrets: {} as Secrets, paths, archiver, shellEnv })
  api = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('api'))))).repo.id
  web = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('web'))))).repo.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

const ready = (id: string) => expect.poll(() => db.reads.getWorkspace(id)?.state).toBe('ready')

describe('a change in several repositories', { timeout: 30_000 }, () => {
  it('starts a workspace in each, in order, on the change’s branch', async () => {
    const { change, workspaces, failed } = await commands['changes.create']({
      title: 'Team billing',
      goal: 'Teams pay',
      branch: 'feat/billing',
      workspaces: [{ repoId: api }, { repoId: web }],
      refs: [{ kind: 'jira', key: 'PAY-142', url: 'https://example.invalid/PAY-142' }],
    })
    expect(failed).toEqual([])
    expect(change).toMatchObject({
      title: 'Team billing',
      goal: 'Teams pay',
      branch: 'feat/billing',
      workspaceIds: workspaces.map((w) => w.id),
      refs: [{ key: 'PAY-142' }],
    })
    expect(workspaces.map((w) => [w.repoId, w.changePosition, w.branch])).toEqual([
      [api, 0, 'feat/billing'],
      [web, 1, 'feat/billing'],
    ])
    for (const workspace of workspaces) {
      await ready(workspace.id)
      expect(runGit(workspace.directoryPath, 'branch', '--show-current')).toBe('feat/billing')
    }
  })

  it('goes on without a repository that fails, and keeps nothing if none can start', async () => {
    const { change, workspaces, failed } = await commands['changes.create']({
      title: 'Half',
      workspaces: [{ repoId: 'missing' }, { repoId: web }],
    })
    expect(failed).toEqual([{ repoId: 'missing', message: 'That repository no longer exists.' }])
    expect(change.workspaceIds).toEqual([workspaces[0]?.id])

    const before = db.reads.listChanges().length
    await expect(
      commands['changes.create']({ title: 'None', workspaces: [{ repoId: 'missing' }] }),
    ).rejects.toThrow('That repository no longer exists.')
    expect(db.reads.listChanges().length).toBe(before)
    await expect(
      commands['changes.create']({ workspaces: [{ repoId: api }, { repoId: api }] }),
    ).rejects.toThrow('A change has one workspace in each repository.')
  })

  it('is renamed, loses a workspace to a change of its own, and is archived and restored', async () => {
    const { change, workspaces } = await commands['changes.create']({
      branch: 'feat/rename',
      workspaces: [{ repoId: api }, { repoId: web }],
    })
    const [first, second] = workspaces
    if (!first || !second) throw new Error('Both should be made')
    await ready(first.id)
    await ready(second.id)

    expect(
      (await commands['changes.update']({ id: change.id, title: 'One word' })).change,
    ).toMatchObject({ title: 'One word', named: true })
    const { workspace: out } = await commands['changes.removeWorkspace']({ workspaceId: second.id })
    expect(out.changeId).not.toBe(change.id)
    expect((await commands['changes.get']({ id: change.id })).change.workspaceIds).toEqual([
      first.id,
    ])
    expect((await commands['changes.get']({ id: out.changeId })).change).toMatchObject({
      branch: 'feat/rename',
      workspaceIds: [second.id],
    })

    const archived = await commands['changes.archive']({ id: change.id })
    expect(archived.failed).toEqual([])
    expect(archived.change.archivedAt).not.toBeNull()
    expect(db.reads.getWorkspace(first.id)?.state).toBe('archived')
    // The workspace taken out isn't archived with it.
    expect(db.reads.getWorkspace(second.id)?.state).toBe('ready')

    const restored = await commands['changes.restore']({ id: change.id })
    expect(restored.failed).toEqual([])
    expect(restored.change.archivedAt).toBeNull()
    await ready(first.id)
  })
})
