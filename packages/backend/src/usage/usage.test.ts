import { join } from 'node:path'
import type {
  AgentRunner,
  ApprovalRequest,
  McpUsageLogging,
  RunnerListeners,
  TurnRequest,
} from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { fixtureDir } from '../git/test-repos.ts'
import { createSessionLog } from '../sessions/log.ts'
import { createSessionService } from '../sessions/service.ts'
import { createUsage, errorArea, USAGE_KEY_SECRET } from './usage.ts'

function heard(logging: Record<string, McpUsageLogging> = {}, secrets = new Map<string, string>()) {
  const usage = createUsage({
    secrets: {
      get: async (key) => secrets.get(key),
      set: async (key, value) => void secrets.set(key, value),
    },
    mcpLogging: (server) => logging[server],
  })
  const events: { name: string; event: Record<string, unknown> }[] = []
  usage.watch((name, event) => events.push({ name, event }))
  const all = async () => {
    await usage.settled()
    return events
  }
  return { usage, all, secrets }
}

const chat = { sessionId: 'session-1', workspaceId: 'workspace-1' }

describe('usage', () => {
  it('names a chat by a code made with this Mac’s key, never by its id', async () => {
    const one = heard()
    one.usage.chatStarted(chat, 'claude-opus-5-5')
    one.usage.chatStarted(chat, undefined)
    const [first, second] = await one.all()
    expect(first?.event.chatKey).toMatch(/^[0-9a-f]{32}$/)
    expect(second?.event.chatKey).toBe(first?.event.chatKey)
    expect(JSON.stringify(first)).not.toContain('session-1')
    expect(one.secrets.has(USAGE_KEY_SECRET)).toBe(true)

    const other = heard()
    other.usage.chatStarted(chat, undefined)
    expect((await other.all())[0]?.event.chatKey).not.toBe(first?.event.chatKey)
  })

  it('names a change by a code of its own, on its chats, and never by its id', async () => {
    const { usage, all } = heard()
    usage.chatStarted({ ...chat, changeId: 'change-1' }, undefined)
    usage.chatStarted({ ...chat, changeId: 'change-2' }, undefined)
    usage.chatStarted(chat, undefined)
    usage.changeMessage('change-1', {})
    const [one, two, none, message] = await all()
    expect(one?.event.changeCode).toMatch(/^[0-9a-f]{32}$/)
    expect(two?.event.changeCode).not.toBe(one?.event.changeCode)
    expect(none?.event).not.toHaveProperty('changeCode')
    expect(message?.event.changeCode).toBe(one?.event.changeCode)
    expect(one?.event.changeCode).not.toBe(one?.event.chatKey)
    expect(JSON.stringify([one, two, message])).not.toContain('change-')
  })

  it('says of an MCP server only what the user chose', async () => {
    const { usage, all } = heard({ shown: 'name', hidden: 'off', counted: 'count' })
    usage.toolUsed(chat, undefined, 'mcp__shown__search', '1')
    usage.toolUsed(chat, undefined, 'mcp__hidden__search', '2')
    usage.toolUsed(chat, undefined, 'mcp__counted__search', '3')
    usage.toolUsed(chat, undefined, 'mcp__claude_ai_Private__search', '4')
    usage.toolUsed(chat, undefined, 'mcp__ext_jira_abc123__get', '5')
    usage.toolUsed(chat, undefined, 'mcp__batonstand__notify', '6')
    usage.toolUsed(chat, undefined, 'SecretTool', '7')
    expect((await all()).map(({ event: { chatKey: _, ...rest } }) => rest)).toEqual([
      { tool: 'mcp', mcpServer: 'shown' },
      { tool: 'mcp' },
      { tool: 'mcp' },
      { tool: 'extension' },
      { tool: 'app' },
      { tool: 'builtin-other' },
    ])
  })

  it('drops what doesn’t fit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { usage, all } = heard()
    usage.uiUsed('what I typed' as never)
    usage.uiUsed('find')
    expect(await all()).toEqual([{ name: 'usage.ui.used', event: { surface: 'find' } }])
    vi.restoreAllMocks()
  })

  it('puts a failed command in its part of the app', () => {
    expect(errorArea('sessions.send')).toBe('agent')
    expect(errorArea('diff.get')).toBe('git')
    expect(errorArea('pullRequests.merge')).toBe('github')
    expect(errorArea('plugins.confirm')).toBe('extension')
    expect(errorArea('repos.add')).toBe('app')
  })
})

describe('a chat’s usage', () => {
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

  it('is counted from its start to the end of a turn, with none of its words', async () => {
    const { usage, all } = heard()
    let listeners: RunnerListeners | undefined
    let turn: TurnRequest | undefined
    const runner: AgentRunner = {
      agentType: 'claude',
      status: 'idle',
      send: (sent) => {
        turn = sent
        listeners?.onStatus('working')
      },
      steer: () => undefined,
      interrupt: async () => {},
      close: () => {},
    }
    const sessions = createSessionService({
      db,
      log: createSessionLog(db),
      usage,
      createRunner: async (_, given) => {
        listeners = given
        return runner
      },
    })
    const { id } = await sessions.create(workspaceId, { model: 'claude-sonnet-5-5' })
    await sessions.send(id, { message: 'the secret plan' })
    await sessions.send(id, { message: 'and the other secret', mode: 'queue' })
    listeners?.onOutput({
      turnId: turn?.turnId,
      rawPayload: {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat secret' } }],
        },
      },
    })
    const request: ApprovalRequest = {
      kind: 'tool',
      requestId: 'r1',
      toolName: 'Bash',
      input: { command: 'cat secret' },
      isEdit: false,
      hasSessionSuggestions: false,
    }
    const answered = listeners?.requestApproval?.(request, new AbortController().signal)
    sessions.resolveApproval(id, 'r1', { kind: 'tool', decision: 'deny' })
    await answered
    await sessions.interrupt(id)
    listeners?.onStatus('idle', turn?.turnId)
    await vi.waitFor(async () =>
      expect((await all()).map((one) => one.name)).toContain('usage.turn.finished'),
    )

    const events = await all()
    expect(events.map((one) => one.name)).toEqual([
      'usage.chat.started',
      'usage.message.sent',
      'usage.message.sent',
      'usage.tool.used',
      'usage.approval.decided',
      'usage.turn.finished',
    ])
    expect(events.at(-1)?.event).toMatchObject({
      model: 'sonnet',
      toolCalls: 1,
      approvalsAsked: 1,
      approvalsDenied: 1,
      outcome: 'stopped',
    })
    expect(JSON.stringify(events)).not.toMatch(/secret|oak|demo/)
  })
})
