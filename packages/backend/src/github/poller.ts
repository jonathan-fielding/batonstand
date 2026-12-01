import type { Database } from '../db/index.ts'
import { githubRepo } from '../git/repository.ts'
import { isPlaceholderBranch } from '../sessions/naming.ts'
import { checkoutsOf } from '../workspaces/checkouts.ts'
import { GitHubApiError, type RateLimit } from './client.ts'

/**
 * Keeps linked pull requests up to date. There are no webhooks for a local app,
 * so it polls: often for the workspace on screen, rarely for the rest, and slower still when
 * the rate limit runs low. Each poll of a workspace is one GraphQL query for its pull requests
 * (one point) and one REST search by branch, revalidated with its ETag (a 304 is free).
 */

/** The workspace on screen. */
export const FOCUSED_EVERY_MS = 15_000
/** Workspaces in the sidebar. */
export const BACKGROUND_EVERY_MS = 2 * 60_000
/** Everything, while less than a tenth of the hour's quota is left. */
export const LOW_QUOTA_EVERY_MS = 10 * 60_000
/** How often the remaining quota is logged. */
export const QUOTA_LOG_EVERY_MS = 10 * 60_000
const TICK_MS = 5_000

export interface PollerOptions {
  db: Database
  /** Asks GitHub about one workspace's pull requests (`PullRequestService.refresh`). */
  refresh: (workspaceId: string) => Promise<void>
  /** Whether a GitHub account is connected; nothing is polled without one. */
  connected: () => boolean
  rateLimits: () => RateLimit[]
  /** How often the workspace on screen is asked about; end-to-end tests ask for less. */
  focusedEveryMs?: number
  now?: () => number
  log?: (message: string) => void
}

export type PullRequestPoller = ReturnType<typeof createPullRequestPoller>

export function createPullRequestPoller({
  db,
  refresh,
  connected,
  rateLimits,
  focusedEveryMs = FOCUSED_EVERY_MS,
  now = Date.now,
  log = (message) => console.log(`[github] ${message}`),
}: PollerOptions) {
  /** Workspaces on screen, counted: two windows can show the same one. */
  const focused = new Map<string, number>()
  const polledAt = new Map<string, number>()
  let pausedUntil = 0
  let quotaLoggedAt = 0
  let running: Promise<void> | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  /** Workspaces worth asking about: on GitHub, and with a pull request that can still change. */
  function candidates(): string[] {
    const repos = new Map(db.reads.listRepos().map((repo) => [repo.id, repo]))
    return db.reads.listWorkspaces().flatMap((workspace) => {
      if (workspace.state !== 'ready') return []
      const checkouts = checkoutsOf(db, workspace)
      if (!checkouts.some((c) => githubRepo(repos.get(c.repo.id)?.remoteUrl))) return []
      if (focused.has(workspace.id)) return [workspace.id]
      const linked = db.reads.listPullRequests(workspace.id)
      const live = linked.some((pr) => pr.state === 'open' || pr.state === null)
      // No pull request yet, on a named branch: one may be opened from a terminal.
      const waiting =
        linked.length === 0 &&
        checkouts.some(
          (c) =>
            !isPlaceholderBranch({ branch: c.branch, name: workspace.name }) &&
            c.branch !== c.targetBranch,
        )
      return live || waiting ? [workspace.id] : []
    })
  }

  function lowQuota(): boolean {
    return rateLimits().some(
      (limit) =>
        (limit.resource === 'core' || limit.resource === 'graphql') &&
        limit.limit > 0 &&
        limit.remaining < limit.limit / 10,
    )
  }

  function every(workspaceId: string): number {
    const base = focused.has(workspaceId) ? focusedEveryMs : BACKGROUND_EVERY_MS
    return lowQuota() ? Math.max(base, LOW_QUOTA_EVERY_MS) : base
  }

  function logQuota() {
    const at = now()
    if (at - quotaLoggedAt < QUOTA_LOG_EVERY_MS) return
    const limits = rateLimits().filter((l) => l.resource === 'core' || l.resource === 'graphql')
    if (limits.length === 0) return
    quotaLoggedAt = at
    log(
      `rate limit left: ${limits.map((l) => `${l.resource} ${l.remaining}/${l.limit}`).join(', ')}`,
    )
  }

  async function poll(): Promise<void> {
    if (!connected() || now() < pausedUntil) return
    for (const workspaceId of candidates()) {
      const at = now()
      if (at - (polledAt.get(workspaceId) ?? 0) < every(workspaceId)) continue
      polledAt.set(workspaceId, at)
      try {
        await refresh(workspaceId)
      } catch (error) {
        if (error instanceof GitHubApiError && (error.status === 403 || error.status === 429)) {
          // Rate limited: wait for the window to reset (or a minute, if GitHub didn't say).
          const resets = rateLimits()
            .map((l) => l.resetAt)
            .filter((t) => t > now())
          pausedUntil = resets.length > 0 ? Math.max(...resets) : now() + 60_000
          log(`rate limited: polling again at ${new Date(pausedUntil).toISOString()}`)
          return
        }
        // Signed out or offline: the next poll tries again.
        if (!(error instanceof GitHubApiError)) log(`polling ${workspaceId}: ${String(error)}`)
      }
    }
    logQuota()
  }

  /** Polls whatever is due; polls never overlap. */
  function runDue(): Promise<void> {
    running ??= poll().finally(() => {
      running = undefined
    })
    return running
  }

  return {
    runDue,
    start() {
      timer ??= setInterval(() => void runDue(), Math.min(TICK_MS, focusedEveryMs))
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = undefined
    },
    /**
     * The workspace is on screen until the returned function is called. It was just asked
     * about (the stream refreshes on subscribing), so its next poll is a full interval away.
     */
    focus(workspaceId: string): () => void {
      focused.set(workspaceId, (focused.get(workspaceId) ?? 0) + 1)
      polledAt.set(workspaceId, now())
      let done = false
      return () => {
        if (done) return
        done = true
        const left = (focused.get(workspaceId) ?? 1) - 1
        if (left > 0) focused.set(workspaceId, left)
        else focused.delete(workspaceId)
      }
    },
  }
}
