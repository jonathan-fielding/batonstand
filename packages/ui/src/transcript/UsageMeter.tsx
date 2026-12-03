import { type StoredSessionEvent, sessionUsage } from '@batonstand/protocol'
import { useMemo } from 'react'
import { COST_NOTE, formatCost, formatTokens } from './usage-format.ts'

/** How full the context may get before the meter says so. */
const NEARLY_FULL = 0.8

/** How much of the context window a chat holds, and what it has cost so far. */
export function UsageMeter({ events }: { events: readonly StoredSessionEvent[] }) {
  const { context, costUsd } = useMemo(() => sessionUsage(events), [events])
  if (!context && costUsd === undefined) return null
  const share = context?.window ? Math.min(context.tokens / context.window, 1) : undefined
  const nearlyFull = share !== undefined && share >= NEARLY_FULL
  return (
    <div
      data-testid="usage-meter"
      className="flex items-center justify-end gap-3 text-xs text-fg-muted"
    >
      {context && (
        <span
          data-testid="context-usage"
          title="What the conversation holds. Claude Code compacts it as the window fills."
          className={`flex items-center gap-1.5 ${nearlyFull ? 'text-warning' : ''}`}
        >
          {share !== undefined && (
            <span aria-hidden className="h-1 w-16 overflow-hidden rounded-full bg-fg/15">
              <span
                className={`block h-full ${nearlyFull ? 'bg-warning' : 'bg-fg-muted'}`}
                style={{ width: `${share * 100}%` }}
              />
            </span>
          )}
          Context {formatTokens(context.tokens)}
          {context.window &&
            share !== undefined &&
            ` of ${formatTokens(context.window)} (${Math.round(share * 100)}%)`}
        </span>
      )}
      {costUsd !== undefined && (
        <span data-testid="chat-cost" title={COST_NOTE}>
          Chat cost {formatCost(costUsd)}
        </span>
      )}
    </div>
  )
}
