import type { StoredSessionEvent } from './session-events.ts'

export interface Turn {
  turnId: string
  /** The `sent` user message that started it. */
  userMessageId: string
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

const isTurnResult = (payload: unknown): payload is ResultPayload =>
  typeof payload === 'object' &&
  payload !== null &&
  (payload as { type?: unknown }).type === 'result' &&
  // A sub-agent's result ends its task, not the turn.
  !(payload as ResultPayload).parent_tool_use_id

/**
 * Turns in a session: each starts with a `sent` user message carrying a
 * `turnId` and ends with the harness's `result` for that turn (failed if `is_error`). A result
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
