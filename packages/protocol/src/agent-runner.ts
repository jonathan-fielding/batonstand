/**
 * The harness-neutral agent runner, implemented by the agent packages
 * (`@batonstand/agent-claude` and `@batonstand/agent-copilot`). Types only. One runner drives one chat session. Runners emit raw harness messages in the Claude Agent SDK
 * shape, tagged with the turn they belong to, and say when they are working or idle.
 */

export type AgentType = 'claude' | 'copilot'

import type { ApprovalRequest, ApprovalResponse } from './approvals.ts'
import type { EFFORT_LEVELS } from './models.ts'
import type { BackgroundTask } from './session-events.ts'

export type EffortLevel = (typeof EFFORT_LEVELS)[number]

/** Settings a turn runs with; a change takes effect from the next turn. */
export interface TurnConfig {
  /** A model id such as `claude-opus-5-5`; the harness default when unset. */
  model?: string
  effort?: EffortLevel
}

export interface TurnRequest extends TurnConfig {
  turnId: string
  userMessageId: string
  /** The text given to the agent (after enrichment). */
  prompt: string
  /**
   * What the agent is told ahead of a `prompt` that runs a command: apart from it, as the
   * harness only runs a command its own text starts with.
   */
  context?: string
  /** Pictures to send along as image blocks, for a harness that takes them that way. */
  images?: { path: string; mimeType: string }[]
  /** Plan mode (⇧Tab): the agent plans and asks for approval before changing anything. */
  planMode?: boolean
  /** Tools that can change files wait for this: the turn's start checkpoint being saved. */
  writesAllowed?: Promise<unknown>
}

/** One harness message, ready to become an `agent` session event. */
export interface RunnerOutput {
  rawPayload: unknown
  turnId?: string
  userMessageId?: string
}

export type RunnerStatus = 'working' | 'idle'

export interface RunnerListeners {
  onOutput(output: RunnerOutput): void
  /** On `idle`, `endedTurnId` is the turn whose end made it idle. */
  onStatus(status: RunnerStatus, endedTurnId?: string): void
  /**
   * Claude started a turn by itself (a background task finished), before its first output.
   * Returns what the turn's tools that change files wait for: its start checkpoint.
   */
  onTurnStarted?(turnId: string): Promise<unknown> | undefined
  /** What runs in the background, whenever that changes: empty once the harness stops. */
  onBackgroundTasks?(tasks: BackgroundTask[]): void
  /** The harness's own session id, for resuming after a restart. */
  onHarnessSessionId?(id: string): void
  /** The model the harness uses when none is chosen, as it reports when it starts. */
  onDefaultModel?(model: string): void
  /**
   * Something needs the user: a tool call to approve (tool approvals on), a plan, or questions.
   * Resolves with the answer; a request whose `signal` aborts (the turn stopped) is abandoned.
   */
  requestApproval?(
    request: ApprovalRequest,
    signal: {
      readonly aborted: boolean
      addEventListener(type: 'abort', listener: () => void): void
    },
  ): Promise<ApprovalResponse>
}

export interface AgentRunner {
  readonly agentType: AgentType
  readonly status: RunnerStatus
  /** Starts a turn now if idle, or after the running ones (queue). */
  send(turn: TurnRequest): void
  /**
   * Adds a message to the running turn. Returns that turn's id, or
   * undefined when no turn is running (the caller starts a new one instead).
   */
  steer(message: { userMessageId: string; prompt: string }): string | undefined
  /** Stops the running turn; its result still arrives. */
  interrupt(): Promise<void>
  /** Ends the harness process. Pending turns end with an error result. */
  close(): void
}
