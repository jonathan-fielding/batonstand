import { randomUUID } from 'node:crypto'
import type {
  Options,
  Query,
  query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { type HttpServer, httpMcp, NeedsAuth } from './http-mcp.ts'
import { serverTools, toolContent } from './tool-server.ts'

export interface RecordedTurn {
  turnId: string
  prompt: string
  messages: SDKMessage[]
  /**
   * Calls to the session's MCP tools really run, through the PreToolUse hooks, and their
   * answers replace the recorded ones.
   */
  runTools?: boolean
}

export interface RecordedRun {
  options: Options
  prompts: SDKUserMessage[]
  interrupted: number
  closed: boolean
  /** Messages that arrived mid-turn and joined it at a tool result, like a steer. */
  steered: SDKUserMessage[]
  /** Tool calls it asked `canUseTool` about, with the answers (default permission mode). */
  approvals: { toolName: string; behavior: string; updatedPermissions?: unknown[] }[]
  /** Permission modes it was switched to (`setPermissionMode`). */
  modes: string[]
}

/** The `/` commands a replayed session says it has. */
const RECORDED_COMMANDS = [
  {
    name: 'compact',
    description: 'Free up context by summarizing the conversation so far',
    argumentHint: '<instructions>',
    builtin: true,
  },
  { name: 'context', description: 'Show current context usage', argumentHint: '', builtin: true },
  { name: 'review-notes', description: 'Review the notes', argumentHint: '' },
]

/** A server of the session's that's reached over the network. */
const remote = (config: unknown) =>
  config && typeof config === 'object' && 'url' in config ? (config as HttpServer) : undefined

/** How a replayed session's remote servers answer `mcpServerStatus`. */
async function remoteStatus([name, config]: [string, unknown]) {
  const server = remote(config)
  if (!server) return undefined
  const base = { name, scope: 'dynamic', source: 'dynamic' }
  try {
    await httpMcp(server, 'initialize')
    const { tools } = (await httpMcp(server, 'tools/list')) as { tools: { name: string }[] }
    return { ...base, status: 'connected', tools }
  } catch (error) {
    if (error instanceof NeedsAuth) return { ...base, status: 'needs-auth' }
    return { ...base, status: 'failed', error: (error as Error).message }
  }
}

/** What runs a replayed call of one of the session's MCP tools; undefined for other tools. */
function replayable(options: Options, use: Block) {
  const [, server = '', name = ''] = /^mcp__(.+?)__(.+)$/.exec(use.name ?? '') ?? []
  const config = options.mcpServers?.[server]
  const definition = config && serverTools(config).find((tool) => tool.name === name)
  const elsewhere = remote(config)
  if (!definition && !elsewhere) return undefined
  return { name, definition, elsewhere }
}

/** Runs the PreToolUse hooks for a call, as Claude Code does first, and says what they decide. */
async function preToolUse(options: Options, permissionMode: string, use: Block) {
  let asks = false
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    if (matcher.matcher && !new RegExp(`^(?:${matcher.matcher})$`).test(use.name ?? '')) continue
    for (const hook of matcher.hooks) {
      const said = (await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: use.name ?? '',
          tool_input: use.input ?? {},
          tool_use_id: use.id ?? '',
          permission_mode: permissionMode,
          cwd: options.cwd ?? '',
        } as Parameters<typeof hook>[0],
        use.id,
        { signal: new AbortController().signal },
      )) as { hookSpecificOutput?: Record<string, unknown> }
      const decided = said.hookSpecificOutput
      if (decided?.permissionDecision === 'deny') {
        return { denied: String(decided.permissionDecisionReason), asks }
      }
      asks ||= decided?.permissionDecision === 'ask'
    }
  }
  return { asks }
}

/** A replayed call of one of the session's MCP tools, run as Claude Code would run it. */
async function runTool(
  { name, definition, elsewhere }: NonNullable<ReturnType<typeof replayable>>,
  input: Record<string, unknown>,
): Promise<{ content: unknown[]; isError: boolean }> {
  if (!definition) {
    const answer = await httpMcp(elsewhere as HttpServer, 'tools/call', {
      name,
      arguments: input,
    }).catch((error: Error) => ({
      isError: true,
      content: [{ type: 'text', text: error.message }],
    }))
    const { content, isError } = answer as { content: unknown[]; isError?: boolean }
    return { content, isError: isError ?? false }
  }
  const answer = await toolContent(definition, input)
  return {
    isError: 'isError' in answer,
    // As the model's API has pictures, which is how Claude Code reports them.
    content: answer.content.map((block) =>
      block.type === 'image'
        ? {
            type: 'image',
            source: { type: 'base64', media_type: block.mimeType, data: block.data },
          }
        : block,
    ),
  }
}

