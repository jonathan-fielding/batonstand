import { mergeOrder } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { type MergeMember, mergeWarning, nextToMerge, readiness } from './merge-order.ts'

const pull = (
  state: 'open' | 'merged',
  checks: 'success' | 'failure' | 'pending' | null = 'success',
  review: string | null = null,
) =>
  ({
    state,
    status: {
      nodeId: 'x',
      mergeable: 'MERGEABLE',
      mergeState: 'CLEAN',
      reviewDecision: review,
      headSha: 'a',
      checksState: checks,
      checks: [],
      unresolvedThreads: 0,
    },
  }) as unknown as MergeMember['pull']
const member = (id: string, dependsOn: string | null, p: MergeMember['pull']): MergeMember => ({
  id,
  repo: id,
  dependsOn,
  pull: p,
})

describe('merge order', () => {
  it('puts each after the one it is released after', () => {
    const list = [member('web', 'api', pull('open')), member('api', null, pull('open'))]
    expect(mergeOrder(list).map((m) => m.id)).toEqual(['api', 'web'])
    // A loop is cut rather than hanging.
    const loop = [member('a', 'b', undefined), member('b', 'a', undefined)]
    expect(mergeOrder(loop)).toHaveLength(2)
  })

  it('reads how ready each pull request is', () => {
    expect(readiness(undefined)).toBe('noPullRequest')
    expect(readiness(pull('merged'))).toBe('merged')
    expect(readiness(pull('open', 'failure'))).toBe('checksFailing')
    expect(readiness(pull('open', 'pending'))).toBe('checksPending')
    expect(readiness(pull('open', 'success', 'REVIEW_REQUIRED'))).toBe('needsReview')
    expect(readiness(pull('open'))).toBe('ready')
  })

  it('suggests the first ready one whose predecessor is merged', () => {
    const waiting = [
      member('web', 'api', pull('open')),
      member('api', null, pull('open', 'pending')),
    ]
    expect(nextToMerge(waiting)).toBeUndefined()
    const ready = [member('web', 'api', pull('open')), member('api', null, pull('open'))]
    expect(nextToMerge(ready)?.id).toBe('api')
    const after = [member('web', 'api', pull('open')), member('api', null, pull('merged'))]
    expect(nextToMerge(after)?.id).toBe('web')
  })

  it('warns out of order or when a part cannot work alone, and says the safer order', () => {
    const list = [member('web', 'api', pull('open')), member('api', null, pull('open'))]
    expect(mergeWarning(list[1] as MergeMember, list, [])).toBeNull()
    expect(mergeWarning(list[0] as MergeMember, list, [])).toContain(
      'Merge api first'.replace('Merge', 'merge'),
    )
    const notice = [
      { workspaceId: 'web', releaseFirstWorkspaceId: 'api', reason: 'needs the endpoint' },
    ]
    expect(mergeWarning(list[0] as MergeMember, list, notice)).toContain('maintenance window')
    // A breaking notice doesn't hide the order the user chose: api is meant to go first.
    const noted = [{ workspaceId: 'web', releaseFirstWorkspaceId: null, reason: 'new field' }]
    expect(mergeWarning(list[0] as MergeMember, list, noted)).toContain(
      'Merge api first'.replace('Merge', 'merge'),
    )
    const alone = [member('web', null, pull('open')), member('api', null, pull('open'))]
    expect(mergeWarning(alone[0] as MergeMember, alone, noted)).toContain('can’t work alone')
    const merged = [member('web', 'api', pull('open')), member('api', null, pull('merged'))]
    expect(mergeWarning(merged[0] as MergeMember, merged, [])).toBeNull()
  })
})
