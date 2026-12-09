import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApprovalRequest, ApprovalResponse, RunnerOutput } from '@batonstand/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CopilotRunner, type CopilotRunnerOptions } from './copilot-runner.ts'
import { FakeAgent } from './fake-agent.ts'

const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'copilot-runner-')))
const runners: CopilotRunner[] = []
afterEach(() => {
  for (const runner of runners.splice(0)) runner.close()
})

const turn = (id: string, extra: Record<string, unknown> = {}) => ({
  turnId: id,
  userMessageId: `m-${id}`,
  prompt: `prompt ${id}`,
  ...extra,
})

function setup(
  options: Partial<CopilotRunnerOptions> = {},
  answer: (request: ApprovalRequest) => ApprovalResponse = () => ({
    kind: 'tool',
    decision: 'allow',
  }),
) {
  const agent = new FakeAgent()
  const outputs: RunnerOutput[] = []
  const statuses: [string, string | undefined][] = []
  const harness: string[] = []
  const asked: ApprovalRequest[] = []
  agent.handlers.initialize = () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
  })
  agent.handlers['session/new'] = () => ({
    sessionId: 'sess-1',
    models: {
      currentModelId: 'auto',
      availableModels: [{ modelId: 'auto' }, { modelId: 'claude-haiku-4.5' }],
    },
    configOptions: [
      {
        id: 'reasoning_effort',
        currentValue: 'medium',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
      },
    ],
  })
  agent.handlers['session/load'] = () => ({})
  agent.handlers['session/set_model'] = () => ({})
  agent.handlers['session/set_config_option'] = () => ({})
  agent.handlers['session/prompt'] = () => ({
    stopReason: 'end_turn',
    usage: { inputTokens: 5, outputTokens: 2 },
  })
  const runner = new CopilotRunner(
    { cwd, connect: agent.connect, ...options },
    {
      onOutput: (output) => outputs.push(output),
      onStatus: (status, ended) => statuses.push([status, ended]),
      onHarnessSessionId: (id) => harness.push(id),
      requestApproval: async (request) => {
        asked.push(request)
        return answer(request)
      },
    },
  )
  runners.push(runner)
  const types = () => outputs.map((o) => (o.rawPayload as { type: string }).type)
  const settled = () => vi.waitFor(() => expect(statuses.at(-1)?.[0]).toBe('idle'))
  return { agent, runner, outputs, statuses, harness, asked, types, settled }
}

const permissionFor = (agent: FakeAgent, toolCall: Record<string, unknown>) =>
  agent.ask('session/request_permission', {
    sessionId: 'sess-1',
    toolCall,
    options: [
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'allow_always', kind: 'allow_always', name: 'Always allow' },
      { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
    ],
  }) as Promise<{ outcome: { outcome: string; optionId?: string } }>

