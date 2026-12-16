import {
  type DiffTurn,
  displayMessage,
  type ProtocolError,
  type ReviewThread,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import { useShellLayout } from '@batonstand/ui'
import { ChangeCounts, DiffFileList } from '@batonstand/ui/diff'
import { summaryOf } from '@batonstand/ui/review'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, FileSearch, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArtifactList } from './ArtifactList.tsx'
import { useArtifactsTab } from './artifacts.ts'
import { composerKey, useChats } from './chats.ts'
import { useComposerState, useDraftReloads } from './composer-state.ts'
import {
  useCenterTabs,
  useDiffChanges,
  useDiffList,
  useDiffScope,
  useDiffSettings,
  useDiffTurn,
  useDiffTurns,
  useSetViewed,
} from './diffs.ts'
import { FileTree } from './FileTree.tsx'
import { GitHubThreads } from './GitHubThreads.tsx'
import { useAgentAction } from './pull-requests.ts'
import { unsent, useAttachedReviews, useReviewNavigation, useReviews } from './reviews.ts'
import { useOverlay } from './search-overlay.ts'
import { useShortcuts } from './shortcuts.ts'
import { ICON_BUTTON } from './ui.tsx'

/** The open comments, with a button that attaches the new ones to the next message. */
function Comments({
  workspaceId,
  threads,
  onOpen,
}: {
  workspaceId: string
  threads: ReviewThread[]
  onOpen: (thread: ReviewThread) => void
}) {
  const { attached, attach } = useAttachedReviews(workspaceId)
  const show = useCenterTabs((s) => s.show)
  const waiting = threads.filter((t) => unsent(t) && !attached.includes(t.id))
  return (
    <section aria-label="Review comments" className="flex max-h-[40%] shrink-0 flex-col gap-1">
      <header className="flex items-center justify-between text-xs text-fg-muted">
        <h3>
          {threads.length} open {threads.length === 1 ? 'comment' : 'comments'}
        </h3>
        <button
          type="button"
          disabled={waiting.length === 0}
          title="Attach the comments Claude hasn’t seen to your next message"
          onClick={() => {
            attach(waiting.map((t) => t.id))
            show(workspaceId, 'chat')
          }}
          className="rounded-md border border-border px-2 py-0.5 text-fg disabled:opacity-40"
        >
          Add to chat{waiting.length > 0 && ` (${waiting.length})`}
        </button>
      </header>
      <ul className="min-h-0 overflow-y-auto text-xs">
        {threads.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              onClick={() => onOpen(thread)}
              className="flex w-full items-baseline gap-2 rounded px-1.5 py-0.5 text-left hover:bg-fg/5"
            >
              <span className="shrink-0 font-mono text-fg-muted">
                {thread.path.slice(thread.path.lastIndexOf('/') + 1)}:
                {(thread.location ?? thread).startLine}
              </span>
              <span className="truncate">
                {thread.comments[0]?.author === 'agent' && (
                  <span className="font-medium text-accent">Claude: </span>
                )}
                {summaryOf(thread.comments[0]?.body ?? '')}
              </span>
              {!thread.location && <span className="ml-auto text-warning">Outdated</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const MENU_ITEM = 'cursor-default rounded px-2 py-1 text-sm outline-none data-highlighted:bg-fg/10'

/**
 * Review (⇧⌘R): asks the workspace's chat for an AI review, whose findings come
 * back as comments here. "Edit before sending" puts the request in the message box instead.
 */
function ReviewButton({ workspaceId }: { workspaceId: string }) {
  const shortcut = useShortcuts()
  const action = useAgentAction(workspaceId)
  const { active } = useChats(workspaceId)
  const show = useCenterTabs((s) => s.show)
  const edit = useMutation<string, ProtocolError>({
    mutationFn: async () =>
      unwrap(await window.api.invoke('reviews.prompt', { workspaceId })).message,
    onSuccess: (message) => {
      const key = composerKey(workspaceId, active)
      const { drafts, setDraft } = useComposerState.getState()
      setDraft(key, drafts[key] ? `${drafts[key]}\n\n${message}` : message)
      useDraftReloads.getState().reload(key)
      show(workspaceId, 'chat')
    },
  })
  const error = action.error ?? edit.error
  return (
    <>
      <span className="flex shrink-0">
        <button
          type="button"
          title={`Get an AI code review (${shortcut('review')})`}
          disabled={action.isPending}
          onClick={() => action.mutate({ action: 'review' })}
          className="rounded-l-md border border-accent bg-accent/10 px-2 py-0.5 text-xs text-accent hover:bg-accent/20 disabled:opacity-40"
        >
          Review
        </button>
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger
            aria-label="Review options"
            className="-ml-px rounded-r-md border border-accent bg-accent/10 px-1 text-accent hover:bg-accent/20"
          >
            <ChevronDown className="size-3" aria-hidden />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              className="z-50 rounded-md border border-border bg-bg-elevated p-1 shadow-lg"
            >
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => edit.mutate()}>
                Edit before sending
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </span>
      {error && (
        <p role="alert" className="w-full text-xs text-danger">
          {error.message}
        </p>
      )}
    </>
  )
}

/** A turn in the list: its message's first line, and how much it changed. */
function turnLabel({ message, files, running }: DiffTurn): string {
  const line = displayMessage(message).split('\n')[0] ?? ''
  const short = line.length > 60 ? `${line.slice(0, 59)}…` : line
  if (running) return `${short} · running`
  return files === undefined ? short : `${short} · ${files} ${files === 1 ? 'file' : 'files'}`
}

const PANEL_TITLES = { artifacts: 'Artifacts', files: 'All files', changes: 'Changes' }
const TAB =
  'rounded-md px-2 py-1 whitespace-nowrap text-fg-muted aria-selected:bg-fg/10 aria-selected:text-fg'

/**
 * The top of the right panel: all the workspace's files, or the ones it
 * changed, against its target branch or only what isn't committed. Choosing a changed one
 * opens its diff.
 */
export function GitPanel({ workspace }: { workspace: Workspace }) {
  const { id } = workspace
  useDiffChanges(workspace)
  const list = useDiffList(workspace)
  const scope = useDiffScope(id)
  const setScope = useDiffSettings((s) => s.setScope)
  const turns = useDiffTurns(workspace)
  const turn = useDiffTurn((s) => s.turns[id])
  const showTurn = useDiffTurn((s) => s.show)
  const artifactsTab = useArtifactsTab()
  const chosenPanel = useDiffSettings((s) => s.panels[id] ?? 'changes')
  // The tab chosen may since have been turned off.
  const panel = chosenPanel === 'artifacts' && !artifactsTab ? 'changes' : chosenPanel
  const setPanel = useDiffSettings((s) => s.setPanel)
  const shortcut = useShortcuts()
  // A rewind can take the chosen turn away.
  const gone =
    turn !== undefined &&
    turns.data !== undefined &&
    !turns.isFetching &&
    !turns.data.some((t) => t.turnId === turn.turnId)
  useEffect(() => {
    if (gone) showTurn(id, undefined)
  }, [gone, id, showTurn])
  const setViewed = useSetViewed(id)
  const { toggleRequest, focusRequest, openFile, show, focusList } = useCenterTabs()
  const open = useCenterTabs((s) => s.files[id])
  const showingDiff = useCenterTabs((s) => s.tabs[id] === 'diff')
  const [filter, setFilter] = useState('')
  // Comments belong to the workspace's whole changes, not to one turn's.
  const reviews = useReviews(workspace, turn ? undefined : list.data)
  const threads = turn ? [] : (reviews.data ?? [])
  const unresolved = threads.filter((thread) => !thread.resolved)
  const comments = new Map<string, number>()
  for (const { path } of unresolved) comments.set(path, (comments.get(path) ?? 0) + 1)

  const all = list.data?.files ?? []
  const needle = filter.trim().toLowerCase()
  const files = needle ? all.filter((file) => file.path.toLowerCase().includes(needle)) : all
  const viewed = all.filter((file) => file.viewed).length

  // A turn chosen elsewhere, as from the chat, is listed under Changes.
  const chosen = useRef(turn?.turnId)
  useEffect(() => {
    if (turn?.turnId && turn.turnId !== chosen.current) setPanel(id, 'changes')
    chosen.current = turn?.turnId
  }, [turn?.turnId, id, setPanel])
  // So are the first changes of a workspace looked through under All files.
  const total = turn ? undefined : list.data?.total
  const before = useRef(total)
  useEffect(() => {
    if (before.current === 0 && (total ?? 0) > 0 && panel === 'files') setPanel(id, 'changes')
    if (total !== undefined) before.current = total
  }, [total, panel, id, setPanel])

  // ⇧⌘D: opens the diff (at the file last open, else the first not viewed), or goes back.
  const handled = useRef(toggleRequest)
  useEffect(() => {
    if (toggleRequest === handled.current || !list.data) return
    handled.current = toggleRequest
    if (showingDiff) {
      show(id, 'chat')
      return
    }
    useShellLayout.getState().setRightPanel({ collapsed: false })
    setPanel(id, 'changes')
    const { files } = list.data
    const file = files.find((f) => f.path === open) ?? files.find((f) => !f.viewed) ?? files.at(0)
    if (!file) return
    openFile(id, file.path)
    focusList()
  }, [toggleRequest, list.data, showingDiff, open, id, show, openFile, focusList, setPanel])

  /** Opens a thread's file and scrolls to it. */
  const goTo = useCallback(
    (thread: ReviewThread) => {
      openFile(id, thread.path)
      useReviewNavigation.getState().goTo(id, thread.id)
    },
    [id, openFile],
  )

  // ⌥⌘J/K: the next or previous open comment, around the ends.
  const request = useReviewNavigation((s) => s.request)
  const stepped = useRef(request.number)
  useEffect(() => {
    if (request.number === stepped.current || !reviews.data) return
    stepped.current = request.number
    const waiting = reviews.data.filter((thread) => !thread.resolved)
    const current = useReviewNavigation.getState().current[id]
    const at = waiting.findIndex((thread) => thread.id === current)
    const next =
      at < 0
        ? waiting.at(request.direction === 1 ? 0 : -1)
        : waiting[(at + request.direction + waiting.length) % waiting.length]
    if (!next) return
    useShellLayout.getState().setRightPanel({ collapsed: false })
    goTo(next)
  }, [request, reviews.data, id, goTo])

  const count = list.data?.total
  const checkout = workspace.state !== 'initializing' && workspace.state !== 'archived'
  // Something to review, in a workspace the agent can work in.
  const reviewable = workspace.state === 'ready' && (count ?? 0) > 0 && !turn
  return (
    <section
      aria-label={PANEL_TITLES[panel]}
      data-tour="git"
      className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-2"
    >
      {/* In a narrow panel things move down a line; none is cut off or hidden. */}
      <header className="flex flex-wrap items-center gap-1 text-sm">
        <div role="tablist" aria-label="Files shown" className="flex flex-wrap gap-1">
          {artifactsTab && (
            <button
              type="button"
              role="tab"
              aria-selected={panel === 'artifacts'}
              onClick={() => setPanel(id, 'artifacts')}
              className={TAB}
            >
              Artifacts
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'files'}
            onClick={() => setPanel(id, 'files')}
            className={TAB}
          >
            All files
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panel === 'changes'}
            onClick={() => setPanel(id, 'changes')}
            className={TAB}
          >
            Changes
            {count !== undefined && (
              <span className="ml-1.5 text-fg-muted" data-testid="change-count">
                {count}
              </span>
            )}
          </button>
        </div>
        <span className="ml-auto flex shrink-0 items-center">
          {checkout && (
            <>
              <button
                type="button"
                aria-label="Open file picker"
                title={`Open file picker (${shortcut('quick-open')})`}
                onClick={() => useOverlay.getState().open('quick-open')}
                className={ICON_BUTTON}
              >
                <FileSearch className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Search in files"
                title={`Search in files (${shortcut('search-files')})`}
                onClick={() => useOverlay.getState().open('search')}
                className={ICON_BUTTON}
              >
                <Search className="size-4" aria-hidden />
              </button>
            </>
          )}
        </span>
      </header>
      {panel === 'artifacts' && <ArtifactList workspace={workspace} />}
      {panel === 'files' &&
        (checkout ? (
          <FileTree workspace={workspace} />
        ) : (
          <p className="m-auto text-sm text-fg-muted">Creating the worktree…</p>
        ))}
      {/* Kept while the files show, so the list is there for ⇧⌘D to move to. */}
      <div hidden={panel !== 'changes'} className="flex min-h-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {turns.data && turns.data.length > 0 && (
            <select
              aria-label="Changes from one turn"
              value={turn?.turnId ?? ''}
              onChange={(event) =>
                showTurn(
                  id,
                  turns.data.find((t) => t.turnId === event.target.value),
                )
              }
              className="max-w-40 min-w-0 truncate rounded-md border border-border bg-bg-elevated px-1 py-0.5 text-xs"
            >
              <option value="">All turns</option>
              {turns.data.map((option) => (
                <option key={option.turnId} value={option.turnId}>
                  {turnLabel(option)}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            aria-pressed={!turn && scope === 'uncommitted'}
            title="Show uncommitted changes only"
            onClick={() => {
              const only = turn !== undefined || scope === 'all'
              showTurn(id, undefined)
              setScope(id, only ? 'uncommitted' : 'all')
            }}
            className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-fg-muted aria-pressed:border-accent aria-pressed:text-fg"
          >
            Uncommitted
          </button>
          {reviewable && (
            <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <ReviewButton workspaceId={id} />
            </span>
          )}
        </div>
        {unresolved.length > 0 && <Comments threads={unresolved} workspaceId={id} onOpen={goTo} />}
        <GitHubThreads workspaceId={id} />
        {list.error ? (
          <p role="alert" className="text-sm text-danger">
            {list.error.message}
          </p>
        ) : !list.data ? (
          <p className="m-auto text-sm text-fg-muted">
            {workspace.state === 'initializing' ? 'Creating the worktree…' : 'Loading…'}
          </p>
        ) : all.length === 0 ? (
          <p className="m-auto text-center text-sm text-fg-muted">
            {turn
              ? 'This turn has changed no files.'
              : scope === 'all'
                ? `No changes compared with ${workspace.targetBranch}.`
                : 'Nothing uncommitted.'}
          </p>
        ) : (
          <>
            <input
              type="search"
              aria-label="Filter files"
              placeholder="Filter files"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="rounded-md border border-border bg-bg px-2 py-1 text-sm"
            />
            <p className="flex items-center justify-between text-xs text-fg-muted">
              <span>{turn ? 'Changed in this turn' : `${viewed} of ${all.length} viewed`}</span>
              <ChangeCounts added={list.data.linesAdded} removed={list.data.linesRemoved} />
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <DiffFileList
                files={files}
                selected={showingDiff ? open : undefined}
                focusRequest={focusRequest}
                onSelect={(path) => openFile(id, path)}
                onViewed={turn ? undefined : (file, viewed) => setViewed.mutate({ file, viewed })}
                onClose={() => show(id, 'chat')}
                comments={comments}
              />
              {list.data.total > all.length && (
                <p className="px-2 py-1 text-xs text-fg-muted">
                  {list.data.total - all.length} more files aren’t listed.
                </p>
              )}
            </div>
          </>
        )}
        {setViewed.error && (
          <p role="alert" className="text-sm text-danger">
            {setViewed.error.message}
          </p>
        )}
      </div>
    </section>
  )
}
