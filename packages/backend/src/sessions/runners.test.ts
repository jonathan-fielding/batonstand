import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type RecordedTurn, recordedQuery, serverTools } from '@batonstand/agent-claude'
import { ANTHROPIC_API_KEY_SECRET, SESSION_TOOLS_SERVER } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { FakeAgent } from '../../../agent-copilot/src/fake-agent.ts'
import { loginShellEnv } from '../workspaces/shell-env.ts'
import {
  agentRunnerFactory,
  claudeRunnerFactory,
  copilotModelLister,
  copilotRunnerFactory,
  locateClaude,
} from './runners.ts'
import type { RunnerFactory } from './service.ts'

const turns: RecordedTurn[] = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '../../../agent-claude/src/fixtures/claude-session.json'),
    'utf8',
  ),
).turns

const rows = {
  session: { id: 'session-1', harnessSessionId: null },
  cwd: '/work/oak',
  workspace: {
    id: 'w1',
    name: 'oak',
    branch: 'oak',
    directoryPath: '/work/oak',
    targetBranch: 'main',
  },
  repo: { id: 'r1', name: 'demo', rootPath: '/code/demo', defaultBranch: 'main' },
} as unknown as Parameters<RunnerFactory>[0]

/** Starts one turn through the factory and returns the options Claude Code was given. */
async function optionsFor(apiKey: string | undefined) {
  const replay = recordedQuery(turns)
  const factory = claudeRunnerFactory({
    query: replay.fake,
    secrets: { get: async (key) => (key === ANTHROPIC_API_KEY_SECRET ? apiKey : undefined) },
  })
  let idle: () => void = () => {}
  const done = new Promise<void>((resolve) => (idle = resolve))
  const runner = await factory(rows, {
    onOutput: () => {},
    onStatus: (status) => status === 'idle' && idle(),
  })
  runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
  await done
  runner.close()
  return replay.runs[0]?.options
}

/** The names of the app's tools a chat starts with, by its part in a change. */
async function appToolNames(change?: {
  id: string
  role: 'coordinator' | 'context' | 'workspace'
}) {
  const replay = recordedQuery(turns)
  const tool = async () => ''
  const factory = claudeRunnerFactory({
    query: replay.fake,
    secrets: { get: async () => undefined },
    changeTools: () => ({
      ReadChange: tool,
      ReadWorkspaceDiff: tool,
      MessageWorkspace: tool,
      WaitForWorkspaces: tool,
      ReportBreakingChange: tool,
      UpdateNotes: tool,
    }),
  })
  const context = change
    ? {
        ...rows,
        ...(change.role !== 'workspace' && { workspace: undefined, repo: undefined }),
        change,
      }
    : rows
  let idle: () => void = () => {}
  const done = new Promise<void>((resolve) => (idle = resolve))
  const runner = await factory(context, {
    onOutput: () => {},
    onStatus: (status) => status === 'idle' && idle(),
  })
  runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
  await done
  runner.close()
  const options = replay.runs[0]?.options
  const server = options?.mcpServers?.[SESSION_TOOLS_SERVER]
  return { tools: server ? serverTools(server).map((t) => t.name) : [] }
}

describe('the change tools a chat starts with', () => {
  it('follow its part in the change', async () => {
    expect((await appToolNames({ id: 'c', role: 'coordinator' })).tools).toEqual([
      'ReadChange',
      'ReadWorkspaceDiff',
      'MessageWorkspace',
      'WaitForWorkspaces',
      'ReportBreakingChange',
      'UpdateNotes',
    ])
    expect((await appToolNames({ id: 'c', role: 'context' })).tools).toEqual([
      'ReadChange',
      'ReadWorkspaceDiff',
    ])
    const workspace = await appToolNames({ id: 'c', role: 'workspace' })
    expect(workspace.tools).toEqual(['ReadChange', 'MessageWorkspace', 'ReportBreakingChange'])
    expect((await appToolNames()).tools).toEqual([])
  })
})

