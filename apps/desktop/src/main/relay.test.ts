import type { ClientMessage, ServerMessage } from '@batonstand/protocol'
import { describe, expect, it, vi } from 'vitest'
import { Relay, type RendererLink } from './relay.ts'

function setup({ running = true } = {}) {
  const toBackend: ClientMessage[] = []
  const backend = {
    running,
    send: (m: ClientMessage) => (backend.running ? toBackend.push(m) > 0 : false),
  }
  const onInvalid = vi.fn()
  const relay = new Relay(backend, onInvalid)
  const renderer = (id: number) => {
    const received: ServerMessage[] = []
    const link: RendererLink = { id, send: (m) => received.push(m) }
    return { link, received }
  }
  return { relay, backend, toBackend, renderer, onInvalid }
}

describe('Relay', () => {
  it('gives each window backend-wide ids and routes replies back', () => {
    const { relay, toBackend, renderer } = setup()
    const a = renderer(1)
    const b = renderer(2)
    relay.fromRenderer(a.link, { kind: 'request', id: 0, command: 'ping', input: { message: 'a' } })
    relay.fromRenderer(b.link, { kind: 'request', id: 0, command: 'ping', input: { message: 'b' } })
    expect(toBackend.map((m) => (m.kind === 'request' ? m.id : -1))).toEqual([0, 1])

    relay.fromBackend({ kind: 'response', id: 1, result: { ok: true, value: 'for b' } })
    relay.fromBackend({ kind: 'response', id: 0, result: { ok: true, value: 'for a' } })
    expect(a.received).toEqual([{ kind: 'response', id: 0, result: { ok: true, value: 'for a' } }])
    expect(b.received).toEqual([{ kind: 'response', id: 0, result: { ok: true, value: 'for b' } }])
  })

  it('routes stream items and the end marker, then forgets the channel', () => {
    const { relay, toBackend, renderer } = setup()
    const a = renderer(1)
    const b = renderer(2)
    relay.fromRenderer(a.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    relay.fromRenderer(b.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    expect(toBackend.map((m) => (m.kind === 'subscribe' ? m.channel : -1))).toEqual([0, 1])

    relay.fromBackend({ kind: 'stream-item', channel: 1, index: 0, item: 'b0' })
    relay.fromBackend({ kind: 'stream-end', channel: 1, index: 1 })
    relay.fromBackend({ kind: 'stream-item', channel: 1, index: 1, item: 'late' })
    expect(b.received).toEqual([
      { kind: 'stream-item', channel: 0, index: 0, item: 'b0' },
      { kind: 'stream-end', channel: 0, index: 1 },
    ])
    expect(a.received).toEqual([])
  })

  it('maps unsubscribe to the backend channel', () => {
    const { relay, toBackend, renderer } = setup()
    const a = renderer(1)
    const b = renderer(2)
    relay.fromRenderer(a.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    relay.fromRenderer(b.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    relay.fromRenderer(b.link, { kind: 'unsubscribe', channel: 0 })
    expect(toBackend.at(-1)).toEqual({ kind: 'unsubscribe', channel: 1 })
  })

  it('answers at once when the backend is not running', () => {
    const { relay, renderer } = setup({ running: false })
    const a = renderer(1)
    relay.fromRenderer(a.link, { kind: 'request', id: 5, command: 'ping', input: {} })
    relay.fromRenderer(a.link, { kind: 'subscribe', channel: 3, stream: 'count', input: {} })
    expect(a.received).toEqual([
      {
        kind: 'response',
        id: 5,
        result: { ok: false, error: expect.objectContaining({ code: 'backend_unavailable' }) },
      },
      {
        kind: 'stream-end',
        channel: 3,
        index: 0,
        error: expect.objectContaining({ code: 'backend_unavailable' }),
      },
    ])
  })

  it('fails pending requests and open streams when the backend goes down', () => {
    const { relay, renderer } = setup()
    const a = renderer(1)
    relay.fromRenderer(a.link, { kind: 'request', id: 0, command: 'ping', input: {} })
    relay.fromRenderer(a.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    relay.fromBackend({ kind: 'stream-item', channel: 0, index: 0, item: 'x' })
    relay.fromBackend({ kind: 'stream-item', channel: 0, index: 1, item: 'y' })
    relay.backendDown()
    expect(a.received.slice(2)).toEqual([
      {
        kind: 'response',
        id: 0,
        result: { ok: false, error: expect.objectContaining({ code: 'backend_unavailable' }) },
      },
      // index 2: the client has items 0 and 1, so it ends after them instead of waiting.
      {
        kind: 'stream-end',
        channel: 0,
        index: 2,
        error: expect.objectContaining({ code: 'backend_unavailable' }),
      },
    ])
    // A restarted backend reusing ids doesn't reach the old routes.
    relay.fromBackend({ kind: 'response', id: 0, result: { ok: true, value: 'stale' } })
    expect(a.received).toHaveLength(4)
  })

  it('unsubscribes a closed window from its streams and drops its requests', () => {
    const { relay, toBackend, renderer } = setup()
    const a = renderer(1)
    relay.fromRenderer(a.link, { kind: 'request', id: 0, command: 'ping', input: {} })
    relay.fromRenderer(a.link, { kind: 'subscribe', channel: 0, stream: 'count', input: {} })
    relay.rendererGone(1)
    expect(toBackend.at(-1)).toEqual({ kind: 'unsubscribe', channel: 0 })
    relay.fromBackend({ kind: 'response', id: 0, result: { ok: true, value: 'late' } })
    expect(a.received).toEqual([])
  })

  it('drops invalid messages from either side', () => {
    const { relay, toBackend, renderer, onInvalid } = setup()
    const a = renderer(1)
    relay.fromRenderer(a.link, { kind: 'request', id: 'zero' })
    relay.fromBackend({ kind: 'response' })
    expect(toBackend).toEqual([])
    expect(onInvalid).toHaveBeenCalledTimes(2)
  })
})
