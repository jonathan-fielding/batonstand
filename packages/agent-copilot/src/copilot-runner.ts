import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import type {
  AgentRunner,
  ApprovalDecision,
  ApprovalRequest,
  RunnerListeners,
  RunnerStatus,
  TurnRequest,
} from '@batonstand/protocol'
import { AcpConnection, AcpError, type Connect, MethodNotFound, spawnTransport } from './acp.ts'
import { COPILOT_SIGN_IN } from './copilot-executable.ts'
import { type HttpTool, serveTools, type ToolEndpoint } from './mcp-http.ts'
import { type AcpUsage, type ToolInfo, Translator } from './translate.ts'

/** An MCP server reached over the network, for the session as the user configured it. */
export interface RemoteServer {
  type: 'http' | 'sse'
  url: string
  headers?: Record<string, string>
}

/** A call that needs the user's yes, as the session's own tools say. */
export interface ApprovalNeeded {
  note: string
  approved(): void
}

export interface CopilotRunnerOptions {
  /** The workspace folder. */
  cwd: string
  /** Other folders the agent may edit. */
  additionalDirectories?: string[]
  /** The harness session to resume (stored from an earlier run). */
  resume?: string
  /** The `copilot` binary. */
  executablePath?: string
  /** Environment for the process (the login shell's plus BATONSTAND_*). */
  env?: Record<string, string>
  /** The process's stderr, for the agents log. */
  onStderr?: (line: string) => void
  /** Tests: where the agent comes from, in place of starting `copilot`. */
  connect?: Connect
  /** Ask before tools that change things; off, the agent's requests are granted. */
  toolApprovals?: boolean
  /** The app's own tools, by server name: served over HTTP, and allowed without asking. */
  ownTools?: Record<string, readonly HttpTool[]>
  /** Extensions' tools, by server name: served the same way, but asked about as the user's. */
  extensionTools?: Record<string, readonly HttpTool[]>
  /** The user's own MCP servers. */
  userServers?: Record<string, RemoteServer>
  /** Tools that always ask first (full names, `mcp__<server>__<tool>`). */
  alwaysAsk?: readonly string[]
  /** What the user is told about a tool of `alwaysAsk`. */
  askNotes?: Record<string, string>
  /** Asked before each call of an own tool: whether it needs the user first. */
  askBefore?: (
    toolName: string,
    input: unknown,
    planning: boolean,
  ) => Promise<ApprovalNeeded | undefined>
}

/** An MCP server as `session/new` takes it. */
interface McpServerEntry {
  name: string
  type: 'http' | 'sse'
  url: string
  headers: { name: string; value: string }[]
}

interface PromptResult {
  stopReason?: string
  usage?: AcpUsage
}

interface SessionResult {
  sessionId?: string
  models?: { currentModelId?: string; availableModels?: { modelId: string }[] }
  configOptions?: { id: string; currentValue?: string; options?: { value: string }[] }[]
}

interface Active {
  turn: TurnRequest
  translator: Translator
  abort: AbortController
}

/** Kinds that can't change anything, so the start checkpoint needn't be waited for. */
const READ_ONLY_KINDS = new Set(['read', 'search', 'fetch', 'think'])

/** The path with symlinks resolved as far as it exists (`/tmp` is `/private/tmp` on a Mac). */
function canonical(path: string): string {
  let existing = resolve(path)
  const rest: string[] = []
  while (!existsSync(existing) && dirname(existing) !== existing) {
    rest.unshift(existing.slice(dirname(existing).length + 1))
    existing = dirname(existing)
  }
  try {
    existing = realpathSync(existing)
  } catch {
    // Left as it is.
  }
  return rest.length ? resolve(existing, ...rest) : existing
}

const isInside = (root: string, path: string) => path === root || path.startsWith(root + sep)

