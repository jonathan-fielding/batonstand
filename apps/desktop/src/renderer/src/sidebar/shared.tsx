import { ChevronDown, ChevronRight } from 'lucide-react'
import { type KeyboardEvent, useState } from 'react'

/** And an item under Search, by its id. */
export const NAV_DRAG_TYPE = 'application/x-batonstand-nav'

/**
 * The sidebar's grid, as in the settings menu: an icon, then a label, with room around both.
 * Every row's icon and label line up.
 */
export const NAV_ITEM = 'flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm'

export const SELECTED = 'bg-accent/15'

export const NAV_ICON = 'size-4 shrink-0 text-fg-muted'

/** ⇧F10 opens an item's context menu, which a Mac's keyboard otherwise can't. */
export function openMenuByKey(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'F10' || !event.shiftKey) return
  event.preventDefault()
  const { left, bottom } = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, clientX: left + 24, clientY: bottom }),
  )
}

/** A small inline text field: ↵ saves, Esc cancels, leaving it saves what's there. */
export function NameInput({
  label,
  initial = '',
  placeholder = '🐛 Section name',
  maxLength,
  className = 'mx-1 mt-4 w-[calc(100%-0.5rem)]',
  onDone,
}: {
  label: string
  initial?: string
  placeholder?: string
  maxLength?: number
  /** Its place and width. */
  className?: string
  onDone: (text: string | null) => void
}) {
  const [text, setText] = useState(initial)
  return (
    <input
      aria-label={label}
      // biome-ignore lint/a11y/noAutofocus: shown because the user asked to name something
      autoFocus
      value={text}
      placeholder={placeholder}
      maxLength={maxLength}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          setText('')
          onDone(null)
        }
      }}
      onBlur={() => onDone(text.trim() || null)}
      className={`${className} rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text`}
    />
  )
}

/** The chevron that opens and closes what a group holds. */
export function GroupToggle({
  open,
  what,
  onToggle,
}: {
  open: boolean
  /** What it shows or hides, for its name: "the workspaces of web". */
  what: string
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${what}`}
      onClick={onToggle}
      className="rounded p-1.5 text-fg-muted hover:text-fg"
    >
      {open ? (
        <ChevronDown className="size-3" aria-hidden />
      ) : (
        <ChevronRight className="size-3" aria-hidden />
      )}
    </button>
  )
}
