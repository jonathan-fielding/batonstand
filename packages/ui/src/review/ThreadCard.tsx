import type { ReviewThread } from '@batonstand/protocol'
import { useState } from 'react'
import { DiffView, diffHunks } from '../transcript/DiffView.tsx'
import { Markdown } from '../transcript/Markdown.tsx'
import { bodyParts } from './body.ts'
import { CommentEditor } from './CommentEditor.tsx'

const ACTION = 'rounded px-1 text-xs text-fg-muted hover:bg-fg/10 hover:text-fg'

export const lineLabel = ({ startLine, endLine }: { startLine: number; endLine: number }) =>
  startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`

/** A comment's text, with each suggestion as the change it proposes to the commented lines. */
function Body({
  body,
  thread,
  onApply,
}: {
  body: string
  thread: ReviewThread
  /** Puts the `index`th suggestion into the file; left out where that isn't possible. */
  onApply?: (index: number) => void
}) {
  const start = thread.location?.startLine ?? thread.startLine
  let suggestions = 0
  return (
    <div className="flex flex-col gap-1.5">
      {bodyParts(body).map((part, i) => {
        const index = part.kind === 'suggestion' ? suggestions++ : 0
        return part.kind === 'text' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are in a fixed order
          <Markdown key={i} text={part.text} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts are in a fixed order
          <figure key={i} data-testid="suggestion" className="rounded-md border border-border">
            <figcaption className="flex items-center justify-between gap-2 border-b border-border px-2 py-0.5 text-xs text-fg-muted">
              Suggested change
              {onApply && (
                <button
                  type="button"
                  title="Put this change into the file"
                  className={`${ACTION} select-none`}
                  onClick={() => onApply(index)}
                >
                  Apply
                </button>
              )}
            </figcaption>
            <DiffView
              hunks={diffHunks(
                thread.code.map((line) => `${line}\n`).join(''),
                part.lines.map((line) => `${line}\n`).join(''),
              ).map((hunk) => ({
                ...hunk,
                oldStart: hunk.oldStart + start - 1,
                newStart: hunk.newStart + start - 1,
              }))}
              className="max-h-80"
            />
          </figure>
        )
      })}
    </div>
  )
}

export interface ThreadActions {
  onReply: (body: string) => Promise<unknown>
  onEdit: (commentId: string, body: string) => Promise<unknown>
  onDelete: (commentId: string) => void
  onResolve: (resolved: boolean) => void
  /** Puts a comment's `index`th suggestion into the file. */
  onApply?: (commentId: string, index: number) => void
  /** Attaches the thread to the next message. */
  onAttach?: () => void
  attached?: boolean
}

/** A comment thread. Resolved ones fold away until opened. */
export function ThreadCard({
  thread,
  actions,
  showCode = false,
}: {
  thread: ReviewThread
  actions: ThreadActions
  /** For a thread shown away from its lines: the lines it's about. */
  showCode?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [writing, setWriting] = useState<{ commentId?: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const sent = thread.comments.every((c) => c.sent)
  const folded = thread.resolved && !open

  const save = async () => {
    if (!writing) return
    setBusy(true)
    try {
      if (writing.commentId) await actions.onEdit(writing.commentId, writing.text)
      else await actions.onReply(writing.text)
      setWriting(undefined)
    } catch {
      // The caller shows the error; the text stays.
    } finally {
      setBusy(false)
    }
  }

  return (
    <article
      aria-label={`Comment on ${thread.path}, ${lineLabel(thread.location ?? thread)}`}
      data-thread={thread.id}
      data-resolved={thread.resolved || undefined}
      className="max-w-3xl rounded-md border border-border bg-bg-elevated font-sans text-sm whitespace-normal select-text"
    >
      <header className="flex items-center gap-2 px-2 py-1 text-xs text-fg-muted select-none">
        <span>
          {thread.side === 'old' ? 'Removed ' : ''}
          {lineLabel(thread.location ?? thread)}
        </span>
        {!thread.location && <span className="text-warning">Outdated</span>}
        {thread.comments[0]?.author === 'agent' ? (
          <span>From Claude</span>
        ) : (
          sent && <span>Sent to Claude</span>
        )}
        {thread.resolved && <span className="text-success">Resolved</span>}
        <span className="ml-auto flex gap-1">
          {thread.resolved && (
            <button type="button" className={ACTION} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'}
            </button>
          )}
          {actions.onAttach && !thread.resolved && (
            <button
              type="button"
              className={ACTION}
              disabled={actions.attached}
              onClick={actions.onAttach}
            >
              {actions.attached ? 'In message' : 'Add to chat'}
            </button>
          )}
          <button
            type="button"
            className={ACTION}
            onClick={() => actions.onResolve(!thread.resolved)}
          >
            {thread.resolved ? 'Reopen' : 'Resolve'}
          </button>
        </span>
      </header>
      {!folded && (
        <div className="flex flex-col gap-2 border-t border-border px-2 py-2">
          {showCode && (
            <pre className="max-h-40 overflow-auto rounded border border-border bg-bg p-1.5 font-mono text-xs whitespace-pre-wrap">
              {thread.code.join('\n')}
            </pre>
          )}
          {thread.comments.map((comment, i) => (
            <div
              key={comment.id}
              data-testid="review-comment"
              data-author={comment.author}
              className={`group ${i > 0 ? 'border-l-2 border-border pl-2' : ''}`}
            >
              {writing?.commentId === comment.id ? (
                <CommentEditor
                  label="Edit comment"
                  value={writing.text}
                  onChange={(text) => setWriting({ commentId: comment.id, text })}
                  onSubmit={() => void save()}
                  onCancel={() => setWriting(undefined)}
                  submitLabel="Save"
                  busy={busy}
                  suggest={thread.code}
                />
              ) : (
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    {comment.author === 'agent' && (
                      <p className="mb-0.5 text-xs font-medium text-accent">Claude</p>
                    )}
                    <Body
                      body={comment.body}
                      thread={thread}
                      onApply={
                        // Only where the lines still are, in the file as it will be.
                        actions.onApply &&
                        thread.location &&
                        thread.side === 'new' &&
                        !thread.resolved
                          ? (index) => actions.onApply?.(comment.id, index)
                          : undefined
                      }
                    />
                  </div>
                  <span className="flex shrink-0 gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      className={ACTION}
                      onClick={() => setWriting({ commentId: comment.id, text: comment.body })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={ACTION}
                      onClick={() => actions.onDelete(comment.id)}
                    >
                      Delete
                    </button>
                  </span>
                </div>
              )}
            </div>
          ))}
          {writing && !writing.commentId ? (
            <CommentEditor
              label="Reply"
              value={writing.text}
              onChange={(text) => setWriting({ text })}
              onSubmit={() => void save()}
              onCancel={() => setWriting(undefined)}
              submitLabel="Reply"
              busy={busy}
            />
          ) : (
            <button
              type="button"
              className={`${ACTION} self-start`}
              onClick={() => setWriting({ text: '' })}
            >
              Reply
            </button>
          )}
        </div>
      )}
    </article>
  )
}
