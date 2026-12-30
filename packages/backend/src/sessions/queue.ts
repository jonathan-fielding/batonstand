import { randomUUID } from 'node:crypto'
import {
  type EffortLevel,
  type MessageAttachment,
  ProtocolError,
  pendingMessages,
  type SessionStreamItem,
  signInFailureOf,
  type UsageLimit,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { isBusy, type SessionRow } from './busy.ts'
import type { SessionLog } from './log.ts'

/** What a queued message carries when it's sent. */
interface QueuedSend {
  message: string
  model?: string
  effort?: EffortLevel
  planMode?: boolean
  attachments?: MessageAttachment[]
  senderSessionId?: string
  senderExtension?: string
}

/** The queue of messages waiting behind a chat's turn, and sending them as turns end. */
export function createQueue({
  db,
  log,
  publish,
  append,
  keep,
  draining,
  rewinding,
  latestTurn,
  stopped,
  held,
  send,
}: {
  db: Database
  log: SessionLog
  publish: (sessionId: string, item: SessionStreamItem) => void
  append: (sessionId: string, events: unknown[]) => Promise<void>
  keep: (map: Map<string, Promise<unknown>>, sessionId: string, latest: Promise<unknown>) => void
  draining: Map<string, Promise<boolean>>
  rewinding: Set<string>
  latestTurn: Map<string, string>
  stopped: Set<string>
  held: Set<string>
  send: (sessionId: string, message: QueuedSend, id: string) => Promise<unknown>
}) {
  /** The session's queue, or an error if `id` isn't in it. */
  function queuedMessage(sessionId: string, id: string) {
    if (!db.reads.getSession(sessionId)) {
      throw new ProtocolError('not_found', 'That session no longer exists.')
    }
    const queue = pendingMessages(log.read(sessionId))
    const message = queue.find((m) => m.id === id)
    if (!message) throw new ProtocolError('invalid_input', 'That message is no longer queued.')
    return { queue, message }
  }

  async function setQueuePaused(sessionId: string, paused: boolean) {
    await db.write('updateSession', { id: sessionId, queuePaused: paused })
    publish(sessionId, { kind: 'queue', paused })
  }

  async function setUsageLimit(sessionId: string, limit: UsageLimit | null) {
    await db.write('updateSession', { id: sessionId, usageLimit: limit })
    publish(sessionId, { kind: 'usageLimit', limit })
  }

  /** A chat that won't be looked at (closed, or archived) doesn't carry on by itself. */
  async function unschedule(sessionId: string) {
    const limit = db.reads.getSession(sessionId)?.usageLimit
    if (limit?.autoResume) await setUsageLimit(sessionId, { ...limit, autoResume: false })
  }

  /**
   * Whether a message is held by the chat's usage limit. Once it has reset, with nothing
   * waiting and nothing due to carry on by itself, a new message goes ahead.
   */
  function heldByLimit(session: SessionRow): boolean {
    const limit = session.usageLimit
    if (!limit) return false
    if (limit.autoResume || limit.resetsAt === undefined || limit.resetsAt > Date.now()) return true
    return pendingMessages(log.read(session.id)).length > 0
  }

  /** A pause is about the messages waiting: it ends with the last of them. */
  async function unpauseEmptyQueue(sessionId: string) {
    if (!db.reads.getSession(sessionId)?.queuePaused) return
    if (pendingMessages(log.read(sessionId)).length === 0) await setQueuePaused(sessionId, false)
  }

  /** Records a queued message's new text or place (a later `queued` event with its id). */
  async function requeue(
    sessionId: string,
    message: {
      id: string
      message: string
      model?: string
      effort?: EffortLevel
      planMode?: boolean
      attachments?: MessageAttachment[]
      senderSessionId?: string
      senderExtension?: string
    },
    position: number,
  ) {
    const { id, model, effort, planMode, attachments, senderSessionId, senderExtension } = message
    await append(sessionId, [
      {
        type: 'userMessage',
        eventId: randomUUID(),
        id,
        message: message.message,
        state: 'queued',
        position,
        ...(model && { model }),
        ...(effort && { effort }),
        ...(planMode && { planMode }),
        ...(attachments && { attachments }),
        ...(senderSessionId && { senderSessionId }),
        ...(senderExtension && { senderExtension }),
      },
    ])
  }

  /**
   * After a turn ends: sends the first queued message that isn't held, as
   * a new turn. An end that isn't the latest turn's is stale and ignored, so one ending never
   * sends twice; a turn the user stopped sends nothing, and neither does a paused queue. If a
   * message can't be sent it stays queued and the next one is tried.
   */
  function drain(sessionId: string, endedTurnId?: string): Promise<boolean> {
    // One at a time per session, so two drains can't both send the same message.
    const previous = draining.get(sessionId) ?? Promise.resolve(false)
    const next = previous.catch(() => false).then(() => drainNow(sessionId, endedTurnId))
    keep(draining, sessionId, next)
    return next
  }

  async function drainNow(sessionId: string, endedTurnId?: string): Promise<boolean> {
    if (rewinding.has(sessionId)) return false
    if (endedTurnId !== undefined && latestTurn.get(sessionId) !== endedTurnId) return false
    if (endedTurnId !== undefined && stopped.delete(endedTurnId)) return false
    const session = db.reads.getSession(sessionId)
    if (!session || session.queuePaused || session.usageLimit || isBusy(session.status)) {
      return false
    }
    // A closed chat's queue waits for it to be opened again.
    if (session.closedAt !== null) return false
    if (session.workspaceId && db.reads.getWorkspace(session.workspaceId)?.state !== 'ready') {
      return false
    }
    const events = log.read(sessionId)
    // What's queued would only fail too: it waits for a turn that gets through.
    if (endedTurnId !== undefined && signInFailureOf(events)) return false
    for (const next of pendingMessages(events)) {
      if (held.has(next.id)) continue
      try {
        await send(
          sessionId,
          {
            message: next.message,
            model: next.model,
            effort: next.effort,
            planMode: next.planMode,
            attachments: next.attachments,
            senderSessionId: next.senderSessionId,
            senderExtension: next.senderExtension,
          },
          next.id,
        )
        return true
      } catch (error) {
        console.error(`[sessions] couldn’t send queued message ${next.id}:`, error)
      }
    }
    return false
  }

  return {
    queuedMessage,
    setQueuePaused,
    setUsageLimit,
    unschedule,
    heldByLimit,
    unpauseEmptyQueue,
    requeue,
    drain,
  }
}
