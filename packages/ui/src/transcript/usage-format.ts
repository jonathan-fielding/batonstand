import type { TurnUsage } from '@batonstand/protocol'

/** "950", "56.4k", "200k", "1.2M". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count)
  const [value, unit] = count < 999_950 ? [count / 1000, 'k'] : [count / 1_000_000, 'M']
  return `${value.toFixed(value < 100 ? 1 : 0).replace(/\.0$/, '')}${unit}`
}

/** An estimate in US dollars: "<$0.01", "$0.04", "$12.30". */
export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.01) return '<$0.01'
  return `$${usd.toFixed(2)}`
}

export const COST_NOTE =
  'Cost is Claude Code’s estimate at API prices. A Claude plan isn’t billed this way.'

/** Everything sent to the model. */
export const sentTokens = (usage: TurnUsage) =>
  usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens

/** A turn's tokens in full, for a tooltip. */
export function usageDetail(usage: TurnUsage): string {
  const count = (n: number) => n.toLocaleString('en-US')
  return [
    `Input: ${count(usage.inputTokens)} tokens`,
    `Read from cache: ${count(usage.cacheReadTokens)}`,
    `Written to cache: ${count(usage.cacheWriteTokens)}`,
    `Output: ${count(usage.outputTokens)}`,
    ...(usage.costUsd === undefined ? [] : [COST_NOTE]),
  ].join('\n')
}
