import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRANCH_PREFIX_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createGitHubClient } from '../github/client.ts'
import { fromBranch, fromIssue, fromPullRequest } from '../github/create-from.ts'
import { type Exchange, replay } from '../github/replay.ts'
import {
  createWorkspace,
  OFFLINE_WARNING,
  type StartFrom,
  uniqueBranch,
  type WorkspacePaths,
} from './create.ts'

const dir = fixtureDir()
let db: Database
let paths: WorkspacePaths

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})
beforeEach(async () => {
  await db.write('setSetting', { key: BRANCH_PREFIX_SETTING, value: '' })
})

let fixture = 0
/**
 * A clone of a bare remote, with gitignored files: `upstream` (where new commits come from) →
 * `remote.git` (bare) → `repo` (the user's checkout, added to the app).
 */
async function project() {
  const base = dir.path(`project-${++fixture}`)
  const upstream = initRepo(join(base, 'upstream'))
  writeFileSync(join(upstream, '.gitignore'), '.env*\nnode_modules/\nsecrets/\n')
  runGit(upstream, 'add', '.')
  runGit(upstream, 'commit', '--quiet', '-m', 'Ignore files')
  runGit(base, 'clone', '--quiet', '--bare', upstream, 'remote.git')
  runGit(upstream, 'remote', 'add', 'origin', join(base, 'remote.git'))
  runGit(base, 'clone', '--quiet', join(base, 'remote.git'), 'repo')
  const repoPath = join(base, 'repo')
  const files: Record<string, string> = {
    '.env': 'TOKEN=1\n',
    '.env.local': 'LOCAL=1\n',
    'config/.env.test': 'TEST=1\n',
    'node_modules/dep/index.js': 'ignored, not copied\n',
    'secrets/key.pem': 'key\n',
    'notes.txt': 'untracked, not ignored\n',
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repoPath, path, '..'), { recursive: true })
    writeFileSync(join(repoPath, path), content)
  }
  const { repo } = await db.write('addRepo', await inspectRepository(repoPath))
  /** Pushes a new commit to the remote's main from upstream, so only a fetch can see it. */
  const pushUpstream = (message: string) => {
    runGit(upstream, 'commit', '--quiet', '--allow-empty', '-m', message)
    runGit(upstream, 'push', '--quiet', 'origin', 'main')
    return runGit(upstream, 'rev-parse', 'HEAD')
  }
  return { base, repoPath, repo, pushUpstream }
}

/** A fixed environment, so tests don't depend on the login shell. */
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })

/** Always takes the first candidate in the shuffled order. */
const firstCandidate = () => 0.999

async function create(
  repoId: string,
  options: { targetBranch?: string; start?: StartFrom; changeId?: string } = {},
) {
  const { workspace, initialized } = await createWorkspace(
    db,
    paths,
    { repoId, ...options },
    { random: firstCandidate, shellEnv },
  )
  expect(workspace.state).toBe('initializing')
  return { created: workspace, done: await initialized }
}

