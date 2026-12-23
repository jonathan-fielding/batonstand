import type { Workspace } from '@batonstand/protocol'

export type RowStatus =
  | 'setting-up'
  | 'failed'
  | 'archived'
  | 'working'
  | 'waiting'
  | 'error'
  | 'unread'
  | 'idle'

/** What a sidebar row's status icon shows. */
export function rowStatus(workspace: Workspace): RowStatus {
  if (workspace.state === 'archived') return 'archived'
  if (workspace.state === 'initializing' || workspace.state === 'setting_up') return 'setting-up'
  if (workspace.state === 'failed') return 'failed'
  if (workspace.activity === 'working') return 'working'
  if (workspace.activity === 'waiting') return 'waiting'
  if (workspace.activity === 'error') return 'error'
  return workspace.unread ? 'unread' : 'idle'
}

/** Whether a workspace is waiting for the user, or has news. */
export const needsAttention = (workspace: Workspace) =>
  workspace.activity === 'waiting' || workspace.unread

/**
 * The next chat needing the user after the current one (⌥⌘L): those waiting for an answer
 * first, then unread ones, each longest waiting first.
 */
export function nextAttention(
  workspaces: readonly Workspace[],
  current: string | undefined,
): Workspace | undefined {
  const rank = (w: Workspace) => (w.activity === 'waiting' ? 0 : 1)
  return workspaces
    .filter((w) => w.id !== current && needsAttention(w))
    .sort((a, b) => rank(a) - rank(b) || (a.lastActivityAt ?? 0) - (b.lastActivityAt ?? 0))[0]
}

/** "just now", "5m", "3h", "2d": time since a workspace's last activity. */
export function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/**
 * The items above the repositories in the order the user put them. Ones never moved, such as a newly
 * installed extension's page, follow in the order given.
 */
export function orderNav<T extends { id: string }>(
  items: readonly T[],
  saved: readonly string[],
): T[] {
  const rank = ({ id }: T) => (saved.includes(id) ? saved.indexOf(id) : saved.length)
  return [...items].sort((a, b) => rank(a) - rank(b))
}

/**
 * The order to save once `moving` is put before or after `target`. Items not shown now (an
 * extension that's off) keep their places.
 */
export function moveNav(
  saved: readonly string[],
  shown: readonly string[],
  moving: string,
  target: string,
  after: boolean,
): string[] {
  const all = [...saved, ...shown.filter((id) => !saved.includes(id))]
  if (moving === target) return all
  const others = all.filter((id) => id !== moving)
  others.splice(others.indexOf(target) + (after ? 1 : 0), 0, moving)
  return others
}
