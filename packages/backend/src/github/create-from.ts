import { ProtocolError } from '@batonstand/protocol'
import { z } from 'zod'
import type { StartFrom } from '../workspaces/create.ts'
import type { GitHubClient } from './client.ts'

/**
 * Creating a workspace from a pull request, a branch or a GitHub issue (create from):
 * what the picker lists, and where each choice starts.
 */

const ApiPull = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  merge_commit_sha: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable(),
  head: z.object({
    ref: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) }),
})
type ApiPull = z.infer<typeof ApiPull>

const ApiIssue = z.object({
  number: z.number(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string() }).nullable(),
  assignees: z.array(z.object({ login: z.string() })).optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().optional() })])).optional(),
  milestone: z.object({ title: z.string() }).nullable().optional(),
  pull_request: z.unknown().optional(),
})
type ApiIssue = z.infer<typeof ApiIssue>

export interface PullRequestChoice {
  number: number
  title: string
  author: string | null
  state: 'open' | 'closed' | 'merged'
  draft: boolean
  headRef: string
  baseRef: string
  /** From another repository: a fork. */
  fork: boolean
}

export interface IssueChoice {
  number: number
  title: string
  author: string | null
  labels: string[]
}

const stateOf = (pull: ApiPull) =>
  pull.merged_at ? 'merged' : pull.state === 'open' ? 'open' : 'closed'

const isFork = (pull: ApiPull) =>
  pull.head.repo?.full_name.toLowerCase() !== pull.base.repo.full_name.toLowerCase()

/** The repository's pull requests, most recently updated first. */
export async function listPullRequests(
  api: GitHubClient,
  githubRepo: string,
): Promise<PullRequestChoice[]> {
  const { data } = await api.rest(
    'GET',
    `/repos/${githubRepo}/pulls?state=all&sort=updated&direction=desc&per_page=50`,
    { schema: z.array(ApiPull) },
  )
  return data.map((pull) => ({
    number: pull.number,
    title: pull.title,
    author: pull.user?.login ?? null,
    state: stateOf(pull),
    draft: pull.draft ?? false,
    headRef: pull.head.ref,
    baseRef: pull.base.ref,
    fork: isFork(pull),
  }))
}

const labelsOf = (issue: ApiIssue) =>
  (issue.labels ?? []).flatMap((label) =>
    typeof label === 'string' ? [label] : label.name ? [label.name] : [],
  )

/** The repository's open issues (not pull requests), most recently updated first. */
export async function listIssues(api: GitHubClient, githubRepo: string): Promise<IssueChoice[]> {
  const { data } = await api.rest(
    'GET',
    `/repos/${githubRepo}/issues?state=open&sort=updated&direction=desc&per_page=50`,
    { schema: z.array(ApiIssue) },
  )
  return data
    .filter((issue) => issue.pull_request === undefined)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      author: issue.user?.login ?? null,
      labels: labelsOf(issue),
    }))
}

export interface Started {
  start: StartFrom
  /** The pull request's base, which the workspace targets. */
  targetBranch?: string
  /** The pull request to link once the workspace exists. */
  pullRequestUrl?: string
  /** The issue, as a Markdown file for the first message. */
  issueFile?: { name: string; content: string }
}

/** A branch of the remote: fetched, and tracked by a local branch of the same name. */
export function fromBranch(remote: string, branch: string): Started {
  const tracking = `refs/remotes/${remote}/${branch}`
  return {
    start: {
      branch,
      reuse: true,
      fetch: [`+refs/heads/${branch}:${tracking}`],
      revision: tracking,
      upstream: `${remote}/${branch}`,
    },
  }
}

/**
 * A pull request: its own branch for one from this repository; for a fork's, a branch made
 * from `refs/pull/<n>/head`; for a merged one, a branch at the merge commit. The workspace
 * targets its base.
 */
export async function fromPullRequest(
  api: GitHubClient,
  githubRepo: string,
  remote: string,
  number: number,
): Promise<Started> {
  const { data: pull } = await api.rest('GET', `/repos/${githubRepo}/pulls/${number}`, {
    schema: ApiPull,
  })
  const base = { targetBranch: pull.base.ref, pullRequestUrl: pull.html_url }
  if (pull.merged_at && pull.merge_commit_sha) {
    return {
      ...base,
      start: {
        branch: pull.head.ref,
        fetch: [`+refs/heads/${pull.base.ref}:refs/remotes/${remote}/${pull.base.ref}`],
        revision: pull.merge_commit_sha,
      },
    }
  }
  if (isFork(pull)) {
    const temporary = `refs/batonstand/pull/${number}`
    return {
      ...base,
      start: {
        branch: pull.head.ref,
        fetch: [`+refs/pull/${number}/head:${temporary}`],
        revision: temporary,
        cleanup: [temporary],
      },
    }
  }
  return { ...base, ...fromBranch(remote, pull.head.ref) }
}

/** The issue as the agent reads it (`[GITHUB]-<n>.md`). */
export function issueMarkdown(issue: ApiIssue): string {
  const assignees = (issue.assignees ?? []).map((a) => a.login)
  const labels = labelsOf(issue)
  return [
    `# #${issue.number}: ${issue.title}`,
    '',
    `**URL:** ${issue.html_url}`,
    `**Status:** ${issue.state === 'open' ? 'Open' : 'Closed'}`,
    `**Assignee:** ${assignees.length ? assignees.join(', ') : 'none'}`,
    `**Labels:** ${labels.length ? labels.join(', ') : 'none'}`,
    `**Milestone:** ${issue.milestone?.title ?? 'none'}`,
    '',
    issue.body?.trim() || '_No description._',
    '',
  ].join('\n')
}

/** A GitHub issue: a new branch `issue-<n>` off the target, and the issue as a file. */
export async function fromIssue(
  api: GitHubClient,
  githubRepo: string,
  number: number,
  branchPrefix: string,
): Promise<Started> {
  const { data: issue } = await api.rest('GET', `/repos/${githubRepo}/issues/${number}`, {
    schema: ApiIssue,
  })
  if (issue.pull_request !== undefined) {
    throw new ProtocolError('invalid_input', `#${number} is a pull request, not an issue.`)
  }
  return {
    start: { branch: `${branchPrefix}issue-${number}` },
    issueFile: { name: `[GITHUB]-${number}.md`, content: issueMarkdown(issue) },
  }
}
