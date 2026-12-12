import { join } from 'node:path'
import {
  AGENT_TURN_STARTED,
  type AgentRunner,
  FOLLOW_UP_SETTING,
  pendingMessages,
  type RunnerListeners,
  type TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import type { Usage } from '../usage/usage.ts'
import { createSessionLog, type SessionLog } from './log.ts'
import { createSessionService } from './service.ts'

/**
 * The queue and steering, against a scripted runner: each test
 * decides when a turn ends.
 */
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
    return this.own ?? this.turns.at(-1)?.turnId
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
  /** The turn Claude started by itself, while it runs. */
  own: string | undefined
  /** Claude carries on by itself (a background task finished), as the Claude runner says. */
  ownTurn(turnId = 'own') {
    this.own = turnId
    this.listeners.onTurnStarted?.(turnId)
    this.listeners.onOutput({ rawPayload: { type: 'system', subtype: AGENT_TURN_STARTED }, turnId })
    this.status = 'working'
    this.listeners.onStatus('working')
  }
  /** Ends the turn Claude started by itself with its result. */
  ownResult(isError = false) {
    const turnId = this.own
    this.own = undefined
    this.listeners.onOutput({ rawPayload: { type: 'result', is_error: isError }, turnId })
    this.status = 'idle'
    this.listeners.onStatus('idle', turnId)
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
/** The messages looked through for typed mentions. */
let lookedUp: string[]
/** What was said of turns: to usage, and when one was wrapped up (pull requests read it). */
let turnNews: string[]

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
  lookedUp = []
  turnNews = []
  const usage = {
    turnStarted: (turnId: string) => turnNews.push(`started ${turnId}`),
    turnFinished: (_: unknown, turnId: string, outcome: string) =>
      turnNews.push(`finished ${turnId} ${outcome}`),
  }
  sessions = createSessionService({
    usage: new Proxy(usage, {
      get: (target, name) => target[name as keyof typeof target] ?? (() => {}),
    }) as unknown as Usage,
    onTurnEnd: ({ events }) => turnNews.push(`wrapped up ${events.length} events`),
    db,
    log,
    extensionMention: async () => 'mentioned.md',
    typedMentions: async (_, message) => {
      lookedUp.push(message)
      // While this message is first looked through, a background task finishes.
      if (message === 'just as QA finishes' && lookedUp.indexOf(message) === lookedUp.length - 1)
        runner.ownTurn()
      return []
    },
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

describe('the queue', () => {
  it('queues messages sent while a turn runs, and sends one per turn, in order', async () => {
    expect((await send('one')).state).toBe('sent')
    expect((await send('two')).state).toBe('queued')
    expect((await send('three')).state).toBe('queued')
    expect(queue()).toEqual(['two', 'three'])
    runner.finish()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toBe('two')
    expect(queue()).toEqual(['three'])
    runner.finish()
    await until(() => runner.turns.length === 3)
    expect(prompts().at(-1)).toBe('three')
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    expect(runner.turns).toHaveLength(3)
    // A sent message keeps its queued id.
    const sent = log
      .read(sessionId)
      .filter((e) => e.type === 'userMessage' && e.message === 'two')
      .map((e) => (e.type === 'userMessage' ? [e.id, e.state] : []))
    expect(new Set(sent.map(([id]) => id)).size).toBe(1)
    expect(sent.map(([, state]) => state)).toEqual(['queued', 'sent'])
  })

  it('ignores a stale turn completion: only the latest turn’s end drains', async () => {
    await send('one')
    const first = runner.turns[0]?.turnId
    await send('two')
    runner.finish()
    await until(() => runner.turns.length === 2)
    await send('three')
    // The first turn's end, reported again (late, or twice), sends nothing.
    runner.finish(first)
    await new Promise((r) => setTimeout(r, 50))
    expect(runner.turns).toHaveLength(2)
    expect(queue()).toEqual(['three'])
    runner.finish()
    await until(() => runner.turns.length === 3)
  })

  it('leaves the queue waiting when the user stops the turn', async () => {
    await send('one')
    await send('two')
    await sessions.interrupt(sessionId)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.turns).toHaveLength(1)
    expect(queue()).toEqual(['two'])
  })

  it('sends nothing from a paused queue until it’s resumed', async () => {
    await send('one')
    await send('two')
    await send('three')
    const paused: boolean[] = []
    sessions.subscribe(sessionId, -1, (item) => {
      if (item.kind === 'queue') paused.push(item.paused)
    })
    await sessions.pauseQueue(sessionId, true)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.turns).toHaveLength(1)
    // Kept across a restart.
    expect(db.reads.getSession(sessionId)?.queuePaused).toBe(true)
    // The user can still send one themselves; the rest keep waiting.
    await sessions.steerQueued(sessionId, pendingMessages(log.read(sessionId))[1]?.id as string)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.turns).toHaveLength(2)
    expect(queue()).toEqual(['two'])
    await sessions.pauseQueue(sessionId, false)
    await until(() => runner.turns.length === 3)
    expect(prompts().at(-1)).toBe('two')
    expect(paused).toEqual([false, true, false])
  })

  it('ends a pause when the queue empties, and doesn’t pause an empty one', async () => {
    await sessions.pauseQueue(sessionId, true)
    expect(db.reads.getSession(sessionId)?.queuePaused).toBe(false)
    await send('one')
    const { userMessageId } = await send('two')
    await sessions.pauseQueue(sessionId, true)
    await sessions.cancelQueued(sessionId, userMessageId)
    expect(db.reads.getSession(sessionId)?.queuePaused).toBe(false)
    const next = await send('three')
    await sessions.pauseQueue(sessionId, true)
    await sessions.steerQueued(sessionId, next.userMessageId)
    expect(db.reads.getSession(sessionId)?.queuePaused).toBe(false)
  })

  it('says which files its messages hold: not a cancelled one’s', async () => {
    const file = (name: string) => ({
      kind: 'file' as const,
      path: `.context/attachments/assets/${name}`,
      name,
      size: 1,
    })
    await sessions.send(sessionId, { message: 'one', attachments: [file('a')] })
    await sessions.send(sessionId, { message: 'two', attachments: [file('b')] })
    const third = await sessions.send(sessionId, { message: 'three', attachments: [file('c')] })
    await sessions.cancelQueued(sessionId, third.userMessageId)
    expect(sessions.attachmentPaths(sessionId)).toEqual([file('a').path, file('b').path])
  })

  it('queues while the workspace is set up, and sends once it’s ready', async () => {
    await db.write('updateWorkspace', { id: workspaceId, state: 'setting_up' })
    try {
      expect((await send('early')).state).toBe('queued')
      expect((await send('earlier still')).state).toBe('queued')
    } finally {
      await db.write('updateWorkspace', { id: workspaceId, state: 'ready' })
    }
    expect(await sessions.sendQueued(workspaceId)).toBe(1)
    expect(prompts()).toHaveLength(1)
    expect(prompts()[0]).toContain('early')
    expect(queue()).toEqual(['earlier still'])
  })

  it('keeps plan mode on a queued message, through edits, to its turn', async () => {
    await send('one')
    const { userMessageId } = await sessions.send(sessionId, { message: 'plan it', planMode: true })
    await sessions.editQueued(sessionId, userMessageId, 'plan it well')
    expect(pendingMessages(log.read(sessionId))[0]).toMatchObject({ planMode: true })
    runner.finish()
    await until(() => runner.turns.length === 2)
    expect(runner.turns[1]).toMatchObject({ prompt: 'plan it well', planMode: true })
    expect(runner.turns[0]?.planMode).toBeUndefined()
  })

  it('edits a queued message', async () => {
    await send('one')
    const { userMessageId } = await send('draft')
    await sessions.editQueued(sessionId, userMessageId, 'final')
    expect(queue()).toEqual(['final'])
    runner.finish()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toBe('final')
  })

  it('reorders queued messages', async () => {
    await send('one')
    const b = await send('b')
    const c = await send('c')
    await sessions.moveQueued(sessionId, c.userMessageId, b.userMessageId)
    expect(queue()).toEqual(['c', 'b'])
    await sessions.moveQueued(sessionId, c.userMessageId, undefined)
    expect(queue()).toEqual(['b', 'c'])
    runner.finish()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toBe('b')
  })

  it('cancels a queued message', async () => {
    await send('one')
    const { userMessageId } = await send('never')
    await sessions.cancelQueued(sessionId, userMessageId)
    expect(queue()).toEqual([])
    await expect(sessions.cancelQueued(sessionId, userMessageId)).rejects.toThrow(
      'no longer queued',
    )
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.turns).toHaveLength(1)
  })

  it('steers into the running turn when asked, or by the setting', async () => {
    await send('one')
    const turnId = runner.turns[0]?.turnId
    expect(await send('also this', 'steer')).toMatchObject({ state: 'sent', turnId })
    await db.write('setSetting', { key: FOLLOW_UP_SETTING, value: 'steer' })
    expect(await send('and this')).toMatchObject({ state: 'sent', turnId })
    expect(await send('later', 'queue')).toMatchObject({ state: 'queued' })
    await db.write('setSetting', { key: FOLLOW_UP_SETTING, value: 'queue' })
    expect(runner.steers.map((s) => s.prompt)).toEqual(['also this', 'and this'])
    const steered = log
      .read(sessionId)
      .filter((e) => e.type === 'userMessage' && e.steered)
      .map((e) => (e.type === 'userMessage' ? e.turnId : undefined))
    expect(steered).toEqual([turnId, turnId])
  })

  it('looks for typed mentions once in a steered message', async () => {
    await send('one')
    lookedUp = []
    const attachments = [{ kind: 'file' as const, path: dir.path('a.txt'), name: 'a.txt', size: 1 }]
    await sessions.send(sessionId, { message: 'with a file', attachments, mode: 'steer' })
    expect(lookedUp).toEqual(['with a file'])
  })

  it('promotes a queued message to a steer, or sends it when nothing runs', async () => {
    await send('one')
    const a = await send('a')
    const b = await send('b')
    await sessions.steerQueued(sessionId, a.userMessageId)
    expect(runner.steers.map((s) => s.userMessageId)).toEqual([a.userMessageId])
    expect(queue()).toEqual(['b'])
    // Nothing running: it starts a turn at once.
    await sessions.holdQueued(sessionId, b.userMessageId, true)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await sessions.steerQueued(sessionId, b.userMessageId)
    expect(prompts()).toHaveLength(2)
    expect(prompts().at(-1)).toBe('b')
  })

  it('leaves a promoted message queued when the busy chat has no turn to join', async () => {
    await send('one')
    const { userMessageId } = await send('two')
    // The agent takes no steer, though the chat still shows as working.
    runner.status = 'idle'
    expect(await sessions.steerQueued(sessionId, userMessageId)).toEqual({ turnId: undefined })
    expect(runner.turns).toHaveLength(1)
    expect(queue()).toEqual(['two'])
    runner.finish()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toBe('two')
  })

  it('is busy while Claude carries on by itself, queueing what is sent, then sends it', async () => {
    await send('one')
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    runner.ownTurn()
    await until(() => db.reads.getSession(sessionId)?.status === 'running')
    expect((await send('two')).state).toBe('queued')
    runner.ownResult()
    await until(() => runner.turns.length === 2)
    expect(prompts().at(-1)).toBe('two')
    expect(queue()).toEqual([])
  })

  it('tells subscribers what runs in the background, and forgets it with the runner', async () => {
    await send('one')
    const seen: number[] = []
    sessions.subscribe(sessionId, -1, (item) => {
      if (item.kind === 'background') seen.push(item.tasks.length)
    })
    const task = { id: 'b1', description: 'QA', type: 'local_bash', startedAt: 1 }
    runner.listeners.onBackgroundTasks?.([task])
    // A later subscriber is told on subscribe.
    let late: number | undefined
    sessions.subscribe(sessionId, -1, (item) => {
      if (item.kind === 'background') late = item.tasks.length
    })
    expect(late).toBe(1)
    await sessions.close(sessionId)
    expect(seen).toEqual([0, 1, 0])
  })

  it('waits to restart for a sign-in change while work runs in the background', async () => {
    await send('one')
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    const first = runner
    first.listeners.onBackgroundTasks?.([
      { id: 'b1', description: 'QA', type: 'local_bash', startedAt: 1 },
    ])
    sessions.refreshRunners()
    await send('two')
    expect(runner).toBe(first)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    // Once it's done, the next message starts again with the new sign-in.
    first.listeners.onBackgroundTasks?.([])
    await send('three')
    expect(runner).not.toBe(first)
  })

  it('restarts after a failed sign-in even while work runs in the background', async () => {
    await send('one')
    const first = runner
    first.listeners.onOutput({ rawPayload: { error: 'authentication_failed' }, turnId: 'x' })
    first.listeners.onBackgroundTasks?.([
      { id: 'b1', description: 'QA', type: 'local_bash', startedAt: 1 },
    ])
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await send('two')
    expect(runner).not.toBe(first)
  })

  it('holds a message while it is edited, then sends it on release', async () => {
    await send('one')
    const { userMessageId } = await send('editing')
    await sessions.holdQueued(sessionId, userMessageId, true)
    runner.finish()
    await until(() => db.reads.getSession(sessionId)?.status === 'idle')
    await new Promise((r) => setTimeout(r, 30))
    expect(runner.turns).toHaveLength(1)
    await sessions.editQueued(sessionId, userMessageId, 'edited')
    await sessions.holdQueued(sessionId, userMessageId, false)
    expect(prompts()).toHaveLength(2)
    expect(prompts().at(-1)).toBe('edited')
  })

  it('stops for an archive, keeping what’s queued, and takes nothing more until unarchived', async () => {
    await send('one')
    await send('waiting')
    expect(sessions.workspaceBusy(workspaceId)).toBe(true)
    await db.write('updateWorkspace', { id: workspaceId, state: 'archived', archivedAt: 1 })
    await sessions.stopWorkspace(workspaceId)
    expect(sessions.workspaceBusy(workspaceId)).toBe(false)
    expect(db.reads.getSession(sessionId)?.status).toBe('idle')
    await expect(send('more')).rejects.toThrow('Unarchive')
    await expect(sessions.create(workspaceId)).rejects.toThrow('Unarchive')
    expect(await sessions.sendQueued(workspaceId)).toBe(0)
    expect(queue()).toEqual(['waiting'])
    expect(runner.turns).toHaveLength(1)
  })
})

