import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createGitHubClient, GitHubApiError } from './client.ts'
import { type Exchange, loadFixture, replay } from './replay.ts'

/** A client replaying `exchanges`, signed in as `ghu_one` unless `signedIn` is false. */
function setup(exchanges: Exchange[], { signedIn = true } = {}) {
  const server = replay(exchanges)
  const auth = {
    token: signedIn ? 'ghu_one' : (undefined as string | undefined),
    /** The token a re-check after a 401 renews to, if any. */
    renewed: undefined as string | undefined,
  }
  const unauthorized = vi.fn(async () => {
    if (auth.renewed) auth.token = auth.renewed
  })
  const client = createGitHubClient({
    token: async () => auth.token,
    unauthorized,
    fetch: server.fetch,
  })
  return { client, server, auth, unauthorized }
}

/** The error a call failed with; fails the test if it succeeded. */
async function failure(call: Promise<unknown>): Promise<GitHubApiError> {
  const outcome = await call.then(
    () => undefined,
    (error: unknown) => error,
  )
  if (!(outcome instanceof GitHubApiError)) {
    throw new Error(`expected a GitHubApiError, got ${String(outcome)}`)
  }
  return outcome
}

const recorded = {
  pull: loadFixture('pull-etag').exchanges,
  branches: loadFixture('branches-pages').exchanges,
  mergeSettings: loadFixture('graphql-merge-settings').exchanges,
  notFound: loadFixture('graphql-not-found').exchanges,
  errors: loadFixture('errors').exchanges,
}
const [pull200] = recorded.pull as [Exchange]
const [missing404, search422, bad401] = recorded.errors as [Exchange, Exchange, Exchange]

/** A recorded GraphQL request's query and variables, so the test sends exactly those. */
function recordedQuery(exchanges: Exchange[]) {
  return exchanges[0]?.request.body as { query: string; variables: Record<string, unknown> }
}

const PULL_PATH = '/repos/octocat/Hello-World/pulls/1'
const Pull = z.object({
  number: z.number(),
  state: z.string(),
  head: z.object({ sha: z.string() }),
})

describe('REST', () => {
  it('revalidates with the ETag, and a 304 gives the earlier answer', async () => {
    const t = setup(recorded.pull)
    const first = await t.client.rest('GET', PULL_PATH, { schema: Pull })
    expect(first).toMatchObject({ status: 200, notModified: false, data: { number: 1 } })
    expect(t.server.sent[0]?.headers.get('authorization')).toBe('Bearer ghu_one')
    expect(t.server.sent[0]?.headers.get('x-github-api-version')).toBe('2022-11-28')

    // The replay checks the second request carries the recorded If-None-Match.
    const second = await t.client.rest('GET', PULL_PATH, { schema: Pull })
    expect(second).toEqual({ status: 304, notModified: true, data: first.data })
    expect(t.server.pending()).toEqual([])
    expect(t.client.rateLimits()).toEqual([
      expect.objectContaining({ resource: 'core', limit: 5000 }),
    ])
  })

  it('forgets ETags when the token changes', async () => {
    const t = setup([pull200, pull200])
    await t.client.rest('GET', PULL_PATH)
    t.auth.token = 'ghu_two'
    const again = await t.client.rest('GET', PULL_PATH)
    expect(again.notModified).toBe(false)
    expect(t.server.sent[1]?.headers.get('if-none-match')).toBeNull()
  })

  it('rejects an answer of the wrong shape', async () => {
    const t = setup([pull200])
    const error = await failure(
      t.client.rest('GET', PULL_PATH, { schema: z.object({ id: z.string() }) }),
    )
    expect(error.message).toContain('doesn’t understand')
  })

  it('reads every page of a list', async () => {
    const t = setup(recorded.branches)
    const branches = await t.client.restAll(
      '/repos/octocat/Hello-World/branches?per_page=2',
      z.object({ name: z.string() }),
    )
    const recordedCount = recorded.branches.reduce(
      (sum, e) => sum + (e.response.body as unknown[]).length,
      0,
    )
    expect(branches).toHaveLength(recordedCount)
    expect(t.server.pending()).toEqual([])
  })

  it('won’t follow a next link off the API, so the token stays with GitHub', async () => {
    const t = setup([
      {
        request: { method: 'GET', path: '/repos/o/r/branches?per_page=100' },
        response: {
          status: 200,
          headers: { link: '<https://evil.example/steal?page=2>; rel="next"' },
          body: [],
        },
      },
    ])
    expect((await failure(t.client.restAll('/repos/o/r/branches'))).message).toContain(
      'evil.example',
    )
  })

  it('keeps GitHub’s status and details', async () => {
    const t = setup([missing404, search422])
    const notFound = await failure(
      t.client.rest('GET', '/repos/octocat/this-repository-does-not-exist'),
    )
    expect(notFound).toMatchObject({ status: 404, code: 'github_unavailable' })
    expect(notFound.message).toBe('GitHub answered 404: Not Found.')

    const invalid = await failure(t.client.rest('GET', '/search/issues?q='))
    expect(invalid.status).toBe(422)
    expect(invalid.errors).toEqual([expect.objectContaining({ field: 'q', code: 'missing' })])
  })
})

