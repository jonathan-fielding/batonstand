import { fileRevert, type StoredSessionEvent, sinceCleared } from '@batonstand/protocol'

/** Where the agent's own conversation carries on from; empty to start a new one. */
export interface ResumePoint {
  /** The harness session. */
  sessionId?: string
  /** The id of the last of its messages to keep. */
  at?: string
}

interface Payload {
  type?: string
  uuid?: string
  session_id?: string
  parent_tool_use_id?: string | null
  error?: unknown
  errors?: unknown
}

/** Claude Code's answer when the message to resume at isn't in its session any more. */
const NOT_FOUND = 'No message found with message.uuid'

/** A message of the main conversation, as the harness keeps it. */
function conversationEntry(event: StoredSessionEvent) {
  if (event.type !== 'agent') return undefined
  const payload = (event.rawPayload ?? {}) as Payload
  const { type, uuid, session_id: sessionId } = payload
  if (type !== 'assistant' && type !== 'user') return undefined
  if (payload.parent_tool_use_id || payload.error || !uuid || !sessionId) return undefined
  return { type, uuid, sessionId }
}

/**
 * After a rewind, the harness still remembers the reverted messages until a turn carries on
 * from an earlier one. This says where from, until the agent has answered there: the last kept
 * message, or nothing kept (a new conversation). Undefined when no rewind is waiting. Takes
 * every event, reverted ones included.
 */
export function rewoundResume(events: readonly StoredSessionEvent[]): ResumePoint | undefined {
  const reverted = events.findLast(
    (e) => e.revertedAt !== null && e.type === 'userMessage' && e.state === 'sent',
  )
  if (!reverted) return undefined
  const after = events.filter(
    (e) => e.revertedAt === null && e.sessionIndex > reverted.sessionIndex,
  )
  if (after.some((e) => conversationEntry(e)?.type === 'assistant')) return undefined
  // The harness couldn't find the message: start afresh rather than fail every time.
  const lost = after.some((e) => {
    const errors = e.type === 'agent' ? (e.rawPayload as Payload | null)?.errors : undefined
    return Array.isArray(errors) && errors.some((x) => String(x).includes(NOT_FOUND))
  })
  if (lost) return {}
  // Nothing from before a `/clear` is carried on from.
  const last = sinceCleared(
    events.filter((e) => e.revertedAt === null && e.sessionIndex < reverted.sessionIndex),
  )
    .map(conversationEntry)
    .findLast((entry) => entry !== undefined)
  return last ? { sessionId: last.sessionId, at: last.uuid } : {}
}

/** The files the user put back since the last message the agent was sent. */
export function revertedSinceLastMessage(events: readonly StoredSessionEvent[]): string[] {
  const paths = new Set<string>()
  for (const event of events) {
    if (event.revertedAt !== null) continue
    if (event.type === 'userMessage' && event.state === 'sent') paths.clear()
    const revert = fileRevert(event)
    if (revert) paths.add(revert.path)
  }
  return [...paths]
}
