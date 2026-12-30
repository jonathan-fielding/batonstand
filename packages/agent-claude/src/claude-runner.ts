import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  type CanUseTool,
  type HookCallback,
  type McpServerConfig,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk'
import {
  AGENT_TURN_STARTED,
  AgentQuestion,
  type AgentRunner,
  type ApprovalDecision,
  type ApprovalRequest,
  type BackgroundTask,
  EDIT_TOOLS as EDIT_TOOL_NAMES,
  planFeedbackMessage,
  type RunnerListeners,
  type RunnerStatus,
  type TurnConfig,
  type TurnRequest,
} from '@batonstand/protocol'
import { AsyncQueue } from './async-queue.ts'
import { checkpointGate } from './checkpoint-gate.ts'
import { isInside, isMemoryFile, planModeGate, plansDirectory, WEB_NOTE } from './plan-mode.ts'

export interface ClaudeRunnerOptions {
  /** The workspace folder. */
  cwd: string
  /** Other folders the agent may edit. */
  additionalDirectories?: string[]
  /** Folders the agent may read but never edit, such as a repository its change only reads. */
  readOnlyDirectories?: string[]
  /** The harness session to resume (stored from an earlier run). */
  resume?: string
  /** With `resume`, after a rewind: the id of the last message to keep (`resumeSessionAt`). */
  resumeAt?: string
  /** The `claude` binary; the SDK's own lookup when unset. */
  executablePath?: string
  /** Environment for the harness process (the login shell's plus BATONSTAND_*). */
  env?: Record<string, string>
  /** Harness stderr, for the agents log. */
  onStderr?: (line: string) => void
  /** The SDK's `query`; tests pass a recorded stream. */
  query?: typeof sdkQuery
  /**
   * Ask the user before tools that change things ("Claude Code tool approvals"): Claude Code
   * runs in its default permission mode and asks through `requestApproval`. Off, it bypasses
   * permissions. Edits outside the workspace are refused either way.
   */
  toolApprovals?: boolean
  /**
   * MCP servers for the session, such as Batonstand's own tools. Their tools
   * are allowed without asking.
   */
  mcpServers?: Record<string, McpServerConfig>
  /**
   * The user's own MCP servers, and extensions', whose tools are asked about like Claude
   * Code's. Their headers are sent to it over stdin, not on its command line.
   */
  userServers?: Record<string, McpServerConfig>
  /**
   * Tools that always ask the user first, whatever the permission mode (full names, such as
   * `mcp__batonstand__UpdateRepositorySettings`).
   */
  alwaysAsk?: readonly string[]
  /** What the user is told about a tool of `alwaysAsk`, by its full name. */
  askNotes?: Record<string, string>
  /**
   * Whether fetching a web page while planning needs the user's yes, asked at each fetch:
   * someone else's words are in the chat.
   */
  askBeforeWeb?: () => boolean
  /**
   * Asked before every call of the session's own tools: whether this one needs the user first,
   * which depends on what it would touch. `planning`: in plan mode.
   */
  askBefore?: (
    toolName: string,
    input: unknown,
    planning: boolean,
  ) => Promise<ApprovalNeeded | undefined>
}

/** A call that needs the user's yes. */
export interface ApprovalNeeded {
  /** Why, for the user. */
  note: string
  /** Called when they give it. */
  approved(): void
}

/** An unanswered question waits: a day, rather than Claude Code's own limit for hooks. */
const APPROVAL_HOOK_TIMEOUT = 24 * 60 * 60

/** Edit tools the workspace sandbox applies to. */
const EDIT_TOOLS: readonly string[] = EDIT_TOOL_NAMES

/** The allow rule a permission suggestion adds, as Claude Code writes it: `Bash(npm test)`. */
function ruleText(update: PermissionUpdate | undefined): string | undefined {
  if (update?.type !== 'addRules' || update.behavior !== 'allow') return undefined
  const [rule] = update.rules
  if (!rule) return undefined
  return rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName
}

/**
 * The answer to a plan the user didn't approve. With feedback the agent revises the plan in
 * the same turn (still in plan mode) and proposes it again; without, the turn stops.
 */
export function planDeclined(feedback: string | undefined): PermissionResult {
  if (feedback?.trim()) {
    return { behavior: 'deny', message: planFeedbackMessage(feedback) }
  }
  return {
    behavior: 'deny',
    message: 'The user didn’t approve the plan. Stop here and wait for their next message.',
    interrupt: true,
  }
}

