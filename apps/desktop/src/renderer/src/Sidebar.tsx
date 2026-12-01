import type { Repo, SidebarSection, Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderPlus,
  House,
  Layers,
  ListFilter,
  Pin,
  Plus,
  Puzzle,
  Search,
  Settings,
  Shapes,
  SquareKanban,
  TriangleAlert,
} from 'lucide-react'
import { type DragEvent, type ReactNode, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { useArtifactsEnabled } from './artifacts.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { dispatchCommand } from './commands.ts'
import { useComposerState } from './composer-state.ts'
import { extensionPageId, showExtensionPage, useExtensions } from './extensions.ts'
import { useInstalledPlugins } from './plugins.ts'
import { projectMembers, useNewProject } from './projects.ts'
import type { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import {
  type GroupBy,
  type ShowWorkspaces,
  sortOrderFor,
  useSections,
  useSidebarActions,
  useSidebarUi,
  useSidebarView,
} from './sidebar-data.ts'
import { type RowStatus, rowStatus, splitIcon, timeAgo } from './sidebar-model.ts'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon, useNow } from './workspace-bits.tsx'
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

/** The workspace id being dragged travels under this type. */
const DRAG_TYPE = 'application/x-batonstand-workspace'

const bySortOrder = (a: Workspace, b: Workspace) =>
  a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
const activityTime = (w: Workspace) => w.lastActivityAt ?? w.createdAt

/**
 * The sidebar's grid, as in the settings menu: an icon, then a label, with room around both.
 * Every row's icon and label line up.
 */
const NAV_ITEM = 'flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm'
const SELECTED = 'bg-accent/15'
const NAV_ICON = 'size-4 shrink-0 text-fg-muted'

/** A sidebar item's text and its menu shortcut, on one line however narrow the sidebar is. */
function NavLabel({ shortcut, children }: { shortcut: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-center justify-between gap-1">
      <span className="truncate">{children}</span>
      <kbd className="shrink-0 font-sans text-xs text-fg-muted">{shortcut}</kbd>
    </span>
  )
}

function WorkspaceRow({
  workspace,
  repo,
  sections,
  now,
  onDropBefore,
}: {
  workspace: Workspace
  /** Shown when the grouping doesn't already name the repository. */
  repo?: Repo
  sections: SidebarSection[]
  now: number
  /** Dropping another workspace on this row puts it before this one. */
  onDropBefore?: (id: string) => void
}) {
  const shortcut = useShortcuts()
  const status = rowStatus(workspace)
  const selected = useSelection((state) => state.selection?.id === workspace.id)
  const select = useSelection((state) => state.select)
  const hasDraft = useComposerState((state) =>
    [`workspace:${workspace.id}`, ...workspace.sessionIds].some((key) => state.drafts[key]),
  )
  const { place } = useSidebarActions()
  const [dropTarget, setDropTarget] = useState(false)
  const details = [workspace.branch, workspace.error, ...workspace.warnings].filter(Boolean)
  const busy = workspace.state === 'initializing' || workspace.state === 'setting_up'
  const archived = workspace.state === 'archived'
  const requests = useArchiveRequests.getState()

  return (
    <li
      data-state={workspace.state}
      data-workspace={workspace.name}
      data-status={status}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, workspace.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(event) => {
        if (!onDropBefore || !event.dataTransfer.types.includes(DRAG_TYPE)) return
        event.preventDefault()
        event.stopPropagation()
        setDropTarget(true)
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(event) => {
        setDropTarget(false)
        const id = event.dataTransfer.getData(DRAG_TYPE)
        if (!onDropBefore || !id) return
        event.preventDefault()
        event.stopPropagation()
        if (id !== workspace.id) onDropBefore(id)
      }}
      className={`group/row relative border-t-2 ${dropTarget ? 'border-accent' : 'border-transparent'}`}
    >
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            data-row
            data-id={workspace.id}
            title={details.join('\n')}
            aria-current={selected || undefined}
            onClick={() => select({ kind: 'workspace', id: workspace.id })}
            className={`${NAV_ITEM} ${selected ? SELECTED : 'hover:bg-fg/5'} ${busy || archived ? 'opacity-50' : ''}`}
          >
            {repo && <RepoIcon repo={repo} />}
            <span className="flex size-4 shrink-0 items-center justify-center">
              <StatusIcon status={status} />
            </span>
            <span
              className={`min-w-0 flex-1 truncate ${workspace.unread ? 'font-semibold text-fg' : ''}`}
            >
              {workspace.name}
            </span>
            {workspace.state === 'ready' && workspace.warnings.length > 0 && (
              <span className="shrink-0 text-warning group-hover/row:invisible">
                <TriangleAlert className="size-3.5" role="img" aria-label="Warnings" />
              </span>
            )}
            {hasDraft && (
              <span className="rounded bg-fg/10 px-1 text-[10px] text-fg-muted group-hover/row:invisible">
                Draft
              </span>
            )}
            {workspace.lastActivityAt !== null && (
              <span
                className={`shrink-0 text-xs text-fg-muted ${archived ? '' : 'group-hover/row:invisible'}`}
                data-testid="time-ago"
              >
                {timeAgo(workspace.lastActivityAt, now)}
              </span>
            )}
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={workspace.state === 'initializing'}
              onSelect={() =>
                archived ? requests.restore(workspace.id) : requests.archive(workspace.id)
              }
            >
              {archived ? 'Unarchive' : 'Archive'}
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-border" />
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              onSelect={() => place.mutate({ id: workspace.id, pinned: !workspace.pinned })}
            >
              {workspace.pinned ? 'Unpin' : 'Pin'}
            </ContextMenu.Item>
            <WorkspaceStatusMenu workspace={workspace} />
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className={CONTEXT_ITEM}>
                Move to section
                <ChevronRight className="ml-auto size-3.5" aria-hidden />
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className={CONTEXT_MENU}>
                  {sections.map((section) => (
                    <ContextMenu.Item
                      key={section.id}
                      className={CONTEXT_ITEM}
                      disabled={section.id === workspace.sectionId && !workspace.pinned}
                      onSelect={() =>
                        place.mutate({ id: workspace.id, pinned: false, sectionId: section.id })
                      }
                    >
                      {section.icon} {section.name}
                    </ContextMenu.Item>
                  ))}
                  {sections.length === 0 && (
                    <ContextMenu.Item className={CONTEXT_ITEM} disabled>
                      No sections yet
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Separator className="my-1 h-px bg-border" />
                  <ContextMenu.Item
                    className={CONTEXT_ITEM}
                    disabled={!workspace.sectionId}
                    onSelect={() => place.mutate({ id: workspace.id, sectionId: null })}
                  >
                    Remove from section
                  </ContextMenu.Item>
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {!archived && workspace.state !== 'initializing' && (
        <button
          type="button"
          aria-label={`Archive ${workspace.name}`}
          title={`Archive workspace (${shortcut('archive-workspace')})`}
          onClick={() => requests.archive(workspace.id)}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover/row:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
        >
          <Archive className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  )
}

/** A list that accepts dropped workspaces (pinned, a section, or the main list). */
function DropList({
  label,
  onDrop,
  children,
  empty,
}: {
  label: string
  onDrop: (id: string) => void
  children: ReactNode
  /** Shown when there are no rows. */
  empty?: string
}) {
  const [over, setOver] = useState(false)
  const accept = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
    event.preventDefault()
    setOver(true)
  }
  return (
    <ul
      aria-label={label}
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={() => setOver(false)}
      // Capture: a row that takes the drop stops it bubbling, but the highlight must still go.
      onDropCapture={() => setOver(false)}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(DRAG_TYPE)
        if (!id) return
        event.preventDefault()
        onDrop(id)
      }}
      className={`min-h-2 rounded-md ${over ? 'bg-accent/10' : ''}`}
    >
      {children}
      {empty && (
        <li className="px-3 py-1.5 text-xs text-fg-muted" data-testid="drop-hint">
          {empty}
        </li>
      )}
    </ul>
  )
}

function GroupHeader({
  open,
  onToggle,
  children,
  actions,
}: {
  open: boolean
  onToggle: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="group flex items-center gap-1 px-3 pt-5 pb-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium text-fg-muted hover:text-fg"
      >
        {open ? (
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        ) : (
          <ChevronRight className="size-3 shrink-0" aria-hidden />
        )}
        <span className="truncate">{children}</span>
      </button>
      {actions}
    </div>
  )
}

/** A small inline text field: ↵ saves, Esc cancels, leaving it saves what's there. */
function NameInput({
  label,
  initial = '',
  onDone,
}: {
  label: string
  initial?: string
  onDone: (text: string | null) => void
}) {
  const [text, setText] = useState(initial)
  return (
    <input
      aria-label={label}
      // biome-ignore lint/a11y/noAutofocus: shown because the user asked to name something
      autoFocus
      value={text}
      placeholder="🐛 Section name"
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setText('')
          onDone(null)
        }
      }}
      onBlur={() => onDone(text.trim() || null)}
      className="mx-1 mt-4 w-[calc(100%-0.5rem)] rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text"
    />
  )
}

