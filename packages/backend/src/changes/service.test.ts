import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createSessionLog } from '../sessions/log.ts'
import { createTerminalService, type TerminalService } from '../terminals/service.ts'
import { createArchiver, type WorkspaceUsers } from '../workspaces/archive.ts'
import type { WorkspacePaths } from '../workspaces/create.ts'
import { createReferenceService, type ReferenceService } from './references.ts'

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
let terminals: TerminalService
let api: string
let web: string
let handbook: string
let references: ReferenceService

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
  references = createReferenceService({ db, changeFolder: (id) => dir.path(`changes/${id}`) })
  const archiver = createArchiver({ db, paths, users, shellEnv, references })
  const env = {
    HOME: dir.root,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    SHELL: '/bin/zsh',
    USER: 'test',
  }
  terminals = createTerminalService({
    db,
    dataDir: dir.path('data'),
    env,
    actionEnv: async () => env,
    killAfterMs: 300,
  })
  commands = createCommandHandlers({
    db,
    secrets: {} as Secrets,
    paths,
    archiver,
    shellEnv,
    terminals,
    changeFolder: (id) => dir.path(`changes/${id}`),
    references,
  })
  api = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('api'))))).repo.id
  web = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('web'))))).repo.id
  handbook = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('handbook')))))
    .repo.id
})
afterAll(async () => {
  await terminals.closeAll()
  await db.close()
  dir.cleanup()
})

const ready = (id: string) => expect.poll(() => db.reads.getWorkspace(id)?.state).toBe('ready')

describe('grouping workspaces into a change', { timeout: 30_000 }, () => {
  it('puts workspaces of their own changes together, and drops the changes left empty', async () => {
    const one = (await commands['workspaces.create']({ repoId: api })).workspace
    const two = (await commands['workspaces.create']({ repoId: web })).workspace
    const before = [one.changeId, two.changeId]
    const { change } = await commands['changes.group']({
      workspaceIds: [one.id, two.id],
      title: 'Both',
    })
    expect(change).toMatchObject({ title: 'Both', workspaceIds: [one.id, two.id] })
    for (const id of before) expect(db.reads.getChange(id)).toBeUndefined()
    await expect(commands['changes.group']({ workspaceIds: [one.id, two.id] })).rejects.toThrow(
      'same change',
    )
  })
})

describe('a workspace joining a change that exists', { timeout: 30_000 }, () => {
  it('moves a workspace of its own in, drops the change it leaves, and refuses what can’t be', async () => {
    const { change, workspaces } = await commands['changes.create']({
      title: 'Billing',
      workspaces: [{ repoId: api }],
    })
    const alone = (await commands['workspaces.create']({ repoId: web })).workspace
    const left = alone.changeId
    const joined = await commands['changes.join']({ workspaceId: alone.id, changeId: change.id })
    expect(joined.change.workspaceIds).toEqual([workspaces[0]?.id, alone.id])
    expect(db.reads.getChange(left)).toBeUndefined()
    // Not again, and not a second in one repository, or one that is already in a group.
    await expect(
      commands['changes.join']({ workspaceId: alone.id, changeId: change.id }),
    ).rejects.toThrow('already in that change')
    const twin = (await commands['workspaces.create']({ repoId: web })).workspace
    await expect(
      commands['changes.join']({ workspaceId: twin.id, changeId: change.id }),
    ).rejects.toThrow('has a workspace in this repository')
    const other = (await commands['workspaces.create']({ repoId: api })).workspace
    await expect(
      commands['changes.join']({ workspaceId: workspaces[0]?.id ?? '', changeId: other.changeId }),
    ).rejects.toThrow('change of its own')
    await expect(
      commands['changes.join']({ workspaceId: other.id, changeId: 'nothing' }),
    ).rejects.toThrow()
  })
})

