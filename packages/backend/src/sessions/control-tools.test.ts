import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  type AgentRunner,
  type ControlToolName,
  controlToolInputs,
  type RunnerListeners,
  type TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createGitHubClient } from '../github/client.ts'
import { createPullRequestService } from '../github/pull-requests.ts'
import { replay } from '../github/replay.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createArchiver } from '../workspaces/archive.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import {
  ASKING_TOOL_NAMES,
  controlServerTools,
  createControlTools,
  createRateLimiter,
} from './control-tools.ts'
import { createSessionLog } from './log.ts'
import { createSessionService } from './service.ts'

/**
 * The control tools' contract: each called as the agent calls it,
 * through the shared schema, against real repositories, the app's own commands and a scripted
 * agent that answers each message after a moment.
 */
class AnsweringRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  constructor(readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    this.status = 'working'
    this.listeners.onStatus('working')
    setTimeout(() => {
      this.listeners.onOutput({
        rawPayload: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'README.md' } },
              { type: 'text', text: `Done: ${turn.prompt.split('\n').at(-1)}` },
            ],
          },
        },
        turnId: turn.turnId,
        userMessageId: turn.userMessageId,
      })
      this.status = 'idle'
      this.listeners.onStatus('idle', turn.turnId)
    }, 150)
  }
  steer() {
    return undefined
  }
  async interrupt() {}
  close() {}
}

