import type { Options, Query, query, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ApprovalRequest } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { ClaudeRunner, type ClaudeRunnerOptions } from './claude-runner.ts'
import { mcpSignIn, mcpStatuses } from './mcp.ts'
import { type RecordedTurn, recordedQuery } from './recorded-query.ts'
import { toolServer } from './tool-server.ts'

/** The user's MCP servers in a session, and asking Claude Code about them. */

const theirs = { type: 'http' as const, url: 'https://x.example/mcp', headers: { 'X-Key': 'k' } }
const ours = toolServer('app', [])

/** One turn, calling a tool of the user's server `docs`; returns what happened. */
async function turn(options: Partial<ClaudeRunnerOptions>, planMode = false) {
  const call = {
    turnId: 't',
    prompt: 'go',
    messages: [
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'u1', name: 'mcp__docs__write', input: {} }],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'done' }] },
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'ok' },
    ],
  } as unknown as RecordedTurn
  const { fake, runs } = recordedQuery([call])
  const requests: ApprovalRequest[] = []
  let idle: () => void = () => {}
  const runner = new ClaudeRunner(
    { cwd: '/workspace', query: fake, mcpServers: { app: ours }, ...options },
    {
      onOutput: () => {},
      onStatus: (status) => status === 'idle' && idle(),
      requestApproval: async (request) => {
        requests.push(request)
        return { kind: 'tool', decision: 'deny' }
      },
    },
  )
  const done = new Promise<void>((resolve) => (idle = resolve))
  runner.send({ turnId: 't', userMessageId: 'm', prompt: 'go', planMode })
  await done
  runner.close()
  return { options: runs[0]?.options as Options, requests }
}

describe('a session with the user’s servers', () => {
  it('gets them beside the app’s own, sent off the command line', async () => {
    const { options } = await turn({ userServers: { docs: theirs, app: theirs } })
    expect(options.mcpServersDelivery).toBe('initialize')
    expect(options.mcpServers?.docs).toEqual(theirs)
    // A server of theirs can't stand in for the app's.
    expect(options.mcpServers?.app).toBe(ours)
  })

  it('changes nothing about delivery without any', async () => {
    const { options } = await turn({ userServers: {} })
    expect(options).not.toHaveProperty('mcpServersDelivery')
    expect(Object.keys(options.mcpServers ?? {})).toEqual(['app'])
  })

  it('asks about their tools with approvals on, unlike the app’s own', async () => {
    const { requests } = await turn({ userServers: { docs: theirs }, toolApprovals: true })
    expect(requests).toMatchObject([{ kind: 'tool', toolName: 'mcp__docs__write' }])
  })
})

describe('asking Claude Code about servers', () => {
  /** A stand-in session with the given states, one per look. */
  function session(
    looks: string[],
    extra: Record<string, unknown> = {},
    messages: () => AsyncGenerator<SDKMessage> = async function* () {
      await new Promise(() => {})
      yield* []
    },
  ) {
    const seen: { options?: Options; closed: boolean } = { closed: false }
    const fake = (({ options }: { options: Options }) => {
      seen.options = options
      return Object.assign(messages(), {
        mcpServerStatus: async () => [
          { name: 'docs', status: looks.length > 1 ? looks.shift() : looks[0] },
        ],
        close: () => {
          seen.closed = true
        },
        ...extra,
      }) as unknown as Query
    }) as unknown as typeof query
    return { fake, seen }
  }
  const base = { cwd: '/home', servers: { docs: theirs }, pollMs: 1 }

  it('waits for servers still connecting, asks no model, and ends the session', async () => {
    const { fake, seen } = session(['pending', 'pending', 'connected'])
    expect(await mcpStatuses({ ...base, query: fake })).toMatchObject([{ status: 'connected' }])
    expect(seen.closed).toBe(true)
    expect(seen.options).toMatchObject({
      mcpServersDelivery: 'initialize',
      persistSession: false,
      settingSources: ['user'],
    })
  })

  it('says what Claude Code said when it stops', async () => {
    const { fake } = session(['pending'], {}, async function* () {
      yield* []
      throw new Error('unknown option')
    })
    await expect(mcpStatuses({ ...base, query: fake })).rejects.toThrow('unknown option')
  })

  it('suggests Claude Code’s own sign-in where it can’t do it from here', async () => {
    const { fake } = session(['needs-auth'])
    await expect(
      mcpSignIn({ ...base, query: fake, name: 'docs', onUrl: () => {} }),
    ).rejects.toThrow('claude mcp login')
  })

  it('has nothing to do for a server that’s already connected', async () => {
    const { fake } = session(['connected'])
    await mcpSignIn({
      ...base,
      query: fake,
      name: 'docs',
      onUrl: () => {
        throw new Error('no page is needed')
      },
    })
  })

  it('gives up with the signal, ending the session', async () => {
    const { fake, seen } = session(['pending'])
    const stop = new AbortController()
    const asking = mcpStatuses({ ...base, query: fake, signal: stop.signal })
    stop.abort()
    await expect(asking).rejects.toThrow()
    expect(seen.closed).toBe(true)
  })

  it('works with the replayed sessions of tests', async () => {
    const { fake } = recordedQuery([], { loop: true })
    expect(await mcpStatuses({ ...base, servers: {}, query: fake })).toEqual([])
  })
})
