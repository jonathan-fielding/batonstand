/**
 * A small fake of the GitHub endpoints sign-in uses, for tests: device flow, token refresh,
 * `/user` and the installation lists. `fetch` serves it in-process; the end-to-end tests put it
 * behind a local HTTP server.
 */
export interface FakeInstallation {
  id: number
  login: string
  /** `all`, or the `owner/name`s it was given. */
  repos: 'all' | string[]
}

export interface FakePull {
  /** `owner/name`. */
  repo: string
  number: number
  title: string
  head: string
  base?: string
  state?: 'open' | 'closed'
  draft?: boolean
  merged?: boolean
  /** ISO time; now by default. */
  createdAt?: string
  /** GraphQL's rollup of the head commit's checks; none by default. */
  checks?: 'SUCCESS' | 'FAILURE' | 'PENDING'
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  /** Review threads on its lines. */
  threads?: FakeThread[]
  /** The head commit; forty zeros by default. */
  headSha?: string
  /** Where its head branch is, for a fork's; the repository itself by default. */
  headRepo?: string
  /** For a merged one: the commit merging it. */
  mergeCommit?: string
  autoMerge?: boolean
}

export interface FakeIssue {
  repo: string
  number: number
  title: string
  body?: string
  labels?: string[]
}

export interface FakeThread {
  path: string
  line: number
  resolved?: boolean
  /** The lines changed since: GitHub then gives no line now. */
  outdated?: boolean
  comments: { author: string; body: string }[]
}

export interface FakeResponse {
  status: number
  body: unknown
  headers?: Record<string, string>
}

