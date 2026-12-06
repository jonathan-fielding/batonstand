import type { Repo, Workspace } from '@batonstand/protocol'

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

/** A leading emoji in a section's name becomes its icon: "🐛 Bugs". */
export function splitIcon(text: string): { name: string; icon?: string } {
  const match = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*(.*)$/u.exec(
    text.trim(),
  )
  return match?.[1] && match[2] ? { icon: match[1], name: match[2] } : { name: text.trim() }
}

/**
 * The Groups layout's tree: each group with its repositories, then the ungrouped ones. Within
 * each, repositories go by `groupSortOrder`, ties keeping the order given. A repository naming
 * a group that's gone counts as ungrouped.
 */
export function groupRepos<
  R extends Pick<Repo, 'id' | 'groupId' | 'groupSortOrder'>,
  G extends { id: string },
>(
  repos: readonly R[],
  groups: readonly G[],
): { groups: { group: G; repos: R[] }[]; ungrouped: R[] } {
  const known = new Set(groups.map((group) => group.id))
  const ordered = repos
    .map((repo, index) => ({ repo, index }))
    .sort((a, b) => a.repo.groupSortOrder - b.repo.groupSortOrder || a.index - b.index)
    .map(({ repo }) => repo)
  return {
    groups: groups.map((group) => ({
      group,
      repos: ordered.filter((repo) => repo.groupId === group.id),
    })),
    ungrouped: ordered.filter((repo) => !repo.groupId || !known.has(repo.groupId)),
  }
}

/**
 * The items under Home in the order the user put them. Ones never moved, such as a newly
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
