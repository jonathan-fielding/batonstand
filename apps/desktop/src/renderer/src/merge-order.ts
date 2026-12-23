import type { BreakingNotice, PullRequest } from '@batonstand/protocol'

/** One workspace of a change, with the pull request it would be merged by. */
export interface MergeMember {
  id: string
  repo: string
  /** The workspace better released before this one. */
  dependsOn: string | null
  pull: Pick<PullRequest, 'state' | 'status'> | undefined
}

export type Readiness =
  | 'merged'
  | 'ready'
  | 'checksFailing'
  | 'checksPending'
  | 'needsReview'
  | 'conflicts'
  | 'noPullRequest'
  | 'closed'

/** Where one pull request stands for merging. */
export function readiness(pull: MergeMember['pull']): Readiness {
  if (!pull) return 'noPullRequest'
  if (pull.state === 'merged') return 'merged'
  if (pull.state === 'closed') return 'closed'
  const status = pull.status
  if (!status) return 'checksPending'
  if (status.mergeable === 'CONFLICTING') return 'conflicts'
  if (status.checksState === 'failure') return 'checksFailing'
  if (status.checksState === 'pending') return 'checksPending'
  if (
    status.reviewDecision === 'CHANGES_REQUESTED' ||
    status.reviewDecision === 'REVIEW_REQUIRED'
  ) {
    return 'needsReview'
  }
  return 'ready'
}

/**
 * The members in the order they are best merged: each after the one it is released after, the
 * rest as given. A loop in the choices is cut where it closes.
 */
export function mergeOrder<T extends { id: string; dependsOn: string | null }>(
  members: readonly T[],
): T[] {
  const ordered: T[] = []
  const seen = new Set<string>()
  const visit = (member: T, path: Set<string>) => {
    if (seen.has(member.id) || path.has(member.id)) return
    const before = members.find((m) => m.id === member.dependsOn)
    if (before) visit(before, new Set([...path, member.id]))
    if (!seen.has(member.id)) {
      seen.add(member.id)
      ordered.push(member)
    }
  }
  for (const member of members) visit(member, new Set())
  return ordered
}

/** The next to merge: the first in order that is ready, none waiting on one not yet merged. */
export function nextToMerge(members: readonly MergeMember[]): MergeMember | undefined {
  const done = (id: string | null) =>
    id === null || readiness(members.find((m) => m.id === id)?.pull) === 'merged'
  return mergeOrder(members).find((m) => readiness(m.pull) === 'ready' && done(m.dependsOn))
}

/**
 * What to tell the user before they merge `member` now, or null when it is safe: it goes out of
 * the suggested order, or its part can't work alone and what it needs isn't merged. The merge is
 * allowed either way.
 */
export function mergeWarning(
  member: MergeMember,
  members: readonly MergeMember[],
  breaking: readonly Pick<BreakingNotice, 'workspaceId' | 'releaseFirstWorkspaceId' | 'reason'>[],
): string | null {
  const unmerged = (id: string | null) =>
    id !== null && readiness(members.find((m) => m.id === id)?.pull) !== 'merged'
  const name = (id: string | null) => members.find((m) => m.id === id)?.repo ?? 'another part'
  const notice = breaking.find((b) => b.workspaceId === member.id)
  if (notice) {
    const first = notice.releaseFirstWorkspaceId
    if (unmerged(first)) {
      return `${member.repo} can’t work alone (${notice.reason}), and ${name(first)} isn’t merged yet. Merging it first could break production until ${name(first)} is released. Safer: merge ${name(first)} first, or put the new behaviour behind a flag, or use a maintenance window.`
    }
    // What it needs is released, but the order the user chose may still be broken.
    if (!unmerged(member.dependsOn)) {
      return `${member.repo} can’t work alone (${notice.reason}). Make sure what it needs is already released.`
    }
  }
  if (unmerged(member.dependsOn)) {
    return `${name(member.dependsOn)} is meant to be released before ${member.repo}. Merging out of that order may break things that rely on it. Safer: merge ${name(member.dependsOn)} first.`
  }
  return null
}
