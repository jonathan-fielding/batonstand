import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type SessionToolName, sessionToolInputs } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AttentionEvent } from '../attention.ts'
import { type Database, openDatabase } from '../db/index.ts'
import { createDiffService } from '../diff/service.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createReviewService } from '../reviews/service.ts'
import { createWorkspace, type WorkspacePaths } from '../workspaces/create.ts'
import { createSessionTools, MAX_DIFF_CHARS, sessionServerTools } from './session-tools.ts'

const dir = fixtureDir()
let db: Database
let paths: WorkspacePaths
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })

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

let count = 0
/** A ready workspace whose `app.ts` changed, and its tools as the agent calls them. */
async function setup() {
  const root = initRepo(dir.path(`repo-${++count}`))
  writeFileSync(join(root, 'app.ts'), 'one\ntwo\nthree\n')
  runGit(root, 'add', '.')
  runGit(root, 'commit', '--quiet', '-m', 'App')
  runGit(root, 'branch', 'release')
  const { repo } = await db.write('addRepo', await inspectRepository(root))
  const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
  const workspace = await created.initialized
  writeFileSync(join(workspace.directoryPath, 'app.ts'), 'one\nTWO\nthree\nfour\n')
  const notified: AttentionEvent[] = []
  const output = { terminal: 'the run script (dev)', text: 'listening on 3000' }
  const handlers = createSessionTools({
    db,
    diffs: createDiffService(db),
    reviews: createReviewService(db),
    terminals: { output: (_id, options) => (options.source === 'terminal' ? undefined : output) },
    notify: (event) => notified.push(event),
  })
  const tools = sessionServerTools(handlers, { sessionId: 's1', workspaceId: workspace.id })
  /** Calls a tool with input as the agent sends it: checked against the shared schema. */
  const call = (name: SessionToolName, input: Record<string, unknown>) => {
    const tool = tools.find((t) => t.name === name)
    if (!tool) throw new Error(`no ${name}`)
    return tool.run(input)
  }
  return { workspace, call, notified }
}

describe('the tools every chat gets', { timeout: 20_000 }, () => {
  it('offers each tool in the shared schema, and only those', async () => {
    const { call } = await setup()
    for (const name of Object.keys(sessionToolInputs) as SessionToolName[]) {
      await expect(
        call(name, { nonsense: true }).catch((e: Error) => e.message),
      ).resolves.toBeTypeOf('string')
    }
  })

  it('NotifyUser: tells the user, in the agent’s words', async () => {
    const { call, notified } = await setup()
    expect(await call('NotifyUser', { message: 'The migration needs your review.' })).toBe(
      'The user has been notified.',
    )
    expect(notified).toEqual([
      { sessionId: 's1', kind: 'message', message: 'The migration needs your review.' },
    ])
    await expect(call('NotifyUser', { message: '' })).rejects.toThrow()
  })

  it('GetWorkspaceDiff: the whole diff, a stat, or one file', async () => {
    const { call, workspace } = await setup()
    const whole = await call('GetWorkspaceDiff', {})
    expect(whole).toContain('-two\n+TWO')
    expect(whole).toContain('+four')
    expect(await call('GetWorkspaceDiff', { stat: true })).toMatch(/app\.ts \| 3 \+\+-/)
    expect(
      await call('GetWorkspaceDiff', { file: join(workspace.directoryPath, 'app.ts') }),
    ).toContain('+four')
    expect(await call('GetWorkspaceDiff', { file: 'README.md' })).toBe('README.md hasn’t changed.')
    await expect(call('GetWorkspaceDiff', { file: '/etc/passwd' })).rejects.toThrow(
      'isn’t in the workspace',
    )
    expect(MAX_DIFF_CHARS).toBeGreaterThan(0)
  })

  it('DiffComment, then GetDiffComments: comments on lines, read back', async () => {
    const { call, workspace } = await setup()
    expect(await call('GetDiffComments', {})).toBe('No open review comments.')
    expect(
      await call('DiffComment', {
        comments: [
          { file: 'app.ts', lineNumber: 2, body: 'Why upper case?' },
          { file: 'app.ts', lineNumber: 99, body: 'Past the end.' },
        ],
      }),
    ).toMatch(/^Posted 1 of 2 comments\.\napp\.ts:99: /)
    // Marked as the agent's, and already known to it: not offered to send back.
    const [thread] = await createReviewService(db).list(
      workspace.id,
      await createDiffService(db).list(workspace.id, 'all'),
    )
    expect(thread?.comments).toEqual([
      expect.objectContaining({ body: 'Why upper case?', author: 'agent', sent: true }),
    ])
    const comments = await call('GetDiffComments', { file: 'app.ts' })
    expect(comments).toContain('## app.ts, line 2')
    expect(comments).toContain('TWO')
    expect(comments).toContain('(Written by the agent.)\n\nWhy upper case?')
    expect(await call('GetDiffComments', { file: 'other.ts' })).toBe(
      'No open review comments on other.ts.',
    )
    await expect(call('DiffComment', { comments: [] })).rejects.toThrow()
  })

  it('leaves GetDiffComments out when the setting says so', async () => {
    const { workspace } = await setup()
    const handlers = createSessionTools({
      db,
      diffs: createDiffService(db),
      reviews: createReviewService(db),
    })
    const caller = { sessionId: 's1', workspaceId: workspace.id }
    const names = (diffComments: boolean) =>
      sessionServerTools(handlers, caller, { diffComments }).map((tool) => tool.name)
    expect(names(true)).toContain('GetDiffComments')
    expect(names(false)).not.toContain('GetDiffComments')
    expect(names(false)).toHaveLength(Object.keys(sessionToolInputs).length - 1)
  })

  it('GetTerminalOutput: what a terminal shows', async () => {
    const { call } = await setup()
    expect(await call('GetTerminalOutput', {})).toBe(
      'Output of the run script (dev):\n\nlistening on 3000',
    )
    expect(await call('GetTerminalOutput', { source: 'terminal' })).toBe(
      'The workspace has no terminals.',
    )
    await expect(call('GetTerminalOutput', { maxLines: 0 })).rejects.toThrow()
  })

  it('SetTargetBranch: a branch that exists, without the remote', async () => {
    const { call, workspace } = await setup()
    expect(await call('SetTargetBranch', { targetBranch: 'release' })).toBe(
      'The workspace now targets release.',
    )
    expect(db.reads.getWorkspace(workspace.id)?.targetBranch).toBe('release')
    await expect(call('SetTargetBranch', { targetBranch: 'nope' })).rejects.toThrow(
      'There’s no branch nope',
    )
  })
})
