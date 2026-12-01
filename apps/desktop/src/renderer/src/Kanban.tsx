import { type DragEvent, type ReactNode, useState } from 'react'

/** The columns of a board of cards: the Dashboard's, and extensions' boards. */

/** A card being dragged; not the sidebar's type, so a card isn't pinned by dropping it there. */
const DRAG_TYPE = 'application/x-batonstand-card'
/** How many cards a column shows before it's asked for the rest. */
const SHOWN = 30

/** What a card needs on its `li` to be dragged to another column. */
export const draggableCard = (id: string) => ({
  draggable: true,
  onDragStart: (event: DragEvent) => {
    event.dataTransfer.setData(DRAG_TYPE, id)
    event.dataTransfer.effectAllowed = 'move'
  },
})

export function KanbanColumn<T>({
  id,
  title,
  cards,
  limit,
  onDrop,
  children,
}: {
  id: string
  title: string
  cards: readonly T[]
  /** How many cards it's meant to hold at most. */
  limit?: number
  /** A card was dropped here; without it, cards can't be. */
  onDrop?: (cardId: string) => void
  /** One card, as an `li` with a key. */
  children: (card: T) => ReactNode
}) {
  const [over, setOver] = useState(false)
  const [all, setAll] = useState(false)
  const accepts = (event: DragEvent) =>
    onDrop !== undefined && event.dataTransfer.types.includes(DRAG_TYPE)
  const full = limit !== undefined && cards.length > limit
  return (
    <section
      aria-label={title}
      data-column={id}
      onDragOver={(event) => {
        if (!accepts(event)) return
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={(event) => {
        // Moving over its own cards isn't leaving.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(event) => {
        setOver(false)
        const card = event.dataTransfer.getData(DRAG_TYPE)
        if (!card || !onDrop) return
        event.preventDefault()
        onDrop(card)
      }}
      className={`flex min-w-44 max-w-72 flex-1 flex-col rounded-lg border p-2 ${over ? 'border-accent bg-accent/5' : 'border-transparent bg-fg/5'}`}
    >
      <h2 className="flex items-center justify-between gap-2 px-1 pb-2 text-xs font-medium text-fg-muted">
        <span className="truncate">{title}</span>
        <span
          data-testid="column-count"
          title={full ? `More than its limit of ${limit}` : undefined}
          className={full ? 'text-warning' : undefined}
        >
          {limit === undefined ? cards.length : `${cards.length} / ${limit}`}
        </span>
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {(all ? cards : cards.slice(0, SHOWN)).map(children)}
        {!all && cards.length > SHOWN && (
          <li>
            <button
              type="button"
              onClick={() => setAll(true)}
              className="w-full rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-fg/5"
            >
              Show {cards.length - SHOWN} more
            </button>
          </li>
        )}
      </ul>
    </section>
  )
}
