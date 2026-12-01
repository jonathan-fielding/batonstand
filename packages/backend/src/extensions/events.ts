import type { AppEvents } from '@batonstand/extension-api'
import type { ExtensionEventName, Workspace } from '@batonstand/protocol'
import type { Changes } from '../changes.ts'
import type { Database } from '../db/index.ts'

/**
 * What extensions hear of: found by comparing the app's state each time it
 * changes with how it was. Nothing is looked at while no extension may hear any of it.
 */

export type Emit = <N extends ExtensionEventName>(name: N, event: AppEvents[N]) => void

export interface AppEventsContext {
  db: Database
  changes: Pick<Changes, 'subscribe'>
  /** Every workspace, archived ones too. */
  workspaces: () => Promise<Workspace[]>
  /** Whether any extension may hear anything. */
  wanted: () => boolean
  emit: Emit
}

type SessionState = AppEvents['session.state']['state']
type Pull = ReturnType<Database['reads']['listPullRequests']>[number]

interface Snapshot {
  workspaces: Map<string, Workspace['status']>
  sessions: Map<string, { workspaceId: string; state: SessionState }>
  pulls: Map<string, Pull>
}

export function createAppEvents({ db, changes, workspaces, wanted, emit }: AppEventsContext) {
  let before: Snapshot | undefined

  async function snapshot(): Promise<Snapshot> {
    const all = await workspaces()
    return {
      workspaces: new Map(all.map((workspace) => [workspace.id, workspace.status])),
      sessions: new Map(
        db.reads
          .sessionStatuses()
          .map(({ id, workspaceId, status }) => [id, { workspaceId, state: status }]),
      ),
      pulls: new Map(
        all.flatMap(({ id }) => db.reads.listPullRequests(id).map((pull) => [pull.id, pull])),
      ),
    }
  }

  function tell(old: Snapshot, now: Snapshot) {
    for (const [workspaceId, status] of now.workspaces) {
      const previous = old.workspaces.get(workspaceId)
      if (previous && previous !== status) {
        emit('workspace.status', { workspaceId, status, previous })
      }
    }
    for (const [sessionId, { workspaceId, state }] of now.sessions) {
      // A new chat was idle before it was anything else.
      const previous = old.sessions.get(sessionId)?.state ?? 'idle'
      if (previous !== state) {
        emit('session.state', { sessionId, workspaceId, state, previous })
      }
    }
    for (const [id, pull] of now.pulls) {
      const previous = old.pulls.get(id)?.state ?? null
      const event = {
        workspaceId: pull.workspaceId,
        repository: pull.githubRepo,
        number: pull.number,
        url: pull.url,
        title: pull.title,
      }
      // Newly seen open: opened, or linked. Merged: seen open before.
      if (pull.state === 'open' && previous === null) emit('pullRequest.opened', event)
      if (pull.state === 'merged' && previous === 'open') emit('pullRequest.merged', event)
    }
  }

  async function look() {
    if (!wanted()) {
      before = undefined
      return
    }
    const now = await snapshot()
    if (before) tell(before, now)
    before = now
  }

  /** One look at a time. */
  let queue: Promise<void> = Promise.resolve()
  let closed = false
  const refresh = (): Promise<void> => {
    queue = queue.then(async () => {
      if (closed) return
      await look().catch((error) => console.error('[extensions] looking for events:', error))
    })
    return queue
  }
  const stop = changes.subscribe(() => void refresh())

  return {
    /** Looks now: also how it starts, once there's an extension that may hear. */
    refresh,
    close() {
      closed = true
      stop()
    },
  }
}
