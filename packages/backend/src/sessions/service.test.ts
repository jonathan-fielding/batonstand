import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ClaudeRunner, type RecordedTurn, recordedQuery } from '@batonstand/agent-claude'
import {
  type CopilotModels,
  deriveTurns,
  GENERAL_PROMPT_SETTING,
  isPersistedAgentPayload,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  ProtocolError,
  type SessionStreamItem,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog, type SessionLog } from './log.ts'
import { BACKEND_RESTARTED, createSessionService, type RunnerFactory } from './service.ts'

const turns: RecordedTurn[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../agent-claude/src/fixtures/claude-session.json'),
    'utf8',
  ),
).turns

const dir = fixtureDir()
let db: Database
let log: SessionLog
let workspaceId: string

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
  await db.write('updateWorkspace', { id: workspace.id, state: 'ready' })
  workspaceId = workspace.id
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

/** Sessions whose runner replays the recorded session. */
function service(
  createRunner?: RunnerFactory,
  onFirstMessage?: Parameters<typeof createSessionService>[0]['onFirstMessage'],
) {
  return createSessionService({
    db,
    log,
    onFirstMessage,
    createRunner:
      createRunner ??
      (async ({ session }, listeners) =>
        new ClaudeRunner(
          {
            cwd: '/workspace',
            resume: session.harnessSessionId ?? undefined,
            query: recordedQuery(turns, { loop: true }).fake,
          },
          listeners,
        )),
  })
}

/** Collects stream items until the session is idle after a turn. */
function watch(sessions: ReturnType<typeof service>, sessionId: string, afterIndex = -1) {
  const items: SessionStreamItem[] = []
  let idle: () => void = () => {}
  const stop = sessions.subscribe(sessionId, afterIndex, (item) => {
    items.push(item)
    if (
      item.kind === 'status' &&
      item.status === 'idle' &&
      items.some((i) => i.kind === 'status' && i.status === 'running')
    )
      idle()
  })
  const untilIdle = () => new Promise<void>((resolve) => (idle = resolve))
  const indexes = () =>
    items.flatMap((i) =>
      i.kind === 'event'
        ? [i.event.sessionIndex]
        : i.kind === 'events'
          ? i.events.map((event) => event.sessionIndex)
          : [],
    )
  return { items, stop, untilIdle, indexes }
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i)