describe('CopilotRunner', () => {
  it('runs a turn: starts a session, tells the app its id, and ends with a result', async () => {
    const { agent, runner, outputs, statuses, harness, types, settled } = setup()
    agent.handlers['session/prompt'] = (params) => {
      agent.update(String(params.sessionId), {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Hello' },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 2 } }
    }
    runner.send(turn('t1'))
    expect(runner.status).toBe('working')
    await settled()
    expect(agent.methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
    expect(agent.received[1]?.params).toMatchObject({ cwd, mcpServers: [] })
    expect(harness).toEqual(['sess-1'])
    expect(types()).toEqual(['assistant', 'result'])
    expect(outputs.every((o) => o.turnId === 't1' && o.userMessageId === 'm-t1')).toBe(true)
    expect(statuses).toEqual([
      ['working', undefined],
      ['idle', 't1'],
    ])
  })

  it('runs queued turns one after another in one session', async () => {
    const { agent, runner, outputs, settled } = setup()
    runner.send(turn('t1'))
    runner.send(turn('t2'))
    await settled()
    expect(agent.methods().filter((m) => m === 'session/prompt')).toHaveLength(2)
    expect(agent.connections).toBe(1)
    expect(outputs.map((o) => o.turnId)).toEqual(['t1', 't2'])
  })

  it('sends the context ahead of a prompt, but a command alone', async () => {
    const { agent, runner, settled } = setup()
    runner.send(turn('t1', { context: 'Some context' }))
    runner.send(turn('t2', { context: 'Some context', prompt: '/compact' }))
    await settled()
    const prompts = agent.received
      .filter((r) => r.method === 'session/prompt')
      .map((r) => r.params.prompt)
    expect(prompts[0]).toEqual([
      { type: 'text', text: 'Some context' },
      { type: 'text', text: 'prompt t1' },
    ])
    expect(prompts[1]).toEqual([{ type: 'text', text: '/compact' }])
  })

  it('sends pictures as image blocks when Copilot takes them', async () => {
    const { agent, runner, settled } = setup()
    agent.handlers.initialize = () => ({
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: { image: true } },
    })
    const path = join(cwd, 'pic.png')
    writeFileSync(path, 'png-bytes')
    runner.send(turn('t1', { images: [{ path, mimeType: 'image/png' }] }))
    await settled()
    const prompt = agent.received.find((r) => r.method === 'session/prompt')?.params.prompt
    expect(prompt).toEqual([
      { type: 'text', text: 'prompt t1' },
      { type: 'image', mimeType: 'image/png', data: Buffer.from('png-bytes').toString('base64') },
    ])
  })

  it('says so when Copilot can’t take pictures, and sends the text alone', async () => {
    const { agent, runner, outputs, settled } = setup()
    const path = join(cwd, 'pic2.png')
    writeFileSync(path, 'x')
    runner.send(turn('t1', { images: [{ path, mimeType: 'image/png' }] }))
    await settled()
    const prompt = agent.received.find((r) => r.method === 'session/prompt')?.params.prompt
    expect(prompt).toEqual([{ type: 'text', text: 'prompt t1' }])
    expect(JSON.stringify(outputs.map((o) => o.rawPayload))).toContain('can’t see images')
  })

  it('sets the model and effort before the prompt, only when they change', async () => {
    const { agent, runner, settled } = setup()
    runner.send(turn('t1', { model: 'claude-haiku-4.5', effort: 'high' }))
    runner.send(turn('t2', { model: 'claude-haiku-4.5', effort: 'high' }))
    runner.send(turn('t3', { model: 'not-offered', effort: 'max' }))
    await settled()
    expect(agent.methods()).toEqual([
      'initialize',
      'session/new',
      'session/set_model',
      'session/set_config_option',
      'session/prompt',
      'session/prompt',
      'session/prompt',
    ])
    expect(agent.received[2]?.params).toMatchObject({ modelId: 'claude-haiku-4.5' })
    expect(agent.received[3]?.params).toMatchObject({ configId: 'reasoning_effort', value: 'high' })
  })

  it('resumes a stored session, ignoring the history Copilot replays', async () => {
    const { agent, runner, harness, types, settled } = setup({ resume: 'old-sess' })
    agent.handlers['session/load'] = (params) => {
      agent.update(String(params.sessionId), {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'REPLAYED' },
      })
      return {}
    }
    runner.send(turn('t1'))
    await settled()
    expect(agent.methods()).toEqual(['initialize', 'session/load', 'session/prompt'])
    expect(agent.received[2]?.params.sessionId).toBe('old-sess')
    expect(harness).toEqual([])
    expect(types()).toEqual(['result'])
  })

  it('carries on in a new session when the old one is gone', async () => {
    const { agent, runner, harness, settled } = setup({ resume: 'gone' })
    agent.handlers['session/load'] = () => {
      throw new Error('Session not found')
    }
    runner.send(turn('t1'))
    await settled()
    expect(agent.methods()).toEqual(['initialize', 'session/load', 'session/new', 'session/prompt'])
    expect(harness).toEqual(['sess-1'])
  })

  it('does not steer: the message waits for its own turn', () => {
    const { runner } = setup()
    expect(runner.steer()).toBeUndefined()
  })

  describe('permissions', () => {
    const edit = (path: string) => ({
      toolCallId: 'e1',
      kind: 'edit',
      title: 'Update file',
      rawInput: { fileName: path, diff: '--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y\n' },
    })

    /** A prompt that stays open until `release`, so permission requests can come during it. */
    function holdPrompt(agent: FakeAgent) {
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      agent.handlers['session/prompt'] = async () => {
        await held
        return { stopReason: 'end_turn' }
      }
      return release
    }

    it('grants what is asked without asking the user when approvals are off', async () => {
      const { agent, runner, asked, settled } = setup({ toolApprovals: false })
      const release = holdPrompt(agent)
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      const answer = await permissionFor(agent, edit(join(cwd, 'a.txt')))
      expect(answer.outcome).toEqual({ outcome: 'selected', optionId: 'allow_once' })
      expect(asked).toHaveLength(0)
      release()
      await settled()
    })

    it('asks the user with approvals on, and carries out their answer, never choosing "always"', async () => {
      let decision: 'allow' | 'deny' = 'deny'
      const { agent, runner, asked, settled } = setup({ toolApprovals: true }, () => ({
        kind: 'tool',
        decision,
      }))
      const release = holdPrompt(agent)
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      const denied = await permissionFor(agent, edit(join(cwd, 'a.txt')))
      expect(denied.outcome).toEqual({ outcome: 'selected', optionId: 'reject_once' })
      decision = 'allow'
      const allowed = await permissionFor(agent, { ...edit(join(cwd, 'a.txt')), toolCallId: 'e2' })
      expect(allowed.outcome).toEqual({ outcome: 'selected', optionId: 'allow_once' })
      expect(asked[0]).toMatchObject({
        kind: 'tool',
        toolName: 'Edit',
        isEdit: true,
        toolUseId: 'e1',
        input: { file_path: join(cwd, 'a.txt') },
      })
      release()
      await settled()
    })

    it('remembers "allow edits for this session"', async () => {
      const { agent, runner, asked, settled } = setup({ toolApprovals: true }, () => ({
        kind: 'tool',
        decision: 'allow_edits_for_session',
      }))
      const release = holdPrompt(agent)
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      await permissionFor(agent, edit(join(cwd, 'a.txt')))
      await permissionFor(agent, { ...edit(join(cwd, 'b.txt')), toolCallId: 'e2' })
      expect(asked).toHaveLength(1)
      release()
      await settled()
    })

    it('refuses an edit outside the workspace without asking, approvals on or off', async () => {
      for (const toolApprovals of [true, false]) {
        const { agent, runner, asked, settled } = setup({ toolApprovals })
        const release = holdPrompt(agent)
        runner.send(turn('t1'))
        await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
        const outside = await permissionFor(agent, edit('/etc/hosts'))
        const traversal = await permissionFor(agent, {
          ...edit(join(cwd, '..', 'elsewhere.txt')),
          toolCallId: 'e2',
        })
        expect(outside.outcome.optionId).toBe('reject_once')
        expect(traversal.outcome.optionId).toBe('reject_once')
        expect(asked).toHaveLength(0)
        release()
        await settled()
      }
    })

    it('holds every change until the start checkpoint is saved, but not reads', async () => {
      let saved: () => void = () => {}
      const writesAllowed = new Promise<void>((resolve) => {
        saved = resolve
      })
      const { agent, runner, settled } = setup()
      const release = holdPrompt(agent)
      runner.send(turn('t1', { writesAllowed }))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      const read = await permissionFor(agent, {
        toolCallId: 'r1',
        kind: 'read',
        title: 'Viewing x',
        rawInput: { path: join(cwd, 'x') },
      })
      expect(read.outcome.outcome).toBe('selected')
      let answered = false
      const write = permissionFor(agent, {
        toolCallId: 'w1',
        kind: 'execute',
        title: 'rm x',
        rawInput: { command: 'rm x' },
      }).then((r) => {
        answered = true
        return r
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(answered).toBe(false)
      saved()
      expect((await write).outcome.outcome).toBe('selected')
      release()
      await settled()
    })

    it('goes ahead when the checkpoint could not be saved', async () => {
      const { agent, runner, settled } = setup()
      const release = holdPrompt(agent)
      const failed = Promise.reject(new Error('no checkpoint'))
      failed.catch(() => {})
      runner.send(turn('t1', { writesAllowed: failed }))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      const write = await permissionFor(agent, {
        toolCallId: 'w1',
        kind: 'execute',
        title: 'ls',
        rawInput: { command: 'ls' },
      })
      expect(write.outcome.outcome).toBe('selected')
      release()
      await settled()
    })

    it('lets the app’s own tools through, but asks about those that always ask', async () => {
      const own = [{ name: 'Read', description: 'd', input: {}, run: async () => 'x' }]
      const { agent, runner, asked, settled } = setup(
        {
          toolApprovals: true,
          ownTools: { batonstand: own },
          alwaysAsk: ['mcp__batonstand__Dangerous'],
          askNotes: { mcp__batonstand__Dangerous: 'It changes things.' },
        },
        () => ({ kind: 'tool', decision: 'deny' }),
      )
      const release = holdPrompt(agent)
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      agent.update('sess-1', {
        sessionUpdate: 'tool_call',
        toolCallId: 'o1',
        title: 'batonstand-Read',
        kind: 'other',
        rawInput: {},
      })
      agent.update('sess-1', {
        sessionUpdate: 'tool_call',
        toolCallId: 'o2',
        title: 'batonstand-Dangerous',
        kind: 'other',
        rawInput: {},
      })
      const fine = await permissionFor(agent, { toolCallId: 'o1', kind: 'other', title: 'Read' })
      const risky = await permissionFor(agent, {
        toolCallId: 'o2',
        kind: 'other',
        title: 'Dangerous',
      })
      expect(fine.outcome.optionId).toBe('allow_once')
      expect(risky.outcome.optionId).toBe('reject_once')
      expect(asked).toHaveLength(1)
      expect(asked[0]).toMatchObject({
        toolName: 'mcp__batonstand__Dangerous',
        note: 'It changes things.',
      })
      release()
      await settled()
    })
  })

  describe('stopping and failing', () => {
    it('cancels the running prompt, and the turn ends as stopped', async () => {
      const { agent, runner, outputs, settled } = setup()
      let finish: (value: unknown) => void = () => {}
      agent.handlers['session/prompt'] = () =>
        new Promise((resolve) => {
          finish = resolve
        })
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      await runner.interrupt()
      await vi.waitFor(() => expect(agent.methods()).toContain('session/cancel'))
      expect(agent.received.at(-1)?.params).toEqual({ sessionId: 'sess-1' })
      finish({ stopReason: 'cancelled' })
      await settled()
      const result = outputs.at(-1)?.rawPayload as { is_error: boolean }
      expect(result.is_error).toBe(true)
      expect(JSON.stringify(outputs[0]?.rawPayload)).toContain('Request interrupted by user')
    })

    it('abandons a question waiting for the user when the turn is stopped', async () => {
      let aborted = false
      const { agent, runner } = setup({ toolApprovals: true })
      const hold = new Promise<void>(() => {})
      agent.handlers['session/prompt'] = () => hold
      ;(
        runner as unknown as { listeners: { requestApproval: unknown } }
      ).listeners.requestApproval = (_request: unknown, signal: AbortSignal) =>
        new Promise<ApprovalResponse>((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true
            resolve({ kind: 'tool', decision: 'deny' })
          })
        })
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      const pending = permissionFor(agent, {
        toolCallId: 'x',
        kind: 'execute',
        title: 'ls',
        rawInput: { command: 'ls' },
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      await runner.interrupt()
      expect((await pending).outcome.outcome).toBe('cancelled')
      expect(aborted).toBe(true)
    })

    it('ends the turn with an error when Copilot dies, and the next turn resumes the session', async () => {
      const { agent, runner, outputs, harness, settled, statuses } = setup()
      agent.handlers['session/prompt'] = () => new Promise(() => {})
      runner.send(turn('t1'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      agent.crash()
      await settled()
      expect(outputs.at(-1)?.rawPayload).toMatchObject({
        type: 'result',
        is_error: true,
        errors: ['The agent stopped by SIGKILL.'],
      })
      agent.handlers['session/prompt'] = () => ({ stopReason: 'end_turn' })
      statuses.length = 0
      runner.send(turn('t2'))
      await settled()
      expect(agent.connections).toBe(2)
      expect(agent.methods().slice(-3)).toEqual(['initialize', 'session/load', 'session/prompt'])
      expect(agent.received.at(-2)?.params.sessionId).toBe('sess-1')
      expect(harness).toEqual(['sess-1'])
    })

    it('says how to sign in when Copilot wants authentication', async () => {
      const { agent, runner, outputs, settled } = setup()
      agent.handlers['session/new'] = () => {
        throw new Error('Authentication required')
      }
      runner.send(turn('t1'))
      await settled()
      const result = outputs.at(-1)?.rawPayload as { errors: string[] }
      expect(result.errors[0]).toContain('copilot login')
    })

    it('fails queued turns and stops the process when closed', async () => {
      const { agent, runner, outputs } = setup()
      agent.handlers['session/prompt'] = () => new Promise(() => {})
      runner.send(turn('t1'))
      runner.send(turn('t2'))
      await vi.waitFor(() => expect(agent.methods()).toContain('session/prompt'))
      runner.close()
      expect(outputs.map((o) => o.turnId)).toEqual(['t1', 't2'])
      expect(() => runner.send(turn('t3'))).toThrow('closed')
    })
  })

  describe('MCP servers', () => {
    it('serves the app’s tools over local HTTP and passes the user’s servers through', async () => {
      const own = [
        {
          name: 'Ping',
          description: 'Pings.',
          input: { n: z.number() },
          run: async (i: Record<string, unknown>) => `pong ${String(i.n)}`,
        },
      ]
      const { agent, runner, settled } = setup({
        ownTools: { batonstand: own },
        userServers: {
          remote: { type: 'http', url: 'https://example.test/mcp', headers: { 'X-Key': 'k' } },
        },
      })
      runner.send(turn('t1'))
      await settled()
      const servers = agent.received.find((r) => r.method === 'session/new')?.params.mcpServers as {
        name: string
        type: string
        url: string
        headers: { name: string; value: string }[]
      }[]
      expect(servers.map((s) => s.name)).toEqual(['batonstand', 'remote'])
      expect(servers[1]).toEqual({
        name: 'remote',
        type: 'http',
        url: 'https://example.test/mcp',
        headers: [{ name: 'X-Key', value: 'k' }],
      })
      const [ours] = servers
      const authorization = ours?.headers.find((h) => h.name === 'Authorization')?.value ?? ''
      const call = await fetch(ours?.url ?? '', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'Ping', arguments: { n: 3 } },
        }),
      })
      const answer = (await call.json()) as { result: { content: { text: string }[] } }
      expect(answer.result.content[0]?.text).toBe('pong 3')
      runner.close()
      await expect(fetch(ours?.url ?? '')).rejects.toThrow()
    })
  })
})
