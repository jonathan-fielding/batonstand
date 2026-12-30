import type { ChangeRef } from '@batonstand/protocol'
import { Check, CircleAlert, CircleDashed, CircleX, LoaderCircle } from 'lucide-react'
import { type MemberState, STATE_LABELS } from './change-state.ts'

const ICON = 'size-3.5 shrink-0'

/** A workspace of a change: working, waiting for the user, blocked, ready or not started. */
export function StateIcon({ state }: { state: MemberState }) {
  const props = { 'aria-label': STATE_LABELS[state], role: 'img' }
  switch (state) {
    case 'working':
      return <LoaderCircle {...props} className={`${ICON} animate-spin text-accent`} />
    case 'waiting':
      return <CircleAlert {...props} className={`${ICON} text-warning`} />
    case 'blocked':
      return <CircleX {...props} className={`${ICON} text-danger`} />
    case 'ready':
      return <Check {...props} className={`${ICON} text-success`} />
    case 'idle':
      return <CircleDashed {...props} className={`${ICON} text-fg-muted/60`} />
  }
}

/** A short label with a border, tinted by what it says. */
export function Pill({
  children,
  tone,
}: {
  children: string
  tone?: 'ok' | 'warn' | 'bad' | 'accent'
}) {
  const color =
    tone === 'ok'
      ? 'border-success text-success'
      : tone === 'warn'
        ? 'border-warning text-warning'
        : tone === 'bad'
          ? 'border-danger text-danger'
          : tone === 'accent'
            ? 'border-accent text-accent'
            : 'border-border text-fg-muted'
  return (
    <span className={`rounded-full border px-2 py-px text-[11px] whitespace-nowrap ${color}`}>
      {children}
    </span>
  )
}

/** The tickets a change is for, as small links. */
export function ChangeRefs({ refs }: { refs?: readonly ChangeRef[] }) {
  if (!refs || refs.length === 0) return null
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {refs.map((ref) => (
        <a
          key={ref.key}
          href={ref.url}
          target="_blank"
          rel="noreferrer"
          title={ref.title ?? `${ref.kind === 'jira' ? 'Jira' : 'GitHub'} ${ref.key}`}
          className="rounded-full border border-border px-2 py-px text-xs text-fg-muted hover:border-accent hover:text-accent"
        >
          {ref.kind === 'jira' ? '▣' : '●'} {ref.key}
        </a>
      ))}
    </span>
  )
}

/** A panel of the change's overview. */
export const BOX = 'rounded-lg border border-border bg-bg-elevated p-3'
export const BOX_TITLE = 'text-xs font-medium tracking-wide text-fg-muted uppercase'

/** The list with `id` taken out if it's in it, or put in at the end if it isn't. */
export function toggled(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((one) => one !== id) : [...list, id]
}

/** What a change or a workspace of one is for: the first message its agents get. */
export function GoalField({
  label,
  value,
  onChange,
  placeholder,
  onFiles,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  placeholder?: string
  /** Pictures or other files pasted or dropped in; without this they're ignored. */
  onFiles?: (files: File[]) => void
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-fg-muted">{label}</span>
      <textarea
        // biome-ignore lint/a11y/noAutofocus: the dialog asks for it
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onPaste={(event) => {
          const files = [...event.clipboardData.files]
          if (files.length === 0 || !onFiles) return
          event.preventDefault()
          onFiles(files)
        }}
        onDragOver={(event) => {
          if (onFiles && event.dataTransfer.types.includes('Files')) event.preventDefault()
        }}
        onDrop={(event) => {
          const files = [...event.dataTransfer.files]
          if (files.length === 0 || !onFiles) return
          event.preventDefault()
          onFiles(files)
        }}
        placeholder={placeholder}
        rows={6}
        className="min-h-40 resize-y rounded-lg border border-border bg-bg-elevated px-3 py-2.5 text-sm outline-none focus:border-accent/60"
      />
    </label>
  )
}
