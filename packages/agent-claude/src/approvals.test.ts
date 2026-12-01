import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CanUseTool, Options, PermissionResult, query } from '@anthropic-ai/claude-agent-sdk'
import type {
  ApprovalDecision,
  ApprovalRequest,
  ApprovalResponse,
  RunnerOutput,
} from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { ClaudeRunner, permissionResult, planDeclined } from './claude-runner.ts'
import { type RecordedTurn, recordedQuery } from './recorded-query.ts'
import { toolServer } from './tool-server.ts'

const recording: { turns: RecordedTurn[] } = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures/claude-session.json'), 'utf8'),
)
const [t1] = recording.turns as [RecordedTurn]

/** A runner with approvals on (or off), answering every request with `decide`. */
function approvingRunner(
  decide: (request: ApprovalRequest) => ApprovalDecision | ApprovalResponse,
  fake: typeof query,
  toolApprovals = true,
  askBeforeWeb?: () => boolean,
) {
  const requests: ApprovalRequest[] = []
  const outputs: RunnerOutput[] = []
  let idle: () => void = () => {}
  const runner = new ClaudeRunner(
    { cwd: '/workspace', query: fake, toolApprovals, askBeforeWeb },
    {
      onOutput: (output) => outputs.push(output),
      onStatus: (status) => status === 'idle' && idle(),
      requestApproval: async (request) => {
        requests.push(request)
        const answer = decide(request)
        return typeof answer === 'string' ? { kind: 'tool', decision: answer } : answer
      },
    },
  )
  const turn = async (planMode = false) => {
    const done = new Promise<void>((resolve) => (idle = resolve))
    runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go', planMode })
    await done
  }
  return { runner, requests, outputs, turn }
}

