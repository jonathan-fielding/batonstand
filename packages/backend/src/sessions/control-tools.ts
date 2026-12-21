import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { ServerTool } from '@batonstand/agent-claude'
import {
  ASKING_CONTROL_TOOLS,
  CLAUDE_MODELS,
  type ControlToolInput,
  type ControlToolName,
  controlToolInputs,
  EFFORT_LEVELS,
  type LinkedPullRequestItem,
  MAX_PROJECT_REPOS,
  type MessageItem,
  ProtocolError,
  type PullRequest,
  type Repo,
  type RepositoryItem,
  SESSION_TOOLS_SERVER,
  type SectionItem,
  type Session,
  type SessionItem,
  type StoredSessionEvent,
  type ToolErrorCode,
  type Workspace,
  type WorkspaceItem,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import { githubRepo, inspectRepository } from '../git/repository.ts'
import type { PullRequestService } from '../github/pull-requests.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { shownName } from '../workspaces/names.ts'
import { createProject, updateProject } from '../workspaces/projects.ts'
import type { Env } from '../workspaces/shell-env.ts'
import { createSessionLog } from './log.ts'
import type { SessionService } from './service.ts'
import type { ToolCaller } from './session-tools.ts'

/**
 * The control tools: what an agent may do to the app itself when "Allow
 * agents to edit workspaces" is on. They go through the same commands and services as the
 * app's windows. Each answers with JSON; a failure is a `ToolCallError` with a code.
 */

const run = promisify(execFile)

export class ToolCallError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

/** The tool error for any failure: ours as they are, the app's by its code. */
export function toolError(error: unknown): ToolCallError {
  if (error instanceof ToolCallError) return error
  if (error instanceof ProtocolError) {
    const code: ToolErrorCode =
      error.code === 'not_found'
        ? 'not_found'
        : error.code === 'invalid_input' || error.code === 'not_a_git_repository'
          ? 'invalid_input'
          : error.code === 'already_exists'
            ? 'conflict'
            : error.code === 'github_unavailable' || error.code === 'agent_unavailable'
              ? 'unavailable'
              : 'internal'
    return new ToolCallError(code, error.message)
  }
  return new ToolCallError('internal', (error as Error)?.message ?? String(error))
}

const notFound = (what: string, id: string) =>
  new ToolCallError('not_found', `There is no ${what} ${id}.`)

// ——— Rate limits: per calling session, per minute ———

type Bucket =
  | 'workspaceCreate'
  | 'sessionCreate'
  | 'messageCreate'
  | 'workspaceList'
  | 'statusPoll'
  | 'general'
export const RATE_LIMITS: Record<Bucket, number> = {
  workspaceCreate: 10,
  sessionCreate: 20,
  messageCreate: 60,
  workspaceList: 60,
  statusPoll: 120,
  general: 300,
}
const BUCKETS: Partial<Record<ControlToolName, Bucket>> = {
  CreateWorkspace: 'workspaceCreate',
  CreateSession: 'sessionCreate',
  SendSessionMessage: 'messageCreate',
  ListWorkspaces: 'workspaceList',
  WaitForSessions: 'statusPoll',
  GetSessions: 'statusPoll',
}

export function createRateLimiter(now: () => number = Date.now) {
  const calls = new Map<string, number[]>()
  return (sessionId: string, tool: ControlToolName) => {
    const bucket = BUCKETS[tool] ?? 'general'
    const key = `${sessionId}:${bucket}`
    const recent = (calls.get(key) ?? []).filter((at) => now() - at < 60_000)
    if (recent.length >= RATE_LIMITS[bucket]) {
      const retry = Math.ceil((60_000 - (now() - (recent[0] ?? now()))) / 1000)
      throw new ToolCallError('rate_limited', `Too many ${bucket} calls; try again shortly.`, retry)
    }
    recent.push(now())
    calls.set(key, recent)
  }
}

// ——— Listing: limit and an opaque cursor ———

export function page<T>(items: T[], { limit = 50, cursor }: { limit?: number; cursor?: string }) {
  let start = 0
  if (cursor) {
    const decoded = Number(Buffer.from(cursor, 'base64url').toString())
    if (!Number.isInteger(decoded) || decoded < 0) {
      throw new ToolCallError('invalid_cursor', 'That cursor isn’t one this tool gave.')
    }
    start = decoded
  }
  const end = start + limit
  return {
    items: items.slice(start, end),
    nextCursor: end < items.length ? Buffer.from(String(end)).toString('base64url') : null,
  }
}

const sorted = <T>(
  items: T[],
  key: (item: T) => number | null,
  direction: 'asc' | 'desc' = 'desc',
) =>
  [...items].sort((a, b) => {
    const delta = (key(a) ?? 0) - (key(b) ?? 0)
    return direction === 'asc' ? delta : -delta
  })

/** Batch writes: each id on its own, failures reported beside successes. */
async function batch(ids: readonly string[], each: (id: string) => Promise<unknown>) {
  const results = []
  for (const id of ids) {
    try {
      await each(id)
      results.push({ id, ok: true as const })
    } catch (error) {
      const { code, message } = toolError(error)
      results.push({ id, ok: false as const, error: { code, message } })
    }
  }
  return { results }
}

// ——— Shapes ———

const STATES = new Set(['idle', 'running', 'waiting_for_user', 'error'])

/** A session's chat messages as the control tools show them. */
export function messageItems(events: readonly StoredSessionEvent[]): MessageItem[] {
  const items: MessageItem[] = []
  for (const event of events) {
    const { sessionIndex: index, receivedAt: createdAt } = event
    if (event.type === 'userMessage') {
      if (event.state === 'sent')
        items.push({ index, role: 'user', kind: 'text', text: event.message, createdAt })
      continue
    }
    if (event.type !== 'agent') continue
    const payload = event.rawPayload as {
      type?: string
      parent_tool_use_id?: string | null
      is_error?: boolean
      result?: string
      message?: { content?: unknown }
    }
    // A sub-agent's messages are summed up by its report, in the call that started it.
    if (payload.parent_tool_use_id) continue
    if (payload.type === 'result' && payload.is_error) {
      items.push({
        index,
        role: 'assistant',
        kind: 'error',
        text: String(payload.result ?? 'The turn failed.'),
        createdAt,
      })
      continue
    }
    if (payload.type !== 'assistant' || !Array.isArray(payload.message?.content)) continue
    for (const block of payload.message.content as {
      type?: string
      text?: string
      name?: string
      input?: unknown
    }[]) {
      if (block.type === 'text' && block.text?.trim()) {
        items.push({ index, role: 'assistant', kind: 'text', text: block.text, createdAt })
      } else if (block.type === 'tool_use' && block.name) {
        items.push({
          index,
          role: 'assistant',
          kind: 'tool_call',
          toolName: block.name,
          text: JSON.stringify(block.input ?? {}).slice(0, 2000),
          createdAt,
        })
      }
    }
  }
  return items
}

export interface ControlToolContext {
  db: Database
  commands: CommandHandlers
  sessions: SessionService
  pullRequests?: PullRequestService
  paths?: WorkspacePaths
  shellEnv?: () => Promise<Env>
  /** Whether Claude Code asks before tool calls, for WhoAmI. */
  toolApprovals?: () => boolean
}

export type ControlToolHandlers = {
  [N in ControlToolName]: (input: ControlToolInput<N>, caller: ToolCaller) => Promise<unknown>
}

export function createControlTools({
  db,
  commands,
  sessions,
  pullRequests,
  paths,
  shellEnv,
  toolApprovals,
}: ControlToolContext): ControlToolHandlers {
  const log = createSessionLog(db)

  async function allWorkspaces(): Promise<Workspace[]> {
    const [live, archived] = await Promise.all([
      commands['workspaces.list']({}),
      commands['workspaces.list']({ archived: true }),
    ])
    return [...live.workspaces, ...archived.workspaces]
  }

  function workspaceItem(workspace: Workspace): WorkspaceItem {
    return {
      id: workspace.id,
      name: shownName(workspace),
      repositoryId: workspace.repoId,
      branch: workspace.branch || null,
      targetBranch: workspace.targetBranch,
      path: workspace.directoryPath,
      state: workspace.state,
      failureReason: workspace.error,
      status: workspace.status,
      sectionId: workspace.sectionId,
      createdAt: workspace.createdAt,
      lastActivityAt: workspace.lastActivityAt,
      ...(workspace.checkouts.some((checkout) => checkout.folder) && {
        checkouts: workspace.checkouts.map(({ repoId, folder, branch, targetBranch }) => ({
          repositoryId: repoId,
          directory: folder,
          branch,
          targetBranch,
        })),
      }),
    }
  }

  async function getWorkspace(id: string): Promise<Workspace> {
    const found = (await allWorkspaces()).find((w) => w.id === id)
    if (!found) throw notFound('workspace', id)
    return found
  }

  function sessionItem(session: Session & { workspaceId: string }): SessionItem {
    return {
      id: session.id,
      workspaceId: session.workspaceId,
      title: session.title,
      agent: session.agentType,
      model: session.model,
      state: STATES.has(session.status) ? (session.status as SessionItem['state']) : 'idle',
      archived: session.closedAt !== null,
      createdAt: session.createdAt,
      lastMessageAt: db.reads.lastSessionEventAt(session.id),
    }
  }

  /** A workspace's chat; a change's own chats aren't reached by these tools. */
  function sessionOf(id: string): Session & { workspaceId: string } {
    const row = db.reads.getSession(id)
    if (!row?.workspaceId) throw notFound('session', id)
    const session = sessions.list(row.workspaceId).find((s) => s.id === id)
    if (!session?.workspaceId) throw notFound('session', id)
    return { ...session, workspaceId: session.workspaceId }
  }

  const repositoryItem = (repo: Repo): RepositoryItem => ({
    id: repo.id,
    name: repo.name,
    // A project has no folder of its own.
    path: repo.kind === 'project' ? '' : repo.rootPath,
    defaultBranch: repo.defaultBranch,
    remoteUrl: repo.remoteUrl,
    ...(repo.kind === 'project' && { repositoryIds: repo.memberRepoIds }),
  })

  async function repoOf(id: string): Promise<Repo> {
    const repo = (await commands['repos.list']({})).repos.find((r) => r.id === id)
    if (!repo) throw notFound('repository', id)
    return repo
  }

  async function callerRepo(caller: ToolCaller): Promise<Repo> {
    return repoOf((await getWorkspace(caller.workspaceId)).repoId)
  }

  async function sectionItems(): Promise<SectionItem[]> {
    const { sections } = await commands['sections.list']({})
    return [
      { id: 'pinned', name: 'Pinned', emoji: null, kind: 'pinned', sortOrder: -1 },
      ...sections.map((section) => ({
        id: section.id,
        name: section.name,
        emoji: section.icon ?? null,
        kind: 'custom' as const,
        sortOrder: section.sortOrder,
      })),
    ]
  }

  /** The workspace's repository the pull request is in, going by its address on GitHub. */
  async function linkedItem(pr: PullRequest, workspace: Workspace): Promise<LinkedPullRequestItem> {
    const { repos } = await commands['repos.list']({})
    const own = workspace.checkouts.find((checkout) => {
      const remote = repos.find((repo) => repo.id === checkout.repoId)?.remoteUrl
      return githubRepo(remote ?? undefined)?.toLowerCase() === pr.githubRepo.toLowerCase()
    })
    return {
      id: pr.id,
      workspaceId: pr.workspaceId,
      repositoryId: own?.repoId ?? workspace.repoId,
      pullRequestRepository: pr.githubRepo,
      number: pr.number,
      url: pr.url,
      state: pr.state,
      linkSource: pr.linkedBy === 'branch' ? 'branch-match' : pr.linkedBy,
      linkedAt: pr.linkedAt,
    }
  }

  /** Sends a message once: the same `messageId` again does nothing. */
  async function sendOnce(
    sessionId: string,
    messageId: string,
    send: () => Promise<unknown>,
  ): Promise<void> {
    const sent = log
      .read(sessionId)
      .some((event) => event.type === 'userMessage' && event.id === messageId)
    if (!sent) await send()
  }

  function requirePaths() {
    if (!paths) throw new ToolCallError('unavailable', 'No workspaces folder is configured.')
    return paths
  }

  return {
    async WhoAmI(_input, caller) {
      const workspace = await getWorkspace(caller.workspaceId)
      const repo = await repoOf(workspace.repoId)
      return {
        session: sessionItem(sessionOf(caller.sessionId)),
        workspace: workspaceItem(workspace),
        repository: { id: repo.id, name: repo.name },
        permissionLevel: toolApprovals?.() ? 'ask' : 'bypass',
        allowed: 'allowed',
        canDo:
          'List, create and archive workspaces; create chats, send them messages and wait for them; read their messages; add and clone repositories; manage sidebar sections; link pull requests. Changing repository settings asks the user first.',
      }
    },

    async ListWorkspaces({ filter = {}, sort, limit, cursor }) {
      let items = (await allWorkspaces()).map(workspaceItem)
      if (!filter.states) items = items.filter((w) => w.state !== 'archived')
      if (filter.states) items = items.filter((w) => filter.states?.includes(w.state))
      if (filter.statuses) items = items.filter((w) => filter.statuses?.includes(w.status))
      if (filter.repositoryIds)
        items = items.filter((w) => filter.repositoryIds?.includes(w.repositoryId))
      if (filter.branch) items = items.filter((w) => w.branch === filter.branch)
      const field = sort?.field ?? 'lastActivityAt'
      items = sorted(
        items,
        (w) => (field === 'createdAt' ? w.createdAt : (w.lastActivityAt ?? w.createdAt)),
        sort?.direction,
      )
      return page(items, { limit, cursor })
    },

    async GetWorkspaces({ ids }) {
      const all = await allWorkspaces()
      const items = all.filter((w) => ids.includes(w.id)).map(workspaceItem)
      return { items, missingIds: ids.filter((id) => !items.some((w) => w.id === id)) }
    },

    async CreateWorkspace(input, caller) {
      const { workspaceId, firstSession } = input
      // Asked again with the same id: what the first call made.
      if (db.reads.getWorkspace(workspaceId)) {
        const workspace = await getWorkspace(workspaceId)
        const made = db.reads.getSession(firstSession.sessionId)
        return {
          workspace: workspaceItem(workspace),
          session: made ? sessionItem(sessionOf(made.id)) : null,
        }
      }
      const repoId = input.repositoryId ?? (await getWorkspace(caller.workspaceId)).repoId
      await repoOf(repoId)
      const { workspace, initialized } = await createWorkspace(
        db,
        requirePaths(),
        { repoId, targetBranch: input.baseBranch, id: workspaceId },
        { shellEnv },
      )
      const session = await sessions.create(workspace.id, {
        id: firstSession.sessionId,
        title: firstSession.title,
        ...(firstSession.agent && { agent: firstSession.agent }),
      })
      // Sent once the workspace is set up, like the New workspace dialog's first message.
      const opening = sessions.openingChoice(session.id)
      await sessions.queue(session.id, {
        message: firstSession.message,
        model: firstSession.model ?? opening.model,
        effort: firstSession.effort ?? opening.effort,
        id: firstSession.messageId,
        senderSessionId: caller.sessionId,
      })
      if (input.sectionId) {
        await commands['workspaces.place']({ id: workspace.id, sectionId: input.sectionId })
      }
      void initialized.then(async (done) => {
        if (done.state === 'ready') await sessions.sendQueued(done.id)
      })
      return {
        workspace: workspaceItem(await getWorkspace(workspace.id)),
        session: sessionItem(sessionOf(session.id)),
      }
    },

    async MoveWorkspacesToSection({ ids, sectionId }) {
      return batch(ids, async (id) => {
        await getWorkspace(id)
        if (sectionId === 'pinned') {
          await commands['workspaces.place']({ id, pinned: true })
        } else {
          await commands['workspaces.place']({ id, pinned: false, sectionId })
        }
      })
    },

    async ArchiveWorkspaces({ ids }, caller) {
      return batch(ids, async (id) => {
        if (id === caller.workspaceId) {
          throw new ToolCallError('forbidden', 'A chat can’t archive its own workspace.')
        }
        await getWorkspace(id)
        await commands['workspaces.archive']({ id })
      })
    },

    async ListSessions({ filter = {}, sort, limit, cursor }) {
      const workspaces = (await allWorkspaces()).filter(
        (w) =>
          (!filter.workspaceIds || filter.workspaceIds.includes(w.id)) &&
          (!filter.repositoryIds || filter.repositoryIds.includes(w.repoId)),
      )
      let items = workspaces
        .flatMap((w) => sessions.list(w.id).map((s) => sessionItem({ ...s, workspaceId: w.id })))
        .filter((s) => s.archived === (filter.archived ?? false))
      if (filter.states) items = items.filter((s) => filter.states?.includes(s.state))
      const field = sort?.field ?? 'lastMessageAt'
      items = sorted(
        items,
        (s) => (field === 'createdAt' ? s.createdAt : (s.lastMessageAt ?? s.createdAt)),
        sort?.direction,
      )
      return page(items, { limit, cursor })
    },

    async GetSessions({ ids }) {
      const items = ids.flatMap((id) => {
        try {
          return [sessionItem(sessionOf(id))]
        } catch {
          return []
        }
      })
      return { items, missingIds: ids.filter((id) => !items.some((s) => s.id === id)) }
    },

    async CreateSession(input, caller) {
      const { sessionId, messageId } = input
      const workspaceId = input.workspaceId ?? caller.workspaceId
      if (!db.reads.getSession(sessionId)) {
        await getWorkspace(workspaceId)
        await sessions.create(workspaceId, {
          id: sessionId,
          title: input.title,
          ...(input.agent && { agent: input.agent }),
        })
      }
      let messageError: string | null = null
      try {
        const opening = sessions.openingChoice(sessionId)
        await sendOnce(sessionId, messageId, () =>
          sessions.send(sessionId, {
            message: input.message,
            model: input.model ?? opening.model,
            effort: input.effort ?? opening.effort,
            id: messageId,
            senderSessionId: caller.sessionId,
          }),
        )
      } catch (error) {
        messageError = toolError(error).message
      }
      return { session: sessionItem(sessionOf(sessionId)), messageError }
    },

    async SendSessionMessage({ sessionId, messageId, message, mode }, caller) {
      sessionOf(sessionId)
      if (sessionId === caller.sessionId) {
        throw new ToolCallError('forbidden', 'A chat can’t send a message to itself.')
      }
      await sendOnce(sessionId, messageId, () =>
        sessions.send(sessionId, {
          ...sessions.openingChoice(sessionId),
          message,
          mode,
          id: messageId,
          senderSessionId: caller.sessionId,
        }),
      )
      return { session: sessionItem(sessionOf(sessionId)) }
    },

    async WaitForSessions({ ids, until = 'allSettled', timeoutMs = 30_000 }, caller) {
      if (ids.includes(caller.sessionId)) {
        throw new ToolCallError('invalid_input', 'A chat can’t wait for itself.')
      }
      for (const id of ids) sessionOf(id)
      const settled = (id: string) => db.reads.getSession(id)?.status !== 'running'
      const done = () => (until === 'anySettled' ? ids.some(settled) : ids.every(settled))
      const deadline = Date.now() + timeoutMs
      while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250))
      return { sessions: ids.map((id) => sessionItem(sessionOf(id))), timedOut: !done() }
    },

    async ListSessionMessages({ sessionId, filter = {}, sort, limit, cursor }) {
      sessionOf(sessionId)
      const events = log.read(sessionId)
      let items = messageItems(events)
      const lastIndex = items.at(-1)?.index ?? null
      if (filter.afterIndex !== undefined)
        items = items.filter((m) => m.index > (filter.afterIndex ?? 0))
      if (filter.beforeIndex !== undefined)
        items = items.filter((m) => m.index < (filter.beforeIndex ?? 0))
      if (sort?.direction === 'desc') items = [...items].reverse()
      return { ...page(items, { limit, cursor }), lastIndex }
    },

    async RenameSessions({ ids, title }) {
      return batch(ids, async (id) => {
        sessionOf(id)
        await db.write('updateSession', { id, title })
      })
    },

    async CancelSessions({ ids }, caller) {
      return batch(ids, async (id) => {
        if (id === caller.sessionId)
          throw new ToolCallError('forbidden', 'A chat can’t cancel itself.')
        sessionOf(id)
        await sessions.interrupt(id)
      })
    },

    async ArchiveSessions({ ids }, caller) {
      return batch(ids, async (id) => {
        if (id === caller.sessionId) {
          throw new ToolCallError('forbidden', 'A chat can’t archive itself.')
        }
        sessionOf(id)
        await sessions.close(id)
      })
    },

    async ListModels() {
      return {
        items: CLAUDE_MODELS.map((model) => ({
          agent: 'claude',
          id: model.id,
          label: model.label,
          effortLevels: [...EFFORT_LEVELS],
          defaultEffortLevel: null,
        })),
        nextCursor: null,
      }
    },

    async ListRepositories({ filter = {}, limit, cursor }) {
      let items = (await commands['repos.list']({})).repos.map(repositoryItem)
      if (filter.name) {
        const needle = filter.name.toLowerCase()
        items = items.filter((r) => r.name.toLowerCase().includes(needle))
      }
      return page(items, { limit, cursor })
    },

    async AddRepository({ repositoryId, path }) {
      const known = db.reads.getRepo(repositoryId)
      if (known) return { repository: repositoryItem(await repoOf(known.id)) }
      const folder = resolve(path)
      if (!existsSync(folder)) throw new ToolCallError('invalid_input', `${folder} doesn’t exist.`)
      const { repo } = await db.write('addRepo', {
        ...(await inspectRepository(folder)),
        id: repositoryId,
      })
      return { repository: repositoryItem(await repoOf(repo.id)) }
    },

    async CreateProject({ projectId, name, repositoryIds }) {
      // Asked again with the same id: what the first call made.
      if (!db.reads.getRepo(projectId)) {
        await createProject(db, name, repositoryIds, projectId)
      }
      return { project: repositoryItem(await repoOf(projectId)) }
    },

    async AddRepositoriesToProject({ projectId, repositoryIds }) {
      const project = await repoOf(projectId)
      const repoIds = [...new Set([...project.memberRepoIds, ...repositoryIds])]
      if (repoIds.length > MAX_PROJECT_REPOS) {
        throw new ToolCallError(
          'invalid_input',
          `A project holds at most ${MAX_PROJECT_REPOS} repositories.`,
        )
      }
      await updateProject(db, projectId, { repoIds })
      return { project: repositoryItem(await repoOf(projectId)) }
    },

    async CloneRepository({ repositoryId, url, parentDirectory }, caller) {
      const known = db.reads.getRepo(repositoryId)
      if (known) return { repository: repositoryItem(await repoOf(known.id)) }
      let beside = await callerRepo(caller)
      // From a project's workspace: next to the first of its repositories.
      const [member] = beside.memberRepoIds
      if (member) beside = await repoOf(member)
      const parent = resolve(parentDirectory ?? dirname(beside.rootPath))
      const name = basename(url.replace(/\/+$/, '')).replace(/\.git$/, '')
      if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) {
        throw new ToolCallError('invalid_input', `Can’t name a folder after ${url}.`)
      }
      const target = join(parent, name)
      if (existsSync(target)) throw new ToolCallError('conflict', `${target} already exists.`)
      try {
        await run('git', ['clone', '--', url, target], {
          env: shellEnv ? await shellEnv() : process.env,
          timeout: 10 * 60_000,
        })
      } catch (error) {
        throw new ToolCallError(
          'unavailable',
          `git clone failed: ${(error as { stderr?: string }).stderr ?? (error as Error).message}`,
        )
      }
      const { repo } = await db.write('addRepo', {
        ...(await inspectRepository(target)),
        id: repositoryId,
      })
      return { repository: repositoryItem(await repoOf(repo.id)) }
    },

    async GetRepositorySettings(_input, caller) {
      const repo = await callerRepo(caller)
      return {
        repository: { id: repo.id, name: repo.name },
        setupScript: repo.setupScript,
        archiveScript: repo.archiveScript,
        runScript: repo.runScript,
        runMode: repo.runMode,
        actions: repo.actions.map(({ id, name, command }) => ({ id, name, command })),
      }
    },

    async UpdateRepositorySettings(input, caller) {
      if (Object.values(input).every((value) => value === undefined)) {
        throw new ToolCallError('invalid_input', 'Give at least one setting to change.')
      }
      const repo = await callerRepo(caller)
      // An empty string clears a script; anything left out stays.
      const script = (value: string | undefined) =>
        value === undefined ? undefined : value.trim() ? value : null
      let actions = repo.actions.filter((a) => !input.removeActionIds?.includes(a.id))
      for (const action of input.actions ?? []) {
        const at = actions.findIndex((a) => a.id === action.id)
        if (at >= 0) actions[at] = { ...actions[at], ...action }
        else actions = [...actions, action]
      }
      const { repo: updated } = await commands['repos.update']({
        id: repo.id,
        setupScript: script(input.setupScript),
        archiveScript: script(input.archiveScript),
        runScript: script(input.runScript),
        runMode: input.runMode,
        ...((input.actions || input.removeActionIds) && { actions }),
      })
      return { repository: repositoryItem(updated) }
    },

    async ListSections({ limit, cursor }) {
      return page(await sectionItems(), { limit, cursor })
    },

    async GetSections({ ids }) {
      const items = (await sectionItems()).filter((s) => ids.includes(s.id))
      return { items, missingIds: ids.filter((id) => !items.some((s) => s.id === id)) }
    },

    async CreateSection({ sectionId, name, emoji }) {
      if (!(await sectionItems()).some((s) => s.id === sectionId)) {
        const last = db.reads.listSections().at(-1)
        await db.write('createSection', {
          id: sectionId,
          name,
          icon: emoji ?? null,
          sortOrder: (last?.sortOrder ?? 0) + 1,
        })
      }
      const section = (await sectionItems()).find((s) => s.id === sectionId)
      return { section }
    },

    async RenameSections({ ids, name }) {
      return batch(ids, async (id) => {
        if (id === 'pinned') throw new ToolCallError('forbidden', 'Pinned can’t be renamed.')
        await commands['sections.update']({ id, name })
      })
    },

    async DeleteSections({ ids }) {
      return batch(ids, async (id) => {
        if (id === 'pinned') throw new ToolCallError('forbidden', 'Pinned can’t be deleted.')
        if (!(await sectionItems()).some((s) => s.id === id)) throw notFound('section', id)
        await commands['sections.delete']({ id })
      })
    },

    async LinkPullRequest({ id, url, workspaceId }, caller) {
      if (!pullRequests) throw new ToolCallError('unavailable', 'GitHub isn’t set up.')
      const target = workspaceId ?? caller.workspaceId
      const workspace = await getWorkspace(target)
      const existing = db.reads.getPullRequest(id)
      const pr = existing
        ? (pullRequests.list(existing.workspaceId).find((p) => p.id === id) as PullRequest)
        : await pullRequests.link(target, url, { id, linkedBy: 'agent' })
      return { pullRequest: await linkedItem(pr, workspace) }
    },

    async UnlinkPullRequests({ ids }) {
      return batch(ids, async (id) => {
        if (!db.reads.getPullRequest(id)) throw notFound('pull request link', id)
        await commands['pullRequests.unlink']({ id })
      })
    },

    async ListWorkspacePullRequests({ workspaceId }, caller) {
      if (!pullRequests) return { items: [], nextCursor: null }
      const workspace = await getWorkspace(workspaceId ?? caller.workspaceId)
      return {
        items: await Promise.all(
          pullRequests.list(workspace.id).map((pr) => linkedItem(pr, workspace)),
        ),
        nextCursor: null,
      }
    },
  }
}

