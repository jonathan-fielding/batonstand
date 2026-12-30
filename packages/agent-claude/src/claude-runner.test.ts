import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HookInput, query } from '@anthropic-ai/claude-agent-sdk'
import type { RunnerOutput, RunnerStatus, TurnRequest } from '@batonstand/protocol'
import { deriveTurns, type StoredSessionEvent } from '@batonstand/protocol'
import { describe, expect, it, vi } from 'vitest'
import { ClaudeRunner, type ClaudeRunnerOptions, editSandbox } from './claude-runner.ts'
import { type RecordedTurn, recordedQuery } from './recorded-query.ts'

/** A real session (see the fixture's description): t1 and t2 in one process, t3 resumed. */
const recording: { turns: RecordedTurn[] } = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures/claude-session.json'), 'utf8'),
)
const HARNESS_SESSION = '11111111-1111-4111-8111-000000000001'

/** A runner plus everything it reported. */
function harness(options: Partial<ClaudeRunnerOptions> & { query: typeof query }) {
  const outputs: RunnerOutput[] = []
  const statuses: RunnerStatus[] = []
  const harnessIds: string[] = []
  const ended: string[] = []
  const defaultModels: string[] = []
  let idle: () => void = () => {}
  const runner = new ClaudeRunner(
    { cwd: '/workspace', ...options },
    {
      onOutput: (output) => outputs.push(output),
      onStatus: (status, endedTurnId) => {
        statuses.push(status)
        if (endedTurnId) ended.push(endedTurnId)
        if (status === 'idle') idle()
      },
      onHarnessSessionId: (id) => harnessIds.push(id),
      onDefaultModel: (model) => defaultModels.push(model),
    },
  )
  const untilIdle = () => new Promise<void>((resolve) => (idle = resolve))
  const turn = async (request: Omit<TurnRequest, 'userMessageId'>) => {
    const done = untilIdle()
    runner.send({ userMessageId: `m-${request.turnId}`, ...request })
    await done
  }
  return { runner, outputs, statuses, harnessIds, ended, defaultModels, turn, untilIdle }
}

const turnRequest = (recorded: RecordedTurn) => ({
  turnId: recorded.turnId,
  prompt: recorded.prompt,
  model: 'claude-haiku-5-5',
  effort: 'low' as const,
})

/** Runner outputs as they would be stored, for deriving turns. */
const asStored = (outputs: RunnerOutput[]) =>
  outputs.map(
    (output, sessionIndex) =>
      ({
        type: 'agent',
        eventId: `e${sessionIndex}`,
        sessionIndex,
        receivedAt: 0,
        revertedAt: null,
        ...output,
      }) as StoredSessionEvent,
  )