function SectionGroup({
  section,
  workspaces,
  sections,
  repos,
  now,
}: {
  section: SidebarSection
  workspaces: Workspace[]
  sections: SidebarSection[]
  repos: Repo[]
  now: number
}) {
  const { place, updateSection, deleteSection } = useSidebarActions()
  const [renaming, setRenaming] = useState(false)
  const moveInto = (id: string, before?: string) =>
    place.mutate({
      id,
      pinned: false,
      sectionId: section.id,
      sortOrder: sortOrderFor(workspaces, id, before),
    })
  return (
    <section aria-label={`Section ${section.name}`} data-section={section.name}>
      {renaming ? (
        <NameInput
          label="Section name"
          initial={`${section.icon ? `${section.icon} ` : ''}${section.name}`}
          onDone={(text) => {
            setRenaming(false)
            if (!text) return
            const { name, icon } = splitIcon(text)
            updateSection.mutate({ id: section.id, name, icon: icon ?? null })
          }}
        />
      ) : (
        <GroupHeader
          open={!section.collapsed}
          onToggle={() => updateSection.mutate({ id: section.id, collapsed: !section.collapsed })}
          actions={
            <Menu.Root modal={false}>
              <Menu.Trigger
                aria-label={`${section.name} options`}
                className="rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 focus-visible:opacity-100 data-[state=open]:opacity-100"
              >
                <Ellipsis className="size-3.5" aria-hidden />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content align="end" className={CONTEXT_MENU}>
                  <Menu.Item className={CONTEXT_ITEM} onSelect={() => setRenaming(true)}>
                    Rename
                  </Menu.Item>
                  <Menu.Item
                    className={CONTEXT_ITEM}
                    onSelect={() => deleteSection.mutate(section.id)}
                  >
                    Delete section
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          }
        >
          {section.icon && <span className="mr-1">{section.icon}</span>}
          {section.name}
        </GroupHeader>
      )}
      {!section.collapsed && (
        <DropList
          label={`Workspaces in section ${section.name}`}
          onDrop={(id) => moveInto(id)}
          empty={workspaces.length === 0 ? 'Drag a workspace here' : undefined}
        >
          {workspaces.map((workspace) => (
            <WorkspaceRow
              key={workspace.id}
              workspace={workspace}
              repo={repos.find((r) => r.id === workspace.repoId)}
              sections={sections}
              now={now}
              onDropBefore={(id) => moveInto(id, workspace.id)}
            />
          ))}
        </DropList>
      )}
    </section>
  )
}

