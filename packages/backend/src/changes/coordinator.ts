import type { StoredSessionEvent } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { messageItems } from '../sessions/control-tools.ts'
import type { SessionService } from '../sessions/service.ts'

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
      const repo = db.reads.getRepo(workspace.repoId)?.name ?? 'A workspace'
      const said = messageItems(events).findLast(
        (item) => item.role === 'assistant' && (item.kind === 'text' || item.kind === 'error'),
      )?.text
      const reply = said && said.length > MAX_REPLY ? `${said.slice(0, MAX_REPLY)}…` : said
      return sessions
        .send(coordinator, {
          ...sessions.openingChoice(coordinator),
          message: `${repo}'s agent has finished what you asked. It said:\n\n${reply ?? '(nothing)'}`,
          mode: 'queue',
          senderSessionId: sessionId,
        })
        .then(() => undefined)
        .catch((error) =>
          console.error(`[changes] couldn’t tell the coordinator of ${change.id}:`, error),
        )
    },
  }
}
