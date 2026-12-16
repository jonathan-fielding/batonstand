import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ARCHIVE_ON_MERGE_SETTING,
  type Notice,
  type PullRequest,
  repoPrompt,
  type SessionEvent,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { createProject } from '../workspaces/projects.ts'
import { createArchiveOnMerge } from './archive-on-merge.ts'
import { createGitHubClient } from './client.ts'
import {
  agentActionPrompt,
  commitAndPushPrompt,
  createPullRequestPrompt,
  reviewPrompt,
} from './prompts.ts'
import {
  createPullRequestService,
  openedPullRequests,
  parsePullRequestUrl,
} from './pull-requests.ts'
import { type Exchange, loadFixture, replay } from './replay.ts'

const dir = fixtureDir()
let db: Database
let paths: WorkspacePaths
const shellEnv = async () => ({ ...(process.env as Record<string, string>) })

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

/** GitHub's answer for a pull request, as much of it as the app reads. */
function pull(
  number: number,
  {
    state = 'open',
    merged = false,
    draft = false,
    created = '2030-01-01T00:00:00Z',
    head = 'mona/add-widgets',
  } = {},
) {
  return {
    number,
    html_url: `https://github.com/acme/widgets/pull/${number}`,
    title: `Pull request ${number}`,
    state,
    draft,
    merged_at: merged ? '2030-01-02T00:00:00Z' : null,
    created_at: created,
    head: { ref: head },
    base: { ref: 'main' },
  }
}

/** A recorded pull request status answer, made to be `number` in acme/widgets. */
const [recordedStatus] = loadFixture('graphql-pr-status').exchanges as [Exchange]
const recordedPull = (
  recordedStatus.response.body as { data: { pr0: { pullRequest: Record<string, unknown> } } }
).data.pr0.pullRequest
function statusAnswer(
  pulls: { number: number; state?: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft?: boolean }[],
): Exchange {
  const data = Object.fromEntries(
    pulls.map(({ number, state = 'OPEN', isDraft = false }, i) => [
      `pr${i}`,
      {
        pullRequest: {
          ...recordedPull,
          number,
          state,
          isDraft,
          title: `Pull request ${number}`,
          url: `https://github.com/acme/widgets/pull/${number}`,
          headRefName: 'mona/add-widgets',
          baseRefName: 'main',
        },
      },
    ]),
  )
  return {
    request: { method: 'POST', path: '/graphql' },
    response: { status: 200, body: { data } },
  }
}

const get = (path: string, body: unknown, status = 200): Exchange => ({
  request: { method: 'GET', path },
  response: { status, body },
})
const BRANCH_QUERY =
  '/repos/acme/widgets/pulls?head=acme%3Amona%2Fadd-widgets&state=all&per_page=20'

let count = 0
/** A ready workspace on branch `mona/add-widgets`, and the service replaying `exchanges`. */
async function setup(exchanges: Exchange[], onMerged?: (pullRequest: PullRequest) => void) {
  const root = initRepo(dir.path(`repo-${++count}`))
  const { repo } = await db.write('addRepo', await inspectRepository(root))
  const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
  const ready = await created.initialized
  const workspace = await db.write('updateWorkspace', { id: ready.id, branch: 'mona/add-widgets' })
  if (!workspace) throw new Error('no workspace')
  const server = replay(exchanges)
  const api = createGitHubClient({
    token: async () => 'ghu_test',
    unauthorized: async () => undefined,
    fetch: server.fetch,
  })
  const changed = { count: 0 }
  const service = createPullRequestService({
    db,
    api,
    repoOf: async () => 'acme/widgets',
    log: () => {},
    onMerged,
    onLinksChanged: () => changed.count++,
  })
  const seen: PullRequest[][] = []
  service.watch(workspace.id, (list) => seen.push(list))
  return { workspace, service, server, seen, changed }
}

