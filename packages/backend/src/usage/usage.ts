import { createHmac, randomBytes } from 'node:crypto'
import {
  builtInTool,
  type ErrorCode,
  EXTENSION_SERVER_PREFIX,
  type McpUsageLogging,
  modelFamily,
  SESSION_TOOLS_SERVER,
  type USAGE_AREAS,
  type UsageEvent,
  type UsageEventName,
  UsageEvents,
  type UsageSurface,
  type UsageTool,
} from '@batonstand/protocol'
import type { Secrets } from '../secrets.ts'

/**
 * Says how the app is used, as it happens, to whoever listens: extensions allowed to count it.
 * Nothing is kept here. Every event is checked against its schema, so only what that allows
 * leaves, and a chat is named by a code made with a key that never leaves this Mac's secrets.
 */

/** The secret the chats' codes are made with. */
export const USAGE_KEY_SECRET = 'usage.chatKey'

/** Which chat's repository an event is about, for extensions turned off in it. Not sent. */
export interface UsageScope {
  workspaceId?: string
  repoId?: string
}

export type UsageListener = <N extends UsageEventName>(
  name: N,
  event: UsageEvent<N>,
  scope: UsageScope,
) => void

export interface UsageOptions {
  secrets: Pick<Secrets, 'get' | 'set'>
  /** What the user lets be counted of one of their MCP servers; undefined if it isn't theirs. */
  mcpLogging: (server: string) => McpUsageLogging | undefined
}

export interface ChatRef {
  sessionId: string
  /** None for a chat about a whole change. */
  workspaceId?: string
  /** The change the chat is part of, if any. */
  changeId?: string
}

interface Turn {
  startedAt: number
  model: string | null | undefined
  tools: Set<string>
  asked: number
  denied: number
}

export type ApprovalAnswer = 'allow' | 'deny' | 'session' | 'always'

const MAX = 1_000_000

