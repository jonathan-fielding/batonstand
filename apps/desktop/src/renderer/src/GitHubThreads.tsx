import type { GitHubReviewThread } from '@batonstand/protocol'
import { summaryOf } from '@batonstand/ui/review'
import { ChevronRight, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { useCenterTabs } from './diffs.ts'
import { shownPullRequest, usePullRequestLinks, usePullRequests } from './pull-requests.ts'

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** Where a thread is: its lines now, else where it was written. */
function placeOf(thread: GitHubReviewThread): string {
  const end = thread.line ?? thread.originalLine
  const start = thread.line !== null ? thread.startLine : null
  if (end === null) return fileName(thread.path)
  return `${fileName(thread.path)}:${start !== null && start !== end ? `${start}–${end}` : end}`
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const SMALL_BUTTON =
  'flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 hover:bg-fg/5 disabled:opacity-40'

function Thread({
  thread,
  onOpenFile,
  onReply,
  onResolve,
}: {
  thread: GitHubReviewThread
  onOpenFile: (path: string) => void
  onReply: (body: string) => Promise<unknown>
  onResolve: (resolved: boolean) => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const send = async (run: () => Promise<unknown>, after?: () => void) => {
    setBusy(true)
    setError(undefined)
    try {
      await run()
      after?.()
    } catch (caught) {
      setError((caught as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const first = thread.comments[0]
  const more = thread.totalComments - thread.comments.length
  return (
    <li
      data-github-thread={thread.id}
      data-resolved={thread.resolved || undefined}
      data-outdated={thread.outdated || undefined}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-baseline gap-2 rounded px-1.5 py-0.5 text-left hover:bg-fg/5"
      >
        <ChevronRight
          className={`size-3 shrink-0 self-center text-fg-muted transition-transform ${open ? 'rotate-90' : ''}`}
          aria-hidden
        />
        <span className="shrink-0 font-mono text-fg-muted">{placeOf(thread)}</span>
        <span className="truncate">
          {first?.author && <span className="font-medium">{first.author}: </span>}
          {summaryOf(first?.body ?? '')}
        </span>
        <span className="ml-auto flex shrink-0 gap-1.5">
          {thread.outdated && <span className="text-warning">Outdated</span>}
          {thread.resolved && <span className="text-success">Resolved</span>}
          {thread.totalComments > 1 && (
            <span className="text-fg-muted" title="Comments in the thread">
              {thread.totalComments}
            </span>
          )}
        </span>
      </button>
      {open && (
        <div className="mb-1 ml-5 flex flex-col gap-1.5 border-l border-border py-1 pl-2">
          {thread.comments.map((comment) => (
            <article key={comment.id} className="flex flex-col gap-0.5">
              <header className="flex items-baseline gap-2 text-fg-muted">
                <span className="font-medium text-fg">{comment.author ?? 'Someone'}</span>
                <time dateTime={comment.createdAt}>{when(comment.createdAt)}</time>
              </header>
              <p className="break-words whitespace-pre-wrap select-text">{comment.body}</p>
            </article>
          ))}
          {more > 0 && (
            <p className="text-fg-muted">
              {more} more {more === 1 ? 'reply' : 'replies'} on GitHub.
            </p>
          )}
          <form
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault()
              if (reply.trim())
                void send(
                  () => onReply(reply.trim()),
                  () => setReply(''),
                )
            }}
          >
            <textarea
              aria-label="Reply on GitHub"
              placeholder="Reply on GitHub"
              rows={2}
              value={reply}
              onChange={(event) => setReply(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.metaKey)
                  event.currentTarget.form?.requestSubmit()
              }}
              className="resize-y rounded-md border border-border bg-bg px-1.5 py-1"
            />
            {error && (
              <p role="alert" className="text-danger">
                {error}
              </p>
            )}
          </form>
          <span className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={busy || !reply.trim()}
              onClick={() =>
                void send(
                  () => onReply(reply.trim()),
                  () => setReply(''),
                )
              }
              className={SMALL_BUTTON}
            >
              Reply
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void send(() => onResolve(!thread.resolved))}
              className={SMALL_BUTTON}
            >
              {thread.resolved ? 'Unresolve' : 'Resolve'}
            </button>
            <button type="button" onClick={() => onOpenFile(thread.path)} className={SMALL_BUTTON}>
              Open file
            </button>
            {first && (
              <button type="button" onClick={() => window.open(first.url)} className={SMALL_BUTTON}>
                Open on GitHub
                <ExternalLink className="size-3" aria-hidden />
              </button>
            )}
          </span>
        </div>
      )}
    </li>
  )
}

/**
 * The linked pull request's review threads from GitHub, kept in step by
 * the status polling. Unresolved ones are listed; resolved ones on request.
 */
export function GitHubThreads({ workspaceId }: { workspaceId: string }) {
  const pullRequest = shownPullRequest(usePullRequests(workspaceId))
  const openFile = useCenterTabs((s) => s.openFile)
  const { replyToThread, resolveThread } = usePullRequestLinks(workspaceId)
  const [showResolved, setShowResolved] = useState(false)
  const threads = pullRequest?.status?.threads ?? []
  if (threads.length === 0 || !pullRequest) return null
  const unresolved = threads.filter((thread) => !thread.resolved)
  const resolved = threads.length - unresolved.length
  const shown = showResolved ? threads : unresolved
  return (
    <section
      aria-label="GitHub review comments"
      className="flex max-h-[40%] shrink-0 flex-col gap-1"
    >
      <header className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <h3>
          #{pullRequest.number} on GitHub: {unresolved.length} unresolved{' '}
          {unresolved.length === 1 ? 'thread' : 'threads'}
        </h3>
        {resolved > 0 && (
          <button
            type="button"
            aria-pressed={showResolved}
            onClick={() => setShowResolved(!showResolved)}
            className="rounded-md border border-border px-2 py-0.5 aria-pressed:border-accent aria-pressed:text-fg"
          >
            {resolved} resolved
          </button>
        )}
      </header>
      {shown.length > 0 && (
        <ul className="min-h-0 overflow-y-auto text-xs">
          {shown.map((thread) => (
            <Thread
              key={thread.id}
              thread={thread}
              onOpenFile={(path) => openFile(workspaceId, path)}
              onReply={(body) =>
                replyToThread.mutateAsync({ id: pullRequest.id, threadId: thread.id, body })
              }
              onResolve={(resolved) =>
                resolveThread.mutateAsync({ id: pullRequest.id, threadId: thread.id, resolved })
              }
            />
          ))}
        </ul>
      )}
    </section>
  )
}