/**
 * Turns the user's decision into the SDK's answer. "Always allow" saves only allow rules, to
 * Claude Code's local settings (for a worktree, the repository's own `.claude/settings.local.json`,
 * so its workspaces share them). Claude Code's other suggestions (extra folders, a new
 * default mode) are for this session, so they're applied only with "allow for this session".
 */
export function permissionResult(
  decision: ApprovalDecision,
  toolName: string,
  input: Record<string, unknown>,
  suggestions: readonly PermissionUpdate[] = [],
): PermissionResult {
  switch (decision) {
    case 'deny':
      return { behavior: 'deny', message: 'The user declined this tool call.' }
    case 'allow':
    case 'allow_edits_for_session':
      return { behavior: 'allow', updatedInput: input }
    case 'allow_with_permissions':
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: suggestions.map((update) => ({ ...update, destination: 'session' })),
      }
    case 'always_allow': {
      const rules = suggestions.filter(
        (update) => update.type === 'addRules' && update.behavior === 'allow',
      )
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: (rules.length > 0
          ? rules
          : [{ type: 'addRules', rules: [{ toolName }], behavior: 'allow' } as PermissionUpdate]
        ).map((update) => ({ ...update, destination: 'localSettings' })),
      }
    }
  }
}

/** Whether an edit to `path` is allowed: inside one of `roots`, or a memory file. */
const canEdit = (roots: string[], path: string, env: Record<string, string | undefined>) =>
  roots.some((root) => isInside(root, path)) || isMemoryFile(path, env)

/** Why an edit to `path` was refused. */
function refusal(roots: string[], readOnly: string[], path: string): string {
  return readOnly.some((root) => isInside(root, path))
    ? `${path} is in a repository this change only reads, so it can’t be edited. Make the change in your own workspace (${roots[0]}) instead.`
    : `Edits are limited to this workspace (${roots[0]}); ${path} is outside it.`
}

/**
 * Refuses edits outside the workspace and its additional folders, whatever the permission
 * mode: the agent works in its own worktree, not in the repository's root checkout. Claude
 * Code's own memory files are let through, so it can remember things as it does elsewhere.
 */
export function editSandbox(
  roots: string[],
  env: Record<string, string | undefined> = process.env,
  readOnly: string[] = [],
): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || !EDIT_TOOLS.includes(input.tool_name)) return {}
    const toolInput = (input.tool_input ?? {}) as { file_path?: unknown; notebook_path?: unknown }
    const target = toolInput.file_path ?? toolInput.notebook_path
    if (typeof target !== 'string') return {}
    const path = resolve(input.cwd, target)
    if (canEdit(roots, path, env)) return {}
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: refusal(roots, readOnly, path),
      },
    }
  }
}

/** A user message carrying a tool's result: where Claude Code hands the model a steer. */
const isToolResult = (message: SDKMessage) =>
  message.type === 'user' &&
  !message.parent_tool_use_id &&
  Array.isArray(message.message.content) &&
  message.message.content.some((block) => block.type === 'tool_result')

/** How long a turn's result waits for a steer that arrived too late to join it. */
const STEER_WAIT_MS = 5_000

/** How long a tool may wait for the start checkpoint, in seconds: longer than saving one takes. */
const CHECKPOINT_HOOK_TIMEOUT = 180

/** The result a turn ends with when Claude Code stops under it. */
const runnerError = (reason: string) => ({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  errors: [reason],
  batonstand_runner_error: true,
})

/** A turn of ours, or one Claude started by itself (which has no message of the user's). */
type PendingTurn = Pick<TurnRequest, 'turnId' | 'writesAllowed'> & { userMessageId?: string }

/** Claude answering at the top level: with no turn pending, it started one by itself. */
const startsOwnTurn = (message: SDKMessage) =>
  (message.type === 'assistant' || message.type === 'stream_event') &&
  !(message as { parent_tool_use_id?: string | null }).parent_tool_use_id

const isTurnResult = (message: SDKMessage) =>
  message.type === 'result' &&
  !(message as { parent_tool_use_id?: string | null }).parent_tool_use_id

/**
 * Drives Claude Code through the Agent SDK: one long-lived `query()` per
 * session, fed by a queue of user messages. Turns are answered in order, so each output belongs
 * to the oldest turn without a result. A model or effort change restarts the harness at the
 * next turn, resuming the same harness session.
 */
