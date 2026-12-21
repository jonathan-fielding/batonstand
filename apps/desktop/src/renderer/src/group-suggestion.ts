import type { Workspace } from '@batonstand/protocol'

/** Branch names that are everyone's, so sharing one says nothing. */
const COMMON = new Set(['main', 'master', 'develop', 'dev', 'trunk'])

/**
 * Sets of workspaces in different repositories, each in a change of its own, that are on the
 * same branch name: likely one piece of work, which may be grouped into a change. A set the
 * user has turned down (by its branch) is left out.
 */
export function groupSuggestions(
  workspaces: readonly Workspace[],
  turnedDown: readonly string[],
): { branch: string; workspaces: Workspace[] }[] {
  const byBranch = new Map<string, Workspace[]>()
  for (const w of workspaces) {
    if (
      w.state === 'archived' ||
      !w.branch ||
      COMMON.has(w.branch) ||
      turnedDown.includes(w.branch)
    ) {
      continue
    }
    byBranch.set(w.branch, [...(byBranch.get(w.branch) ?? []), w])
  }
  const alone = (w: Workspace) => workspaces.filter((o) => o.changeId === w.changeId).length === 1
  return [...byBranch]
    .map(([branch, list]) => ({ branch, workspaces: list.filter(alone) }))
    .filter(
      ({ workspaces: list }) =>
        list.length >= 2 && new Set(list.map((w) => w.repoId)).size === list.length,
    )
}
