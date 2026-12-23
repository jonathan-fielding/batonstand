import type { BackendStatus, ExtensionInfo, Workspace } from '@batonstand/protocol'
import { BOTTOM_PANEL, RightPanelSplit, useShellLayout, WindowShell } from '@batonstand/ui'
import { useEffect, useRef } from 'react'
import { AddWorkspaceDialog } from './AddWorkspaceDialog.tsx'
import { ArchiveChangeDialog } from './ArchiveChangeDialog.tsx'
import { ArchiveFlows } from './ArchiveFlows.tsx'
import { ArtifactsPage } from './ArtifactsPage.tsx'
import { useArchiveRequests } from './archive-requests.ts'
import { useAttachRequest, usePruneAttachments } from './attachments.ts'
import { BackendErrorScreen } from './BackendErrorScreen.tsx'
import { ChangeIntroDialog } from './ChangeIntro.tsx'
import { ChangeView } from './ChangeView.tsx'
import { useChanges } from './changes.ts'
import { openNextAttention, useActiveChats } from './chats.ts'
import { useCommands, useMenuBridge } from './commands.ts'
import { DashboardView } from './DashboardView.tsx'
import { useCenterTabs } from './diffs.ts'
import { ExtensionDialogs } from './ExtensionDialogs.tsx'
import { ExtensionPageView } from './ExtensionPage.tsx'
import { splitPageId, useExtensionEvents, useExtensions } from './extensions.ts'
import { GitPanel } from './GitPanel.tsx'
import { Introduction } from './Introduction.tsx'
import { useIntroduction } from './intro-state.ts'
import { NewChangeDialog } from './NewChangeDialog.tsx'
import { NewWorkspaceDialog, useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { Overlays } from './Overlays.tsx'
import { PreviewHost } from './PreviewHost.tsx'
import { usePreviewEvents } from './preview.ts'
import { useAgentActionRequests } from './pull-requests.ts'
import { RemoveRepositoryDialog } from './RemoveRepository.tsx'
import { RepositoriesView } from './RepositoriesView.tsx'
import { RepositoryView } from './RepositoryView.tsx'
import { useAddRepository, useRepos } from './repositories.ts'
import { useReviewNavigation } from './reviews.ts'
import { useRunSelection } from './runs.ts'
import { SettingsView } from './SettingsView.tsx'
import { Sidebar } from './Sidebar.tsx'
import { StartChangeDialog } from './StartChangeDialog.tsx'
import { type Page, type Selection, useSelection } from './selection.ts'
import { usePrefetchCopilotModels } from './settings.ts'
import { useShortcuts, useSyncShortcuts } from './shortcuts.ts'
import { useMarkViewed, useSidebarChanges } from './sidebar-data.ts'
import { TerminalPanel } from './TerminalPanel.tsx'
import { Toasts } from './Toasts.tsx'
import { Tour } from './Tour.tsx'
import { useTerminalSelection } from './terminals.ts'
import { useAppliedTheme } from './themes.ts'
import { UpdateBanner } from './UpdateBanner.tsx'
import { PRIMARY } from './ui.tsx'
import { useSyncUpdatePreferences } from './updates.ts'
import { reportUsage } from './usage.ts'
import { useBackendStatus } from './useBackendStatus.ts'
import { WorkspaceView } from './WorkspaceView.tsx'
import { shownWorkspaceIds, workspaceFor } from './workspace-keys.ts'
import { useArchivedWorkspaces, useCreateWorkspace, useWorkspaces } from './workspaces.ts'

/**
 * Whether a page has nothing for a right panel: Settings, the app's or a repository's,
 * the Repositories page, the Dashboard and Artifacts. With no repository yet, the welcome keeps
 * it on all of these but Repositories, which is the place to begin.
 */
const hasNoRightPanel = (selection: Selection, hasRepos: boolean) =>
  selection?.kind === 'settings' ||
  selection?.kind === 'repo' ||
  selection?.kind === 'extension' ||
  selection?.kind === 'change' ||
  selection?.kind === 'repositories' ||
  (hasRepos && (selection?.kind === 'dashboard' || selection?.kind === 'artifacts'))

function statusText(status: BackendStatus | undefined): string {
  switch (status?.state) {
    case undefined:
      return 'Connecting…'
    case 'starting':
      return 'Backend starting…'
    case 'running':
      return `Backend running (pid ${status.pid})`
    case 'restarting':
      return `Backend stopped; restarting in ${status.delayMs / 1000} s`
    case 'failed':
      return 'Backend failed'
    case 'stopped':
      return 'Backend stopped'
  }
}

/**
 * Menu items handled in the window: ⌘B, ⌥⌘B, ⇧⌘B, ⇧⌘D, ⌥⌘J/K, ⌘U, ⌘J, ⌥⌘T, ⌘R, ⇧⌘A, ⌥⌘L,
 * File → New Workspace… (⌘N), Add Repository… (⌥⌘A) and Settings… (⌘,). The search dialogs'
 * are Overlays'.
 */
function useMenuCommands(
  addRepository: () => void,
  list: Workspace[] | undefined,
  pageExists: (page: Page) => boolean,
  /** The page on screen has no right panel. */
  noRightPanel: boolean,
) {
  const exists = useRef(pageExists)
  exists.current = pageExists
  /** The latest list, for the handler to read. */
  const workspaces = useRef<Workspace[]>([])
  workspaces.current = list ?? []
  useCommands((command) => {
    const { sidebarHidden, rightPanelCollapsed, setSidebar, setRightPanel } =
      useShellLayout.getState()
    switch (command) {
      case 'toggle-sidebar':
        setSidebar({ hidden: !sidebarHidden })
        break
      case 'toggle-right-panel':
        // Not behind the user's back, where there is none to see.
        if (!noRightPanel) {
          setRightPanel({ collapsed: !rightPanelCollapsed })
        }
        break
      case 'add-repository':
        addRepository()
        break
      case 'new-workspace':
        useNewWorkspaceDialog.getState().setOpen(true)
        break
      case 'toggle-terminal': {
        // ⌘J: to the terminal, or, from inside it, collapses its panel.
        const { selection } = useSelection.getState()
        if (selection?.kind !== 'workspace') break
        if (useTerminalSelection.getState().big[selection.id]) {
          useCenterTabs.getState().show(selection.id, 'terminal')
          useTerminalSelection.getState().focus()
          break
        }
        const inside = document.activeElement?.closest('[data-testid="terminal"]')
        const { splits, setBottomPanel } = useShellLayout.getState()
        const hidden = (splits[selection.id] ?? BOTTOM_PANEL).collapsed
        if (!rightPanelCollapsed && !hidden && inside) {
          setBottomPanel(selection.id, { collapsed: true })
          break
        }
        setRightPanel({ collapsed: false })
        setBottomPanel(selection.id, { collapsed: false })
        useTerminalSelection.getState().focus()
        break
      }
      case 'commit-and-push':
      case 'create-pull-request':
      case 'review': {
        const { selection } = useSelection.getState()
        if (selection?.kind !== 'workspace') break
        const actions = {
          'commit-and-push': 'commitAndPush',
          'create-pull-request': 'createPullRequest',
          review: 'review',
        } as const
        useAgentActionRequests.getState().ask(selection.id, actions[command])
        break
      }
      case 'toggle-run': {
        const { selection } = useSelection.getState()
        if (selection?.kind !== 'workspace') break
        if (useTerminalSelection.getState().big[selection.id]) {
          useCenterTabs.getState().show(selection.id, 'terminal')
        } else {
          setRightPanel({ collapsed: false })
          useShellLayout.getState().setBottomPanel(selection.id, { collapsed: false })
        }
        useRunSelection.getState().requestToggle()
        break
      }
      case 'toggle-big-terminal': {
        const { selection } = useSelection.getState()
        if (selection?.kind !== 'workspace') break
        const { big, setBig, focus } = useTerminalSelection.getState()
        const next = !big[selection.id]
        useCenterTabs.getState().show(selection.id, next ? 'terminal' : 'chat')
        if (!next) {
          setRightPanel({ collapsed: false })
          useShellLayout.getState().setBottomPanel(selection.id, { collapsed: false })
        }
        setBig(selection.id, next)
        focus()
        break
      }
      case 'next-attention': {
        const { selection } = useSelection.getState()
        void openNextAttention(
          workspaces.current,
          selection?.kind === 'workspace' ? selection.id : undefined,
        )
        break
      }
      case 'close-tab':
        // A workspace closes its own tabs; elsewhere ⌘W closes the window.
        if (
          useSelection.getState().selection?.kind !== 'workspace' &&
          !document.querySelector('dialog[open]')
        ) {
          window.close()
        }
        break
      case 'archive-workspace': {
        const { selection } = useSelection.getState()
        if (selection?.kind === 'workspace') {
          useArchiveRequests.getState().archive(selection.id)
        }
        break
      }
      case 'add-attachment': {
        if (useNewWorkspaceDialog.getState().open) {
          useAttachRequest.getState().request()
          break
        }
        const { selection } = useSelection.getState()
        if (selection?.kind !== 'workspace') break
        useCenterTabs.getState().show(selection.id, 'chat')
        useAttachRequest.getState().request()
        break
      }
      case 'next-comment':
      case 'previous-comment':
        if (useSelection.getState().selection?.kind === 'workspace') {
          useReviewNavigation.getState().step(command === 'next-comment' ? 1 : -1)
        }
        break
      case 'toggle-diff':
        if (useSelection.getState().selection?.kind === 'workspace') {
          useCenterTabs.getState().requestToggle()
        }
        break
      case 'open-dashboard':
        if (!document.querySelector('dialog[open]')) {
          useSelection.getState().select({ kind: 'dashboard' })
        }
        break
      case 'find-plugins':
      case 'update-plugins': {
        const id = command === 'find-plugins' ? 'plugins-find' : 'plugins-installed'
        useSelection.getState().select({ kind: 'settings', id })
        break
      }
      case 'show-introduction':
        useIntroduction.getState().setOpen(true)
        break
      case 'shortcuts-help':
        useSelection.getState().select({ kind: 'settings', id: 'shortcuts' })
        break
      case 'new-workspace-from':
        useNewWorkspaceDialog.getState().openFrom()
        break
      case 'zen-mode':
        useShellLayout.getState().toggleZen()
        break
      case 'navigate-back':
      case 'navigate-forward':
        // A dialog in front is about the page behind it.
        if (!document.querySelector('dialog[open]')) {
          useSelection
            .getState()
            .go(command === 'navigate-back' ? -1 : 1, (page) => exists.current(page))
        }
        break
      case 'next-workspace':
      case 'previous-workspace':
      case 'workspace-1':
      case 'workspace-2':
      case 'workspace-3':
      case 'workspace-4':
      case 'workspace-5':
      case 'workspace-6':
      case 'workspace-7':
      case 'workspace-8':
      case 'workspace-9': {
        if (document.querySelector('dialog[open]')) break
        const { selection, select } = useSelection.getState()
        const id = workspaceFor(
          command,
          shownWorkspaceIds(),
          selection?.kind === 'change' ? `change:${selection.id}` : selection?.id,
        )
        if (id?.startsWith('change:')) select({ kind: 'change', id: id.slice('change:'.length) })
        else if (id) select({ kind: 'workspace', id })
        break
      }
      case 'open-settings':
        useSelection.getState().select({ kind: 'settings', id: 'claude-code' })
        break
    }
  })
}

/** Says which kind of page was opened, for extensions allowed to count usage. */
function useReportedPages(selection: Selection, extensions: ExtensionInfo[] | undefined) {
  const kind = selection?.kind
  const page = selection?.kind === 'extension' ? selection.id : undefined
  const list = useRef(extensions)
  list.current = extensions
  useEffect(() => {
    if (kind === 'settings') reportUsage('settings')
    else if (kind === 'artifacts') reportUsage('artifacts')
    else if (kind === 'dashboard') reportUsage('board')
    else if (page !== undefined) {
      const { name, page: id } = splitPageId(page)
      const found = list.current?.find((one) => one.name === name)
      const board = found?.pages.some((one) => one.id === id && one.board)
      reportUsage(board ? 'board' : 'extensionPage')
    }
  }, [kind, page])
}

export function App() {
  const status = useBackendStatus()
  const repos = useRepos()
  const addRepository = useAddRepository()
  const workspaces = useWorkspaces()
  const archived = useArchivedWorkspaces()
  const changes = useChanges()
  const createWorkspace = useCreateWorkspace()
  const selection = useSelection((state) => state.selection)
  useMenuBridge()
  useAppliedTheme()
  useExtensionEvents()
  const extensions = useExtensions()
  usePreviewEvents()
  const hasRepos = (repos.data?.length ?? 0) > 0
  const noRightPanel = hasNoRightPanel(selection, hasRepos)
  useMenuCommands(
    addRepository.mutate,
    workspaces.data,
    (page) => {
      if (page.kind === 'repo') return repos.data?.some((r) => r.id === page.id) ?? false
      if (page.kind === 'change') return changes.data?.some((c) => c.id === page.id) ?? false
      if (page.kind === 'extension') {
        const { name, page: id } = splitPageId(page.id)
        const found = extensions.data?.find((one) => one.name === name)
        return found?.pages.some((one) => one.id === id) ?? false
      }
      if (page.kind !== 'workspace') return true
      return [...(workspaces.data ?? []), ...(archived.data ?? [])].some((w) => w.id === page.id)
    },
    noRightPanel,
  )
  useSyncShortcuts()
  useSyncUpdatePreferences()
  useReportedPages(selection, extensions.data)
  usePrefetchCopilotModels()
  const shortcut = useShortcuts()
  // A clicked notification opens its chat.
  useEffect(
    () =>
      window.api.onOpenWorkspace((id, sessionId) => {
        // A change's own chat: its page.
        if (id.startsWith('change:')) {
          useSelection.getState().select({ kind: 'change', id: id.slice('change:'.length) })
          return
        }
        // The chat may have been closed since.
        void window.api.invoke('sessions.reopen', { sessionId })
        useActiveChats.getState().activate(id, sessionId)
        useSelection.getState().select({ kind: 'workspace', id })
        useCenterTabs.getState().show(id, 'chat')
      }),
    [],
  )

  const welcome = (
    <div className="m-auto flex max-w-md flex-col items-center gap-3 px-6 text-center">
      <h1 className="text-2xl font-semibold">Welcome to Batonstand</h1>
      <p className="text-fg-muted">
        Give Claude several tasks at once, each in its own copy of your repository.
      </p>
      {repos.data && !hasRepos && (
        <>
          <button type="button" className={PRIMARY} onClick={() => addRepository.mutate()}>
            Add a repository
          </button>
          <p className="text-xs text-fg-muted">
            Choose a folder with a Git repository in it ({shortcut('add-repository')}).
          </p>
        </>
      )}
      {/* Said only when something's wrong; always there for screen readers. */}
      <p
        className={status?.state === 'running' ? 'sr-only' : 'text-sm text-fg-muted'}
        data-testid="backend-status"
      >
        {statusText(status)}
      </p>
    </div>
  )
  const selectedWorkspace =
    selection?.kind === 'workspace'
      ? (workspaces.data?.find((w) => w.id === selection.id) ??
        archived.data?.find((w) => w.id === selection.id))
      : undefined
  // The sidebar's lists follow the backend's change signals; the open chat is never unread.
  useSidebarChanges()
  usePruneAttachments()
  useMarkViewed(selectedWorkspace)
  const bigTerminal = useTerminalSelection(
    (s) => selectedWorkspace !== undefined && (s.big[selectedWorkspace.id] ?? false),
  )
  if (status?.state === 'failed') return <BackendErrorScreen crashes={status.crashes} />
  const selectedChange =
    selection?.kind === 'change' ? changes.data?.find((c) => c.id === selection.id) : undefined
  const selectedRepo =
    selection?.kind === 'repo' ? repos.data?.find((r) => r.id === selection.id) : undefined
  const main =
    selection?.kind === 'settings' ? (
      <SettingsView page={selection.id} />
    ) : selection?.kind === 'extension' ? (
      <ExtensionPageView key={selection.id} id={selection.id} />
    ) : selectedWorkspace ? (
      <WorkspaceView
        key={selectedWorkspace.id}
        workspace={selectedWorkspace}
        repos={repos.data ?? []}
      />
    ) : selectedChange ? (
      <ChangeView
        key={selectedChange.id}
        change={selectedChange}
        workspaces={workspaces.data ?? []}
        archived={archived.data ?? []}
        repos={repos.data ?? []}
      />
    ) : selectedRepo ? (
      <RepositoryView key={selectedRepo.id} repo={selectedRepo} />
    ) : hasRepos && selection?.kind === 'dashboard' ? (
      <DashboardView
        workspaces={workspaces.data ?? []}
        archived={archived.data ?? []}
        repos={repos.data ?? []}
      />
    ) : hasRepos && selection?.kind === 'repositories' ? (
      <RepositoriesView
        repos={repos.data ?? []}
        workspaces={[...(workspaces.data ?? []), ...(archived.data ?? [])]}
      />
    ) : hasRepos && selection?.kind === 'artifacts' ? (
      <ArtifactsPage
        workspaces={[...(workspaces.data ?? []), ...(archived.data ?? [])]}
        repos={repos.data ?? []}
      />
    ) : (
      welcome
    )

  return (
    <>
      <WindowShell
        noRightPanel={noRightPanel}
        sidebar={
          <Sidebar
            repos={repos.data}
            workspaces={workspaces.data}
            archived={archived.data}
            addRepository={addRepository}
            createWorkspace={createWorkspace}
          />
        }
        main={
          <>
            {main}
            <NewWorkspaceDialog repos={repos.data ?? []} />
            <NewChangeDialog repos={repos.data ?? []} />
            <StartChangeDialog repos={repos.data ?? []} />
            <ArchiveChangeDialog />
            <AddWorkspaceDialog
              repos={repos.data ?? []}
              titleOf={(id) => changes.data?.find((c) => c.id === id)?.title}
              branchOf={(id) => changes.data?.find((c) => c.id === id)?.branch}
              joined={(id) =>
                (workspaces.data ?? []).filter((w) => w.changeId === id).map((w) => w.repoId)
              }
            />
            <ChangeIntroDialog />
            <Overlays
              workspace={selectedWorkspace}
              workspaces={workspaces.data ?? []}
              archived={archived.data ?? []}
              repos={repos.data ?? []}
            />
            <ArchiveFlows />
            <RemoveRepositoryDialog
              repos={repos.data ?? []}
              workspaces={[...(workspaces.data ?? []), ...(archived.data ?? [])]}
            />
            <ExtensionDialogs />
            <Introduction />
            <Tour />
            {/* Bottom right: the backend's notices, then the app's update. */}
            <div className="fixed right-4 bottom-4 z-50 flex w-96 flex-col gap-2">
              <Toasts />
              <UpdateBanner />
            </div>
          </>
        }
        rightPanel={
          selectedWorkspace &&
          (selectedWorkspace.state === 'archived' ? (
            <p className="m-auto px-4 text-center text-sm text-fg-muted">
              Unarchive this workspace to use terminals.
            </p>
          ) : (
            <RightPanelSplit
              key={selectedWorkspace.id}
              workspaceId={selectedWorkspace.id}
              top={<GitPanel workspace={selectedWorkspace} />}
              bottom={
                bigTerminal ? (
                  <p className="m-auto px-4 text-center text-sm text-fg-muted">
                    The terminals are in the main area. {shortcut('toggle-big-terminal')} brings
                    them back.
                  </p>
                ) : (
                  <TerminalPanel
                    workspace={selectedWorkspace}
                    repo={repos.data?.find((r) => r.id === selectedWorkspace.repoId)}
                  />
                )
              }
            />
          ))
        }
      />
      <PreviewHost />
    </>
  )
}
