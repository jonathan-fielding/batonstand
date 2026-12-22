import type { Change, Repo, Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  ListFilter,
  Plus,
  Puzzle,
  Search,
  Settings,
  Shapes,
  SquareKanban,
  TriangleAlert,
} from 'lucide-react'
import { type DragEvent, type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import { useAddWorkspace } from './AddWorkspaceDialog.tsx'
import { useArchiveChange } from './ArchiveChangeDialog.tsx'
import { useArchiveRequests } from './archive-requests.ts'
import { useArtifactsEnabled } from './artifacts.ts'
import { CHANGE_DEFINITION, GroupSuggestion } from './ChangeIntro.tsx'
import { ChangeMenu } from './ChangeMenu.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { readyCount } from './change-state.ts'
import { useChanges } from './changes.ts'
import { dispatchCommand } from './commands.ts'
import { useComposerState } from './composer-state.ts'
import { extensionPageId, showExtensionPage, useExtensions } from './extensions.ts'
import { gitHubName } from './GitActions.tsx'
import { NewButton, NewMenu } from './NewButton.tsx'
import { useInstalledPlugins } from './plugins.ts'
import { removeLabel, useRemoveRequest } from './RemoveRepository.tsx'
import type { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'
import { setupLabel } from './setup-label.ts'
import { useShortcuts } from './shortcuts.ts'
import { type GroupBy, type ShowWorkspaces, useSidebarView } from './sidebar-data.ts'
import { moveNav, orderNav, type RowStatus, rowStatus, timeAgo } from './sidebar-model.ts'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon, useNow } from './workspace-bits.tsx'
import { type useCreateWorkspace, useRenameWorkspace } from './workspaces.ts'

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

/** And an item under Search, by its id. */
const NAV_DRAG_TYPE = 'application/x-batonstand-nav'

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

/** A nav item the user can put in order. */
interface NavEntry {
  id: string
  title: string
  Icon: typeof Puzzle
  tooltip?: string
  current: boolean
  open: () => void
}

/** The nav items. They drag into order, or move with their context menu. */
function NavEntries({ entries }: { entries: NavEntry[] }) {
  const view = useSidebarView()
  /** Where a dragged item would land: before or after this one. */
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const shown = orderNav(entries, view.navOrder)
  const ids = shown.map((entry) => entry.id)
  const move = (moving: string, target: string, after: boolean) =>
    view.set({ navOrder: moveNav(view.navOrder, ids, moving, target, after) })
  const inLowerHalf = (event: DragEvent) => {
    const { top, height } = event.currentTarget.getBoundingClientRect()
    return event.clientY > top + height / 2
  }

  return shown.map(({ id, title, Icon, tooltip, current, open }, index) => {
    const previous = ids[index - 1]
    const next = ids[index + 1]
    const line = drop?.id !== id ? '' : drop.after ? 'after:-bottom-px' : 'after:-top-px'
    return (
      <ContextMenu.Root key={id} modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            draggable
            data-nav={id}
            title={tooltip}
            aria-current={current ? 'page' : undefined}
            aria-keyshortcuts="Shift+F10"
            onKeyDown={openMenuByKey}
            onClick={open}
            onDragStart={(event) => {
              event.dataTransfer.setData(NAV_DRAG_TYPE, id)
              event.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(NAV_DRAG_TYPE)) return
              event.preventDefault()
              setDrop({ id, after: inLowerHalf(event) })
            }}
            onDragLeave={() => setDrop(null)}
            onDragEnd={() => setDrop(null)}
            onDrop={(event) => {
              setDrop(null)
              const moving = event.dataTransfer.getData(NAV_DRAG_TYPE)
              if (!moving) return
              event.preventDefault()
              move(moving, id, inLowerHalf(event))
            }}
            className={`${NAV_ITEM} relative ${current ? SELECTED : 'hover:bg-fg/5'} ${line && `after:absolute after:inset-x-0 after:h-0.5 after:bg-accent ${line}`}`}
          >
            <Icon className={NAV_ICON} aria-hidden />
            <NavLabel shortcut="">{title}</NavLabel>
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={!previous}
              onSelect={() => previous && move(id, previous, false)}
            >
              Move up
            </ContextMenu.Item>
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={!next}
              onSelect={() => next && move(id, next, true)}
            >
              Move down
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    )
  })
}

