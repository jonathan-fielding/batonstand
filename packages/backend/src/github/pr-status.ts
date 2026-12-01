import type { GitHubReviewThread, PullRequestCheck, PullRequestStatus } from '@batonstand/protocol'
import { z } from 'zod'
import type { GitHubClient } from './client.ts'

/**
 * Pull request status from GitHub's GraphQL API: state, mergeability, review
 * decision, checks and review threads, for all of a workspace's pull requests in one query
 * (one rate-limit point: GitHub counts a hundred connections as one).
 */

/** The comments fetched per thread; the rest are on GitHub. */
const COMMENTS_PER_THREAD = 30
/** Longer comment bodies are cut. */
const MAX_BODY = 20_000

const FIELDS = `
      id
      number
      title
      state
      isDraft
      url
      headRefName
      baseRefName
      headRefOid
      mergeable
      mergeStateStatus
      reviewDecision
      autoMergeRequest { enabledAt }
      mergeQueueEntry { state }
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          isOutdated
          path
          diffSide
          startLine
          line
          originalLine
          comments(first: ${COMMENTS_PER_THREAD}) {
            totalCount
            nodes { id author { login } body createdAt url }
          }
        }
      }
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              state
              contexts(first: 100) {
                nodes {
                  __typename
                  ... on CheckRun { name status conclusion detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }`

const Context = z.union([
  z.object({
    __typename: z.literal('CheckRun'),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    detailsUrl: z.string().nullable(),
  }),
  z.object({
    __typename: z.literal('StatusContext'),
    context: z.string(),
    state: z.string(),
    targetUrl: z.string().nullable(),
  }),
  // Anything newer GitHub adds.
  z.object({ __typename: z.string() }),
])

const Thread = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string(),
  diffSide: z.string(),
  startLine: z.number().nullable(),
  line: z.number().nullable(),
  originalLine: z.number().nullable(),
  comments: z.object({
    totalCount: z.number(),
    nodes: z.array(
      z.object({
        id: z.string(),
        author: z.object({ login: z.string() }).nullable(),
        body: z.string(),
        createdAt: z.string(),
        url: z.string(),
      }),
    ),
  }),
})

function threadOf(thread: z.infer<typeof Thread>): GitHubReviewThread {
  return {
    id: thread.id,
    path: thread.path,
    side: thread.diffSide === 'LEFT' ? 'old' : 'new',
    startLine: thread.startLine,
    line: thread.line,
    originalLine: thread.originalLine,
    resolved: thread.isResolved,
    outdated: thread.isOutdated,
    comments: thread.comments.nodes.map((comment) => ({
      id: comment.id,
      author: comment.author?.login ?? null,
      body:
        comment.body.length > MAX_BODY
          ? `${comment.body.slice(0, MAX_BODY)}\n\n[cut short]`
          : comment.body,
      createdAt: comment.createdAt,
      url: comment.url,
    })),
    totalComments: thread.comments.totalCount,
  }
}

const Pull = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  url: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  mergeable: z.string(),
  mergeStateStatus: z.string(),
  reviewDecision: z.string().nullable(),
  autoMergeRequest: z.object({}).passthrough().nullable(),
  mergeQueueEntry: z.object({}).passthrough().nullable(),
  reviewThreads: z.object({ nodes: z.array(Thread) }),
  commits: z.object({
    nodes: z.array(
      z.object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              state: z.string(),
              contexts: z.object({ nodes: z.array(Context) }),
            })
            .nullable(),
        }),
      }),
    ),
  }),
})

export interface PullRequestSnapshot {
  githubRepo: string
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  url: string
  headRef: string
  baseRef: string
  status: PullRequestStatus
}

