import type { StoredSessionEvent } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { messageItems } from '../sessions/control-tools.ts'
import type { SessionService } from '../sessions/service.ts'

/** A repository's name; `fallback` once it's gone. */
export function repoName(db: Database, repoId: string, fallback = 'repository'): string {
  return db.reads.getRepo(repoId)?.name ?? fallback
}

/** A change's workspaces that aren't archived, in order, each with its repository's name. */
export function liveMembers(db: Database, changeId: string) {
  return db.reads
    .listChangeWorkspaces(changeId)
    .filter((w) => w.archivedAt === null)
    .map((w) => ({ ...w, repo: repoName(db, w.repoId) }))
}

/** The chat a workspace's work goes on in: its first open one. */
export function mainChat(db: Database, workspaceId: string) {
  return db.reads.listSessions(workspaceId).find((s) => s.closedAt === null)
}

/** What an agent said last, an error included, cut to `max` characters; null if nothing. */
export function lastSaid(events: readonly StoredSessionEvent[], max: number): string | null {
  const said = messageItems(events).findLast(
    (item) => item.role === 'assistant' && (item.kind === 'text' || item.kind === 'error'),
  )?.text
  if (!said) return null
  return said.length > max ? `${said.slice(0, max)}…` : said
}

type Teller = Pick<SessionService, 'send' | 'openingChoice'>

/**
 * A note queued in a chat behind whatever it is doing. A failure is logged, not thrown: the
 * note is a courtesy, and what caused it has already happened.
 */
export function tell(
  sessions: Teller,
  sessionId: string,
  message: string,
  from?: { senderSessionId: string },
): Promise<void> {
  return sessions
    .send(sessionId, { ...sessions.openingChoice(sessionId), message, mode: 'queue', ...from })
    .then(() => undefined)
    .catch((error) => console.error(`[changes] couldn’t tell ${sessionId}:`, error))
}

/** A note to the change's coordinator, if it has one. */
export function tellCoordinator(
  db: Database,
  sessions: Teller,
  changeId: string,
  message: string,
  from?: { senderSessionId: string },
): Promise<void> {
  const coordinator = db.reads.getChange(changeId)?.coordinatorSessionId
  return coordinator ? tell(sessions, coordinator, message, from) : Promise.resolve()
}