// Real git fetches and worktrees: slow when the machine is busy.
describe('creating a workspace', { timeout: 20_000 }, () => {
  it('runs every step against a fetched remote branch', async () => {
    const { repoPath, repo, pushUpstream } = await project()
    const fetchedHead = pushUpstream('Only on the remote until fetched')

    const { created, done } = await create(repo.id)
    const path = done.directoryPath
    expect(done).toMatchObject({ state: 'ready', error: null, warnings: [], targetBranch: 'main' })
    expect(path).toBe(join(paths.workspacesDir, 'repo', created.name))

    // The worktree is on a new placeholder branch from the fetched origin/main, not tracking it.
    expect(runGit(path, 'branch', '--show-current')).toBe(created.name)
    expect(runGit(path, 'rev-parse', 'HEAD')).toBe(fetchedHead)
    expect(() => runGit(path, 'rev-parse', '--abbrev-ref', '@{upstream}')).toThrow()
    expect(runGit(repoPath, 'worktree', 'list', '--porcelain')).toContain(`worktree ${path}`)

    // push.autoSetupRemote is set for this worktree only.
    expect(runGit(path, 'config', '--get', 'push.autoSetupRemote')).toBe('true')
    expect(() => runGit(repoPath, 'config', '--get', 'push.autoSetupRemote')).toThrow()

    // Gitignored `.env*` files are copied; other ignored or untracked files aren't.
    expect(readFileSync(join(path, '.env'), 'utf8')).toBe('TOKEN=1\n')
    expect(existsSync(join(path, '.env.local'))).toBe(true)
    expect(existsSync(join(path, 'config/.env.test'))).toBe(true)
    expect(existsSync(join(path, 'node_modules'))).toBe(false)
    expect(existsSync(join(path, 'secrets'))).toBe(false)
    expect(existsSync(join(path, 'notes.txt'))).toBe(false)

    // `.context/` exists and git ignores it.
    expect(existsSync(join(path, '.context'))).toBe(true)
    expect(runGit(path, 'status', '--porcelain')).toBe('')

    expect(done.trackedFileCount).toBe(2) // README.md, .gitignore
    const log = readFileSync(done.initLogPath ?? '', 'utf8')
    expect(log).toContain('fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main')
    expect(log).toContain('Copied 3 file(s) using default')
  })

  it('falls back to the cached remote branch when offline, with a warning', async () => {
    const { base, repo, pushUpstream } = await project()
    const cachedHead = runGit(join(base, 'repo'), 'rev-parse', 'origin/main')
    pushUpstream('Never fetched')
    renameSync(join(base, 'remote.git'), join(base, 'unreachable.git'))

    const { done } = await create(repo.id)
    expect(done).toMatchObject({ state: 'ready', warnings: [OFFLINE_WARNING] })
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(cachedHead)
  })

  it('picks names and branches that are free, with the branch prefix', async () => {
    const { repoPath, repo } = await project()
    await db.write('setSetting', { key: BRANCH_PREFIX_SETTING, value: 'alex/' })
    const first = await create(repo.id)
    expect(first.done.branch).toBe(`alex/${first.created.name}`)
    expect(runGit(first.done.directoryPath, 'branch', '--show-current')).toBe(
      `alex/${first.created.name}`,
    )

    // The same first choice is now used by a workspace; and a branch blocks the next one.
    const { workspace: probe } = await createWorkspace(
      db,
      paths,
      { repoId: repo.id },
      { random: firstCandidate, shellEnv },
    )
    runGit(repoPath, 'branch', `alex/${probe.name}-blocked`)
    const second = await create(repo.id)
    expect(new Set([first.created.name, probe.name, second.created.name]).size).toBe(3)
  })

  it('joins a change on its branch, or the next free name where the repository has it', async () => {
    const api = await project()
    const web = await project()
    const first = await create(api.repo.id)
    await db.write('updateChange', { id: first.done.changeId, branch: 'feat/billing' })
    runGit(web.repoPath, 'branch', 'feat/billing')
    const joined = await create(web.repo.id, { changeId: first.done.changeId })
    expect(joined.done).toMatchObject({ changeId: first.done.changeId, state: 'ready' })
    expect(joined.done.branch).toBe('feat/billing-2')
    expect(runGit(joined.done.directoryPath, 'branch', '--show-current')).toBe('feat/billing-2')
    const again = await create(api.repo.id, { changeId: first.done.changeId })
    expect(again.done.branch).toBe('feat/billing')
    await expect(create(api.repo.id, { changeId: 'missing' })).rejects.toThrow(
      'That change no longer exists.',
    )
  })

  it('copies what .worktreeinclude lists instead of .env*', async () => {
    const { repoPath, repo } = await project()
    writeFileSync(join(repoPath, '.worktreeinclude'), 'secrets/\n')
    const { done } = await create(repo.id)
    expect(existsSync(join(done.directoryPath, 'secrets/key.pem'))).toBe(true)
    expect(existsSync(join(done.directoryPath, '.env'))).toBe(false)
  })

  it('copies the repository’s "Files to copy" globs when there is no .worktreeinclude', async () => {
    const { repo } = await project()
    await db.write('updateRepo', { id: repo.id, fileIncludeGlobs: ['node_modules/dep/*.js'] })
    const { done } = await create(repo.id)
    expect(existsSync(join(done.directoryPath, 'node_modules/dep/index.js'))).toBe(true)
    expect(existsSync(join(done.directoryPath, '.env'))).toBe(false)
  })

  it('gives a repository without commits or a remote a first commit', async () => {
    const path = dir.path('fresh')
    mkdirSync(path)
    runGit(path, 'init', '--quiet', '--initial-branch', 'main')
    runGit(path, 'config', 'user.name', 'Test')
    runGit(path, 'config', 'user.email', 'test@example.invalid')
    const { repo } = await db.write('addRepo', await inspectRepository(path))
    const { done } = await create(repo.id)
    expect(done.state).toBe('ready')
    expect(runGit(path, 'log', '--format=%s')).toBe('Initial commit')
  })

  it('fails with a reason, keeping the log, when the target branch doesn’t exist', async () => {
    const path = initRepo(dir.path('local-only'))
    const { repo } = await db.write('addRepo', await inspectRepository(path))
    const { done } = await create(repo.id, { targetBranch: 'nope' })
    expect(done).toMatchObject({ state: 'failed', error: 'The branch “nope” doesn’t exist.' })
    expect(readFileSync(done.initLogPath ?? '', 'utf8')).toContain('failed: The branch “nope”')
  })

  it('explains a branch name that clashes with the prefix', async () => {
    const { repoPath, repo } = await project()
    runGit(repoPath, 'branch', 'team')
    await db.write('setSetting', { key: BRANCH_PREFIX_SETTING, value: 'team/' })
    const { done } = await create(repo.id)
    expect(done.state).toBe('failed')
    expect(done.error).toContain('Change the branch prefix in settings')
  })
})