describe('pull requests of a project’s workspace', () => {
  it('finds one from the branch in each repository, and the agent’s own', async () => {
    const roots = ['widgets', 'gadgets'].map((name) => initRepo(dir.path('project', name)))
    const ids: string[] = []
    for (const root of roots) {
      ids.push((await db.write('addRepo', await inspectRepository(root))).repo.id)
    }
    const project = await createProject(db, 'both', ids)
    const created = await createWorkspace(db, paths, { repoId: project.id }, { shellEnv })
    const { id } = await created.initialized
    const branch = 'mona/add-widgets'
    await db.write('updateWorkspace', { id, branch })
    for (const folder of ['widgets', 'gadgets']) {
      await db.write('updateCheckout', { workspaceId: id, folder, branch })
    }
    const gadget = {
      ...pull(8),
      html_url: 'https://github.com/acme/gadgets/pull/8',
    }
    const server = replay([
      get(BRANCH_QUERY, [pull(7)]),
      get(BRANCH_QUERY.replace('widgets', 'gadgets'), [gadget]),
      statusAnswer([{ number: 7 }, { number: 8 }]),
    ])
    const service = createPullRequestService({
      db,
      api: createGitHubClient({
        token: async () => 'ghu_test',
        unauthorized: async () => undefined,
        fetch: server.fetch,
      }),
      repoOf: async (root) => `acme/${root.slice(root.lastIndexOf('/') + 1)}`,
      log: () => {},
    })
    await service.refresh(id)
    expect(
      service
        .list(id)
        .map((pr) => `${pr.githubRepo}#${pr.number}`)
        .sort(),
    ).toEqual(['acme/gadgets#8', 'acme/widgets#7'])
  })

  it('asks the agent about every repository, or the one named', () => {
    const checkouts = [
      { folder: 'api', targetBranch: 'main', remote: 'origin' },
      { folder: 'web', targetBranch: 'develop' },
    ]
    const context = { branch: 'oak', targetBranch: 'main', checkouts }
    for (const action of ['commitAndPush', 'createPullRequest', 'review'] as const) {
      const prompt = agentActionPrompt(action, context)
      expect(prompt).toContain('`api/`, merging into `origin/main`')
      expect(prompt).toContain('`web/`, merging into `develop`')
    }
    expect(
      agentActionPrompt('commitAndPush', { branch: 'oak', targetBranch: 'main', folder: 'web' }),
    ).toMatch(/^This is about the repository in the `web\/` folder/)
  })
})

describe('pull request URLs', () => {
  it('reads the repository and number', () => {
    expect(parsePullRequestUrl('https://github.com/acme/widgets/pull/12')).toEqual({
      githubRepo: 'acme/widgets',
      number: 12,
    })
    expect(parsePullRequestUrl(' https://github.com/acme/widgets/pull/12/files ')).toMatchObject({
      number: 12,
    })
    expect(parsePullRequestUrl('https://github.com/acme/widgets/issues/12')).toBeUndefined()
    expect(parsePullRequestUrl('https://evil.example/acme/widgets/pull/12')).toBeUndefined()
  })
})

const url = (number: number, repo = 'acme/widgets') => `https://github.com/${repo}/pull/${number}`

let events = 0
function agent(type: 'assistant' | 'user', ...content: Record<string, unknown>[]): SessionEvent {
  return {
    type: 'agent',
    eventId: `e${++events}`,
    rawPayload: { type, message: { role: type, content: content as never } },
  }
}

/** A tool call and its result, as Claude Code sends them. */
function toolCall(
  name: string,
  input: Record<string, string>,
  content: string | { type: string; text: string }[],
  isError = false,
): SessionEvent[] {
  const id = `toolu_${++events}`
  return [
    agent('assistant', { type: 'tool_use', id, name, input }),
    agent('user', { type: 'tool_result', tool_use_id: id, content, is_error: isError }),
  ]
}

const bash = (command: string, output: string, isError = false) =>
  toolCall('Bash', { command }, output, isError)

const opened = (events: SessionEvent[]) => openedPullRequests(events).map((pull) => pull.number)