describe('session service', () => {
  it('has the agent ask before web pages once an extension has sent a message', async () => {
    let askBeforeWeb = () => false
    const sessions = service(async (context, listeners) => {
      askBeforeWeb = context.askBeforeWeb
      return new ClaudeRunner(
        { cwd: '/workspace', query: recordedQuery(turns, { loop: true }).fake },
        listeners,
      )
    })
    const { id } = await sessions.create(workspaceId)
    const said = watch(sessions, id)
    await sessions.send(id, { message: 'Mine' })
    await said.untilIdle()
    expect(askBeforeWeb()).toBe(false)
    await sessions.send(id, { message: 'Theirs', senderExtension: 'acme-tracker' })
    expect(askBeforeWeb()).toBe(true)
    await said.untilIdle()
    // Its words are still there for the replies.
    await sessions.send(id, { message: 'And mine again' })
    expect(askBeforeWeb()).toBe(true)
    await said.untilIdle()
    said.stop()
  })

  it('has it ask them once the agent has used an extension’s tool', async () => {
    let askBeforeWeb = () => false
    const use = (name: string) => ({
      turnId: 't',
      prompt: 'go',
      messages: [
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: 'u', name, input: {} }] },
        },
        { type: 'result', subtype: 'success', is_error: false, result: 'ok' },
      ],
    })
    const scripted = recordedQuery(
      [use('mcp__github__list_issues'), use('mcp__ext_tracker_abc123__find')] as never,
      { freshIds: true },
    )
    const sessions = service(async (context, listeners) => {
      askBeforeWeb = context.askBeforeWeb
      return new ClaudeRunner({ cwd: '/workspace', query: scripted.fake }, listeners)
    })
    const { id } = await sessions.create(workspaceId)
    const said = watch(sessions, id)
    await sessions.send(id, { message: 'Mine' })
    await said.untilIdle()
    expect(askBeforeWeb()).toBe(false)
    await sessions.send(id, { message: 'Again' })
    await said.untilIdle()
    expect(askBeforeWeb()).toBe(true)
    said.stop()
  })

  it('stores a turn and streams every stored event once, in order, with the status', async () => {
    const sessions = service()
    const session = await sessions.create(workspaceId)
    const live = watch(sessions, session.id)
    const done = live.untilIdle()
    await sessions.send(session.id, { message: 'make hello.txt' })
    await done

    const stored = log.read(session.id)
    expect(live.indexes()).toEqual(range(stored.length))
    // The streaming deltas weren't stored; the user message, assistant messages and result were.
    expect(stored[0]).toMatchObject({
      type: 'userMessage',
      message: 'make hello.txt',
      state: 'sent',
    })
    expect(
      stored.some(
        (e) => e.type === 'agent' && (e.rawPayload as { type: string }).type === 'assistant',
      ),
    ).toBe(true)
    expect(deriveTurns(stored).map((t) => t.outcome)).toEqual(['completed'])
    // Every message worth keeping is stored, tool results included.
    const kept = turns[0]?.messages.filter((m) => isPersistedAgentPayload(m)) ?? []
    expect(stored.flatMap((e) => (e.type === 'agent' ? [e.rawPayload] : []))).toEqual(kept)
    expect(
      live.items.filter((i) => i.kind === 'status').map((i) => (i as { status: string }).status),
    ).toEqual(['idle', 'running', 'idle'])
    expect(db.reads.getSession(session.id)?.harnessSessionId).toBe(
      '11111111-1111-4111-8111-000000000001',
    )
    live.stop()
  })

  it('passes the chosen model and effort to Claude Code and records the model', async () => {
    const replay = recordedQuery(turns, { loop: true })
    const sessions = service(
      async (_, listeners) =>
        new ClaudeRunner({ cwd: '/workspace', query: replay.fake }, listeners),
    )
    const session = await sessions.create(workspaceId)
    const live = watch(sessions, session.id)
    const done = live.untilIdle()
    await sessions.send(session.id, { message: 'hi', model: 'claude-haiku-5-5', effort: 'low' })
    await done
    expect(replay.runs[0]?.options).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
    expect(db.reads.getSession(session.id)?.model).toBe('claude-haiku-5-5')
    live.stop()
  })

  it('gives the agent the enriched message and keeps the user’s own text in the log', async () => {
    const replay = recordedQuery(turns, { loop: true })
    const sessions = service(
      async (_, listeners) =>
        new ClaudeRunner({ cwd: '/workspace', query: replay.fake }, listeners),
    )
    await db.write('setSetting', { key: GENERAL_PROMPT_SETTING, value: 'Be brief.' })
    const session = await sessions.create(workspaceId)
    for (const message of ['first', 'second']) {
      const live = watch(sessions, session.id)
      const done = live.untilIdle()
      await sessions.send(session.id, { message })
      await done
      live.stop()
    }
    const prompts = replay.runs[0]?.prompts.map((p) => p.message.content as string) ?? []
    expect(prompts[0]).toMatch(/^<system_instruction>\nYou are working in Batonstand/)
    expect(prompts[0]).toContain(`Your workspace is ${dir.path('oak')}`)
    expect(prompts[0]).toMatch(/\n\nfirst\n\n<user-preferences>\nBe brief.\n<\/user-preferences>$/)
    expect(prompts[1]).toBe('second')
    const typed = log.read(session.id).flatMap((e) => (e.type === 'userMessage' ? [e.message] : []))
    expect(typed).toEqual(['first', 'second'])
    await db.write('setSetting', { key: GENERAL_PROMPT_SETTING, value: '' })
  })

  it('gives a command at the start of its text, and tells a cleared agent where it is', async () => {
    const replay = recordedQuery(turns, { loop: true, freshIds: true })
    const sessions = service(
      async (_, listeners) =>
        new ClaudeRunner({ cwd: '/workspace', query: replay.fake }, listeners),
    )
    const session = await sessions.create(workspaceId)
    for (const message of ['/context', 'hello', '/clear', 'again']) {
      const live = watch(sessions, session.id)
      const done = live.untilIdle()
      await sessions.send(session.id, { message })
      await done
      live.stop()
    }
    const [first, second, third, fourth] =
      replay.runs[0]?.prompts.map((p) => p.message.content) ?? []
    const told = expect.stringContaining('You are working in Batonstand')
    expect(first).toEqual([
      { type: 'text', text: told },
      { type: 'text', text: '/context' },
    ])
    expect(second).toBe('hello')
    expect(third).toBe('/clear')
    expect(fourth).toEqual(told)
  })

  it('queues a command sent to steer a running turn', async () => {
    const sessions = service(
      async (_, listeners) =>
        new ClaudeRunner(
          { cwd: '/workspace', query: recordedQuery(turns, { loop: true, delayMs: 20 }).fake },
          listeners,
        ),
    )
    const session = await sessions.create(workspaceId)
    await sessions.send(session.id, { message: 'hello' })
    const sent = await sessions.send(session.id, { message: '/context', mode: 'steer' })
    expect(sent.state).toBe('queued')
    await expect(sessions.steerQueued(session.id, sent.userMessageId)).rejects.toThrow(
      'can’t join a running turn',
    )
    await sessions.closeAll()
  })

  it('starts a fresh runner for the next turn after the sign-in changes', async () => {
    let created = 0
    const sessions = service(async (_, listeners) => {
      created++
      return new ClaudeRunner(
        { cwd: '/workspace', query: recordedQuery(turns, { loop: true, freshIds: true }).fake },
        listeners,
      )
    })
    const session = await sessions.create(workspaceId)
    const send = async (message: string) => {
      const live = watch(sessions, session.id)
      const done = live.untilIdle()
      await sessions.send(session.id, { message })
      await done
      live.stop()
    }
    await send('one')
    await send('two')
    expect(created).toBe(1)
    sessions.refreshRunners()
    await send('three')
    expect(created).toBe(2)
    // The new runner's turn was stored and finished like the others.
    expect(deriveTurns(log.read(session.id)).map((t) => t.outcome)).toEqual([
      'completed',
      'completed',
      'completed',
    ])
    await sessions.closeAll()
  })

  it('queues a message and sends it later under the same id, once', async () => {
    const replay = recordedQuery(turns, { loop: true })
    const sessions = service(
      async (_, listeners) =>
        new ClaudeRunner({ cwd: '/workspace', query: replay.fake }, listeners),
    )
    const session = await sessions.create(workspaceId)
    const { userMessageId } = await sessions.queue(session.id, {
      message: 'first task',
      model: 'claude-haiku-5-5',
    })
    expect(replay.runs).toHaveLength(0)
    const live = watch(sessions, session.id)
    const done = live.untilIdle()
    expect(await sessions.sendQueued(workspaceId)).toBe(1)
    await done
    live.stop()
    expect(await sessions.sendQueued(workspaceId)).toBe(0)

    const messages = log
      .read(session.id)
      .flatMap((e) =>
        e.type === 'userMessage' ? [{ id: e.id, state: e.state, model: e.model }] : [],
      )
    expect(messages).toEqual([
      { id: userMessageId, state: 'queued', model: 'claude-haiku-5-5' },
      { id: userMessageId, state: 'sent', model: 'claude-haiku-5-5' },
    ])
    expect(replay.runs[0]?.options.model).toBe('claude-haiku-5-5')
    expect(deriveTurns(log.read(session.id)).map((t) => t.outcome)).toEqual(['completed'])
  })

  it('reports only each session’s first sent message, for naming', async () => {
    const firsts: string[] = []
    const sessions = service(undefined, ({ session, message }) =>
      firsts.push(`${session.id}:${message}`),
    )
    const session = await sessions.create(workspaceId)
    for (const message of ['one', 'two']) {
      const live = watch(sessions, session.id)
      const done = live.untilIdle()
      await sessions.send(session.id, { message })
      await done
      live.stop()
    }
    expect(firsts).toEqual([`${session.id}:one`])
  })

  it('catches a late subscriber up from its index, without repeats, while events keep coming', async () => {
    const sessions = service()
    const session = await sessions.create(workspaceId)
    const early = watch(sessions, session.id)
    const done = early.untilIdle()
    await sessions.send(session.id, { message: 'first' })
    // Joins mid-turn, having seen indexes up to 1.
    await new Promise((resolve) => setTimeout(resolve, 5))
    const late = watch(sessions, session.id, 1)
    await done
    const total = log.read(session.id).length
    expect(early.indexes()).toEqual(range(total))
    expect(late.indexes()).toEqual(range(total).slice(2))
  })

  it('replays a long chat in batches, with no gap or repeat', async () => {
    const sessions = service()
    const session = await sessions.create(workspaceId)
    await log.append(
      session.id,
      range(1201).map((i) => ({
        type: 'userMessage',
        eventId: `event-${i}`,
        id: `message-${i}`,
        message: 'hi',
        state: 'queued',
      })),
    )

    const late = watch(sessions, session.id, 0)
    late.stop()
    const sizes = late.items.flatMap((i) => (i.kind === 'events' ? [i.events.length] : []))
    expect(sizes).toEqual([500, 500, 200])
    expect(late.indexes()).toEqual(range(1201).slice(1))
  })

  it('ends a turn left running by a restart with an error, and goes idle', async () => {
    const sessions = service()
    const session = await sessions.create(workspaceId)
    // As if the backend died mid-turn: a sent message, some output, no result.
    await log.append(session.id, [
      {
        type: 'userMessage',
        eventId: 'u1',
        id: 'm1',
        message: 'long job',
        state: 'sent',
        turnId: 't1',
      },
      {
        type: 'agent',
        eventId: 'a1',
        turnId: 't1',
        rawPayload: { type: 'assistant', message: { content: [] } },
      },
    ])
    await log.setStatus(session.id, 'running')

    const restarted = service()
    expect(await restarted.recoverInterrupted()).toBeGreaterThanOrEqual(1)
    const events = log.read(session.id)
    expect(events.map((e) => e.sessionIndex)).toEqual([0, 1, 2])
    expect(events[2]).toMatchObject({
      turnId: 't1',
      rawPayload: { is_error: true, errors: [BACKEND_RESTARTED] },
    })
    expect(deriveTurns(events).map((t) => t.outcome)).toEqual(['failed'])
    expect(db.reads.getSession(session.id)?.status).toBe('idle')
  })

  it('doesn’t store the message when the agent can’t start', async () => {
    const sessions = service(async () => {
      throw new ProtocolError('agent_unavailable', 'Claude Code isn’t installed.')
    })
    const session = await sessions.create(workspaceId)
    await expect(sessions.send(session.id, { message: 'hi' })).rejects.toMatchObject({
      code: 'agent_unavailable',
    })
    expect(log.read(session.id)).toEqual([])
    expect(db.reads.getSession(session.id)?.status).toBe('idle')
  })

  it('opens a chat nobody chose a model for with what new chats start with', async () => {
    const sessions = service()
    const session = await sessions.create(workspaceId)
    expect(sessions.openingChoice(session.id)).toEqual({})
    await db.write('setSetting', { key: NEW_CHAT_MODEL_SETTING, value: 'claude-sonnet-5-5' })
    await db.write('setSetting', { key: NEW_CHAT_EFFORT_SETTING, value: 'low' })
    expect(sessions.openingChoice(session.id)).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'low',
    })
    // One made with a model keeps it.
    const made = await sessions.create(workspaceId, { model: 'claude-haiku-5-5' })
    expect(sessions.openingChoice(made.id)).toMatchObject({ model: 'claude-haiku-5-5' })
    // Once something is said, the chat is left as it is.
    await sessions.queue(session.id, { message: 'hi' })
    expect(sessions.openingChoice(session.id)).toEqual({})
  })

  it('queues a message while the workspace is set up, and refuses one if setup failed', async () => {
    const repo = await db.write('createRepo', { name: 'other', rootPath: dir.path('other') })
    const pending = await db.write('createWorkspace', {
      repoId: repo.id,
      name: 'elm',
      branch: 'elm',
      directoryPath: dir.path('elm'),
    })
    const sessions = service()
    const session = await sessions.create(pending.id)
    expect(await sessions.send(session.id, { message: 'hi' })).toMatchObject({ state: 'queued' })
    await db.write('updateWorkspace', { id: pending.id, state: 'failed' })
    await expect(sessions.send(session.id, { message: 'hi' })).rejects.toMatchObject({
      code: 'invalid_input',
    })
  })
})

