import type { UsageLimit } from '@batonstand/protocol'
import { Hourglass } from 'lucide-react'
import { useEffect, useState } from 'react'

export interface UsageLimitBannerProps {
  limit: UsageLimit
  /** How many messages are waiting. */
  held: number
  /** Carry on now. */
  onResume: () => void
  /** Carry on by itself once the limit resets, or not after all. */
  onSchedule: (scheduled: boolean) => void
  /** Leave the stopped turn as it is. */
  onDismiss: () => void
  /** An action is under way. */
  busy?: boolean
  /** The clock; tests and the gallery set it. */
  now?: () => number
}

const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour',
  seven_day: 'weekly',
  seven_day_opus: 'weekly Opus',
  seven_day_sonnet: 'weekly Sonnet',
}

/** "3:00 PM" today; "Fri 3:00 PM" within the week; "Dec 12, 3:00 PM" further off. */
export function formatResetTime(time: number, now: number, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeZone })
  const far = time - now > 6 * 24 * 60 * 60 * 1000
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    ...(day.format(time) !== day.format(now) &&
      (far ? { month: 'short', day: 'numeric' } : { weekday: 'short' })),
  }).format(time)
}

const BUTTON = 'rounded border border-border px-2 py-0.5 text-xs hover:bg-fg/10 disabled:opacity-50'
const PRIMARY =
  'rounded bg-accent px-2 py-0.5 text-xs font-medium text-on-accent hover:opacity-90 disabled:opacity-50'

/** Above the composer while a usage limit holds a chat: when it resets, and what to do then. */
export function UsageLimitBanner({
  limit,
  held,
  onResume,
  onSchedule,
  onDismiss,
  busy,
  now = Date.now,
}: UsageLimitBannerProps) {
  const [, tick] = useState(0)
  const { resetsAt, autoResume } = limit
  const reset = resetsAt !== undefined && resetsAt <= now()
  // Looked at again as the reset comes round.
  useEffect(() => {
    if (resetsAt === undefined || reset) return
    const timer = setInterval(() => tick((n) => n + 1), 10_000)
    return () => clearInterval(timer)
  }, [resetsAt, reset])
  const name = limit.limitType ? LIMIT_NAMES[limit.limitType] : undefined
  const at = resetsAt === undefined ? undefined : formatResetTime(resetsAt, now())
  const title = reset
    ? 'Your Claude usage limit has reset'
    : `You’ve reached your ${name ? `${name} ` : ''}Claude usage limit`
  const waiting =
    held === 0
      ? 'New messages are held until then.'
      : `${held === 1 ? '1 message is' : `${held} messages are`} held.`
  const detail = reset
    ? autoResume
      ? 'Carrying on shortly.'
      : `Resume to carry on where Claude stopped${held > 0 ? ', then send what’s held' : ''}.`
    : autoResume
      ? `Claude carries on at ${at}, while Batonstand is open. ${held > 0 ? waiting : ''}`
      : at
        ? `It resets at ${at}. ${waiting}`
        : `Claude didn’t say when it resets. ${held > 0 ? waiting : 'New messages are held.'}`
  return (
    <section
      aria-label="Usage limit"
      data-testid="usage-limit"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/50 bg-bg-elevated px-3 py-2"
    >
      <Hourglass className="size-4 shrink-0 text-warning" aria-hidden />
      <div role="status" className="min-w-48 flex-1">
        <p className="text-sm">{title}</p>
        <p className="text-xs text-fg-muted">{detail.trim()}</p>
      </div>
      <div className="flex shrink-0 gap-1.5">
        {!reset && resetsAt !== undefined && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onSchedule(!autoResume)}
            className={autoResume ? BUTTON : PRIMARY}
          >
            {autoResume ? 'Don’t resume by itself' : 'Resume when it resets'}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={onResume}
          className={reset ? PRIMARY : BUTTON}
        >
          {reset ? 'Resume' : 'Try now'}
        </button>
        <button type="button" disabled={busy} onClick={onDismiss} className={BUTTON}>
          Dismiss
        </button>
      </div>
    </section>
  )
}
