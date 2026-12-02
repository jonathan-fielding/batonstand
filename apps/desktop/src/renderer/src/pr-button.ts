import type { AgentAction, BranchStatus, GitHubState, PullRequest } from '@batonstand/protocol'

/**
 * The git header's status button: what it says and does, from the linked pull
 * request, the branch's state and the agent's. The first rule that matches wins.
 */
export type PrButtonAction =
  | AgentAction
  /** Archive the workspace (its pull request is merged). */
  | 'archive'
  | 'markReady'
  | 'merge'
  /** Turns on auto-merge, to merge once checks pass. */
  | 'autoMerge'
  | 'disableAutoMerge'
  | 'openOnGitHub'
  /** Opens Settings at GitHub, to sign in. */
  | 'connectGitHub'

export type PrButtonTone = 'success' | 'action' | 'merged' | 'muted' | 'danger'

export interface PrButton {
  /** For tests and styling: which rule matched. */
  kind:
    | 'merged'
    | 'queued'
    | 'create'
    | 'working'
    | 'operation'
    | 'uncommitted'
    | 'unpushed'
    | 'diverged'
    | 'conflicts'
    | 'changesRequested'
    | 'draft'
    | 'checksFailing'
    | 'checksPending'
    | 'autoMerge'
    | 'loading'
    | 'disconnected'
    | 'blocked'
    | 'ready'
    | 'closed'
    | 'none'
  /** What the header says about the state; empty when the button says it all. */
  label: string
  /** The button: what it's called and does. None when there's nothing to do but wait. */
  button?: { text: string; action: PrButtonAction }
  tone: PrButtonTone
}

export interface PrButtonInput {
  pullRequest: PullRequest | undefined
  branch: BranchStatus | undefined
  /** The agent is working in the workspace. */
  working: boolean
  /** The repository is on GitHub. */
  onGitHub: boolean
  /** The repository allows auto-merge; unknown counts as no. */
  autoMergeAllowed?: boolean
  /** The app's GitHub connection; unknown counts as connected. */
  gitHub?: GitHubState
}

/**
 * Without a connection, nothing asks GitHub about the pull request: what's known of it may be
 * old, or never come. Undefined while connected.
 */
function disconnected(gitHub: GitHubState | undefined): PrButton | undefined {
  if (gitHub === 'signed_out') {
    return {
      kind: 'disconnected',
      label: 'Connect GitHub to see its status',
      button: { text: 'Connect GitHub', action: 'connectGitHub' },
      tone: 'muted',
    }
  }
  if (gitHub === 'reconnect_needed') {
    return {
      kind: 'disconnected',
      label: 'GitHub needs you to sign in again',
      button: { text: 'Reconnect', action: 'connectGitHub' },
      tone: 'muted',
    }
  }
  if (gitHub === 'offline') {
    return { kind: 'disconnected', label: 'Can’t reach GitHub', tone: 'muted' }
  }
  return undefined
}

