import type { StoredSessionEvent } from './session-events.ts'
import { clearsConversation } from './slash-commands.ts'

/**
 * Tokens, context and cost, derived from the harness messages in the session log (Claude Agent
 * SDK shaped). Costs are Claude Code's own estimates at API prices.
 */

export interface TurnUsage {
  /** Tokens read fresh, from the cache, and written to it: all of it was sent to the model. */
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  /** What the turn added to the estimated cost; unset when Claude Code didn't say. */
  costUsd?: number
}

export interface ContextUsage {
  /** What the conversation held after the agent's latest answer. */
  tokens: number
  /** The model's context window, once Claude Code has said. */
  window?: number
}

export interface SessionUsage {
  /** By the session index of each turn's `result` event. */
  turns: Map<number, TurnUsage>
  context?: ContextUsage
  /** The turns' costs added up; unset when none was given. */
  costUsd?: number
}

interface TokenCounts {
  input_tokens?: unknown
  output_tokens?: unknown
  cache_read_input_tokens?: unknown
  cache_creation_input_tokens?: unknown
}

interface ModelWindow {
  contextWindow?: unknown
  canonicalModel?: unknown
}

interface Payload {
  type?: unknown
  subtype?: unknown
  parent_tool_use_id?: unknown
  error?: unknown
  message?: { model?: unknown; usage?: TokenCounts }
  usage?: TokenCounts
  total_cost_usd?: unknown
  modelUsage?: Record<string, ModelWindow | undefined>
}

const count = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)

function tokens(usage: TokenCounts | undefined) {
  return {
    inputTokens: count(usage?.input_tokens),
    cacheReadTokens: count(usage?.cache_read_input_tokens),
    cacheWriteTokens: count(usage?.cache_creation_input_tokens),
    outputTokens: count(usage?.output_tokens),
  }
}

const total = (usage: ReturnType<typeof tokens>) =>
  usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens

/** The window of `model`: Claude Code may key it with a suffix, such as `[1m]`. */
function windowOf(
  windows: Record<string, ModelWindow | undefined>,
  model: string,
): number | undefined {
  const entries = Object.entries(windows)
  const found =
    entries.find(([name]) => name === model) ??
    entries.find(([name, entry]) => name.startsWith(model) || entry?.canonicalModel === model)
  return count(found?.[1]?.contextWindow) || undefined
}

/** A session's usage. Events must be in index order; reverted ones are left out. */
export function sessionUsage(events: readonly StoredSessionEvent[]): SessionUsage {
  const turns = new Map<number, TurnUsage>()
  const windows: Record<string, ModelWindow | undefined> = {}
  let held: { tokens: number; model: string } | undefined
  /** `total_cost_usd` is a running total: each turn's cost is what it added. */
  let runningCost = 0
  let costUsd: number | undefined
  for (const event of events) {
    if (event.revertedAt !== null) continue
    // Cleared, the agent holds none of it; the new size is known with the next answer.
    if (
      event.type === 'userMessage' &&
      event.state === 'sent' &&
      clearsConversation(event.message)
    ) {
      held = undefined
    }
    if (event.type !== 'agent') continue
    const payload = event.rawPayload as Payload | null
    // A sub-agent has a context of its own, and its cost is in the turn's total.
    if (!payload || typeof payload !== 'object' || payload.parent_tool_use_id) continue
    if (payload.type === 'assistant' && !payload.error) {
      const size = total(tokens(payload.message?.usage))
      const model = payload.message?.model
      if (size > 0 && typeof model === 'string') held = { tokens: size, model }
    } else if (payload.type === 'system' && payload.subtype === 'compact_boundary') {
      // Its new size is known with the next answer.
      held = undefined
    } else if (payload.type === 'result') {
      Object.assign(windows, payload.modelUsage)
      const used = tokens(payload.usage)
      const running = count(payload.total_cost_usd)
      let cost: number | undefined
      if (running > 0) {
        // Lower than before: Claude Code started counting again.
        cost = running >= runningCost ? running - runningCost : running
        runningCost = running
        costUsd = (costUsd ?? 0) + cost
      }
      if (total(used) > 0) {
        turns.set(event.sessionIndex, { ...used, ...(cost !== undefined && { costUsd: cost }) })
      }
    }
  }
  const window = held && windowOf(windows, held.model)
  return {
    turns,
    ...(held && { context: { tokens: held.tokens, ...(window && { window }) } }),
    ...(costUsd !== undefined && { costUsd }),
  }
}
