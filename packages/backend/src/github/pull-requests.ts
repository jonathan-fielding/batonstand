import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ProtocolError, type PullRequest, type SessionEvent } from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import type { pullRequests } from '../db/schema.ts'
import { findRemote, githubRepo } from '../git/repository.ts'
import { fileIo } from '../sessions/enrich.ts'
import { isPlaceholderBranch } from '../sessions/naming.ts'
import { checkoutsOf } from '../workspaces/checkouts.ts'
import { GitHubApiError, type GitHubClient } from './client.ts'
import { fetchStatuses } from './pr-status.ts'

/**
 * Pull requests linked to workspaces. Three ways in:
 * - by branch: GitHub's open pull requests from the workspace's branch, and closed or merged
 *   ones opened since the workspace was made (an older branch of the same name isn't this one);
 * - by agent: one the agent opened in its turn, with `gh pr create` or a tool named
 *   `create_pull_request` (as GitHub's MCP server's is), or linked with LinkPullRequest. URLs
 *   it only read, wrote or was told don't count: they're often other pull requests;
 * - by the user, from a URL.
 * Each link also gets its `.context/pull-requests/N.md` file.
 */

type Row = typeof pullRequests.$inferSelect

/** `owner/name` and number of a pull request URL on GitHub. */
export function parsePullRequestUrl(
  url: string,
): { githubRepo: string; number: number } | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(
    url.trim(),
  )
  return match?.[1] && match[2] ? { githubRepo: match[1], number: Number(match[2]) } : undefined
}

type PullRef = { githubRepo: string; number: number }

/** `gh pr create` (or `gh pr new`) where a shell command starts, not as another's argument. */
const GH_PR_CREATE = /(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*gh\s+pr\s+(?:create|new)(?![\w-])/

/** A line that is a pull request URL and nothing else, as `gh pr create` prints it. */
const URL_LINE = /^[ \t]*(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)[ \t\r]*$/gm

const AgentPayload = z.object({
  message: z.object({ content: z.array(z.unknown()) }),
})

const ToolUse = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.object({ command: z.string().optional() }).optional(),
})

const ToolResult = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.union([z.string(), z.array(z.object({ text: z.string().optional() }))]),
})

/** The URL a `create_pull_request` tool answers with, in its JSON. */
const CreatedPull = z.object({ html_url: z.string().optional(), url: z.string().optional() })

function createdUrls(text: string): string[] {
  try {
    const { data } = CreatedPull.safeParse(JSON.parse(text))
    return [data?.html_url ?? data?.url ?? '']
  } catch {
    return bareUrls(text)
  }
}

const bareUrls = (text: string) => [...text.matchAll(URL_LINE)].map(([, url = '']) => url)

/** How to read the result of a tool call that opens a pull request; undefined for others. */
function urlReader({ name, input }: z.infer<typeof ToolUse>) {
  if (name === 'Bash') return GH_PR_CREATE.test(input?.command ?? '') ? bareUrls : undefined
  return /^mcp__.+__create_pull_request$/.test(name) ? createdUrls : undefined
}

/** The pull requests the agent opened, from its tool calls and their results, once each. */
export function openedPullRequests(events: readonly SessionEvent[]): PullRef[] {
  const calls = new Map<string, (text: string) => string[]>()
  const found = new Map<string, PullRef>()
  for (const event of events) {
    if (event.type !== 'agent') continue
    const payload = AgentPayload.safeParse(event.rawPayload)
    if (!payload.success) continue
    for (const block of payload.data.message.content) {
      const use = ToolUse.safeParse(block)
      if (use.success) {
        const reader = urlReader(use.data)
        if (reader) calls.set(use.data.id, reader)
        continue
      }
      const result = ToolResult.safeParse(block)
      if (!result.success || result.data.is_error) continue
      const { tool_use_id, content } = result.data
      const text =
        typeof content === 'string' ? content : content.map((part) => part.text ?? '').join('\n')
      for (const url of calls.get(tool_use_id)?.(text) ?? []) {
        const pull = parsePullRequestUrl(url)
        if (pull) found.set(`${pull.githubRepo.toLowerCase()}#${pull.number}`, pull)
      }
    }
  }
  return [...found.values()]
}

const ApiPull = z.object({
  number: z.number(),
  html_url: z.string(),
  title: z.string(),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  created_at: z.string(),
  head: z.object({ ref: z.string() }),
  base: z.object({ ref: z.string() }),
})
type ApiPull = z.infer<typeof ApiPull>

function info(pull: ApiPull, fetchedAt: number) {
  return {
    title: pull.title,
    state: pull.merged_at ? ('merged' as const) : pull.state,
    draft: pull.draft ?? false,
    headRef: pull.head.ref,
    baseRef: pull.base.ref,
    fetchedAt,
  }
}

