import type { MenuCommand, Repo, Session, Workspace } from '@batonstand/protocol'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ScrollText, TriangleAlert, X } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ArtifactTab } from './ArtifactViews.tsx'
import { useArchiveRequests } from './archive-requests.ts'
import { useArtifact, useArtifactsEnabled } from './artifacts.ts'
import { ChatTabs } from './ChatTabs.tsx'
import { ChatView } from './ChatView.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useChatActions, useChats } from './chats.ts'
import { useCommands } from './commands.ts'
import { useComposerRequests } from './composer-state.ts'
import { DiffTab } from './DiffTab.tsx'
import { type CenterTab, useCenterTabs } from './diffs.ts'
import { FileTab } from './FileTab.tsx'
import { WorkspaceGitActions } from './GitActions.tsx'
import { OpenInButton } from './OpenInButton.tsx'
import { PreviewView } from './PreviewView.tsx'
import { openDefaultPreview, previewLabel, usePreviews, usePreviewTabs } from './preview.ts'
import { useInterrupt } from './sessions.ts'
import { useShortcuts } from './shortcuts.ts'
import { TerminalPanel } from './TerminalPanel.tsx'
import { useTerminalSelection } from './terminals.ts'
import { BUTTON, ICON_BUTTON, PAGE_TITLE } from './ui.tsx'
import { useSetupActions, useWorkspaceLog } from './workspaces.ts'

const STATUS: Record<Workspace['state'], string> = {
  initializing: 'Creating the worktree…',
  setting_up: 'Running the setup script…',
  ready: 'Ready',
  failed: 'Failed',
  archived: 'Archived',
}

type LogName = 'setup' | 'initialization' | 'archive'

const TAB_TITLES = {
  setup: 'Setup log',
  initialization: 'Initialization log',
  archive: 'Archive log',
}

/** What a log tab says before anything is written. */
const NO_LOG: Record<LogName, string> = {
  setup: 'The setup script hasn’t run.',
  initialization: 'No log yet.',
  archive: 'No archive script ran.',
}

/** The tab of a file, its diff, an artifact or a preview: named after it, and closable. */
function ClosableTab({
  title,
  label = title.slice(title.lastIndexOf('/') + 1),
  selected,
  closeLabel,
  onSelect,
  onClose,
}: {
  /** The file's path, or the artifact's title. */
  title: string
  /** What the tab says; the whole title shows on hover. */
  label?: string
  selected: boolean
  closeLabel: string
  onSelect: () => void
  onClose: () => void
}) {
  return (
    <span
      className={`flex shrink-0 items-center rounded-md ${selected ? 'bg-fg/10' : 'text-fg-muted'}`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        title={title}
        onClick={onSelect}
        className="max-w-60 truncate py-1 pr-1 pl-2"
      >
        {label}
      </button>
      <button
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
        className="mr-1 rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  )
}

/**
 * The row of tabs, one line however many there are: it scrolls sideways, by wheel too, and
 * brings the tab chosen into view.
 */
function TabStrip({ chosen, children }: { chosen: string; children: ReactNode }) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!chosen) return
    strip.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [chosen])
  return (
    <div
      ref={strip}
      role="tablist"
      aria-label="Workspace"
      onWheel={(event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          event.currentTarget.scrollLeft += event.deltaY
        }
      }}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm [scrollbar-width:none]"
    >
      {children}
    </div>
  )
}

