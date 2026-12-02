import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { MERGE_METHODS, type MergeMethod, ProtocolError } from '@batonstand/protocol'
import { z } from 'zod'
import { GitHubApiError, type GitHubClient } from './client.ts'

/**
 * Merging through GitHub's API: the methods a repository allows, merging at the
 * workspace's head, the merge queue, auto-merge and approving.
 */

const run = promisify(execFile)

export interface MergeSettings {
  /** Allowed, in the order offered: squash, rebase, merge. */
  methods: MergeMethod[]
  autoMergeAllowed: boolean
}

const SETTINGS = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    squashMergeAllowed
    rebaseMergeAllowed
    mergeCommitAllowed
    autoMergeAllowed
  }
}`

const Settings = z.object({
  repository: z.object({
    squashMergeAllowed: z.boolean(),
    rebaseMergeAllowed: z.boolean(),
    mergeCommitAllowed: z.boolean(),
    autoMergeAllowed: z.boolean(),
  }),
})

export async function mergeSettings(api: GitHubClient, githubRepo: string): Promise<MergeSettings> {
  const [owner, name] = githubRepo.split('/')
  let repository: z.infer<typeof Settings>['repository']
  try {
    ;({ repository } = await api.graphql(SETTINGS, { owner, name }, Settings))
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 401) throw error
    throw new ProtocolError(
      'github_unavailable',
      `Couldn’t read which merge methods ${githubRepo} allows: ${(error as Error).message}`,
    )
  }
  const allowed: Record<MergeMethod, boolean> = {
    squash: repository.squashMergeAllowed,
    rebase: repository.rebaseMergeAllowed,
    merge: repository.mergeCommitAllowed,
  }
  return {
    methods: MERGE_METHODS.filter((method) => allowed[method]),
    autoMergeAllowed: repository.autoMergeAllowed,
  }
}

/** The method to use: the one chosen last for the repository if it's still allowed. */
export function chooseMethod(settings: MergeSettings, remembered: unknown): MergeMethod | null {
  const last = MERGE_METHODS.find((method) => method === remembered)
  if (last && settings.methods.includes(last)) return last
  return settings.methods[0] ?? null
}

/** The commit checked out in the workspace. */
export async function localHead(directory: string): Promise<string> {
  try {
    const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd: directory })
    return stdout.trim()
  } catch {
    throw new ProtocolError(
      'invalid_input',
      'Couldn’t read the workspace’s commit, so it wasn’t merged.',
    )
  }
}

export const HEAD_MISMATCH =
  'The pull request’s branch on GitHub isn’t what this workspace has. Push your commits, or pull the ones on GitHub, then merge.'

const queueError = (error: unknown) =>
  error instanceof GitHubApiError && /merge queue/i.test(error.githubMessage ?? error.message)

/** GitHub's reason, as the user should read it. */
const refusal = (error: GitHubApiError) =>
  new ProtocolError(
    'invalid_input',
    `GitHub won’t merge it: ${error.githubMessage ?? error.message}`.replace(/([^.!?])$/, '$1.'),
  )

export interface PullToMerge {
  githubRepo: string
  number: number
  /** GraphQL's id. */
  nodeId: string
}

/**
 * Merges at `sha`, the workspace's head. A branch with a merge queue is joined instead. Throws
 * HEAD_MISMATCH when GitHub's head has moved on (409), and GitHub's reason when it won't (405,
 * 422).
 */
export async function mergePullRequest(
  api: GitHubClient,
  pull: PullToMerge,
  method: MergeMethod,
  sha: string,
): Promise<'merged' | 'queued'> {
  try {
    const { data } = await api.rest<{ merged?: boolean; message?: string }>(
      'PUT',
      `/repos/${pull.githubRepo}/pulls/${pull.number}/merge`,
      { body: { merge_method: method, sha } },
    )
    if (data?.merged === false) {
      throw new ProtocolError('invalid_input', `GitHub didn’t merge it: ${data.message ?? ''}`)
    }
    return 'merged'
  } catch (error) {
    if (!(error instanceof GitHubApiError)) throw error
    if (error.status === 409) throw new ProtocolError('invalid_input', HEAD_MISMATCH)
    if ((error.status === 405 || error.status === 422) && queueError(error)) {
      await enqueue(api, pull, sha)
      return 'queued'
    }
    if (error.status === 405 || error.status === 422) throw refusal(error)
    throw error
  }
}

async function enqueue(api: GitHubClient, pull: PullToMerge, sha: string) {
  try {
    await api.graphql(
      'mutation ($id: ID!, $sha: GitObjectID) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $sha }) { mergeQueueEntry { state } } }',
      { id: pull.nodeId, sha },
    )
  } catch (error) {
    if (error instanceof GitHubApiError && error.githubMessage) throw refusal(error)
    throw error
  }
}

const GRAPHQL_METHODS: Record<MergeMethod, string> = {
  squash: 'SQUASH',
  rebase: 'REBASE',
  merge: 'MERGE',
}

/** Turns on auto-merge: GitHub merges once checks and reviews allow, if the head is still `sha`. */
export async function enableAutoMerge(
  api: GitHubClient,
  pull: PullToMerge,
  method: MergeMethod,
  sha: string,
) {
  try {
    await api.graphql(
      'mutation ($id: ID!, $method: PullRequestMergeMethod!, $sha: GitObjectID) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $sha }) { pullRequest { autoMergeRequest { enabledAt } } } }',
      { id: pull.nodeId, method: GRAPHQL_METHODS[method], sha },
    )
  } catch (error) {
    if (error instanceof GitHubApiError && error.githubMessage) {
      throw new ProtocolError(
        'invalid_input',
        `GitHub won’t turn on auto-merge: ${error.githubMessage}`,
      )
    }
    throw error
  }
}

/**
 * Auto-merge, or merging now when there's nothing left to wait for: GitHub refuses auto-merge
 * for a pull request that can already merge ("clean status"), as when its checks passed a
 * moment ago.
 */
export async function autoMergeOrMerge(
  api: GitHubClient,
  pull: PullToMerge,
  method: MergeMethod,
  sha: string,
): Promise<'autoMerge' | 'merged' | 'queued'> {
  try {
    await enableAutoMerge(api, pull, method, sha)
    return 'autoMerge'
  } catch (error) {
    if (!/clean status/i.test((error as Error).message)) throw error
    return mergePullRequest(api, pull, method, sha)
  }
}

export async function disableAutoMerge(api: GitHubClient, pull: PullToMerge) {
  await api.graphql(
    'mutation ($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { autoMergeRequest { enabledAt } } } }',
    { id: pull.nodeId },
  )
}

/** Closes the pull request on GitHub, without merging it. Its branch stays. */
export async function closePullRequest(api: GitHubClient, pull: PullToMerge) {
  await api.graphql(
    'mutation ($id: ID!) { closePullRequest(input: { pullRequestId: $id }) { pullRequest { state } } }',
    { id: pull.nodeId },
  )
}

/** Approves the pull request at `sha`. GitHub refuses one's own (422). */
export async function approve(api: GitHubClient, pull: PullToMerge, sha: string) {
  try {
    await api.rest('POST', `/repos/${pull.githubRepo}/pulls/${pull.number}/reviews`, {
      body: { event: 'APPROVE', commit_id: sha },
    })
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 422) {
      // GitHub names the resource first: "Review Can not approve your own pull request".
      const reason = (
        (error.errors.find((e) => typeof e === 'string') as string | undefined) ??
        error.githubMessage ??
        'no reason given'
      ).replace(/^Review /, '')
      throw new ProtocolError('invalid_input', `GitHub won’t take the approval: ${reason}.`)
    }
    throw error
  }
}
