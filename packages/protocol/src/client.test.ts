import { describe, expect, it, vi } from 'vitest'
import { type ClientEndpoint, createClient } from './client.ts'
import type { ClientMessage, ServerMessage } from './wire.ts'

function fakeEndpoint() {
  const sent: ClientMessage[] = []
  let deliver: (message: unknown) => void = () => {}
  const endpoint: ClientEndpoint = {
    send: (message) => sent.push(message),
    onMessage: (handler) => {
      deliver = handler
    },
  }
  return { endpoint, sent, receive: (message: ServerMessage | unknown) => deliver(message) }
}

describe('invoke', () => {
  it('sends a validated request and resolves with the parsed output', async () => {
    const { endpoint, sent, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const reply = client.invoke('ping', { message: 'hi' })
    expect(sent).toEqual([{ kind: 'request', id: 0, command: 'ping', input: { message: 'hi' } }])
    receive({
      kind: 'response',
      id: 0,
      result: { ok: true, value: { message: 'hi', receivedAt: 1 } },
    })
    await expect(reply).resolves.toEqual({ ok: true, value: { message: 'hi', receivedAt: 1 } })
  })

  it('rejects bad input without sending anything', async () => {
    const { endpoint, sent } = fakeEndpoint()
    const client = createClient(endpoint)
    // @ts-expect-error message must be a string
    const result = await client.invoke('ping', { message: 42 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(sent).toEqual([])
  })

  it('turns a reply that fails the output schema into invalid_output', async () => {
    const { endpoint, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const reply = client.invoke('ping', { message: 'hi' })
    receive({ kind: 'response', id: 0, result: { ok: true, value: { message: 7 } } })
    await expect(reply).resolves.toMatchObject({ ok: false, error: { code: 'invalid_output' } })
  })

  it('passes backend errors through', async () => {
    const { endpoint, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const reply = client.invoke('ping', { message: 'hi' })
    const error = { code: 'backend_unavailable', message: 'gone' } as const
    receive({ kind: 'response', id: 0, result: { ok: false, error } })
    await expect(reply).resolves.toEqual({ ok: false, error })
  })

  it('drops malformed envelopes and reports them', () => {
    const { endpoint, receive } = fakeEndpoint()
    const onInvalidMessage = vi.fn()
    createClient(endpoint, { onInvalidMessage })
    receive({ kind: 'response', id: -1 })
    expect(onInvalidMessage).toHaveBeenCalledOnce()
  })
})

describe('subscribe', () => {
  it('applies input defaults and delivers items in index order before ending', () => {
    const { endpoint, sent, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const items: number[] = []
    const onEnd = vi.fn()
    client.subscribe('count', { from: 1, to: 3 }, { onItem: ({ n }) => items.push(n), onEnd })
    expect(sent).toEqual([
      { kind: 'subscribe', channel: 0, stream: 'count', input: { from: 1, to: 3, intervalMs: 0 } },
    ])

    // Out of order, with the end marker arriving before the last item.
    receive({ kind: 'stream-item', channel: 0, index: 1, item: { n: 2 } })
    expect(items).toEqual([])
    receive({ kind: 'stream-item', channel: 0, index: 0, item: { n: 1 } })
    receive({ kind: 'stream-end', channel: 0, index: 3 })
    expect(onEnd).not.toHaveBeenCalled()
    receive({ kind: 'stream-item', channel: 0, index: 2, item: { n: 3 } })

    expect(items).toEqual([1, 2, 3])
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('reports invalid input through onEnd without subscribing', async () => {
    const { endpoint, sent } = fakeEndpoint()
    const client = createClient(endpoint)
    const onEnd = vi.fn()
    client.subscribe('count', { from: 5, to: 1 }, { onItem: () => {}, onEnd })
    await Promise.resolve()
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_input' }))
    expect(sent).toEqual([])
  })

  it('sends unsubscribe and ignores later items', () => {
    const { endpoint, sent, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const onItem = vi.fn()
    const onEnd = vi.fn()
    const unsubscribe = client.subscribe('count', { from: 0, to: 9 }, { onItem, onEnd })
    unsubscribe()
    receive({ kind: 'stream-item', channel: 0, index: 0, item: { n: 0 } })
    expect(sent.at(-1)).toEqual({ kind: 'unsubscribe', channel: 0 })
    expect(onItem).not.toHaveBeenCalled()
    expect(onEnd).not.toHaveBeenCalled()
  })

  it('ends with invalid_output and unsubscribes when an item fails its schema', () => {
    const { endpoint, sent, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const onEnd = vi.fn()
    client.subscribe('count', { from: 0, to: 9 }, { onItem: () => {}, onEnd })
    receive({ kind: 'stream-item', channel: 0, index: 0, item: { n: 'zero' } })
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid_output' }))
    expect(sent.at(-1)).toEqual({ kind: 'unsubscribe', channel: 0 })
  })

  it('passes a stream error to onEnd after the items before it', () => {
    const { endpoint, receive } = fakeEndpoint()
    const client = createClient(endpoint)
    const items: number[] = []
    const onEnd = vi.fn()
    client.subscribe('count', { from: 0, to: 9 }, { onItem: ({ n }) => items.push(n), onEnd })
    receive({ kind: 'stream-item', channel: 0, index: 0, item: { n: 0 } })
    const error = { code: 'internal', message: 'boom' } as const
    receive({ kind: 'stream-end', channel: 0, index: 1, error })
    expect(items).toEqual([0])
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(error)
  })
})