export function createUsage({ secrets, mcpLogging }: UsageOptions) {
  const listeners = new Set<UsageListener>()
  const turns = new Map<string, Turn>()
  let key: Promise<string> | undefined

  function chatKeyFor(sessionId: string): Promise<string> {
    key ??= (async () => {
      const kept = await secrets.get(USAGE_KEY_SECRET)
      if (kept) return kept
      const made = randomBytes(32).toString('hex')
      await secrets.set(USAGE_KEY_SECRET, made)
      return made
    })()
    // Tried again next time, if secrets can't be reached yet.
    key.catch(() => {
      key = undefined
    })
    return key.then((secret) =>
      createHmac('sha256', secret).update(sessionId).digest('hex').slice(0, 32),
    )
  }

  /** A change's code: made like a chat's, from the same key. */
  const changeCodeFor = (changeId: string) => chatKeyFor(`change:${changeId}`)

  /** One at a time, so events are heard in the order they happened. */
  let queue: Promise<void> = Promise.resolve()
  function emit<N extends UsageEventName>(
    name: N,
    make: () => UsageEvent<N> | Promise<UsageEvent<N>>,
    scope: UsageScope = {},
  ): void {
    if (listeners.size === 0) return
    queue = queue
      .then(async () => {
        const checked = UsageEvents[name].safeParse(await make())
        if (!checked.success) {
          console.warn(`[usage] ${name} was dropped: it doesn’t fit its schema`)
          return
        }
        for (const listener of listeners) listener(name, checked.data as UsageEvent<N>, scope)
      })
      .catch((error) => console.warn(`[usage] ${name}:`, error))
  }

  /** An event about a change: its code, and what else is said of it. */
  function emitForChange<
    N extends
      | 'usage.change.created'
      | 'usage.change.workspace'
      | 'usage.change.message'
      | 'usage.change.shipped'
      | 'usage.change.archived',
  >(name: N, changeId: string, scope: UsageScope, event?: Omit<UsageEvent<N>, 'changeCode'>): void {
    emit(
      name,
      async () => ({ changeCode: await changeCodeFor(changeId), ...event }) as UsageEvent<N>,
      scope,
    )
  }

  /** What may be said of a tool; undefined for one the user doesn't want counted. */
  function toolOf(name: string): { tool: UsageTool; mcpServer?: string } | undefined {
    if (!name.startsWith('mcp__')) return { tool: builtInTool(name) }
    const server = name.slice('mcp__'.length).split('__')[0] ?? ''
    if (server === SESSION_TOOLS_SERVER) return { tool: 'app' }
    const logging = mcpLogging(server)
    if (logging === 'off') return undefined
    if (logging === 'name') return { tool: 'mcp', mcpServer: server }
    if (logging === undefined && server.startsWith(EXTENSION_SERVER_PREFIX)) {
      return { tool: 'extension' }
    }
    return { tool: 'mcp' }
  }

  return {
    watch(listener: UsageListener): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Settles once everything said so far has been heard. */
    settled: () => queue,
    launch(event: UsageEvent<'usage.launch'>) {
      emit('usage.launch', () => event)
    },
    chatStarted({ sessionId, workspaceId, changeId }: ChatRef, model: string | null | undefined) {
      emit(
        'usage.chat.started',
        async () => ({
          chatKey: await chatKeyFor(sessionId),
          model: modelFamily(model),
          ...(changeId && { changeCode: await changeCodeFor(changeId) }),
        }),
        { workspaceId },
      )
    },
    messageSent(
      { sessionId, workspaceId }: ChatRef,
      sent: Omit<UsageEvent<'usage.message.sent'>, 'chatKey'>,
    ) {
      emit('usage.message.sent', async () => ({ chatKey: await chatKeyFor(sessionId), ...sent }), {
        workspaceId,
      })
    },
    turnStarted(turnId: string, model: string | null | undefined) {
      turns.set(turnId, { startedAt: Date.now(), model, tools: new Set(), asked: 0, denied: 0 })
    },
    /** The agent called a tool; `toolUseId` tells a call said twice from two. */
    toolUsed(
      { sessionId, workspaceId }: ChatRef,
      turnId: string | undefined,
      name: string,
      toolUseId: string,
    ) {
      const turn = turnId === undefined ? undefined : turns.get(turnId)
      if (turn?.tools.has(toolUseId)) return
      const tool = toolOf(name)
      if (!tool) return
      turn?.tools.add(toolUseId)
      emit('usage.tool.used', async () => ({ chatKey: await chatKeyFor(sessionId), ...tool }), {
        workspaceId,
      })
    },
    approvalAsked(turnId: string | undefined, toolName: string) {
      const turn = turnId === undefined ? undefined : turns.get(turnId)
      if (turn && toolOf(toolName)) turn.asked++
    },
    approvalDecided(
      { workspaceId }: ChatRef,
      turnId: string | undefined,
      toolName: string,
      answer: ApprovalAnswer,
    ) {
      const tool = toolOf(toolName)
      if (!tool) return
      const turn = turnId === undefined ? undefined : turns.get(turnId)
      if (turn && answer === 'deny') turn.denied++
      emit(
        'usage.approval.decided',
        () => ({
          ...tool,
          decision: answer === 'deny' ? 'deny' : 'allow',
          scope: answer === 'session' || answer === 'always' ? answer : 'once',
        }),
        { workspaceId },
      )
    },
    turnFinished(
      { sessionId, workspaceId, changeId }: ChatRef,
      turnId: string,
      outcome: UsageEvent<'usage.turn.finished'>['outcome'],
    ) {
      // One that began before the app did has nothing to say.
      const turn = turns.get(turnId)
      if (!turn) return
      turns.delete(turnId)
      const durationMs = Math.max(0, Date.now() - turn.startedAt)
      emit(
        'usage.turn.finished',
        async () => ({
          chatKey: await chatKeyFor(sessionId),
          model: modelFamily(turn.model),
          durationMs,
          toolCalls: Math.min(turn.tools.size, MAX),
          approvalsAsked: Math.min(turn.asked, MAX),
          approvalsDenied: Math.min(turn.denied, MAX),
          outcome,
          ...(changeId && { changeCode: await changeCodeFor(changeId) }),
        }),
        { workspaceId },
      )
    },
    changeCreated(
      changeId: string,
      event: Omit<UsageEvent<'usage.change.created'>, 'changeCode'>,
      scope: UsageScope,
    ) {
      emitForChange('usage.change.created', changeId, scope, event)
    },
    changeWorkspace(changeId: string, action: 'added' | 'removed', scope: UsageScope) {
      emitForChange('usage.change.workspace', changeId, scope, { action })
    },
    changeMessage(changeId: string, scope: UsageScope) {
      emitForChange('usage.change.message', changeId, scope)
    },
    changeShipped(
      changeId: string,
      event: Omit<UsageEvent<'usage.change.shipped'>, 'changeCode'>,
      scope: UsageScope,
    ) {
      emitForChange('usage.change.shipped', changeId, scope, event)
    },
    changeArchived(changeId: string, scope: UsageScope) {
      emitForChange('usage.change.archived', changeId, scope)
    },
    workspaceChanged(event: UsageEvent<'usage.workspace.changed'>, scope: UsageScope) {
      emit('usage.workspace.changed', () => event, scope)
    },
    pullRequest(state: 'opened' | 'merged', scope: UsageScope) {
      emit('usage.pullRequest', () => ({ state }), scope)
    },
    uiUsed(surface: UsageSurface) {
      emit('usage.ui.used', () => ({ surface }))
    },
    error(area: (typeof USAGE_AREAS)[number], code: ErrorCode) {
      emit('usage.error', () => ({ area, code }))
    },
    pluginChanged(event: UsageEvent<'usage.plugin.changed'>) {
      emit('usage.plugin.changed', () => event)
    },
  }
}
export type Usage = ReturnType<typeof createUsage>

/** Which part of the app a command that failed belongs to. */
export function errorArea(command: string): (typeof USAGE_AREAS)[number] {
  const [family = ''] = command.split('.')
  if (family === 'sessions' || family === 'agent') return 'agent'
  if (['git', 'diff', 'checkpoints'].includes(family)) return 'git'
  if (['github', 'pullRequests'].includes(family)) return 'github'
  if (family === 'extensions' || family === 'plugins') return 'extension'
  return 'app'
}
