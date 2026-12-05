import { join } from 'node:path'
import {
  type AgentRunner,
  pendingMessages,
  RESUME_MESSAGE,
  type RunnerListeners,
  type TurnRequest,
  type UsageLimit,
} from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from './log.ts'
import { createSessionService, LIMIT_GRACE_MS } from './service.ts'

/** Usage limits holding a chat's messages, against a scripted runner. */
class ScriptedRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  readonly turns: TurnRequest[] = []
  readonly steers: { userMessageId: string; prompt: string }[] = []
  constructor(readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    this.turns.push(turn)
    this.status = 'working'
    this.listeners.onStatus('working')
  }
  steer(message: { userMessageId: string; prompt: string }) {
    if (this.status !== 'working') return undefined
    this.steers.push(message)
    return this.turns.at(-1)?.turnId
  }
  /** Ends the latest turn with the harness's result, as Claude Code does. */
  result(isError = false) {
    const turn = this.turns.at(-1) as TurnRequest
    this.listeners.onOutput({
      rawPayload: { type: 'result', is_error: isError },
      turnId: turn.turnId,
      userMessageId: turn.userMessageId,
    })
    this.finish()
  }
  /** Fails the latest turn on a usage limit resetting at `resetsAt` (epoch ms). */
  limit(resetsAt: number) {
    const turn = this.turns.at(-1) as TurnRequest
    this.listeners.onOutput({
      rawPayload: {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', resetsAt: resetsAt / 1000 },
      },
      turnId: turn.turnId,
      userMessageId: turn.userMessageId,
    })
    this.result(true)
  }
  /** Ends the latest turn, or reports the end of `turnId` (a stale one, say). */
  finish(turnId = this.turns.at(-1)?.turnId) {
    this.status = 'idle'
    this.listeners.onStatus('idle', turnId)
  }
  async interrupt() {}
  close() {}
}

const dir = fixtureDir()
let db: Database
let log: SessionLog
let repoId: string
let workspaceId: string
let count = 0
let runner: ScriptedRunner
let sessions: ReturnType<typeof createSessionService>
let sessionId: string
let announced: string[]

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  log = createSessionLog(db)
  repoId = (await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })).id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})