/** GitHub answering with these exchanges. */
function github(exchanges: Exchange[]) {
  return createGitHubClient({
    token: async () => 'ghu_test',
    unauthorized: async () => undefined,
    fetch: replay(exchanges).fetch,
  })
}

/** GitHub's answer for pull request `number` of acme/widgets. */
function apiPull(
  number: number,
  { head, headRepo = 'acme/widgets', merged }: { head: string; headRepo?: string; merged?: string },
): Exchange {
  return {
    request: { method: 'GET', path: `/repos/acme/widgets/pulls/${number}` },
    response: {
      status: 200,
      body: {
        number,
        title: `Pull request ${number}`,
        html_url: `https://github.com/acme/widgets/pull/${number}`,
        state: merged ? 'closed' : 'open',
        merged_at: merged ? '2030-01-01T00:00:00Z' : null,
        merge_commit_sha: merged ?? null,
        user: { login: 'mona' },
        head: { ref: head, repo: { full_name: headRepo } },
        base: { ref: 'main', repo: { full_name: 'acme/widgets' } },
      },
    },
  }
}

describe('creating from a branch, a pull request or an issue', { timeout: 30_000 }, () => {
  it('names branches that are taken -2, -3…', () => {
    expect(uniqueBranch('fix', new Set(['main']))).toBe('fix')
    expect(uniqueBranch('fix', new Set(['fix', 'fix-2']))).toBe('fix-3')
  })

  /** A project whose remote has a branch `feature` with a commit of its own. */
  async function withFeature() {
    const p = await project()
    const upstream = join(p.base, 'upstream')
    runGit(upstream, 'checkout', '--quiet', '-b', 'feature')
    runGit(upstream, 'commit', '--quiet', '--allow-empty', '-m', 'Feature work')
    runGit(upstream, 'push', '--quiet', 'origin', 'feature')
    const feature = runGit(upstream, 'rev-parse', 'HEAD')
    runGit(upstream, 'checkout', '--quiet', 'main')
    return { ...p, upstream, feature }
  }

  it('checks out a remote branch as it is, tracking it', async () => {
    const p = await withFeature()
    const { done } = await create(p.repo.id, fromBranch('origin', 'feature'))
    expect(done.state).toBe('ready')
    expect(done.branch).toBe('feature')
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(p.feature)
    expect(runGit(done.directoryPath, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
      'origin/feature',
    )
    // A second workspace can't have it too.
    const again = await create(p.repo.id, fromBranch('origin', 'feature'))
    expect(again.done.state).toBe('failed')
    expect(again.done.error).toContain('already checked out')
  })

  it('a pull request from the repository: its branch, targeting its base', async () => {
    const p = await withFeature()
    const started = await fromPullRequest(
      github([apiPull(3, { head: 'feature' })]),
      'acme/widgets',
      'origin',
      3,
    )
    expect(started).toMatchObject({
      targetBranch: 'main',
      pullRequestUrl: 'https://github.com/acme/widgets/pull/3',
    })
    const { done } = await create(p.repo.id, started)
    expect(done).toMatchObject({ state: 'ready', branch: 'feature', targetBranch: 'main' })
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(p.feature)
  })

  it('a fork’s pull request: a branch from refs/pull/<n>/head, the temporary ref gone', async () => {
    const p = await withFeature()
    // GitHub keeps a fork's commits under refs/pull/<n>/head in the base repository.
    runGit(join(p.base, 'remote.git'), 'update-ref', 'refs/pull/9/head', p.feature)
    runGit(join(p.base, 'remote.git'), 'update-ref', '-d', 'refs/heads/feature')
    const started = await fromPullRequest(
      github([apiPull(9, { head: 'main', headRepo: 'someone/widgets' })]),
      'acme/widgets',
      'origin',
      9,
    )
    const { done } = await create(p.repo.id, started)
    expect(done.state).toBe('ready')
    // `main` is taken here, so the fork's branch gets a name of its own.
    expect(done.branch).toBe('main-2')
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(p.feature)
    expect(runGit(p.repoPath, 'for-each-ref', 'refs/batonstand')).toBe('')
  })

  it('a merged pull request: a branch at the merge commit', async () => {
    const p = await withFeature()
    const merge = p.pushUpstream('Merge feature')
    const started = await fromPullRequest(
      github([apiPull(4, { head: 'feature', merged: merge })]),
      'acme/widgets',
      'origin',
      4,
    )
    const { done } = await create(p.repo.id, started)
    expect(done.state).toBe('ready')
    // Named after its head branch, which this clone hasn't fetched.
    expect(done.branch).toBe('feature')
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(merge)
  })

  it('an issue: a new branch issue-<n> off the target, and the issue as Markdown', async () => {
    const p = await project()
    const started = await fromIssue(
      github([
        {
          request: { method: 'GET', path: '/repos/acme/widgets/issues/5' },
          response: {
            status: 200,
            body: {
              number: 5,
              title: 'Widgets are too small',
              html_url: 'https://github.com/acme/widgets/issues/5',
              state: 'open',
              body: 'Make them bigger.',
              user: { login: 'mona' },
              assignees: [{ login: 'hubot' }],
              labels: [{ name: 'bug' }],
              milestone: null,
            },
          },
        },
      ]),
      'acme/widgets',
      5,
      'me/',
    )
    expect(started.issueFile).toEqual({
      name: '[GITHUB]-5.md',
      content:
        '# #5: Widgets are too small\n\n**URL:** https://github.com/acme/widgets/issues/5\n**Status:** Open\n**Assignee:** hubot\n**Labels:** bug\n**Milestone:** none\n\nMake them bigger.\n',
    })
    const { done } = await create(p.repo.id, started)
    expect(done).toMatchObject({ state: 'ready', branch: 'me/issue-5' })
    expect(runGit(done.directoryPath, 'rev-parse', 'HEAD')).toBe(
      runGit(p.repoPath, 'rev-parse', 'origin/main'),
    )
  })
})