/** The answer to a request, by the option kinds the agent offered. */
function option(
  options: readonly { optionId: string; kind: string }[],
  prefix: 'allow' | 'reject',
): { outcome: { outcome: 'selected'; optionId: string } } | { outcome: { outcome: 'cancelled' } } {
  const once = options.find((o) => o.kind === `${prefix}_once`)
  const chosen = once ?? options.find((o) => o.kind.startsWith(prefix))
  return chosen
    ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

/**
 * Drives GitHub Copilot CLI over the Agent Client Protocol: one `copilot --acp` process per
 * chat, started with the first turn and again, resuming the same session, if it dies. Turns
 * run one after another; what Copilot reports becomes Claude-shaped messages
 * (see `Translator`).
 */
export class CopilotRunner implements AgentRunner {
  readonly agentType = 'copilot' as const
  private conn: AcpConnection | undefined
  private sessionId: string | undefined
  private readonly endpoints: ToolEndpoint[] = []
  private servers: McpServerEntry[] | undefined
  /** The model, the model a new session starts with, and those the account offers. */
  private model: string | undefined
  private defaultModel: string | undefined
  private models: string[] = []
  private effort: string | undefined
  /** Whether Copilot takes images in a prompt, as it said when it started. */
  private images = false
  private efforts: string[] = []
  /** `session/load` replays the old conversation: it's not for the transcript. */
  private loading = false
  private readonly pending: TurnRequest[] = []
  private active: Active | undefined
  private draining = false
  private currentStatus: RunnerStatus = 'idle'
  private closed = false
  /** "Allow edits for this session" was chosen: edits inside the workspace don't ask. */
  private allowEdits = false

  private readonly options: CopilotRunnerOptions
  private readonly listeners: RunnerListeners

  constructor(options: CopilotRunnerOptions, listeners: RunnerListeners) {
    this.options = options
    this.listeners = listeners
    this.sessionId = options.resume
  }

  get status(): RunnerStatus {
    return this.currentStatus
  }

  send(turn: TurnRequest): void {
    if (this.closed) throw new Error('The runner is closed')
    this.pending.push(turn)
    this.setStatus('working')
    if (!this.draining) void this.drain()
  }

  /**
   * Copilot takes a message that arrives mid-turn by stopping the turn and starting another,
   * which would cut a running tool short: so nothing is steered, and the message waits.
   */
  steer(): string | undefined {
    return undefined
  }

  async interrupt(): Promise<void> {
    const active = this.active
    if (!active) return
    active.abort.abort()
    if (this.conn && this.sessionId)
      this.conn.notify('session/cancel', { sessionId: this.sessionId })
  }

  close(): void {
    this.closed = true
    this.conn?.close()
    this.conn = undefined
    for (const endpoint of this.endpoints.splice(0)) void endpoint.close().catch(() => {})
    this.active?.abort.abort()
    this.failPending('The session was closed.')
  }

  private get roots(): string[] {
    return [this.options.cwd, ...(this.options.additionalDirectories ?? [])].map(canonical)
  }

  private serverNames(): string[] {
    return [
      ...Object.keys(this.options.ownTools ?? {}),
      ...Object.keys(this.options.extensionTools ?? {}),
      ...Object.keys(this.options.userServers ?? {}),
    ]
  }

  /** The MCP servers for the session: ours are started the first time. */
  private async mcpServers(): Promise<McpServerEntry[]> {
    if (this.servers) return this.servers
    const local = { ...this.options.ownTools, ...this.options.extensionTools }
    const servers: McpServerEntry[] = []
    for (const [name, tools] of Object.entries(local)) {
      const endpoint = await serveTools(name, tools)
      this.endpoints.push(endpoint)
      servers.push({
        name,
        type: 'http',
        url: endpoint.url,
        headers: [{ name: 'Authorization', value: `Bearer ${endpoint.token}` }],
      })
    }
    for (const [name, server] of Object.entries(this.options.userServers ?? {})) {
      servers.push({
        name,
        type: server.type,
        url: server.url,
        headers: Object.entries(server.headers ?? {}).map(([k, v]) => ({ name: k, value: v })),
      })
    }
    this.servers = servers
    return servers
  }

  private readSession(result: SessionResult | undefined): void {
    this.models = result?.models?.availableModels?.map((m) => m.modelId) ?? this.models
    const current = result?.models?.currentModelId
    if (current) {
      this.model = current
      this.defaultModel ??= current
    }
    const effort = result?.configOptions?.find((o) => o.id === 'reasoning_effort')
    if (effort) {
      this.effort = effort.currentValue
      this.efforts = effort.options?.map((o) => o.value) ?? []
    }
  }

  /** The running process with its session, starting both when there are none. */
  private async ensureSession(): Promise<{ conn: AcpConnection; sessionId: string }> {
    if (this.conn && !this.conn.exitReason && this.sessionId && !this.loading) {
      return { conn: this.conn, sessionId: this.sessionId }
    }
    const { executablePath, env, cwd, onStderr } = this.options
    const connect =
      this.options.connect ??
      spawnTransport(executablePath ?? 'copilot', ['--acp', '--stdio'], { cwd, env })
    const conn: AcpConnection = new AcpConnection(
      connect,
      {
        notification: (method, params) => this.notification(conn, method, params),
        request: (method, params) => this.agentRequest(method, params),
        exit: () => {
          if (this.conn === conn) this.conn = undefined
        },
      },
      onStderr,
    )
    this.conn = conn
    const init = await conn.request<{
      agentCapabilities?: { promptCapabilities?: { image?: boolean } }
    }>('initialize', { protocolVersion: 1, clientCapabilities: {} })
    this.images = init?.agentCapabilities?.promptCapabilities?.image === true
    const mcpServers = await this.mcpServers()
    let session: SessionResult | undefined
    if (this.sessionId) {
      this.loading = true
      try {
        session = await conn.request<SessionResult>('session/load', {
          sessionId: this.sessionId,
          cwd,
          mcpServers,
        })
      } catch (error) {
        if (error instanceof AcpError && /auth/i.test(error.message)) throw error
        // A session Copilot no longer has: the chat carries on in a new one.
        onStderr?.(`couldn’t resume ${this.sessionId}: ${String(error)}`)
        this.sessionId = undefined
      } finally {
        this.loading = false
      }
    }
    if (!this.sessionId) {
      session = await conn.request<SessionResult>('session/new', { cwd, mcpServers })
      if (!session?.sessionId) throw new Error('Copilot didn’t start a session.')
      this.sessionId = session.sessionId
      this.listeners.onHarnessSessionId?.(session.sessionId)
    }
    this.readSession(session)
    return { conn, sessionId: this.sessionId }
  }

  private notification(conn: AcpConnection, method: string, params: unknown): void {
    if (method !== 'session/update' || conn !== this.conn || this.loading) return
    const { sessionId, update } = (params ?? {}) as { sessionId?: string; update?: unknown }
    if (sessionId !== this.sessionId || typeof update !== 'object' || !update) return
    this.active?.translator.update(update as Record<string, unknown>)
  }

  private async agentRequest(method: string, params: unknown): Promise<unknown> {
    if (method === 'session/request_permission') return this.permission(params)
    throw new MethodNotFound(method)
  }

  /** Settings for the turn: the model and effort, when they differ from the session's. */
  private async configure(conn: AcpConnection, sessionId: string, turn: TurnRequest) {
    const model = turn.model ?? this.defaultModel
    if (
      model &&
      model !== this.model &&
      (this.models.length === 0 || this.models.includes(model))
    ) {
      try {
        await conn.request('session/set_model', { sessionId, modelId: model })
        this.model = model
      } catch (error) {
        this.options.onStderr?.(`couldn’t switch to ${model}: ${String(error)}`)
      }
    }
    if (turn.effort && turn.effort !== this.effort && this.efforts.includes(turn.effort)) {
      try {
        await conn.request('session/set_config_option', {
          sessionId,
          configId: 'reasoning_effort',
          value: turn.effort,
        })
        this.effort = turn.effort
      } catch (error) {
        this.options.onStderr?.(`couldn’t set the effort: ${String(error)}`)
      }
    }
  }

  private async drain(): Promise<void> {
    this.draining = true
    try {
      while (this.pending.length > 0 && !this.closed) {
        const turn = this.pending[0]
        if (turn) await this.run(turn)
      }
    } finally {
      this.draining = false
    }
  }

  private output(turn: TurnRequest, rawPayload: unknown): void {
    this.listeners.onOutput({ rawPayload, turnId: turn.turnId, userMessageId: turn.userMessageId })
  }

  /** The pictures as image blocks; any that can't be read are left out. */
  private imageBlocks(images: { path: string; mimeType: string }[]): Record<string, unknown>[] {
    const blocks: Record<string, unknown>[] = []
    for (const image of images) {
      try {
        blocks.push({
          type: 'image',
          mimeType: image.mimeType,
          data: readFileSync(image.path).toString('base64'),
        })
      } catch (error) {
        this.options.onStderr?.(`couldn’t read ${image.path}: ${String(error)}`)
      }
    }
    return blocks
  }

  private async run(turn: TurnRequest): Promise<void> {
    const started = Date.now()
    let translator: Translator | undefined
    let sessionId = this.sessionId ?? ''
    try {
      const session = await this.ensureSession()
      sessionId = session.sessionId
      translator = new Translator({
        sessionId,
        servers: this.serverNames(),
        model: () => this.model,
        emit: (payload) => this.output(turn, payload),
      })
      this.active = { turn, translator, abort: new AbortController() }
      await this.configure(session.conn, sessionId, turn)
      // A command is the whole prompt; anything else may have what the agent should know first.
      const prompt: Record<string, unknown>[] =
        turn.context && !turn.prompt.startsWith('/')
          ? [
              { type: 'text', text: turn.context },
              { type: 'text', text: turn.prompt },
            ]
          : [{ type: 'text', text: turn.prompt }]
      if (turn.images?.length) {
        const sent = this.images ? this.imageBlocks(turn.images) : []
        prompt.push(...sent)
        if (sent.length < turn.images.length) {
          const model = this.model ?? 'The selected model'
          translator.note(
            this.images
              ? 'Some of the attached images couldn’t be read, so they weren’t sent.'
              : `${model} can’t see images, so the attached pictures weren’t sent. Choose a model that can see images to send them.`,
          )
        }
      }
      const result = await session.conn.request<PromptResult>('session/prompt', {
        sessionId,
        prompt,
      })
      translator.finish({
        stopReason: result?.stopReason,
        usage: result?.usage,
        durationMs: Date.now() - started,
      })
    } catch (error) {
      // Closed: `close()` has already ended the turn.
      if (this.closed) return
      const message =
        error instanceof AcpError && /auth/i.test(error.message)
          ? COPILOT_SIGN_IN
          : error instanceof Error
            ? error.message
            : String(error)
      // Tools that never answered don't keep the next turn from a fresh start.
      if (this.pending[0] === turn) {
        if (translator) translator.finish({ error: message, durationMs: Date.now() - started })
        else this.output(turn, failure(message, sessionId, Date.now() - started))
      }
    } finally {
      this.active = undefined
      if (this.pending[0] === turn) {
        this.pending.shift()
        if (this.pending.length === 0) this.setStatus('idle', turn.turnId)
      }
    }
  }

  /** What Copilot asks before a tool that changes things: the user's yes, or ours. */
  private async permission(params: unknown): Promise<unknown> {
    const { toolCall, options = [] } = (params ?? {}) as {
      toolCall?: Record<string, unknown>
      options?: { optionId: string; kind: string }[]
    }
    const active = this.active
    const refuse = option(options, 'reject')
    if (!active || !toolCall) return refuse
    const info = active.translator.permission(toolCall)
    if (!READ_ONLY_KINDS.has(info.kind)) {
      // Every change waits for the start checkpoint, so a rewind has the files as they were.
      await active.turn.writesAllowed?.catch(() => {})
    }
    if (active.abort.signal.aborted) return { outcome: { outcome: 'cancelled' } }
    if (info.isEdit && this.outside(info)) return refuse
    const decision = await this.decide(info, active)
    // Stopped while the user was being asked: nobody answered.
    if (active.abort.signal.aborted) return { outcome: { outcome: 'cancelled' } }
    if (decision === 'deny') return refuse
    if (decision === 'allow_edits_for_session') this.allowEdits = true
    return option(options, 'allow')
  }

  /** Whether an edit reaches outside the workspace, which is refused however it's asked. */
  private outside(info: ToolInfo): boolean {
    const roots = this.roots
    return info.paths.some((path) => {
      const full = canonical(resolve(this.options.cwd, path))
      return !roots.some((root) => isInside(root, full))
    })
  }

  private async decide(info: ToolInfo, active: Active): Promise<ApprovalDecision> {
    const { ownTools = {}, alwaysAsk = [], askNotes = {}, askBefore, toolApprovals } = this.options
    const own = info.server !== undefined && info.server in ownTools
    const needed = own ? await askBefore?.(info.name, info.input, false) : undefined
    const listed = alwaysAsk.includes(info.name)
    if (!needed && !listed) {
      if (own || !toolApprovals) return 'allow'
      if (info.isEdit && this.allowEdits) return 'allow'
    }
    const ask = this.listeners.requestApproval
    if (!ask) return 'deny'
    const request: ApprovalRequest = {
      kind: 'tool',
      requestId: `${info.id}:${randomUUID()}`,
      toolName: info.name,
      input: info.input as ApprovalRequest['input'],
      toolUseId: info.id,
      isEdit: info.isEdit && !needed && !listed,
      hasSessionSuggestions: false,
      ...((needed?.note ?? askNotes[info.name]) && { note: needed?.note ?? askNotes[info.name] }),
    }
    const response = await ask(request, active.abort.signal)
    const decision = response.kind === 'tool' ? response.decision : 'deny'
    if (decision !== 'deny') needed?.approved()
    return decision
  }

  /** Ends every pending turn with an error result, so none is left running. */
  private failPending(reason: string): void {
    const last = this.pending.at(-1)?.turnId
    for (const turn of this.pending.splice(0)) {
      this.output(turn, failure(reason, this.sessionId ?? '', 0))
    }
    this.setStatus('idle', last)
  }

  private setStatus(status: RunnerStatus, endedTurnId?: string): void {
    if (status === this.currentStatus) return
    this.currentStatus = status
    this.listeners.onStatus(status, endedTurnId)
  }
}

/** A result for a turn that couldn't run. */
function failure(reason: string, sessionId: string, durationMs: number) {
  return {
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: [reason],
    duration_ms: durationMs,
    session_id: sessionId,
    uuid: randomUUID(),
    batonstand_runner_error: true,
  }
}
