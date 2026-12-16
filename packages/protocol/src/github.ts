import { z } from 'zod'

/**
 * GitHub sign-in. One account at a time, from one of three sources: the Batonstand
 * GitHub App (device flow), the user's own `gh` login, or a personal access token.
 */
export const GITHUB_SOURCES = ['app', 'gh', 'token'] as const
export const GitHubSource = z.enum(GITHUB_SOURCES)
export type GitHubSource = z.infer<typeof GitHubSource>

/** Which source the app uses. The app by default. */
export const GITHUB_SOURCE_SETTING = 'github.source'
/**
 * The GitHub App's client id and slug, overridable so forks and companies can register their
 * own app. Both are public.
 */
export const GITHUB_CLIENT_ID_SETTING = 'github.clientId'
export const GITHUB_APP_SLUG_SETTING = 'github.appSlug'
/** Where the merge method last used for a repository (`owner/name`) is kept. */
export const mergeMethodSetting = (githubRepo: string): `github.mergeMethod.${string}` =>
  `github.mergeMethod.${githubRepo.toLowerCase()}`
export const DEFAULT_GITHUB_CLIENT_ID = 'Iv23li903LMzDk1qvxFc'
export const DEFAULT_GITHUB_APP_SLUG = 'batonstand'

/** Secrets: the app's tokens (JSON) and a personal access token. Only the backend reads them. */
export const GITHUB_APP_TOKEN_SECRET = 'github.appToken'
export const GITHUB_PAT_SECRET = 'github.pat'

export const GitHubState = z.enum([
  /** No credential for this source. */
  'signed_out',
  'connected',
  /** GitHub refused the credential (revoked, expired): sign in again or replace it. */
  'reconnect_needed',
  /** GitHub couldn't be reached; the credential may well be fine. */
  'offline',
])
export type GitHubState = z.infer<typeof GitHubState>

/** A device-flow sign-in waiting for the user to enter the code on GitHub. */
export const GitHubSignIn = z.object({
  userCode: z.string(),
  verificationUri: z.string(),
  expiresAt: z.number(),
})
export type GitHubSignIn = z.infer<typeof GitHubSignIn>

export const GitHubStatus = z.object({
  source: GitHubSource,
  state: GitHubState,
  /** The signed-in user. */
  login: z.string().optional(),
  /** Why the state isn't `connected`, for the user. */
  message: z.string().optional(),
  /** A sign-in under way. */
  signIn: GitHubSignIn.optional(),
  /** Why the last sign-in failed (denied, timed out). */
  signInError: z.string().optional(),
})
export type GitHubStatus = z.infer<typeof GitHubStatus>

/** Whether the app may reach an added repository. */
export const GitHubRepoAccess = z.object({
  repoId: z.string(),
  /** `owner/name`. */
  githubRepo: z.string(),
  owner: z.string(),
  covered: z.boolean(),
})
export type GitHubRepoAccess = z.infer<typeof GitHubRepoAccess>

export const githubCommands = {
  /** Starts a device-flow sign-in with the app; the status stream shows the code, then the result. */
  signIn: { input: z.object({}), output: GitHubSignIn },
  cancelSignIn: { input: z.object({}), output: z.object({}) },
  /** Forgets the source's credential: the app's token or the saved access token. */
  signOut: { input: z.object({}), output: z.object({}) },
  /** Switches source. */
  useSource: { input: z.object({ source: GitHubSource }), output: z.object({}) },
  /** Checks a personal access token with GitHub, then saves it and switches to it. */
  saveToken: {
    input: z.object({ token: z.string().trim().min(1).max(1000) }),
    output: z.object({ login: z.string() }),
  },
  /** Checks the credential with GitHub again. */
  recheck: { input: z.object({}), output: GitHubStatus },
  /**
   * For the app source: the added GitHub repositories and whether the app is installed on each,
   * plus the page that installs it.
   */
  access: {
    input: z.object({}),
    output: z.object({ installUrl: z.string(), repos: z.array(GitHubRepoAccess) }),
  },
}

/** One check on a pull request's head commit: a check run or a commit status. */
export const PullRequestCheck = z.object({
  name: z.string(),
  state: z.enum(['success', 'failure', 'pending', 'skipped', 'neutral']),
  url: z.string().nullable(),
})
export type PullRequestCheck = z.infer<typeof PullRequestCheck>