const dir = fixtureDir()
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
let db: Database
let paths: WorkspacePaths
let repoId: string
let repoRoot: string
let caller: { sessionId: string; workspaceId: string }
// biome-ignore lint/suspicious/noExplicitAny: each tool answers its own shape of JSON
let call: (name: ControlToolName, input?: Record<string, unknown>) => Promise<any>
const github = replay([
  {
    request: { method: 'GET', path: '/repos/acme/widgets/pulls/3' },
    response: {
      status: 200,
      body: {
        number: 3,
        html_url: 'https://github.com/acme/widgets/pull/3',
        title: 'Pull request 3',
        state: 'open',
        draft: false,
        merged_at: null,
        created_at: '2030-01-01T00:00:00Z',
        head: { ref: 'feature' },
        base: { ref: 'main' },
      },
    },
  },
])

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
  repoRoot = initRepo(dir.path('projects/widgets'))
  runGit(repoRoot, 'branch', 'release')
  repoId = (await db.write('addRepo', await inspectRepository(repoRoot))).repo.id
  const sessions = createSessionService({
    db,
    log: createSessionLog(db),
    createRunner: async (_, listeners) => new AnsweringRunner(listeners),
  })
  const pullRequests = createPullRequestService({
    db,
    api: createGitHubClient({
      token: async () => 'ghu_test',
      unauthorized: async () => undefined,
      fetch: github.fetch,
    }),
    repoOf: async () => 'acme/widgets',
    log: () => {},
  })
  const archiver = createArchiver({
    db,
    paths,
    shellEnv,
    users: { agentsRunning: () => false, actionsRunning: () => false, stop: async () => {} },
  })
  const commands = createCommandHandlers({
    db,
    secrets: {} as Secrets,
    paths,
    sessions,
    archiver,
    shellEnv,
    pullRequests,
  })
  const handlers = createControlTools({
    db,
    commands,
    sessions,
    pullRequests,
    paths,
    shellEnv,
    toolApprovals: () => false,
  })
  // The chat calling the tools, in a workspace of its own.
  const own = await createWorkspace(db, paths, { repoId }, { shellEnv })
  await own.initialized
  const session = await sessions.create(own.workspace.id)
  caller = { sessionId: session.id, workspaceId: own.workspace.id }
  const tools = controlServerTools(handlers, caller, createRateLimiter())
  call = async (name, input = {}) => {
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`no ${name}`)
    try {
      return JSON.parse((await tool.run(input)) as string)
    } catch (error) {
      // An error answer is JSON too: `{ error: { code, message } }`.
      return JSON.parse((error as Error).message)
    }
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** Waits for a workspace to finish setting up. */
async function ready(workspaceId: string) {
  for (let i = 0; i < 200; i++) {
    const state = db.reads.getWorkspace(workspaceId)?.state
    if (state === 'ready' || state === 'failed') return state
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('never set up')
}

describe('the control tools', { timeout: 30_000 }, () => {
  it('offers each tool in the shared schema, and answers bad input with invalid_input', async () => {
    for (const name of Object.keys(controlToolInputs) as ControlToolName[]) {
      const answer = await call(name, { ids: 'not a list', sessionId: 7, workspaceId: 7 })
      // Tools with nothing required succeed; the rest refuse with a code.
      if (answer.error)
        expect([name, answer.error]).toEqual([
          name,
          expect.objectContaining({ code: 'invalid_input' }),
        ])
    }
    expect(ASKING_TOOL_NAMES).toEqual(['mcp__batonstand__UpdateRepositorySettings'])
  })

  it('WhoAmI: this chat, its workspace and repository', async () => {
    const me = await call('WhoAmI')
    expect(me.session.id).toBe(caller.sessionId)
    expect(me.workspace).toMatchObject({
      id: caller.workspaceId,
      state: 'ready',
      status: 'backlog',
    })
    expect(me.repository).toEqual({ id: repoId, name: 'widgets' })
    expect(me.permissionLevel).toBe('bypass')
  })

  it('CreateWorkspace, then WaitForSessions and ListSessionMessages: the plan check', async () => {
    const ids = { workspaceId: randomUUID(), sessionId: randomUUID(), messageId: randomUUID() }
    const input = {
      workspaceId: ids.workspaceId,
      baseBranch: 'release',
      firstSession: {
        sessionId: ids.sessionId,
        messageId: ids.messageId,
        title: 'Fix the README',
        message: 'Fix the README',
      },
    }
    const created = await call('CreateWorkspace', input)
    expect(created.workspace).toMatchObject({
      id: ids.workspaceId,
      repositoryId: repoId,
      targetBranch: 'release',
    })
    expect(created.session).toMatchObject({ id: ids.sessionId, title: 'Fix the README' })
    // The same ids again make nothing new.
    expect((await call('CreateWorkspace', input)).workspace.id).toBe(ids.workspaceId)
    expect(db.reads.listWorkspaces().filter((w) => w.id === ids.workspaceId)).toHaveLength(1)

    expect(await ready(ids.workspaceId)).toBe('ready')
    let waited = await call('WaitForSessions', { ids: [ids.sessionId], timeoutMs: 10_000 })
    // The first message is sent once the workspace is ready; wait again if it was still queued.
    if (waited.sessions[0].lastMessageAt === null || waited.timedOut) {
      waited = await call('WaitForSessions', { ids: [ids.sessionId], timeoutMs: 10_000 })
    }
    for (let i = 0; i < 40; i++) {
      const { items } = await call('ListSessionMessages', { sessionId: ids.sessionId })
      if (items.some((m: { role: string }) => m.role === 'assistant')) break
      await new Promise((r) => setTimeout(r, 50))
    }
    waited = await call('WaitForSessions', { ids: [ids.sessionId], timeoutMs: 10_000 })
    expect(waited.timedOut).toBe(false)
    expect(waited.sessions[0].state).toBe('idle')

    const messages = await call('ListSessionMessages', { sessionId: ids.sessionId })
    expect(messages.items).toEqual([
      expect.objectContaining({ role: 'user', kind: 'text', text: 'Fix the README' }),
      expect.objectContaining({ role: 'assistant', kind: 'tool_call', toolName: 'Read' }),
      expect.objectContaining({ role: 'assistant', kind: 'text', text: 'Done: Fix the README' }),
    ])
    // Only what's new after an index.
    const after = await call('ListSessionMessages', {
      sessionId: ids.sessionId,
      filter: { afterIndex: messages.lastIndex },
    })
    expect(after.items).toEqual([])
    // Sent by the calling chat, as the log records.
    const sent = db.reads
      .listSessionEvents(ids.sessionId)
      .filter((row) => row.eventType === 'userMessage')
      .map((row) => row.content as { id?: string; senderSessionId?: string })
      .find((e) => e.id === ids.messageId)
    expect(sent?.senderSessionId).toBe(caller.sessionId)
  })

  it('CreateSession and SendSessionMessage: once per id; never to itself', async () => {
    const sessionId = randomUUID()
    const first = { sessionId, messageId: randomUUID(), message: 'Look at the tests' }
    const created = await call('CreateSession', first)
    expect(created.session).toMatchObject({ id: sessionId, workspaceId: caller.workspaceId })
    expect(created.messageError).toBeNull()
    await call('CreateSession', first)
    await call('WaitForSessions', { ids: [sessionId], timeoutMs: 10_000 })
    const userMessages = () =>
      db.reads.listSessionEvents(sessionId).filter((row) => row.eventType === 'userMessage').length
    const before = userMessages()
    const again = { sessionId, messageId: randomUUID(), message: 'And the docs' }
    await call('SendSessionMessage', again)
    await call('SendSessionMessage', again)
    expect(userMessages()).toBe(before + 1)
    expect(
      (await call('SendSessionMessage', { ...again, sessionId: caller.sessionId })).error.code,
    ).toBe('forbidden')
    expect((await call('WaitForSessions', { ids: [caller.sessionId] })).error.code).toBe(
      'invalid_input',
    )
    expect((await call('GetSessions', { ids: [sessionId, 'nope'] })).missingIds).toEqual(['nope'])
    const renamed = await call('RenameSessions', { ids: [sessionId, 'nope'], title: 'Tests' })
    expect(renamed.results).toEqual([
      { id: sessionId, ok: true },
      { id: 'nope', ok: false, error: expect.objectContaining({ code: 'not_found' }) },
    ])
    expect(db.reads.getSession(sessionId)?.title).toBe('Tests')
    const cancelled = await call('CancelSessions', { ids: [caller.sessionId] })
    expect(cancelled.results[0].error.code).toBe('forbidden')
    const listed = await call('ListSessions', { filter: { workspaceIds: [caller.workspaceId] } })
    expect(listed.items.map((s: { id: string }) => s.id)).toContain(sessionId)
  })

  it('CreateSession: on the agent asked for, else the user’s default', async () => {
    const copilot = randomUUID()
    const made = await call('CreateSession', {
      sessionId: copilot,
      messageId: randomUUID(),
      message: 'Hello',
      agent: 'copilot',
    })
    expect(made.session.agent).toBe('copilot')
    expect(db.reads.getSession(copilot)?.agentType).toBe('copilot')
  })

  it('ArchiveSessions: closes other chats, which are listed only when asked for', async () => {
    const sessionId = randomUUID()
    await call('CreateSession', { sessionId, messageId: randomUUID(), message: 'Hello' })
    await call('WaitForSessions', { ids: [sessionId], timeoutMs: 10_000 })
    const closed = await call('ArchiveSessions', { ids: [sessionId, caller.sessionId] })
    expect(closed.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false])
    const ids = async (archived?: boolean) =>
      (
        await call('ListSessions', {
          filter: { workspaceIds: [caller.workspaceId], archived },
        })
      ).items.map((s: { id: string }) => s.id)
    expect(await ids()).not.toContain(sessionId)
    expect(await ids(true)).toEqual([sessionId])
    expect((await call('GetSessions', { ids: [sessionId] })).items[0].archived).toBe(true)
    // A message brings it back.
    await call('SendSessionMessage', { sessionId, messageId: randomUUID(), message: 'Again' })
    expect(await ids()).toContain(sessionId)
    await call('WaitForSessions', { ids: [sessionId], timeoutMs: 10_000 })
  })

  it('ListWorkspaces and GetWorkspaces: pages, filters and missing ids', async () => {
    const all = await call('ListWorkspaces', {})
    expect(all.items.length).toBeGreaterThanOrEqual(2)
    const first = await call('ListWorkspaces', { limit: 1 })
    expect(first.items).toHaveLength(1)
    const second = await call('ListWorkspaces', { limit: 1, cursor: first.nextCursor })
    expect(second.items[0].id).not.toBe(first.items[0].id)
    expect((await call('ListWorkspaces', { cursor: 'garbage!' })).error.code).toBe('invalid_cursor')
    expect(
      (await call('ListWorkspaces', { filter: { repositoryIds: ['elsewhere'] } })).items,
    ).toEqual([])
    const got = await call('GetWorkspaces', { ids: [caller.workspaceId, 'nope'] })
    expect(got.items.map((w: { id: string }) => w.id)).toEqual([caller.workspaceId])
    expect(got.missingIds).toEqual(['nope'])
  })

  it('sections: create once, move workspaces, pin, rename, delete', async () => {
    const sectionId = randomUUID()
    const made = await call('CreateSection', { sectionId, name: 'Later', emoji: '🌙' })
    expect(made.section).toMatchObject({ id: sectionId, name: 'Later', kind: 'custom' })
    await call('CreateSection', { sectionId, name: 'Later' })
    const listed = await call('ListSections', {})
    expect(listed.items.filter((s: { id: string }) => s.id === sectionId)).toHaveLength(1)
    expect(listed.items[0]).toMatchObject({ id: 'pinned', kind: 'pinned' })

    await call('MoveWorkspacesToSection', { ids: [caller.workspaceId], sectionId })
    expect(db.reads.getWorkspace(caller.workspaceId)?.sectionId).toBe(sectionId)
    await call('MoveWorkspacesToSection', { ids: [caller.workspaceId], sectionId: 'pinned' })
    expect(db.reads.getWorkspace(caller.workspaceId)?.pinnedAt).not.toBeNull()

    expect((await call('RenameSections', { ids: ['pinned'], name: 'x' })).results[0].ok).toBe(false)
    await call('RenameSections', { ids: [sectionId], name: 'Someday' })
    expect((await call('GetSections', { ids: [sectionId] })).items[0].name).toBe('Someday')
    const deleted = await call('DeleteSections', { ids: [sectionId, randomUUID()] })
    expect(deleted.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false])
  })

  it('repositories: add and clone with the agent’s id, once', async () => {
    const other = initRepo(dir.path('projects/gadgets'))
    const repositoryId = randomUUID()
    const added = await call('AddRepository', { repositoryId, path: other })
    expect(added.repository).toMatchObject({ id: repositoryId, name: 'gadgets', path: other })
    expect((await call('AddRepository', { repositoryId, path: other })).repository.id).toBe(
      repositoryId,
    )
    expect(
      (await call('AddRepository', { repositoryId: randomUUID(), path: dir.path('none') })).error
        .code,
    ).toBe('invalid_input')

    const cloneId = randomUUID()
    const cloned = await call('CloneRepository', {
      repositoryId: cloneId,
      url: other,
      parentDirectory: dir.path('clones'),
    })
    expect(cloned.repository).toMatchObject({
      id: cloneId,
      path: join(dir.path('clones'), 'gadgets'),
    })
    expect(
      (
        await call('CloneRepository', {
          repositoryId: randomUUID(),
          url: other,
          parentDirectory: dir.path('clones'),
        })
      ).error.code,
    ).toBe('conflict')
    const names = (await call('ListRepositories', { filter: { name: 'gad' } })).items
    expect(names).toHaveLength(2)
  })

  it('projects: makes one, adds to it, and says what a workspace of it holds', async () => {
    const { items } = await call('ListRepositories', { filter: { name: 'gad' } })
    const [one, two] = items.map((item: { id: string }) => item.id)
    const projectId = randomUUID()
    const made = await call('CreateProject', {
      projectId,
      name: 'both gadgets',
      repositoryIds: [one, two],
    })
    expect(made.project).toMatchObject({ id: projectId, repositoryIds: [one, two] })
    // The same id again makes nothing new.
    await call('CreateProject', { projectId, name: 'other', repositoryIds: [one, two] })
    const added = await call('AddRepositoriesToProject', {
      projectId,
      repositoryIds: [repoId],
    })
    expect(added.project).toMatchObject({
      name: 'both gadgets',
      repositoryIds: [one, two, repoId],
    })

    const ids = {
      workspaceId: randomUUID(),
      sessionId: randomUUID(),
      messageId: randomUUID(),
    }
    const created = await call('CreateWorkspace', {
      workspaceId: ids.workspaceId,
      repositoryId: projectId,
      firstSession: { sessionId: ids.sessionId, messageId: ids.messageId, message: 'go' },
    })
    expect(
      created.workspace.checkouts.map((c: { repositoryId: string }) => c.repositoryId),
    ).toEqual([one, two, repoId])
    await ready(ids.workspaceId)
  })

  it('repository settings: read, then change scripts and actions', async () => {
    await call('UpdateRepositorySettings', {
      setupScript: 'pnpm install',
      actions: [
        { id: 'test', name: 'Test', command: 'pnpm test' },
        { id: 'lint', name: 'Lint', command: 'pnpm lint' },
      ],
    })
    await call('UpdateRepositorySettings', {
      runScript: 'pnpm dev',
      actions: [{ id: 'test', name: 'Test', command: 'pnpm test --run' }],
      removeActionIds: ['lint'],
    })
    const settings = await call('GetRepositorySettings')
    expect(settings).toMatchObject({
      repository: { id: repoId },
      setupScript: 'pnpm install',
      runScript: 'pnpm dev',
      actions: [{ id: 'test', name: 'Test', command: 'pnpm test --run' }],
    })
    // An empty script removes it.
    await call('UpdateRepositorySettings', { setupScript: '' })
    expect((await call('GetRepositorySettings')).setupScript).toBeNull()
  })

  it('pull requests: link as the agent, list, unlink', async () => {
    const id = randomUUID()
    const linked = await call('LinkPullRequest', {
      id,
      url: 'https://github.com/acme/widgets/pull/3',
    })
    expect(linked.pullRequest).toMatchObject({
      id,
      workspaceId: caller.workspaceId,
      number: 3,
      linkSource: 'agent',
      state: 'open',
    })
    // The same id again: the same link, without asking GitHub.
    expect(
      (await call('LinkPullRequest', { id, url: linked.pullRequest.url })).pullRequest.id,
    ).toBe(id)
    expect((await call('ListWorkspacePullRequests', {})).items).toHaveLength(1)
    expect((await call('WhoAmI')).workspace.status).toBe('in-review')
    await call('UnlinkPullRequests', { ids: [id] })
    expect((await call('ListWorkspacePullRequests', {})).items).toEqual([])
    expect(github.pending()).toEqual([])
  })

  it('ArchiveWorkspaces: others, never its own', async () => {
    const own = await call('ArchiveWorkspaces', { ids: [caller.workspaceId] })
    expect(own.results[0].error.code).toBe('forbidden')
    const { workspace } = await createWorkspace(db, paths, { repoId }, { shellEnv })
    await ready(workspace.id)
    expect((await call('ArchiveWorkspaces', { ids: [workspace.id] })).results[0].ok).toBe(true)
    const [archived] = (await call('GetWorkspaces', { ids: [workspace.id] })).items
    expect(archived).toMatchObject({ state: 'archived', status: 'canceled' })
    // Left out of the list unless asked for.
    const live = await call('ListWorkspaces', {})
    expect(live.items.map((w: { id: string }) => w.id)).not.toContain(workspace.id)
    const asked = await call('ListWorkspaces', { filter: { states: ['archived'] } })
    expect(asked.items.map((w: { id: string }) => w.id)).toContain(workspace.id)
  })

  it('ListModels: Claude’s models with their effort levels', async () => {
    const { items } = await call('ListModels')
    expect(items.length).toBeGreaterThan(0)
    expect(items[0]).toMatchObject({ agent: 'claude', effortLevels: expect.any(Array) })
  })
})

describe('rate limits', () => {
  it('limits each chat per bucket per minute, and says when to try again', () => {
    let now = 0
    const limit = createRateLimiter(() => now)
    for (let i = 0; i < 10; i++) limit('a', 'CreateWorkspace')
    expect(() => limit('a', 'CreateWorkspace')).toThrow('Too many workspaceCreate calls')
    // Another chat, or another bucket, is unaffected.
    limit('b', 'CreateWorkspace')
    limit('a', 'ListSections')
    now = 30_000
    try {
      limit('a', 'CreateWorkspace')
    } catch (error) {
      expect((error as { retryAfterSeconds: number }).retryAfterSeconds).toBe(30)
    }
    now = 61_000
    limit('a', 'CreateWorkspace')
  })
})
