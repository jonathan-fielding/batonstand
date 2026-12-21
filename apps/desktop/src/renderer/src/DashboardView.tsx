import {
  type AttentionReason,
  type Change,
  type Repo,
  WORKSPACE_STATUS_LABELS,
  WORKSPACE_STATUSES,
  type Workspace,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useArchiveRequests } from './archive-requests.ts'
import { ChangeNote, GroupSuggestion } from './ChangeIntro.tsx'
import { useChangeAttention, useChangeCommand, useChanges } from './changes.ts'
import { useHomeView } from './home-view.ts'
import { draggableCard, KanbanColumn } from './Kanban.tsx'
import { useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { byLastActive } from './palette-model.ts'
import { useSelection } from './selection.ts'
import { setupLabel } from './setup-label.ts'
import { rowStatus } from './sidebar-model.ts'
import { PAGE_TITLE } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon } from './workspace-bits.tsx'
import { useSetStatus } from './workspaces.ts'

/** What a column holds: a change of several workspaces, or a workspace by itself. */
type Card =
  | { kind: 'change'; change: Change; members: Workspace[] }
  | { kind: 'workspace'; w: Workspace }

function Card({ workspace, repo }: { workspace: Workspace; repo: Repo | undefined }) {
  const select = useSelection((state) => state.select)
  const archived = workspace.state === 'archived'
  const requests = useArchiveRequests.getState()
  return (
    <li data-card={workspace.name} data-id={workspace.id} {...draggableCard(workspace.id)}>
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            onClick={() => select({ kind: 'workspace', id: workspace.id })}
            className={`flex w-full flex-col gap-1 rounded-md border border-border bg-bg-elevated p-2 text-left text-sm hover:border-fg/30 ${archived ? 'opacity-60' : ''}`}
          >
            <span className="flex w-full items-center gap-2">
              <StatusIcon status={rowStatus(workspace)} />
              <span
                className={`min-w-0 flex-1 truncate ${workspace.unread ? 'font-semibold' : ''}`}
              >
                {workspace.name}
              </span>
              {workspace.pullRequestNumbers.length > 0 && (
                <span className="shrink-0 text-xs text-fg-muted">
                  {workspace.pullRequestNumbers.map((n) => `#${n}`).join(' ')}
                </span>
              )}
            </span>
            {workspace.branch !== workspace.name && (
              <span className="truncate text-xs text-fg-muted">{workspace.branch}</span>
            )}
            {repo && (
              <span className="flex items-center gap-1.5 text-xs text-fg-muted">
                <RepoIcon repo={repo} />
                <span className="truncate">{repo.name}</span>
              </span>
            )}
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            <WorkspaceStatusMenu workspace={workspace} />
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={workspace.state === 'initializing'}
              onSelect={() =>
                archived ? requests.restore(workspace.id) : requests.archive(workspace.id)
              }
            >
              {archived ? 'Unarchive' : 'Archive'}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </li>
  )
}

/** What each reason in the Needs you strip says. */
const REASONS: Record<AttentionReason, string> = {
  waiting: 'has an agent waiting for you',
  failed: 'has an agent that failed',
  setupFailed: 'couldn’t be set up',
  checksFailing: 'has failing checks',
  changesRequested: 'has changes requested',
  conflicts: 'has conflicts',
  readyToMerge: 'is ready to merge',
}

/** A change of several workspaces: one card, with how many are ready. */
function ChangeCard({ change, members }: { change: Change; members: Workspace[] }) {
  const select = useSelection((state) => state.select)
  const working = members.filter((w) => w.activity === 'working').length
  return (
    <li
      data-card={change.title}
      data-id={`change:${change.id}`}
      {...draggableCard(`change:${change.id}`)}
    >
      <button
        type="button"
        onClick={() => select({ kind: 'change', id: change.id })}
        className="flex w-full flex-col gap-1 rounded-md border border-border bg-bg-elevated p-2 text-left text-sm hover:border-fg/30"
      >
        <span className="flex w-full items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{change.title}</span>
          <span className="shrink-0 text-xs text-fg-muted">{members.length} workspaces</span>
        </span>
        <span className="flex flex-wrap gap-x-2 text-xs text-fg-muted">
          {members.map((w) => (
            <span key={w.id} className="flex items-center gap-1">
              <StatusIcon status={rowStatus(w)} />
            </span>
          ))}
          {working > 0 && <span>{working} working</span>}
          {setupLabel(members) && <span>{setupLabel(members)}</span>}
        </span>
        {change.breaking.length > 0 && (
          <span className="text-xs text-warning">Can’t be released in any order</span>
        )}
      </button>
    </li>
  )
}

