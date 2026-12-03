import type {
  ApprovalRequest,
  SessionStatus,
  StoredSessionEvent,
  UsageLimit,
} from '@batonstand/protocol'
import { useEffect } from 'react'
import { create } from 'zustand'

interface SessionFeed {
  /** Stored events, index i at position i: no gaps, no repeats. */
  events: StoredSessionEvent[]
  status: SessionStatus
  /** Tool calls waiting for the user's decision. */
  approvals: ApprovalRequest[]
  queuePaused: boolean
  /** The usage limit holding the chat's messages. */
  usageLimit: UsageLimit | null
  /** False while the stream is down (e.g. the backend is restarting). */
  connected: boolean
}

const emptyFeed: SessionFeed = {
  events: [],
  status: 'idle',
  approvals: [],
  queuePaused: false,
  usageLimit: null,
  connected: false,
}

/** Per-session event feeds, kept across re-renders and reconnects. */
export const useSessionFeeds = create<{
  feeds: Record<string, SessionFeed>
  update(sessionId: string, change: (feed: SessionFeed) => Partial<SessionFeed>): void
}>()((set) => ({
  feeds: {},
  update: (sessionId, change) =>
    set((state) => {
      const feed = state.feeds[sessionId] ?? emptyFeed
      return { feeds: { ...state.feeds, [sessionId]: { ...feed, ...change(feed) } } }
    }),
}))

export const useSessionFeed = (sessionId: string | undefined) =>
  useSessionFeeds((state) => (sessionId ? state.feeds[sessionId] : undefined) ?? emptyFeed)

/** How long events are gathered before they're shown, in milliseconds. */
const GATHER_MS = 30

const lastIndex = (sessionId: string) =>
  (useSessionFeeds.getState().feeds[sessionId]?.events.length ?? 0) - 1

/**
 * Keeps a session's feed live: subscribes from the last index held, appends events in order,
 * and after the stream drops (a backend restart) waits for the backend and resubscribes from
 * where it left off. An out-of-order event also triggers a resubscribe, so gaps can't stay.
 */
export function useSessionStream(sessionId: string | undefined) {
  useEffect(() => {
    if (!sessionId) return
    const { update } = useSessionFeeds.getState()
    let stopped = false
    let unsubscribe: (() => void) | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    // A chat's history arrives an event at a time: drawing after each would take far too long.
    let gathered: StoredSessionEvent[] = []
    let gathering: ReturnType<typeof setTimeout> | undefined

    const show = () => {
      clearTimeout(gathering)
      gathering = undefined
      if (gathered.length === 0) return
      const more = gathered
      gathered = []
      update(sessionId, (feed) => ({ events: feed.events.concat(more), connected: true }))
    }

    const reconnect = (delayMs: number) => {
      show()
      unsubscribe?.()
      unsubscribe = undefined
      update(sessionId, () => ({ connected: false }))
      retry = setTimeout(() => void connect(), delayMs)
    }

    const connect = async () => {
      if (stopped) return
      const backend = await window.api.backend.getStatus()
      // Closed while asking: subscribing now would never be undone.
      if (stopped) return
      if (backend.state !== 'running') {
        reconnect(Math.min(250 * 2 ** attempt++, 4000))
        return
      }
      unsubscribe = window.api.subscribe(
        'sessions.events',
        { sessionId, afterIndex: lastIndex(sessionId) },
        {
          onItem: (item) => {
            attempt = 0
            // Anything else is about the events before it, so they're shown first.
            if (item.kind !== 'event') show()
            if (item.kind === 'status') {
              update(sessionId, () => ({ status: item.status, connected: true }))
              return
            }
            if (item.kind === 'approvals') {
              update(sessionId, () => ({ approvals: item.pending }))
              return
            }
            if (item.kind === 'queue') {
              update(sessionId, () => ({ queuePaused: item.paused }))
              return
            }
            if (item.kind === 'usageLimit') {
              update(sessionId, () => ({ usageLimit: item.limit }))
              return
            }
            if (item.kind === 'reverted') {
              const reverted = new Map(item.events.map((e) => [e.sessionIndex, e.revertedAt]))
              update(sessionId, (feed) => ({
                events: feed.events.map((event) => {
                  const revertedAt = reverted.get(event.sessionIndex)
                  return revertedAt === undefined ? event : { ...event, revertedAt }
                }),
              }))
              return
            }
            const expected = lastIndex(sessionId) + gathered.length + 1
            if (item.event.sessionIndex < expected) return // already held
            if (item.event.sessionIndex > expected) {
              reconnect(0) // a gap: catch up from what we hold
              return
            }
            gathered.push(item.event)
            gathering ??= setTimeout(show, GATHER_MS)
          },
          onEnd: (error) => {
            if (stopped || error?.code === 'not_found') return
            reconnect(Math.min(250 * 2 ** attempt++, 4000))
          },
        },
      )
    }

    void connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      unsubscribe?.()
      show()
    }
  }, [sessionId])
}
