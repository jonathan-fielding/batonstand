import { type ReactNode, useEffect, useRef, useState } from 'react'

/**
 * The modal the palette, quick open and search in files share: near the top of the window, gone
 * on Esc or a click outside, with the keyboard given back to where it was.
 */
export function SearchDialog({
  label,
  testId,
  onClose,
  children,
}: {
  label: string
  testId: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const before = document.activeElement
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    dialog?.querySelector('input')?.focus()
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      data-testid={testId}
      // The dialog itself is only what's around the panel.
      onClick={(event) => event.target === ref.current && onClose()}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          onClose()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      className="mx-auto mt-[12vh] mb-auto w-[min(40rem,90vw)] overflow-hidden rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      {children}
    </dialog>
  )
}

/**
 * Which row of a search dialog is selected, as props for its `Command`: the first of each new
 * list, until another is chosen. Left to itself, cmdk loses its place when the rows arrive
 * after the keystroke that asked for them.
 */
export function useListSelection(rows: readonly string[]) {
  const list = rows.join('\n')
  const [chosen, setChosen] = useState({ list: '', value: '' })
  const kept = chosen.list === list && rows.includes(chosen.value)
  // A new list is read from its top.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `list` says when it's a new one
  useEffect(() => {
    document.querySelector('dialog[open] [cmdk-list]')?.scrollTo({ top: 0 })
  }, [list])
  return {
    value: kept ? chosen.value : (rows[0] ?? ''),
    onValueChange: (value: string) => setChosen({ list, value }),
  }
}

/** The look of a search dialog's input, list and rows. */
export const SEARCH_INPUT =
  'w-full border-b border-border bg-transparent px-4 py-3 text-sm outline-none select-text'
export const SEARCH_LIST = 'max-h-[55vh] overflow-y-auto p-1'
export const SEARCH_ITEM =
  'flex cursor-default items-center gap-2 rounded-md px-3 py-1.5 text-sm data-[selected=true]:bg-fg/10'
export const SEARCH_NOTE = 'px-3 py-2 text-sm text-fg-muted'
