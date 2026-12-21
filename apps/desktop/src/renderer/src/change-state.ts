import type { Workspace } from '@batonstand/protocol'

/** Where one workspace of a change stands, for its row, card and sidebar group. */
export type MemberState = 'working' | 'waiting' | 'blocked' | 'ready' | 'idle'

export const STATE_LABELS: Record<MemberState, string> = {
  working: 'Working',
  waiting: 'Needs you',
  blocked: 'Blocked',
  ready: 'Ready',
  idle: 'Not started',
}

/**
 * Working or waiting as its agent is. Blocked when it is released after a workspace that isn't
 * ready yet. Ready once its agent has done a turn and rests, or it has a pull request.
 */
export function memberState(workspace: Workspace, all: readonly Workspace[]): MemberState {
  if (workspace.activity === 'working') return 'working'
  if (workspace.activity === 'waiting') return 'waiting'
  const upstream = workspace.dependsOn ? all.find((w) => w.id === workspace.dependsOn) : undefined
  if (
    upstream &&
    memberState(
      upstream,
      all.filter((w) => w.id !== workspace.id),
    ) !== 'ready'
  ) {
    return 'blocked'
  }
  if (workspace.pullRequestNumbers.length > 0) return 'ready'
  return workspace.lastActivityAt !== null && workspace.activity === 'idle' ? 'ready' : 'idle'
}

/** How many of a change's workspaces are ready. */
export function readyCount(members: readonly Workspace[]): number {
  return members.filter((w) => memberState(w, members) === 'ready').length
}