/** What each tool is for, as the agent reads it. */
const DESCRIPTIONS: Record<ControlToolName, string> = {
  WhoAmI:
    'Get this chat, its workspace and repository, and what the control tools let you do. Call it first if unsure.',
  ListWorkspaces:
    'List workspaces (git worktrees, each with its own chats). Archived ones are left out unless filter.states asks for them. Paged: pass nextCursor back as cursor.',
  GetWorkspaces: 'Get workspaces by id. Ids that don’t exist come back in missingIds.',
  CreateWorkspace:
    'Create a workspace (a new branch in its own worktree) with a first chat that starts on message once the workspace is set up. Generate workspaceId, firstSession.sessionId and firstSession.messageId as new UUIDs; calling again with the same ids does nothing new. Defaults to this repository and its default branch.',
  MoveWorkspacesToSection:
    'Move workspaces to a sidebar section, to Pinned (sectionId "pinned"), or out of any section (null).',
  ArchiveWorkspaces:
    'Archive workspaces: their worktrees are removed and their branches kept. Not this chat’s own workspace.',
  ListSessions:
    'List chats, newest activity first, optionally for some workspaces or states. Archived (closed) ones only with filter.archived.',
  GetSessions: 'Get chats by id, with their state: idle, running, waiting_for_user or error.',
  CreateSession:
    'Start a new chat in a workspace (this one by default) with a first message. Generate sessionId and messageId as new UUIDs; the same ids again do nothing new.',
  SendSessionMessage:
    'Send another chat a message. While it is working, mode queue (the default) sends it after the current turn and steer adds it now. Generate messageId as a new UUID.',
  WaitForSessions:
    'Wait until chats stop working (allSettled) or one does (anySettled), up to timeoutMs (at most 50 seconds); call again if timedOut. Then read their replies with ListSessionMessages.',
  ListSessionMessages:
    'Read a chat’s messages: what was sent, the agent’s text, its tool calls and errors. Use filter.afterIndex with lastIndex to read only what is new.',
  RenameSessions: 'Rename chats.',
  CancelSessions: 'Stop chats that are working. Not this chat.',
  ArchiveSessions:
    'Close chats, stopping any that are working. Their messages are kept, and sending one again reopens it. Not this chat.',
  ListModels: 'List the models and effort levels chats can use.',
  ListRepositories:
    'List the repositories added to the app, and its projects: those with repositoryIds group several repositories, and their workspaces hold a checkout of each.',
  CreateProject:
    'Group repositories into a project, so a workspace can work on them together. Generate projectId as a new UUID; the same id again does nothing new.',
  AddRepositoriesToProject:
    'Add repositories to a project. Workspaces made before keep the ones they have.',
  AddRepository:
    'Add a git repository on this computer to the app. Generate repositoryId as a new UUID.',
  CloneRepository:
    'Clone a git repository and add it to the app. It goes next to this repository unless parentDirectory says where. Generate repositoryId as a new UUID.',
  GetRepositorySettings:
    'Get this repository’s setup, archive and run scripts, run mode and actions.',
  UpdateRepositorySettings:
    'Change this repository’s setup, archive or run script, run mode or actions. The user is asked first. An empty script removes it; actions are added or changed by id.',
  ListSections: 'List the sidebar’s sections, Pinned first.',
  GetSections: 'Get sidebar sections by id.',
  CreateSection:
    'Create a sidebar section. Generate sectionId as a new UUID; the same id again does nothing new.',
  RenameSections: 'Rename sidebar sections.',
  DeleteSections: 'Delete sidebar sections; their workspaces stay, outside any section.',
  LinkPullRequest:
    'Link a GitHub pull request to a workspace (this one by default) so its status, checks and comments show there. Generate id as a new UUID.',
  UnlinkPullRequests: 'Unlink pull requests from their workspaces, by link id.',
  ListWorkspacePullRequests: 'List the pull requests linked to a workspace (this one by default).',
}

