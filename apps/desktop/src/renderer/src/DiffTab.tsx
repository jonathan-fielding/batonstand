import type { DiffFile, DiffHunk, DiffList, ReviewThread, Workspace } from '@batonstand/protocol'
import {
  ChangeCounts,
  type DiffMode,
  type DiffNote,
  type DiffSelection,
  diffSections,
  FileDiffView,
  isViewedKey,
  lineKey,
  shownLines,
} from '@batonstand/ui/diff'
import { CommentEditor, ThreadCard } from '@batonstand/ui/review'
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import {
  useCenterTabs,
  useDiffList,
  useDiffSettings,
  useDiffTurn,
  useFileDiff,
  useSetViewed,
} from './diffs.ts'
import { FileImage, IMAGE } from './FileTab.tsx'
import { centreIn } from './scroll.ts'
import {
  draftKey,
  useCommentDrafts,
  useReviewNavigation,
  useReviews,
  useThreadActions,
} from './reviews.ts'

const MODES: { mode: DiffMode; label: string }[] = [
  { mode: 'inline', label: 'Inline' },
  { mode: 'split', label: 'Side by side' },
]

const Note = ({ children }: { children: ReactNode }) => (
  <p className="p-6 text-center text-sm text-fg-muted">{children}</p>
)

type Actions = ReturnType<typeof useThreadActions>

/** The text of the selected lines on the new side, as the diff shows them. */
function linesOf(hunks: readonly DiffHunk[], { startLine, endLine }: DiffSelection): string[] {
  return diffSections(hunks).flatMap((section) =>
    section.lines.flatMap((line) =>
      line.new !== undefined && line.new >= startLine && line.new <= endLine ? [line.text] : [],
    ),
  )
}

/** Threads with no line to sit under: outdated ones, and those outside what the diff shows. */
function Unplaced({ threads, actions }: { threads: ReviewThread[]; actions: Actions }) {
  if (threads.length === 0) return null
  return (
    <section
      aria-label="Comments on lines not shown"
      className="flex flex-col gap-2 border-b border-border p-2"
    >
      {threads.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} actions={actions.forThread(thread)} showCode />
      ))}
    </section>
  )
}

function FileBody({
  workspaceId,
  list,
  file,
  threads,
  actions,
  commentable,
}: {
  workspaceId: string
  list: DiffList
  file: DiffFile
  threads: ReviewThread[]
  actions: Actions
  /** Whether lines can be commented on here. */
  commentable: boolean
}) {
  const mode = useDiffSettings((s) => s.mode)
  const diff = useFileDiff(workspaceId, list, file)
  const key = draftKey(workspaceId, file.path)
  const kept = useCommentDrafts((s) => s.drafts[key])
  const draft = commentable ? kept : undefined
  const setDraft = useCommentDrafts((s) => s.set)
  const [saving, setSaving] = useState(false)
  const hunks = diff.data?.kind === 'text' ? diff.data.hunks : undefined
  const shown = useMemo(() => (hunks ? shownLines(hunks) : new Set<string>()), [hunks])

  // Each thread goes under the last of its lines, if the diff shows it.
  const placed = threads.filter((t) => t.location && shown.has(lineKey(t.side, t.location.endLine)))
  const unplaced = threads.filter((t) => !placed.includes(t))

  if (diff.error) {
    return (
      <p role="alert" className="p-3 text-sm text-danger">
        {diff.error.message}
      </p>
    )
  }
  if (!diff.data) return <Note>Loading…</Note>

  const notes: DiffNote[] = placed.map((thread) => ({
    key: thread.id,
    side: thread.side,
    line: thread.location?.endLine ?? thread.endLine,
    content: <ThreadCard thread={thread} actions={actions.forThread(thread)} />,
  }))
  if (draft) {
    const save = async () => {
      setSaving(true)
      try {
        await actions.add(file.path, draft)
        setDraft(key, undefined)
      } catch {
        // The error shows above; the text stays.
      } finally {
        setSaving(false)
      }
    }
    notes.push({
      key: 'draft',
      side: draft.selection.side,
      line: draft.selection.endLine,
      content: (
        <div className="max-w-3xl">
          <CommentEditor
            label="Comment"
            value={draft.body}
            onChange={(body) => setDraft(key, { ...draft, body })}
            onSubmit={() => void save()}
            onCancel={() => setDraft(key, undefined)}
            submitLabel="Comment"
            busy={saving}
            suggest={
              draft.selection.side === 'new' ? linesOf(hunks ?? [], draft.selection) : undefined
            }
          />
        </div>
      ),
    })
  }

  let body: ReactNode
  // The picture is the workspace's copy: a deleted one has none, and one turn's may have moved on.
  if (diff.data.kind === 'binary' && IMAGE.test(file.path) && file.status !== 'D' && commentable) {
    body = (
      <div className="flex h-full flex-col p-2">
        <FileImage workspaceId={workspaceId} path={file.path} />
      </div>
    )
  } else if (diff.data.kind === 'binary') {
    body = <Note>A binary file: there are no lines to show.</Note>
  } else if (diff.data.kind === 'too_large') {
    body = <Note>This diff is too large to show here.</Note>
  } else if (diff.data.hunks.length === 0) {
    body = (
      <Note>
        {file.oldPath
          ? `Renamed from ${file.oldPath}, with the same content.`
          : file.status === 'M'
            ? 'Only the file’s permissions changed.'
            : 'The file is empty.'}
      </Note>
    )
  } else {
    body = (
      <FileDiffView
        path={file.path}
        hunks={diff.data.hunks}
        mode={mode}
        notes={notes}
        selection={draft?.selection}
        onSelect={
          commentable
            ? (selection) =>
                setDraft(key, {
                  selection,
                  base: list.base,
                  tree: list.tree,
                  oldPath: file.oldPath,
                  body: draft?.body ?? '',
                })
            : undefined
        }
      />
    )
  }
  return (
    <>
      <Unplaced threads={unplaced} actions={actions} />
      {body}
    </>
  )
}

