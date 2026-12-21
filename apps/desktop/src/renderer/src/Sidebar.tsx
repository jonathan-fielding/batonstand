import type { Change, Repo, SidebarGroup, SidebarSection, Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderPlus,
  GitBranchPlus,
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
import { type DragEvent, type KeyboardEvent, type ReactNode, useRef, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { useArtifactsEnabled } from './artifacts.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useChanges } from './changes.ts'
import { dispatchCommand } from './commands.ts'
import { useComposerState } from './composer-state.ts'
import { extensionPageId, showExtensionPage, useExtensions } from './extensions.ts'
import { gitHubName } from './GitActions.tsx'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { useInstalledPlugins } from './plugins.ts'
import { projectMembers, useNewProject } from './projects.ts'
import { removeLabel, useRemoveRequest } from './RemoveRepository.tsx'
import type { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import {
  type GroupBy,
  type ShowWorkspaces,
  sortOrderFor,
  useGroups,
  useSections,
  useSidebarActions,
  useSidebarLayout,
  useSidebarUi,
  useSidebarView,
} from './sidebar-data.ts'
import {
  groupRepos,
  moveNav,
  orderNav,
  type RowStatus,
  rowStatus,
  splitIcon,
  timeAgo,
} from './sidebar-model.ts'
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

/** The workspace id being dragged travels under this type. */
const DRAG_TYPE = 'application/x-batonstand-workspace'
/** And a repository's or project's id (Groups layout) under this one. */
const REPO_DRAG_TYPE = 'application/x-batonstand-repo'
/** And an item under Home, by its id. */
const NAV_DRAG_TYPE = 'application/x-batonstand-nav'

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

/** An item under Home that the user can put in order. */
interface NavEntry {
  id: string
  title: string
  Icon: typeof Puzzle
  tooltip?: string
  current: boolean
  open: () => void
}

/** The items under Home. They drag into order, or move with their context menu. */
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
  sections,
  now,
  onDropBefore,
  placeable = true,
}: {
  workspace: Workspace
  /** Shown when the grouping doesn't already name the repository. */
  repo?: Repo
  sections: SidebarSection[]
  now: number
  /** Dropping another workspace on this row puts it before this one. */
  onDropBefore?: (id: string) => void
  /** Can be pinned and moved into sections; not in the Groups layout, which shows neither. */
  placeable?: boolean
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
      draggable={placeable}
      onDragStart={(event) => {
        if (!placeable) return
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
            {placeable && (
              <ContextMenu.Item
                className={CONTEXT_ITEM}
                onSelect={() => place.mutate({ id: workspace.id, pinned: !workspace.pinned })}
              >
                {workspace.pinned ? 'Unpin' : 'Pin'}
              </ContextMenu.Item>
            )}
            <WorkspaceStatusMenu workspace={workspace} />
            {placeable && (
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
            )}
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

/** A list that accepts dropped workspaces: pinned, a section, or the main list. */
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

/** The workspaces under the change each is part of, a header on every change. */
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
  const groups = changes
    .map((change) => ({
      change,
      members: workspaces.filter((w) => w.changeId === change.id),
    }))
    .filter((g) => g.members.length > 0)
  const known = new Set(changes.map((c) => c.id))
  const loose = workspaces.filter((w) => !known.has(w.changeId))
  return (
    <ul className="flex flex-col gap-1">
      {groups.map(({ change, members }) => (
        <li key={change.id} data-change={change.id}>
          <GroupHeader open={!collapsed[change.id]} onToggle={() => toggle(change.id)}>
            <span className="truncate">{change.title}</span>
            {members.length > 1 && ` · ${members.length}`}
          </GroupHeader>
          {!collapsed[change.id] && (
            <ul aria-label={`Workspaces in ${change.title}`} className="flex flex-col gap-0.5">
              {members.map(row)}
            </ul>
          )}
        </li>
      ))}
      {loose.length > 0 && <ul aria-label="Workspaces">{loose.map(row)}</ul>}
    </ul>
  )
}

function GroupHeader({
  open,
  onToggle,
  children,
  actions,
  prominent = false,
}: {
  open: boolean
  onToggle: () => void
  children: ReactNode
  actions?: ReactNode
  /** A group of repositories, which the repositories below belong to: bigger and darker. */
  prominent?: boolean
}) {
  return (
    <div
      className={`group flex items-center gap-1 px-3 ${prominent ? 'pt-6 pb-2' : 'pt-5 pb-1.5'}`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`flex min-w-0 flex-1 items-center text-left hover:text-fg ${prominent ? 'gap-1.5 text-sm font-semibold text-fg/90' : 'gap-1 text-xs font-medium text-fg-muted'}`}
      >
        {open ? (
          <ChevronDown className={`shrink-0 ${prominent ? 'size-3.5' : 'size-3'}`} aria-hidden />
        ) : (
          <ChevronRight className={`shrink-0 ${prominent ? 'size-3.5' : 'size-3'}`} aria-hidden />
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

/** A repository's or project's row: its name, default branch, and a new workspace button. */
function RepoHeader({
  repo,
  repos,
  createWorkspace,
  roomy = false,
  menu,
}: {
  repo: Repo
  repos: Repo[]
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  /** In the Groups layout: taller, and the name stands out from its workspaces below. */
  roomy?: boolean
  /** More for its context menu, above what every repository has. */
  menu?: ReactNode
}) {
  const { selection, select } = useSelection()
  const gitHub = repo.kind === 'project' ? undefined : gitHubName(repo.remoteUrl)
  const header = (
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
        aria-keyshortcuts="Shift+F10"
        onKeyDown={openMenuByKey}
        onClick={() => select({ kind: 'repo', id: repo.id })}
        className={`flex min-w-0 flex-1 items-baseline gap-2 rounded-lg px-3 text-left ${roomy ? 'py-2' : 'py-1.5'}`}
      >
        <span className={`truncate ${roomy ? 'font-semibold' : 'font-medium'}`}>{repo.name}</span>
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
  )
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{header}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTEXT_MENU}>
          {menu}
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

/**
 * A repository in the Groups layout, with all its workspaces. It drags into a group, or before
 * another repository; its context menu moves it between groups.
 */
function RepoNode({
  repo,
  repos,
  groups,
  workspaces,
  sections,
  now,
  createWorkspace,
  onDropBefore,
}: {
  repo: Repo
  repos: Repo[]
  groups: SidebarGroup[]
  workspaces: Workspace[]
  sections: SidebarSection[]
  now: number
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  /** Dropping another repository on this one puts it before this one. */
  onDropBefore: (id: string) => void
}) {
  const { placeRepo } = useSidebarActions()
  const [dropTarget, setDropTarget] = useState(false)
  return (
    <li
      data-repo={repo.name}
      draggable
      onDragStart={(event) => {
        event.stopPropagation()
        event.dataTransfer.setData(REPO_DRAG_TYPE, repo.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(REPO_DRAG_TYPE)) return
        event.preventDefault()
        event.stopPropagation()
        setDropTarget(true)
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(event) => {
        setDropTarget(false)
        const id = event.dataTransfer.getData(REPO_DRAG_TYPE)
        if (!id) return
        event.preventDefault()
        event.stopPropagation()
        if (id !== repo.id) onDropBefore(id)
      }}
      className={`border-t-2 ${dropTarget ? 'border-accent' : 'border-transparent'}`}
    >
      <RepoHeader
        repo={repo}
        repos={repos}
        createWorkspace={createWorkspace}
        roomy
        menu={
          <>
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className={CONTEXT_ITEM}>
                Move to group
                <ChevronRight className="ml-auto size-3.5" aria-hidden />
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className={CONTEXT_MENU}>
                  {groups.map((group) => (
                    <ContextMenu.Item
                      key={group.id}
                      className={CONTEXT_ITEM}
                      disabled={group.id === repo.groupId}
                      onSelect={() => placeRepo.mutate({ id: repo.id, groupId: group.id })}
                    >
                      {group.icon} {group.name}
                    </ContextMenu.Item>
                  ))}
                  {groups.length === 0 && (
                    <ContextMenu.Item className={CONTEXT_ITEM} disabled>
                      No groups yet
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Separator className="my-1 h-px bg-border" />
                  <ContextMenu.Item
                    className={CONTEXT_ITEM}
                    disabled={!repo.groupId}
                    onSelect={() => placeRepo.mutate({ id: repo.id, groupId: null })}
                  >
                    Remove from group
                  </ContextMenu.Item>
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
            <ContextMenu.Separator className="my-1 h-px bg-border" />
          </>
        }
      />
      {/* Indented under the repository, with a line down its side, so the nesting shows. */}
      {workspaces.length > 0 && (
        <ul
          aria-label={`Workspaces in ${repo.name}`}
          className="mt-0.5 ml-4 flex flex-col gap-0.5 border-l border-border pl-1"
        >
          {workspaces.map((workspace) => (
            <WorkspaceRow
              key={workspace.id}
              workspace={workspace}
              sections={sections}
              now={now}
              placeable={false}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/** Where a repository dropped in a list goes: before `before`, or last. */
const repoSortOrder = (list: readonly Repo[], id: string, before?: string) =>
  sortOrderFor(
    list.map((repo) => ({ id: repo.id, sortOrder: repo.groupSortOrder })),
    id,
    before,
  )

/**
 * A group in the Groups layout, or Other projects: the whole of it, header included, takes a
 * dropped repository, so one can be dropped on a closed group. Dropped on a repository inside,
 * it goes before that one instead (the repository's row takes the drop).
 */
function RepoDropSection({
  label,
  name,
  onDrop,
  children,
}: {
  label: string
  name: string
  onDrop: (id: string) => void
  children: ReactNode
}) {
  const [over, setOver] = useState(false)
  const accept = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(REPO_DRAG_TYPE)) return
    event.preventDefault()
    setOver(true)
  }
  return (
    <section
      aria-label={label}
      data-group={name}
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={(event) => {
        // Moving onto a child leaves this too; only leaving the section counts.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDropCapture={() => setOver(false)}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(REPO_DRAG_TYPE)
        if (!id) return
        event.preventDefault()
        onDrop(id)
      }}
      className={`rounded-lg pb-1 ${over ? 'bg-accent/10' : ''}`}
    >
      {children}
    </section>
  )
}

/**
 * The Groups layout, laid out like Slack's sidebar: the user's groups of repositories, each
 * opening and closing, then the ungrouped ones under Other projects, each repository with all
 * its workspaces. Repositories drag into a group, into Other projects to leave their group, or
 * into place.
 */
function GroupsTree({
  repos,
  workspaces,
  sections,
  now,
  createWorkspace,
}: {
  repos: Repo[]
  workspaces: Workspace[]
  sections: SidebarSection[]
  now: number
  createWorkspace: ReturnType<typeof useCreateWorkspace>
}) {
  const groups = useGroups().data ?? []
  const view = useSidebarView()
  const { placeRepo, createGroup, updateGroup, deleteGroup } = useSidebarActions()
  const { creatingGroup, setCreatingGroup } = useSidebarUi()
  const [renaming, setRenaming] = useState<string | null>(null)
  const shown = repos.filter((repo) => !view.project || repo.id === view.project)
  const tree = groupRepos(shown, groups)
  const sorted = [...workspaces].sort((a, b) =>
    view.sortBy === 'created' ? b.createdAt - a.createdAt : activityTime(b) - activityTime(a),
  )
  const moveTo = (groupId: string | null, list: Repo[]) => (id: string, before?: string) =>
    placeRepo.mutate({ id, groupId, sortOrder: repoSortOrder(list, id, before) })
  const repoList = (label: string, list: Repo[], groupId: string | null, empty?: string) => (
    <ul
      aria-label={label}
      // Indented under the header, so the nesting shows.
      className={`flex flex-col gap-1.5 ${groups.length > 0 ? 'pl-3' : ''}`}
    >
      {list.map((repo) => (
        <RepoNode
          key={repo.id}
          repo={repo}
          repos={repos}
          groups={groups}
          workspaces={sorted.filter((w) => w.repoId === repo.id)}
          sections={sections}
          now={now}
          createWorkspace={createWorkspace}
          onDropBefore={(id) => moveTo(groupId, list)(id, repo.id)}
        />
      ))}
      {empty && (
        <li className="px-3 py-1.5 text-xs text-fg-muted" data-testid="drop-hint">
          {empty}
        </li>
      )}
    </ul>
  )

  return (
    <>
      {tree.groups.map(({ group, repos: members }) => (
        <RepoDropSection
          key={group.id}
          label={`Group ${group.name}`}
          name={group.name}
          onDrop={moveTo(group.id, members)}
        >
          {renaming === group.id ? (
            <NameInput
              label="Group name"
              placeholder="🗂️ Group name"
              initial={`${group.icon ? `${group.icon} ` : ''}${group.name}`}
              onDone={(text) => {
                setRenaming(null)
                if (!text) return
                const { name, icon } = splitIcon(text)
                updateGroup.mutate({ id: group.id, name, icon: icon ?? null })
              }}
            />
          ) : (
            <GroupHeader
              prominent
              open={!group.collapsed}
              onToggle={() => updateGroup.mutate({ id: group.id, collapsed: !group.collapsed })}
              actions={
                <Menu.Root modal={false}>
                  <Menu.Trigger
                    aria-label={`${group.name} options`}
                    className="rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 focus-visible:opacity-100 data-[state=open]:opacity-100"
                  >
                    <Ellipsis className="size-3.5" aria-hidden />
                  </Menu.Trigger>
                  <Menu.Portal>
                    <Menu.Content align="end" className={CONTEXT_MENU}>
                      <Menu.Item className={CONTEXT_ITEM} onSelect={() => setRenaming(group.id)}>
                        Rename
                      </Menu.Item>
                      <Menu.Item
                        className={CONTEXT_ITEM}
                        onSelect={() => deleteGroup.mutate(group.id)}
                      >
                        Delete group
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Portal>
                </Menu.Root>
              }
            >
              {group.icon && <span className="mr-1">{group.icon}</span>}
              {group.name}
            </GroupHeader>
          )}
          {!group.collapsed &&
            repoList(
              `Repositories in group ${group.name}`,
              members,
              group.id,
              members.length === 0 ? 'Drag a repository here' : undefined,
            )}
        </RepoDropSection>
      ))}
      {creatingGroup && (
        <NameInput
          label="New group name"
          placeholder="🗂️ Group name"
          onDone={(text) => {
            setCreatingGroup(false)
            if (text) createGroup.mutate(splitIcon(text))
          }}
        />
      )}
      {groups.length > 0 ? (
        <RepoDropSection
          label="Other projects"
          name="Other projects"
          onDrop={moveTo(null, tree.ungrouped)}
        >
          <GroupHeader
            prominent
            open={!view.otherCollapsed}
            onToggle={() => view.set({ otherCollapsed: !view.otherCollapsed })}
          >
            Other projects
          </GroupHeader>
          {!view.otherCollapsed && repoList('Ungrouped repositories', tree.ungrouped, null)}
        </RepoDropSection>
      ) : (
        repoList('Ungrouped repositories', tree.ungrouped, null)
      )}
    </>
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
        className="rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <ListFilter className="size-3.5" aria-hidden />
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
                {radio('change', 'Change')}
                {radio('status', 'Status')}
                {radio('none', 'None')}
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
  const layout = useSidebarLayout()
  const sections = useSections().data ?? []
  const view = useSidebarView()
  const workspaces =
    view.show === 'active' ? active : view.show === 'archived' ? archived : [...active, ...archived]
  const { place, createSection } = useSidebarActions()
  const changes = useChanges().data ?? []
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
              <RepoHeader repo={repo} repos={repos} createWorkspace={createWorkspace} />
              <DropList label={`Workspaces in ${repo.name}`} onDrop={toMainList}>
                {rest.filter((w) => w.repoId === repo.id).map((w) => row(w, false))}
              </DropList>
            </li>
          ))}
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
        <button
          type="button"
          onClick={() => useNewChangeDialog.getState().show()}
          className={`${NAV_ITEM} hover:bg-fg/5`}
        >
          <GitBranchPlus className={NAV_ICON} aria-hidden />
          <NavLabel shortcut="">New change</NavLabel>
        </button>
        <button
          type="button"
          onClick={() => select({ kind: 'home' })}
          aria-current={selection?.kind === 'home' ? 'page' : undefined}
          className={`${NAV_ITEM} ${selection?.kind === 'home' ? SELECTED : 'hover:bg-fg/5'}`}
        >
          <House className={NAV_ICON} aria-hidden />
          <NavLabel shortcut={shortcut('open-home')}>Home</NavLabel>
        </button>
        <NavEntries entries={navEntries} />
      </div>
      <nav aria-label="Repositories" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {repos.length === 0 && (
          <p className="px-3 pt-4 text-sm text-fg-muted">No repositories yet.</p>
        )}
        {layout === 'groups' ? (
          <>
            {repos.length > 0 && (
              <div className="flex items-center px-3 pt-5 pb-1.5">
                <h2 className="flex-1 text-xs font-medium text-fg-muted">Projects</h2>
                <button
                  type="button"
                  aria-label="New group"
                  title="New group"
                  onClick={() => useSidebarUi.getState().setCreatingGroup(true)}
                  className="rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
                >
                  <Plus className="size-3.5" aria-hidden />
                </button>
                <ViewMenu repos={repos} groupBy={false} />
              </div>
            )}
            <GroupsTree
              repos={repos}
              workspaces={workspaces}
              sections={sections}
              now={now}
              createWorkspace={createWorkspace}
            />
          </>
        ) : (
          <>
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
          </>
        )}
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
