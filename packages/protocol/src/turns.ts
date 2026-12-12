import type { StoredSessionEvent } from './session-events.ts'

export interface Turn {
  turnId: string
  /** The `sent` user message that started it; none when Claude started it by itself. */
  userMessageId?: string
  startIndex: number
  /** The index of the event that ended it; null while it runs. */
  endIndex: number | null
  outcome: 'running' | 'completed' | 'failed'
}

interface ResultPayload {
  type: 'result'
  is_error?: boolean
  parent_tool_use_id?: string | null
}

/**
 * The first event of a turn Claude started by itself, with no message from the user to start
 * it. `reason` says why: `background` when a background task (a command, a monitor) finished
 * and Claude carries on with what it found; `steer` when Claude answers a message steered into
 * the turn before, which came too late to join it.
 */
export const AGENT_TURN_STARTED = 'batonstand_turn_started'

/** Why Claude started a turn by itself, from its first event. */
export const agentTurnReason = (payload: unknown): 'background' | 'steer' =>
  (payload as { reason?: unknown } | null)?.reason === 'steer' ? 'steer' : 'background'

export const isAgentTurnStart = (payload: unknown) =>
  typeof payload === 'object' &&
  payload !== null &&
  (payload as { type?: unknown }).type === 'system' &&
  (payload as { subtype?: unknown }).subtype === AGENT_TURN_STARTED

const isTurnResult = (payload: unknown): payload is ResultPayload =>
  typeof payload === 'object' &&
  payload !== null &&
  (payload as { type?: unknown }).type === 'result' &&
  // A sub-agent's result ends its task, not the turn.
  !(payload as ResultPayload).parent_tool_use_id

/**
 * Turns in a session: each starts with a `sent` user message carrying a
 * `turnId`, or the runner's mark of a turn Claude started by itself, and ends with the harness's `result` for that turn (failed if `is_error`). A result
 * for a turn that wasn't started, or that already ended, is ignored. Events must be in index
 * order; reverted ones should be left out.
 */
export function deriveTurns(events: readonly StoredSessionEvent[]): Turn[] {
  const turns: Turn[] = []
  const byId = new Map<string, Turn>()
  for (const event of events) {
    if (event.type === 'userMessage' && event.state === 'sent' && event.turnId) {
      if (byId.has(event.turnId)) continue
      const turn: Turn = {
        turnId: event.turnId,
        userMessageId: event.id,
        startIndex: event.sessionIndex,
        endIndex: null,
        outcome: 'running',
      }
      turns.push(turn)
      byId.set(event.turnId, turn)
    } else if (event.type === 'agent' && event.turnId && isAgentTurnStart(event.rawPayload)) {
      if (byId.has(event.turnId)) continue
      const turn: Turn = {
        turnId: event.turnId,
        startIndex: event.sessionIndex,
        endIndex: null,
        outcome: 'running',
      }
      turns.push(turn)
      byId.set(event.turnId, turn)
    } else if (event.type === 'agent' && event.turnId && isTurnResult(event.rawPayload)) {
      const turn = byId.get(event.turnId)
      if (!turn || turn.endIndex !== null) continue
      turn.endIndex = event.sessionIndex
      turn.outcome = event.rawPayload.is_error ? 'failed' : 'completed'
    }
  }
  return turns
}

/** The turn still running, if any (the last one, when it has no end). */
export function runningTurn(turns: readonly Turn[]): Turn | undefined {
  const last = turns.at(-1)
  return last?.endIndex === null ? last : undefined
}