export class ClaudeRunner implements AgentRunner {
  readonly agentType = 'claude' as const
  private query: Query | undefined
  private input: AsyncQueue<SDKUserMessage> | undefined
  private config: TurnConfig | undefined
  /** The query is a new conversation with no model chosen: what it names is the default. */
  private namesDefault = false
  private harnessSessionId: string | undefined
  /** Where to cut the resumed conversation, until the agent has answered from there. */
  private resumeAt: string | undefined
  private readonly pending: PendingTurn[] = []
  private currentStatus: RunnerStatus = 'idle'
  private closed = false
  /** The harness's current permission mode. */
  private mode: PermissionMode = 'default'
  /** "Allow edits for this session" was chosen: edit tools inside the workspace don't ask. */
  private allowEdits = false
  /** Steers pushed into the running turn that no tool result has carried to the model yet. */
  private unconsumedSteers = 0
  private heldResult: ReturnType<typeof setTimeout> | undefined
  /** What Claude Code says runs in the background, by task id. */
  private background = new Map<string, BackgroundTask>()

  private readonly options: ClaudeRunnerOptions
  private readonly listeners: RunnerListeners

  constructor(options: ClaudeRunnerOptions, listeners: RunnerListeners) {
    this.options = options
    this.listeners = listeners
    this.harnessSessionId = options.resume
    this.resumeAt = options.resumeAt
  }

  get status(): RunnerStatus {
    return this.currentStatus
  }

  send(turn: TurnRequest): void {
    if (this.closed) throw new Error('The runner is closed')
    const config: TurnConfig = { model: turn.model, effort: turn.effort }
    const changed =
      this.config && (this.config.model !== config.model || this.config.effort !== config.effort)
    // Settings apply at the start of a turn: restart only once nothing is running. A restart
    // would stop what runs in the background too, so then they change in place instead.
    if (changed && this.pending.length === 0) {
      if (this.query && this.background.size > 0) this.applyInPlace(this.query, config)
      else this.stopQuery()
    }
    // Plan mode is per turn: the mode switches without a restart.
    const mode: PermissionMode = turn.planMode ? 'plan' : this.baseMode
    if (!this.query) this.startQuery(config, mode)
    else if (mode !== this.mode && this.pending.length === 0) {
      this.mode = mode
      void this.query.setPermissionMode(mode).catch((error: unknown) => {
        this.options.onStderr?.(`couldn't switch to ${mode} mode: ${String(error)}`)
      })
    }

    this.pending.push(turn)
    this.setStatus('working')
    this.input?.push({
      type: 'user',
      message: {
        role: 'user',
        // Claude Code runs a command its last block starts with, and reads the others too.
        content: turn.context
          ? [
              { type: 'text', text: turn.context },
              { type: 'text', text: turn.prompt },
            ]
          : turn.prompt,
      },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
    })
  }

  steer({ prompt }: { userMessageId: string; prompt: string }): string | undefined {
    const turn = this.pending[0]
    if (this.closed || !turn || !this.input) return undefined
    // Claude Code hands a message that arrives mid-turn to the model with the next tool result.
    // Until one arrives, the turn's result may come first and the message run on its own after
    // it; that output still belongs to this turn.
    this.unconsumedSteers++
    this.input.push({
      type: 'user',
      message: { role: 'user', content: prompt },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
    })
    return turn.turnId
  }

  async interrupt(): Promise<void> {
    if (this.pending.length > 0) await this.query?.interrupt()
  }

  close(): void {
    this.closed = true
    this.stopQuery()
    this.failPending('The session was closed.')
  }

  /** A new model or effort for the running harness, without starting it again. */
  private applyInPlace(run: Query, config: TurnConfig): void {
    this.config = config
    const failed = (error: unknown) =>
      this.options.onStderr?.(`couldn't change the model or effort: ${String(error)}`)
    void run.setModel(config.model).catch(failed)
    void run.applyFlagSettings({ effortLevel: config.effort ?? null }).catch(failed)
  }

  /** The mode outside plan mode: Claude Code asks only with tool approvals on. */
  private get baseMode(): PermissionMode {
    return this.options.toolApprovals ? 'default' : 'bypassPermissions'
  }

