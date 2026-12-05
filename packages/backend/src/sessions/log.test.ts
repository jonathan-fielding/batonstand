import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from './log.ts'

const dir = fixtureDir()
let db: Database
let log: SessionLog
let sessionId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  const repo = await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })
  const workspace = await db.write('createWorkspace', {
    repoId: repo.id,
    name: 'oak',
    branch: 'oak',
    directoryPath: dir.path('oak'),
  })
  sessionId = (await db.write('createSession', { workspaceId: workspace.id, agentType: 'claude' }))
    .id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

let n = 0
const user = (turnId: string) => ({
  type: 'userMessage',
  eventId: `user-${++n}`,
  id: `message-${turnId}`,
  message: `please do ${turnId}`,
  state: 'sent',
  turnId,
})
const agent = (rawPayload: unknown, turnId: string) => ({
  type: 'agent',
  eventId: `agent-${++n}`,
  rawPayload,
  turnId,
})

describe('session log', () => {
  let session: string
  beforeEach(async () => {
    const workspaceId = db.reads.getSession(sessionId)?.workspaceId ?? ''
    session = (await db.write('createSession', { workspaceId, agentType: 'claude' })).id
  })

  it('appends typed events with a dense index and reads them back as written', async () => {
    const first = user('t1')
    const reply = agent(
      { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } },
      't1',
    )
    const result = await log.append(session, [first, reply], { receivedAt: 1000 })
    expect(result.appended.map((a) => a.sessionIndex)).toEqual([0, 1])
    expect(log.read(session)).toEqual([
      { ...first, sessionIndex: 0, receivedAt: 1000, revertedAt: null },
      { ...reply, sessionIndex: 1, receivedAt: 1000, revertedAt: null },
    ])
  })

  it('reads from an index, continuing densely across appends', async () => {
    await log.append(session, [user('t1'), agent({ type: 'result' }, 't1')])
    await log.append(session, [user('t2')])
    expect(log.read(session, { fromIndex: 2 }).map((e) => [e.sessionIndex, e.type])).toEqual([
      [2, 'userMessage'],
    ])
    expect(log.read(session, { fromIndex: 5 })).toEqual([])
  })

  it('reads only the types asked for, and the reverted events without their content', async () => {
    await log.append(session, [user('t1'), agent({ type: 'result' }, 't1'), user('t2')])
    expect(log.read(session, { types: ['userMessage'] }).map((e) => e.sessionIndex)).toEqual([0, 2])
    expect(log.reverted(session, 2)).toEqual([])
    const { revertedAt } = await db.write('revertSessionEvents', {
      sessionId: session,
      indexes: [1, 2],
    })
    expect(log.reverted(session, 1)).toEqual([{ sessionIndex: 1, revertedAt }])
    expect(log.reverted(session, 2).map((e) => e.sessionIndex)).toEqual([1, 2])
    expect(log.read(session, { types: ['userMessage'] }).map((e) => e.sessionIndex)).toEqual([0])
    expect(db.reads.lastSessionEventAt(session)).toBe(log.read(session)[0]?.receivedAt)
  })

  it('skips redelivered events and drops payloads that are never stored', async () => {
    const message = user('t1')
    const delta = agent({ type: 'stream_event', event: { type: 'content_block_delta' } }, 't1')
    const first = await log.append(session, [message, delta])
    expect(first.dropped).toEqual([delta.eventId])
    const again = await log.append(session, [message])
    expect(again).toMatchObject({ appended: [], duplicates: [message.eventId] })
    expect(log.read(session)).toHaveLength(1)
  })

  it('refuses malformed events and unknown sessions', async () => {
    await expect(log.append(session, [{ type: 'agent' }])).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await expect(log.append('nope', [user('t1')])).rejects.toMatchObject({ code: 'not_found' })
  })

  it('finds turn boundaries in the stored log', async () => {
    await log.append(session, [
      user('t1'),
      agent({ type: 'assistant' }, 't1'),
      agent({ type: 'result', is_error: false }, 't1'),
      user('t2'),
      agent({ type: 'assistant' }, 't2'),
    ])
    expect(log.turns(session)).toEqual([
      {
        turnId: 't1',
        userMessageId: 'message-t1',
        startIndex: 0,
        endIndex: 2,
        outcome: 'completed',
      },
      {
        turnId: 't2',
        userMessageId: 'message-t2',
        startIndex: 3,
        endIndex: null,
        outcome: 'running',
      },
    ])
  })

  it('records the session status', async () => {
    expect(db.reads.getSession(session)?.status).toBe('idle')
    for (const status of ['running', 'waiting_for_user', 'error', 'idle'] as const) {
      await log.setStatus(session, status)
      expect(db.reads.getSession(session)?.status).toBe(status)
    }
    await expect(log.setStatus('nope', 'running')).rejects.toMatchObject({ code: 'not_found' })
  })
})
