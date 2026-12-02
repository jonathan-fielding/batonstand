import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ProtocolError, type PullRequest } from '@batonstand/protocol'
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
 * - by agent: a pull request URL in the agent's turn, such as `gh pr create`'s output;
 * - by the user, from a URL.
 * Each link also gets its `.context/pull-requests/N.md` file.
 */

type Row = typeof pullRequests.$inferSelect

const PULL_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g

/** `owner/name` and number of a pull request URL on GitHub. */
export function parsePullRequestUrl(
  url: string,
): { githubRepo: string; number: number } | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(
    url.trim(),
  )
  return match?.[1] && match[2] ? { githubRepo: match[1], number: Number(match[2]) } : undefined
}

/** Every pull request URL in `text`, once each. */
export function pullRequestUrls(text: string): { githubRepo: string; number: number }[] {
  const found = new Map<string, { githubRepo: string; number: number }>()
  for (const [, repo = '', number = ''] of text.matchAll(PULL_URL)) {
    found.set(`${repo.toLowerCase()}#${number}`, { githubRepo: repo, number: Number(number) })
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
   * After an agent's turn: links the pull requests of the workspace's repository it named
   * (`gh pr create` prints the URL), then looks for one from the branch.
   */
  async function afterTurn(workspaceId: string, turnText: string): Promise<void> {
    try {
      const { workspace } = workspaceAndRepo(workspaceId)
      const found = await Promise.all(
        checkoutsOf(db, workspace).map((checkout) => repoOf(checkout.repo.rootPath)),
      )
      const own = new Set(found.flatMap((github) => (github ? [github.toLowerCase()] : [])))
      if (own.size === 0) return
      const named = pullRequestUrls(turnText).filter((pull) =>
        own.has(pull.githubRepo.toLowerCase()),
      )
      for (const found of named) {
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
      if (named.length > 0) notify(workspaceId)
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
