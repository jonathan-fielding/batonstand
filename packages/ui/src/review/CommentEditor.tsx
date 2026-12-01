import { useEffect, useRef } from 'react'
import { suggestionBlock } from './body.ts'

const BUTTON = 'rounded-md border border-border px-2 py-0.5 text-xs'

/** Writes a comment or a reply. ⌘↵ saves, Esc cancels. */
export function CommentEditor({
  label,
  value,
  onChange,
  onSubmit,
  onCancel,
  submitLabel,
  busy,
  suggest,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  submitLabel: string
  busy?: boolean
  /** The commented lines, which "Add suggestion" starts from; left out for replies. */
  suggest?: readonly string[]
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    area.current?.focus({ preventScroll: true })
  }, [])
  const ready = value.trim() !== '' && !busy
  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        ref={area}
        aria-label={label}
        placeholder={label}
        value={value}
        rows={Math.min(12, Math.max(3, value.split('\n').length + 1))}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // The diff around it has its own keys.
          event.stopPropagation()
          if (event.key === 'Escape') onCancel()
          else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && ready) {
            event.preventDefault()
            onSubmit()
          }
        }}
        className="w-full resize-y rounded-md border border-border bg-bg px-2 py-1.5 font-sans text-sm outline-none focus:border-accent/60"
      />
      <div className="flex items-center gap-2">
        {suggest && (
          <button
            type="button"
            className={`${BUTTON} text-fg-muted hover:text-fg`}
            onClick={() => {
              const block = suggestionBlock(suggest)
              onChange(value.trim() ? `${value.trimEnd()}\n\n${block}` : block)
              area.current?.focus({ preventScroll: true })
            }}
          >
            Add suggestion
          </button>
        )}
        <button type="button" className={`${BUTTON} ml-auto`} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          title="⌘↵"
          disabled={!ready}
          onClick={onSubmit}
          className="rounded-md bg-accent px-2 py-0.5 text-xs text-on-accent disabled:opacity-40"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  )
}
