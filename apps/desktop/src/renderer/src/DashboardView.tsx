import {
  type Repo,
  WORKSPACE_STATUS_LABELS,
  WORKSPACE_STATUSES,
  type Workspace,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useArchiveRequests } from './archive-requests.ts'
import { useHomeView } from './home-view.ts'
import { draggableCard, KanbanColumn } from './Kanban.tsx'
import { useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { byLastActive } from './palette-model.ts'
import { useSelection } from './selection.ts'
import { rowStatus } from './sidebar-model.ts'
import { PAGE_TITLE } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon } from './workspace-bits.tsx'
import { useSetStatus } from './workspaces.ts'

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
  const openDialog = useNewWorkspaceDialog((state) => state.openIn)
  // A repository since removed has no tab.
  const project = repos.some((r) => r.id === board) ? board : null
  const everything = [...workspaces, ...archived]
  const listed = everything.filter((w) => !project || w.repoId === project).sort(byLastActive)
  const move = (id: string, status: WorkspaceStatus) => {
    if (everything.find((w) => w.id === id)?.status !== status) setStatus.mutate({ id, status })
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
        {setStatus.error && (
          <p role="alert" className="text-sm text-danger">
            Couldn’t move it: {setStatus.error.message}
          </p>
        )}
      </header>
      {listed.length === 0 ? (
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
              cards={listed.filter((w) => w.status === status)}
              onDrop={(id) => move(id, status)}
            >
              {(workspace) => (
                <Card
                  key={workspace.id}
                  workspace={workspace}
                  repo={repos.find((r) => r.id === workspace.repoId)}
                />
              )}
            </KanbanColumn>
          ))}
        </div>
      )}
    </section>
  )
}