/** What the git header's status button reads, from one GraphQL query. */
/** A comment in a pull request's review thread on GitHub. */
export const GitHubReviewComment = z.object({
  id: z.string(),
  /** The author's login; null for a deleted account. */
  author: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  url: z.string(),
})
export type GitHubReviewComment = z.infer<typeof GitHubReviewComment>

/** A review thread on a pull request's lines, as GitHub has it. */
export const GitHubReviewThread = z.object({
  id: z.string(),
  path: z.string(),
  /** Which side of the diff: the old lines, or the new. */
  side: z.enum(['old', 'new']),
  /** Its lines in the pull request's diff now; null once outdated. */
  startLine: z.int().nullable(),
  line: z.int().nullable(),
  /** Its lines when it was written. */
  originalLine: z.int().nullable(),
  resolved: z.boolean(),
  /** The lines it's on changed since. */
  outdated: z.boolean(),
  comments: z.array(GitHubReviewComment),
  /** How many comments it has, some maybe not fetched. */
  totalComments: z.int(),
})
export type GitHubReviewThread = z.infer<typeof GitHubReviewThread>

export const PullRequestStatus = z.object({
  /** GraphQL's id, for mutations (mark ready, auto-merge). */
  nodeId: z.string(),
  /** `MERGEABLE`, `CONFLICTING` or `UNKNOWN` (GitHub is still working it out). */
  mergeable: z.string(),
  /** GitHub's `mergeStateStatus`: `CLEAN`, `DIRTY`, `BLOCKED`, `BEHIND`, `UNSTABLE`… */
  mergeState: z.string(),
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`, or null without required reviews. */
  reviewDecision: z.string().nullable(),
  headSha: z.string(),
  /** The checks' overall state, or null when there are none. */
  checksState: z.enum(['success', 'failure', 'pending']).nullable(),
  checks: z.array(PullRequestCheck),
  unresolvedThreads: z.int(),
  /** Its review threads, oldest first (statuses saved by older versions have none). */
  threads: z.array(GitHubReviewThread).default([]),
  autoMerge: z.boolean(),
  inMergeQueue: z.boolean(),
})
export type PullRequestStatus = z.infer<typeof PullRequestStatus>

/** A pull request linked to a workspace, with what GitHub last said of it. */
export const PullRequest = z.object({
  id: z.string(),
  workspaceId: z.string(),
  /** `owner/name`. */
  githubRepo: z.string(),
  number: z.int(),
  url: z.string(),
  /** Found by the workspace's branch, named by its agent, or linked by the user. */
  linkedBy: z.enum(['branch', 'agent', 'user']),
  linkedAt: z.number(),
  title: z.string().nullable(),
  state: z.enum(['open', 'closed', 'merged']).nullable(),
  draft: z.boolean().nullable(),
  headRef: z.string().nullable(),
  baseRef: z.string().nullable(),
  /** Checks, reviews and mergeability, once polling has asked. */
  status: PullRequestStatus.nullable(),
})
export type PullRequest = z.infer<typeof PullRequest>

/** How a pull request is merged. */
export const MERGE_METHODS = ['squash', 'rebase', 'merge'] as const
export const MergeMethod = z.enum(MERGE_METHODS)
export type MergeMethod = z.infer<typeof MergeMethod>

export const MergeOptions = z.object({
  /** What the repository allows, in the order offered: squash, rebase, merge. */
  methods: z.array(MergeMethod),
  /** The one to use: last chosen for this repository, else the first allowed. */
  method: MergeMethod.nullable(),
  autoMergeAllowed: z.boolean(),
})
export type MergeOptions = z.infer<typeof MergeOptions>

export const pullRequestCommands = {
  /** Links a pull request by its URL; it must be on GitHub. */
  link: {
    input: z.object({ workspaceId: z.string(), url: z.string().trim().min(1).max(500) }),
    output: z.object({ pullRequest: PullRequest }),
  },
  unlink: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** Closes the pull request on GitHub without merging it; it stays linked, as closed. */
  close: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** Marks a draft pull request ready for review. */
  markReady: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** The merge methods the pull request's repository allows, and the one to use. */
  mergeOptions: { input: z.object({ id: z.string() }), output: MergeOptions },
  /**
   * Merges the pull request at the workspace's head (which must be what GitHub has), or joins
   * the merge queue when the branch uses one. With `auto`, turns on auto-merge instead.
   */
  merge: {
    input: z.object({ id: z.string(), method: MergeMethod, auto: z.boolean().optional() }),
    output: z.object({ outcome: z.enum(['merged', 'queued', 'autoMerge']) }),
  },
  disableAutoMerge: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** Approves the pull request at its head. */
  approve: { input: z.object({ id: z.string() }), output: z.object({}) },
  /** Replies on GitHub to one of a linked pull request's review threads. */
  replyToThread: {
    input: z.object({
      id: z.string(),
      threadId: z.string(),
      body: z
        .string()
        .trim()
        .min(1)
        .max(64 * 1024),
    }),
    output: z.object({}),
  },
  /** Resolves one of its review threads on GitHub, or opens it again. */
  resolveThread: {
    input: z.object({ id: z.string(), threadId: z.string(), resolved: z.boolean() }),
    output: z.object({}),
  },
  /** Asks GitHub for pull requests from the workspace's branch, and about the linked ones. */
  refresh: { input: z.object({ workspaceId: z.string() }), output: z.object({}) },
}

/** Where a workspace's branch stands, from git alone. */
export const BranchStatus = z.object({
  /** Files changed and not committed (`.context` aside). */
  uncommitted: z.int(),
  hasRemote: z.boolean(),
  /** The upstream branch, such as `origin/mona/add-widgets`, once pushed. */
  upstream: z.string().nullable(),
  /** Commits not pushed, and commits on the upstream not here. */
  ahead: z.int(),
  behind: z.int(),
  /** Commits the target branch doesn't have. */
  commitsAhead: z.int(),
  /** Commits the target branch has that this one doesn't (as last fetched). */
  behindTarget: z.int(),
  /** A rebase or merge in progress. */
  operation: z.string().nullable(),
})
export type BranchStatus = z.infer<typeof BranchStatus>

/** What pulling the latest target branch into a workspace came to. */
export const PullLatestResult = z.object({
  /** `conflict`: git stopped for conflicts, left in place for Resolve conflicts. */
  result: z.enum(['upToDate', 'updated', 'conflict']),
  /** `rebase` or `merge`: how it was brought up to date, going by `pull.rebase`. */
  how: z.enum(['rebase', 'merge']),
})
export type PullLatestResult = z.infer<typeof PullLatestResult>

/** What the git header's buttons ask the workspace's agent to do. */
export const AGENT_ACTIONS = [
  'commitAndPush',
  'createPullRequest',
  /** Fix failing checks, with the failed jobs' logs. */
  'fixChecks',
  /** Rebase onto (or merge) the target and resolve the conflicts. */
  'resolveConflicts',
  /** Make the changes a review asked for. */
  'addressReview',
  /** Review the workspace's changes, commenting on the diff. */
  'review',
] as const
export const AgentAction = z.enum(AGENT_ACTIONS)
export type AgentAction = z.infer<typeof AgentAction>

export const agentActionCommand = {
  input: z.object({
    workspaceId: z.string(),
    action: AgentAction,
    /** In a project's workspace, the checkout it's about; all of them when left out. */
    folder: z.string().optional(),
    /** The chat to ask: the one on screen. The workspace's first open chat otherwise. */
    sessionId: z.string().optional(),
    /** Create PR: open it as a draft. */
    draft: z.boolean().optional(),
    /** Create PR: the user's own title and description, used as they are. */
    title: z.string().trim().max(256).optional(),
    body: z.string().max(20_000).optional(),
  }),
  /** The chat it was sent to. */
  output: z.object({ sessionId: z.string() }),
}

/** What a workspace can be created from (create from). */
export const WorkspaceSource = z.discriminatedUnion('kind', [
  /** A branch of the repository's remote, checked out as it is. */
  z.object({ kind: z.literal('branch'), branch: z.string().min(1).max(255) }),
  z.object({ kind: z.literal('pullRequest'), number: z.int().positive() }),
  /** A GitHub issue: a new branch, with the issue attached to the first message. */
  z.object({ kind: z.literal('issue'), number: z.int().positive() }),
])
export type WorkspaceSource = z.infer<typeof WorkspaceSource>

/** A pull request in the create-from picker. */
export const PullRequestChoice = z.object({
  number: z.int(),
  title: z.string(),
  author: z.string().nullable(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  headRef: z.string(),
  baseRef: z.string(),
  fork: z.boolean(),
})
export type PullRequestChoice = z.infer<typeof PullRequestChoice>

export const IssueChoice = z.object({
  number: z.int(),
  title: z.string(),
  author: z.string().nullable(),
  labels: z.array(z.string()),
})
export type IssueChoice = z.infer<typeof IssueChoice>
