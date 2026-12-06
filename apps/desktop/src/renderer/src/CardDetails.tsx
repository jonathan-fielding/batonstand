import type { BoardCardDetails, BoardData, ProtocolError, Workspace } from '@batonstand/protocol'
import { Markdown } from '@batonstand/ui/transcript'
import { ExternalLink, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { rowStatus } from './sidebar-model.ts'
import { BUTTON, ICON_BUTTON, PRIMARY } from './ui.tsx'
import { StatusIcon } from './workspace-bits.tsx'

type Card = BoardData['cards'][number]

/**
 * A board's card opened: what it holds, as its extension gives it, with its column to change
 * and the board's actions as buttons. Its words come from the extension's service, so they're
 * shown as Markdown without raw HTML or pictures from the web.
 */
export function CardDetails({
  board,
  card,
  details,
  loading,
  error,
  workspace,
  moving,
  running,
  onMove,
  onAction,
  onOpenWorkspace,
  onClose,
}: {
  board: BoardData
  card: Card
  details: BoardCardDetails | null | undefined
  loading: boolean
  /** Why its details, a move or an action failed. */
  error: ProtocolError | null
  workspace: Workspace | undefined
  moving: boolean
  /** The action under way, if one is. */
  running: string | undefined
  onMove: (columnId: string) => void
  onAction: (actionId: string) => void
  onOpenWorkspace: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    // Opening it focuses its first control, the close button; the window itself is better,
    // for it shows no ring and Tab still reaches the buttons.
    dialog?.focus()
  }, [])
  const column = board.columns.find((one) => one.id === card.columnId)
  const busy = running !== undefined
  return (
    <dialog
      ref={ref}
      aria-label={card.title}
      data-testid="card-details"
      tabIndex={-1}
      onClose={onClose}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) onClose()
      }}
      className="m-auto h-[min(48rem,88vh)] w-[min(60rem,92vw)] overflow-hidden rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl outline-none backdrop:bg-black/30"
    >
      <div className="flex h-full flex-col text-sm">
        <header className="flex shrink-0 items-start gap-3 border-b border-border px-5 pt-4 pb-3">
          <div className="min-w-0 flex-1">
            {card.subtitle && (
              <p className="truncate text-xs text-fg-muted select-text">{card.subtitle}</p>
            )}
            <h2 className="text-lg font-semibold break-words select-text">{card.title}</h2>
            {card.badges && card.badges.length > 0 && (
              <p className="mt-1.5 flex flex-wrap gap-1 text-xs text-fg-muted">
                {card.badges.map((badge, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two badges may read alike
                  <span key={i} className="rounded bg-fg/10 px-1.5">
                    {badge}
                  </span>
                ))}
              </p>
            )}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className={ICON_BUTTON}>
            <X className="size-4" aria-hidden />
          </button>
        </header>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-5 py-2.5">
          {board.movable ? (
            <label className="flex items-center gap-1.5 text-xs text-fg-muted">
              Column
              <select
                aria-label="Column"
                value={card.columnId}
                disabled={moving || busy}
                onChange={(event) => onMove(event.target.value)}
                className="max-w-56 truncate rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm text-fg disabled:opacity-50"
              >
                {board.columns.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            column && <span className="text-xs text-fg-muted">{column.title}</span>
          )}
          {moving && (
            <LoaderCircle
              role="img"
              aria-label="Moving"
              className="size-3.5 animate-spin text-fg-muted"
            />
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {board.actions.map((action, i) => (
              <button
                key={action.id}
                type="button"
                disabled={busy}
                aria-busy={running === action.id}
                onClick={() => onAction(action.id)}
                className={`${i === 0 ? PRIMARY : BUTTON} flex items-center gap-1.5`}
              >
                {running === action.id && (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                )}
                {action.title}
              </button>
            ))}
            {workspace && (
              <button
                type="button"
                onClick={onOpenWorkspace}
                className={`${BUTTON} flex items-center gap-1.5`}
              >
                <StatusIcon status={rowStatus(workspace)} />
                Open {workspace.name}
              </button>
            )}
            {card.url && (
              <button
                type="button"
                title={card.url}
                onClick={() => window.open(card.url)}
                className={`${BUTTON} flex items-center gap-1.5`}
              >
                <ExternalLink className="size-3.5" aria-hidden />
                Open link
              </button>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="shrink-0 px-5 pt-2 text-danger select-text">
            {error.message}
          </p>
        )}
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto px-5 py-4 select-text">
            {details ? (
              <Markdown text={details.body || '_Nothing written._'} />
            ) : loading ? (
              <p className="text-fg-muted">Loading…</p>
            ) : (
              !error && <p className="text-fg-muted">It’s no longer there.</p>
            )}
          </div>
          {details && (details.facts.length > 0 || card.assignee) && (
            <dl className="w-64 shrink-0 overflow-y-auto border-l border-border px-4 py-4 text-xs select-text">
              {details.facts.map((fact, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two facts may be named alike
                <div key={i} className="mb-3">
                  <dt className="text-fg-muted">{fact.label}</dt>
                  <dd className="mt-0.5 text-sm break-words">{fact.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </dialog>
  )
}
