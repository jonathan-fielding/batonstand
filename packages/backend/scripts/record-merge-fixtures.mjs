#!/usr/bin/env node
/**
 * Records real merge responses for the merge tests, by running the app's own merge
 * module against a scratch repository you own, which it changes: it makes two branches and pull
 * requests that conflict, merges one, closes the other and deletes both branches.
 *
 *   node packages/backend/scripts/record-merge-fixtures.mjs <owner>/<scratch-repo>
 *
 * Commits it makes carry the account's noreply address, and it merges by rebasing, so they
 * keep it: a squash merge through the API would carry the account's default email instead.
 *
 * The repository needs a `widgets.sh` on its default branch with a line `echo "spring"`. The
 * recordings name it `acme/widgets` and its owner `acme`, and keep no headers but the ones the
 * client reads; the token (from `gh auth token`, or GH_TOKEN) is never written.
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const repo = process.argv[2]
if (!repo?.includes('/')) throw new Error('usage: record-merge-fixtures.mjs <owner>/<scratch-repo>')
const [owner, name] = repo.split('/')
const API = 'https://api.github.com'
const OUT = join(import.meta.dirname, '../src/github/fixtures')
const KEEP_HEADERS = ['content-type', 'x-ratelimit-limit', 'x-ratelimit-remaining']
const token =
  process.env.GH_TOKEN ??
  execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8' }).trim()

const { createGitHubClient } = await import('../src/github/client.ts')
const merge = await import('../src/github/merge.ts')

/** The repository's and its owner's names, made anonymous. */
function scrub(value) {
  if (typeof value === 'string') {
    return value
      .replaceAll(repo, 'acme/widgets')
      .replaceAll(owner, 'acme')
      .replaceAll(name, 'widgets')
  }
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]))
  }
  return value
}

let recording = []
const recordingFetch = async (input, init) => {
  const response = await fetch(input, init)
  const text = await response.clone().text()
  const headers = {}
  for (const header of KEEP_HEADERS) {
    const value = response.headers.get(header)
    if (value !== null) headers[header] = value
  }
  recording.push(
    scrub({
      request: {
        method: init?.method ?? 'GET',
        path: String(input).slice(API.length),
        ...(init?.body ? { body: JSON.parse(init.body) } : {}),
      },
      response: { status: response.status, headers, body: text ? JSON.parse(text) : null },
    }),
  )
  return response
}
const api = createGitHubClient({
  token: async () => token,
  unauthorized: async () => undefined,
  fetch: recordingFetch,
})

async function record(fixture, description, run) {
  recording = []
  let outcome
  try {
    outcome = { result: await run() }
  } catch (error) {
    outcome = { error: error.message }
  }
  const file = join(OUT, `${fixture}.json`)
  const content = {
    description,
    recorded: new Date().toISOString().slice(0, 10),
    exchanges: recording,
  }
  writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`)
  console.log(`${fixture}: ${recording.map((e) => e.response.status).join(', ')}`, scrub(outcome))
  return outcome
}

/** Setting up and tidying, not recorded. */
async function github(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Batonstand',
    },
    body: body && JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`)
  return text ? JSON.parse(text) : null
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what, check) {
  for (let i = 0; i < 40; i++) {
    const value = await check()
    if (value) return value
    await wait(3000)
  }
  throw new Error(`gave up waiting for ${what}`)
}

const me = await github('GET', '/user')
const identity = { name: me.login, email: `${me.id}+${me.login}@users.noreply.github.com` }
const stamp = Date.now().toString(36)
const { default_branch: base } = await github('GET', `/repos/${repo}`)
const baseSha = (await github('GET', `/repos/${repo}/git/ref/heads/${base}`)).object.sha
const file = await github('GET', `/repos/${repo}/contents/widgets.sh?ref=${base}`)
const original = Buffer.from(file.content, 'base64').toString()
if (!original.includes('echo "spring"')) throw new Error('widgets.sh needs a line echo "spring"')

/** A branch off the base where widgets.sh's spring line reads `line`, and its pull request. */
async function pullWith(branch, line, title) {
  await github('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: baseSha })
  await github('PUT', `/repos/${repo}/contents/widgets.sh`, {
    message: title,
    content: Buffer.from(original.replace('echo "spring"', line)).toString('base64'),
    sha: file.sha,
    branch,
    author: identity,
    committer: identity,
  })
  const pull = await github('POST', `/repos/${repo}/pulls`, { title, head: branch, base })
  const ready = await until(`#${pull.number}'s mergeability`, async () => {
    const now = await github('GET', `/repos/${repo}/pulls/${pull.number}`)
    return now.mergeable !== null && now
  })
  return { githubRepo: repo, number: pull.number, nodeId: pull.node_id, head: ready.head.sha }
}

const first = await pullWith(`merge-fixture-a-${stamp}`, 'echo "Spring"', 'Capitalise Spring')
const second = await pullWith(`merge-fixture-b-${stamp}`, 'echo "coil"', 'Spring is a coil')

await record('merge-settings', 'The merge methods a repository allows', () =>
  merge.mergeSettings(api, repo),
)
await record('merge-409', 'Merging at a commit that isn’t the head: 409', () =>
  merge.mergePullRequest(api, first, 'rebase', baseSha),
)
await record('approve-422', 'Approving one’s own pull request: 422', () =>
  merge.approve(api, first, first.head),
)
await record('merge-200', 'A rebase merge at the head: 200', () =>
  merge.mergePullRequest(api, first, 'rebase', first.head),
)
await until(`#${second.number} to conflict`, async () => {
  const now = await github('GET', `/repos/${repo}/pulls/${second.number}`)
  return now.mergeable === false
})
await record('merge-405', 'Merging a pull request with conflicts: 405', () =>
  merge.mergePullRequest(api, second, 'rebase', second.head),
)
const settings = await merge.mergeSettings(api, repo)
if (!settings.autoMergeAllowed) {
  await record('automerge-not-allowed', 'Auto-merge where the repository doesn’t allow it', () =>
    merge.enableAutoMerge(api, second, 'squash', second.head),
  )
}

await github('PATCH', `/repos/${repo}/pulls/${second.number}`, { state: 'closed' })
for (const branch of [`merge-fixture-a-${stamp}`, `merge-fixture-b-${stamp}`]) {
  await github('DELETE', `/repos/${repo}/git/refs/heads/${branch}`).catch(() => undefined)
}