/** ⇧F10 opens an item's context menu, which a Mac's keyboard otherwise can't. */
function openMenuByKey(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'F10' || !event.shiftKey) return
  event.preventDefault()
  const { left, bottom } = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: left + 24, clientY: bottom }),
  )
}

function WorkspaceRow({
  workspace,
  repo,
  partOf,
  now,
}: {
  workspace: Workspace
  /** Shown when the grouping doesn't already name the repository. */
  repo?: Repo
  /** The change it shares with other workspaces, where the grouping doesn't name it. */
  partOf?: string
  now: number
}) {
  const shortcut = useShortcuts()
  const status = rowStatus(workspace)
  const selected = useSelection((state) => state.selection?.id === workspace.id)
  const select = useSelection((state) => state.select)
  const hasDraft = useComposerState((state) =>
    [`workspace:${workspace.id}`, ...workspace.sessionIds].some((key) => state.drafts[key]),
  )
  const details = [workspace.branch, workspace.error, ...workspace.warnings].filter(Boolean)
  const busy = workspace.state === 'initializing' || workspace.state === 'setting_up'
  const archived = workspace.state === 'archived'
  const requests = useArchiveRequests.getState()
  const rename = useRenameWorkspace()
  const [renaming, setRenaming] = useState(false)
  /** Rename was chosen: the field opens once the menu has closed, so as to keep the focus. */
  const renameNext = useRef(false)
  const rowButton = useRef<HTMLButtonElement>(null)
  const renamed = (text: string | null) => {
    setRenaming(false)
    if (text && text !== workspace.name) rename.mutate({ id: workspace.id, name: text })
    // Back to the row, unless the focus has gone somewhere else.
    setTimeout(() => {
      if (document.activeElement === document.body) rowButton.current?.focus()
    })
  }

  if (renaming) {
    return (
      <li data-state={workspace.state} data-workspace={workspace.name}>
        <NameInput
          label="Workspace name"
          initial={workspace.name}
          placeholder="Workspace name"
          maxLength={100}
          className="w-full"
          onDone={renamed}
        />
      </li>
    )
  }

  return (
    <li
      data-state={workspace.state}
      data-workspace={workspace.name}
      data-status={status}
      className="group/row relative"
    >
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            ref={rowButton}
            type="button"
            data-row
            data-id={workspace.id}
            title={details.join('\n')}
            aria-current={selected || undefined}
            aria-keyshortcuts="Shift+F10"
            onKeyDown={openMenuByKey}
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
            {partOf && (
              <span
                role="img"
                aria-label={`Part of the change ${partOf}`}
                title={`Part of “${partOf}”. ${CHANGE_DEFINITION}`}
                className="shrink-0 text-xs text-accent"
              >
                ◆
              </span>
            )}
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
          <ContextMenu.Content
            className={CONTEXT_MENU}
            onCloseAutoFocus={(event) => {
              if (!renameNext.current) return
              renameNext.current = false
              event.preventDefault()
              setRenaming(true)
            }}
          >
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              onSelect={() => {
                renameNext.current = true
              }}
            >
              Rename
            </ContextMenu.Item>
            {workspace.renamed && (
              <ContextMenu.Item
                className={CONTEXT_ITEM}
                onSelect={() => rename.mutate({ id: workspace.id, name: null })}
              >
                Reset name
              </ContextMenu.Item>
            )}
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
            <ChangeMenu workspace={workspace} />
            <WorkspaceStatusMenu workspace={workspace} />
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

/** A list of workspace rows. */
function RowList({
  label,
  children,
  nested = false,
}: {
  label: string
  children: ReactNode
  /** Under a header that opens and closes: indented, with a line down its side. */
  nested?: boolean
}) {
  return (
    <ul aria-label={label} className={nested ? 'ml-4 border-l border-border pl-1' : 'min-h-2'}>
      {children}
    </ul>
  )
}

/** The workspaces under the change each is part of; one on its own is just a workspace. */
function ChangeList({
  workspaces,
  changes,
  collapsed,
  toggle,
  row,
}: {
  workspaces: Workspace[]
  changes: Change[]
  collapsed: Record<string, boolean>
  toggle: (key: string) => void
  row: (workspace: Workspace) => ReactNode
}) {
  const selectedId = useSelection((state) => state.selection?.id)
  const groups = changes
    .map((change) => ({
      change,
      members: workspaces.filter((w) => w.changeId === change.id),
    }))
    .filter((g) => g.members.length > 0)
  const grouped = new Set(groups.map((g) => g.change.id))
  const loose = workspaces.filter((w) => !grouped.has(w.changeId))
  if (groups.length === 0 && loose.length === 0) {
    return <p className="px-3 pt-2 text-sm text-fg-muted">No workspaces yet. Start one with New.</p>
  }
  return (
    <div className="flex flex-col gap-3 pt-3">
      {groups.length > 0 && (
        <ul aria-label="Changes" className="flex flex-col gap-1">
          {groups.map(({ change, members }) => {
            // A workspace on its own stands for itself: its header opens it.
            const alone = members.length === 1
            const open = !collapsed[change.id]
            const here = selectedId === change.id
            return (
              <li key={change.id} data-change={change.id} data-collapsed={open ? undefined : ''}>
                <div
                  className={`group relative flex items-center rounded-lg ${here ? 'bg-accent/15' : 'hover:bg-fg/5'}`}
                >
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${open ? 'Hide' : 'Show'} the workspaces of ${change.title}`}
                    onClick={() => toggle(change.id)}
                    className="rounded p-1.5 text-fg-muted hover:text-fg"
                  >
                    {open ? (
                      <ChevronDown className="size-3" aria-hidden />
                    ) : (
                      <ChevronRight className="size-3" aria-hidden />
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`Open ${change.title}`}
                    aria-current={here || undefined}
                    onClick={() =>
                      useSelection.getState().select({ kind: 'change', id: change.id })
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-3 text-left text-sm"
                  >
                    <span className="shrink-0 text-accent" title={CHANGE_DEFINITION}>
                      ◆
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate ${members.some((w) => w.unread) ? 'font-semibold' : 'font-medium'}`}
                    >
                      {change.title}
                    </span>
                    {!alone && (
                      <span className="shrink-0 text-xs text-fg-muted group-hover:invisible">
                        {setupLabel(members) ?? `${readyCount(members)}/${members.length}`}
                      </span>
                    )}
                  </button>
                  {!alone && (
                    <>
                      <button
                        type="button"
                        aria-label={`Add a workspace to ${change.title}`}
                        title="Add a workspace"
                        onClick={() => useAddWorkspace.getState().ask(change.id)}
                        className="absolute top-1/2 right-8 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
                      >
                        <Plus className="size-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={`Archive ${change.title}`}
                        title="Archive change"
                        onClick={() => useArchiveChange.getState().ask(change.id)}
                        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
                      >
                        <Archive className="size-3.5" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
                {open && (
                  <ul
                    aria-label={`Workspaces in ${change.title}`}
                    className="ml-4 border-l border-border pl-1"
                  >
                    {members.map(row)}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {loose.length > 0 && <ul aria-label="Workspaces">{loose.map(row)}</ul>}
    </div>
  )
}

/** A small inline text field: ↵ saves, Esc cancels, leaving it saves what's there. */
function NameInput({
  label,
  initial = '',
  placeholder = '🐛 Section name',
  maxLength,
  className = 'mx-1 mt-4 w-[calc(100%-0.5rem)]',
  onDone,
}: {
  label: string
  initial?: string
  placeholder?: string
  maxLength?: number
  /** Its place and width. */
  className?: string
  onDone: (text: string | null) => void
}) {
  const [text, setText] = useState(initial)
  return (
    <input
      aria-label={label}
      // biome-ignore lint/a11y/noAutofocus: shown because the user asked to name something
      autoFocus
      value={text}
      placeholder={placeholder}
      maxLength={maxLength}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setText('')
          onDone(null)
        }
      }}
      onBlur={() => onDone(text.trim() || null)}
      className={`${className} rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text`}
    />
  )
}

/** A repository's row: its name, default branch, and a new workspace button. */
function RepoHeader({
  repo,
  createWorkspace,
  open,
  onToggle,
}: {
  repo: Repo
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  /** A chevron opens and closes the workspaces beneath. */
  open: boolean
  onToggle: () => void
}) {
  const { selection, select } = useSelection()
  const gitHub = gitHubName(repo.remoteUrl)
  const header = (
    <div
      title={repo.rootPath}
      className={`group relative flex items-center rounded-lg text-sm ${selection?.id === repo.id ? SELECTED : 'hover:bg-fg/5'}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} the workspaces of ${repo.name}`}
        onClick={onToggle}
        className="rounded p-1.5 text-fg-muted hover:text-fg"
      >
        {open ? (
          <ChevronDown className="size-3" aria-hidden />
        ) : (
          <ChevronRight className="size-3" aria-hidden />
        )}
      </button>
      <button
        type="button"
        aria-current={selection?.id === repo.id || undefined}
        aria-keyshortcuts="Shift+F10"
        onKeyDown={openMenuByKey}
        onClick={() => select({ kind: 'repo', id: repo.id })}
        className="flex min-w-0 flex-1 items-baseline gap-2 rounded-lg py-1.5 pr-3 text-left"
      >
        <span className="truncate font-medium">{repo.name}</span>
        {/* Gives way to the name, which matters more. */}
        <span className="shrink-[100] truncate text-xs text-fg-muted">{repo.defaultBranch}</span>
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
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
      >
        <Plus className="size-3.5" aria-hidden />
      </button>
    </div>
  )
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{header}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTEXT_MENU}>
          <ContextMenu.Item
            className={CONTEXT_ITEM}
            onSelect={() => select({ kind: 'repo', id: repo.id })}
          >
            Settings
          </ContextMenu.Item>
          {gitHub && (
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              onSelect={() => window.open(`https://github.com/${gitHub}`)}
            >
              Open GitHub repository
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className={CONTEXT_ITEM}
            onSelect={() => useRemoveRequest.getState().ask(repo.id)}
          >
            {removeLabel(repo)}…
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

function ViewMenu({ repos, groupBy = true }: { repos: Repo[]; groupBy?: boolean }) {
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
        className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <ListFilter className="size-4" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" className={CONTEXT_MENU}>
          {groupBy && (
            <>
              <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Group by</Menu.Label>
              <Menu.RadioGroup
                value={view.groupBy}
                onValueChange={(groupBy) => view.set({ groupBy: groupBy as GroupBy })}
              >
                {radio('project', 'Repository')}
                {radio('status', 'Status')}
                {radio('change', 'Change')}
                {radio('none', 'Ungrouped')}
              </Menu.RadioGroup>
              <Menu.Separator className="my-1 h-px bg-border" />
            </>
          )}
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
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'Show'} ${group.title}`}
                  onClick={() => toggle(group.title)}
                  className="rounded p-1.5 text-fg-muted hover:text-fg"
                >
                  {open ? (
                    <ChevronDown className="size-3" aria-hidden />
                  ) : (
                    <ChevronRight className="size-3" aria-hidden />
                  )}
                </button>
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

/** A picked folder isn't a git repository: offer to make it one. */
export function InitRepositoryDialog({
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