const READ_ONLY = new Set<ControlToolName>([
  'WhoAmI',
  'ListWorkspaces',
  'GetWorkspaces',
  'ListSessions',
  'GetSessions',
  'WaitForSessions',
  'ListSessionMessages',
  'ListModels',
  'ListRepositories',
  'GetRepositorySettings',
  'ListSections',
  'GetSections',
  'ListWorkspacePullRequests',
])

/** Claude Code's names for the tools that ask the user first (the runner's `alwaysAsk`). */
export const ASKING_TOOL_NAMES = ASKING_CONTROL_TOOLS.map(
  (name) => `mcp__${SESSION_TOOLS_SERVER}__${name}`,
)

/**
 * The control tools for one chat, as `ServerTool`s. Each answers with JSON; a failure throws
 * the JSON of `{ code, message }`, which the agent sees as an error.
 */
export function controlServerTools(
  handlers: ControlToolHandlers,
  caller: ToolCaller,
  rateLimit: ReturnType<typeof createRateLimiter>,
): ServerTool[] {
  return (Object.keys(controlToolInputs) as ControlToolName[]).map((name) => {
    const shape = controlToolInputs[name]
    const schema = z.object(shape)
    return {
      name,
      description: DESCRIPTIONS[name],
      input: shape,
      readOnly: READ_ONLY.has(name),
      run: async (input) => {
        try {
          const parsed = schema.safeParse(input)
          if (!parsed.success) {
            throw new ToolCallError('invalid_input', z.prettifyError(parsed.error))
          }
          rateLimit(caller.sessionId, name)
          const handler = handlers[name] as (input: unknown, caller: ToolCaller) => Promise<unknown>
          return JSON.stringify(await handler(parsed.data, caller))
        } catch (error) {
          const { code, message, retryAfterSeconds } = toolError(error)
          throw new Error(
            JSON.stringify({
              error: { code, message, ...(retryAfterSeconds && { retryAfterSeconds }) },
            }),
          )
        }
      },
    }
  })
}
