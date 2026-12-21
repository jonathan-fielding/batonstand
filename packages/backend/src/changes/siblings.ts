import type { PullRequest } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { SessionService } from '../sessions/service.ts'

/**
 * When a workspace's pull request merges, tells the agents of the change's other workspaces
 * (and its coordinator): a short note, queued behind what each is doing. Nothing is pulled for
 * them, so nothing changes under an agent mid-turn. A workspace meant to be released after
 * the merged one is told so.
 */
export function createSiblingNotifier({
  db,
  sessions,
}: {
  db: Database
  sessions: Pick<SessionService, 'list' | 'send' | 'openingChoice'>
}) {
  const tell = (sessionId: string, message: string) =>
    sessions
      .send(sessionId, { ...sessions.openingChoice(sessionId), message, mode: 'queue' })
      .catch((error) => console.error(`[changes] couldn’t tell ${sessionId}:`, error))

  return async function merged(pullRequest: PullRequest): Promise<void> {
    const workspace = db.reads.getWorkspace(pullRequest.workspaceId)
    if (!workspace) return
    const others = db.reads
      .listChangeWorkspaces(workspace.changeId)
      .filter((w) => w.id !== workspace.id && w.archivedAt === null && w.state === 'ready')
    if (others.length === 0) return
    const repo = db.reads.getRepo(workspace.repoId)?.name ?? 'Another workspace'
    const base = pullRequest.baseRef ?? workspace.targetBranch
    const note = `${repo}'s pull request #${pullRequest.number} merged into ${base}.`
    for (const other of others) {
      const chat = sessions.list(other.id).find((s) => s.closedAt === null)
      if (!chat) continue
      const after = other.dependsOn === workspace.id
      await tell(
        chat.id,
        after
          ? `${note} This workspace was meant to be released after it: pull the latest ${other.targetBranch} (git pull) if you need what it added.`
          : `${note} Pull the latest ${other.targetBranch} if you need it; nothing was changed in your workspace.`,
      )
    }
    const coordinator = db.reads.getChange(workspace.changeId)?.coordinatorSessionId
    if (coordinator) await tell(coordinator, note)
  }
}
