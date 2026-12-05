import { FILE_REVERTED_SUBTYPE, type StoredSessionEvent } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { revertedSinceLastMessage, rewoundResume } from './rewind.ts'

let index = 0
const stored = (event: Record<string, unknown>, reverted = false) =>
  ({
    eventId: `e${index}`,
    sessionIndex: index++,
    receivedAt: 0,
    revertedAt: reverted ? 1 : null,
    ...event,
  }) as StoredSessionEvent
const sent = (reverted = false) =>
  stored({ type: 'userMessage', id: `m${index}`, message: 'm', state: 'sent' }, reverted)
const agent = (type: string, uuid: string, reverted = false, extra = {}) =>
  stored({ type: 'agent', rawPayload: { type, uuid, session_id: 'harness', ...extra } }, reverted)

describe('rewoundResume', () => {
  it('is nothing without a rewind', () => {
    expect(rewoundResume([sent(), agent('assistant', 'a1')])).toBeUndefined()
  })

  it('carries on from the last message kept', () => {
    const events = [
      sent(),
      agent('assistant', 'a1'),
      agent('user', 'tool-result-1'),
      // Not part of the main conversation.
      agent('assistant', 'sub', false, { parent_tool_use_id: 'toolu' }),
      agent('assistant', 'failed', false, { error: 'overloaded' }),
      agent('result', 'r1'),
      sent(true),
      agent('assistant', 'a2', true),
    ]
    expect(rewoundResume(events)).toEqual({ sessionId: 'harness', at: 'tool-result-1' })
  })

  it('starts a new conversation when nothing is kept', () => {
    expect(rewoundResume([sent(true), agent('assistant', 'a1', true)])).toEqual({})
  })

  it('carries nothing on from before a /clear', () => {
    const clear = () =>
      stored({ type: 'userMessage', id: `m${index}`, message: '/clear', state: 'sent' })
    expect(rewoundResume([sent(), agent('assistant', 'a1'), clear(), sent(true)])).toEqual({})
    const events = [sent(), agent('assistant', 'a1'), clear(), sent(), agent('assistant', 'a2')]
    expect(rewoundResume([...events, sent(true)])).toEqual({ sessionId: 'harness', at: 'a2' })
  })

  it('keeps asking until the agent has answered from there', () => {
    const events = [sent(), agent('assistant', 'a1'), sent(true), agent('assistant', 'a2', true)]
    // The next message failed before any answer.
    events.push(sent(), agent('result', 'r', false, { is_error: true }))
    expect(rewoundResume(events)).toEqual({ sessionId: 'harness', at: 'a1' })
    events.push(sent(), agent('assistant', 'a3'))
    expect(rewoundResume(events)).toBeUndefined()
  })

  it('goes further back after a second rewind', () => {
    const events = [
      sent(),
      agent('assistant', 'a1'),
      sent(true),
      agent('assistant', 'a2', true),
      sent(true),
      agent('assistant', 'a3', true),
    ]
    expect(rewoundResume(events)).toEqual({ sessionId: 'harness', at: 'a1' })
  })

  it('starts afresh if the harness no longer has the message', () => {
    const events = [sent(), agent('assistant', 'a1'), sent(true), sent()]
    events.push(
      agent('result', 'r', false, {
        is_error: true,
        errors: ['No message found with message.uuid of: a1'],
      }),
    )
    expect(rewoundResume(events)).toEqual({})
  })
})

describe('revertedSinceLastMessage', () => {
  const undo = (path: string, reverted = false) =>
    stored(
      {
        type: 'agent',
        rawPayload: { type: 'system', subtype: FILE_REVERTED_SUBTYPE, path, reverted_turn_id: 't' },
      },
      reverted,
    )

  it('lists each file undone since the last message sent, once', () => {
    const events = [sent(), undo('old.txt'), sent(), undo('a.txt'), undo('b.txt'), undo('a.txt')]
    events.push(
      stored({ type: 'userMessage', id: 'q', message: 'q', state: 'queued' }),
      undo('rewound.txt', true),
    )
    expect(revertedSinceLastMessage(events)).toEqual(['a.txt', 'b.txt'])
    expect(revertedSinceLastMessage([...events, sent()])).toEqual([])
  })
})
