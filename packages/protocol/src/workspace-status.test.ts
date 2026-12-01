import { describe, expect, it } from 'vitest'
import { derivedStatus } from './workspace-status.ts'

/** The status a workspace has until the user sets one. */
describe('the derived status', () => {
  const of = (pullRequests: (string | null)[], active = true, archived = false) =>
    derivedStatus({ archived, pullRequests, active })

  it('follows the pull requests, then the chats', () => {
    expect(of([], false)).toBe('backlog')
    expect(of([])).toBe('in-progress')
    expect(of(['open'], false)).toBe('in-review')
    expect(of(['merged'])).toBe('done')
    // More work is under review after an earlier merge.
    expect(of(['merged', 'open'])).toBe('in-review')
    // A closed one, or one not yet looked up, says nothing.
    expect(of(['closed', null])).toBe('in-progress')
  })

  it('is done or canceled once archived', () => {
    expect(of(['merged'], true, true)).toBe('done')
    expect(of(['open'], true, true)).toBe('canceled')
    expect(of([], false, true)).toBe('canceled')
  })
})