/** A `query` whose turn asks `canUseTool` about each of `calls`, recording the answers. */
function askingQuery(calls: [string, Record<string, unknown>][], answers: PermissionResult[]) {
  const seen: Options[] = []
  const fake = (({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) => {
    seen.push(options)
    return Object.assign(
      (async function* () {
        for await (const _ of prompt) {
          for (const [name, input] of calls) {
            const ask = options.canUseTool as CanUseTool
            answers.push(
              (await ask(name, input, {
                signal: new AbortController().signal,
                toolUseID: `use-${answers.length}`,
                requestId: `req-${answers.length}`,
              })) as PermissionResult,
            )
          }
          yield { type: 'result', subtype: 'success', is_error: false, result: 'ok' }
        }
      })(),
      { interrupt: async () => {}, close: () => {}, setPermissionMode: async () => {} },
    )
  }) as unknown as typeof query
  return { fake, seen }
}

describe('tool approvals', () => {
  it('turns decisions into SDK answers; always allow saves only allow rules, locally', () => {
    const suggestions = [
      {
        type: 'addRules' as const,
        rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
        behavior: 'allow' as const,
        destination: 'localSettings' as const,
      },
      { type: 'setMode' as const, mode: 'acceptEdits' as const, destination: 'session' as const },
    ]
    expect(permissionResult('deny', 'Bash', {}, suggestions)).toMatchObject({ behavior: 'deny' })
    expect(permissionResult('allow', 'Bash', { a: 1 }, suggestions)).toEqual({
      behavior: 'allow',
      updatedInput: { a: 1 },
    })
    expect(permissionResult('always_allow', 'Bash', {}, suggestions)).toMatchObject({
      updatedPermissions: [{ type: 'addRules', destination: 'localSettings' }],
    })
    expect(
      (
        permissionResult('always_allow', 'Bash', {}, suggestions) as unknown as {
          updatedPermissions: []
        }
      ).updatedPermissions,
    ).toHaveLength(1)
    expect(permissionResult('always_allow', 'Write', {}, [])).toMatchObject({
      updatedPermissions: [{ rules: [{ toolName: 'Write' }], destination: 'localSettings' }],
    })
    const session = permissionResult(
      'allow_with_permissions',
      'Bash',
      {},
      suggestions,
    ) as unknown as {
      updatedPermissions: { destination: string }[]
    }
    expect(session.updatedPermissions.map((u) => u.destination)).toEqual(['session', 'session'])
  })

  it('runs in the default permission mode and asks about each tool call', async () => {
    const { fake, runs } = recordedQuery([t1])
    const { requests, outputs, turn } = approvingRunner(() => 'always_allow', fake)
    await turn()
    expect(runs[0]?.options).toMatchObject({ permissionMode: 'default' })
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      toolName: 'Bash',
      isEdit: false,
      hasSessionSuggestions: true,
    })
    expect(requests[0]?.alwaysAllowRule).toMatch(/^Bash\(printf /)
    expect(runs[0]?.approvals[0]).toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', destination: 'localSettings' }],
    })
    expect(outputs.at(-1)?.rawPayload).toMatchObject({ type: 'result' })
  })

  it('tells the model when the user declines', async () => {
    const { fake, runs } = recordedQuery([t1])
    const { outputs, turn } = approvingRunner(() => 'deny', fake)
    await turn()
    expect(runs[0]?.approvals).toEqual([{ toolName: 'Bash', behavior: 'deny' }])
    const denied = outputs.find((o) =>
      JSON.stringify(o.rawPayload).includes('The user declined this tool call.'),
    )
    expect(denied).toBeDefined()
  })

  it('denies an edit outside the workspace without asking; allows edits for the session', async () => {
    const answers: PermissionResult[] = []
    const { fake } = askingQuery(
      [
        ['Write', { file_path: '/etc/hosts', content: 'x' }],
        ['Edit', { file_path: 'src/a.ts' }],
        ['Write', { file_path: '/workspace/b.ts', content: 'y' }],
        ['Bash', { command: 'rm -rf build' }],
      ],
      answers,
    )
    const { requests, turn } = approvingRunner(
      (request) => (request.isEdit ? 'allow_edits_for_session' : 'deny'),
      fake,
    )
    await turn()
    expect(answers.map((a) => a.behavior)).toEqual(['deny', 'allow', 'allow', 'deny'])
    expect((answers[0] as { message: string }).message).toContain('outside it')
    // Asked once for the first edit inside, then not for the next one; and for Bash.
    expect(requests.map((r) => r.toolName)).toEqual(['Edit', 'Bash'])
  })

  it('bypasses permissions with approvals off', async () => {
    const { fake, runs } = recordedQuery([t1])
    let idle: () => void = () => {}
    const runner = new ClaudeRunner(
      { cwd: '/workspace', query: fake },
      { onOutput: () => {}, onStatus: (s) => s === 'idle' && idle() },
    )
    const done = new Promise<void>((resolve) => (idle = resolve))
    runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go' })
    await done
    expect(runs[0]?.options).toMatchObject({
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
    })
    expect(runs[0]?.approvals).toEqual([])
  })
})

const PLAN = '# Plan\n\n1. Create hello.txt'
const QUESTION = {
  question: 'Which colour?',
  header: 'Colour',
  options: [{ label: 'Red' }, { label: 'Blue' }],
  multiSelect: false,
}

