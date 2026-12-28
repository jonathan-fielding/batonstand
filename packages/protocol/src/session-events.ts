import { z } from 'zod'
import { ApprovalRequest } from './approvals.ts'
import { MessageAttachment } from './attachments.ts'
import { EFFORT_LEVELS } from './models.ts'
import { UsageLimit } from './usage-limits.ts'

/**
 * The session event log: only three event types. Everything the transcript
 * shows (tool cards, todos, thinking, errors, usage) is derived from `agent` payloads.
 */

export const SessionStatus = z.enum(['idle', 'running', 'waiting_for_user', 'error'])
export type SessionStatus = z.infer<typeof SessionStatus>

/**
 * A message from the user (or another agent). `queued` until it's `sent` (starting a turn, or
 * steered into the running one). A later `queued` event with the same id is an edit or a move;
 * `cancelled` takes it off the queue.
 */
export const UserMessageEvent = z.object({
  type: z.literal('userMessage'),
  eventId: z.string().min(1),
  /** The message's id; a queued message and its later `sent` event share it. */
  id: z.string().min(1),
  message: z.string(),
  state: z.enum(['queued', 'sent', 'cancelled']),
  /** Queued: where it sits in the queue (lower goes first); its arrival order when unset. */
  position: z.number().optional(),
  /** Sent into a turn that was already running. */
  steered: z.boolean().optional(),
  /** Set when it's sent: the turn it starts. */
  turnId: z.string().optional(),
  /** Set when another agent's session sent it. */
  senderSessionId: z.string().optional(),
  /** Set when an extension sent it: its package's name. */
  senderExtension: z.string().optional(),
  /** The model and effort the user chose for it (kept while it waits in a queue). */
  model: z.string().max(100).optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  /** Sent in plan mode (kept while it waits in a queue). */
  planMode: z.boolean().optional(),
  attachments: z.array(MessageAttachment).optional(),
  /** The harness session to resume, and where (a native fork point). */
  resume: z.string().optional(),
  resumeSessionAt: z.string().optional(),
})
export type UserMessageEvent = z.infer<typeof UserMessageEvent>

/** One harness message, stored as received (SDK-shaped for Claude). */
export const AgentEvent = z.object({
  type: z.literal('agent'),
  eventId: z.string().min(1),
  rawPayload: z.json(),
  userMessageId: z.string().optional(),
  turnId: z.string().optional(),
})
export type AgentEvent = z.infer<typeof AgentEvent>

export const CheckpointFileChange = z.object({
  path: z.string(),
  status: z.string(),
  linesAdded: z.int().nonnegative(),
  linesRemoved: z.int().nonnegative(),
  isBinary: z.boolean(),
  oldPath: z.string().optional(),
})
export type CheckpointFileChange = z.infer<typeof CheckpointFileChange>

/** A checkpoint taken at the start or end of a turn. */
export const CheckpointCreatedEvent = z.object({
  type: z.literal('checkpointCreated'),
  eventId: z.string().min(1),
  turnId: z.string(),
  checkpointType: z.enum(['start', 'end']),
  checkpointId: z.string().optional(),
  refPath: z.string().optional(),
  diff: z.array(CheckpointFileChange).optional(),
})
export type CheckpointCreatedEvent = z.infer<typeof CheckpointCreatedEvent>

export const SessionEvent = z.discriminatedUnion('type', [
  UserMessageEvent,
  AgentEvent,
  CheckpointCreatedEvent,
])
export type SessionEvent = z.infer<typeof SessionEvent>
export type SessionEventType = SessionEvent['type']

/** An event as stored: its place in the session and when it arrived. */
export const StoredSessionEvent = z.intersection(
  SessionEvent,
  z.object({
    sessionIndex: z.int().nonnegative(),
    /** Epoch ms. */
    receivedAt: z.number(),
    /** Set when a rewind reverted it (epoch ms). */
    revertedAt: z.number().nullable(),
  }),
)
export type StoredSessionEvent = z.infer<typeof StoredSessionEvent>

/** A chat session: in a workspace, or about a whole change. */
export const Session = z.object({
  id: z.string(),
  /** The workspace it works in; null for a chat about a whole change. */
  workspaceId: z.string().nullable(),
  /** The change it is about, when it isn't in one workspace. */
  changeId: z.string().nullable(),
  agentType: z.string(),
  model: z.string().nullable(),
  title: z.string().nullable(),
  status: SessionStatus,
  createdAt: z.number(),
  /** Set while its tab is closed. */
  closedAt: z.number().nullable(),
  /** A turn ended since the chat was last on screen. */
  unread: z.boolean(),
})
export type Session = z.infer<typeof Session>

/**
 * Work Claude left running in the background (a command, a monitor or a sub-agent): the chat
 * can be idle while it goes on, and Claude picks up again when it finishes.
 */
export const BackgroundTask = z.object({
  id: z.string(),
  description: z.string(),
  /** Claude Code's kind of task, such as `local_bash`, `monitor` or `local_agent`. */
  type: z.string(),
  /** When Batonstand first saw it running (epoch ms). */
  startedAt: z.number(),
})
export type BackgroundTask = z.infer<typeof BackgroundTask>

/**
 * What the `sessions.events` stream sends: stored events, in index order without gaps or
 * repeats, and the session's status whenever it changes.
 */
export const SessionStreamItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), event: StoredSessionEvent }),
  /** Stored events sent together: the history a subscriber doesn't hold yet. */
  z.object({ kind: z.literal('events'), events: z.array(StoredSessionEvent).min(1) }),
  z.object({ kind: z.literal('status'), status: SessionStatus }),
  /** Events a rewind reverted, whenever it happens (and, on subscribe, those already held). */
  z.object({
    kind: z.literal('reverted'),
    events: z.array(z.object({ sessionIndex: z.int().nonnegative(), revertedAt: z.number() })),
  }),
  /** The tool calls waiting for the user, whenever they change (and on subscribe). */
  z.object({ kind: z.literal('approvals'), pending: z.array(ApprovalRequest) }),
  /** Whether the queue is paused, whenever that changes (and on subscribe). */
  z.object({ kind: z.literal('queue'), paused: z.boolean() }),
  /** The usage limit holding the chat's messages, whenever that changes (and on subscribe). */
  z.object({ kind: z.literal('usageLimit'), limit: UsageLimit.nullable() }),
  /** What runs in the background, whenever that changes (and on subscribe). */
  z.object({ kind: z.literal('background'), tasks: z.array(BackgroundTask) }),
])
export type SessionStreamItem = z.infer<typeof SessionStreamItem>

const DROPPED_SYSTEM_SUBTYPES = new Set(['thinking_tokens', 'task_progress'])

/**
 * Whether an agent payload is worth storing. Streaming deltas, thinking
 * token counts and task progress are shown live but never persisted.
 */
export function isPersistedAgentPayload(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return true
  const { type, subtype, event } = payload as { type?: unknown; subtype?: unknown; event?: unknown }
  if (type === 'stream_event') {
    return (event as { type?: unknown } | null)?.type !== 'content_block_delta'
  }
  if (type === 'system' && typeof subtype === 'string') return !DROPPED_SYSTEM_SUBTYPES.has(subtype)
  return true
}