beforeEach(async () => {
  // A workspace per test, so one test's leftover queue can't reach the next.
  const name = `oak${++count}`
  const workspace = await db.write('createWorkspace', {
    repoId,
    name,
    branch: name,
    directoryPath: dir.path(name),
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  workspaceId = workspace.id
  announced = []
  sessions = createSessionService({
    db,
    log,
    onAttention: (event) =>
      announced.push(event.kind === 'needs_input' ? `needs ${event.request}` : event.kind),
    createRunner: async (_, listeners) => {
      runner = new ScriptedRunner(listeners)
      return runner
    },
  })
  sessionId = (await sessions.create(workspaceId)).id
})

/** Waits for the service to settle after a runner callback. */
async function until(check: () => boolean) {
  for (let i = 0; i < 3000 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(check()).toBe(true)
}
const queue = () => pendingMessages(log.read(sessionId)).map((m) => m.message)
/** What each turn sent; the first carries the workspace context too. */
const prompts = () => runner.turns.map((t) => t.prompt)
const send = (message: string, mode?: 'queue' | 'steer') =>
  sessions.send(sessionId, { message, mode })

const HOUR = 60 * 60 * 1000
const limit = () => db.reads.getSession(sessionId)?.usageLimit
const idle = () => db.reads.getSession(sessionId)?.status === 'idle'
const settled = () => new Promise((r) => setTimeout(r, 30))

/** A turn under way with one message queued behind it, then stopped by a limit. */
async function hitLimit(resetsAt = Date.now() + HOUR) {
  await send('one')
  await send('two')
  runner.limit(resetsAt)
  await until(() => !!limit() && idle())
  await settled()
  return resetsAt
}

describe('a usage limit', () => {
  it('holds what’s queued, and what’s sent after it', async () => {
    const seen: (UsageLimit | null)[] = []
    sessions.subscribe(sessionId, -1, (item) => {
      if (item.kind === 'usageLimit') seen.push(item.limit)
    })
    const resetsAt = await hitLimit()
    expect(runner.turns).toHaveLength(1)
    expect(limit()).toMatchObject({ resetsAt, autoResume: false })
    expect((await send('three')).state).toBe('queued')
    expect(queue()).toEqual(['two', 'three'])
    expect(runner.turns).toHaveLength(1)
    expect(seen.map((l) => l?.resetsAt)).toEqual([undefined, resetsAt])
  })

  it('carries on the stopped turn when resumed, then sends what was held', async () => {
    await hitLimit()
    await sessions.resumeAfterLimit(sessionId)
    expect(limit()).toBeNull()
    expect(prompts().at(-1)).toBe(RESUME_MESSAGE)
    runner.result()
    await until(() => runner.turns.length === 3)
    expect(prompts().at(-1)).toBe('two')
  })

  it('is held again if it hasn’t lifted', async () => {
    await hitLimit()
    await sessions.resumeAfterLimit(sessionId)
    runner.limit(Date.now() + HOUR)
    await until(() => !!limit() && idle())
    await settled()
    expect(runner.turns).toHaveLength(2)
    expect(queue()).toEqual(['two'])
  })

  it('carries on by itself after the reset only when asked to', async () => {
    const resetsAt = await hitLimit()
    const due = resetsAt + LIMIT_GRACE_MS
    await sessions.resumeDueLimits(due)
    expect(runner.turns).toHaveLength(1)
    await sessions.scheduleLimitResume(sessionId, true)
    await sessions.resumeDueLimits(due - 1)
    expect(runner.turns).toHaveLength(1)
    await sessions.resumeDueLimits(due)
    expect(prompts().at(-1)).toBe(RESUME_MESSAGE)
    expect(limit()).toBeNull()
  })

  it('stops waiting to carry on once the chat is closed', async () => {
    await hitLimit()
    await sessions.scheduleLimitResume(sessionId, true)
    await sessions.close(sessionId)
    expect(limit()?.autoResume).toBe(false)
  })

  it('leaves the queue paused when dismissed', async () => {
    await hitLimit()
    await sessions.dismissLimit(sessionId)
    await settled()
    expect(limit()).toBeNull()
    expect(db.reads.getSession(sessionId)?.queuePaused).toBe(true)
    expect(runner.turns).toHaveLength(1)
  })

  it('lets a new message through once it has reset, with nothing held', async () => {
    await send('one')
    const resetsAt = Date.now() + 200
    runner.limit(resetsAt)
    await until(() => !!limit() && idle() && Date.now() > resetsAt)
    expect((await send('two')).state).toBe('sent')
    expect(limit()).toBeNull()
  })

  it('lets the user send a held message themselves', async () => {
    await hitLimit()
    const held = pendingMessages(log.read(sessionId))[0]?.id as string
    await sessions.steerQueued(sessionId, held)
    expect(prompts().at(-1)).toBe('two')
    expect(limit()).toBeNull()
  })

  it('isn’t raised for a turn the user stopped', async () => {
    await send('one')
    await sessions.interrupt(sessionId)
    runner.limit(Date.now() + HOUR)
    await until(idle)
    await settled()
    expect(limit()).toBeNull()
  })
})

describe('a sign-in failure', () => {
  /** A turn under way with one message queued behind it, then stopped for want of a login. */
  async function failSignIn({ answered = false } = {}) {
    await send('one')
    await send('two')
    const { turnId, userMessageId } = runner.turns.at(-1) as TurnRequest
    const say = (error?: string) =>
      runner.listeners.onOutput({
        rawPayload: { type: 'assistant', ...(error && { error }) },
        turnId,
        userMessageId,
      })
    if (answered) say()
    say('authentication_failed')
    runner.result(true)
    await until(idle)
    await settled()
  }

  it('holds what’s queued', async () => {
    await failSignIn()
    expect(runner.turns).toHaveLength(1)
    expect(queue()).toEqual(['two'])
  })

  it('sends the same message again with a new runner, then what was held', async () => {
    await failSignIn()
    const first = runner
    await sessions.retryAfterSignIn(sessionId)
    expect(runner).not.toBe(first)
    expect(prompts().at(-1)).toContain('one')
    runner.result()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toContain('two')
  })

  it('asks Claude to carry on if it had started', async () => {
    await failSignIn({ answered: true })
    await sessions.retryAfterSignIn(sessionId)
    expect(prompts().at(-1)).toContain(RESUME_MESSAGE)
  })
})