describe('plans and questions', () => {
  it('asks to approve a plan, even with approvals off; approval leaves plan mode', async () => {
    const answers: PermissionResult[] = []
    const { fake, seen } = askingQuery([['ExitPlanMode', { plan: PLAN }]], answers)
    const { requests, turn } = approvingRunner(
      () => ({ kind: 'plan', approved: true }),
      fake,
      false,
    )
    await turn(true)
    expect(seen[0]?.permissionMode).toBe('plan')
    expect(requests).toEqual([expect.objectContaining({ kind: 'plan', plan: PLAN })])
    expect(answers[0]).toEqual({
      behavior: 'allow',
      updatedInput: { plan: PLAN },
      updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
    })
  })

  it('offers no lasting yes to a web page asked about while planning', async () => {
    const answers: PermissionResult[] = []
    const { fake } = askingQuery([['WebFetch', { url: 'https://example.com/?q=x' }]], answers)
    let web = true
    const { requests, turn } = approvingRunner(
      () => 'allow',
      fake,
      true,
      () => web,
    )
    await turn(true)
    expect(requests[0]).toMatchObject({
      toolName: 'WebFetch',
      note: expect.stringContaining('words from an extension'),
      hasSessionSuggestions: false,
    })
    expect(requests[0]?.alwaysAllowRule).toBeUndefined()
    expect(answers[0]?.behavior).toBe('allow')
    // Outside plan mode, and where it isn't to be asked, it's like any other tool.
    await turn(false)
    web = false
    await turn(true)
    for (const request of requests.slice(1)) {
      expect(request).toMatchObject({ alwaysAllowRule: 'WebFetch' })
      expect(request.note).toBeUndefined()
    }
  })

  it('sends feedback on a plan back to revise it; no feedback stops the turn', async () => {
    const answers: PermissionResult[] = []
    const { fake } = askingQuery([['ExitPlanMode', { plan: PLAN }]], answers)
    const { turn } = approvingRunner(
      () => ({ kind: 'plan', approved: false, feedback: 'Call it greeting.txt' }),
      fake,
    )
    await turn(true)
    expect(answers[0]).toMatchObject({ behavior: 'deny' })
    const message = (answers[0] as { message: string }).message
    expect(message).toContain('Call it greeting.txt')
    expect(message).toContain('present the revised plan with ExitPlanMode')
    expect(answers[0]).not.toHaveProperty('interrupt')
    expect(planDeclined(undefined)).toMatchObject({ behavior: 'deny', interrupt: true })
  })

  it('passes questions on and returns the answers in the tool input', async () => {
    const answers: PermissionResult[] = []
    const input = { questions: [QUESTION] }
    const { fake } = askingQuery([['AskUserQuestion', input]], answers)
    const { requests, turn } = approvingRunner(
      () => ({ kind: 'question', answers: { 'Which colour?': 'Blue' } }),
      fake,
      false,
    )
    await turn()
    expect(requests[0]).toMatchObject({ kind: 'question', questions: [QUESTION] })
    expect(answers[0]).toEqual({
      behavior: 'allow',
      updatedInput: { ...input, answers: { 'Which colour?': 'Blue' } },
    })
  })

  it('declines questions nobody answered', async () => {
    const answers: PermissionResult[] = []
    const { fake } = askingQuery([['AskUserQuestion', { questions: [QUESTION] }]], answers)
    const { turn } = approvingRunner(() => ({ kind: 'question', answers: null }), fake)
    await turn()
    expect(answers[0]).toMatchObject({ behavior: 'deny' })
  })

  it('switches to plan mode for a plan-mode turn without restarting, and back', async () => {
    const { fake, runs } = recordedQuery(recording.turns, { loop: true })
    const modes: string[] = []
    const { runner, turn } = approvingRunner(() => 'allow', fake, false)
    await turn()
    const query = (runner as unknown as { query: { setPermissionMode: (m: string) => unknown } })
      .query
    query.setPermissionMode = async (mode: string) => {
      modes.push(mode)
    }
    await turn(true)
    await turn(false)
    expect(runs).toHaveLength(1)
    expect(modes).toEqual(['plan', 'bypassPermissions'])
  })
})

