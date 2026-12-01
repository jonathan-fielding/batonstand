import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo, runGit } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from '../sessions/log.ts'
import { CHECKPOINT_REFS } from './checkpointer.ts'
import { KEEP_DEAD_CHECKPOINTS_MS, pruneCheckpoints } from './prune.ts'
import { turnCheckpointId } from './turns.ts'

const dir = fixtureDir()
let db: Database
let log: SessionLog

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

describe('pruning checkpoints', () => {
  it('deletes only old ones that nothing can use, of this database’s chats', async () => {
    const root = initRepo(dir.path('repo'))
    const { repo } = await db.write('addRepo', await inspectRepository(root))
    const workspace = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'oak',
      branch: 'oak',
      directoryPath: dir.path('oak'),
    })
    const { id: session } = await db.write('createSession', {
      workspaceId: workspace.id,
      agentType: 'claude',
    })
    const [kept, rewound] = [randomUUID(), randomUUID()]
    const message = (turnId: string) => ({
      type: 'userMessage',
      eventId: randomUUID(),
      id: randomUUID(),
      message: 'hello',
      state: 'sent',
      turnId,
    })
    await log.append(session, [message(kept), message(rewound)])
    await db.write('revertSessionEvents', { sessionId: session, indexes: [1] })
    const revertedAt = Date.now()
    const old = revertedAt - KEEP_DEAD_CHECKPOINTS_MS - 1000
    const refs = [
      turnCheckpointId(session, kept, 'start'),
      turnCheckpointId(session, kept, 'end'),
      turnCheckpointId(session, rewound, 'start'),
      turnCheckpointId(session, rewound, 'end'),
      `session-${session}-before-rewind-${old}`,
      `session-${session}-before-undo-${revertedAt}`,
      // Another copy of the app's, and an archive's.
      `session-${randomUUID()}-before-rewind-${old}`,
      `workspace-${workspace.id}-archive`,
    ]
    for (const ref of refs) runGit(root, 'update-ref', `${CHECKPOINT_REFS}${ref}`, 'HEAD')
    const left = () =>
      runGit(root, 'for-each-ref', '--format=%(refname)', CHECKPOINT_REFS)
        .split('\n')
        .map((ref) => ref.slice(CHECKPOINT_REFS.length))
        .sort()

    // Today only the old safety copy is old enough.
    expect(await pruneCheckpoints({ db, log })).toBe(1)
    expect(left()).toEqual(refs.filter((_, i) => i !== 4).sort())

    // A month after the rewind, its turn's checkpoints go too, and the other safety copy.
    const later = Date.now() + KEEP_DEAD_CHECKPOINTS_MS + 1000
    expect(await pruneCheckpoints({ db, log, now: later })).toBe(3)
    expect(left()).toEqual([refs[0], refs[1], refs[6], refs[7]].sort())
    expect(await pruneCheckpoints({ db, log, now: later })).toBe(0)
  })
})