describe('pull requests an agent opened', () => {
  it('reads the URL `gh pr create` prints, once', () => {
    const output = `Creating pull request for oak into main in acme/widgets\n\n${url(7)}\n`
    for (const command of [
      'gh pr create --base main --fill',
      'git push -u origin oak && gh pr create --fill',
      'cd web\nGH_PROMPT_DISABLED=1 gh pr new --fill 2>&1 | tail -1',
      'url=$(gh pr create --fill); echo "$url"',
    ]) {
      expect(opened([...bash(command, output), ...bash(command, output)])).toEqual([7])
    }
  })

  it('reads the answer of a create_pull_request tool, and not what its description mentions', () => {
    const answer = (body: object) => [{ type: 'text', text: JSON.stringify(body) }]
    const name = 'mcp__github__create_pull_request'
    expect(
      opened([
        ...toolCall(name, {}, answer({ id: '1', url: url(7) })),
        ...toolCall(
          name,
          {},
          answer({
            url: 'https://api.github.com/repos/acme/widgets/pulls/8',
            html_url: url(8),
            body: `Follows\n${url(2)}`,
          }),
        ),
      ]),
    ).toEqual([7, 8])
  })

  it('leaves out URLs the agent only read, wrote or was told', () => {
    expect(
      opened([
        { type: 'userMessage', eventId: 'm', id: 'm', state: 'sent', message: url(1) },
        agent('assistant', { type: 'text', text: `Like\n${url(2)}` }),
        ...toolCall('Read', { file_path: 'CHANGELOG.md' }, url(3)),
        ...bash('git log', url(4)),
        ...bash('gh pr view 5 --json url -q .url', url(5)),
        ...bash('grep -r "gh pr create" docs', `docs/a.md: gh pr create printed ${url(6)}`),
        ...bash('echo gh pr create', url(8)),
        // Beside the new one, a mention in the same output.
        ...bash('gh pr create --fill && cat CHANGELOG.md', `- Fixed ([#9](${url(9)}))`),
        // It fails when the branch has one already, which the branch search finds.
        ...bash('gh pr create --fill', `a pull request already exists:\n${url(10)}`, true),
        ...toolCall('mcp__github__get_pull_request', {}, JSON.stringify({ html_url: url(11) })),
      ]),
    ).toEqual([])
  })
})

describe('linking', () => {
  it('links the branch’s open pull request, with what GitHub says, and writes its context file', async () => {
    const t = await setup([
      get(BRANCH_QUERY, [pull(5, { draft: true })]),
      statusAnswer([{ number: 5, isDraft: true }]),
    ])
    await t.service.refresh(t.workspace.id)
    expect(t.service.list(t.workspace.id)).toEqual([
      expect.objectContaining({
        number: 5,
        githubRepo: 'acme/widgets',
        linkedBy: 'branch',
        state: 'open',
        draft: true,
        title: 'Pull request 5',
        status: expect.objectContaining({
          mergeable: 'MERGEABLE',
          checksState: 'success',
          checks: expect.arrayContaining([expect.objectContaining({ state: 'skipped' })]),
        }),
      }),
    ])
    expect(t.seen.at(-1)).toHaveLength(1)
    // The workspaces' lists are told, as the status follows.
    expect(t.changed.count).toBe(1)
    const file = join(t.workspace.directoryPath, '.context/pull-requests/5.md')
    expect(readFileSync(file, 'utf8')).toBe(
      '# Pull request #5\n\n**GitHub URL:** https://github.com/acme/widgets/pull/5\n',
    )
  })

  it('leaves out closed pull requests from before the workspace: an older branch of the same name', async () => {
    const t = await setup([
      get(BRANCH_QUERY, [
        pull(1, { state: 'closed', merged: true, created: '2001-01-01T00:00:00Z' }),
        pull(9, { state: 'closed', merged: true }),
      ]),
      statusAnswer([{ number: 9, state: 'MERGED' }]),
    ])
    await t.service.refresh(t.workspace.id)
    expect(t.service.list(t.workspace.id).map((p) => [p.number, p.state])).toEqual([[9, 'merged']])
  })

  it('links what the agent opened in its turn, then looks at the branch', async () => {
    const t = await setup([
      get('/repos/acme/widgets/pulls/7', pull(7)),
      get(BRANCH_QUERY, [pull(7)]),
      statusAnswer([{ number: 7 }]),
    ])
    await t.service.afterTurn(t.workspace.id, [
      ...toolCall('Read', { file_path: 'CHANGELOG.md' }, url(2)),
      ...bash('gh pr create --fill', url(7)),
      ...bash('gh pr create -R other/repo --fill', url(1, 'other/repo')),
    ])
    expect(t.service.list(t.workspace.id).map((p) => [p.number, p.linkedBy])).toEqual([
      [7, 'agent'],
    ])
    expect(t.server.pending()).toEqual([])
  })

  it('links a URL the user gives, and says when GitHub doesn’t know it', async () => {
    const t = await setup([
      get('/repos/acme/widgets/pulls/3', pull(3, { head: 'someone-else' })),
      get('/repos/acme/widgets/pulls/404', { message: 'Not Found' }, 404),
    ])
    const linked = await t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/3')
    expect(linked).toMatchObject({ number: 3, linkedBy: 'user', headRef: 'someone-else' })
    await expect(
      t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/404'),
    ).rejects.toThrow('GitHub has no pull request #404')
    await expect(t.service.link(t.workspace.id, 'not a link')).rejects.toThrow(
      'isn’t a pull request link',
    )

    await t.service.unlink(linked.id)
    expect(t.service.list(t.workspace.id)).toEqual([])
    expect(existsSync(join(t.workspace.directoryPath, '.context/pull-requests/3.md'))).toBe(true)
  })

  it('updates linked pull requests the branch search doesn’t return', async () => {
    const t = await setup([
      get('/repos/acme/widgets/pulls/3', pull(3, { head: 'elsewhere' })),
      get(BRANCH_QUERY, []),
      statusAnswer([{ number: 3, state: 'MERGED' }]),
    ])
    await t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/3')
    await t.service.refresh(t.workspace.id)
    expect(t.service.list(t.workspace.id)[0]).toMatchObject({ number: 3, state: 'merged' })
  })

  it('runs once more when asked while a refresh runs, as it may have missed a new link', async () => {
    const t = await setup([
      get(BRANCH_QUERY, []),
      get(BRANCH_QUERY, [pull(3)]),
      statusAnswer([{ number: 3 }]),
    ])
    const first = t.service.refresh(t.workspace.id)
    const second = t.service.refresh(t.workspace.id)
    // A third asked meanwhile joins the second.
    expect(t.service.refresh(t.workspace.id)).toBe(second)
    await Promise.all([first, second])
    expect(t.service.list(t.workspace.id)[0]).toMatchObject({ number: 3, state: 'open' })
    expect(t.server.pending()).toEqual([])
  })

  it('finds a pull request opened from the placeholder branch, as `gh pr create` does', async () => {
    const exchanges: Exchange[] = []
    const t = await setup(exchanges)
    // The branch is still the workspace's name, as a new one is.
    const { name } = t.workspace
    await db.write('updateWorkspace', { id: t.workspace.id, branch: name })
    const head = encodeURIComponent(`acme:${name}`)
    exchanges.push(
      get(`/repos/acme/widgets/pulls?head=${head}&state=all&per_page=20`, [
        pull(8, { head: name }),
      ]),
      statusAnswer([{ number: 8 }]),
    )
    await t.service.refresh(t.workspace.id)
    expect(t.service.list(t.workspace.id)[0]).toMatchObject({ number: 8 })
  })
})