function checkOf(context: z.infer<typeof Context>): PullRequestCheck | undefined {
  if (context.__typename === 'CheckRun' && 'conclusion' in context) {
    const { conclusion, status } = context
    const state =
      status !== 'COMPLETED'
        ? 'pending'
        : conclusion === 'SUCCESS'
          ? 'success'
          : conclusion === 'SKIPPED'
            ? 'skipped'
            : conclusion === 'NEUTRAL'
              ? 'neutral'
              : 'failure'
    return { name: context.name, state, url: context.detailsUrl }
  }
  if (context.__typename === 'StatusContext' && 'context' in context) {
    const state =
      context.state === 'SUCCESS'
        ? 'success'
        : context.state === 'PENDING' || context.state === 'EXPECTED'
          ? 'pending'
          : 'failure'
    return { name: context.context, state, url: context.targetUrl }
  }
  return undefined
}

function snapshotOf(githubRepo: string, pull: z.infer<typeof Pull>): PullRequestSnapshot {
  const rollup = pull.commits.nodes[0]?.commit.statusCheckRollup
  const checks = (rollup?.contexts.nodes ?? []).flatMap((c) => checkOf(c) ?? [])
  const checksState = !rollup
    ? null
    : rollup.state === 'SUCCESS'
      ? 'success'
      : rollup.state === 'PENDING' || rollup.state === 'EXPECTED'
        ? 'pending'
        : 'failure'
  return {
    githubRepo,
    number: pull.number,
    title: pull.title,
    state: pull.state === 'OPEN' ? 'open' : pull.state === 'MERGED' ? 'merged' : 'closed',
    draft: pull.isDraft,
    url: pull.url,
    headRef: pull.headRefName,
    baseRef: pull.baseRefName,
    status: {
      nodeId: pull.id,
      mergeable: pull.mergeable,
      mergeState: pull.mergeStateStatus,
      reviewDecision: pull.reviewDecision,
      headSha: pull.headRefOid,
      checksState,
      checks,
      unresolvedThreads: pull.reviewThreads.nodes.filter((t) => !t.isResolved).length,
      threads: pull.reviewThreads.nodes.map(threadOf),
      autoMerge: pull.autoMergeRequest !== null,
      inMergeQueue: pull.mergeQueueEntry !== null,
    },
  }
}

/** The query and variables for these pull requests, each under its own alias. */
export function statusQuery(pulls: { githubRepo: string; number: number }[]) {
  const variables: Record<string, unknown> = {}
  const params: string[] = []
  const parts = pulls.map(({ githubRepo, number }, i) => {
    const [owner = '', name = ''] = githubRepo.split('/')
    variables[`o${i}`] = owner
    variables[`n${i}`] = name
    variables[`p${i}`] = number
    params.push(`$o${i}: String!, $n${i}: String!, $p${i}: Int!`)
    return `  pr${i}: repository(owner: $o${i}, name: $n${i}) {\n    pullRequest(number: $p${i}) {${FIELDS}\n    }\n  }`
  })
  return { query: `query (${params.join(', ')}) {\n${parts.join('\n')}\n}`, variables }
}

/**
 * Asks GitHub about these pull requests in one query. One that's gone (deleted, or no longer
 * visible) is left out of the answer rather than failing the rest.
 */
export async function fetchStatuses(
  api: GitHubClient,
  pulls: { githubRepo: string; number: number }[],
): Promise<PullRequestSnapshot[]> {
  if (pulls.length === 0) return []
  const { query, variables } = statusQuery(pulls)
  let data: unknown
  try {
    data = await api.graphql(query, variables)
  } catch (error) {
    // NOT_FOUND for one leaves the others' data beside the errors.
    const partial = (error as { type?: string; data?: unknown }).data
    if ((error as { type?: string }).type !== 'NOT_FOUND' || !partial) throw error
    data = partial
  }
  const answers = (data ?? {}) as Record<string, { pullRequest?: unknown } | null>
  return pulls.flatMap((pull, i) => {
    const parsed = Pull.safeParse(answers[`pr${i}`]?.pullRequest)
    return parsed.success ? [snapshotOf(pull.githubRepo, parsed.data)] : []
  })
}
