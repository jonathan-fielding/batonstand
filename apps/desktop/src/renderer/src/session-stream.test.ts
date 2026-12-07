import type { StoredSessionEvent } from '@batonstand/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KEPT_FEEDS, useSessionFeeds, useSessionStream } from './session-stream.ts'

// There's no renderer here: the effect runs at once, and the test keeps its cleanup.
const effect = vi.hoisted(() => ({ cleanup: undefined as (() => void) | undefined }))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (run: () => () => void) => {
    effect.cleanup = run()
  },
}))

const { view, evict, update } = useSessionFeeds.getState()
const held = () => Object.keys(useSessionFeeds.getState().feeds)
const chats = Array.from({ length: KEPT_FEEDS }, (_, i) => `chat-${i}`)

describe('session feeds', () => {
  beforeEach(() => {
    useSessionFeeds.setState({ feeds: {} })
    for (const chat of chats) view(chat)
  })

  it('drops the chat viewed longest ago', () => {
    view('another')
    expect(held()).toEqual([...chats.slice(1), 'another'])
  })

  it('keeps a chat viewed again, with what it holds', () => {
    update('chat-0', () => ({ status: 'running' }))
    view('chat-0')
    view('another')
    expect(held()).toEqual([...chats.slice(2), 'chat-0', 'another'])
    expect(useSessionFeeds.getState().feeds['chat-0']?.status).toBe('running')
  })

  it('drops a chat when told to', () => {
    evict('chat-2')
    expect(held()).toEqual(chats.filter((chat) => chat !== 'chat-2'))
  })
})

interface Subscription {
  input: { sessionId: string; afterIndex: number }
  onItem(item: unknown): void
  onEnd(error?: { code: string }): void
  unsubscribe: ReturnType<typeof vi.fn>
}

describe('session stream', () => {
  let subscriptions: Subscription[]
  let backend: string

  const stored = (sessionIndex: number) => ({ sessionIndex }) as StoredSessionEvent
  const event = (index: number) => ({ kind: 'event', event: stored(index) })
  const events = (...indexes: number[]) => ({ kind: 'events', events: indexes.map(stored) })
  const feed = () => useSessionFeeds.getState().feeds.chat
  const indexes = () => feed()?.events.map((e) => e.sessionIndex)
  const latest = () => subscriptions.at(-1) as Subscription
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  /** Opens the chat's stream and waits for it to subscribe. */
  const open = async () => {
    useSessionStream('chat')
    await wait(0)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    useSessionFeeds.setState({ feeds: {} })
    subscriptions = []
    backend = 'running'
    effect.cleanup = undefined
    vi.stubGlobal('window', {
      api: {
        backend: { getStatus: async () => ({ state: backend }) },
        subscribe: (
          _name: string,
          input: Subscription['input'],
          handlers: Pick<Subscription, 'onItem' | 'onEnd'>,
        ) => {
          const unsubscribe = vi.fn()
          subscriptions.push({ input, unsubscribe, ...handlers })
          return unsubscribe
        },
      },
    })
  })

  afterEach(() => {
    effect.cleanup?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('does nothing without a session', async () => {
    useSessionStream(undefined)
    await wait(0)
    expect(subscriptions).toHaveLength(0)
    expect(held()).toEqual([])
  })

  it('subscribes after the last event held', async () => {
    update('chat', () => ({ events: [stored(0), stored(1)] }))
    await open()
    expect(latest().input).toEqual({ sessionId: 'chat', afterIndex: 1 })
  })

  it('gathers events and shows them together', async () => {
    await open()
    expect(latest().input.afterIndex).toBe(-1)
    latest().onItem(event(0))
    latest().onItem(events(1, 2))
    await wait(29)
    expect(indexes()).toEqual([])
    await wait(1)
    expect(indexes()).toEqual([0, 1, 2])
    expect(feed()?.connected).toBe(true)
  })

  it('skips events it already holds or has gathered', async () => {
    await open()
    latest().onItem(events(0, 1))
    latest().onItem(event(1))
    await wait(30)
    latest().onItem(events(0, 1, 2))
    await wait(30)
    expect(indexes()).toEqual([0, 1, 2])
    expect(subscriptions).toHaveLength(1)
  })

  it('catches up after a gap from what it holds', async () => {
    await open()
    latest().onItem(events(0, 1, 3, 4))
    expect(indexes()).toEqual([0, 1])
    expect(latest().unsubscribe).toHaveBeenCalled()
    expect(feed()?.connected).toBe(false)
    await wait(0)
    expect(subscriptions).toHaveLength(2)
    expect(latest().input.afterIndex).toBe(1)
  })

  it('shows what it gathered before anything else about the chat', async () => {
    await open()
    latest().onItem(event(0))
    latest().onItem({ kind: 'status', status: 'running' })
    expect(indexes()).toEqual([0])
    expect(feed()?.status).toBe('running')
  })

  it('keeps approvals, the queue and the usage limit', async () => {
    await open()
    latest().onItem({ kind: 'approvals', pending: [{ id: 'a' }] })
    latest().onItem({ kind: 'queue', paused: true })
    latest().onItem({ kind: 'usageLimit', limit: { resetsAt: 1 } })
    expect(feed()).toMatchObject({
      approvals: [{ id: 'a' }],
      queuePaused: true,
      usageLimit: { resetsAt: 1 },
    })
  })

  it('marks reverted events, including ones still gathered', async () => {
    await open()
    latest().onItem(events(0, 1, 2))
    latest().onItem({
      kind: 'reverted',
      events: [
        { sessionIndex: 1, revertedAt: 5 },
        { sessionIndex: 2, revertedAt: 5 },
      ],
    })
    expect(feed()?.events.map((e) => e.revertedAt)).toEqual([undefined, 5, 5])
  })

  it('discards gathered events once the feed is dropped', async () => {
    update('chat', () => ({ events: [stored(0)] }))
    await open()
    latest().onItem(event(1))
    evict('chat')
    await wait(30)
    expect(feed()).toBeUndefined()
  })

  it('resubscribes when the stream drops, waiting longer each time up to 4s', async () => {
    await open()
    for (const [i, delay] of [250, 500, 1000, 2000, 4000, 4000].entries()) {
      latest().onEnd()
      expect(feed()?.connected).toBe(false)
      await wait(delay - 1)
      expect(subscriptions).toHaveLength(i + 1)
      await wait(1)
      expect(subscriptions).toHaveLength(i + 2)
    }
    // Hearing from the backend starts the waits over.
    latest().onItem({ kind: 'queue', paused: false })
    latest().onEnd()
    await wait(250)
    expect(subscriptions).toHaveLength(8)
  })

  it('waits for the backend to be running', async () => {
    backend = 'starting'
    await open()
    await wait(250)
    expect(subscriptions).toHaveLength(0)
    backend = 'running'
    await wait(500)
    expect(subscriptions).toHaveLength(1)
  })

  it('gives up on a session that is gone', async () => {
    await open()
    latest().onEnd({ code: 'not_found' })
    await wait(10_000)
    expect(subscriptions).toHaveLength(1)
  })

  it('shows what it gathered and stops when closed', async () => {
    await open()
    latest().onItem(event(0))
    effect.cleanup?.()
    expect(indexes()).toEqual([0])
    expect(latest().unsubscribe).toHaveBeenCalled()
    latest().onEnd()
    await wait(10_000)
    expect(subscriptions).toHaveLength(1)
  })

  it('never subscribes if closed while asking for the backend', async () => {
    useSessionStream('chat')
    effect.cleanup?.()
    await wait(0)
    expect(subscriptions).toHaveLength(0)
  })
})
