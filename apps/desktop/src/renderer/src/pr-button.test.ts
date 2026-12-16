import type { BranchStatus, PullRequest, PullRequestStatus } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { type PrButtonInput, prButton } from './pr-button.ts'

/** A fixture pull request: open, mergeable, checks passed, unless told otherwise. */
function pr(
  { state = 'open', draft = false }: { state?: PullRequest['state']; draft?: boolean } = {},
  status: Partial<PullRequestStatus> | null = {},
): PullRequest {
  return {
    id: 'pr1',
    workspaceId: 'w1',
    githubRepo: 'acme/widgets',
    number: 7,
    url: 'https://github.com/acme/widgets/pull/7',
    linkedBy: 'branch',
    linkedAt: 1,
    title: 'Add widgets',
    state,
    draft,
    headRef: 'mona/add-widgets',
    baseRef: 'main',
    status: status && {
      nodeId: 'PR_1',
      mergeable: 'MERGEABLE',
      mergeState: 'CLEAN',
      reviewDecision: null,
      headSha: 'a'.repeat(40),
      checksState: 'success',
      checks: [{ name: 'test', state: 'success', url: null }],
      unresolvedThreads: 0,
      threads: [],
      autoMerge: false,
      inMergeQueue: false,
      ...status,
    },
  }
}

const clean: BranchStatus = {
  uncommitted: 0,
  hasRemote: true,
  upstream: 'origin/mona/add-widgets',
  ahead: 0,
  behind: 0,
  commitsAhead: 2,
  behindTarget: 0,
  operation: null,
}

const input = (overrides: Partial<PrButtonInput> = {}): PrButtonInput => ({
  pullRequest: pr(),
  branch: clean,
  working: false,
  onGitHub: true,
  ...overrides,
})

/** The rule that matched, the label and the button's action. */
const show = (overrides: Partial<PrButtonInput>) => {
  const { kind, label, button } = prButton(input(overrides))
  return [kind, label, button?.action]
}