describe('the default model', () => {
  const withProbe = (probeDefaultModel: () => Promise<string | undefined>) =>
    createSessionService({
      db,
      log,
      createRunner: async () => undefined as never,
      probeDefaultModel,
    })

  it('is asked of Claude Code once, saved, and asked again after a sign-in change', async () => {
    let asked = 0
    const sessions = withProbe(async () => `claude-model-${++asked}`)
    expect(await sessions.defaultModel()).toBe('claude-model-1')
    expect(await sessions.defaultModel()).toBe('claude-model-1')
    expect(asked).toBe(1)
    sessions.refreshRunners()
    expect(await sessions.defaultModel()).toBe('claude-model-2')
  })

  it('keeps the one saved before when Claude Code can’t be asked', async () => {
    const sessions = withProbe(async () => {
      throw new Error('Claude Code isn’t installed')
    })
    expect(await sessions.defaultModel()).toBe('claude-model-2')
  })
})

describe('the agent of a chat', () => {
  const sessions = () =>
    createSessionService({ db, log, createRunner: async () => undefined as never })

  it('is Claude Code unless Settings names another for new chats', async () => {
    const service = sessions()
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'claude' })
    expect((await service.create(workspaceId)).agentType).toBe('claude')
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'copilot' })
    const made = await service.create(workspaceId)
    expect(made.agentType).toBe('copilot')
    // A chat keeps its agent when the setting changes.
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'claude' })
    expect(service.list(workspaceId).find((s) => s.id === made.id)?.agentType).toBe('copilot')
    // A value that isn't an agent is ignored.
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'nonsense' })
    expect((await service.create(workspaceId)).agentType).toBe('claude')
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'claude' })
  })

  it('starts a chat with the model of the agent it was made with, and no other’s', async () => {
    const service = sessions()
    await db.write('setSetting', { key: NEW_CHAT_MODEL_SETTING, value: 'gpt-5' })
    await db.write('setSetting', { key: NEW_CHAT_EFFORT_SETTING, value: 'low' })
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'copilot' })
    const copilot = await service.create(workspaceId)
    expect(service.openingChoice(copilot.id)).toEqual({ model: 'gpt-5', effort: 'low' })
    // The setting now names a Claude model: the Copilot chat starts with its own default.
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'claude' })
    await db.write('setSetting', { key: NEW_CHAT_MODEL_SETTING, value: 'claude-sonnet-5-5' })
    expect(service.openingChoice(copilot.id)).toEqual({ effort: 'low' })
    const claude = await service.create(workspaceId)
    expect(service.openingChoice(claude.id)).toMatchObject({ model: 'claude-sonnet-5-5' })
  })

  it('lets an empty chat change agent, and no other', async () => {
    const service = sessions()
    const made = await service.create(workspaceId, { agent: 'claude' })
    expect((await service.setAgent(made.id, 'copilot')).agentType).toBe('copilot')
    expect(service.list(workspaceId).find((s) => s.id === made.id)?.agentType).toBe('copilot')
    await service.queue(made.id, { message: 'hello' })
    await expect(service.setAgent(made.id, 'claude')).rejects.toMatchObject({
      code: 'invalid_input',
    })
  })

  it('can’t be rewound in a Copilot chat', async () => {
    const service = sessions()
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'copilot' })
    const copilot = await service.create(workspaceId)
    await db.write('setSetting', { key: NEW_CHAT_AGENT_SETTING, value: 'claude' })
    await expect(service.rewind(copilot.id, 'any', { resetFiles: false })).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('Rewinding'),
    })
  })
})

