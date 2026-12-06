import { type ReactNode, useEffect, useRef } from 'react'

/**
 * A question to confirm, in a modal dialog: Esc or Cancel backs out, and the confirming button
 * has the focus.
 */
export function ConfirmDialog({
  title,
  confirmLabel,
  busy,
  error,
  cautious,
  fields,
  disabled,
  wide,
  onConfirm,
  onCancel,
  children,
}: {
  title: string
  confirmLabel: string
  /** The action is under way. */
  busy?: boolean
  error?: string
  /** Something would be lost: Cancel has the focus instead. */
  cautious?: boolean
  /** It asks for something to be filled in: the first field has the focus instead. */
  fields?: boolean
  /** It can't be confirmed yet. */
  disabled?: boolean
  /** It has a lot to say: wider, so its lines wrap less. */
  wide?: boolean
  onConfirm: () => void
  onCancel: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    // Opening it has focused the first field.
    if (fields) return
    const preferred = cautious ? cancel : confirm
    preferred.current?.focus()
  }, [cautious, fields])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onCancel}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape') {
          event.preventDefault()
          if (!busy) onCancel()
        }
      }}
      onCancel={(event) => busy && event.preventDefault()}
      className={`m-auto max-h-[90vh] ${wide ? 'w-[min(42rem,90vw)]' : 'w-[min(28rem,90vw)]'} overflow-hidden rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30`}
    >
      {/* However long it is, its title and buttons stay in view: only what's between scrolls. */}
      <div className="flex max-h-[90vh] flex-col text-sm">
        <h2 className="shrink-0 px-4 pt-4 pb-3 text-base font-medium">{title}</h2>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4">
          {children}
          {error && (
            <p role="alert" className="text-danger">
              {error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-2 px-4 pt-3 pb-4">
          <button
            ref={cancel}
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-md border border-border px-3 py-1 hover:bg-fg/5 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            ref={confirm}
            type="button"
            disabled={busy || disabled}
            onClick={onConfirm}
            className="rounded-md bg-accent px-3 py-1 text-on-accent hover:opacity-90 disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  )
}