  private startQuery(config: TurnConfig, mode: PermissionMode): void {
    this.mode = mode
    // A resumed conversation keeps the model it had, which says nothing of the default.
    this.namesDefault = !config.model && !this.harnessSessionId
    const {
      cwd,
      additionalDirectories = [],
      readOnlyDirectories = [],
      executablePath,
      env,
      onStderr,
    } = this.options
    const options: Options = {
      cwd,
      // Claude Code may read all of these; `editRoots` is where it may write.
      additionalDirectories: [...additionalDirectories, ...readOnlyDirectories],
      model: config.model,
      effort: config.effort,
      thinking: { type: 'adaptive', display: 'summarized' },
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      // Claude Code asks `canUseTool` about plans and questions in any mode, and about other
      // tools with approvals on. Bypassing stays allowed, for leaving plan mode into it.
      permissionMode: mode,
      allowDangerouslySkipPermissions: true,
      canUseTool: this.canUseTool,
      maxTurns: 1000,
      includePartialMessages: true,
      // A sub-agent's words too, for its card in the chat; its tool calls come either way.
      forwardSubagentText: true,
      resume: this.harnessSessionId,
      resumeSessionAt: this.harnessSessionId ? this.resumeAt : undefined,
      pathToClaudeCodeExecutable: executablePath,
      env,
      stderr: onStderr,
      ...this.servers(),
      hooks: {
        PreToolUse: [
          {
            hooks: [checkpointGate(() => this.pending[0]?.writesAllowed)],
            timeout: CHECKPOINT_HOOK_TIMEOUT,
          },
          {
            matcher: EDIT_TOOLS.join('|'),
            hooks: [
              editSandbox(this.editRoots(), this.options.env, this.options.readOnlyDirectories),
            ],
          },
          ...(this.options.alwaysAsk?.length || this.options.askBefore
            ? [{ hooks: [this.askFirst], timeout: APPROVAL_HOOK_TIMEOUT }]
            : []),
          {
            hooks: [
              planModeGate(
                env,
                () => {
                  this.mode = 'plan'
                },
                this.options.askBeforeWeb,
                () => [...this.sessionRules],
              ),
            ],
          },
        ],
      },
    }
    const input = new AsyncQueue<SDKUserMessage>()
    const run = (this.options.query ?? sdkQuery)({ prompt: input, options })
    this.query = run
    this.input = input
    this.config = config
    void this.consume(run)
  }

  /** The MCP servers the harness gets besides its own: the app's last, so it keeps its name. */
  private servers(): Pick<Options, 'mcpServers' | 'mcpServersDelivery'> {
    const { mcpServers, userServers = {} } = this.options
    const theirs = Object.keys(userServers).length > 0
    if (!theirs) return mcpServers ? { mcpServers } : {}
    // Over stdin: on the command line, any user of this Mac could read their tokens.
    return { mcpServers: { ...userServers, ...mcpServers }, mcpServersDelivery: 'initialize' }
  }

  /** A tool of one of the app's own MCP servers: `mcp__<server>__<tool>`. */
  private ownTool(toolName: string): boolean {
    return Object.keys(this.options.mcpServers ?? {}).some((server) =>
      toolName.startsWith(`mcp__${server}__`),
    )
  }

  /**
   * The allow rules the user granted "for this session". Claude Code keeps them for its own
   * checks, but `planModeGate` runs first and needs them too, or it asks again each time.
   */
  private readonly sessionRules = new Set<string>()

  /** The calls the user has said yes to through `askFirst`, until they're let through. */
  private readonly approved = new Set<string>()