export function prButton({
  pullRequest: pr,
  branch,
  working,
  onGitHub,
  autoMergeAllowed = false,
  gitHub,
}: PrButtonInput): PrButton {
  const status = pr?.status ?? null
  // 1. Merged.
  if (pr?.state === 'merged') {
    return {
      kind: 'merged',
      label: 'Merged',
      button: { text: 'Archive', action: 'archive' },
      tone: 'merged',
    }
  }
  const open = pr?.state === 'open' ? pr : undefined
  // 2. In a merge queue.
  if (open && status?.inMergeQueue)
    return { kind: 'queued', label: 'In the merge queue', tone: 'muted' }
  // 3. No pull request yet (or only a closed one), and something to make one of. A linked
  // one GitHub hasn't described yet counts as there.
  const changes = (branch?.commitsAhead ?? 0) > 0 || (branch?.uncommitted ?? 0) > 0
  if ((!pr || pr.state === 'closed') && onGitHub && branch?.hasRemote && changes) {
    return {
      kind: 'create',
      label: pr?.state === 'closed' ? `#${pr.number} was closed` : '',
      button: { text: 'Create PR', action: 'createPullRequest' },
      tone: 'action',
    }
  }
  // 4. The agent is working.
  if (working) return { kind: 'working', label: 'Working…', tone: 'muted' }
  // A rebase or merge left half done.
  if (branch?.operation) {
    return {
      kind: 'operation',
      label: `A ${branch.operation} is in progress`,
      button: { text: 'Resolve conflicts', action: 'resolveConflicts' },
      tone: 'danger',
    }
  }
  if (!open) {
    if (pr?.state === 'closed')
      return { kind: 'closed', label: `#${pr.number} was closed`, tone: 'muted' }
    // Linked, and GitHub not asked yet.
    if (pr)
      return disconnected(gitHub) ?? { kind: 'loading', label: 'Loading status…', tone: 'muted' }
    // Nothing on GitHub to compare with (rule 15), or nothing changed.
    return { kind: 'none', label: '', tone: 'muted' }
  }
  // 6. Uncommitted changes, or commits not pushed.
  if ((branch?.uncommitted ?? 0) > 0) {
    return {
      kind: 'uncommitted',
      label: 'Uncommitted changes',
      button: { text: 'Commit and push', action: 'commitAndPush' },
      tone: 'action',
    }
  }
  // 7. The remote branch moved on differently (rebased, or someone else pushed).
  if (branch && branch.ahead > 0 && branch.behind > 0) {
    return { kind: 'diverged', label: 'Diverged from the remote branch', tone: 'danger' }
  }
  if (branch && branch.ahead > 0) {
    return {
      kind: 'unpushed',
      label: `${branch.ahead} ${branch.ahead === 1 ? 'commit' : 'commits'} not pushed`,
      button: { text: 'Push', action: 'commitAndPush' },
      tone: 'action',
    }
  }
  // What follows comes from GitHub, and goes stale without a connection.
  const unreachable = disconnected(gitHub)
  if (unreachable) return unreachable
  // 12 comes early: without a status, the rest can't be told.
  if (!status) return { kind: 'loading', label: 'Loading status…', tone: 'muted' }
  // 8. Conflicts.
  if (status.mergeable === 'CONFLICTING' || status.mergeState === 'DIRTY') {
    return {
      kind: 'conflicts',
      label: 'Merge conflicts',
      button: { text: 'Resolve conflicts', action: 'resolveConflicts' },
      tone: 'danger',
    }
  }
  // 9. Changes requested.
  if (status.reviewDecision === 'CHANGES_REQUESTED') {
    return {
      kind: 'changesRequested',
      label: 'Changes requested',
      button: { text: 'Address review', action: 'addressReview' },
      tone: 'action',
    }
  }
  // 10. Draft.
  if (open.draft) {
    return {
      kind: 'draft',
      label: 'Draft PR open',
      button: { text: 'Mark ready', action: 'markReady' },
      tone: 'muted',
    }
  }
  // 11. Checks failing or still running.
  const failing = status.checks.filter((check) => check.state === 'failure').length
  if (status.checksState === 'failure' || failing > 0) {
    return {
      kind: 'checksFailing',
      label: `${failing || 'Some'} ${failing === 1 ? 'check' : 'checks'} failing`,
      button: { text: 'Fix errors', action: 'fixChecks' },
      tone: 'danger',
    }
  }
  // Auto-merge is on: GitHub merges once it can.
  if (status.autoMerge) {
    return {
      kind: 'autoMerge',
      label: 'Auto-merge on',
      button: { text: 'Cancel auto-merge', action: 'disableAutoMerge' },
      tone: 'muted',
    }
  }
  if (status.checksState === 'pending') {
    const done = status.checks.filter((check) => check.state !== 'pending').length
    return {
      kind: 'checksPending',
      label: `Checks running (${done}/${status.checks.length})`,
      ...(autoMergeAllowed && { button: { text: 'Auto-merge', action: 'autoMerge' as const } }),
      tone: 'muted',
    }
  }
  // 12. GitHub is still working out mergeability.
  if (status.mergeable === 'UNKNOWN' || status.mergeState === 'UNKNOWN') {
    return { kind: 'loading', label: 'Loading status…', tone: 'muted' }
  }
  // 13. Blocked: a required review, say.
  if (status.mergeState === 'BLOCKED') {
    return {
      kind: 'blocked',
      label:
        status.reviewDecision === 'REVIEW_REQUIRED' ? 'Review required' : 'Blocked from merging',
      button: { text: 'Open on GitHub', action: 'openOnGitHub' },
      tone: 'muted',
    }
  }
  // 14. Mergeable.
  return {
    kind: 'ready',
    label: 'Ready to merge',
    button: { text: 'Merge', action: 'merge' },
    tone: 'success',
  }
}
