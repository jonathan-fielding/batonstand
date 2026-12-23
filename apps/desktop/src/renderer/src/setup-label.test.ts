import { describe, expect, it } from 'vitest'
import { setupLabel } from './setup-label.ts'

const w = (state: 'ready' | 'setting_up' | 'initializing', setupWaiting = false) => ({
  state,
  setupWaiting,
})

describe('the setup label of a change', () => {
  it('counts those still setting up, and says when all are waiting', () => {
    expect(setupLabel([w('ready'), w('ready')])).toBeNull()
    expect(setupLabel([w('setting_up'), w('setting_up'), w('ready')])).toBe('Setting up 2 of 3')
    expect(setupLabel([w('setting_up', true), w('initializing', true)])).toBe('Waiting to set up')
    expect(setupLabel([w('setting_up', true), w('setting_up')])).toBe('Setting up 2 of 2')
  })
})