describe('what’s announced', () => {
  const idle = () => until(() => db.reads.getSession(sessionId)?.status === 'idle')
  const settle = () => new Promise((r) => setTimeout(r, 40))

  it('says a chat finished only once its queue has run dry', async () => {
    await send('one')
    await send('two')
    runner.result()
    await until(() => runner.turns.length === 2)
    await settle()
    expect(announced).toEqual([])
    runner.result()
    await until(() => announced.length === 1)
    expect(announced).toEqual(['finished'])
  })

  describe('when Claude carries on by itself', () => {
    const wake = async () => {
      runner.ownTurn()
      await until(() => db.reads.getSession(sessionId)?.status === 'running')
    }
    const wakeEnds = (isError = false) => runner.ownResult(isError)
    beforeEach(async () => {
      await send('one')
      runner.result()
      await until(() => announced.length === 1)
      announced.length = 0
    })

    it('takes a message sent just as it starts as one sent to a busy chat', async () => {
      const sent = await send('just as QA finishes')
      expect(sent.state).toBe('queued')
      expect(runner.turns).toHaveLength(1)
      wakeEnds()
      // Claude's turn is wrapped up and the message goes next, as after any turn.
      await until(() => runner.turns.length === 2)
      expect(prompts().at(-1)).toBe('just as QA finishes')
      expect(log.turns(sessionId).find((t) => t.turnId === 'own')?.outcome).toBe('completed')
      runner.result()
      await until(() => announced.length === 1)
      expect(announced).toEqual(['finished'])
    })

    it('lifts a usage limit holding the chat, as a message starting a turn does', async () => {
      await db.write('updateSession', {
        id: sessionId,
        usageLimit: { turnId: runner.turns[0]?.turnId as string, autoResume: false },
      })
      await sessions.queue(sessionId, { message: 'later' })
      await wake()
      await until(() => db.reads.getSession(sessionId)?.usageLimit === null)
      wakeEnds()
      await until(() => runner.turns.length === 2)
      expect(prompts().at(-1)).toBe('later')
    })

    it('says it finished', async () => {
      await wake()
      wakeEnds()
      await until(() => announced.length === 1)
      expect(announced).toEqual(['finished'])
    })

    it('counts it as a turn and wraps it up like one', async () => {
      turnNews.length = 0
      await wake()
      wakeEnds()
      await until(() => announced.length === 1)
      // The mark and the result: what pull request linking reads.
      expect(turnNews).toEqual(['started own', 'finished own completed', 'wrapped up 2 events'])
    })

    it('says it failed', async () => {
      await wake()
      wakeEnds(true)
      await until(() => announced.length === 1)
      expect(announced).toEqual(['failed'])
    })

    it('says nothing when the user stopped it, and sends nothing queued', async () => {
      await wake()
      await send('two')
      await sessions.interrupt(sessionId)
      wakeEnds(true)
      await idle()
      await settle()
      expect(announced).toEqual([])
      expect(runner.turns).toHaveLength(1)
    })

    it('is a turn: a message steered in joins it', async () => {
      await wake()
      await sessions.send(sessionId, { message: 'and check the logs', mode: 'steer' })
      wakeEnds()
      await until(() => announced.length === 1)
      const own = log.turns(sessionId).find((t) => t.turnId === 'own')
      expect(own?.outcome).toBe('completed')
      expect(own?.userMessageId).toBeUndefined()
      const steered = log
        .read(sessionId)
        .find((e) => e.type === 'userMessage' && e.message === 'and check the logs')
      expect(steered).toMatchObject({ turnId: 'own', steered: true })
    })

    it('sends what was queued instead, and says so once that finishes', async () => {
      await wake()
      await send('two')
      wakeEnds()
      await until(() => runner.turns.length === 2)
      await settle()
      expect(announced).toEqual([])
      runner.result()
      await until(() => announced.length === 1)
    })
  })

  it('says when a turn failed', async () => {
    await send('one')
    runner.result(true)
    await until(() => announced.length === 1)
    expect(announced).toEqual(['failed'])
  })

  it('says nothing about a turn the user stopped', async () => {
    await send('one')
    await sessions.interrupt(sessionId)
    runner.result(true)
    await idle()
    await settle()
    expect(announced).toEqual([])
  })

  it('says once that the agent is waiting for an answer', async () => {
    await send('one')
    const stop = new AbortController()
    const ask = (requestId: string) =>
      runner.listeners.requestApproval?.(
        {
          kind: 'question',
          requestId,
          toolName: 'AskUserQuestion',
          input: {},
          isEdit: false,
          hasSessionSuggestions: false,
        },
        stop.signal,
      )
    void ask('a')
    void ask('b')
    await until(() => announced.length > 0)
    expect(announced).toEqual(['needs question'])
  })
})
