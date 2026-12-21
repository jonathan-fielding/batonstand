import type { AppEvents } from '@batonstand/extension-api'
import type { Change, ExtensionEventName, Workspace } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { SidebarUpdates } from '../sidebar-updates.ts'
import type { Usage } from '../usage/usage.ts'

/**
 * What extensions hear of: found by comparing the app's state each time it
 * changes with how it was. Nothing is looked at while no extension may hear any of it.
 */

/**
 * `members` are a change's workspaces: one turned off in all their repositories hears nothing
 * of it.
 */
export type Emit = <N extends ExtensionEventName>(
  name: N,
  event: AppEvents[N],
  members?: string[],
) => void

export interface AppEventsContext {
  db: Database
  sidebarUpdates: Pick<SidebarUpdates, 'subscribe'>
  /** Every workspace, archived ones too. */
  workspaces: () => Promise<Workspace[]>
  /** Every change, archived ones too; without it no event about a change is told. */
  changes?: () => Promise<Change[]>
  /** Whether any extension may hear anything. */
  wanted: () => boolean
  emit: Emit
  /** Workspaces made, archived and removed, and pull requests, for whoever counts usage. */
  usage?: Pick<
    Usage,
    | 'workspaceChanged'
    | 'pullRequest'
    | 'changeCreated'
    | 'changeWorkspace'
    | 'changeShipped'
    | 'changeArchived'
  >
}

type SessionState = AppEvents['session.state']['state']
type Pull = ReturnType<Database['reads']['listPullRequests']>[number]

/** How far a change's pull requests have come: none, open, passing, or merged. */
type Stage = 0 | 1 | 2 | 3
const STAGES = { 1: 'open', 2: 'passing', 3: 'merged' } as const

/** How far one workspace's pull requests have come. */
function levelOf(pulls: readonly Pull[]): Stage {
  if (pulls.some((p) => p.state === 'merged')) return 3
  const open = pulls.filter((p) => p.state === 'open')
  if (open.some((p) => p.status?.checksState === 'success')) return 2
  return open.length > 0 ? 1 : 0
}

interface Snapshot {
  workspaces: Map<
    string,
    {
      status: Workspace['status']
      archived: boolean
      repoId: string
      changeId: string
      kind: 'repository' | 'project'
    }
  >
  changes: Map<
    string,
    {
      status: Change['status']
      archived: boolean
      workspaceIds: string[]
      stage: Stage
      createdAt: number
      breaking: boolean
      fromTicket: boolean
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
  changes = async () => [],
}: AppEventsContext) {
  let before: Snapshot | undefined

  async function snapshot(): Promise<Snapshot> {
    const all = await workspaces()
    const pulls = new Map(
      all.flatMap(({ id }) => db.reads.listPullRequests(id).map((pull) => [pull.id, pull])),
    )
    const byWorkspace = new Map<string, Pull[]>()
    for (const pull of pulls.values()) {
      byWorkspace.set(pull.workspaceId, [...(byWorkspace.get(pull.workspaceId) ?? []), pull])
    }
    const live = new Set(all.filter((w) => w.state !== 'archived').map((w) => w.id))
    return {
      changes: new Map(
        (await changes()).map((change) => {
          const here = change.workspaceIds.filter((id) => live.has(id))
          const stage = here.length
            ? (Math.min(...here.map((id) => levelOf(byWorkspace.get(id) ?? []))) as Stage)
            : 0
          return [
            change.id,
            {
              status: change.status,
              archived: change.archivedAt !== null,
              workspaceIds: change.workspaceIds,
              stage,
              createdAt: change.createdAt,
              breaking: change.breaking.length > 0,
              fromTicket: change.refs.length > 0,
            },
          ]
        }),
      ),
      workspaces: new Map(
        all.map(({ id, status, state, repoId, changeId }) => [
          id,
          {
            status,
            archived: state === 'archived',
            repoId,
            changeId,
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
      pulls,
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
        emit('workspace.status', {
          workspaceId,
          changeId: workspace.changeId,
          status,
          previous: before.status,
        })
      }
    }
    for (const [workspaceId, workspace] of old.workspaces) {
      if (!now.workspaces.has(workspaceId)) changed('removed', workspaceId, workspace)
    }
  }

  /** What happened to the changes: started, joined, left, moved, archived, or got its pull requests. */
  function tellChanges(old: Snapshot, now: Snapshot) {
    for (const [changeId, change] of now.changes) {
      const before = old.changes.get(changeId)
      // Which repository a change's chats and usage are said to be in, for an extension turned
      // off there: its first workspace's.
      const first = change.workspaceIds[0]
      const scope = { ...(first && { workspaceId: first }) }
      if (!before) {
        emit('change.created', { changeId }, change.workspaceIds)
        usage?.changeCreated(
          changeId,
          {
            workspaces: change.workspaceIds.length,
            repositories: new Set(
              change.workspaceIds.map((id) => now.workspaces.get(id)?.repoId ?? id),
            ).size,
            fromTicket: change.fromTicket,
          },
          scope,
        )
        continue
      }
      for (const workspaceId of change.workspaceIds) {
        if (!before.workspaceIds.includes(workspaceId)) {
          emit('change.workspace.added', { changeId, workspaceId }, change.workspaceIds)
          usage?.changeWorkspace(changeId, 'added', scope)
        }
      }
      for (const workspaceId of before.workspaceIds) {
        if (!change.workspaceIds.includes(workspaceId)) {
          emit('change.workspace.removed', { changeId, workspaceId }, before.workspaceIds)
          usage?.changeWorkspace(changeId, 'removed', scope)
        }
      }
      if (before.status !== change.status) {
        emit(
          'change.status',
          { changeId, status: change.status, previous: before.status },
          change.workspaceIds,
        )
      }
      if (change.stage > before.stage) {
        emit(
          'change.pullRequests',
          { changeId, state: STAGES[change.stage as 1 | 2 | 3] },
          change.workspaceIds,
        )
        const shipped = (stage: 'open' | 'merged') =>
          usage?.changeShipped(
            changeId,
            {
              stage,
              durationMs: Math.max(0, Date.now() - change.createdAt),
              breaking: change.breaking,
            },
            scope,
          )
        if (before.stage < 1) shipped('open')
        if (before.stage < 3 && change.stage >= 3) shipped('merged')
      }
      if (change.archived && !before.archived) {
        emit('change.archived', { changeId }, change.workspaceIds)
        usage?.changeArchived(changeId, scope)
      }
    }
  }

  function tell(old: Snapshot, now: Snapshot) {
    tellWorkspaces(old, now)
    for (const [sessionId, { workspaceId, state }] of now.sessions) {
      // A new chat was idle before it was anything else.
      const previous = old.sessions.get(sessionId)?.state ?? 'idle'
      if (previous !== state) {
        const changeId = now.workspaces.get(workspaceId)?.changeId ?? ''
        emit('session.state', { sessionId, workspaceId, changeId, state, previous })
      }
    }
    for (const [id, pull] of now.pulls) {
      const previous = old.pulls.get(id)?.state ?? null
      const event = {
        workspaceId: pull.workspaceId,
        changeId: now.workspaces.get(pull.workspaceId)?.changeId ?? '',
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
    // After the pull requests', so a change of one tells of both at the same moment.
    tellChanges(old, now)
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