/** The workspace's logs, which are seldom wanted once it's ready. */
function LogsMenu({ onChoose }: { onChoose: (log: keyof typeof TAB_TITLES) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label="Logs" title="Logs" className={ICON_BUTTON}>
        <ScrollText className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
        >
          {(['setup', 'initialization'] as const).map((name) => (
            <DropdownMenu.Item
              key={name}
              className="cursor-default rounded px-2 py-1 text-sm outline-none data-highlighted:bg-fg/10"
              onSelect={() => onChoose(name)}
            >
              {TAB_TITLES[name]}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/** A workspace's state and setup controls, above its chat, a log, a file or a file's diff. */
export function WorkspaceView({ workspace, repos }: { workspace: Workspace; repos: Repo[] }) {
  const repo = repos.find((r) => r.id === workspace.repoId)
  // A project's workspace is also set up by each of its repositories' scripts.
  const hasSetup =
    !!repo?.setupScript ||
    workspace.checkouts.some(
      (checkout) => checkout.folder && repos.find((r) => r.id === checkout.repoId)?.setupScript,
    )
  // A workspace with a chat already (made with a first message) opens on it, queued or not.
  const [first] = useState<CenterTab>(() =>
    workspace.state === 'ready' || workspace.sessionIds.length > 0
      ? 'chat'
      : hasSetup
        ? 'setup'
        : 'initialization',
  )
  const archived = workspace.state === 'archived'
  const chosen = useCenterTabs((s) => s.tabs[workspace.id]) ?? first
  const big = (useTerminalSelection((s) => s.big[workspace.id]) ?? false) && !archived
  const artifactsOn = useArtifactsEnabled()
  const opened = useCenterTabs((s) => s.artifacts[workspace.id])
  const artifact = artifactsOn ? opened : undefined
  const previewTabs = usePreviewTabs(workspace.id)
  const previews = archived ? [] : previewTabs
  const activePreview = usePreviews((s) => s.active[workspace.id])
  const preview = previews.find((p) => p.id === activePreview) ?? previews[0]
  // An archived workspace has no files to show changes of, and only it has an archive log.
  const gone =
    (archived ? chosen === 'diff' || chosen === 'file' : chosen === 'archive') ||
    (chosen === 'terminal' && !big) ||
    (chosen === 'artifact' && !artifact) ||
    (chosen === 'preview' && !preview)
  const tab = gone ? 'chat' : chosen
  const file = useCenterTabs((s) => s.files[workspace.id])
  const view = useCenterTabs((s) => s.views[workspace.id])
  const artifactTitle = useArtifact(artifact?.artifactId).data?.artifact.title ?? 'Artifact'
  const { show, closeFile, closeView, closeArtifact } = useCenterTabs()
  const setTab = (tab: CenterTab) => show(workspace.id, tab)
  const chats = useChats(workspace.id)
  const actions = useChatActions(workspace.id)
  // For notifications: nothing is announced about the chat on screen, and it's read.
  const viewing = tab === 'chat' ? chats.active?.id : undefined
  useEffect(() => {
    if (!viewing) return
    window.api.setViewing(viewing)
    return () => window.api.setViewing(null)
  }, [viewing])
  const unread = viewing !== undefined && chats.active?.unread === true
  useEffect(() => {
    if (viewing && unread) void window.api.invoke('sessions.markViewed', { sessionId: viewing })
  }, [viewing, unread])
  /** A working chat being closed: that stops it, so it's asked first. */
  const [closing, setClosing] = useState<Session | null>(null)
  const closeChat = (chat: Session) => {
    if (chat.status === 'running' || chat.status === 'waiting_for_user') setClosing(chat)
    else actions.close(chat.id)
  }

  const showPreviewTab = (id: string) => {
    usePreviews.getState().select(workspace.id, id)
    setTab('preview')
  }
  const closePreview = (id: string) => {
    if (!usePreviews.getState().close(workspace.id, id) && tab === 'preview') setTab('chat')
  }

  // A ready workspace's logs are in a menu; otherwise they're what there is to look at.
  const ready = workspace.state === 'ready'
  const logTabs = (['setup', 'initialization', 'archive'] as const).filter((name) =>
    name === 'archive' ? archived : !ready || tab === name,
  )

  /** The tabs left to right, for ⌃Tab; a chat's is its session. */
  const order: { tab: CenterTab; chat?: string; preview?: string }[] = [
    ...(chats.open.length > 0
      ? chats.open.map((chat) => ({ tab: 'chat' as const, chat: chat.id }))
      : [{ tab: 'chat' as const }]),
    ...logTabs.map((name) => ({ tab: name })),
    ...(big ? [{ tab: 'terminal' as const }] : []),
    ...(file !== undefined && !archived ? [{ tab: 'diff' as const }] : []),
    ...(view && !archived ? [{ tab: 'file' as const }] : []),
    // Published pages stay after an archive.
    ...(artifact ? [{ tab: 'artifact' as const }] : []),
    ...previews.map((p) => ({ tab: 'preview' as const, preview: p.id })),
  ]
  const step = (direction: 1 | -1) => {
    const at = order.findIndex(
      (entry) =>
        entry.tab === tab &&
        (tab !== 'chat' || entry.chat === chats.active?.id) &&
        (tab !== 'preview' || entry.preview === preview?.id),
    )
    const next = order[(at + direction + order.length) % order.length]
    if (!next) return
    if (next.chat) actions.select(next.chat)
    else if (next.preview) showPreviewTab(next.preview)
    else setTab(next.tab)
    if (next.tab === 'terminal') useTerminalSelection.getState().focus()
  }
  const interrupt = useInterrupt()
  const shortcut = useShortcuts()
  // The menu's commands for this workspace's tabs and chat.
  const command = (name: MenuCommand) => {
    // A dialog in front takes the keyboard.
    if (document.querySelector('dialog[open]')) return
    if (name === 'next-tab' || name === 'previous-tab') step(name === 'next-tab' ? 1 : -1)
    else if (name === 'close-tab') {
      if (tab === 'diff') closeFile(workspace.id)
      else if (tab === 'file') closeView(workspace.id)
      else if (tab === 'artifact') closeArtifact(workspace.id)
      else if (tab === 'preview' && preview) closePreview(preview.id)
      else if (tab === 'terminal') {
        useTerminalSelection.getState().setBig(workspace.id, false)
        setTab('chat')
      } else if (tab !== 'chat') setTab('chat')
      else if (chats.active && !archived) closeChat(chats.active)
      // Nothing left to close: the window.
      else window.close()
    } else if (archived) return
    else if (name === 'open-localhost') void openDefaultPreview(workspace, repo)
    else if (name === 'focus-chat' || name === 'model-picker') {
      setTab('chat')
      useComposerRequests.getState().ask(name === 'focus-chat' ? 'focus' : 'picker')
    } else if (name === 'stop-chat') {
      // Whatever its status here, which can be a moment behind the chat itself: stopping a
      // chat that isn't working does nothing.
      if (chats.active) interrupt.mutate(chats.active.id)
    } else if (name === 'new-chat') actions.newChat()
    else if (name === 'reopen-tab') actions.reopen()
    else if (name === 'fork-chat' && tab === 'chat' && chats.active) actions.fork(chats.active.id)
  }
  useCommands(command)
  const shownLog: LogName = tab === 'initialization' || tab === 'archive' ? tab : 'setup'
  const log = useWorkspaceLog(workspace, shownLog)
  const { run, cancel } = useSetupActions()
  const actionError = run.error ?? cancel.error

  return (
    <section
      aria-label={`Workspace ${workspace.name}`}
      className="flex min-h-0 flex-1 flex-col gap-3 px-6 pb-6"
    >
      <header className="flex flex-col gap-2">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className={`truncate ${PAGE_TITLE}`}>{workspace.name}</h1>
            <p className="truncate text-sm text-fg-muted" title={workspace.directoryPath}>
              {workspace.checkouts.some((checkout) => checkout.folder)
                ? `${workspace.branch} in ${workspace.checkouts.map((c) => c.folder).join(', ')}`
                : `${workspace.branch} from ${workspace.targetBranch}`}
            </p>
          </div>
          {!archived && <OpenInButton workspaceId={workspace.id} />}
        </div>
        {!archived && <WorkspaceGitActions workspace={workspace} repos={repos} />}
      </header>

      {/* Said only while there's something to say; always there for screen readers. */}
      <div className={ready ? 'sr-only' : 'flex items-center gap-3 text-sm'}>
        <p
          data-testid="workspace-status"
          className={workspace.state === 'failed' ? 'text-danger' : ''}
        >
          {workspace.state === 'failed' && workspace.error
            ? `Failed: ${workspace.error}`
            : STATUS[workspace.state]}
        </p>
        {archived && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => useArchiveRequests.getState().restore(workspace.id)}
          >
            Unarchive this workspace
          </button>
        )}
        {workspace.state === 'setting_up' && (
          <button type="button" className={BUTTON} onClick={() => cancel.mutate(workspace.id)}>
            Cancel setup
          </button>
        )}
        {workspace.state === 'failed' && hasSetup && (
          <button
            type="button"
            className={BUTTON}
            disabled={run.isPending}
            onClick={() => {
              setTab('setup')
              run.mutate(workspace.id)
            }}
          >
            Retry setup
          </button>
        )}
      </div>
      {actionError && (
        <p role="alert" className="text-sm text-danger">
          {actionError.message}
        </p>
      )}
      {workspace.warnings.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">
          {workspace.warnings.map((warning) => (
            <li key={warning} className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {warning}
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center gap-1">
        <TabStrip chosen={`${tab} ${chats.active?.id} ${preview?.id}`}>
          <ChatTabs
            chats={chats.open}
            selected={tab === 'chat' ? (chats.active?.id ?? 'none') : undefined}
            onSelect={(sessionId) => (sessionId ? actions.select(sessionId) : setTab('chat'))}
            {...(!archived && { onClose: closeChat, onNew: actions.newChat })}
          />
          {logTabs.map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              onClick={() => setTab(name)}
              className={`shrink-0 rounded-md px-2 py-1 ${tab === name ? 'bg-fg/10' : 'text-fg-muted'}`}
            >
              {TAB_TITLES[name]}
            </button>
          ))}
          {big && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'terminal'}
              onClick={() => {
                setTab('terminal')
                useTerminalSelection.getState().focus()
              }}
              className={`shrink-0 rounded-md px-2 py-1 ${tab === 'terminal' ? 'bg-fg/10' : 'text-fg-muted'}`}
            >
              Big terminal
            </button>
          )}
          {file !== undefined && !archived && (
            <ClosableTab
              title={file}
              selected={tab === 'diff'}
              closeLabel="Close diff"
              onSelect={() => setTab('diff')}
              onClose={() => closeFile(workspace.id)}
            />
          )}
          {view && !archived && (
            <ClosableTab
              title={view.path}
              selected={tab === 'file'}
              closeLabel="Close file"
              onSelect={() => setTab('file')}
              onClose={() => closeView(workspace.id)}
            />
          )}
          {artifact && (
            <ClosableTab
              title={artifactTitle}
              label={artifactTitle}
              selected={tab === 'artifact'}
              closeLabel="Close artifact"
              onSelect={() => setTab('artifact')}
              onClose={() => closeArtifact(workspace.id)}
            />
          )}
          {previews.map((p) => (
            <ClosableTab
              key={p.id}
              title={p.url || previewLabel(p)}
              label={previewLabel(p)}
              selected={tab === 'preview' && p.id === preview?.id}
              closeLabel={`Close preview ${previewLabel(p)}`}
              onSelect={() => showPreviewTab(p.id)}
              onClose={() => closePreview(p.id)}
            />
          ))}
        </TabStrip>
        {ready && <LogsMenu onChoose={setTab} />}
      </div>
      {actions.error && (
        <p role="alert" className="text-sm text-danger">
          {actions.error.message}
        </p>
      )}
      {closing && (
        <ConfirmDialog
          title="Close this chat?"
          confirmLabel="Stop and close"
          cautious
          onCancel={() => setClosing(null)}
          onConfirm={() => {
            actions.close(closing.id)
            setClosing(null)
          }}
        >
          <p>
            Claude is still working here. Closing stops it; {shortcut('reopen-tab')} opens the chat
            again.
          </p>
        </ConfirmDialog>
      )}
      {/* Kept while another tab shows, so that ⌘R still reaches it. */}
      {big && (
        <div className={tab === 'terminal' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <TerminalPanel workspace={workspace} repo={repo} big />
        </div>
      )}
      {tab === 'terminal' ? null : tab === 'chat' ? (
        <ChatView workspace={workspace} onFork={actions.fork} />
      ) : tab === 'diff' && file !== undefined ? (
        <DiffTab workspace={workspace} path={file} />
      ) : tab === 'file' && view ? (
        <FileTab key={view.path} workspace={workspace} {...view} />
      ) : tab === 'artifact' && artifact ? (
        <ArtifactTab workspaceId={workspace.id} {...artifact} />
      ) : tab === 'preview' && preview ? (
        <PreviewView key={preview.id} workspace={workspace} repo={repo} tab={preview} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-start gap-2">
          {ready && shownLog === 'setup' && hasSetup && (
            <button
              type="button"
              className={BUTTON}
              disabled={run.isPending}
              onClick={() => run.mutate(workspace.id)}
            >
              Run setup again
            </button>
          )}
          <pre
            role="log"
            aria-label={TAB_TITLES[shownLog]}
            className="min-h-0 w-full flex-1 overflow-auto rounded-md border border-border bg-bg-elevated p-3 font-mono text-xs whitespace-pre-wrap select-text"
          >
            {log.data?.truncated && '…\n'}
            {log.data?.text ?? NO_LOG[shownLog]}
          </pre>
        </div>
      )}
    </section>
  )
}
