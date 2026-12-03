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

/** What a place cards can be dropped on needs, and whether one is over it. */
function useDropTarget(onDrop: ((cardId: string) => void) | undefined) {
  const [over, setOver] = useState(false)
  const accepts = (event: DragEvent) =>
    onDrop !== undefined && event.dataTransfer.types.includes(DRAG_TYPE)
  return {
    over,
    props: {
      onDragOver: (event: DragEvent) => {
        if (!accepts(event)) return
        event.preventDefault()
        setOver(true)
      },
      onDragLeave: (event: DragEvent) => {
        // Moving over its own cards isn't leaving.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (event: DragEvent) => {
        setOver(false)
        const card = event.dataTransfer.getData(DRAG_TYPE)
        if (!card || !onDrop) return
        event.preventDefault()
        onDrop(card)
      },
    },
  }
}

/** A column's cards, the first of them and a button for the rest. */
function Cards<T>({ cards, children }: { cards: readonly T[]; children: (card: T) => ReactNode }) {
  const [all, setAll] = useState(false)
  return (
    <>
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
    </>
  )
}

/** How many cards, and of how many it's meant to hold. */
export function CardCount({ count, limit }: { count: number; limit?: number }) {
  const full = limit !== undefined && count > limit
  return (
    <span
      data-testid="column-count"
      title={full ? `More than its limit of ${limit}` : undefined}
      className={full ? 'text-warning' : undefined}
    >
      {limit === undefined ? count : `${count} / ${limit}`}
    </span>
  )
}

/** A column's width, the same in its heading and in each swimlane. */
export const COLUMN_WIDTH = 'min-w-44 max-w-72 flex-1'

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
  const drop = useDropTarget(onDrop)
  return (
    <section
      aria-label={title}
      data-column={id}
      {...drop.props}
      className={`flex ${COLUMN_WIDTH} flex-col rounded-lg border p-2 ${drop.over ? 'border-accent bg-accent/5' : 'border-transparent bg-fg/5'}`}
    >
      <h2 className="flex items-center justify-between gap-2 px-1 pb-2 text-xs font-medium text-fg-muted">
        <span className="truncate">{title}</span>
        <CardCount count={cards.length} limit={limit} />
      </h2>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        <Cards cards={cards}>{children}</Cards>
      </ul>
    </section>
  )
}

/** One column's part of a swimlane: its cards, without a heading, growing to hold them. */
export function KanbanCell<T>({
  id,
  label,
  cards,
  onDrop,
  children,
}: {
  id: string
  /** The column's and the lane's names. */
  label: string
  cards: readonly T[]
  onDrop?: (cardId: string) => void
  children: (card: T) => ReactNode
}) {
  const drop = useDropTarget(onDrop)
  return (
    <ul
      aria-label={label}
      data-column={id}
      {...drop.props}
      className={`flex ${COLUMN_WIDTH} min-h-12 flex-col gap-2 rounded-lg border p-2 ${drop.over ? 'border-accent bg-accent/5' : 'border-transparent bg-fg/5'}`}
    >
      <Cards cards={cards}>{children}</Cards>
    </ul>
  )
}
