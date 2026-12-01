import { describe, expect, it } from 'vitest'
import { awaitsExtensionPlan, pendingMessages, queuePosition } from './queue.ts'
import type { SessionEvent } from './session-events.ts'

let n = 0
const msg = (id: string, state: 'queued' | 'sent' | 'cancelled', extra = {}): SessionEvent => ({
  type: 'userMessage',
  eventId: `e${++n}`,
  id,
  message: `text of ${id}`,
  state,
  ...extra,
})

describe('the queue', () => {
  it('holds queued messages in arrival order until sent or cancelled', () => {
    const events = [msg('a', 'queued'), msg('b', 'queued'), msg('c', 'queued')]
    expect(pendingMessages(events).map((m) => m.id)).toEqual(['a', 'b', 'c'])
    events.push(msg('a', 'sent'), msg('c', 'cancelled'))
    expect(pendingMessages(events).map((m) => m.id)).toEqual(['b'])
  })

  it('leaves out what a rewind reverted', () => {
    const events = [msg('a', 'queued'), { ...msg('b', 'queued'), revertedAt: 1 }]
    expect(pendingMessages(events).map((m) => m.id)).toEqual(['a'])
  })

  it('takes the latest edit, and a move’s position', () => {
    const events = [msg('a', 'queued'), msg('b', 'queued')]
    events.push({ ...msg('a', 'queued'), message: 'edited' } as SessionEvent)
    expect(pendingMessages(events)[0]).toMatchObject({ id: 'a', message: 'edited' })
    const queue = pendingMessages(events)
    events.push(msg('b', 'queued', { position: queuePosition(queue, 'b', 'a') }))
    expect(pendingMessages(events).map((m) => m.id)).toEqual(['b', 'a'])
  })

  it('places a moved message before another, or last', () => {
    const queue = [
      { id: 'a', message: '', position: 1 },
      { id: 'b', message: '', position: 2 },
      { id: 'c', message: '', position: 3 },
    ]
    expect(queuePosition(queue, 'c', 'a')).toBe(0)
    expect(queuePosition(queue, 'c', 'b')).toBe(1.5)
    expect(queuePosition(queue, 'a', undefined)).toBe(4)
  })
})

describe('a chat waiting on an extension’s plan', () => {
  const message = (id: string, state: 'sent' | 'queued' | 'cancelled', more = {}) =>
    ({ type: 'userMessage', eventId: id + state, id, message: id, state, ...more }) as SessionEvent
  const theirs = { senderExtension: 'tracker', planMode: true }

  it('is one whose latest message is an extension’s, to be planned', () => {
    expect(awaitsExtensionPlan([])).toBe(false)
    expect(awaitsExtensionPlan([message('a', 'sent', theirs)])).toBe(true)
    expect(awaitsExtensionPlan([message('a', 'queued', theirs)])).toBe(true)
    expect(awaitsExtensionPlan([message('a', 'sent', theirs), message('b', 'sent')])).toBe(false)
    expect(awaitsExtensionPlan([message('a', 'sent', { planMode: true })])).toBe(false)
    expect(awaitsExtensionPlan([message('a', 'sent', { senderExtension: 'tracker' })])).toBe(false)
    // A cancelled one counts for nothing.
    expect(
      awaitsExtensionPlan([
        message('a', 'sent'),
        message('b', 'queued', theirs),
        message('b', 'cancelled', theirs),
      ]),
    ).toBe(false)
  })
})
