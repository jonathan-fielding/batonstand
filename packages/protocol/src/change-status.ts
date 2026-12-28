import { z } from 'zod'
import type { WorkspaceStatus } from './workspace-status.ts'

/**
 * Where a change stands, from its workspaces' statuses: done once all are, in review once all
 * that are left have a pull request open (or are done), in progress once any has started.
 * Workspaces dropped without a merge (`canceled`) don't count; a change of nothing else was
 * canceled.
 */
export function changeStatus(workspaces: readonly WorkspaceStatus[]): WorkspaceStatus {
  const counted = workspaces.filter((status) => status !== 'canceled')
  if (counted.length === 0) return workspaces.length > 0 ? 'canceled' : 'backlog'
  if (counted.every((status) => status === 'done')) return 'done'
  if (counted.every((status) => status === 'in-review' || status === 'done')) return 'in-review'
  if (counted.some((status) => status !== 'backlog')) return 'in-progress'
  return 'backlog'
}

/** Why a change, or one of its workspaces, needs the user. */
export const ATTENTION_REASONS = [
  /** An agent is waiting for an answer or an approval. */
  'waiting',
  /** An agent's turn failed. */
  'failed',
  /** Its workspace couldn't be set up: the setup script failed. */
  'setupFailed',
  'checksFailing',
  'changesRequested',
  'conflicts',
  /** Every pull request is open, passing and approved: the change can be merged. */
  'readyToMerge',
] as const
export const AttentionReason = z.enum(ATTENTION_REASONS)
export type AttentionReason = z.infer<typeof AttentionReason>

export const ChangeAttention = z.object({
  changeId: z.string(),
  /** The workspace it's about; null for the change as a whole. */
  workspaceId: z.string().nullable(),
  reason: AttentionReason,
})
export type ChangeAttention = z.infer<typeof ChangeAttention>

/** What one live workspace of a change is doing, for `changeAttention`. */
export interface AttentionInput {
  id: string
  /** Whether its workspace failed to set up. */
  setupFailed?: boolean
  activity: 'working' | 'waiting' | 'error' | 'idle'
  /** Its pull request is merged and none is open: nothing left to merge here. */
  merged?: boolean
  /** Its open pull requests. */
  pullRequests: readonly {
    checksState: 'success' | 'failure' | 'pending' | null
    reviewDecision: string | null
    mergeable: string | null
  }[]
}

/** What in a change needs the user, workspace by workspace and then the change itself. */
export function changeAttention(
  changeId: string,
  workspaces: readonly AttentionInput[],
): ChangeAttention[] {
  const found: ChangeAttention[] = []
  const say = (workspaceId: string | null, reason: AttentionReason) =>
    found.push({ changeId, workspaceId, reason })
  for (const workspace of workspaces) {
    if (workspace.setupFailed) say(workspace.id, 'setupFailed')
    if (workspace.activity === 'waiting') say(workspace.id, 'waiting')
    if (workspace.activity === 'error') say(workspace.id, 'failed')
    const prs = workspace.pullRequests
    if (prs.some((pr) => pr.checksState === 'failure')) say(workspace.id, 'checksFailing')
    if (prs.some((pr) => pr.reviewDecision === 'CHANGES_REQUESTED')) {
      say(workspace.id, 'changesRequested')
    }
    if (prs.some((pr) => pr.mergeable === 'CONFLICTING')) say(workspace.id, 'conflicts')
  }
  // A merged part is done and waits for nothing; the rest must all be ready.
  const left = workspaces.filter((w) => !w.merged)
  const ready =
    left.length > 0 &&
    left.every(
      (w) =>
        w.pullRequests.length > 0 &&
        w.pullRequests.every(
          (pr) =>
            pr.checksState !== 'failure' &&
            pr.checksState !== 'pending' &&
            pr.reviewDecision !== 'CHANGES_REQUESTED' &&
            pr.reviewDecision !== 'REVIEW_REQUIRED' &&
            pr.mergeable === 'MERGEABLE',
        ),
    )
  if (ready && found.length === 0) say(null, 'readyToMerge')
  return found
}

/**
 * The members of a change in the order they are best released and merged: each after the one it
 * is released after (`dependsOn`), the rest as given. A loop in the choices is cut where it
 * closes.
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
