import type { StoredSessionEvent } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { chatTranscript, lastReply } from './transcript.ts'

const reply = (index: number, content: Record<string, string>[]): StoredSessionEvent => ({
  type: 'agent',
  eventId: `e${index}`,
  sessionIndex: index,
  receivedAt: 0,
  revertedAt: null,
  rawPayload: { type: 'assistant', message: { content } },
})

describe('lastReply', () => {
  it('is the text of the last message that had any, not what came before the tools', () => {
    const events = [
      reply(0, [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', name: 'Read' },
      ]),
      reply(1, [{ type: 'text', text: 'The handoff.' }]),
      reply(2, [{ type: 'tool_use', name: 'Read' }]),
    ]
    expect(lastReply(events)).toBe('The handoff.')
  })

  it('is empty when the agent said nothing', () => {
    expect(lastReply([reply(0, [{ type: 'tool_use', name: 'Read' }])])).toBe('')
  })
})

describe('chatTranscript', () => {
  it('names the agent it was given', () => {
    const text = chatTranscript(
      'A chat',
      [reply(0, [{ type: 'text', text: 'Hi' }])],
      'GitHub Copilot',
    )
    expect(text).toContain('## GitHub Copilot')
  })
})