/** What in the changes needs the user, each a way in. */
function NeedsYou({ changes }: { changes: Change[] }) {
  const items = useChangeAttention()
  const select = useSelection((state) => state.select)
  const shown = items.filter((item) => changes.some((c) => c.id === item.changeId))
  if (shown.length === 0) return null
  return (
    <section aria-label="Needs you" className="flex flex-col gap-1 px-6 pt-3 text-sm">
      <h2 className="text-xs font-medium text-fg-muted">Needs you</h2>
      <ul className="flex flex-wrap gap-2">
        {shown.map((item) => {
          const change = changes.find((c) => c.id === item.changeId)
          return (
            <li key={`${item.changeId}:${item.workspaceId}:${item.reason}`}>
              <button
                type="button"
                onClick={() =>
                  select(
                    item.workspaceId
                      ? { kind: 'workspace', id: item.workspaceId }
                      : { kind: 'change', id: item.changeId },
                  )
                }
                className="rounded-md border border-warning/50 bg-warning/10 px-2 py-1 hover:bg-warning/20"
              >
                <b>{change?.title}</b> {REASONS[item.reason]}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** The Dashboard: workspaces on a board, by where their work stands. */
export function DashboardView({
  workspaces,
  archived,
  repos,
}: {
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const { board, set } = useHomeView()
  const setStatus = useSetStatus()
  const changeStatus = useChangeCommand('changes.setStatus')
  const changes = useChanges().data ?? []
  const openDialog = useNewWorkspaceDialog((state) => state.openIn)
  // A repository since removed has no tab.
  const project = repos.some((r) => r.id === board) ? board : null
  const everything = [...workspaces, ...archived]
  const listed = everything.filter((w) => !project || w.repoId === project).sort(byLastActive)
  // A change of several workspaces is one card; a workspace alone, or archived, is its own.
  const grouped = changes
    .map((change) => ({
      change,
      members: change.workspaceIds
        .map((id) => workspaces.find((w) => w.id === id))
        .filter((w): w is Workspace => w !== undefined)
        .filter((w) => !project || w.repoId === project),
    }))
    .filter((g) => g.members.length > 1)
  const inChange = new Set(grouped.flatMap((g) => g.members.map((w) => w.id)))
  const cards: Card[] = [
    ...grouped.map((g) => ({ kind: 'change' as const, ...g })),
    ...listed.filter((w) => !inChange.has(w.id)).map((w) => ({ kind: 'workspace' as const, w })),
  ]
  const statusOf = (card: Card) => (card.kind === 'change' ? card.change.status : card.w.status)
  const move = (id: string, status: WorkspaceStatus) => {
    if (id.startsWith('change:')) {
      const change = changes.find((c) => c.id === id.slice('change:'.length))
      if (change && change.status !== status) changeStatus.mutate({ id: change.id, status })
    } else if (everything.find((w) => w.id === id)?.status !== status) {
      setStatus.mutate({ id, status })
    }
  }
  return (
    <section aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-b border-border px-6 pb-3">
        <h1 className={PAGE_TITLE}>Dashboard</h1>
        <div role="tablist" aria-label="Repositories" className="flex flex-wrap gap-1 text-sm">
          {[{ id: null, name: 'All repositories' }, ...repos].map((repo) => (
            <button
              key={repo.id ?? 'all'}
              type="button"
              role="tab"
              aria-selected={project === repo.id}
              onClick={() => set({ board: repo.id })}
              className="rounded-md px-2 py-1 text-fg-muted hover:bg-fg/5 aria-selected:bg-fg/10 aria-selected:text-fg"
            >
              {repo.name}
            </button>
          ))}
        </div>
        {(setStatus.error ?? changeStatus.error) && (
          <p role="alert" className="text-sm text-danger">
            Couldn’t move it: {(setStatus.error ?? changeStatus.error)?.message}
          </p>
        )}
      </header>
      <ChangeNote />
      <GroupSuggestion workspaces={workspaces} />
      <NeedsYou changes={changes} />
      {cards.length === 0 ? (
        <div className="grid flex-1 place-content-center justify-items-center gap-3 text-sm text-fg-muted">
          <p>No workspaces yet.</p>
          <button
            type="button"
            onClick={() => openDialog(project ?? undefined)}
            className="rounded-md border border-border px-3 py-1 hover:bg-fg/5"
          >
            New workspace
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {WORKSPACE_STATUSES.map((status) => (
            <KanbanColumn
              key={status}
              id={status}
              title={WORKSPACE_STATUS_LABELS[status]}
              cards={cards.filter((card) => statusOf(card) === status)}
              onDrop={(id) => move(id, status)}
            >
              {(card) =>
                card.kind === 'change' ? (
                  <ChangeCard key={card.change.id} change={card.change} members={card.members} />
                ) : (
                  <Card
                    key={card.w.id}
                    workspace={card.w}
                    repo={repos.find((r) => r.id === card.w.repoId)}
                  />
                )
              }
            </KanbanColumn>
          ))}
        </div>
      )}
    </section>
  )
}
