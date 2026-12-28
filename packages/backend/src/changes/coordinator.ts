import type { StoredSessionEvent } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { SessionService } from '../sessions/service.ts'
import { lastSaid, repoName, tell } from './members.ts'

/** The most of a workspace's reply the coordinator is woken with. */
const MAX_REPLY = 2_000

/**
 * Wakes a change's coordinator when a workspace's agent finishes what it asked: the reply goes
 * to the coordinator's chat, queued behind whatever it is doing, so it never has to poll.
 */
export function createCoordinatorWaker({
  db,
  sessions,
}: {
  db: Database
  sessions: SessionService
}) {
  return {
    afterTurn({
      workspaceId,
      sessionId,
      events,
    }: {
      workspaceId: string
      sessionId: string
      events: readonly StoredSessionEvent[]
    }): Promise<void> | undefined {
      const asked = events.find((e) => e.type === 'userMessage' && e.state === 'sent')
      const coordinator = asked?.type === 'userMessage' ? asked.senderSessionId : undefined
      if (!coordinator) return undefined
      const workspace = db.reads.getWorkspace(workspaceId)
      const change = workspace && db.reads.getChange(workspace.changeId)
      if (!change || change.coordinatorSessionId !== coordinator) return undefined
      const repo = repoName(db, workspace.repoId, 'A workspace')
      const reply = lastSaid(events, MAX_REPLY) ?? '(nothing)'
      return tell(
        sessions,
        coordinator,
        `${repo}'s agent has finished what you asked. It said:\n\n${reply}`,
        { senderSessionId: sessionId },
      )
    },
  }
}