describe('claudeRunnerFactory', () => {
  it('signs Claude Code in with the API key from Settings when there is one', async () => {
    const options = await optionsFor('sk-ant-test-key')
    expect(options?.env?.ANTHROPIC_API_KEY).toBe('sk-ant-test-key')
    expect(options?.cwd).toBe('/work/oak')
  })

  it('otherwise leaves Claude Code to its own login', async () => {
    const options = await optionsFor(undefined)
    // Whatever the user's login shell sets, if anything; nothing from us.
    expect(options?.env?.ANTHROPIC_API_KEY).toBe((await loginShellEnv()).ANTHROPIC_API_KEY)
  })
})

describe('locateClaude', () => {
  it('uses the chosen program when it can be run', () => {
    expect(locateClaude({ PATH: '' }, '/bin/sh')).toBe('/bin/sh')
  })

  it('says so when the chosen program can’t be run, instead of using another', () => {
    expect(() => locateClaude({ PATH: '/usr/bin:/bin' }, '/no/such/claude')).toThrow(
      /Settings → Advanced \(\/no\/such\/claude\)/,
    )
  })

  it('looks on the PATH when none is chosen', () => {
    expect(locateClaude({ PATH: '/nonexistent' }, undefined)).not.toBe('/nonexistent/claude')
  })
})