describe('sign-in trouble', () => {
  it('renews the token after a 401 and tries once more', async () => {
    const t = setup([{ ...bad401, request: pull200.request }, pull200])
    t.auth.renewed = 'ghu_renewed'
    const answer = await t.client.rest('GET', PULL_PATH)
    expect(answer.status).toBe(200)
    expect(t.unauthorized).toHaveBeenCalledOnce()
    expect(t.server.sent[1]?.headers.get('authorization')).toBe('Bearer ghu_renewed')
  })

  it('says to reconnect when the token is really gone', async () => {
    const t = setup([bad401])
    const error = await failure(t.client.rest('GET', '/user'))
    expect(error.status).toBe(401)
    expect(error.message).toContain('Reconnect')
    expect(t.unauthorized).toHaveBeenCalledOnce()
  })

  it('says when it’s signed out or offline, without an answer from GitHub', async () => {
    const signedOut = await failure(setup([], { signedIn: false }).client.rest('GET', '/user'))
    expect(signedOut.status).toBe(0)
    expect(signedOut.message).toContain('Sign in')

    const offline = createGitHubClient({
      token: async () => 'ghu_one',
      unauthorized: async () => undefined,
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    })
    const error = await failure(offline.rest('GET', '/user'))
    expect(error.status).toBe(0)
    expect(error.message).toContain('Couldn’t reach GitHub')
  })

  it('explains a rate limit', async () => {
    const t = setup([
      {
        request: { method: 'GET', path: '/user' },
        response: {
          status: 403,
          headers: {
            'x-ratelimit-limit': '5000',
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '1795957397',
            'x-ratelimit-resource': 'core',
          },
          body: { message: 'API rate limit exceeded' },
        },
      },
    ])
    const error = await failure(t.client.rest('GET', '/user'))
    expect(error.status).toBe(403)
    expect(error.message).toContain('rate limit')
    expect(t.client.rateLimits()).toEqual([expect.objectContaining({ remaining: 0 })])
  })
})

describe('GraphQL', () => {
  const MergeSettings = z.object({
    repository: z.object({
      squashMergeAllowed: z.boolean(),
      rebaseMergeAllowed: z.boolean(),
      mergeCommitAllowed: z.boolean(),
      autoMergeAllowed: z.boolean(),
      pullRequest: z
        .object({
          id: z.string(),
          state: z.string(),
          headRefOid: z.string(),
          mergeable: z.string(),
        })
        .nullable(),
    }),
  })

  it('returns the data, checked', async () => {
    const t = setup(recorded.mergeSettings)
    const { query, variables } = recordedQuery(recorded.mergeSettings)
    const data = await t.client.graphql(query, variables, MergeSettings)
    expect(data.repository.pullRequest?.headRefOid).toMatch(/^[0-9a-f]{40}$/)
    expect(t.client.rateLimits()).toEqual([expect.objectContaining({ resource: 'graphql' })])
  })

  it('turns errors in a 200 answer into an error with their type and the partial data', async () => {
    const t = setup(recorded.notFound)
    const { query, variables } = recordedQuery(recorded.notFound)
    const error = await failure(t.client.graphql(query, variables))
    expect(error).toMatchObject({
      status: 200,
      type: 'NOT_FOUND',
      data: { repository: { pullRequest: null } },
    })
    expect(error.message).toContain('Could not resolve to a PullRequest')
  })
})