describe('the Copilot models', () => {
  const withProbe = (probeCopilotModels?: () => Promise<CopilotModels>) =>
    createSessionService({
      db,
      log,
      createRunner: async () => undefined as never,
      probeCopilotModels,
    })

  it('are asked of Copilot once and kept for a while', async () => {
    let asked = 0
    const service = withProbe(async () => ({
      models: [{ id: `m${++asked}`, label: 'M' }],
      problem: null,
      executable: '/bin/copilot',
    }))
    expect((await service.copilotModels()).models[0]?.id).toBe('m1')
    expect((await service.copilotModels()).models[0]?.id).toBe('m1')
    expect(asked).toBe(1)
    expect((await service.copilotModels(true)).models[0]?.id).toBe('m2')
  })

  it('come with the reason when Copilot can’t be asked, and are asked again next time', async () => {
    let fail = true
    const service = withProbe(async () => {
      if (fail) throw new Error('GitHub Copilot isn’t signed in.')
      return { models: [{ id: 'm', label: 'M' }], problem: null, executable: null }
    })
    expect(await service.copilotModels()).toEqual({
      models: [],
      problem: 'GitHub Copilot isn’t signed in.',
      executable: null,
    })
    fail = false
    expect((await service.copilotModels()).models).toHaveLength(1)
  })

  it('are warmed once, shared by who ask meanwhile, and kept for an hour', async () => {
    let asked = 0
    const service = withProbe(async () => {
      asked++
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { models: [{ id: 'm', label: 'M' }], problem: null, executable: '/bin/copilot' }
    })
    service.warmCopilotModels()
    service.warmCopilotModels()
    const [one, two] = await Promise.all([service.copilotModels(), service.copilotModels()])
    expect(one).toEqual(two)
    expect(asked).toBe(1)
    service.warmCopilotModels()
    await service.copilotModels()
    expect(asked).toBe(1)
  })

  it('aren’t warmed again at once when Copilot has a problem', async () => {
    let asked = 0
    const service = withProbe(async () => {
      asked++
      return { models: [], problem: 'GitHub Copilot isn’t signed in.', executable: '/bin/copilot' }
    })
    service.warmCopilotModels()
    await service.copilotModels()
    service.warmCopilotModels()
    await service.copilotModels()
    expect(asked).toBe(2) // the warm one, then the call; the second warm held off
  })

  it('are none when there is nothing to ask', async () => {
    expect((await withProbe().copilotModels()).problem).toMatch(/isn’t available/)
  })
})
