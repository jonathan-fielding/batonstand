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
      className="m-auto w-[min(28rem,90vw)] rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <div className="flex flex-col gap-3 p-4 text-sm">
        <h2 className="text-base font-medium">{title}</h2>
        {children}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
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
