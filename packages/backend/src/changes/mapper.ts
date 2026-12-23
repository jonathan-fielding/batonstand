import {
  type Change,
  type ChangeRef,
  changeStatus,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { changes } from '../db/schema.ts'
import { shownName } from '../workspaces/names.ts'

type ChangeRow = typeof changes.$inferSelect

/**
 * Changes as windows see them. Their workspaces and tickets are read once, so a whole list
 * costs three queries.
 */
export function changeMapper(
  db: Database,
  /** A workspace's status, as the window shows it. */
  workspaceStatus: (workspaceId: string) => WorkspaceStatus | undefined = () => undefined,
) {
  const members = new Map<string, ReturnType<Database['reads']['changeMembers']>>()
  for (const member of db.reads.changeMembers()) {
    members.set(member.changeId, [...(members.get(member.changeId) ?? []), member])
  }
  const refs = new Map<string, ChangeRef[]>()
  for (const { changeId, kind, key, url, title } of db.reads.listChangeRefs()) {
    refs.set(changeId, [...(refs.get(changeId) ?? []), { kind, key, url, title }])
  }
  return (row: ChangeRow): Change => {
    const workspaces = members.get(row.id) ?? []
    const first = workspaces[0]
    return {
      id: row.id,
      title: row.title ?? (first ? shownName(first) : (row.branch ?? 'Untitled change')),
      named: row.title !== null,
      goal: row.goal,
      branch: row.branch,
      workspaceIds: workspaces.map((workspace) => workspace.id),
      refs: refs.get(row.id) ?? [],
      breaking: row.breaking,
      coordinatorSessionId: row.coordinatorSessionId,
      status:
        row.manualStatus ?? changeStatus(workspaces.map((w) => workspaceStatus(w.id) ?? 'backlog')),
      createdAt: row.createdAt,
      archivedAt: row.archivedAt,
    }
  }
}
