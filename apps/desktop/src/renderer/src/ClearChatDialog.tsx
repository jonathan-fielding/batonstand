import { useEffect, useRef } from 'react'

/** What `/clear` was to do. */
export type ClearChoice = 'clear' | 'new' | 'cancel'

const BUTTON = 'rounded-md border border-border px-3 py-1 hover:bg-fg/5'

/** Asks what a `/clear` should do, in a modal dialog: Esc backs out. */
export function ClearChatDialog({
  running,
  onChoose,
}: {
  /** Claude is working: clearing waits for it to finish. */
  running: boolean
  onChoose: (choice: ClearChoice) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const fresh = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    // The choice that changes nothing in this chat.
    fresh.current?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label="Clear this chat?"
      onClose={() => onChoose('cancel')}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape') {
          event.preventDefault()
          onChoose('cancel')
        }
      }}
      className="m-auto w-[min(30rem,90vw)] rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <div className="flex flex-col gap-3 p-4 text-sm">
        <h2 className="text-base font-medium">Clear this chat?</h2>
        <p>
          Clearing empties this chat, and Claude forgets what was said in it
          {running ? ', once it has finished what it’s doing' : ''}. Your files stay as they are. A
          new chat leaves this one as it is.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => onChoose('cancel')} className={`${BUTTON} mr-auto`}>
            Cancel
          </button>
          <button type="button" onClick={() => onChoose('clear')} className={BUTTON}>
            Clear this chat
          </button>
          <button
            ref={fresh}
            type="button"
            onClick={() => onChoose('new')}
            className="rounded-md bg-accent px-3 py-1 text-on-accent hover:opacity-90"
          >
            Start a new chat
          </button>
        </div>
      </div>
    </dialog>
  )
}