  /**
   * Holds a tool from `alwaysAsk`, or one `askBefore` picks out, until the user answers: a
   * hook, as Claude Code doesn't ask `canUseTool` when it bypasses permissions.
   */
  private readonly askFirst: HookCallback = async (input, toolUseId, { signal }) => {
    if (input.hook_event_name !== 'PreToolUse') return {}
    const needed = this.ownTool(input.tool_name)
      ? await this.options.askBefore?.(
          input.tool_name,
          input.tool_input,
          input.permission_mode === 'plan',
        )
      : undefined
    if (!needed && !this.options.alwaysAsk?.includes(input.tool_name)) return {}
    const ask = this.listeners.requestApproval
    const deny = (reason: string) => ({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'deny' as const,
        permissionDecisionReason: reason,
      },
    })
    if (!ask) return deny('There is no one to approve this tool call.')
    const response = await ask(
      {
        kind: 'tool',
        requestId: toolUseId ?? randomUUID(),
        toolName: input.tool_name,
        input: input.tool_input as ApprovalRequest['input'],
        toolUseId,
        isEdit: false,
        hasSessionSuggestions: false,
        note: needed?.note ?? this.options.askNotes?.[input.tool_name],
      },
      signal,
    )
    const decision = response.kind === 'tool' ? response.decision : 'deny'
    if (decision === 'deny') return deny('The user declined.')
    needed?.approved()
    if (toolUseId) this.approved.add(toolUseId)
    return {}
  }

  /** Decides, in order, about the tools Claude Code asks about. */
  private readonly canUseTool: CanUseTool = async (toolName, input, options) => {
    const ask = this.listeners.requestApproval
    const base = {
      requestId: options.requestId,
      toolName,
      input: input as ApprovalRequest['input'],
      toolUseId: options.toolUseID,
      isEdit: false,
      hasSessionSuggestions: false,
    }
    // 1. A plan to approve: approved, it carries on in the usual mode; otherwise it revises.
    if (toolName === 'ExitPlanMode') {
      const plan = typeof input.plan === 'string' ? input.plan : ''
      const response = ask ? await ask({ ...base, kind: 'plan', plan }, options.signal) : undefined
      if (response?.kind === 'plan' && response.approved) {
        this.mode = this.baseMode
        return {
          behavior: 'allow',
          updatedInput: input,
          updatedPermissions: [{ type: 'setMode', mode: this.baseMode, destination: 'session' }],
        }
      }
      return planDeclined(response?.kind === 'plan' ? response.feedback : undefined)
    }
    // 2. Questions: the answers go back in the tool's input, as Claude Code expects.
    if (toolName === 'AskUserQuestion') {
      const questions = AgentQuestion.array().safeParse(input.questions)
      const response =
        ask && questions.success
          ? await ask({ ...base, kind: 'question', questions: questions.data }, options.signal)
          : undefined
      if (response?.kind === 'question' && response.answers) {
        return { behavior: 'allow', updatedInput: { ...input, answers: response.answers } }
      }
      return { behavior: 'deny', message: 'The user didn’t answer the questions.' }
    }
    // The app's own tools are its to answer for, and a call `askFirst`
    // has had a yes for isn't asked about twice.
    if (this.ownTool(toolName) || this.approved.delete(options.toolUseID)) {
      return { behavior: 'allow', updatedInput: input }
    }
    const isEdit = EDIT_TOOLS.includes(toolName)
    if (isEdit) {
      const roots = this.editRoots()
      const target = (input.file_path ?? input.notebook_path) as unknown
      const path = typeof target === 'string' ? resolve(this.options.cwd, target) : undefined
      if (path && !canEdit(roots, path, this.options.env ?? process.env)) {
        return {
          behavior: 'deny',
          message: refusal(roots, this.options.readOnlyDirectories ?? [], path),
        }
      }
      if (this.allowEdits && this.mode !== 'plan') {
        return { behavior: 'allow', updatedInput: input }
      }
    }
    // Approvals off: nothing else needs asking, except in plan mode, where `planModeGate`
    // sends anything that could change something here, for the user to decide.
    if (!this.options.toolApprovals && this.mode !== 'plan') {
      return { behavior: 'allow', updatedInput: input }
    }
    if (!ask) return { behavior: 'deny', message: 'There is no one to approve this tool call.' }
    // Asked each time, so a lasting yes isn't offered: it wouldn't be heeded here.
    const web = toolName === 'WebFetch' && this.mode === 'plan' && this.options.askBeforeWeb?.()
    const suggestions = web ? [] : (options.suggestions ?? [])
    const request: ApprovalRequest = {
      ...base,
      kind: 'tool',
      isEdit,
      alwaysAllowRule:
        web || options.suppressAlwaysAllowRule
          ? undefined
          : (ruleText(suggestions.find((s) => ruleText(s))) ?? toolName),
      hasSessionSuggestions: suggestions.length > 0,
      ...(web && { note: WEB_NOTE }),
    }
    const response = await ask(request, options.signal)
    const decision: ApprovalDecision = response.kind === 'tool' ? response.decision : 'deny'
    if (decision === 'allow_edits_for_session') this.allowEdits = true
    if (decision === 'allow_with_permissions') {
      for (const update of suggestions) {
        const rule = ruleText(update)
        if (rule) this.sessionRules.add(rule)
      }
    }
    return permissionResult(decision, toolName, input, suggestions)
  }

  /** Where edit tools may write: the workspace, extra folders and Claude Code's plan files. */
  private editRoots(): string[] {
    const { cwd, additionalDirectories = [], env } = this.options
    return [cwd, ...additionalDirectories, plansDirectory(env)]
  }

  private stopQuery(): void {
    const run = this.query
    this.query = undefined
    this.input?.end()
    this.input = undefined
    this.approved.clear()
    this.sessionRules.clear()
    run?.close()
    this.clearBackground()
  }

  private async consume(run: Query): Promise<void> {
    let failure: string | undefined
    try {
      for await (const message of run) this.handle(message)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    // A restart for new settings replaced this query on purpose; anything else is a stop.
    if (this.query !== run) return
    this.query = undefined
    this.input = undefined
    this.clearBackground()
    this.failPending(failure ?? 'Claude Code stopped unexpectedly.')
  }

  private handle(message: SDKMessage): void {
    const sessionId = (message as { session_id?: unknown }).session_id
    if (typeof sessionId === 'string' && sessionId !== this.harnessSessionId) {
      this.harnessSessionId = sessionId
      this.listeners.onHarnessSessionId?.(sessionId)
    }
    if (this.pending.length === 0 && startsOwnTurn(message)) this.startOwnTurn()
    const turn = this.pending[0]
    clearTimeout(this.heldResult)
    this.listeners.onOutput({
      rawPayload: message,
      turnId: turn?.turnId,
      userMessageId: turn?.userMessageId,
    })
    // Starting afresh with no model chosen, Claude Code says which one it picked.
    if (message.type === 'system' && message.subtype === 'init' && this.namesDefault) {
      this.listeners.onDefaultModel?.(message.model)
    }
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      this.trackBackground(message.tasks)
    }
    if (isToolResult(message)) this.unconsumedSteers = 0
    // The shortened conversation now has an answer: a restart resumes all of it.
    if (message.type === 'assistant' && !message.error) this.resumeAt = undefined
    if (turn && isTurnResult(message)) {
      if (this.unconsumedSteers > 0) {
        // A steer is still waiting: Claude Code runs it next, in this turn. If nothing comes,
        // the turn ends after all.
        this.unconsumedSteers = 0
        this.heldResult = setTimeout(() => this.endTurn(turn), STEER_WAIT_MS)
        return
      }
      this.endTurn(turn)
    }
  }

  /**
   * Claude Code sends the whole set each time it changes. Tasks it marks ambient (watchers it
   * keeps by itself) aren't work the user waits on; each task keeps when it was first seen.
   */
  private trackBackground(
    tasks: readonly {
      task_id: string
      task_type: string
      description: string
      ambient?: boolean
    }[],
  ): void {
    const now = Date.now()
    const next = new Map<string, BackgroundTask>()
    for (const task of tasks) {
      if (task.ambient) continue
      next.set(task.task_id, {
        id: task.task_id,
        description: task.description,
        type: task.task_type,
        startedAt: this.background.get(task.task_id)?.startedAt ?? now,
      })
    }
    this.background = next
    this.listeners.onBackgroundTasks?.([...next.values()])
  }

  /** The harness stopped: whatever it ran in the background stopped with it. */
  private clearBackground(): void {
    if (this.background.size === 0) return
    this.background = new Map()
    this.listeners.onBackgroundTasks?.([])
  }

  /**
   * Claude carries on by itself, with no turn of ours pending: a background task finished, or
   * it answers a steer that came too late. That's a turn of its own, marked as such, which ends
   * with its result like any other.
   */
  private startOwnTurn(): void {
    const turnId = randomUUID()
    const writesAllowed = this.listeners.onTurnStarted?.(turnId)
    this.pending.push({ turnId, writesAllowed })
    this.listeners.onOutput({ rawPayload: { type: 'system', subtype: AGENT_TURN_STARTED }, turnId })
    this.setStatus('working')
  }

  private endTurn(turn: PendingTurn): void {
    if (this.pending[0] !== turn) return
    this.pending.shift()
    if (this.pending.length === 0) this.setStatus('idle', turn.turnId)
  }

  /** Ends every pending turn with an error result, so none is left running. */
  private failPending(reason: string): void {
    clearTimeout(this.heldResult)
    this.unconsumedSteers = 0
    const last = this.pending.at(-1)?.turnId
    for (const turn of this.pending.splice(0)) {
      this.listeners.onOutput({
        rawPayload: runnerError(reason),
        turnId: turn.turnId,
        userMessageId: turn.userMessageId,
      })
    }
    this.setStatus('idle', last)
  }

  private setStatus(status: RunnerStatus, endedTurnId?: string): void {
    if (status === this.currentStatus) return
    this.currentStatus = status
    this.listeners.onStatus(status, endedTurnId)
  }
}
