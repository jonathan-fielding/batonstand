#!/usr/bin/env node
/**
 * Records real GitHub API responses for the GitHub client's tests (src/github/fixtures).
 *
 * Only public, read-only requests (octocat/Hello-World, and one pull request's status in cli/cli),
 * so the recordings hold nothing of the user's; review comments' authors and text are replaced. The token (from `gh auth token`, or GH_TOKEN) is sent to GitHub but never written:
 * requests are saved without headers except If-None-Match, and responses keep only the headers
 * the client reads.
 *
 *   node packages/backend/scripts/record-github-fixtures.mjs
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const API = 'https://api.github.com'
const OUT = join(import.meta.dirname, '../src/github/fixtures')
const KEEP_HEADERS = [
  'content-type',
  'etag',
  'link',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-resource',
  'x-ratelimit-used',
]

const token =
  process.env.GH_TOKEN ??
  execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8' }).trim()

async function exchange(method, path, { body, ifNoneMatch, auth = token } = {}) {
  const url = path.startsWith('http') ? path : `${API}${path}`
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${auth}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Batonstand',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const headers = {}
  for (const name of KEEP_HEADERS) {
    const value = response.headers.get(name)
    if (value !== null) headers[name] = value
  }
  const text = await response.text()
  return {
    request: {
      method,
      path: url.slice(API.length),
      ...(ifNoneMatch ? { headers: { 'if-none-match': ifNoneMatch } } : {}),
      ...(body ? { body } : {}),
    },
    response: { status: response.status, headers, body: text ? JSON.parse(text) : null },
  }
}

function save(name, description, exchanges) {
  const file = join(OUT, `${name}.json`)
  const fixture = { description, recorded: new Date().toISOString().slice(0, 10), exchanges }
  writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`)
  console.log(`${file}: ${exchanges.map((e) => e.response.status).join(', ')}`)
}

const MERGE_SETTINGS = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    squashMergeAllowed
    rebaseMergeAllowed
    mergeCommitAllowed
    autoMergeAllowed
    pullRequest(number: $number) {
      id
      state
      headRefOid
      mergeable
    }
  }
}`

// A pull request, then the same request with its ETag: 304.
const first = await exchange('GET', '/repos/octocat/Hello-World/pulls/1')
const again = await exchange('GET', '/repos/octocat/Hello-World/pulls/1', {
  ifNoneMatch: first.response.headers.etag,
})
save('pull-etag', 'A pull request, then the same request with its ETag', [first, again])

// Two pages of branches, following the Link header.
const page1 = await exchange('GET', '/repos/octocat/Hello-World/branches?per_page=2')
const next = /<([^>]+)>;\s*rel="next"/.exec(page1.response.headers.link ?? '')?.[1]
if (!next) throw new Error('expected a second page of branches')
const page2 = await exchange('GET', next)
save('branches-pages', 'Two pages of branches, following Link: rel="next"', [page1, page2])

save('graphql-merge-settings', 'Merge settings and a pull request over GraphQL', [
  await exchange('POST', '/graphql', {
    body: {
      query: MERGE_SETTINGS,
      variables: { owner: 'octocat', name: 'Hello-World', number: 1 },
    },
  }),
])

save('graphql-not-found', 'GraphQL answers 200 with errors for a missing pull request', [
  await exchange('POST', '/graphql', {
    body: {
      query: MERGE_SETTINGS,
      variables: { owner: 'octocat', name: 'Hello-World', number: 999_999_999 },
    },
  }),
])

// A pull request's status with its review threads, from an open pull request of a
// busy public repository, so it has checks and, if one can be found, review comments. The query
// is the app's own. Review comments are written by people: their logins and text are replaced.
const { statusQuery } = await import('../src/github/pr-status.ts')
const open = await exchange('GET', '/repos/cli/cli/pulls?state=open&per_page=30')
const numbers = (open.response.body ?? []).map((pull) => pull.number)
if (numbers.length === 0) throw new Error('expected open pull requests in cli/cli')
const survey = await exchange('POST', '/graphql', {
  body: statusQuery(numbers.map((number) => ({ githubRepo: 'cli/cli', number }))),
})
const threadsOf = (i) =>
  survey.response.body?.data?.[`pr${i}`]?.pullRequest?.reviewThreads.nodes ?? []
const chosen = numbers.findIndex((_, i) => threadsOf(i).length > 0)
const number = numbers[Math.max(chosen, 0)]
const status = await exchange('POST', '/graphql', {
  body: statusQuery([{ githubRepo: 'cli/cli', number }]),
})
let people = 0
const logins = new Map()
for (const thread of status.response.body?.data?.pr0?.pullRequest?.reviewThreads.nodes ?? []) {
  for (const [i, comment] of thread.comments.nodes.entries()) {
    if (comment.author) {
      const login = logins.get(comment.author.login) ?? `reviewer-${++people}`
      logins.set(comment.author.login, login)
      comment.author.login = login
    }
    comment.body = i === 0 ? `A review comment on ${thread.path}.` : 'A reply.'
  }
}
save(
  'graphql-pr-status',
  'Status of an open pull request in cli/cli, with checks and review threads',
  [status],
)

save('errors', 'A missing repository (404), a bad search (422) and a bad token (401)', [
  await exchange('GET', '/repos/octocat/this-repository-does-not-exist'),
  await exchange('GET', '/search/issues?q='),
  await exchange('GET', '/user', { auth: 'ghp_not_a_real_token' }),
])