describe('merged', () => {
  it('tells once that a linked pull request went from open to merged', async () => {
    const merged: PullRequest[] = []
    const t = await setup(
      [
        get(BRANCH_QUERY, [pull(4)]),
        statusAnswer([{ number: 4 }]),
        get(BRANCH_QUERY, [pull(4, { state: 'closed', merged: true })]),
        get(BRANCH_QUERY, [pull(4, { state: 'closed', merged: true })]),
      ],
      (pr) => merged.push(pr),
    )
    await t.service.refresh(t.workspace.id)
    expect(merged).toEqual([])
    await t.service.refresh(t.workspace.id)
    await t.service.refresh(t.workspace.id)
    expect(merged).toEqual([expect.objectContaining({ number: 4, state: 'merged' })])
    expect(t.server.pending()).toEqual([])
  })

  it('doesn’t count one linked already merged', async () => {
    const merged: PullRequest[] = []
    const t = await setup(
      [get('/repos/acme/widgets/pulls/6', pull(6, { state: 'closed', merged: true }))],
      (pr) => merged.push(pr),
    )
    await t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/6')
    expect(merged).toEqual([])
  })
})

describe('archive on merge', () => {
  /** A workspace with pull request #8 linked, and archive on merge's doings. */
  async function merging({
    setting,
    repoChoice,
    agentsRunning = false,
    alsoOpen = false,
  }: {
    setting?: boolean
    repoChoice?: boolean | null
    agentsRunning?: boolean
    alsoOpen?: boolean
  }) {
    const t = await setup([
      get('/repos/acme/widgets/pulls/8', pull(8)),
      ...(alsoOpen ? [get('/repos/acme/widgets/pulls/9', pull(9))] : []),
    ])
    await db.write('setSetting', { key: ARCHIVE_ON_MERGE_SETTING, value: setting ?? false })
    if (repoChoice !== undefined) {
      await db.write('updateRepo', { id: t.workspace.repoId, archiveOnMerge: repoChoice })
    }
    const pr = await t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/8')
    if (alsoOpen) await t.service.link(t.workspace.id, 'https://github.com/acme/widgets/pull/9')
    const archived: string[] = []
    const notices: Omit<Notice, 'id'>[] = []
    const merged = createArchiveOnMerge({
      db,
      archiver: {
        check: async () => ({
          agentsRunning,
          actionsRunning: false,
          gitOperation: null,
          unsaved: [],
        }),
        archive: async (id) => {
          archived.push(id)
          return { workspace: {} as never, finished: Promise.resolve() }
        },
      },
      notices: { post: (notice) => notices.push(notice) },
      log: () => {},
    })
    await merged({ ...pr, state: 'merged' })
    return { workspace: t.workspace, archived, notices }
  }

  it('archives when the setting is on, and offers to unarchive', async () => {
    const { workspace, archived, notices } = await merging({ setting: true })
    expect(archived).toEqual([workspace.id])
    expect(notices).toEqual([
      {
        tone: 'success',
        text: 'PR #8 merged and add-widgets archived.',
        unarchive: workspace.id,
      },
    ])
  })

  it('does nothing when it’s off, or the repository says to keep it', async () => {
    expect(await merging({})).toMatchObject({ archived: [], notices: [] })
    expect(await merging({ setting: true, repoChoice: false })).toMatchObject({
      archived: [],
      notices: [],
    })
    expect((await merging({ setting: false, repoChoice: true })).archived).toHaveLength(1)
  })

  it('keeps it while agents run, or other pull requests are open, and says so', async () => {
    const running = await merging({ setting: true, agentsRunning: true })
    expect(running.archived).toEqual([])
    expect(running.notices[0]?.text).toContain('wasn’t archived because agents are still running')
    const others = await merging({ setting: true, alsoOpen: true })
    expect(others.archived).toEqual([])
    expect(others.notices[0]?.text).toContain('is kept until its other pull requests merge')
  })
})

