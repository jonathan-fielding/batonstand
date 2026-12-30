import { join } from 'node:path'
import type { Workspace } from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { changeViews, workspaceMapper } from '../handlers/shared.ts'
import type { SessionService } from '../sessions/service.ts'
import { type ChangeCommandDeps, createChangeCommands } from './commands.ts'

/** Where a new change's goal goes: the coordinator for several repositories, else the agent. */
const dir = fixtureDir()
let db: Database
let repos: string[]
let sent: { sessionId: string; message: string; attachments?: unknown[] }[]
let made: { repoId: string; briefedLater: boolean }[]
let failCoordinator: boolean

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  repos = []
  for (const name of ['api', 'web']) {
    repos.push((await db.write('createRepo', { name, rootPath: dir.path(name) })).id)
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})
beforeEach(() => {
  sent = []
  made = []
  failCoordinator = false
})

function commands(references?: { settled: (changeId: string) => Promise<void> }) {
  const sessions = {
    coordinator: async () => {
      if (failCoordinator) throw new Error('no agent')
      return { id: 'coordinator' }
    },
    openingChoice: () => ({}),
    send: async (sessionId: string, input: { message: string; attachments?: unknown[] }) => {
      sent.push({ sessionId, ...input })
      return { userMessageId: 'm', state: 'sent' as const }
    },
  } as unknown as SessionService
  const deps = {
    db,
    references,
    sessions: () => sessions,
    attachments: {
      find: async (_where: string | null, paths: readonly string[]) =>
        paths.map((path) => ({ kind: 'file' as const, path, name: 'spec.md', size: 1 })),
      dropKept: async () => {},
    },
    newWorkspace: async (
      input: Parameters<ChangeCommandDeps['newWorkspace']>[0],
      options?: Parameters<ChangeCommandDeps['newWorkspace']>[1],
    ) => {
      if (input.repoId === 'missing') throw new Error('That repository no longer exists.')
      made.push({ repoId: input.repoId, briefedLater: options?.briefedLater ?? false })
      const row = await db.write('createWorkspace', {
        repoId: input.repoId,
        name: `w${made.length}`,
        branch: `feat/w${made.length}`,
        directoryPath: dir.path(`w${made.length}`),
        changeId: input.changeId,
      })
      return {
        workspace: workspaceMapper(db)(row) as Workspace,
        sessionId: input.initialMessage ? `chat-${input.repoId}` : undefined,
        initialized: Promise.resolve(),
      }
    },
    requireChange: (id: string) => {
      const row = db.reads.getChange(id)
      if (!row) throw new Error('gone')
      return changeViews(db)(row)
    },
  } as unknown as ChangeCommandDeps
  return createChangeCommands(deps)
}

const goal = 'Add team billing'

describe('a new change’s goal', () => {
  it('goes to the coordinator when the change has several repositories', async () => {
    await commands()['changes.create']({
      goal,
      workspaces: repos.map((repoId) => ({ repoId })),
      initialMessage: { message: goal, files: ['.context/attachments/assets/x/spec.md'] },
    })
    // The workspaces' agents wait to be given their part.
    expect(made.map((m) => m.briefedLater)).toEqual([true, true])
    await expect
      .poll(() => sent)
      .toEqual([
        {
          sessionId: 'coordinator',
          message: `${goal}\n\nFiles attached, copied into each workspace at the same path:\n- .context/attachments/assets/x/spec.md`,
        },
      ])
  })

  it('goes straight to the agent in a change of one', async () => {
    await commands()['changes.create']({
      goal,
      workspaces: [{ repoId: repos[0] as string }],
      initialMessage: { message: goal },
    })
    expect(made.map((m) => m.briefedLater)).toEqual([false])
    expect(sent).toEqual([])
  })

  it('goes to the workspaces’ agents when only one could be made, or no coordinator', async () => {
    await commands()['changes.create']({
      goal,
      workspaces: [{ repoId: 'missing' }, { repoId: repos[0] as string }],
      initialMessage: { message: goal },
    })
    await expect.poll(() => sent).toEqual([{ sessionId: `chat-${repos[0]}`, message: goal }])

    sent = []
    failCoordinator = true
    await commands()['changes.create']({
      goal,
      workspaces: repos.map((repoId) => ({ repoId })),
      initialMessage: { message: goal },
    })
    await expect.poll(() => sent.map((s) => s.sessionId)).toEqual(repos.map((r) => `chat-${r}`))
  })

  it('reaches the coordinator once what the change reads is copied', async () => {
    let copied = () => {}
    const settled = new Promise<void>((resolve) => {
      copied = resolve
    })
    await commands({ settled: () => settled })['changes.create']({
      goal,
      workspaces: repos.map((repoId) => ({ repoId })),
      initialMessage: { message: goal },
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sent).toEqual([])
    copied()
    await expect.poll(() => sent.map((s) => s.sessionId)).toEqual(['coordinator'])
  })
})
