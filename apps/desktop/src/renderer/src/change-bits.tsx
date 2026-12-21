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