describe('prompts', () => {
  const context = { branch: 'mona/add-widgets', targetBranch: 'main', remote: 'origin' }

  it('asks to commit and push', () => {
    const prompt = commitAndPushPrompt(context)
    expect(prompt).toMatch(/^Commit and push all changes\./)
    expect(prompt).toContain('git push -u origin HEAD')
  })

  it('asks for a pull request into the target, as a draft if asked, with the user’s words if given', () => {
    const prompt = createPullRequestPrompt(context)
    expect(prompt).toContain('`gh pr create --base main`')
    expect(prompt).toContain('git diff origin/main...HEAD')
    expect(prompt).toContain('under 80 characters')
    expect(prompt).toContain('Reply with the pull request’s URL')

    const draft = createPullRequestPrompt({
      ...context,
      draft: true,
      title: 'Add widgets',
      body: 'Adds them.',
    })
    expect(draft).toContain('Create a draft pull request')
    expect(draft).toContain('--draft')
    expect(draft).toContain('<title>\nAdd widgets\n</title>')
    expect(draft).not.toContain('under 80 characters')
  })

  it('asks for a review of the changes against the target, with the user’s preferences', () => {
    const prompt = reviewPrompt(context)
    expect(prompt).toContain('compared with `origin/main`')
    expect(prompt).toContain('GetWorkspaceDiff')
    expect(prompt).toContain('git diff $(git merge-base HEAD origin/main)')
    expect(prompt).toContain('DiffComment')
    expect(prompt).not.toContain('preferences')
    expect(reviewPrompt({ ...context, remote: undefined, preferences: ' Be kind. ' })).toContain(
      'compared with `main`',
    )
    expect(reviewPrompt({ ...context, preferences: ' Be kind. ' })).toContain(
      '<preferences>\nBe kind.\n</preferences>',
    )
  })
})

describe('a repository’s own instructions', () => {
  const context = { branch: 'oak', targetBranch: 'main', remote: 'origin' }

  it('are added to the exact text sent for Create PR, and left out when there are none', () => {
    const plain = agentActionPrompt('createPullRequest', context)
    expect(plain).not.toContain('instructions')
    expect(plain).toBe(agentActionPrompt('createPullRequest', { ...context, instructions: '  \n' }))
    expect(
      agentActionPrompt('createPullRequest', { ...context, instructions: ' Use Jira keys. ' }),
    ).toBe(
      `${plain}\n\nThe repository’s own instructions for this:\n\n<instructions>\nUse Jira keys.\n</instructions>`,
    )
  })

  it('follow the repository’s text, then the app’s, for the review', () => {
    expect(repoPrompt({ review: ' Mine ' }, 'review', 'App')).toBe('Mine')
    expect(repoPrompt({ review: ' ' }, 'review', 'App')).toBe('App')
    expect(repoPrompt({}, 'fixChecks')).toBeUndefined()
  })
})
