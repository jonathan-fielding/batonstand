import { describe, expect, it, vi } from 'vitest'
import { createKeepAwake } from './keep-awake.ts'

describe('keeping the Mac awake', () => {
  it('holds one blocker while on, and lets it go once', () => {
    const blocker = { start: vi.fn(() => 0), stop: vi.fn() }
    const awake = createKeepAwake(blocker, () => {})
    awake.set(false)
    expect(blocker.start).not.toHaveBeenCalled()
    awake.set(true)
    awake.set(true)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    awake.set(false)
    awake.set(false)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0)
  })
})
