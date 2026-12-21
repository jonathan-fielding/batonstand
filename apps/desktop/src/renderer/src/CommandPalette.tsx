import type { Repo, Workspace } from '@batonstand/protocol'
import { useShellLayout } from '@batonstand/ui'
import { Command } from 'cmdk'
import { ChevronLeft } from 'lucide-react'
import { type KeyboardEvent, useEffect, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { useArtifactsEnabled } from './artifacts.ts'
import { useChatActions, useChats } from './chats.ts'
import { dispatchCommand } from './commands.ts'
import { useCenterTabs, useDiffSettings, useDiffTurn } from './diffs.ts'
import { runExtensionCommand, showExtensionPage, useExtensions } from './extensions.ts'
import { Highlight } from './Highlight.tsx'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { useOpenIn } from './open-in.ts'
import {
  byLastActive,
  cycle,
  matchWorkspace,
  type PaletteItem,
  type PaletteSection,
  rankSections,
  workspaceFields,
} from './palette-model.ts'
import { useNewProject } from './projects.ts'
import { shownPullRequest, usePullRequests } from './pull-requests.ts'
import {
  SEARCH_INPUT,
  SEARCH_ITEM,
  SEARCH_LIST,
  SEARCH_NOTE,
  SearchDialog,
  useListSelection,
} from './SearchDialog.tsx'
import { PAGES } from './SettingsView.tsx'
import { PALETTE_TABS, type PaletteTab, useOverlay } from './search-overlay.ts'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import { useSections, useSidebarActions, useSidebarUi, useSidebarView } from './sidebar-data.ts'
import { useThemeChoice } from './themes.ts'
import { reportUsage } from './usage.ts'

const TABS: Record<PaletteTab, { title: string; placeholder: string }> = {
  all: { title: 'All', placeholder: 'Type a command or search...' },
  workspaces: { title: 'Workspaces', placeholder: 'Search workspaces...' },
  actions: { title: 'Actions', placeholder: 'Search actions...' },
  settings: { title: 'Settings', placeholder: 'Search settings...' },
}

/** How many workspaces the All tab offers before anything is typed. */
const RECENT = 5

const GROUP =
  '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted'

/** Opens a workspace on its chat or whatever it showed last. */
const openWorkspace = (id: string) => useSelection.getState().select({ kind: 'workspace', id })

/** What can be done with the workspace on screen. */
function useWorkspaceItems(
  workspace: Workspace | undefined,
  /** Claude is working, or waiting on an answer, in the chat on screen. */
  busy: boolean,
): PaletteItem[] {
  const shortcut = useShortcuts()
  const pullRequests = usePullRequests(workspace?.id ?? '')
  const sidebar = useSidebarActions()
  if (!workspace || workspace.state === 'archived') return []
  const { id } = workspace
  const pr = shownPullRequest(pullRequests)
  const item = (
    key: string,
    label: string,
    keywords: string,
    run: () => void,
    shortcut?: string,
  ): PaletteItem => ({ id: `workspace:${key}`, label, keywords, run, shortcut })
  const showChanges = (uncommitted: boolean) => {
    useShellLayout.getState().setRightPanel({ collapsed: false })
    useDiffSettings.getState().setPanel(id, 'changes')
    if (uncommitted) {
      useDiffTurn.getState().show(id, undefined)
      useDiffSettings.getState().setScope(id, 'uncommitted')
    }
    if (useCenterTabs.getState().tabs[id] !== 'diff') dispatchCommand('toggle-diff')
  }
  return [
    item(
      'quick-open',
      'Quick open file',
      'find go to',
      () => useOverlay.getState().open('quick-open'),
      shortcut('quick-open'),
    ),
    item(
      'search',
      'Search in files',
      'find grep text',
      () => useOverlay.getState().open('search'),
      shortcut('search-files'),
    ),
    item(
      'changes',
      'Show diff',
      'diff git changes',
      () => showChanges(false),
      shortcut('toggle-diff'),
    ),
    item('uncommitted', 'Show uncommitted edits', 'diff git status changes', () =>
      showChanges(true),
    ),
    item('all-files', 'Show all files', 'tree browse folders', () => {
      useShellLayout.getState().setRightPanel({ collapsed: false })
      useDiffSettings.getState().setPanel(id, 'files')
    }),
    item(
      'new-chat',
      'New chat',
      'tab session',
      () => dispatchCommand('new-chat'),
      shortcut('new-chat'),
    ),
    item(
      'review',
      'Review the diff',
      'ai code review',
      () => dispatchCommand('review'),
      shortcut('review'),
    ),
    item(
      'commit',
      'Commit and push',
      'git',
      () => dispatchCommand('commit-and-push'),
      shortcut('commit-and-push'),
    ),
    ...(pr?.state === 'open'
      ? []
      : [
          item(
            'create-pr',
            'Create pull request',
            'pr github',
            () => dispatchCommand('create-pull-request'),
            shortcut('create-pull-request'),
          ),
        ]),
    ...(pr?.state === 'open'
      ? [
          item(
            'merge-pr',
            'Merge pull request',
            'pr github',
            () => dispatchCommand('merge-pull-request'),
            shortcut('merge-pull-request'),
          ),
          item(
            'fix-errors',
            'Fix errors',
            'checks failing ci',
            () => dispatchCommand('fix-errors'),
            shortcut('fix-errors'),
          ),
        ]
      : []),
    item(
      'pull-latest',
      'Pull latest from target',
      'git update merge rebase target main',
      () => dispatchCommand('pull-latest'),
      shortcut('pull-latest'),
    ),
    ...(pr
      ? [
          item(
            'open-pr',
            'Open pull request',
            `pr github #${pr.number}`,
            () => window.open(pr.url),
            shortcut('open-pull-request'),
          ),
          item('copy-pr', 'Copy pull request URL', 'pr github link', () => {
            void navigator.clipboard.writeText(pr.url)
          }),
        ]
      : []),
    item(
      'model',
      'Choose model and effort',
      'claude opus sonnet haiku thinking',
      () => dispatchCommand('model-picker'),
      shortcut('model-picker'),
    ),
    ...(busy
      ? [
          item(
            'stop',
            'Stop Claude',
            'interrupt cancel chat',
            () => dispatchCommand('stop-chat'),
            shortcut('stop-chat'),
          ),
        ]
      : []),
    item('pin', workspace.pinned ? 'Unpin workspace' : 'Pin workspace', 'sidebar', () =>
      sidebar.place.mutate({ id, pinned: !workspace.pinned }),
    ),
    {
      id: 'workspace:move',
      label: 'Move to section',
      keywords: 'sidebar group',
      page: 'move-to-section',
    },
    item(
      'preview',
      'Open preview',
      'browser localhost web page server',
      () => dispatchCommand('open-localhost'),
      shortcut('open-localhost'),
    ),
    item(
      'archive',
      'Archive workspace',
      'remove close done',
      () => useArchiveRequests.getState().archive(id),
      shortcut('archive-workspace'),
    ),
  ]
}

function usePaletteSections(
  workspace: Workspace | undefined,
  workspaces: Workspace[],
  repos: Repo[],
) {
  const shortcut = useShortcuts()
  const chats = useChats(workspace?.id ?? '')
  const status = chats.active?.status
  const workspaceItems = useWorkspaceItems(
    workspace,
    status === 'running' || status === 'waiting_for_user',
  )
  const chatActions = useChatActions(workspace?.id ?? '')
  const otherApps = useOpenIn(workspace?.id ?? '')
  const artifactsOn = useArtifactsEnabled()
  const extensions = useExtensions().data ?? []
  const layout = () => useShellLayout.getState()
  const theme = useThemeChoice()
  const command = (
    key: string,
    label: string,
    keywords: string,
    run: () => void,
    shortcut?: string,
  ): PaletteItem => ({ id: key, label, keywords, run, shortcut })
  const actions: PaletteItem[] = [
    command(
      'new-workspace',
      'New workspace',
      'create worktree branch',
      () => dispatchCommand('new-workspace'),
      shortcut('new-workspace'),
    ),
    command(
      'new-change',
      'New change across repositories…',
      'create goal several repositories workspaces',
      () => useNewChangeDialog.getState().show(),
    ),
    command(
      'new-workspace-from',
      'New workspace from a pull request, branch or issue',
      'create worktree checkout',
      () => dispatchCommand('new-workspace-from'),
      shortcut('new-workspace-from'),
    ),
    command(
      'zen-mode',
      'Toggle zen mode',
      'focus hide sidebars panels',
      () => dispatchCommand('zen-mode'),
      shortcut('zen-mode'),
    ),
    command('new-section', 'Create section', 'sidebar group', () => {
      layout().setSidebar({ hidden: false })
      useSidebarUi.getState().setCreatingSection(true)
    }),
    command(
      'add-repository',
      'Add repository',
      'add project folder',
      () => dispatchCommand('add-repository'),
      shortcut('add-repository'),
    ),
    command('new-project', 'New project', 'group several repositories workspace', () =>
      useNewProject.getState().setOpen(true),
    ),
    command('toggle-theme', 'Toggle theme', 'light dark appearance colours', theme.toggle),
    command(
      'left-sidebar',
      'Toggle left sidebar',
      'hide show panel',
      () => dispatchCommand('toggle-sidebar'),
      shortcut('toggle-sidebar'),
    ),
    command(
      'right-sidebar',
      'Toggle right sidebar',
      'hide show panel changes terminal',
      () => dispatchCommand('toggle-right-panel'),
      shortcut('toggle-right-panel'),
    ),
    ...extensions.flatMap((extension) =>
      extension.commands.map((one) => ({
        id: `extension:${extension.name}:${one.id}`,
        label: one.title,
        keywords: `${extension.name} extension command`,
        detail: extension.name,
        run: () => runExtensionCommand(extension, one.id),
      })),
    ),
  ]
  const navigation: PaletteItem[] = [
    command(
      'next-attention',
      'Go to next unread',
      'attention waiting chat',
      () => dispatchCommand('next-attention'),
      shortcut('next-attention'),
    ),
    command(
      'settings',
      'Open settings',
      'preferences',
      () => dispatchCommand('open-settings'),
      shortcut('open-settings'),
    ),
    command(
      'back',
      'Go back',
      'previous history',
      () => dispatchCommand('navigate-back'),
      shortcut('navigate-back'),
    ),
    command(
      'forward',
      'Go forward',
      'next history',
      () => dispatchCommand('navigate-forward'),
      shortcut('navigate-forward'),
    ),
    command(
      'shortcuts',
      'Show keyboard shortcuts',
      'keys help bindings',
      () => dispatchCommand('shortcuts-help'),
      shortcut('shortcuts-help'),
    ),
    command(
      'restart-onboarding',
      'Restart onboarding',
      'introduction welcome first run intro',
      () => dispatchCommand('show-introduction'),
    ),
    command(
      'home',
      'Go to Home',
      'all workspaces list',
      () => dispatchCommand('open-home'),
      shortcut('open-home'),
    ),
    command('dashboard', 'Open Dashboard', 'kanban board status', () =>
      useSelection.getState().select({ kind: 'dashboard' }),
    ),
    ...(artifactsOn
      ? [
          command('artifacts', 'Open Artifacts', 'pages diagrams published', () =>
            useSelection.getState().select({ kind: 'artifacts' }),
          ),
        ]
      : []),
    command('archived', 'View archived workspaces', 'archive history', () => {
      layout().setSidebar({ hidden: false })
      useSidebarView.getState().set({ show: 'archived' })
    }),
    ...extensions.flatMap((extension) =>
      extension.pages.map((page) => ({
        id: `extension-page:${extension.name}:${page.id}`,
        label: `Open ${page.title}`,
        keywords: `${extension.name} extension page`,
        detail: extension.name,
        run: () => showExtensionPage(extension.name, page.id),
      })),
    ),
  ]
  const settings: PaletteItem[] = [
    ...PAGES.map((page) => ({
      id: `settings:${page.id}`,
      label: `${page.title} settings`,
      keywords: page.keywords,
      run: () => useSelection.getState().select({ kind: 'settings', id: page.id }),
    })),
    ...repos.map((repo) => ({
      id: `repo:${repo.id}`,
      label: `${repo.name} repository settings`,
      keywords: 'project scripts setup run archive',
      run: () => useSelection.getState().select({ kind: 'repo', id: repo.id }),
    })),
  ]
  const recent: PaletteItem[] = [...workspaces]
    .sort(byLastActive)
    .filter((w) => w.id !== workspace?.id)
    .map((w) => ({
      id: `open:${w.id}`,
      label: w.name,
      keywords: `${w.branch} ${repos.find((r) => r.id === w.repoId)?.name ?? ''} workspace`,
      detail: repos.find((r) => r.id === w.repoId)?.name,
      run: () => openWorkspace(w.id),
    }))
  const chatItems: PaletteItem[] =
    workspace && workspace.state !== 'archived'
      ? chats.open.map((chat) => ({
          id: `chat:${chat.id}`,
          label: chat.title ?? 'New chat',
          keywords: 'chat tab session',
          run: () => chatActions.select(chat.id),
        }))
      : []
  const openIn: PaletteItem[] =
    workspace && workspace.state !== 'archived'
      ? otherApps.apps.map((app) => ({
          id: `open-in:${app.id}`,
          label: `Open in ${app.name}`,
          keywords: `${app.kind} app external`,
          run: () => void otherApps.open(app),
          shortcut: app.id === otherApps.preferred?.id ? shortcut('open-in') : undefined,
        }))
      : []
  const section = (id: string, title: string, keywords: string, items: PaletteItem[]) => ({
    id,
    title,
    keywords,
    items,
  })
  return {
    recent: section('recent', 'Recent workspaces', 'workspace open switch', recent),
    workspace: section(
      'workspace',
      'Workspace actions',
      'file search changes diff git pull request pr archive chat review commit',
      workspaceItems,
    ),
    actions: section(
      'actions',
      'Actions',
      'new create add toggle sidebar theme workspace repository',
      actions,
    ),
    navigation: section('navigation', 'Navigation', 'go open next settings archive', navigation),
    settings: section('settings', 'Settings', 'settings preferences', settings),
    openIn: section('open-in', 'Open in', 'open editor terminal finder app', openIn),
    chats: section('chats', 'Chats in this workspace', 'chat tab session', chatItems),
  }
}

/** One command's row. */
function Item({ item, onSelect }: { item: PaletteItem; onSelect: (item: PaletteItem) => void }) {
  return (
    <Command.Item value={item.id} onSelect={() => onSelect(item)} className={SEARCH_ITEM}>
      <span className="truncate">{item.label}</span>
      {item.detail && <span className="truncate text-xs text-fg-muted">{item.detail}</span>}
      {item.shortcut && <kbd className="ml-auto text-xs text-fg-muted">{item.shortcut}</kbd>}
    </Command.Item>
  )
}

/** The Workspaces tab's rows: those the words match, with the archived apart. */
function findWorkspaces({
  query,
  project,
  workspaces,
  archived,
  repos,
}: {
  query: string
  project: string
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const found = (list: Workspace[]) =>
    [...list]
      .sort(byLastActive)
      .filter((w) => !project || w.repoId === project)
      .flatMap((w) => {
        const fields = workspaceFields(w, repos.find((r) => r.id === w.repoId)?.name ?? '')
        const ranges = matchWorkspace(fields, query)
        return ranges ? [{ id: w.id, fields, ranges }] : []
      })
  return [
    { title: 'Workspaces', rows: found(workspaces) },
    { title: 'Archived', rows: found(archived) },
  ].filter((group) => group.rows.length > 0)
}

/** The Workspaces tab: every workspace, found by the words in it. */
function WorkspaceResults({
  groups,
  typed,
  onOpen,
}: {
  groups: ReturnType<typeof findWorkspaces>
  typed: boolean
  onOpen: (id: string) => void
}) {
  if (groups.length === 0) return <p className={SEARCH_NOTE}>No matching workspaces</p>
  return groups.map((group) => (
    <Command.Group key={group.title} heading={group.title} className={GROUP}>
      {group.rows.map(({ id, fields, ranges }) => (
        <Command.Item
          key={id}
          value={`open:${id}`}
          onSelect={() => onOpen(id)}
          className={SEARCH_ITEM}
        >
          <span className="shrink-0">
            <Highlight text={fields.name} ranges={typed ? ranges.name : undefined} />
          </span>
          {(['branch', 'directory', 'repository', 'pullRequests'] as const).map(
            (field) =>
              fields[field] &&
              // The folder is usually named like the workspace.
              (field !== 'directory' || fields.directory !== fields.name) && (
                <span key={field} data-field={field} className="truncate text-xs text-fg-muted">
                  <Highlight text={fields[field]} ranges={typed ? ranges[field] : undefined} />
                </span>
              ),
          )}
        </Command.Item>
      ))}
    </Command.Group>
  ))
}

/** ⌘K: commands, workspaces and settings, found by typing. */
export function CommandPalette({
  workspace,
  workspaces,
  archived,
  repos,
}: {
  /** The one on screen. */
  workspace: Workspace | undefined
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const close = useOverlay((s) => s.close)
  useEffect(() => reportUsage('commandPalette'), [])
  const [tab, setTab] = useState<PaletteTab>('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState<'move-to-section'>()
  const [project, setProject] = useState('')
  const sections = usePaletteSections(workspace, workspaces, repos)
  const sidebarSections = useSections().data ?? []
  const { place } = useSidebarActions()

  /** Closes first, so the action finds the window as it was. */
  const then = (run: () => void) => {
    close()
    setTimeout(run, 0)
  }
  const select = (item: PaletteItem) => {
    if (item.page) {
      setPage(item.page)
      setQuery('')
    } else if (item.run) then(item.run)
  }

  const moveItems: PaletteItem[] =
    page === 'move-to-section' && workspace
      ? [
          ...sidebarSections.map((s) => ({
            id: `section:${s.id}`,
            label: `${s.icon ? `${s.icon} ` : ''}${s.name}`,
            run: () => place.mutate({ id: workspace.id, pinned: false, sectionId: s.id }),
          })),
          ...(workspace.sectionId
            ? [
                {
                  id: 'section:none',
                  label: 'Remove from section',
                  run: () => place.mutate({ id: workspace.id, sectionId: null }),
                },
              ]
            : []),
        ]
      : []
  const byTab: Record<Exclude<PaletteTab, 'workspaces'>, PaletteSection[]> = {
    all: [
      // Before anything is typed, only the latest few.
      query.trim()
        ? { ...sections.recent, title: 'Workspaces' }
        : { ...sections.recent, items: sections.recent.items.slice(0, RECENT) },
      sections.workspace,
      sections.actions,
      sections.navigation,
      sections.settings,
      sections.openIn,
      sections.chats,
    ],
    actions: [sections.workspace, sections.actions, sections.navigation, sections.openIn],
    settings: [sections.settings],
  }
  const shown = page
    ? rankSections(
        [{ id: 'page', title: 'Move to section', keywords: '', items: moveItems }],
        query,
      )
    : tab === 'workspaces'
      ? []
      : rankSections(byTab[tab], query)

  const found =
    !page && tab === 'workspaces'
      ? findWorkspaces({ query, project, workspaces, archived, repos })
      : []
  const selection = useListSelection([
    ...found.flatMap((group) => group.rows.map((row) => `open:${row.id}`)),
    ...shown.flatMap((section) => section.items.map((item) => item.id)),
  ])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab') {
      event.preventDefault()
      if (!page) setTab(cycle(PALETTE_TABS, tab, event.shiftKey ? -1 : 1))
    } else if (page && (event.key === 'Escape' || (event.key === 'Backspace' && !query))) {
      // Back to the commands, not out of the palette.
      event.preventDefault()
      setPage(undefined)
      setQuery('')
    }
  }

  return (
    <SearchDialog label="Command palette" testId="command-palette-dialog" onClose={close}>
      <Command
        label="Command palette"
        shouldFilter={false}
        loop
        onKeyDown={onKeyDown}
        {...selection}
      >
        {page && (
          <button
            type="button"
            onClick={() => setPage(undefined)}
            className="flex items-center gap-1 px-3 pt-2 text-xs text-fg-muted hover:text-fg"
          >
            <ChevronLeft className="size-3" aria-hidden />
            Back
          </button>
        )}
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder={page ? 'Move to section...' : TABS[tab].placeholder}
          className={SEARCH_INPUT}
        />
        {!page && (
          <div className="flex items-center gap-1 border-b border-border px-2 py-1 text-xs">
            <div role="tablist" aria-label="Search" className="flex gap-1">
              {PALETTE_TABS.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  tabIndex={-1}
                  onClick={() => setTab(name)}
                  className={`rounded-md px-2 py-1 ${tab === name ? 'bg-fg/10' : 'text-fg-muted'}`}
                >
                  {TABS[name].title}
                </button>
              ))}
            </div>
            {tab === 'workspaces' && (
              <select
                aria-label="Filter by repository"
                value={project}
                onChange={(event) => setProject(event.target.value)}
                className="ml-auto rounded-md border border-border bg-bg-elevated px-1 py-0.5"
              >
                <option value="">All repositories</option>
                {repos.map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        <Command.List className={SEARCH_LIST}>
          {!page && tab === 'workspaces' ? (
            <WorkspaceResults
              groups={found}
              typed={query.trim() !== ''}
              onOpen={(id) => then(() => openWorkspace(id))}
            />
          ) : (
            <>
              {shown.map((section) => (
                <Command.Group key={section.id} heading={section.title} className={GROUP}>
                  {section.items.map((item) => (
                    <Item key={item.id} item={item} onSelect={select} />
                  ))}
                </Command.Group>
              ))}
              {shown.length === 0 && <p className={SEARCH_NOTE}>No results</p>}
            </>
          )}
        </Command.List>
      </Command>
    </SearchDialog>
  )
}
