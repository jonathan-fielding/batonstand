import type { SessionEvent, UserMessageEvent } from './session-events.ts'

/**
 * Setting ("Follow-up behavior"): what a message sent while a turn runs does by default —
 * wait in the queue, or steer the running turn. The composer's ⌘↵ does the other.
 */
export const FOLLOW_UP_SETTING = 'chat.followUpBehavior'

/** Chats open with every tool call and folded turn expanded (⌃O). Off when unset. */
export const EXPAND_TOOL_CALLS_SETTING = 'chat.expandToolCalls'
/** Settings → Chat: messages are sent with ⌘↵ and ↵ starts a new line. Off (↵ sends) when unset. */
export const SEND_WITH_COMMAND_SETTING = 'chat.sendWithCommand'
export const FOLLOW_UP_MODES = ['queue', 'steer'] as const
export type FollowUpMode = (typeof FOLLOW_UP_MODES)[number]

/** A message waiting in a session's queue, as its latest event says. */
export interface QueuedMessage {
  id: string
  message: string
  model?: string
  effort?: UserMessageEvent['effort']
  planMode?: boolean
  attachments?: UserMessageEvent['attachments']
  /** Another agent's session sent it. */
  senderSessionId?: string
  /** An extension sent it. */
  senderExtension?: string
  /** Its place in the queue: lower goes first. */
  position: number
}

/**
 * The session's queue, first to send first: messages whose latest event is `queued`. Edits
 * and moves are later `queued` events with the same id; `sent` and `cancelled` end it. Without
 * a position, a message keeps its arrival order (its first event's index in `events`).
 */
export function pendingMessages(
  events: readonly (SessionEvent & { revertedAt?: number | null })[],
): QueuedMessage[] {
  const latest = new Map<string, { event: UserMessageEvent; arrival: number }>()
  events.forEach((event, index) => {
    // A rewind takes what it reverted off the queue too.
    if (event.type !== 'userMessage' || event.revertedAt) return
    const arrival = latest.get(event.id)?.arrival ?? index
    latest.set(event.id, { event, arrival })
  })
  return [...latest.values()]
    .filter(({ event }) => event.state === 'queued')
    .map(({ event, arrival }) => ({
      id: event.id,
      message: event.message,
      model: event.model,
      effort: event.effort,
      planMode: event.planMode,
      attachments: event.attachments,
      senderSessionId: event.senderSessionId,
      senderExtension: event.senderExtension,
      position: event.position ?? arrival,
    }))
    .sort((a, b) => a.position - b.position)
}

/**
 * Whether the latest message of a chat is an extension's, sent to be planned: the user's reply
 * then starts in plan mode too, so nothing is acted on before a plan is approved.
 */
export function awaitsExtensionPlan(
  events: readonly (SessionEvent & { revertedAt?: number | null })[],
): boolean {
  const queued = pendingMessages(events).at(-1)
  if (queued) return !!(queued.senderExtension && queued.planMode)
  const sent = events.findLast(
    (event) => event.type === 'userMessage' && event.state === 'sent' && !event.revertedAt,
  )
  return sent?.type === 'userMessage' && !!(sent.senderExtension && sent.planMode)
}

/** A position that puts a message before `before` in `queue`, or last without it. */
export function queuePosition(
  queue: readonly QueuedMessage[],
  moving: string,
  before: string | undefined,
): number {
  const others = queue.filter((m) => m.id !== moving)
  const at = before ? others.findIndex((m) => m.id === before) : -1
  if (at === -1) return (others.at(-1)?.position ?? 0) + 1
  const next = others[at]?.position ?? 0
  const previous = at > 0 ? others[at - 1]?.position : undefined
  return previous === undefined ? next - 1 : (previous + next) / 2
}
