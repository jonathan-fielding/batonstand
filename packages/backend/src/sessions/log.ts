import {
  deriveTurns,
  isPersistedAgentPayload,
  ProtocolError,
  SessionEvent,
  type SessionStatus,
  type StoredSessionEvent,
  type Turn,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { AppendResult } from '../db/writes.ts'

/** Events as the log stores them: the type and event id are columns, the rest is `content`. */
function toRow(event: SessionEvent, receivedAt?: number) {
  const { type, eventId, ...content } = event
  return { eventType: type, eventId, content, receivedAt }
}

export interface SessionLog {
  /**
   * Validates and appends events. Agent payloads that are never stored
   * (streaming deltas and the like) are dropped first and reported as `dropped`. Throws
   * `invalid_input` for a malformed event and `not_found` for an unknown session.
   */
  append(
    sessionId: string,
    events: readonly unknown[],
    options?: { receivedAt?: number },
  ): Promise<AppendResult & { dropped: string[] }>
  /**
   * Events from `fromIndex` on, in order; reverted ones are left out unless asked for. With
   * `types`, only those: much quicker when the agent's events aren't needed.
   */
  read(
    sessionId: string,
    options?: {
      fromIndex?: number
      includeReverted?: boolean
      types?: readonly StoredSessionEvent['type'][]
    },
  ): StoredSessionEvent[]
  /** The events reverted up to `toIndex`, and when: read without their content. */
  reverted(sessionId: string, toIndex: number): { sessionIndex: number; revertedAt: number }[]
  turns(sessionId: string): Turn[]
  setStatus(sessionId: string, status: SessionStatus): Promise<void>
}

export function createSessionLog(db: Database): SessionLog {
  return {
    async append(sessionId, events, { receivedAt } = {}) {
      const parsed = events.map((event, i) => {
        const result = SessionEvent.safeParse(event)
        if (!result.success) {
          throw new ProtocolError(
            'invalid_input',
            `Event ${i} isn’t a valid session event: ${result.error.issues[0]?.message}`,
          )
        }
        return result.data
      })
      const dropped = parsed
        .filter((e) => e.type === 'agent' && !isPersistedAgentPayload(e.rawPayload))
        .map((e) => e.eventId)
      const kept = parsed.filter((e) => !dropped.includes(e.eventId))
      const result = await db.write('appendSessionEvents', {
        sessionId,
        events: kept.map((event) => toRow(event, receivedAt)),
      })
      if (result.unknownSession) {
        throw new ProtocolError('not_found', `No session ${sessionId}.`)
      }
      return { ...result, dropped }
    },

    read(sessionId, options) {
      return db.reads.listSessionEvents(sessionId, options).map(
        (row) =>
          ({
            ...(row.content as object),
            type: row.eventType,
            eventId: row.eventId,
            sessionIndex: row.sessionIndex,
            receivedAt: row.receivedAt,
            revertedAt: row.revertedAt,
          }) as StoredSessionEvent,
      )
    },

    reverted(sessionId, toIndex) {
      return db.reads.revertedSessionEvents(sessionId, toIndex)
    },

    turns(sessionId) {
      return deriveTurns(this.read(sessionId))
    },

    async setStatus(sessionId, status) {
      const row = await db.write('updateSession', { id: sessionId, status })
      if (!row) throw new ProtocolError('not_found', `No session ${sessionId}.`)
    },
  }
}
