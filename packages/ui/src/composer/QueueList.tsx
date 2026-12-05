import { displayMessage, leadingCommand, type MessageAttachment } from '@batonstand/protocol'
import { ArrowDown, ArrowUp, GripVertical, Pause, Pencil, Play, Send, X } from 'lucide-react'
import { useRef, useState } from 'react'

export interface QueueItem {
  id: string
  message: string
  attachments?: readonly MessageAttachment[]
  /** The extension that sent it, if the user didn't. */
  senderExtension?: string
  planMode?: boolean
}

export interface QueueListProps {
  items: readonly QueueItem[]
  /** A turn is running: "Steer" sends into it; otherwise the button sends now. */
  running: boolean
  /** The user stopped the queue: nothing is sent from it until it's resumed. */
  paused: boolean
  onPause: (paused: boolean) => void
  /** Why the queue isn't moving, when there's a reason other than a running turn. */
  waitingFor?: string
  onEdit: (id: string, message: string) => void
  /** Moves `id` before `before`, or to the end. */
  onMove: (id: string, before: string | undefined) => void
  onCancel: (id: string) => void
  onSteer: (id: string) => void
  /** Held while being edited, so it isn't sent half-changed. */
  onHold: (id: string, held: boolean) => void
}

/** What a queued message carries while it's dragged. */
const DRAG_TYPE = 'application/x-batonstand-queued'

const ICON_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-fg/10 hover:text-fg disabled:opacity-30'

/**
 * The pending messages above the composer: each one can be edited, moved
 * (by dragging or with the arrows), cancelled or promoted to steer. They send one per turn,
 * top first, unless the queue is paused.
 */
export function QueueList(props: QueueListProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  // Enter, Esc and blur can all end one edit: only the first counts.
  const ending = useRef<string | null>(null)
  /** The message a dragged one is over. */
  const [over, setOver] = useState<string | null>(null)
  if (props.items.length === 0) return null
  const finishEdit = (save: boolean) => {
    if (!editing || ending.current === editing.id) return
    ending.current = editing.id
    const text = editing.text.trim()
    if (save && text) props.onEdit(editing.id, text)
    props.onHold(editing.id, false)
    setEditing(null)
  }
  /** Dropped on a message, the dragged one takes its place; the rest shift towards the gap. */
  const drop = (id: string, onto: string) => {
    const from = props.items.findIndex((item) => item.id === id)
    const to = props.items.findIndex((item) => item.id === onto)
    if (from === -1 || to === -1 || from === to) return
    props.onMove(id, from < to ? props.items[to + 1]?.id : onto)
  }
  const label = props.paused
    ? 'Queue paused: nothing is sent until you resume it'
    : (props.waitingFor ??
      (props.running
        ? 'Queued: sends when Claude finishes'
        : 'Queued: sends after your next message, or send one now'))
  return (
    <section aria-label="Queued messages" className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-fg-muted">{label}</p>
        <button
          type="button"
          onClick={() => props.onPause(!props.paused)}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-fg/10 hover:text-fg"
        >
          {props.paused ? (
            <Play className="size-3" aria-hidden />
          ) : (
            <Pause className="size-3" aria-hidden />
          )}
          {props.paused ? 'Resume queue' : 'Pause queue'}
        </button>
      </div>
      <ol className="flex flex-col gap-1">
        {props.items.map((item, i) => {
          const next = props.items[i + 2]?.id
          const isEditing = editing?.id === item.id
          // A command runs only at the start of a turn.
          const waits = props.running && leadingCommand(item.message) !== undefined
          return (
            <li
              key={item.id}
              data-queued-id={item.id}
              // Not while editing: dragging then selects text.
              draggable={!isEditing}
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, item.id)
                event.dataTransfer.effectAllowed = 'move'
              }}
              onDragEnd={() => setOver(null)}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
                event.preventDefault()
                setOver(item.id)
              }}
              onDragLeave={() => setOver((id) => (id === item.id ? null : id))}
              onDrop={(event) => {
                const id = event.dataTransfer.getData(DRAG_TYPE)
                if (!id) return
                event.preventDefault()
                event.stopPropagation()
                setOver(null)
                drop(id, item.id)
              }}
              className={`flex items-start gap-1 rounded-md border bg-bg-elevated px-2 py-1 text-sm ${over === item.id ? 'border-accent' : 'border-border'}`}
            >
              {!isEditing && (
                <GripVertical
                  className="mt-1 size-3.5 shrink-0 cursor-grab text-fg-muted"
                  aria-hidden
                />
              )}
              {isEditing ? (
                <textarea
                  aria-label="Edit queued message"
                  // biome-ignore lint/a11y/noAutofocus: the user just asked to edit this one
                  autoFocus
                  value={editing.text}
                  onChange={(event) => setEditing({ id: item.id, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      finishEdit(true)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      finishEdit(false)
                    }
                  }}
                  onBlur={() => finishEdit(true)}
                  rows={Math.min(6, editing.text.split('\n').length)}
                  className="min-w-0 flex-1 resize-none bg-transparent outline-none"
                />
              ) : (
                <p
                  data-testid="queued-message"
                  className="line-clamp-2 min-w-0 flex-1 py-0.5 whitespace-pre-wrap"
                >
                  {displayMessage(item.message)}
                </p>
              )}
              {item.senderExtension && (
                <span className="max-w-40 shrink-0 truncate py-0.5 text-xs text-fg-muted">
                  from {item.senderExtension}
                  {item.planMode && ', plan mode'}
                </span>
              )}
              {item.attachments?.map((attachment) => (
                <span
                  key={attachment.path}
                  title={attachment.path}
                  className="max-w-40 shrink-0 truncate py-0.5 text-xs text-fg-muted"
                >
                  +{' '}
                  {attachment.kind === 'file'
                    ? attachment.name
                    : `review comments · ${attachment.threads}`}
                </span>
              ))}
              {!isEditing && (
                <>
                  <button
                    type="button"
                    aria-label="Edit"
                    title="Edit"
                    className={ICON_BUTTON}
                    onClick={() => {
                      ending.current = null
                      props.onHold(item.id, true)
                      setEditing({ id: item.id, text: item.message })
                    }}
                  >
                    <Pencil className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label="Move up"
                    title="Move up"
                    disabled={i === 0}
                    className={ICON_BUTTON}
                    onClick={() => props.onMove(item.id, props.items[i - 1]?.id)}
                  >
                    <ArrowUp className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label="Move down"
                    title="Move down"
                    disabled={i === props.items.length - 1}
                    className={ICON_BUTTON}
                    onClick={() => props.onMove(item.id, next)}
                  >
                    <ArrowDown className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={props.running ? 'Steer' : 'Send now'}
                    title={
                      waits
                        ? 'A command can’t join a running turn'
                        : props.running
                          ? 'Steer: send it into the running turn'
                          : 'Send now'
                    }
                    disabled={waits}
                    className={ICON_BUTTON}
                    onClick={() => props.onSteer(item.id)}
                  >
                    <Send className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel"
                    title="Cancel"
                    className={ICON_BUTTON}
                    onClick={() => props.onCancel(item.id)}
                  >
                    <X className="size-3.5" aria-hidden />
                  </button>
                </>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
