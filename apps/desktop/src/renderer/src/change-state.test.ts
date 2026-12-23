import type { Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { memberState, readyCount } from './change-state.ts'

const w = (over: Partial<Workspace>): Workspace =>
  ({
    id: 'a',
    dependsOn: null,
    activity: 'idle',
    lastActivityAt: null,
    pullRequestNumbers: [],
    ...over,
  }) as Workspace

describe('memberState', () => {
  it('follows the agent while it works or waits', () => {
    expect(memberState(w({ activity: 'working' }), [])).toBe('working')
    expect(memberState(w({ activity: 'waiting' }), [])).toBe('waiting')
  })
  it('is not started until its agent has done something', () => {
    expect(memberState(w({}), [])).toBe('idle')
    expect(memberState(w({ lastActivityAt: 5 }), [])).toBe('ready')
  })
  it('is ready with a pull request', () => {
    expect(memberState(w({ pullRequestNumbers: [3] }), [])).toBe('ready')
  })
  it('is blocked while what it is released after is not ready', () => {
    const first = w({ id: 'first', activity: 'working' })
    const second = w({ id: 'second', dependsOn: 'first', lastActivityAt: 5 })
    expect(memberState(second, [first, second])).toBe('blocked')
    expect(memberState(second, [{ ...first, activity: 'idle', lastActivityAt: 9 }, second])).toBe(
      'ready',
    )
  })
  it('counts the ready ones', () => {
    expect(readyCount([w({ id: 'x', lastActivityAt: 1 }), w({ id: 'y' })])).toBe(1)
  })
})
