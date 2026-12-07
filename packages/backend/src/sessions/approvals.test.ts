import { join } from 'node:path'
import type {
  AgentRunner,
  ApprovalRequest,
  ApprovalResponse,
  RunnerListeners,
  SessionStreamItem,
  TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog } from './log.ts'
import { createSessionService } from './service.ts'

/** A runner whose turn asks for approval when the test says, like Claude Code's canUseTool. */
class AskingRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  status: 'idle' | 'working' = 'idle'
  turn: TurnRequest | undefined
  constructor(private readonly listeners: RunnerListeners) {}
  send(turn: TurnRequest) {
    this.turn = turn
    this.status = 'working'
    this.listeners.onStatus('working')
  }
  steer() {
    return undefined
  }
  ask(
    toolName: string,
    abort = new AbortController(),
    kind: ApprovalRequest['kind'] = 'tool',
  ): Promise<ApprovalResponse> {
    const request: ApprovalRequest = {
      kind,
      requestId: `req-${toolName}`,
      toolName,
      input: { command: 'rm -rf build' },
      isEdit: false,
      alwaysAllowRule: `${toolName}(rm -rf build)`,
      hasSessionSuggestions: true,
    }
    return (
      this.listeners.requestApproval?.(request, abort.signal) ??
      Promise.resolve({ kind: 'tool', decision: 'deny' })
    )
  }
  finish() {
    this.status = 'idle'
    this.listeners.onStatus('idle', this.turn?.turnId)
  }
  async interrupt() {}
  close() {}
}

const dir = fixtureDir()
let db: Database
let workspaceId: string

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  const repo = await db.write('createRepo', { name: 'demo', rootPath: dir.path('demo') })
  const workspace = await db.write('createWorkspace', {
    repoId: repo.id,
    name: 'oak',
    branch: 'oak',
    directoryPath: dir.path('oak'),
  })
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  workspaceId = workspace.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

async function setup() {
  let runner: AskingRunner | undefined
  const sessions = createSessionService({
    db,
    log: createSessionLog(db),
    createRunner: async (_, listeners) => {
      runner = new AskingRunner(listeners)
      return runner
    },
  })
  const session = await sessions.create(workspaceId)
  const items: SessionStreamItem[] = []
  sessions.subscribe(session.id, -1, (item) => items.push(item))
  await sessions.send(session.id, { message: 'clean up' })
  const pending = () =>
    items.filter((i) => i.kind === 'approvals').at(-1) as
      | Extract<SessionStreamItem, { kind: 'approvals' }>
      | undefined
  const status = () => db.reads.getSession(session.id)?.status
  return { sessions, session, runner: runner as AskingRunner, pending, status }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 3000 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
  expect(check()).toBe(true)
}

describe('tool approvals in the session service', () => {
  it('shows a pending approval, waits for the user, and passes on the answer', async () => {
    const { sessions, session, runner, pending, status } = await setup()
    expect(pending()?.pending).toEqual([])
    const answer = runner.ask('Bash')
    await until(() => pending()?.pending.length === 1)
    expect(pending()?.pending[0]).toMatchObject({ requestId: 'req-Bash', toolName: 'Bash' })
    await until(() => status() === 'waiting_for_user')

    // A late subscriber sees it too.
    const late: SessionStreamItem[] = []
    sessions.subscribe(session.id, -1, (item) => late.push(item))
    expect(late.find((i) => i.kind === 'approvals')).toMatchObject({
      pending: [{ requestId: 'req-Bash' }],
    })

    // An answer of the wrong kind is refused.
    expect(() =>
      sessions.resolveApproval(session.id, 'req-Bash', { kind: 'plan', approved: true }),
    ).toThrow('needs a tool answer')
    sessions.resolveApproval(session.id, 'req-Bash', { kind: 'tool', decision: 'always_allow' })
    expect(await answer).toEqual({ kind: 'tool', decision: 'always_allow' })
    await until(() => pending()?.pending.length === 0)
    await until(() => status() === 'running')
    expect(() =>
      sessions.resolveApproval(session.id, 'req-Bash', { kind: 'tool', decision: 'allow' }),
    ).toThrow('no longer pending')
    runner.finish()
    await until(() => status() === 'idle')
  })

  it('abandons pending approvals when the user stops the turn', async () => {
    const { sessions, session, runner, pending, status } = await setup()
    const answer = runner.ask('Write')
    const plan = runner.ask('ExitPlanMode', new AbortController(), 'plan')
    const question = runner.ask('AskUserQuestion', new AbortController(), 'question')
    await until(() => status() === 'waiting_for_user')
    await sessions.interrupt(session.id)
    expect(await answer).toEqual({ kind: 'tool', decision: 'deny' })
    expect(await plan).toEqual({ kind: 'plan', approved: false })
    expect(await question).toEqual({ kind: 'question', answers: null })
    await until(() => pending()?.pending.length === 0)
    runner.finish()
    await until(() => status() === 'idle')
  })

  it('abandons one Claude Code gave up on', async () => {
    const { runner, pending } = await setup()
    const abort = new AbortController()
    const answer = runner.ask('Bash', abort)
    await until(() => pending()?.pending.length === 1)
    abort.abort()
    expect(await answer).toEqual({ kind: 'tool', decision: 'deny' })
    await until(() => pending()?.pending.length === 0)
    runner.finish()
  })
})

describe('what the session service remembers about a chat', () => {
  it('drops approvals once the last one settles', async () => {
    const { sessions, session, runner, status } = await setup()
    const first = runner.ask('Bash')
    const second = runner.ask('Write')
    sessions.resolveApproval(session.id, 'req-Bash', { kind: 'tool', decision: 'allow' })
    await first
    expect(sessions.remembered(session.id)).toContain('approvals')
    sessions.resolveApproval(session.id, 'req-Write', { kind: 'tool', decision: 'allow' })
    await second
    expect(sessions.remembered(session.id)).not.toContain('approvals')
    runner.finish()
    await until(() => status() === 'idle')
  })

  it('keeps nothing once a chat is closed and nobody is subscribed', async () => {
    const { sessions, session, runner, status } = await setup()
    const stops = [
      sessions.subscribe(session.id, -1, () => {}),
      sessions.subscribe(session.id, -1, () => {}),
    ]
    runner.finish()
    await until(() => status() === 'idle')
    await sessions.close(session.id)
    for (const stop of stops) stop()
    // `setup` has a subscriber of its own, which stays.
    await until(() => sessions.remembered(session.id).join() === 'subscribers')

    const empty = await sessions.create(workspaceId)
    const stop = sessions.subscribe(empty.id, -1, () => {})
    await sessions.close(empty.id, { discard: true })
    stop()
    expect(sessions.remembered(empty.id)).toEqual([])
  })
})