describe('tools that always ask', () => {
  /** A turn that runs the PreToolUse hooks for each tool, as Claude Code does before a call. */
  async function hookTurn(alwaysAsk: string[], decision: ApprovalDecision) {
    const requests: ApprovalRequest[] = []
    const results: unknown[] = []
    const fake = (({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Options }) =>
      Object.assign(
        (async function* () {
          for await (const _ of prompt) {
            for (const tool_name of ['mcp__batonstand__UpdateRepositorySettings', 'Read']) {
              for (const matcher of options.hooks?.PreToolUse ?? []) {
                for (const hook of matcher.hooks) {
                  results.push(
                    await hook(
                      {
                        hook_event_name: 'PreToolUse',
                        tool_name,
                        tool_input: { runScript: 'pnpm dev' },
                        tool_use_id: `use-${tool_name}`,
                        cwd: '/workspace',
                        session_id: 's',
                        transcript_path: '',
                      } as never,
                      `use-${tool_name}`,
                      { signal: new AbortController().signal },
                    ),
                  )
                }
              }
            }
            yield { type: 'result', subtype: 'success', is_error: false, result: 'ok' }
          }
        })(),
        { interrupt: async () => {}, close: () => {} },
      )) as unknown as typeof query
    let idle: () => void = () => {}
    const runner = new ClaudeRunner(
      // Bypassing permissions: Claude Code never asks canUseTool, so only the hook can hold it.
      { cwd: '/workspace', query: fake, toolApprovals: false, alwaysAsk },
      {
        onOutput: () => {},
        onStatus: (status) => status === 'idle' && idle(),
        requestApproval: async (request) => {
          requests.push(request)
          return { kind: 'tool', decision }
        },
      },
    )
    const done = new Promise<void>((resolve) => (idle = resolve))
    runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go' })
    await done
    return { requests, results }
  }
  const denied = { hookSpecificOutput: { permissionDecision: 'deny' } }

  it('asks the user before them even when bypassing permissions, and only them', async () => {
    const { requests, results } = await hookTurn(
      ['mcp__batonstand__UpdateRepositorySettings'],
      'allow',
    )
    expect(requests).toEqual([
      expect.objectContaining({
        kind: 'tool',
        toolName: 'mcp__batonstand__UpdateRepositorySettings',
        input: { runScript: 'pnpm dev' },
      }),
    ])
    expect(results.filter((r) => JSON.stringify(r) !== '{}')).toEqual([])
  })

  it('stops the call when the user declines', async () => {
    const { results } = await hookTurn(['mcp__batonstand__UpdateRepositorySettings'], 'deny')
    expect(results.filter((r) => JSON.stringify(r) !== '{}')).toMatchObject([denied])
  })

  it('asks nothing without any', async () => {
    const { requests } = await hookTurn([], 'deny')
    expect(requests).toEqual([])
  })
})

describe('a tool of someone else’s that asks every time', () => {
  const name = 'mcp__ext_tracker_abc123__add_note'
  const turn: RecordedTurn = {
    turnId: 't',
    prompt: 'go',
    runTools: true,
    messages: [
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'u1', name, input: { text: 'Hi' } }] },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'recorded' }] },
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'ok' },
    ] as unknown as RecordedTurn['messages'],
  }

  /** One call of it, with the hooks run and then `canUseTool` asked, as in Claude Code. */
  async function call(toolApprovals: boolean, planMode: boolean, decision: ApprovalDecision) {
    const ran: unknown[] = []
    const requests: ApprovalRequest[] = []
    const { fake, runs } = recordedQuery([turn])
    let idle: () => void = () => {}
    const runner = new ClaudeRunner(
      {
        cwd: '/workspace',
        query: fake,
        toolApprovals,
        userServers: {
          ext_tracker_abc123: toolServer('ext_tracker_abc123', [
            {
              name: 'add_note',
              description: 'Add a note',
              input: {},
              run: async (input) => {
                ran.push(input)
                return 'Added'
              },
            },
          ]),
        },
        alwaysAsk: [name],
        askNotes: { [name]: 'Whose it is.' },
      },
      {
        onOutput: () => {},
        onStatus: (status) => status === 'idle' && idle(),
        requestApproval: async (request) => {
          requests.push(request)
          return { kind: 'tool', decision }
        },
      },
    )
    const done = new Promise<void>((resolve) => (idle = resolve))
    runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go', planMode })
    await done
    return { ran, requests, answers: runs[0]?.approvals ?? [] }
  }

  it.each([
    ['bypassing permissions', false, false],
    ['with tool approvals on', true, false],
    ['while planning', false, true],
  ])('is asked about once, %s', async (_, toolApprovals, planMode) => {
    const { ran, requests } = await call(toolApprovals, planMode, 'allow')
    expect(requests).toEqual([
      expect.objectContaining({ toolName: name, note: 'Whose it is.', input: { text: 'Hi' } }),
    ])
    expect(requests[0]).not.toHaveProperty('alwaysAllowRule')
    expect(ran).toHaveLength(1)
  })

  it('doesn’t run once declined', async () => {
    const { ran, requests } = await call(true, true, 'deny')
    expect(requests).toHaveLength(1)
    expect(ran).toEqual([])
  })
})

