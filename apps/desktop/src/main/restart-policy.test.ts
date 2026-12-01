import type { BackendCrash } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { RestartPolicy } from './restart-policy.ts'

const crashAt = (seconds: number): BackendCrash => ({
  at: seconds * 1000,
  exitCode: 1,
  reason: 'exited',
})

describe('RestartPolicy', () => {
  it('restarts three times with growing delays, then gives up on the fourth crash', () => {
    const policy = new RestartPolicy()
    expect(policy.recordCrash(crashAt(0))).toEqual({ action: 'restart', delayMs: 500 })
    expect(policy.recordCrash(crashAt(1))).toEqual({ action: 'restart', delayMs: 1000 })
    expect(policy.recordCrash(crashAt(2))).toEqual({ action: 'restart', delayMs: 2000 })
    expect(policy.recordCrash(crashAt(3))).toEqual({ action: 'give-up' })
    expect(policy.recentCrashes).toHaveLength(4)
  })

  it('forgets crashes older than 60 seconds', () => {
    const policy = new RestartPolicy()
    policy.recordCrash(crashAt(0))
    policy.recordCrash(crashAt(10))
    policy.recordCrash(crashAt(20))
    // The crash at 0 s has left the window, so this is the third recent crash, not the fourth.
    expect(policy.recordCrash(crashAt(60))).toEqual({ action: 'restart', delayMs: 2000 })
    expect(policy.recentCrashes.map((c) => c.at)).toEqual([10_000, 20_000, 60_000])
  })

  it('caps the delay', () => {
    const policy = new RestartPolicy({ maxRestarts: 10, maxDelayMs: 3000 })
    const delays = [0, 1, 2, 3, 4].map((s) => policy.recordCrash(crashAt(s)))
    expect(delays.at(-1)).toEqual({ action: 'restart', delayMs: 3000 })
  })

  it('starts over after a reset', () => {
    const policy = new RestartPolicy()
    for (const s of [0, 1, 2, 3]) policy.recordCrash(crashAt(s))
    policy.reset()
    expect(policy.recordCrash(crashAt(4))).toEqual({ action: 'restart', delayMs: 500 })
  })
})