describe('ClaudeRunner against a recorded SDK stream', () => {
  const [t1, t2, t3] = recording.turns as [RecordedTurn, RecordedTurn, RecordedTurn]

  it('resumes a rewound session at the message to keep, until the agent answers', async () => {
    const { fake, runs } = recordedQuery([t1, t2, t3], { delayMs: 0 })
    const { runner, turn } = harness({ query: fake, resume: HARNESS_SESSION, resumeAt: 'keep' })
    await turn(turnRequest(t1))
    expect(runs[0]?.options).toMatchObject({ resume: HARNESS_SESSION, resumeSessionAt: 'keep' })
    // A new model restarts the harness: the whole conversation by now.
    await turn({ ...turnRequest(t2), model: 'claude-sonnet-5-5' })
    expect(runs[1]?.options.resume).toBe(HARNESS_SESSION)
    expect(runs[1]?.options.resumeSessionAt).toBeUndefined()
    runner.close()
  })

  it('reports the model Claude Code picks for a new conversation with none chosen', async () => {
    const { fake } = recordedQuery([t1], { delayMs: 0 })
    const { runner, defaultModels, turn } = harness({ query: fake })
    await turn({ ...turnRequest(t1), model: undefined })
    expect(defaultModels).toEqual(['claude-haiku-5-5'])
    runner.close()
  })

  it('learns no default from a chosen model, or from a resumed conversation', async () => {
    const { fake } = recordedQuery([t1, t2], { delayMs: 0 })
    const { runner, defaultModels, turn } = harness({ query: fake })
    await turn(turnRequest(t1))
    // Leaving the model to Claude Code restarts it, resuming: it keeps the model it had.
    await turn({ ...turnRequest(t2), model: undefined })
    expect(defaultModels).toEqual([])
    runner.close()
  })

  it('steers a message into the running turn: it joins at the next tool result', async () => {
    const { fake, runs } = recordedQuery([t1, t2], { delayMs: 2 })
    const { runner, outputs, ended, untilIdle } = harness({ query: fake })
    expect(runner.steer({ userMessageId: 's', prompt: 'too early' })).toBeUndefined()
    const done = untilIdle()
    runner.send({ userMessageId: 'm', ...turnRequest(t1) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(runner.steer({ userMessageId: 's', prompt: 'also do this' })).toBe(t1.turnId)
    await done
    expect(runs[0]?.steered).toHaveLength(1)
    expect(runs[0]?.prompts).toHaveLength(1)
    expect(
      outputs.filter((o) => (o.rawPayload as { type: string }).type === 'result'),
    ).toHaveLength(1)
    expect(new Set(outputs.map((o) => o.turnId))).toEqual(new Set([t1.turnId]))
    expect(ended).toEqual([t1.turnId])
  })

  it('keeps a steer that came too late in the same turn: it runs after the result', async () => {
    // t2 has no tool use, so the steer can't join it; Claude Code runs it next.
    const { fake, runs } = recordedQuery([t2, t2], { delayMs: 2 })
    const { runner, outputs, ended, untilIdle } = harness({ query: fake })
    const done = untilIdle()
    runner.send({ userMessageId: 'm', ...turnRequest(t2) })
    await new Promise((resolve) => setTimeout(resolve, 5))
    runner.steer({ userMessageId: 's', prompt: 'and one more thing' })
    await done
    expect(runs[0]?.prompts).toHaveLength(2)
    const results = outputs.filter((o) => (o.rawPayload as { type: string }).type === 'result')
    expect(results.map((o) => o.turnId)).toEqual([t2.turnId, t2.turnId])
    expect(ended).toEqual([t2.turnId])
  })

  it('runs turns through one long-lived query, tagging every message with its turn', async () => {
    const { fake, runs } = recordedQuery([t1, t2])
    const { outputs, statuses, harnessIds, turn } = harness({
      query: fake,
      executablePath: '/bin/claude',
    })
    await turn(turnRequest(t1))
    await turn(turnRequest(t2))

    expect(runs).toHaveLength(1)
    expect(runs[0]?.prompts.map((p) => [p.message.content, p.origin])).toEqual([
      [t1.prompt, { kind: 'human' }],
      [t2.prompt, { kind: 'human' }],
    ])
    expect(outputs.map((o) => o.turnId)).toEqual([
      ...t1.messages.map(() => 't1'),
      ...t2.messages.map(() => 't2'),
    ])
    expect(outputs.every((o) => o.userMessageId === `m-${o.turnId}`)).toBe(true)
    expect(statuses).toEqual(['working', 'idle', 'working', 'idle'])
    expect(harnessIds).toEqual([HARNESS_SESSION])

    // The stored stream has the two turns, each ended by its own result.
    const turns = deriveTurns([
      {
        type: 'userMessage',
        eventId: 'u1',
        id: 'm-t1',
        message: t1.prompt,
        state: 'sent',
        turnId: 't1',
        sessionIndex: -2,
        receivedAt: 0,
        revertedAt: null,
      },
      {
        type: 'userMessage',
        eventId: 'u2',
        id: 'm-t2',
        message: t2.prompt,
        state: 'sent',
        turnId: 't2',
        sessionIndex: -1,
        receivedAt: 0,
        revertedAt: null,
      },
      ...asStored(outputs),
    ])
    expect(turns.map((t) => [t.turnId, t.outcome])).toEqual([
      ['t1', 'completed'],
      ['t2', 'completed'],
    ])
  })

  it('starts Claude Code with the session’s settings', async () => {
    const { fake, runs } = recordedQuery([t1])
    const { turn } = harness({
      query: fake,
      cwd: '/workspace',
      additionalDirectories: ['/shared'],
      executablePath: '/bin/claude',
      env: { PATH: '/usr/bin' },
    })
    await turn(turnRequest(t1))
    expect(runs[0]?.options).toMatchObject({
      cwd: '/workspace',
      additionalDirectories: ['/shared'],
      model: 'claude-haiku-5-5',
      effort: 'low',
      thinking: { type: 'adaptive', display: 'summarized' },
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      permissionMode: 'bypassPermissions',
      maxTurns: 1000,
      pathToClaudeCodeExecutable: '/bin/claude',
      env: { PATH: '/usr/bin' },
      resume: undefined,
    })
  })

  it('lets Claude Code read folders it may not edit, and refuses edits there', async () => {
    const { fake, runs } = recordedQuery([t1])
    const { turn } = harness({
      query: fake,
      cwd: '/workspace',
      additionalDirectories: ['/shared'],
      readOnlyDirectories: ['/copies/billing-api'],
    })
    await turn(turnRequest(t1))
    const options = runs[0]?.options
    expect(options?.additionalDirectories).toEqual(['/shared', '/copies/billing-api'])
    // The edit sandbox hook is given the folders it may write to, and those it only reads.
    const hooks = options?.hooks?.PreToolUse?.flatMap((entry) => (entry.matcher ? entry.hooks : []))
    const edit = hooks?.[0]
    const result = await edit?.(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: '/copies/billing-api/a.ts' },
        tool_use_id: 't',
        cwd: '/workspace',
        session_id: 's',
        transcript_path: '',
      } as unknown as HookInput,
      't',
      { signal: new AbortController().signal },
    )
    expect(result).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('only reads'),
      },
    })
    const shared = await edit?.(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: '/shared/a.ts' },
        tool_use_id: 't',
        cwd: '/workspace',
        session_id: 's',
        transcript_path: '',
      } as unknown as HookInput,
      't',
      { signal: new AbortController().signal },
    )
    expect(shared).toEqual({})
  })

  it('resumes the harness session in a new runner', async () => {
    const { fake, runs } = recordedQuery([t3])
    const { outputs, turn } = harness({ query: fake, resume: HARNESS_SESSION })
    await turn(turnRequest(t3))
    expect(runs[0]?.options.resume).toBe(HARNESS_SESSION)
    expect(outputs.at(-1)?.rawPayload).toMatchObject({
      type: 'result',
      result: 'done',
      is_error: false,
    })
  })

  it('restarts with resume when the model changes, at the next turn', async () => {
    const { fake, runs } = recordedQuery([t1, t2])
    const { turn } = harness({ query: fake })
    await turn(turnRequest(t1))
    await turn({ ...turnRequest(t2), model: 'claude-opus-5-5' })
    expect(runs.map((r) => [r.options.model, r.options.resume, r.closed])).toEqual([
      ['claude-haiku-5-5', undefined, true],
      ['claude-opus-5-5', HARNESS_SESSION, false],
    ])
  })

  it('ends the turn with an error result when Claude Code dies, and resumes on the next send', async () => {
    const failing = recordedQuery([t1], { failAfter: 5 })
    const crashed = harness({ query: failing.fake })
    await crashed.turn(turnRequest(t1))
    expect(crashed.outputs).toHaveLength(6)
    expect(crashed.outputs.at(-1)).toMatchObject({
      turnId: 't1',
      rawPayload: { type: 'result', is_error: true, errors: ['claude exited with code 1'] },
    })
    expect(crashed.statuses).toEqual(['working', 'idle'])
  })

  it('ends an interrupted turn early, the way Claude Code does, and runs the next one', async () => {
    const { fake } = recordedQuery([t1], { delayMs: 5, loop: true })
    const { runner, outputs, statuses, untilIdle, turn } = harness({ query: fake })
    const stopped = untilIdle()
    runner.send({ userMessageId: 'm-t1', ...turnRequest(t1) })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await runner.interrupt()
    await stopped
    const result = outputs.at(-1)?.rawPayload as { type: string; is_error: boolean }
    expect(result).toMatchObject({ type: 'result', is_error: true })
    expect(outputs.length).toBeLessThan(t1.messages.length)
    await turn({ ...turnRequest(t1), turnId: 't1b' })
    expect(outputs.at(-1)?.rawPayload).toMatchObject({ type: 'result', is_error: false })
    expect(statuses.at(-1)).toBe('idle')
  })

  it('interrupts a running turn and fails pending turns on close', async () => {
    const { fake, runs } = recordedQuery([t1])
    const { runner, outputs, statuses } = harness({ query: fake })
    runner.send({ userMessageId: 'm-t1', ...turnRequest(t1) })
    await runner.interrupt()
    expect(runs[0]?.interrupted).toBe(1)
    runner.close()
    expect(outputs.at(-1)).toMatchObject({
      turnId: 't1',
      rawPayload: { type: 'result', is_error: true, errors: ['The session was closed.'] },
    })
    expect(statuses.at(-1)).toBe('idle')
    expect(() => runner.send({ userMessageId: 'm', ...turnRequest(t2) })).toThrow('closed')
  })
})