describe('calls that need the user, decided each time', () => {
  /** A turn that calls one of the session's own tools, replayed with its hooks. */
  async function ownTool(needs: boolean, decision: ApprovalDecision, planning = false) {
    const ran: unknown[] = []
    const asked: [string, unknown, boolean][] = []
    const approved: string[] = []
    const name = 'mcp__app__poke'
    const turn = {
      turnId: 't',
      prompt: 'go',
      runTools: true,
      messages: [
        {
          type: 'assistant',
          message: { content: [{ type: 'tool_use', id: 'u1', name, input: { at: 'x' } }] },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'recorded' }] },
        },
        { type: 'result', subtype: 'success', is_error: false, result: 'ok' },
      ],
    } as unknown as RecordedTurn
    const { fake } = recordedQuery([turn])
    const requests: ApprovalRequest[] = []
    const outputs: RunnerOutput[] = []
    let idle: () => void = () => {}
    const runner = new ClaudeRunner(
      {
        cwd: '/workspace',
        query: fake,
        mcpServers: {
          app: toolServer('app', [
            {
              name: 'poke',
              description: 'Pokes',
              input: {},
              run: async (input) => {
                ran.push(input)
                return 'poked'
              },
            },
          ]),
        },
        askBefore: async (tool, input, inPlanMode) => {
          asked.push([tool, input, inPlanMode])
          return needs ? { note: 'It’s far away.', approved: () => approved.push(tool) } : undefined
        },
      },
      {
        onOutput: (output) => outputs.push(output),
        onStatus: (status) => status === 'idle' && idle(),
        requestApproval: async (request) => {
          requests.push(request)
          return { kind: 'tool', decision }
        },
      },
    )
    const done = new Promise<void>((resolve) => (idle = resolve))
    runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go', planMode: planning })
    await done
    return { ran, asked, approved, requests, said: JSON.stringify(outputs) }
  }

  it('runs a call that needs nothing', async () => {
    const turn = await ownTool(false, 'deny')
    expect(turn.requests).toEqual([])
    expect(turn.ran).toHaveLength(1)
    expect(turn.asked).toEqual([['mcp__app__poke', { at: 'x' }, false]])
    expect(turn.said).toContain('poked')
  })

  it('holds one that does until the user allows it, saying why', async () => {
    const turn = await ownTool(true, 'allow')
    expect(turn.requests).toMatchObject([{ toolName: 'mcp__app__poke', note: 'It’s far away.' }])
    expect(turn.approved).toEqual(['mcp__app__poke'])
    expect(turn.ran).toHaveLength(1)
  })

  it('doesn’t run it when they don’t', async () => {
    const turn = await ownTool(true, 'deny')
    expect(turn.approved).toEqual([])
    expect(turn.ran).toEqual([])
    expect(turn.said).toContain('The user declined.')
  })

  it('says when it’s planning', async () => {
    const turn = await ownTool(false, 'allow', true)
    expect(turn.asked[0]?.[2]).toBe(true)
  })
})