describe('what a change has used', { timeout: 30_000 }, () => {
  it('adds up its chats by workspace, with the coordinator on its own', async () => {
    const { change, workspaces } = await commands['changes.create']({
      title: 'Usage',
      workspaces: [{ repoId: api }, { repoId: web }],
    })
    const log = createSessionLog(db)
    const result = (cost: number | undefined) => ({
      type: 'agent' as const,
      eventId: `r-${Math.random()}`,
      turnId: 't1',
      rawPayload: {
        type: 'result',
        usage: { input_tokens: 100, output_tokens: 50 },
        ...(cost !== undefined && { total_cost_usd: cost }),
      },
    })
    const chat = await db.write('createSession', {
      workspaceId: workspaces[0]?.id as string,
      agentType: 'claude',
    })
    await log.append(chat.id, [result(0.5)])
    const coordinator = await db.write('createSession', {
      workspaceId: null,
      changeId: change.id,
      agentType: 'claude',
    } as never)
    await db.write('updateChange', { id: change.id, coordinatorSessionId: coordinator.id })
    await log.append(coordinator.id, [result(undefined)])
    const { parts } = await commands['changes.usage']({ id: change.id })
    expect(parts).toEqual([
      { label: 'api', tokens: 150, costUsd: 0.5, withoutCost: 0 },
      { label: 'Coordinator', tokens: 150, costUsd: null, withoutCost: 1 },
    ])
  })
})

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

  it('pulls the latest into each workspace, a conflict stopping only its own', async () => {
    const { workspaces } = await commands['changes.create']({
      branch: 'feat/pull',
      workspaces: [{ repoId: api }, { repoId: web }],
    })
    const [one, two] = workspaces
    if (!one || !two) throw new Error('Both should be made')
    await ready(one.id)
    await ready(two.id)
    // The first repository moves on; the second moves on in the same line the workspace edits.
    const commit = (cwd: string, file: string, text: string) => {
      writeFileSync(join(cwd, file), text)
      runGit(cwd, 'add', '.')
      runGit(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', text)
    }
    commit(dir.path('api'), 'other.txt', 'upstream\n')
    commit(two.directoryPath, 'README.md', 'mine\n')
    commit(dir.path('web'), 'README.md', 'theirs\n')

    const before = (await commands['changes.branchStatus']({ id: one.changeId })).workspaces
    expect(before.map((w) => [w.workspaceId, w.status?.behindTarget])).toEqual([
      [one.id, 1],
      [two.id, 1],
    ])
    const pulled = (await commands['changes.pullLatest']({ id: one.changeId })).workspaces
    expect(pulled).toEqual([
      { workspaceId: one.id, result: expect.objectContaining({ result: 'updated' }) },
      { workspaceId: two.id, result: expect.objectContaining({ result: 'conflict' }) },
    ])
    // The conflict is left in place, in its own workspace.
    expect(runGit(two.directoryPath, 'status', '--porcelain')).toContain('README.md')
    expect(runGit(one.directoryPath, 'log', '--format=%s', '-1')).toBe('upstream')
  })

  it('runs every workspace’s run script together, and stops them all', async () => {
    await db.write('updateRepo', { id: api, runScript: 'echo api; sleep 30' })
    // This repository has nothing to run.
    await db.write('updateRepo', { id: web, runScript: null, actions: [] })
    const docs = (await db.write('addRepo', await inspectRepository(initRepo(dir.path('docs')))))
      .repo.id
    await db.write('updateRepo', { id: docs, runScript: 'echo docs; sleep 30' })
    const { workspaces } = await commands['changes.create']({
      branch: 'feat/run',
      workspaces: [{ repoId: api }, { repoId: web }, { repoId: docs }],
    })
    for (const workspace of workspaces) await ready(workspace.id)
    const changeId = workspaces[0]?.changeId ?? ''
    const started = (await commands['changes.run']({ id: changeId })).workspaces
    expect(started).toEqual([
      { workspaceId: workspaces[0]?.id, action: 'Run script' },
      { workspaceId: workspaces[1]?.id },
      { workspaceId: workspaces[2]?.id, action: 'Run script' },
    ])
    const running = () => workspaces.filter((w) => terminals.actionsRunning(w.id)).length
    expect(running()).toBe(2)
    expect((await commands['changes.stopRun']({ id: changeId })).stopped).toBe(2)
    expect(running()).toBe(0)
  })
})

describe('a change that reads a repository for context', { timeout: 30_000 }, () => {
  it('makes the copy beside the workspaces, and has no workspace in it', async () => {
    const { change, workspaces } = await commands['changes.create']({
      title: 'Reads handbook',
      workspaces: [{ repoId: api }, { repoId: web }],
      references: [{ repoId: handbook }, { repoId: api }],
    })
    // A repository it works in isn't also read.
    expect(change.references.map((r) => r.repoName)).toEqual(['handbook'])
    expect(change.workspaceIds).toEqual(workspaces.map((w) => w.id))
    await references.settled(change.id)
    const [copy] = (await commands['changes.get']({ id: change.id })).change.references
    expect(copy?.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(copy?.path ?? '', 'README.md'))).toBe(true)
    // It isn't a workspace: no branch was made in it.
    expect(runGit(dir.path('handbook'), 'branch', '--list')).not.toContain('feat')
    expect(db.reads.listWorkspaces().some((w) => w.repoId === handbook)).toBe(false)
  })

  it('is read by the change of one a new workspace makes', async () => {
    const { workspace } = await commands['workspaces.create']({
      repoId: web,
      references: [{ repoId: handbook }],
    })
    const { change } = await commands['changes.get']({ id: workspace.changeId })
    expect(change.workspaceIds).toEqual([workspace.id])
    expect(change.references.map((r) => r.repoName)).toEqual(['handbook'])
    await references.settled(workspace.changeId)
    expect(references.folders(workspace.changeId)).toHaveLength(1)
  })

  it('has its copies deleted when it is archived, and made again when it is restored', async () => {
    const { change, workspaces } = await commands['changes.create']({
      title: 'Archived reader',
      workspaces: [{ repoId: api }],
      references: [{ repoId: handbook }],
    })
    await references.settled(change.id)
    for (const workspace of workspaces) await ready(workspace.id)
    const path = references.folders(change.id)[0]?.path ?? ''
    expect(existsSync(path)).toBe(true)

    const archived = await commands['changes.archive']({ id: change.id })
    expect(archived.failed).toEqual([])
    expect(existsSync(path)).toBe(false)
    // Still listed, so restoring brings it back.
    expect((await commands['changes.get']({ id: change.id })).change.references).toHaveLength(1)

    await commands['changes.restore']({ id: change.id })
    await references.settled(change.id)
    expect(existsSync(join(path, 'README.md'))).toBe(true)
  })
})