/** One changed file's diff, in the main area. Esc goes back to the chat; ⌃V marks it viewed. */
export function DiffTab({ workspace, path }: { workspace: Workspace; path: string }) {
  const list = useDiffList(workspace)
  const { mode, setMode } = useDiffSettings()
  const show = useCenterTabs((s) => s.show)
  const setViewed = useSetViewed(workspace.id)
  const file = list.data?.files.find((f) => f.path === path)
  const turn = useDiffTurn((s) => s.turns[workspace.id])
  const reviews = useReviews(workspace, turn ? undefined : list.data)
  // Files only change under chats that aren't working.
  const actions = useThreadActions(workspace.id, {
    canApply: workspace.activity !== 'working' && workspace.activity !== 'waiting',
  })
  // Comments on removed lines of a renamed file are kept under its old name.
  const threads = ((!turn && reviews.data) || []).filter(
    (t) => t.path === path || (t.side === 'old' && t.path === file?.oldPath),
  )
  const error = reviews.error ?? actions.error

  // ⌥⌘J/K: bring the chosen thread into view, once it's drawn.
  const scroller = useRef<HTMLDivElement>(null)
  const reveal = useReviewNavigation((s) => s.reveal)
  useEffect(() => {
    if (!reveal) return
    const card = scroller.current?.querySelector(`[data-thread="${CSS.escape(reveal)}"]`)
    if (!card) return
    const box = scroller.current
    const centre = () => box && centreIn(box, card)
    centre()
    // Rows above it are measured as they come near, which moves it: centre it again.
    requestAnimationFrame(() => requestAnimationFrame(centre))
    useReviewNavigation.getState().revealed()
  })

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') show(workspace.id, 'chat')
    else if (file && !turn && isViewedKey(event)) {
      event.preventDefault()
      setViewed.mutate({ file, viewed: !file.viewed })
    }
  }

  return (
    <section
      aria-label={`Changes to ${path}`}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-1.5 text-sm">
        <h2 className="min-w-0 truncate font-mono text-xs select-text" title={path}>
          {file?.oldPath ? `${file.oldPath} → ${path}` : path}
        </h2>
        {file && !file.isBinary && (
          <ChangeCounts added={file.linesAdded} removed={file.linesRemoved} />
        )}
        <span className="ml-auto flex items-center gap-3">
          {turn && <span className="text-xs text-fg-muted">As one turn changed it</span>}
          {file && !turn && (
            <label className="flex items-center gap-1.5 text-xs" title="⌃V">
              <input
                type="checkbox"
                checked={file.viewed}
                onChange={(event) => setViewed.mutate({ file, viewed: event.target.checked })}
                className="accent-accent"
              />
              Viewed
            </label>
          )}
          <fieldset aria-label="Layout" className="flex rounded-md border border-border text-xs">
            {MODES.map((option) => (
              <button
                key={option.mode}
                type="button"
                aria-pressed={mode === option.mode}
                onClick={() => setMode(option.mode)}
                className="rounded-md px-2 py-0.5 text-fg-muted aria-pressed:bg-fg/10 aria-pressed:text-fg"
              >
                {option.label}
              </button>
            ))}
          </fieldset>
        </span>
      </header>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-1 text-sm text-danger">
          {error.message}
        </p>
      )}
      {/* Focusable, so the arrow keys and Page Down scroll it. */}
      <div
        key={path}
        ref={scroller}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region
        tabIndex={0}
        data-testid="diff-scroll"
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {list.error ? (
          <p role="alert" className="p-3 text-sm text-danger">
            {list.error.message}
          </p>
        ) : !list.data ? (
          <Note>Loading…</Note>
        ) : file ? (
          <FileBody
            workspaceId={workspace.id}
            list={list.data}
            file={file}
            threads={threads}
            actions={actions}
            commentable={!turn}
          />
        ) : (
          <>
            <Unplaced threads={threads} actions={actions} />
            <Note>This file has no changes in this view.</Note>
          </>
        )}
      </div>
    </section>
  )
}
