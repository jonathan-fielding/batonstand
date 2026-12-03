import { describe, expect, it } from 'vitest'
import { announcement } from './announcement.ts'

describe('announcement', () => {
  it('says when Claude starts, waits, fails and finishes', () => {
    expect(announcement('idle', 'running')).toBe('Claude is working.')
    expect(announcement('running', 'waiting_for_user')).toBe('Claude is waiting for you.')
    expect(announcement('running', 'error')).toBe('Claude ran into an error.')
    expect(announcement('running', 'idle')).toBe('Claude has finished.')
  })

  it('says nothing when work carries on after an answer, or an error is cleared', () => {
    expect(announcement('waiting_for_user', 'running')).toBe('')
    expect(announcement('error', 'idle')).toBe('')
  })
})
