import type { SessionStatus, WorkspaceActivity } from '@batonstand/protocol'

/** The busiest status among a workspace's sessions. */
export function activityOf(statuses: readonly SessionStatus[]): WorkspaceActivity {
  if (statuses.includes('running')) return 'working'
  if (statuses.includes('waiting_for_user')) return 'waiting'
  if (statuses.includes('error')) return 'error'
  return 'idle'
}

/** A turn ended since the user last looked. */
export function isUnread(
  workspace: { lastActivityAt: number | null; lastViewedAt: number | null },
  activity: WorkspaceActivity,
): boolean {
  return (
    activity !== 'working' &&
    workspace.lastActivityAt !== null &&
    workspace.lastActivityAt > (workspace.lastViewedAt ?? 0)
  )
}