describe('ClaudeRunner with work in the background', () => {
  /** A runner on a stand-in query, recording what it reports and what is asked of it. */
  function standIn() {
    const calls: string[] = []
    const outputs: RunnerOutput[] = []
    const statuses: [RunnerStatus, string | undefined][] = []
    const started: string[] = []
    const background: string[][] = []
    // A restart starts this one: it never answers.
    const restarted = (() => {
      calls.push('start')
      return {
        async *[Symbol.asyncIterator]() {
          await new Promise(() => {})
        },
        close: () => {},
      }
    }) as unknown as typeof query
    const runner = new ClaudeRunner(
      { cwd: '/workspace', query: restarted },
      {
        onOutput: (o) => outputs.push(o),
        onStatus: (status, ended) => statuses.push([status, ended]),
        onTurnStarted: (turnId) => void started.push(turnId),
        onBackgroundTasks: (tasks) => background.push(tasks.map((t) => t.description)),
      },
    )
    const inner = runner as unknown as {
      handle(m: object): void
      query: unknown
      config: unknown
      input: unknown
    }
    inner.query = {
      setModel: async (model?: string) => void calls.push(`model ${model}`),
      applyFlagSettings: async (s: { effortLevel: unknown }) =>
        void calls.push(`effort ${s.effortLevel}`),
      setPermissionMode: async () => {},
      interrupt: async () => void calls.push('interrupt'),
      close: () => calls.push('close'),
    }
    inner.input = { push: () => {}, end: () => {} }
    inner.config = { model: 'claude-haiku-5-5', effort: 'low' }
    const handle = inner.handle.bind(runner)
    const changed = (tasks: object[]) =>
      handle({ type: 'system', subtype: 'background_tasks_changed', tasks })
    return { runner, calls, outputs, statuses, started, background, handle, changed }
  }
  const qa = { task_id: 'b1', task_type: 'local_bash', description: 'QA' }
  const turn = (model: string, effort: 'low' | 'high' = 'high') => ({
    userMessageId: 'm',
    turnId: 't',
    prompt: 'how is it going?',
    model,
    effort,
  })
  const marker = { type: 'system', subtype: 'batonstand_turn_started' }

  it('reports what runs in the background, leaving out ambient tasks, and clears on close', () => {
    const { runner, background, changed } = standIn()
    const watcher = { task_id: 'w', task_type: 'monitor', description: 'watch', ambient: true }
    changed([qa, watcher])
    changed([])
    changed([qa])
    runner.close()
    expect(background).toEqual([['QA'], [], ['QA'], []])
  })

  it('makes Claude carrying on by itself a turn of its own, ended by its result', () => {
    const { outputs, statuses, started, handle } = standIn()
    handle({ type: 'system', subtype: 'task_notification' })
    // A sub-agent's output is not Claude carrying on.
    handle({ type: 'assistant', parent_tool_use_id: 'agent-1' })
    expect(started).toEqual([])
    handle({ type: 'stream_event' })
    handle({ type: 'assistant' })
    handle({ type: 'result', subtype: 'success' })
    const [turnId] = started
    expect(started).toHaveLength(1)
    expect(statuses).toEqual([
      ['working', undefined],
      ['idle', turnId],
    ])
    const own = outputs.filter((o) => o.turnId === turnId).map((o) => o.rawPayload)
    expect(own).toEqual([
      marker,
      { type: 'stream_event' },
      { type: 'assistant' },
      { type: 'result', subtype: 'success' },
    ])
    // A turn the transcript and checkpoints know, with no message of the user's.
    const turns = deriveTurns(asStored(outputs))
    expect(turns).toEqual([expect.objectContaining({ turnId, outcome: 'completed' })])
    expect(turns[0]?.userMessageId).toBeUndefined()
  })

  it('makes answering a steer that came too late a turn of its own too', () => {
    vi.useFakeTimers()
    try {
      const { runner, outputs, handle } = standIn()
      runner.send(turn('claude-haiku-5-5', 'low'))
      runner.steer({ userMessageId: 's', prompt: 'and check the logs' })
      // The turn's result comes before the steer joins it; nothing follows for a while.
      handle({ type: 'result', subtype: 'success' })
      vi.advanceTimersByTime(5_000)
      expect(runner.status).toBe('idle')
      handle({ type: 'assistant' })
      expect(outputs.at(-2)?.rawPayload).toEqual(marker)
      expect(runner.status).toBe('working')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops Claude carrying on by itself, and ends that in an error if Claude Code stops', async () => {
    const { runner, calls, outputs, statuses, handle } = standIn()
    handle({ type: 'assistant' })
    await runner.interrupt()
    expect(calls).toEqual(['interrupt'])
    runner.close()
    const last = outputs.at(-1)
    expect(last?.turnId).toBe(outputs[0]?.turnId)
    expect(last?.rawPayload).toMatchObject({ type: 'result', is_error: true })
    expect(statuses.map(([status]) => status)).toEqual(['working', 'idle'])
  })

  it('changes model and effort in place, so what runs in the background keeps running', () => {
    const { runner, calls, changed } = standIn()
    changed([qa])
    runner.send(turn('claude-sonnet-5-5'))
    expect(calls).toEqual(['model claude-sonnet-5-5', 'effort high'])
  })

  it('starts again for new settings when nothing runs in the background', () => {
    const { runner, calls } = standIn()
    runner.send(turn('claude-sonnet-5-5'))
    expect(calls).toEqual(['close', 'start'])
    runner.close()
  })
})

describe('editSandbox', () => {
  const sandbox = editSandbox(['/workspace', '/shared'])
  const check = (tool_name: string, tool_input: unknown) =>
    sandbox(
      {
        hook_event_name: 'PreToolUse',
        tool_name,
        tool_input,
        tool_use_id: 't',
        cwd: '/workspace',
        session_id: 's',
        transcript_path: '',
      } as unknown as HookInput,
      't',
      { signal: new AbortController().signal },
    )
  const denied = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } }

  it('allows edits inside the workspace and its extra folders', async () => {
    expect(await check('Edit', { file_path: '/workspace/src/a.ts' })).toEqual({})
    expect(await check('Write', { file_path: 'relative/b.ts' })).toEqual({})
    expect(await check('NotebookEdit', { notebook_path: '/shared/n.ipynb' })).toEqual({})
  })

  it('denies edits anywhere else, including escapes with ..', async () => {
    expect(await check('Write', { file_path: '/etc/hosts' })).toMatchObject(denied)
    expect(await check('Edit', { file_path: '../repo-root/file.ts' })).toMatchObject(denied)
    expect(await check('MultiEdit', { file_path: '/workspace-other/x' })).toMatchObject(denied)
  })

  it('says a repository the change only reads can’t be edited, and where to edit instead', async () => {
    const reading = editSandbox(['/workspace'], {}, ['/changes/c1/refs/billing-api'])
    const result = (await reading(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: '/changes/c1/refs/billing-api/src/invoice.ts' },
        tool_use_id: 't',
        cwd: '/workspace',
        session_id: 's',
        transcript_path: '',
      } as unknown as HookInput,
      't',
      { signal: new AbortController().signal },
    )) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }
    expect(result.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(result.hookSpecificOutput.permissionDecisionReason).toBe(
      '/changes/c1/refs/billing-api/src/invoice.ts is in a repository this change only reads, so it can’t be edited. Make the change in your own workspace (/workspace) instead.',
    )
  })

  it('lets Claude Code’s memory files through, and nothing else in its config folder', async () => {
    const env = { HOME: '/home/me' }
    const memory = editSandbox(['/workspace'], env)
    const run = (file_path: string) =>
      memory(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Write',
          tool_input: { file_path },
          tool_use_id: 't',
          cwd: '/workspace',
          session_id: 's',
          transcript_path: '',
        } as unknown as HookInput,
        't',
        { signal: new AbortController().signal },
      )
    expect(await run('/home/me/.claude/projects/-repo/memory/MEMORY.md')).toEqual({})
    expect(await run('/home/me/.claude/projects/-repo/memory/notes/a.md')).toEqual({})
    expect(await run('/home/me/.claude/settings.json')).toMatchObject(denied)
    expect(await run('/home/me/.claude/projects/-repo/session.jsonl')).toMatchObject(denied)
    expect(await run('/home/me/.claude/projects/-repo/memory')).toMatchObject(denied)
    expect(await run('/home/me/.claude/projects/-repo/memory/../../x/memory')).toMatchObject(denied)
  })

  it('leaves other tools alone', async () => {
    expect(await check('Read', { file_path: '/etc/hosts' })).toEqual({})
    expect(await check('Bash', { command: 'ls /' })).toEqual({})
  })
})
