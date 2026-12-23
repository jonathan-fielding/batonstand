import { describe, expect, it } from 'vitest'
import { type AttentionInput, changeAttention, changeStatus } from './change-status.ts'

describe('a change’s status', () => {
  it('follows its workspaces', () => {
    expect(changeStatus([])).toBe('backlog')
    expect(changeStatus(['backlog', 'backlog'])).toBe('backlog')
    expect(changeStatus(['backlog', 'in-progress'])).toBe('in-progress')
    expect(changeStatus(['in-review', 'in-progress'])).toBe('in-progress')
    expect(changeStatus(['in-review', 'done'])).toBe('in-review')
    expect(changeStatus(['done', 'done'])).toBe('done')
    // One dropped along the way doesn't hold the rest back.
    expect(changeStatus(['done', 'canceled'])).toBe('done')
    expect(changeStatus(['canceled', 'canceled'])).toBe('canceled')
  })
})

describe('what in a change needs the user', () => {
  const pr = (over: Partial<AttentionInput['pullRequests'][number]> = {}) => ({
    checksState: 'success' as const,
    reviewDecision: 'APPROVED',
    mergeable: 'MERGEABLE',
    ...over,
  })
  const quiet = (id: string, pullRequests = [pr()]): AttentionInput => ({
    id,
    activity: 'idle',
    pullRequests,
  })

  it('names each workspace that needs the user, and why', () => {
    expect(
      changeAttention('c', [
        { ...quiet('api'), activity: 'waiting' },
        { ...quiet('web', [pr({ checksState: 'failure', mergeable: 'CONFLICTING' })]) },
        { ...quiet('docs', [pr({ reviewDecision: 'CHANGES_REQUESTED' })]), activity: 'error' },
      ]),
    ).toEqual([
      { changeId: 'c', workspaceId: 'api', reason: 'waiting' },
      { changeId: 'c', workspaceId: 'web', reason: 'checksFailing' },
      { changeId: 'c', workspaceId: 'web', reason: 'conflicts' },
      { changeId: 'c', workspaceId: 'docs', reason: 'failed' },
      { changeId: 'c', workspaceId: 'docs', reason: 'changesRequested' },
    ])
  })

  it('is still ready once one part has merged, if what is left is ready', () => {
    const merged: AttentionInput = { ...quiet('api', []), merged: true }
    expect(changeAttention('c', [merged, quiet('web')])).toEqual([
      { changeId: 'c', workspaceId: null, reason: 'readyToMerge' },
    ])
    // Not while what is left isn't, nor when there is nothing left to merge.
    expect(changeAttention('c', [merged, quiet('web', [pr({ checksState: 'pending' })])])).toEqual(
      [],
    )
    expect(changeAttention('c', [merged, { ...merged, id: 'web' }])).toEqual([])
  })

  it('names a workspace that couldn’t be set up', () => {
    expect(
      changeAttention('c', [{ ...quiet('api', []), setupFailed: true }, quiet('web')]),
    ).toEqual([{ changeId: 'c', workspaceId: 'api', reason: 'setupFailed' }])
  })

  it('is ready to merge once every pull request is open, passing and approved', () => {
    expect(changeAttention('c', [quiet('api'), quiet('web')])).toEqual([
      { changeId: 'c', workspaceId: null, reason: 'readyToMerge' },
    ])
    expect(changeAttention('c', [quiet('api'), quiet('web', [])])).toEqual([])
    expect(
      changeAttention('c', [quiet('api'), quiet('web', [pr({ checksState: 'pending' })])]),
    ).toEqual([])
    expect(
      changeAttention('c', [quiet('api', [pr({ reviewDecision: 'REVIEW_REQUIRED' })])]),
    ).toEqual([])
  })
})
