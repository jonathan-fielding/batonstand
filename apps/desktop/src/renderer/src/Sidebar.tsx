import type { Repo, Workspace } from '@batonstand/protocol'
import { Folder, ListFilter, Puzzle, Search, Settings, Shapes, SquareKanban } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useArtifactsEnabled } from './artifacts.ts'
import { GroupSuggestion } from './ChangeIntro.tsx'
import { useChanges } from './changes.ts'
import { dispatchCommand } from './commands.ts'
import { extensionPageId, showExtensionPage, useExtensions } from './extensions.ts'
import { NewButton, NewMenu } from './NewButton.tsx'
import { useInstalledPlugins } from './plugins.ts'
import type { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import { ChangeList, RowList } from './sidebar/ChangeList.tsx'
import { InitRepositoryDialog } from './sidebar/InitRepositoryDialog.tsx'
import { NavEntries, type NavEntry, NavLabel } from './sidebar/NavEntries.tsx'
import { RepoHeader } from './sidebar/RepoHeader.tsx'
import { GroupToggle, NAV_ICON, NAV_ITEM, SELECTED } from './sidebar/shared.tsx'
import { ViewMenu } from './sidebar/ViewMenu.tsx'
import { WorkspaceRow } from './sidebar/WorkspaceRow.tsx'
import { useSidebarView } from './sidebar-data.ts'
import { type RowStatus, rowStatus } from './sidebar-model.ts'
import { useNow } from './workspace-bits.tsx'
import type { useCreateWorkspace } from './workspaces.ts'

interface SidebarProps {
  repos: Repo[] | undefined
  workspaces: Workspace[] | undefined
  archived: Workspace[] | undefined
  addRepository: ReturnType<typeof useAddRepository>
  createWorkspace: ReturnType<typeof useCreateWorkspace>
}

/** The icons an extension's page may name; any other gets the puzzle piece. */
const EXTENSION_ICONS: Record<string, typeof Puzzle> = {
  kanban: SquareKanban,
  list: ListFilter,
  shapes: Shapes,
}

const activityTime = (w: Workspace) => w.lastActivityAt ?? w.createdAt

/** Status groups, in order (group by Status). */
const STATUS_GROUPS: { title: string; statuses: RowStatus[] }[] = [
  { title: 'Waiting for you', statuses: ['waiting'] },
  { title: 'Working', statuses: ['working', 'setting-up'] },
  { title: 'Needs attention', statuses: ['error', 'failed'] },
  { title: 'Unread', statuses: ['unread'] },
  { title: 'Idle', statuses: ['idle'] },
  { title: 'Archived', statuses: ['archived'] },
]

function ErrorBox({
  title,
  message,
  onDismiss,
}: {
  title: string
  message: string
  onDismiss: () => void
}) {
  return (
    <div role="alert" className="rounded-md border border-danger/40 p-2 text-xs">
      <p className="font-medium text-danger">{title}</p>
      <p className="mt-1 text-fg-muted select-text">{message}</p>
      <button type="button" className="mt-1 text-fg-muted underline" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  )
}

/**
 * The left sidebar: the workspaces grouped by repository, change, status or not at all.
 */
export function Sidebar({
  repos = [],
  workspaces: active = [],
  archived = [],
  addRepository,
  createWorkspace,
}: SidebarProps) {
  const artifactsOn = useArtifactsEnabled()
  const shortcut = useShortcuts()
  const safeMode = useInstalledPlugins().data?.safeMode === true
  const extensionPages = (useExtensions().data ?? []).flatMap(({ name, pages }) =>
    pages.filter((page) => page.sidebar).map((page) => ({ name, page })),
  )
  const { selection, select } = useSelection()
  const navEntries: NavEntry[] = [
    ...(
      [
        ['dashboard', SquareKanban, 'Dashboard'],
        ['repositories', Folder, 'Repositories'],
        ...(artifactsOn ? ([['artifacts', Shapes, 'Artifacts']] as const) : []),
      ] as const
    ).map(([kind, Icon, title]) => ({
      id: kind,
      title,
      Icon,
      current: selection?.kind === kind,
      open: () => select({ kind }),
    })),
    ...extensionPages.map(({ name, page }) => {
      const id = extensionPageId(name, page.id)
      return {
        id,
        title: page.title,
        Icon: (page.icon && EXTENSION_ICONS[page.icon]) || Puzzle,
        tooltip: `From ${name}`,
        current: selection?.kind === 'extension' && selection.id === id,
        open: () => showExtensionPage(name, page.id),
      }
    }),
  ]
  const view = useSidebarView()
  const workspaces =
    view.show === 'active' ? active : view.show === 'archived' ? archived : [...active, ...archived]
  const changes = useChanges().data ?? []
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const toggle = (key: string) => setCollapsed((state) => ({ ...state, [key]: !state[key] }))
  const now = useNow()

  const rest = workspaces
    .filter((w) => !view.project || w.repoId === view.project)
    .sort((a, b) =>
      view.sortBy === 'created' ? b.createdAt - a.createdAt : activityTime(b) - activityTime(a),
    )
  const repoOf = (w: Workspace) => repos.find((r) => r.id === w.repoId)
  const row = (workspace: Workspace, showRepo: boolean) => {
    const change = changes.find((c) => c.id === workspace.changeId)
    const shared = change && active.filter((w) => w.changeId === change.id).length > 1
    return (
      <WorkspaceRow
        key={workspace.id}
        workspace={workspace}
        repo={showRepo ? repoOf(workspace) : undefined}
        partOf={shared && view.groupBy !== 'change' ? change?.title : undefined}
        now={now}
      />
    )
  }

  let list: ReactNode
  if (view.groupBy === 'project') {
    list = (
      <ul className="flex flex-col gap-1 pt-3">
        {repos
          .filter((repo) => !view.project || repo.id === view.project)
          .map((repo) => {
            const open = !collapsed[`repo:${repo.id}`]
            return (
              <li key={repo.id} data-repo={repo.name}>
                <RepoHeader
                  repo={repo}
                  createWorkspace={createWorkspace}
                  open={open}
                  onToggle={() => toggle(`repo:${repo.id}`)}
                />
                {open && (
                  <RowList label={`Workspaces in ${repo.name}`} nested>
                    {rest.filter((w) => w.repoId === repo.id).map((w) => row(w, false))}
                  </RowList>
                )}
              </li>
            )
          })}
      </ul>
    )
  } else if (view.groupBy === 'change') {
    list = (
      <ChangeList
        workspaces={rest}
        changes={changes}
        collapsed={collapsed}
        toggle={toggle}
        row={(w) => row(w, true)}
      />
    )
  } else if (view.groupBy === 'status') {
    list = (
      <ul className="flex flex-col gap-1 pt-3">
        {STATUS_GROUPS.map((group) => {
          const members = rest.filter((w) => group.statuses.includes(rowStatus(w)))
          if (members.length === 0) return null
          const open = !collapsed[group.title]
          return (
            <li key={group.title} aria-label={group.title}>
              <div className="group flex items-center rounded-lg text-sm hover:bg-fg/5">
                <GroupToggle open={open} what={group.title} onToggle={() => toggle(group.title)} />
                <button
                  type="button"
                  onClick={() => toggle(group.title)}
                  className="flex min-w-0 flex-1 items-baseline gap-2 py-1.5 pr-3 text-left"
                >
                  <span className="truncate font-medium">{group.title}</span>
                  <span className="shrink-0 text-xs text-fg-muted">{members.length}</span>
                </button>
              </div>
              {open && (
                <RowList label={`Workspaces: ${group.title}`} nested>
                  {members.map((w) => row(w, true))}
                </RowList>
              )}
            </li>
          )
        })}
      </ul>
    )
  } else {
    list = <RowList label="Workspaces">{rest.map((w) => row(w, true))}</RowList>
  }

  return (
    <>
      <div className="flex flex-col gap-0.5 px-2 pt-2">
        <NewButton
          repos={repos}
          createWorkspace={createWorkspace}
          shortcut={shortcut('new-workspace')}
        />
        <button
          type="button"
          onClick={() => dispatchCommand('command-palette')}
          className={`${NAV_ITEM} hover:bg-fg/5`}
        >
          <Search className={NAV_ICON} aria-hidden />
          <NavLabel shortcut={shortcut('command-palette')}>Search</NavLabel>
        </button>
        <NavEntries entries={navEntries} />
      </div>
      <nav aria-label="Repositories" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {repos.length === 0 && (
          <p className="px-3 pt-4 text-sm text-fg-muted">No repositories yet.</p>
        )}

        {repos.length > 0 && (
          <div className="mt-3 -mx-2 flex items-center gap-0.5 border-t border-border px-5 pt-3 pb-1">
            <h2 className="flex-1 text-sm font-medium text-fg">Workspaces</h2>
            <NewMenu repos={repos} createWorkspace={createWorkspace} />
            <ViewMenu repos={repos} />
          </div>
        )}
        {repos.length > 0 && <GroupSuggestion workspaces={active} />}
        {list}
      </nav>
      <footer className="flex flex-col gap-0.5 border-t border-border p-2">
        {createWorkspace.error && (
          <ErrorBox
            title="Couldn’t create the workspace"
            message={createWorkspace.error.message}
            onDismiss={() => createWorkspace.reset()}
          />
        )}
        {addRepository.needsInit && (
          <InitRepositoryDialog
            path={addRepository.needsInit}
            busy={addRepository.isPending}
            error={addRepository.error?.message}
            onConfirm={(path) => addRepository.init(path)}
            onCancel={addRepository.cancelInit}
          />
        )}
        {addRepository.error && !addRepository.needsInit && (
          <ErrorBox
            title="Couldn’t add the repository"
            message={addRepository.error.message}
            onDismiss={() => addRepository.reset()}
          />
        )}
        {safeMode && (
          <p role="status" className="px-2 py-1 text-xs text-warning">
            Safe mode: extensions and installed themes are off until you reopen Batonstand.
          </p>
        )}
        <button
          type="button"
          onClick={() => select({ kind: 'settings', id: 'claude-code' })}
          aria-current={selection?.kind === 'settings' ? 'page' : undefined}
          className={`${NAV_ITEM} ${selection?.kind === 'settings' ? SELECTED : 'hover:bg-fg/5'}`}
        >
          <Settings className={NAV_ICON} aria-hidden />
          <NavLabel shortcut={shortcut('open-settings')}>Settings</NavLabel>
        </button>
      </footer>
    </>
  )
}

export { InitRepositoryDialog } from './sidebar/InitRepositoryDialog.tsx'