/** Tools Claude Code asks `canUseTool` about in every permission mode. */
const ALWAYS_ASKS = new Set(['ExitPlanMode', 'AskUserQuestion'])

/** The tool result Claude Code gives the model once a plan or questions are answered. */
function answeredResult(toolName: string, input: Record<string, unknown>): string | undefined {
  if (toolName === 'ExitPlanMode') {
    return 'User has approved your plan. You can now start coding.'
  }
  if (toolName === 'AskUserQuestion' && typeof input.answers === 'object' && input.answers) {
    const pairs = Object.entries(input.answers as Record<string, string>)
      .map(([question, answer]) => `"${question}"="${answer}"`)
      .join(', ')
    return `Your questions have been answered: ${pairs}. You can now continue with these answers in mind.`
  }
  return undefined
}

type Block = {
  type: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
}
const contentBlocks = (message: SDKMessage): Block[] => {
  const content = (message as { message?: { content?: unknown } }).message?.content
  return Array.isArray(content) ? (content as Block[]) : []
}

/** What Claude Code sends when a turn is interrupted: a note from the user, then a failed result. */
export function interruptedMessages(sessionId: unknown): SDKMessage[] {
  return [
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
      parent_tool_use_id: null,
      session_id: sessionId,
    },
    {
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null'],
      session_id: sessionId,
    },
  ] as unknown as SDKMessage[]
}

/**
 * A stand-in for the SDK's `query` that answers each user message with the next recorded turn
 * (tests, and debug builds' end-to-end tests). `delayMs` spaces the messages out; `failAfter`
 * makes the harness die after that many messages of a turn. Turns are reused in a loop when
 * `loop` is set. An interrupt ends the current turn the way Claude Code does. `freshIds` gives
 * every message a new `uuid`, as a real session would. A message that arrives while a turn is
 * replaying joins that turn at its next tool result, as Claude Code does with a steer; with no
 * tool result left, it gets a turn of its own afterwards.
 */
