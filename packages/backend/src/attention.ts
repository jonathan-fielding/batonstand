import {
  type ApprovalRequest,
  CompletionSound,
  DEFAULT_SOUND,
  type HostCallInput,
  NOTIFICATIONS_SETTING,
  type SessionStatus,
  SOUND_SETTING,
} from '@batonstand/protocol'
import type { Changes } from './changes.ts'
import type { Database } from './db/index.ts'
import type { HostClient } from './host-client.ts'
import { shownName } from './workspaces/names.ts'
import { activityOf, isUnread } from './workspaces/status.ts'

/** Something in a chat the user would want to know of. */
export type AttentionEvent =
  | { sessionId: string; kind: 'finished' | 'failed' }
  | { sessionId: string; kind: 'needs_input'; request: ApprovalRequest['kind'] }
  /** The agent asked for the user (NotifyUser), in its words. */
  | { sessionId: string; kind: 'message'; message: string }

function describe(event: AttentionEvent): string {
  if (event.kind === 'message') return event.message
  if (event.kind !== 'needs_input') {
    return event.kind === 'failed' ? 'Claude stopped with an error.' : 'Claude has finished.'
  }
  if (event.request === 'question') return 'Claude has a question for you.'
  if (event.request === 'plan') return 'Claude has a plan for you to review.'
  return 'Claude is waiting for your approval.'
}

/** How many workspaces are waiting for the user or have news: the dock badge. */
export function countNeedingAttention(db: Database): number {
  const statuses = new Map<string, SessionStatus[]>()
  for (const { workspaceId, status } of db.reads.sessionStatuses()) {
    statuses.set(workspaceId, [...(statuses.get(workspaceId) ?? []), status])
  }
  return db.reads.listWorkspaces().filter((workspace) => {
    const activity = activityOf(statuses.get(workspace.id) ?? [])
    return activity === 'waiting' || isUnread(workspace, activity)
  }).length
}

/**
 * Tells main when a chat needs the user, with what the settings ask for, and how many
 * workspaces do. Main decides whether the user is already looking.
 */
export function createAttention({
  db,
  host,
  changes,
}: {
  db: Database
  host: Pick<HostClient, 'call'>
  changes: Changes
}) {
  const failed = (error: unknown) => console.error('[attention] couldn’t tell main:', error)
  let count: number | undefined
  const badge = () => {
    const next = countNeedingAttention(db)
    if (next === count) return
    count = next
    void host.call('attention.badge', { count }).catch(failed)
  }
  const stop = changes.subscribe(badge)
  badge()

  return {
    notify(event: AttentionEvent) {
      const session = db.reads.getSession(event.sessionId)
      const workspace = session && db.reads.getWorkspace(session.workspaceId)
      const repo = workspace && db.reads.getRepo(workspace.repoId)
      if (!workspace || !repo) return
      const sound = CompletionSound.safeParse(db.reads.getSetting(SOUND_SETTING)?.value)
      const input: HostCallInput<'attention.notify'> = {
        workspaceId: workspace.id,
        sessionId: event.sessionId,
        title: `${repo.name} · ${shownName(workspace)}`.slice(0, 200),
        body: describe(event),
        notification: db.reads.getSetting(NOTIFICATIONS_SETTING)?.value !== false,
        sound: sound.success ? sound.data : DEFAULT_SOUND,
      }
      void host.call('attention.notify', input).catch(failed)
    },
    stop,
  }
}