export function toPullRequest(row: Row): PullRequest {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    githubRepo: row.githubRepo,
    number: row.number,
    url: row.url,
    linkedBy: row.linkedBy,
    linkedAt: row.linkedAt,
    title: row.title,
    state: row.state,
    draft: row.draft,
    headRef: row.headRef,
    baseRef: row.baseRef,
    status: row.status ?? null,
  }
}

export interface PullRequestServiceOptions {
  db: Database
  api: GitHubClient
  /** The repository's GitHub `owner/name`, from its remote; replaceable in tests. */
  repoOf?: (rootPath: string) => Promise<string | undefined>
  createIfMissing?: (path: string, content: string) => Promise<boolean>
  now?: () => number
  log?: (message: string) => void
  /** A linked pull request was seen going from open to merged (archive on merge). */
  onMerged?: (pullRequest: PullRequest) => void
  /**
   * A workspace's links, or whether they're open or merged, may differ from before: its
   * status and what the lists show of it follow.
   */
  onLinksChanged?: () => void
}

export type PullRequestService = ReturnType<typeof createPullRequestService>

export function createPullRequestService({
  db,
  api,
  repoOf = async (root) => githubRepo((await findRemote(root))?.url),
  createIfMissing = fileIo.createIfMissing,
  now = Date.now,
  log = (message) => console.error(`[pull-requests] ${message}`),
  onMerged,
  onLinksChanged,
}: PullRequestServiceOptions) {
  const watchers = new Map<string, Set<(list: PullRequest[]) => void>>()
  /** Per workspace, the refresh under way: callers share it. */
  const refreshing = new Map<string, Promise<void>>()

  function list(workspaceId: string): PullRequest[] {
    return db.reads.listPullRequests(workspaceId).map(toPullRequest)
  }

  /** Per workspace, its links and their states when last looked at. */
  const known = new Map<string, string>()

  function notify(workspaceId: string) {
    // Polls mostly find nothing new: only a change is worth listing every workspace for.
    const now = db.reads
      .listPullRequests(workspaceId)
      .map((row) => `${row.githubRepo}#${row.number}:${row.state}`)
      .join()
    if (now !== (known.get(workspaceId) ?? '')) {
      known.set(workspaceId, now)
      onLinksChanged?.()
    }
    const listeners = watchers.get(workspaceId)
    if (!listeners?.size) return
    const current = list(workspaceId)
    for (const listener of listeners) listener(current)
  }

  function workspaceAndRepo(workspaceId: string) {
    const workspace = db.reads.getWorkspace(workspaceId)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (!workspace || !repo)
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    return { workspace, repo }
  }

  async function writeContextFile(directory: string, githubRepo: string, number: number) {
    // Never the folder itself: a worktree still being created needs it not to exist.
    if (!existsSync(directory)) return
    await createIfMissing(
      join(directory, '.context/pull-requests', `${number}.md`),
      `# Pull request #${number}\n\n**GitHub URL:** https://github.com/${githubRepo}/pull/${number}\n`,
    )
  }

  async function fetchPull(githubRepo: string, number: number): Promise<ApiPull> {
    return (await api.rest('GET', `/repos/${githubRepo}/pulls/${number}`, { schema: ApiPull })).data
  }

  /** Stores a link, with what GitHub says of it when that's known. */
  async function store(
    workspaceId: string,
    directory: string,
    githubRepo: string,
    number: number,
    linkedBy: Row['linkedBy'],
    pull: ApiPull | undefined,
    id?: string,
  ): Promise<Row> {
    const row = await db.write('linkPullRequest', {
      ...(id && { id }),
      workspaceId,
      githubRepo,
      number,
      url: pull?.html_url ?? `https://github.com/${githubRepo}/pull/${number}`,
      linkedBy,
      ...(pull && info(pull, now())),
    })
    await writeContextFile(directory, githubRepo, number).catch(() => undefined)
    return row
  }

  /** Links a pull request the user named by URL. GitHub must know it. */
  async function link(
    workspaceId: string,
    url: string,
    /** An agent's LinkPullRequest: its id, and the link counts as the agent's. */
    { id, linkedBy = 'user' }: { id?: string; linkedBy?: Row['linkedBy'] } = {},
  ): Promise<PullRequest> {
    const parsed = parsePullRequestUrl(url)
    if (!parsed) {
      throw new ProtocolError(
        'invalid_input',
        'That isn’t a pull request link. It should look like https://github.com/owner/repo/pull/123.',
      )
    }
    const { workspace } = workspaceAndRepo(workspaceId)
    let pull: ApiPull
    try {
      pull = await fetchPull(parsed.githubRepo, parsed.number)
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) {
        throw new ProtocolError(
          'not_found',
          `GitHub has no pull request #${parsed.number} in ${parsed.githubRepo} that you can see.`,
        )
      }
      throw error
    }
    const row = await store(
      workspaceId,
      workspace.directoryPath,
      parsed.githubRepo,
      parsed.number,
      linkedBy,
      pull,
      id,
    )
    notify(workspaceId)
    return toPullRequest(row)
  }

  async function unlink(id: string): Promise<void> {
    const row = db.reads.getPullRequest(id)
    if (!row) return
    await db.write('unlinkPullRequest', { id })
    notify(row.workspaceId)
  }

  async function runRefresh(workspaceId: string): Promise<void> {
    const { workspace } = workspaceAndRepo(workspaceId)
    // Archived, or the worktree not made yet (its branch may already be a pull request's).
    if (workspace.state === 'archived' || workspace.state === 'initializing') return
    const before = new Map(db.reads.listPullRequests(workspaceId).map((row) => [row.id, row.state]))
    // A project's workspace has a branch, and maybe a pull request, in each repository.
    for (const checkout of checkoutsOf(db, workspace)) {
      const github = await repoOf(checkout.repo.rootPath)
      const branch = { branch: checkout.branch, name: workspace.name }
      if (!github || isPlaceholderBranch(branch) || checkout.branch === checkout.targetBranch) {
        continue
      }
      const owner = github.split('/')[0]
      const head = encodeURIComponent(`${owner}:${checkout.branch}`)
      const { data: pulls } = await api.rest(
        'GET',
        `/repos/${github}/pulls?head=${head}&state=all&per_page=20`,
        { schema: z.array(ApiPull) },
      )
      for (const pull of pulls) {
        const opened = Date.parse(pull.created_at)
        if (pull.state !== 'open' && !(opened >= workspace.createdAt)) continue
        await store(workspaceId, workspace.directoryPath, github, pull.number, 'branch', pull)
      }
    }
    // Then what GitHub says of each, in one query. Closed and merged ones don't change.
    const asking = db.reads
      .listPullRequests(workspaceId)
      .filter((row) => row.state === 'open' || row.state === null || row.status === null)
    const snapshots = await fetchStatuses(api, asking)
    const fetchedAt = now()
    for (const row of asking) {
      const snapshot = snapshots.find(
        (s) => s.githubRepo === row.githubRepo && s.number === row.number,
      )
      if (!snapshot) {
        log(`#${row.number} in ${row.githubRepo}: GitHub didn’t answer for it`)
        continue
      }
      const { title, state, draft, headRef, baseRef, status } = snapshot
      await db.write('updatePullRequest', {
        id: row.id,
        title,
        state,
        draft,
        headRef,
        baseRef,
        status,
        fetchedAt,
      })
    }
    notify(workspaceId)
    for (const row of db.reads.listPullRequests(workspaceId)) {
      if (row.state === 'merged' && before.get(row.id) === 'open') onMerged?.(toPullRequest(row))
    }
  }

  /** A refresh asked for while one runs, to run once that one ends. */
  const queued = new Map<string, Promise<void>>()

  /**
   * Finds pull requests from the workspace's branch and updates the linked ones. Asked while
   * one runs, it runs once more afterwards: the running one may have read the links before
   * one was added.
   */
  function refresh(workspaceId: string): Promise<void> {
    const running = refreshing.get(workspaceId)
    if (running) {
      let next = queued.get(workspaceId)
      if (!next) {
        next = running
          .catch(() => undefined)
          .then(() => {
            queued.delete(workspaceId)
            return refresh(workspaceId)
          })
        queued.set(workspaceId, next)
      }
      return next
    }
    const started = runRefresh(workspaceId).finally(() => refreshing.delete(workspaceId))
    refreshing.set(workspaceId, started)
    return started
  }

  /**
   * After an agent's turn: links the pull requests of the workspace's repository it opened,
   * then looks for one from the branch.
   */
  async function afterTurn(workspaceId: string, turn: readonly SessionEvent[]): Promise<void> {
    try {
      const { workspace } = workspaceAndRepo(workspaceId)
      const found = await Promise.all(
        checkoutsOf(db, workspace).map((checkout) => repoOf(checkout.repo.rootPath)),
      )
      const own = new Set(found.flatMap((github) => (github ? [github.toLowerCase()] : [])))
      if (own.size === 0) return
      const opened = openedPullRequests(turn).filter((pull) =>
        own.has(pull.githubRepo.toLowerCase()),
      )
      for (const found of opened) {
        const pull = await fetchPull(found.githubRepo, found.number).catch(() => undefined)
        await store(
          workspaceId,
          workspace.directoryPath,
          found.githubRepo,
          found.number,
          'agent',
          pull,
        )
      }
      if (opened.length > 0) notify(workspaceId)
      await refresh(workspaceId)
    } catch (error) {
      // Signed out or offline: the git header's refresh tries again.
      if (!(error instanceof GitHubApiError)) log(`after a turn: ${String(error)}`)
    }
  }

  return {
    list,
    link,
    unlink,
    refresh,
    afterTurn,
    /** Calls `listener` whenever the workspace's links change; returns the unsubscribe. */
    watch(workspaceId: string, listener: (list: PullRequest[]) => void): () => void {
      let listeners = watchers.get(workspaceId)
      if (!listeners) {
        listeners = new Set()
        watchers.set(workspaceId, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) watchers.delete(workspaceId)
      }
    },
  }
}