describe('the git header’s status button, one state each', () => {
  it.each([
    ['merged', { pullRequest: pr({ state: 'merged' }) }, ['merged', 'Merged', 'archive']],
    [
      'in a merge queue',
      { pullRequest: pr({}, { inMergeQueue: true }) },
      ['queued', 'In the merge queue', undefined],
    ],
    ['no PR, with commits', { pullRequest: undefined }, ['create', '', 'createPullRequest']],
    [
      'no PR, uncommitted only',
      { pullRequest: undefined, branch: { ...clean, commitsAhead: 0, uncommitted: 3 } },
      ['create', '', 'createPullRequest'],
    ],
    ['agent working', { working: true }, ['working', 'Working…', undefined]],
    [
      'rebase in progress',
      { branch: { ...clean, operation: 'rebase' } },
      ['operation', 'A rebase is in progress', 'resolveConflicts'],
    ],
    [
      'uncommitted changes',
      { branch: { ...clean, uncommitted: 2 } },
      ['uncommitted', 'Uncommitted changes', 'commitAndPush'],
    ],
    [
      'diverged',
      { branch: { ...clean, ahead: 1, behind: 2 } },
      ['diverged', 'Diverged from the remote branch', undefined],
    ],
    [
      'unpushed commits',
      { branch: { ...clean, ahead: 1 } },
      ['unpushed', '1 commit not pushed', 'commitAndPush'],
    ],
    [
      'conflicts',
      { pullRequest: pr({}, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }) },
      ['conflicts', 'Merge conflicts', 'resolveConflicts'],
    ],
    [
      'changes requested',
      { pullRequest: pr({}, { reviewDecision: 'CHANGES_REQUESTED', mergeState: 'BLOCKED' }) },
      ['changesRequested', 'Changes requested', 'addressReview'],
    ],
    [
      'draft',
      { pullRequest: pr({ draft: true }, { mergeState: 'DRAFT' }) },
      ['draft', 'Draft PR open', 'markReady'],
    ],
    [
      'checks failing',
      {
        pullRequest: pr(
          {},
          {
            checksState: 'failure',
            mergeState: 'UNSTABLE',
            checks: [
              { name: 'unit', state: 'failure', url: null },
              { name: 'lint', state: 'failure', url: null },
              { name: 'build', state: 'success', url: null },
            ],
          },
        ),
      },
      ['checksFailing', '2 checks failing', 'fixChecks'],
    ],
    [
      'checks running',
      {
        pullRequest: pr(
          {},
          {
            checksState: 'pending',
            checks: [
              { name: 'unit', state: 'pending', url: null },
              { name: 'build', state: 'success', url: null },
            ],
          },
        ),
      },
      ['checksPending', 'Checks running (1/2)', undefined],
    ],
    [
      'status not known yet',
      { pullRequest: pr({}, null) },
      ['loading', 'Loading status…', undefined],
    ],
    [
      'mergeability being worked out',
      { pullRequest: pr({}, { mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' }) },
      ['loading', 'Loading status…', undefined],
    ],
    [
      'review required',
      { pullRequest: pr({}, { mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }) },
      ['blocked', 'Review required', 'openOnGitHub'],
    ],
    [
      'blocked otherwise',
      { pullRequest: pr({}, { mergeState: 'BLOCKED' }) },
      ['blocked', 'Blocked from merging', 'openOnGitHub'],
    ],
    ['ready to merge', {}, ['ready', 'Ready to merge', 'merge']],
    [
      'checks running, auto-merge allowed',
      {
        autoMergeAllowed: true,
        pullRequest: pr(
          {},
          { checksState: 'pending', checks: [{ name: 'unit', state: 'pending', url: null }] },
        ),
      },
      ['checksPending', 'Checks running (0/1)', 'autoMerge'],
    ],
    [
      'auto-merge on',
      { pullRequest: pr({}, { checksState: 'pending', autoMerge: true }) },
      ['autoMerge', 'Auto-merge on', 'disableAutoMerge'],
    ],
    [
      'closed, with work to open another for',
      { pullRequest: pr({ state: 'closed' }) },
      ['create', '#7 was closed', 'createPullRequest'],
    ],
    [
      'linked, GitHub not asked yet: no second PR offered',
      { pullRequest: pr({ state: null }, null) },
      ['loading', 'Loading status…', undefined],
    ],
    [
      'linked, signed out of GitHub: says so instead of loading forever',
      { pullRequest: pr({ state: null }, null), gitHub: 'signed_out' },
      ['disconnected', 'Connect GitHub to see its status', 'connectGitHub'],
    ],
    [
      'open, GitHub refused the sign-in: the status shown would be stale',
      { gitHub: 'reconnect_needed' },
      ['disconnected', 'GitHub needs you to sign in again', 'connectGitHub'],
    ],
    [
      'open, GitHub unreachable',
      { gitHub: 'offline' },
      ['disconnected', 'Can’t reach GitHub', undefined],
    ],
    [
      'open, signed out, with unpushed work: the push comes first',
      { gitHub: 'signed_out', branch: { ...clean, ahead: 2 } },
      ['unpushed', '2 commits not pushed', 'commitAndPush'],
    ],
    [
      'merged stays merged, signed out or not',
      { pullRequest: pr({ state: 'merged' }), gitHub: 'signed_out' },
      ['merged', 'Merged', 'archive'],
    ],
    [
      'closed, nothing more',
      { pullRequest: pr({ state: 'closed' }), branch: { ...clean, commitsAhead: 0 } },
      ['closed', '#7 was closed', undefined],
    ],
    [
      'no remote',
      { pullRequest: undefined, branch: { ...clean, hasRemote: false, upstream: null } },
      ['none', '', undefined],
    ],
    ['not on GitHub', { pullRequest: undefined, onGitHub: false }, ['none', '', undefined]],
  ] as [string, Partial<PrButtonInput>, unknown[]][])('%s', (_name, overrides, expected) => {
    expect(show(overrides)).toEqual(expected)
  })

  it('takes the first rule that matches', () => {
    // Merged wins over everything; conflicts over a failing check; working over uncommitted.
    expect(show({ pullRequest: pr({ state: 'merged' }), working: true })[0]).toBe('merged')
    expect(
      show({
        pullRequest: pr({}, { mergeable: 'CONFLICTING', checksState: 'failure' }),
      })[0],
    ).toBe('conflicts')
    expect(show({ working: true, branch: { ...clean, uncommitted: 1 } })[0]).toBe('working')
  })
})