function ViewMenu({ repos }: { repos: Repo[] }) {
  const view = useSidebarView()
  const radio = (value: string, label: string) => (
    <Menu.RadioItem key={value} value={value} className={`${CONTEXT_ITEM} pl-6`}>
      <Menu.ItemIndicator className="absolute left-2">
        <Check className="size-3.5" aria-hidden />
      </Menu.ItemIndicator>
      {label}
    </Menu.RadioItem>
  )
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        aria-label="View options"
        className="rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <ListFilter className="size-3.5" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" className={CONTEXT_MENU}>
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Group by</Menu.Label>
          <Menu.RadioGroup
            value={view.groupBy}
            onValueChange={(groupBy) => view.set({ groupBy: groupBy as GroupBy })}
          >
            {radio('project', 'Repository')}
            {radio('status', 'Status')}
            {radio('none', 'None')}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Sort by</Menu.Label>
          <Menu.RadioGroup
            value={view.sortBy}
            onValueChange={(sortBy) => view.set({ sortBy: sortBy as 'updated' | 'created' })}
          >
            {radio('updated', 'Updated')}
            {radio('created', 'Created')}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Show</Menu.Label>
          <Menu.RadioGroup
            value={view.show}
            onValueChange={(show) => view.set({ show: show as ShowWorkspaces })}
          >
            {radio('active', 'Active')}
            {radio('archived', 'Archived')}
            {radio('all', 'All')}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Filter by repository</Menu.Label>
          <Menu.RadioGroup
            value={view.project ?? 'all'}
            onValueChange={(project) => view.set({ project: project === 'all' ? null : project })}
          >
            {radio('all', 'All repositories')}
            {repos.map((repo) => radio(repo.id, repo.name))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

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
 * The left sidebar: pinned workspaces, custom sections, then the rest grouped
 * by project, status or not at all. Rows drag into Pinned, a section or back to the list.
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
  const sections = useSections().data ?? []
  const view = useSidebarView()
  const workspaces =
    view.show === 'active' ? active : view.show === 'archived' ? archived : [...active, ...archived]
  const { place, createSection } = useSidebarActions()
  const { creatingSection, setCreatingSection } = useSidebarUi()
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const toggle = (key: string) => setCollapsed((state) => ({ ...state, [key]: !state[key] }))
  const now = useNow()

  const sectionIds = new Set(sections.map((s) => s.id))
  const pinned = workspaces.filter((w) => w.pinned).sort(bySortOrder)
  const inSection = (id: string) =>
    workspaces.filter((w) => !w.pinned && w.sectionId === id).sort(bySortOrder)
  const rest = workspaces
    .filter((w) => !w.pinned && !(w.sectionId && sectionIds.has(w.sectionId)))
    .filter((w) => !view.project || w.repoId === view.project)
    .sort((a, b) =>
      view.sortBy === 'created' ? b.createdAt - a.createdAt : activityTime(b) - activityTime(a),
    )
  const repoOf = (w: Workspace) => repos.find((r) => r.id === w.repoId)
  const toMainList = (id: string) => place.mutate({ id, pinned: false, sectionId: null })
  const pinAt = (id: string, before?: string) =>
    place.mutate({ id, pinned: true, sectionId: null, sortOrder: sortOrderFor(pinned, id, before) })
  const row = (workspace: Workspace, showRepo: boolean, onDropBefore?: (id: string) => void) => (
    <WorkspaceRow
      key={workspace.id}
      workspace={workspace}
      repo={showRepo ? repoOf(workspace) : undefined}
      sections={sections}
      now={now}
      onDropBefore={onDropBefore}
    />
  )

  let list: ReactNode
  if (view.groupBy === 'project') {
    list = (
      <ul className="flex flex-col gap-3">
        {repos
          .filter((repo) => !view.project || repo.id === view.project)
          .map((repo) => (
            <li key={repo.id} data-repo={repo.name}>
              <div
                title={
                  repo.kind === 'project'
                    ? projectMembers(repo, repos)
                        .map((member) => member.name)
                        .join(', ')
                    : repo.rootPath
                }
                className={`group flex items-center gap-1 rounded-lg pr-2 text-sm ${selection?.id === repo.id ? SELECTED : 'hover:bg-fg/5'}`}
              >
                <button
                  type="button"
                  aria-current={selection?.id === repo.id || undefined}
                  onClick={() => select({ kind: 'repo', id: repo.id })}
                  className="flex min-w-0 flex-1 items-baseline gap-2 rounded-lg px-3 py-1.5 text-left"
                >
                  <span className="truncate font-medium">{repo.name}</span>
                  {/* Gives way to the name, which matters more. */}
                  <span className="shrink-[100] truncate text-xs text-fg-muted">
                    {repo.kind === 'project' ? 'project' : repo.defaultBranch}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`New workspace in ${repo.name}`}
                  title="New workspace"
                  disabled={createWorkspace.isPending}
                  onClick={() =>
                    createWorkspace.mutate(repo.id, {
                      onSuccess: (workspace) => select({ kind: 'workspace', id: workspace.id }),
                    })
                  }
                  className="rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
              </div>
              <DropList label={`Workspaces in ${repo.name}`} onDrop={toMainList}>
                {rest.filter((w) => w.repoId === repo.id).map((w) => row(w, false))}
              </DropList>
            </li>
          ))}
      </ul>
    )
  } else if (view.groupBy === 'status') {
    list = STATUS_GROUPS.map((group) => {
      const members = rest.filter((w) => group.statuses.includes(rowStatus(w)))
      if (members.length === 0) return null
      return (
        <section key={group.title} aria-label={group.title}>
          <GroupHeader open={!collapsed[group.title]} onToggle={() => toggle(group.title)}>
            {group.title} · {members.length}
          </GroupHeader>
          {!collapsed[group.title] && (
            <DropList label={`Workspaces: ${group.title}`} onDrop={toMainList}>
              {members.map((w) => row(w, true))}
            </DropList>
          )}
        </section>
      )
    })
  } else {
    list = (
      <DropList label="Workspaces" onDrop={toMainList}>
        {rest.map((w) => row(w, true))}
      </DropList>
    )
  }

  return (
    <>
      <div className="flex flex-col gap-0.5 px-2">
        <button
          type="button"
          onClick={() => dispatchCommand('command-palette')}
          className={`${NAV_ITEM} hover:bg-fg/5`}
        >
          <Search className={NAV_ICON} aria-hidden />
          <NavLabel shortcut={shortcut('command-palette')}>Search</NavLabel>
        </button>
        {(
          [
            ['home', House, 'Home', shortcut('open-home')],
            ['dashboard', SquareKanban, 'Dashboard', ''],
            ...(artifactsOn ? ([['artifacts', Shapes, 'Artifacts', '']] as const) : []),
          ] as const
        ).map(([kind, Icon, title, keys]) => (
          <button
            key={kind}
            type="button"
            onClick={() => select({ kind })}
            aria-current={selection?.kind === kind ? 'page' : undefined}
            className={`${NAV_ITEM} ${selection?.kind === kind ? SELECTED : 'hover:bg-fg/5'}`}
          >
            <Icon className={NAV_ICON} aria-hidden />
            <NavLabel shortcut={keys}>{title}</NavLabel>
          </button>
        ))}
        {extensionPages.map(({ name, page }) => {
          const id = extensionPageId(name, page.id)
          const current = selection?.kind === 'extension' && selection.id === id
          const Icon = (page.icon && EXTENSION_ICONS[page.icon]) || Puzzle
          return (
            <button
              key={id}
              type="button"
              title={`From ${name}`}
              onClick={() => showExtensionPage(name, page.id)}
              aria-current={current ? 'page' : undefined}
              className={`${NAV_ITEM} ${current ? SELECTED : 'hover:bg-fg/5'}`}
            >
              <Icon className={NAV_ICON} aria-hidden />
              <NavLabel shortcut="">{page.title}</NavLabel>
            </button>
          )
        })}
      </div>
      <nav aria-label="Repositories" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {repos.length === 0 && (
          <p className="px-3 pt-4 text-sm text-fg-muted">No repositories yet.</p>
        )}
        {workspaces.length > 0 && (
          <section aria-label="Pinned">
            <GroupHeader open={!collapsed.pinned} onToggle={() => toggle('pinned')}>
              <Pin className="mr-1 inline size-3" aria-hidden />
              Pinned
            </GroupHeader>
            {!collapsed.pinned && (
              <DropList
                label="Pinned workspaces"
                onDrop={(id) => pinAt(id)}
                empty={pinned.length === 0 ? 'Drag a workspace here to pin it' : undefined}
              >
                {pinned.map((w) => row(w, true, (id) => pinAt(id, w.id)))}
              </DropList>
            )}
          </section>
        )}
        {sections.map((section) => (
          <SectionGroup
            key={section.id}
            section={section}
            workspaces={inSection(section.id)}
            sections={sections}
            repos={repos}
            now={now}
          />
        ))}
        {creatingSection ? (
          <NameInput
            label="New section name"
            onDone={(text) => {
              setCreatingSection(false)
              if (text) createSection.mutate(splitIcon(text))
            }}
          />
        ) : (
          workspaces.length > 0 && (
            <button
              type="button"
              onClick={() => setCreatingSection(true)}
              className={`${NAV_ITEM} mt-3 text-fg-muted hover:bg-fg/5 hover:text-fg`}
            >
              <Plus className={NAV_ICON} aria-hidden />
              New section
            </button>
          )
        )}
        {repos.length > 0 && (
          <div className="flex items-center px-3 pt-5 pb-1.5">
            <h2 className="flex-1 text-xs font-medium text-fg-muted">Workspaces</h2>
            <ViewMenu repos={repos} />
          </div>
        )}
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
        <button
          type="button"
          disabled={addRepository.isPending}
          onClick={() => addRepository.mutate()}
          className={`${NAV_ITEM} hover:bg-fg/5 disabled:opacity-60`}
        >
          <FolderPlus className={NAV_ICON} aria-hidden />
          <NavLabel shortcut={shortcut('add-repository')}>
            {addRepository.isPending ? 'Adding…' : 'Add repository'}
          </NavLabel>
        </button>
        {/* Of use once there are two repositories to group. */}
        {repos.filter((repo) => repo.kind === 'repository').length > 1 && (
          <button
            type="button"
            onClick={() => useNewProject.getState().setOpen(true)}
            className={`${NAV_ITEM} hover:bg-fg/5`}
          >
            <Layers className={NAV_ICON} aria-hidden />
            <NavLabel shortcut="">New project</NavLabel>
          </button>
        )}
      </footer>
    </>
  )
}

/** A picked folder isn't a git repository: offer to make it one. */
function InitRepositoryDialog({
  path,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  path: string
  busy: boolean
  error?: string
  onConfirm: (path: string) => void
  onCancel: () => void
}) {
  const name = path.split('/').filter(Boolean).pop() ?? path
  return (
    <ConfirmDialog
      title="Not a git repository"
      confirmLabel={busy ? 'Creating…' : 'Create repository'}
      busy={busy}
      error={error}
      onConfirm={() => onConfirm(path)}
      onCancel={onCancel}
    >
      <p>
        “{name}” isn’t a git repository. Batonstand needs one: each workspace is a git worktree on
        its own branch.
      </p>
      <p className="text-fg-muted">
        Create one here? This runs <code>git init</code> in{' '}
        <span className="break-all">{path}</span> and commits the files in it as the first commit.
        Files a <code>.gitignore</code> leaves out aren’t committed, so add one first if the folder
        holds secrets or build output.
      </p>
    </ConfirmDialog>
  )
}