export function recordedQuery(
  turns: readonly RecordedTurn[],
  {
    delayMs = 0,
    failAfter,
    loop = false,
    freshIds = false,
  }: { delayMs?: number; failAfter?: number; loop?: boolean; freshIds?: boolean } = {},
) {
  const runs: RecordedRun[] = []
  let next = 0
  const fake = (({
    prompt,
    options,
  }: {
    prompt: AsyncIterable<SDKUserMessage>
    options?: Options
  }) => {
    const run: RecordedRun = {
      options: options ?? {},
      prompts: [],
      interrupted: 0,
      closed: false,
      steered: [],
      approvals: [],
      modes: [],
    }
    // Like Claude Code in its default mode: ask `canUseTool` before each tool result.
    // In any mode for plans and questions (an ExitPlanMode or AskUserQuestion recording).
    let mode = options?.permissionMode
    const toolUses = new Map<string, Block>()
    /** `held`: a hook wants the user asked, whatever the mode. */
    const ask = async (message: SDKMessage, held = false): Promise<SDKMessage> => {
      const asks = options?.canUseTool
      if (!asks || message.type !== 'user') return message
      const blocks = contentBlocks(message)
      const result = blocks.find((block) => block.type === 'tool_result')
      const use = result?.tool_use_id ? toolUses.get(result.tool_use_id) : undefined
      if (!result || !use?.name) return message
      if (mode !== 'default' && !held && !ALWAYS_ASKS.has(use.name)) return message
      const input = use.input ?? {}
      const command = typeof input.command === 'string' ? input.command : undefined
      const answered = await asks(use.name, input, {
        signal: new AbortController().signal,
        suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: use.name, ...(command && { ruleContent: command }) }],
            behavior: 'allow',
            destination: 'localSettings',
          },
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
        ],
        toolUseID: use.id ?? '',
        requestId: randomUUID(),
      })
      const answer = answered ?? { behavior: 'deny' as const, message: 'No answer' }
      if (answer.behavior === 'allow') {
        run.approvals.push({
          toolName: use.name,
          behavior: 'allow',
          updatedPermissions: answer.updatedPermissions,
        })
        for (const update of answer.updatedPermissions ?? []) {
          if (update.type === 'setMode') mode = update.mode
        }
        // The answer the user gave is what the model reads, as with Claude Code.
        const text = answeredResult(use.name, answer.updatedInput ?? input)
        if (!text) return message
        return {
          ...message,
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: use.id, content: text }],
          },
        } as SDKMessage
      }
      run.approvals.push({ toolName: use.name, behavior: 'deny' })
      // Denied: the tool didn't run, and the model is told why.
      return {
        ...message,
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: use.id, is_error: true, content: answer.message },
          ],
        },
      } as SDKMessage
    }
    runs.push(run)
    let stopRequested = false
    // Read input as it comes, so a message can arrive mid-turn.
    const inbox: SDKUserMessage[] = []
    let inputEnded = false
    let wake: (() => void) | undefined
    void (async () => {
      for await (const user of prompt) {
        inbox.push(user)
        wake?.()
      }
      inputEnded = true
      wake?.()
    })()
    const isToolResult = (message: SDKMessage) =>
      message.type === 'user' &&
      Array.isArray(message.message.content) &&
      message.message.content.some((block) => block.type === 'tool_result')
    async function* messages() {
      for (;;) {
        while (inbox.length === 0) {
          if (inputEnded || run.closed) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
        const user = inbox.shift() as SDKUserMessage
        run.prompts.push(user)
        const turn = turns[loop ? next % turns.length : next]
        next++
        if (!turn) throw new Error('No more recorded turns')
        stopRequested = false
        for (const [i, message] of turn.messages.entries()) {
          if (run.closed) return
          if (stopRequested) {
            // Like Claude Code: the turn ends early with an interrupted result.
            yield* interruptedMessages((turn.messages[0] as { session_id?: unknown })?.session_id)
            break
          }
          if (failAfter !== undefined && i === failAfter)
            throw new Error('claude exited with code 1')
          await new Promise((resolve) => setTimeout(resolve, delayMs))
          if (run.closed) return
          if (isToolResult(message)) run.steered.push(...inbox.splice(0))
          for (const block of contentBlocks(message)) {
            if (message.type === 'assistant' && block.type === 'tool_use' && block.id) {
              toolUses.set(block.id, block)
            }
          }
          let answered: SDKMessage
          const result =
            turn.runTools && options && isToolResult(message)
              ? contentBlocks(message).find((b) => b.type === 'tool_result')
              : undefined
          const use = result?.tool_use_id ? toolUses.get(result.tool_use_id) : undefined
          const called = use && options && replayable(options, use)
          if (use && options && called) {
            // The recording's own account of the result goes: it's no longer true.
            const { tool_use_result: _, ...rest } = message as SDKUserMessage
            const answering = (content: unknown, isError: boolean) =>
              ({
                ...rest,
                message: {
                  role: 'user',
                  content: [
                    { type: 'tool_result', tool_use_id: use.id, content, is_error: isError },
                  ],
                },
              }) as unknown as SDKMessage
            // In Claude Code's order: the hooks, then the question, then the call.
            const hooked = await preToolUse(options, mode ?? 'default', use)
            if (hooked.denied !== undefined) {
              answered = answering([{ type: 'text', text: hooked.denied }], true)
            } else {
              const asked = await ask(message, hooked.asks)
              if (asked !== message) answered = asked
              else {
                const ran = await runTool(called, use.input ?? {})
                answered = answering(ran.content, ran.isError)
              }
            }
          } else answered = await ask(message)
          if (run.closed) return
          // Replaying a turn again would repeat its ids, which a session log keeps only once.
          yield freshIds && 'uuid' in answered ? { ...answered, uuid: randomUUID() } : answered
        }
      }
    }
    return Object.assign(messages(), {
      supportedCommands: async () => RECORDED_COMMANDS,
      mcpServerStatus: async () => {
        const all = Object.entries(options?.mcpServers ?? {})
        return (await Promise.all(all.map(remoteStatus))).filter(Boolean)
      },
      // The "browser" of a test visits the address, which a fake server takes as approval.
      mcpAuthenticate: async (name: string) => {
        const server = remote(options?.mcpServers?.[name])
        if (!server) throw new Error(`No server “${name}”`)
        return { requiresUserAction: true, authUrl: new URL('/authorize', server.url).href }
      },
      mcpClearAuth: async (name: string) => {
        const server = remote(options?.mcpServers?.[name])
        if (server) await fetch(new URL('/signout', server.url), { method: 'POST' })
        return {}
      },
      interrupt: async () => {
        run.interrupted++
        stopRequested = true
        return undefined
      },
      close: () => {
        run.closed = true
      },
      setPermissionMode: async (next: Options['permissionMode']) => {
        run.modes.push(next ?? '')
        mode = next
        return undefined
      },
    }) as unknown as Query
  }) as typeof query
  return { fake, runs }
}