/** A fake Copilot that answers a session and its prompts. */
function fakeCopilot() {
  const agent = new FakeAgent()
  agent.handlers.initialize = () => ({ protocolVersion: 1 })
  agent.handlers['session/new'] = () => ({
    sessionId: 'copilot-session',
    models: {
      currentModelId: 'auto',
      availableModels: [
        { modelId: 'auto', name: 'Auto' },
        { modelId: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', _meta: { copilotUsage: '0.33x' } },
      ],
    },
  })
  agent.handlers['session/prompt'] = () => ({ stopReason: 'end_turn' })
  return agent
}

describe('copilotRunnerFactory', () => {
  it('starts Copilot in the workspace and tells the app the session to resume', async () => {
    const agent = fakeCopilot()
    const factory = copilotRunnerFactory({ copilotConnect: agent.connect })
    const ids: string[] = []
    let idle: () => void = () => {}
    const done = new Promise<void>((resolve) => (idle = resolve))
    const runner = await factory(rows, {
      onOutput: () => {},
      onStatus: (status) => status === 'idle' && idle(),
      onHarnessSessionId: (id) => ids.push(id),
    })
    expect(runner.agentType).toBe('copilot')
    runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
    await done
    runner.close()
    expect(agent.methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
    expect(agent.received[1]?.params.cwd).toBe('/work/oak')
    expect(ids).toEqual(['copilot-session'])
  })

  it('resumes the session a chat stored', async () => {
    const agent = fakeCopilot()
    agent.handlers['session/load'] = () => ({})
    const factory = copilotRunnerFactory({ copilotConnect: agent.connect })
    let idle: () => void = () => {}
    const done = new Promise<void>((resolve) => (idle = resolve))
    const stored = {
      ...rows,
      session: { id: 'session-1', harnessSessionId: 'earlier' },
    } as unknown as Parameters<RunnerFactory>[0]
    const runner = await factory(stored, {
      onOutput: () => {},
      onStatus: (status) => status === 'idle' && idle(),
    })
    runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
    await done
    runner.close()
    expect(agent.methods()).toEqual(['initialize', 'session/load', 'session/prompt'])
    expect(agent.received[1]?.params.sessionId).toBe('earlier')
  })
})

describe('the change tools of a Copilot chat', () => {
  /** What Copilot is offered as the app's tools, and what asking for each does. */
  async function coordinator() {
    const agent = fakeCopilot()
    const calls: string[] = []
    const tool = (name: string) => async () => {
      calls.push(name)
      return `${name} done`
    }
    const factory = copilotRunnerFactory({
      copilotConnect: agent.connect,
      changeTools: () => ({
        ReadChange: tool('ReadChange'),
        ReadWorkspaceDiff: tool('ReadWorkspaceDiff'),
        MessageWorkspace: tool('MessageWorkspace'),
        WaitForWorkspaces: tool('WaitForWorkspaces'),
        ReportBreakingChange: tool('ReportBreakingChange'),
        UpdateNotes: tool('UpdateNotes'),
      }),
    })
    let idle: () => void = () => {}
    const done = new Promise<void>((resolve) => (idle = resolve))
    const runner = await factory(
      {
        ...rows,
        workspace: undefined,
        repo: undefined,
        session: { id: 'coordinator', harnessSessionId: null, agentType: 'copilot' },
        change: { id: 'c', role: 'coordinator' },
      } as unknown as Parameters<RunnerFactory>[0],
      { onOutput: () => {}, onStatus: (status) => status === 'idle' && idle() },
    )
    runner.send({ turnId: 't1', userMessageId: 'm1', prompt: 'hi' })
    await done
    return { agent, runner, calls }
  }

  it('gives a coordinator on Copilot the same tools, and they work', async () => {
    const { agent, runner, calls } = await coordinator()
    const servers = (agent.received.find((m) => m.method === 'session/new')?.params.mcpServers ??
      []) as { name: string; url: string; headers: { name: string; value: string }[] }[]
    const ours = servers.find((server) => server.name === SESSION_TOOLS_SERVER)
    expect(ours).toBeDefined()
    const ask = async (method: string, params?: unknown) => {
      const response = await fetch(ours?.url ?? '', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: ours?.headers[0]?.value ?? '',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return (await response.json()) as { result: Record<string, unknown> }
    }
    const listed = (await ask('tools/list')).result.tools as { name: string }[]
    expect(listed.map((t) => t.name)).toEqual([
      'ReadChange',
      'ReadWorkspaceDiff',
      'MessageWorkspace',
      'WaitForWorkspaces',
      'ReportBreakingChange',
      'UpdateNotes',
    ])
    const sent = await ask('tools/call', {
      name: 'MessageWorkspace',
      arguments: { workspace: 'web', message: 'Add the field.' },
    })
    expect(JSON.stringify(sent.result)).toContain('MessageWorkspace done')
    expect(calls).toEqual(['MessageWorkspace'])
    runner.close()
  })
})

describe('agentRunnerFactory', () => {
  it('gives each chat the runner of its own agent', async () => {
    const agent = fakeCopilot()
    const factory = agentRunnerFactory({
      copilotConnect: agent.connect,
      query: recordedQuery(turns).fake,
    })
    const copilot = await factory(
      {
        ...rows,
        session: { id: 's', harnessSessionId: null, agentType: 'copilot' },
      } as unknown as Parameters<RunnerFactory>[0],
      { onOutput: () => {}, onStatus: () => {} },
    )
    const claude = await factory(
      {
        ...rows,
        session: { id: 's', harnessSessionId: null, agentType: 'claude' },
      } as unknown as Parameters<RunnerFactory>[0],
      { onOutput: () => {}, onStatus: () => {} },
    )
    expect(copilot.agentType).toBe('copilot')
    expect(claude.agentType).toBe('claude')
    copilot.close()
    claude.close()
  })
})

describe('copilotModelLister', () => {
  it('lists the models of the account, with their cost', async () => {
    const agent = fakeCopilot()
    const list = copilotModelLister({ copilotConnect: agent.connect })
    expect(await list()).toEqual({
      models: [
        { id: 'auto', label: 'Auto' },
        { id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5 (0.33x)' },
      ],
      problem: null,
      executable: null,
    })
  })

  it('says to sign in when Copilot wants authentication', async () => {
    const agent = fakeCopilot()
    agent.handlers['session/new'] = () => {
      throw new Error('Authentication required')
    }
    expect(await copilotModelLister({ copilotConnect: agent.connect })()).toMatchObject({
      models: [],
      problem: expect.stringContaining('copilot login'),
    })
  })
})
