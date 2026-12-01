import { z } from 'zod'

/**
 * Where a workspace's work stands: set by the user, or else worked out from its
 * pull requests and chats. In the order the Dashboard's columns have.
 */
export const WORKSPACE_STATUSES = [
  'backlog',
  'in-progress',
  'in-review',
  'done',
  'canceled',
] as const
export const WorkspaceStatus = z.enum(WORKSPACE_STATUSES)
export type WorkspaceStatus = z.infer<typeof WorkspaceStatus>

export const WORKSPACE_STATUS_LABELS: Record<WorkspaceStatus, string> = {
  backlog: 'Backlog',
  'in-progress': 'In progress',
  'in-review': 'In review',
  done: 'Done',
  canceled: 'Canceled',
}

/**
 * The status of a workspace the user hasn't set one for: in review while a pull request is
 * open, done once one is merged, otherwise in progress from its first turn. Archived without
 * a merge, it was canceled.
 */
export function derivedStatus({
  archived,
  pullRequests,
  active,
}: {
  archived: boolean
  /** The states of the pull requests linked to it. */
  pullRequests: readonly (string | null)[]
  /** A chat has had a turn. */
  active: boolean
}): WorkspaceStatus {
  const merged = pullRequests.includes('merged')
  if (archived) return merged ? 'done' : 'canceled'
  if (pullRequests.includes('open')) return 'in-review'
  if (merged) return 'done'
  return active ? 'in-progress' : 'backlog'
}
