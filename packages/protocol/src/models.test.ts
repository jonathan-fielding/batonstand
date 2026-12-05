import { describe, expect, it } from 'vitest'
import { chatChoice, newChatChoice } from './models.ts'
import type { SessionEvent } from './session-events.ts'

const said = (asked: { model?: string; effort?: 'low'; revertedAt?: number }) =>
  ({ type: 'userMessage', ...asked }) as unknown as SessionEvent

const forNew = { model: 'claude-opus-5-5', effort: 'high' as const }

describe('newChatChoice', () => {
  it('takes what the settings name, leaving the rest to Claude Code', () => {
    expect(newChatChoice('claude-sonnet-5-5', 'low')).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'low',
    })
    expect(newChatChoice('', null)).toEqual({})
    expect(newChatChoice(undefined, 'enormous')).toEqual({})
  })
})

describe('chatChoice', () => {
  it('starts a chat with nothing said from the settings, or the model it was made with', () => {
    expect(chatChoice([], null, forNew)).toEqual(forNew)
    expect(chatChoice([], 'claude-haiku-5-5', forNew)).toEqual({
      model: 'claude-haiku-5-5',
      effort: 'high',
    })
  })

  it('carries on with what the latest message to name any asked for', () => {
    const events = [said({ model: 'claude-sonnet-5-5', effort: 'low' }), said({})]
    expect(chatChoice(events, null, forNew)).toEqual({ model: 'claude-sonnet-5-5', effort: 'low' })
  })

  it('leaves a chat that never named any to Claude Code, whatever new chats start with', () => {
    expect(chatChoice([said({})], null, forNew)).toEqual({})
  })

  it('ignores what a rewind removed', () => {
    const events = [said({ model: 'claude-haiku-5-5', revertedAt: 1 })]
    expect(chatChoice(events, null, forNew)).toEqual(forNew)
  })
})