export function createFakeGitHub(base = 'https://github.test') {
  let next = 1
  /** Access tokens GitHub accepts, and whose they are. */
  const accepted = new Map<string, string>()
  const refreshTokens = new Map<string, string>()
  const devices = new Map<
    string,
    { userCode: string; state: 'pending' | 'approved' | 'denied'; login?: string }
  >()
  const state = {
    /** Seconds an app token lasts; undefined: tokens don't expire. */
    expiresIn: 28_800 as number | undefined,
    /** Answer the next device poll with `slow_down`. */
    slowDownOnce: false,
    installations: [] as FakeInstallation[],
    pulls: [] as FakePull[],
    issues: [] as FakeIssue[],
    /** What repositories allow when merging. */
    mergeSettings: {
      squashMergeAllowed: true,
      rebaseMergeAllowed: true,
      mergeCommitAllowed: false,
      autoMergeAllowed: true,
    },
    /** Pull requests merged, and how. */
    merges: [] as { number: number; method: string }[],
    /** Every request, as `METHOD /path`. */
    requests: [] as string[],
  }

  function issue(login: string) {
    const access = `ghu_fake${next++}`
    accepted.set(access, login)
    if (state.expiresIn === undefined) return { access_token: access, token_type: 'bearer' }
    const refresh = `ghr_fake${next++}`
    refreshTokens.set(refresh, login)
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: state.expiresIn,
      refresh_token: refresh,
      refresh_token_expires_in: 15_897_600,
    }
  }

  function handle(
    method: string,
    url: URL,
    params: URLSearchParams,
    authorization: string | null,
    /** The raw body, for GraphQL. */
    body = '',
  ): FakeResponse {
    state.requests.push(`${method} ${url.pathname}`)
    const user = accepted.get(authorization?.replace(/^Bearer /, '') ?? '')
    const route = `${method} ${url.pathname}`
    if (route === 'POST /login/device/code') {
      if (!params.get('client_id'))
        return { status: 200, body: { error: 'incorrect_client_credentials' } }
      const deviceCode = `device${next++}`
      const userCode = `ABCD-${String(next++).padStart(4, '0')}`
      devices.set(deviceCode, { userCode, state: 'pending' })
      return {
        status: 200,
        body: {
          device_code: deviceCode,
          user_code: userCode,
          verification_uri: `${base}/login/device`,
          expires_in: 900,
          interval: 1,
        },
      }
    }
    if (route === 'POST /login/oauth/access_token') {
      const grant = params.get('grant_type')
      if (grant === 'refresh_token') {
        const login = refreshTokens.get(params.get('refresh_token') ?? '')
        if (!login) return { status: 200, body: { error: 'bad_refresh_token' } }
        // Single use: the old refresh token stops working.
        refreshTokens.delete(params.get('refresh_token') ?? '')
        return { status: 200, body: issue(login) }
      }
      const device = devices.get(params.get('device_code') ?? '')
      if (!device) return { status: 200, body: { error: 'incorrect_device_code' } }
      if (state.slowDownOnce) {
        state.slowDownOnce = false
        return { status: 200, body: { error: 'slow_down', interval: 2 } }
      }
      if (device.state === 'denied') return { status: 200, body: { error: 'access_denied' } }
      if (device.state === 'pending')
        return { status: 200, body: { error: 'authorization_pending' } }
      devices.delete(params.get('device_code') ?? '')
      return { status: 200, body: issue(device.login ?? 'octocat') }
    }
    if (!user) return { status: 401, body: { message: 'Bad credentials' } }
    if (route === 'POST /graphql') return graphql(body)
    const merging = /^PUT \/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/merge$/.exec(route)
    if (merging) {
      const pull = state.pulls.find((p) => p.repo === merging[1] && p.number === Number(merging[2]))
      if (!pull) return { status: 404, body: { message: 'Not Found' } }
      const { merge_method: method, sha } = JSON.parse(body || '{}') as {
        merge_method?: string
        sha?: string
      }
      if (sha !== (pull.headSha ?? '0'.repeat(40))) {
        return {
          status: 409,
          body: { message: 'Head branch was modified. Review and try the merge again.' },
        }
      }
      if (pull.mergeable === 'CONFLICTING') {
        return { status: 405, body: { message: 'Pull Request has merge conflicts.' } }
      }
      state.merges.push({ number: pull.number, method: method ?? '' })
      pull.merged = true
      pull.state = 'closed'
      return { status: 200, body: { sha: 'f'.repeat(40), merged: true, message: 'Merged' } }
    }
    if (route === 'GET /user') return { status: 200, body: { login: user, id: 1 } }
    if (route === 'GET /user/installations') {
      return {
        status: 200,
        body: {
          total_count: state.installations.length,
          installations: state.installations.map((i) => ({
            id: i.id,
            account: { login: i.login },
            repository_selection: i.repos === 'all' ? 'all' : 'selected',
          })),
        },
      }
    }
    const pullRoute = /^GET \/repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+))?$/.exec(route)
    if (pullRoute) {
      const [, repo = '', number] = pullRoute
      const toApi = (pull: FakePull) => ({
        number: pull.number,
        html_url: `https://github.com/${pull.repo}/pull/${pull.number}`,
        title: pull.title,
        state: pull.state ?? 'open',
        draft: pull.draft ?? false,
        merged_at: pull.merged ? new Date().toISOString() : null,
        created_at: pull.createdAt ?? new Date().toISOString(),
        merge_commit_sha: pull.merged ? (pull.mergeCommit ?? null) : null,
        user: { login: 'mona' },
        head: { ref: pull.head, repo: { full_name: pull.headRepo ?? pull.repo } },
        base: { ref: pull.base ?? 'main', repo: { full_name: pull.repo } },
      })
      const inRepo = state.pulls.filter((pull) => pull.repo === repo)
      if (number) {
        const pull = inRepo.find((p) => p.number === Number(number))
        return pull
          ? { status: 200, body: toApi(pull) }
          : { status: 404, body: { message: 'Not Found' } }
      }
      const head = url.searchParams.get('head')?.split(':').slice(1).join(':')
      return {
        status: 200,
        body: inRepo.filter((pull) => !head || pull.head === head).map(toApi),
      }
    }
    const issueRoute = /^GET \/repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+))?$/.exec(route)
    if (issueRoute) {
      const [, repo = '', number] = issueRoute
      const toApi = (issue: FakeIssue) => ({
        number: issue.number,
        title: issue.title,
        html_url: `https://github.com/${issue.repo}/issues/${issue.number}`,
        state: 'open',
        body: issue.body ?? null,
        user: { login: 'mona' },
        assignees: [],
        labels: (issue.labels ?? []).map((name) => ({ name })),
        milestone: null,
      })
      const inRepo = state.issues.filter((issue) => issue.repo === repo)
      if (number) {
        const issue = inRepo.find((i) => i.number === Number(number))
        return issue
          ? { status: 200, body: toApi(issue) }
          : { status: 404, body: { message: 'Not Found' } }
      }
      return { status: 200, body: inRepo.map(toApi) }
    }
    const repos = /^GET \/user\/installations\/(\d+)\/repositories$/.exec(route)
    if (repos) {
      const installation = state.installations.find((i) => i.id === Number(repos[1]))
      const names = installation && installation.repos !== 'all' ? installation.repos : []
      return {
        status: 200,
        body: {
          total_count: names.length,
          repositories: names.map((full_name) => ({ full_name })),
        },
      }
    }
    return { status: 404, body: { message: 'Not Found' } }
  }

  /** The pull request status query (`pr-status.ts`): `pr0`, `pr1`… from `o0`/`n0`/`p0`… */
  /** A review thread by the id the GraphQL answer gives it. */
  function threadById(id: unknown) {
    for (const pull of state.pulls) {
      const index = (pull.threads ?? []).findIndex((_, t) => `PRRT_fake${pull.number}_${t}` === id)
      const thread = pull.threads?.[index]
      if (thread) return thread
    }
    return undefined
  }

  function graphql(body: string): FakeResponse {
    const { query = '', variables = {} } = JSON.parse(body || '{}') as {
      query?: string
      variables?: Record<string, unknown>
    }
    if (query.includes('squashMergeAllowed') && !('p0' in variables)) {
      return { status: 200, body: { data: { repository: state.mergeSettings } } }
    }
    const mutation = /^\s*mutation\b[^{]*\{\s*(\w+)/.exec(query)?.[1]
    if (mutation === 'enablePullRequestAutoMerge' || mutation === 'disablePullRequestAutoMerge') {
      const pull = state.pulls.find((p) => `PR_fake${p.number}` === variables.id)
      if (!pull) return { status: 200, body: { data: null, errors: [{ type: 'NOT_FOUND' }] } }
      pull.autoMerge = mutation === 'enablePullRequestAutoMerge'
      return { status: 200, body: { data: { [mutation]: { pullRequest: { id: variables.id } } } } }
    }
    if (mutation) {
      const thread = threadById(variables.thread)
      if (!thread) {
        return {
          status: 200,
          body: { data: null, errors: [{ type: 'NOT_FOUND', message: 'No such thread' }] },
        }
      }
      if (mutation === 'addPullRequestReviewThreadReply') {
        thread.comments = [...thread.comments, { author: 'you', body: String(variables.body) }]
        return { status: 200, body: { data: { [mutation]: { comment: { id: 'PRRC_new' } } } } }
      }
      if (mutation === 'resolveReviewThread' || mutation === 'unresolveReviewThread') {
        thread.resolved = mutation === 'resolveReviewThread'
        return {
          status: 200,
          body: { data: { [mutation]: { thread: { isResolved: thread.resolved } } } },
        }
      }
    }
    const data: Record<string, unknown> = {}
    for (let i = 0; `p${i}` in variables; i++) {
      const repo = `${variables[`o${i}`]}/${variables[`n${i}`]}`
      const pull = state.pulls.find((p) => p.repo === repo && p.number === variables[`p${i}`])
      data[`pr${i}`] = {
        pullRequest: pull && {
          id: `PR_fake${pull.number}`,
          number: pull.number,
          title: pull.title,
          state: pull.merged ? 'MERGED' : pull.state === 'closed' ? 'CLOSED' : 'OPEN',
          isDraft: pull.draft ?? false,
          url: `https://github.com/${pull.repo}/pull/${pull.number}`,
          headRefName: pull.head,
          baseRefName: pull.base ?? 'main',
          headRefOid: pull.headSha ?? '0'.repeat(40),
          mergeable: pull.mergeable ?? 'MERGEABLE',
          mergeStateStatus: pull.mergeable === 'CONFLICTING' ? 'DIRTY' : 'CLEAN',
          reviewDecision: pull.reviewDecision ?? null,
          autoMergeRequest: pull.autoMerge ? { enabledAt: '2030-01-01T00:00:00Z' } : null,
          mergeQueueEntry: null,
          reviewThreads: {
            nodes: (pull.threads ?? []).map((thread, t) => ({
              id: `PRRT_fake${pull.number}_${t}`,
              isResolved: thread.resolved ?? false,
              isOutdated: thread.outdated ?? false,
              path: thread.path,
              diffSide: 'RIGHT',
              startLine: null,
              line: thread.outdated ? null : thread.line,
              originalLine: thread.line,
              comments: {
                totalCount: thread.comments.length,
                nodes: thread.comments.map((comment, c) => ({
                  id: `PRRC_fake${pull.number}_${t}_${c}`,
                  author: { login: comment.author },
                  body: comment.body,
                  createdAt: '2030-01-01T00:00:00Z',
                  url: `https://github.com/${pull.repo}/pull/${pull.number}#discussion_r${t}${c}`,
                })),
              },
            })),
          },
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: pull.checks
                    ? {
                        state: pull.checks,
                        contexts: {
                          nodes: [
                            {
                              __typename: 'CheckRun',
                              name: 'test',
                              status: pull.checks === 'PENDING' ? 'IN_PROGRESS' : 'COMPLETED',
                              conclusion: pull.checks === 'PENDING' ? null : pull.checks,
                              detailsUrl: null,
                            },
                          ],
                        },
                      }
                    : null,
                },
              },
            ],
          },
        },
      }
    }
    return { status: 200, body: { data } }
  }

  return {
    base,
    state,
    /** The user enters `userCode` on GitHub and approves, as `login`. */
    approve(userCode: string, login = 'octocat') {
      for (const device of devices.values()) {
        if (device.userCode === userCode) Object.assign(device, { state: 'approved', login })
      }
    },
    deny(userCode: string) {
      for (const device of devices.values()) {
        if (device.userCode === userCode) device.state = 'denied'
      }
    },
    /** A token GitHub accepts, as a PAT or `gh` token would be. */
    addToken(token: string, login: string) {
      accepted.set(token, login)
    },
    /** Revokes every access token (the user removed the app, say), or one. */
    revoke(token?: string) {
      if (token) accepted.delete(token)
      else {
        accepted.clear()
        refreshTokens.clear()
      }
    },
    /** Expires the access tokens only; refresh tokens keep working. */
    expireAccessTokens() {
      accepted.clear()
    },
    handle,
    /** Serves requests in-process. */
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const raw = typeof init?.body === 'string' ? init.body : ''
      const params = new URLSearchParams(raw)
      const headers = new Headers(init?.headers)
      const { status, body } = handle(
        init?.method ?? 'GET',
        url,
        params,
        headers.get('authorization'),
        raw,
      )
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
  }
}
