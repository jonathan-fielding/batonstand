import type { AppEvents } from '@batonstand/extension-api'
import type { ExtensionEventName, Workspace } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { SidebarUpdates } from '../sidebar-updates.ts'
import type { Usage } from '../usage/usage.ts'

/**
 * What extensions hear of: found by comparing the app's state each time it
 * changes with how it was. Nothing is looked at while no extension may hear any of it.
 */

export type Emit = <N extends ExtensionEventName>(name: N, event: AppEvents[N]) => void

export interface AppEventsContext {
  db: Database
  sidebarUpdates: Pick<SidebarUpdates, 'subscribe'>
  /** Every workspace, archived ones too. */
  workspaces: () => Promise<Workspace[]>
  /** Whether any extension may hear anything. */
  wanted: () => boolean
  emit: Emit
  /** Workspaces made, archived and removed, and pull requests, for whoever counts usage. */
  usage?: Pick<Usage, 'workspaceChanged' | 'pullRequest'>
}

type SessionState = AppEvents['session.state']['state']
type Pull = ReturnType<Database['reads']['listPullRequests']>[number]

interface Snapshot {
  workspaces: Map<
    string,
    {
      status: Workspace['status']
      archived: boolean
      repoId: string
      kind: 'repository' | 'project'
    }
  >
  sessions: Map<string, { workspaceId: string; state: SessionState }>
  pulls: Map<string, Pull>
}

export function createAppEvents({
  db,
  sidebarUpdates,
  workspaces,
  wanted,
  emit,
  usage,
}: AppEventsContext) {
  let before: Snapshot | undefined

  async function snapshot(): Promise<Snapshot> {
    const all = await workspaces()
    return {
      workspaces: new Map(
        all.map(({ id, status, state, repoId }) => [
          id,
          {
            status,
            archived: state === 'archived',
            repoId,
            kind: db.reads.getRepo(repoId)?.kind ?? 'repository',
          },
        ]),
      ),
      sessions: new Map(
        db.reads
          .sessionStatuses()
          .flatMap(({ id, workspaceId, status }) =>
            workspaceId ? [[id, { workspaceId, state: status }] as const] : [],
          ),
      ),
      pulls: new Map(
        all.flatMap(({ id }) => db.reads.listPullRequests(id).map((pull) => [pull.id, pull])),
      ),
    }
  }

  function tellWorkspaces(old: Snapshot, now: Snapshot) {
    const changed = (
      action: 'created' | 'archived' | 'removed',
      workspaceId: string,
      { repoId, kind }: { repoId: string; kind: 'repository' | 'project' },
    ) => usage?.workspaceChanged({ action, kind }, { workspaceId, repoId })
    for (const [workspaceId, workspace] of now.workspaces) {
      const before = old.workspaces.get(workspaceId)
      if (!before) {
        changed('created', workspaceId, workspace)
        continue
      }
      if (workspace.archived && !before.archived) changed('archived', workspaceId, workspace)
      const { status } = workspace
      if (before.status !== status) {
        emit('workspace.status', { workspaceId, status, previous: before.status })
      }
    }
    for (const [workspaceId, workspace] of old.workspaces) {
      if (!now.workspaces.has(workspaceId)) changed('removed', workspaceId, workspace)
    }
  }

  function tell(old: Snapshot, now: Snapshot) {
    tellWorkspaces(old, now)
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
      const scope = { workspaceId: pull.workspaceId }
      if (pull.state === 'open' && previous === null) {
        emit('pullRequest.opened', event)
        usage?.pullRequest('opened', scope)
      }
      if (pull.state === 'merged' && previous === 'open') {
        emit('pullRequest.merged', event)
        usage?.pullRequest('merged', scope)
      }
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
  const stop = sidebarUpdates.subscribe(() => void refresh())

  return {
    /** Looks now: also how it starts, once there's an extension that may hear. */
    refresh,
    close() {
      closed = true
      stop()
    },
  }
}
