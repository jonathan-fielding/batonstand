import { describe, expect, it } from 'vitest'
import { isPersistedAgentPayload, SessionEvent, type StoredSessionEvent } from './session-events.ts'
import { deriveTurns, runningTurn } from './turns.ts'

let index = 0
const stored = (event: Record<string, unknown>): StoredSessionEvent =>
  ({
    eventId: `e${index}`,
    sessionIndex: index++,
    receivedAt: 0,
    revertedAt: null,
    ...event,
  }) as StoredSessionEvent
const sent = (turnId: string, id = `m-${turnId}`) =>
  stored({ type: 'userMessage', id, message: 'hi', state: 'sent', turnId })
const agent = (rawPayload: unknown, turnId?: string) =>
  stored({ type: 'agent', rawPayload, turnId })
const result = (turnId: string | undefined, extra: object = {}) =>
  agent({ type: 'result', ...extra }, turnId)

describe('deriveTurns', () => {
  it('starts a turn at a sent message and ends it at that turn’s result', () => {
    index = 0
    const events = [
      sent('t1'),
      agent({ type: 'assistant', message: { content: [] } }, 't1'),
      result('t1'),
      sent('t2'),
      result('t2', { is_error: true }),
    ]
    expect(deriveTurns(events)).toEqual([
      { turnId: 't1', userMessageId: 'm-t1', startIndex: 0, endIndex: 2, outcome: 'completed' },
      { turnId: 't2', userMessageId: 'm-t2', startIndex: 3, endIndex: 4, outcome: 'failed' },
    ])
  })

  it('starts a turn Claude began by itself at its mark: it has no message of the user’s', () => {
    index = 0
    const events = [
      sent('t1'),
      result('t1'),
      agent({ type: 'system', subtype: 'task_notification' }),
      agent({ type: 'system', subtype: 'batonstand_turn_started' }, 'own'),
      agent({ type: 'assistant', message: { content: [] } }, 'own'),
      // A steer joins it like any other turn.
      stored({
        type: 'userMessage',
        id: 's',
        message: 'hi',
        state: 'sent',
        turnId: 'own',
        steered: true,
      }),
      result('own'),
    ]
    expect(deriveTurns(events)).toEqual([
      { turnId: 't1', userMessageId: 'm-t1', startIndex: 0, endIndex: 1, outcome: 'completed' },
      { turnId: 'own', startIndex: 3, endIndex: 6, outcome: 'completed' },
    ])
  })

  it('keeps a turn running until its own result, ignoring stray and sub-agent results', () => {
    index = 0
    const events = [
      stored({ type: 'userMessage', id: 'queued', message: 'later', state: 'queued' }),
      sent('t1'),
      result(undefined), // no turn
      result('other'), // a turn that wasn't started
      result('t1', { parent_tool_use_id: 'tool-1' }), // a sub-agent finishing
      stored({ type: 'checkpointCreated', turnId: 't1', checkpointType: 'start' }),
    ]
    const turns = deriveTurns(events)
    expect(turns).toEqual([
      { turnId: 't1', userMessageId: 'm-t1', startIndex: 1, endIndex: null, outcome: 'running' },
    ])
    expect(runningTurn(turns)?.turnId).toBe('t1')
  })

  it('counts only the first result of a turn and the first start of a turn id', () => {
    index = 0
    const turns = deriveTurns([
      sent('t1'),
      result('t1'),
      result('t1', { is_error: true }),
      sent('t1'),
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ endIndex: 1, outcome: 'completed' })
    expect(runningTurn(turns)).toBeUndefined()
  })
})

describe('isPersistedAgentPayload', () => {
  it('drops streaming deltas, thinking token counts and task progress', () => {
    expect(
      isPersistedAgentPayload({ type: 'stream_event', event: { type: 'content_block_delta' } }),
    ).toBe(false)
    expect(isPersistedAgentPayload({ type: 'system', subtype: 'thinking_tokens' })).toBe(false)
    expect(isPersistedAgentPayload({ type: 'system', subtype: 'task_progress' })).toBe(false)
  })

  it('keeps everything else', () => {
    expect(
      isPersistedAgentPayload({ type: 'stream_event', event: { type: 'message_start' } }),
    ).toBe(true)
    expect(isPersistedAgentPayload({ type: 'system', subtype: 'init' })).toBe(true)
    expect(isPersistedAgentPayload({ type: 'assistant' })).toBe(true)
    expect(isPersistedAgentPayload('raw text')).toBe(true)
  })
})

describe('SessionEvent', () => {
  it('accepts the three types and nothing else', () => {
    expect(
      SessionEvent.safeParse({ type: 'agent', eventId: 'a', rawPayload: { type: 'result' } })
        .success,
    ).toBe(true)
    expect(
      SessionEvent.safeParse({
        type: 'checkpointCreated',
        eventId: 'c',
        turnId: 't',
        checkpointType: 'end',
      }).success,
    ).toBe(true)
    expect(SessionEvent.safeParse({ type: 'toolCall', eventId: 'x' }).success).toBe(false)
    expect(
      SessionEvent.safeParse({
        type: 'userMessage',
        eventId: 'u',
        id: 'm',
        message: 'x',
        state: 'maybe',
      }).success,
    ).toBe(false)
  })
})
