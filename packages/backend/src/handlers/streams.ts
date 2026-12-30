import { setTimeout as sleep } from 'node:timers/promises'
import { ProtocolError } from '@batonstand/protocol'
import { createDiffService } from '../diff/service.ts'
import type { StreamHandlers } from '../rpc-server.ts'

/** The `count` stream: emits from..to, `intervalMs` apart (a round-trip check). */
import {
  type HandlerContext,
  requireGitHub,
  requireMcp,
  requirePullRequests,
  requireSpotlight,
  requireTerminals,
} from './shared.ts'

export const countStream: StreamHandlers['count'] = async ({ from, to, intervalMs }, sink) => {
  for (let n = from; n <= to; n++) {
    if (n > from && intervalMs > 0) {
      await sleep(intervalMs, undefined, { signal: sink.signal }).catch(() => {})
    }
    if (!sink.next({ n })) return
  }
}

/** Runs until the window unsubscribes or the connection closes. */
function untilAborted(signal: AbortSignal, onStop: () => void): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      onStop()
      resolve()
    }
    if (signal.aborted) finish()
    else signal.addEventListener('abort', finish, { once: true })
  })
}

export function createStreamHandlers({
  db,
  sessions,
  sidebarUpdates,
  terminals,
  spotlight,
  mcp,
  github,
  pullRequests,
  pullRequestPoller,
  notices,
  artifacts,
  extensions,
}: Pick<
  HandlerContext,
  | 'db'
  | 'sessions'
  | 'sidebarUpdates'
  | 'terminals'
  | 'spotlight'
  | 'mcp'
  | 'github'
  | 'pullRequests'
  | 'pullRequestPoller'
  | 'notices'
  | 'artifacts'
  | 'extensions'
>): StreamHandlers {
  const diffs = createDiffService(db)
  return {
    count: countStream,
    'extensions.events': async (_input, sink) => {
      const stop = extensions?.watch((event) => {
        sink.next(event)
      })
      // What was missed before this: ask again.
      sink.next({ type: 'changed' })
      for (const waiting of extensions?.openDialogs() ?? []) sink.next(waiting)
      await untilAborted(sink.signal, () => stop?.())
    },
    'notices.watch': async (_input, sink) => {
      const stop = notices?.watch((notice) => {
        sink.next(notice)
      })
      await untilAborted(sink.signal, () => stop?.())
    },
    'diff.changes': async ({ workspaceId }, sink) => {
      const changed = () => {
        sink.next({ at: Date.now() })
      }
      const stop = await diffs.watch(workspaceId, changed)
      // A publish changes nothing in the checkout, but the artifacts shown.
      const unwatch = artifacts?.watch(workspaceId, changed)
      // Sent once watching, so nothing changes unnoticed after it.
      changed()
      await untilAborted(sink.signal, () => {
        unwatch?.()
        stop()
      })
    },
    'terminals.output': async ({ id, cols, rows }, sink) => {
      const stop = requireTerminals(terminals).subscribe(id, { cols, rows }, (output) => {
        sink.next(output)
      })
      await untilAborted(sink.signal, stop)
    },
    'terminals.list': async ({ workspaceId }, sink) => {
      const stop = requireTerminals(terminals).watch(workspaceId, (list) => {
        sink.next({ terminals: list })
      })
      await untilAborted(sink.signal, stop)
    },
    'mcp.signIn': async ({ id }, sink) => {
      try {
        await requireMcp(mcp).signIn(id, {
          signal: sink.signal,
          onUrl: (url) => {
            sink.next({ state: 'waiting', url })
          },
        })
      } catch (error) {
        // The window stopped waiting.
        if (sink.signal.aborted) return
        throw error
      }
      sink.next({ state: 'done' })
    },
    'spotlight.watch': async ({ repoId }, sink) => {
      const stop = requireSpotlight(spotlight).watch(repoId, (status) => {
        sink.next(status)
      })
      await untilAborted(sink.signal, stop)
    },
    'github.status': async (_input, sink) => {
      const auth = requireGitHub(github)
      if (!sink.next(auth.status())) return
      const stop = auth.watch((status) => {
        sink.next(status)
      })
      // Each window that opens asks GitHub once; the watch carries the answer.
      void auth.check()
      await untilAborted(sink.signal, stop)
    },
    'pullRequests.list': async ({ workspaceId }, sink) => {
      const service = requirePullRequests(pullRequests)
      if (!sink.next({ pullRequests: service.list(workspaceId) })) return
      const stop = service.watch(workspaceId, (list) => {
        sink.next({ pullRequests: list })
      })
      // Opening a workspace asks GitHub about its pull requests; the watch carries the answer.
      // While it's on screen it's polled often.
      void service.refresh(workspaceId).catch(() => undefined)
      const unfocus = pullRequestPoller?.focus(workspaceId)
      await untilAborted(sink.signal, () => {
        stop()
        unfocus?.()
      })
    },
    'sidebar.updated': async (_input, sink) => {
      // One straight away, so a window that (re)subscribes loads the current state.
      if (!sink.next({ at: Date.now() })) return
      const stop = sidebarUpdates?.subscribe(() => {
        sink.next({ at: Date.now() })
      })
      await untilAborted(sink.signal, () => stop?.())
    },
    'sessions.events': async ({ sessionId, afterIndex }, sink) => {
      if (!sessions) throw new ProtocolError('internal', 'Sessions aren’t available.')
      // Runs until the window unsubscribes or the connection closes.
      await new Promise<void>((resolve) => {
        let done = false
        let stop: (() => void) | undefined
        const finish = () => {
          done = true
          stop?.()
          resolve()
        }
        stop = sessions.subscribe(sessionId, afterIndex, (item) => {
          if (!done && !sink.next(item)) finish()
        })
        if (done) stop()
        if (sink.signal.aborted) finish()
        else sink.signal.addEventListener('abort', finish, { once: true })
      })
    },
  }
}
