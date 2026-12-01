import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type AgentRunner,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  type RunnerListeners,
  type TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { createDiffService } from '../diff/service.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createCommandHandlers } from '../handlers.ts'
import type { Secrets } from '../secrets.ts'
import { createSessionLog } from '../sessions/log.ts'
import { createSessionService } from '../sessions/service.ts'
import { createSessionTools, sessionServerTools } from '../sessions/session-tools.ts'
import { createWorkspace } from '../workspaces/create.ts'
import { createReviewService } from './service.ts'

/**
 * Over a fixture diff: Review sends the reviewer prompt to the workspace's chat, and
 * what the agent posts with DiffComment shows as comments on the diff.
 */
const dir = fixtureDir()
const shellEnv = async () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir.root })
let db: Database

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('AI review', { timeout: 30_000 }, () => {
  it('asks the chat, with the review model and preferences, and shows what it posts', async () => {
    const root = initRepo(dir.path('repo'))
    writeFileSync(join(root, 'sum.ts'), 'export const sum = (a: number, b: number) => a + b\n')
    runGit(root, 'add', '.')
    runGit(root, 'commit', '--quiet', '-m', 'Sum')
    const { repo } = await db.write('addRepo', await inspectRepository(root))
    const paths = {
      workspacesDir: dir.path('workspaces'),
      logsDir: dir.path('logs'),
      archiveDir: dir.path('archive'),
      draftsDir: dir.path('drafts'),
    }
    const created = await createWorkspace(db, paths, { repoId: repo.id }, { shellEnv })
    const workspace = await created.initialized
    writeFileSync(
      join(workspace.directoryPath, 'sum.ts'),
      'export const sum = (a: number, b: number) => a - b\n',
    )

    const turns: TurnRequest[] = []
    /** An agent that reads the diff and comments on it, as the prompt asks. */
    const reviewer = (listeners: RunnerListeners, sessionId: string): AgentRunner => {
      const tools = sessionServerTools(
        createSessionTools({
          db,
          diffs: createDiffService(db),
          reviews: createReviewService(db),
        }),
        { sessionId, workspaceId: workspace.id },
      )
      const call = (name: string, input: Record<string, unknown>) =>
        tools.find((tool) => tool.name === name)?.run(input) as Promise<string>
      return {
        agentType: 'claude',
        status: 'idle',
        send(turn) {
          turns.push(turn)
          void call('GetWorkspaceDiff', {})
            .then((diff) => {
              expect(diff).toContain('+export const sum = (a: number, b: number) => a - b')
              return call('DiffComment', {
                comments: [{ file: 'sum.ts', lineNumber: 1, body: 'This subtracts.' }],
              })
            })
            .then(() => listeners.onStatus('idle', turn.turnId))
        },
        steer: () => undefined,
        interrupt: async () => {},
        close: () => {},
      }
    }
    const sessions = createSessionService({
      db,
      log: createSessionLog(db),
      createRunner: async ({ session }, listeners) => reviewer(listeners, session.id),
    })
    const commands = createCommandHandlers({
      db,
      secrets: {} as Secrets,
      paths,
      sessions,
      shellEnv,
    })

    // Unset or blank, neither changes anything.
    await db.write('setSetting', { key: REVIEW_PREFERENCES_SETTING, value: '  ' })
    const plain = await commands['reviews.prompt']({ workspaceId: workspace.id })
    expect(plain.message).toContain('compared with `main`')
    expect(plain.message).not.toContain('<preferences>')

    await db.write('setSetting', { key: REVIEW_PREFERENCES_SETTING, value: 'Check the sums.' })
    await db.write('setSetting', { key: REVIEW_MODEL_SETTING, value: 'claude-haiku-5-5' })
    const preview = await commands['reviews.prompt']({ workspaceId: workspace.id })
    expect(preview.message).toContain('<preferences>\nCheck the sums.\n</preferences>')
    // Only a preview: no chat yet.
    expect(sessions.list(workspace.id)).toEqual([])

    const { sessionId } = await commands['workspaces.agentAction']({
      workspaceId: workspace.id,
      action: 'review',
    })
    await expect.poll(() => db.reads.getSession(sessionId)?.status).toBe('idle')
    expect(turns).toHaveLength(1)
    expect(turns[0]?.prompt).toContain(preview.message)
    expect(turns[0]?.model).toBe('claude-haiku-5-5')

    const diff = await commands['diff.list']({ workspaceId: workspace.id, scope: 'all' })
    const { threads } = await commands['reviews.list']({
      workspaceId: workspace.id,
      base: diff.base,
      tree: diff.tree,
    })
    expect(threads).toEqual([
      expect.objectContaining({
        path: 'sum.ts',
        comments: [expect.objectContaining({ body: 'This subtracts.', author: 'agent' })],
      }),
    ])
  })
})
