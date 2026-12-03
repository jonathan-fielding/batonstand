import { z } from 'zod'
import type { StoredSessionEvent } from './session-events.ts'

/**
 * A Claude usage limit that stopped a chat's turn. While a chat has one, its messages are held
 * until the user resumes it, or it resumes itself once the limit resets if they asked it to.
 */
export const UsageLimit = z.object({
  /** The turn it stopped. */
  turnId: z.string(),
  /** Epoch ms; unset when Claude Code didn't say. */
  resetsAt: z.number().optional(),
  /** Which limit, as Claude Code names it: `five_hour`, `seven_day`… */
  limitType: z.string().max(100).optional(),
  /** Carry on by itself once it resets. */
  autoResume: z.boolean(),
})
export type UsageLimit = z.infer<typeof UsageLimit>

/** What resumes a turn a limit stopped. */
export const RESUME_MESSAGE = 'Continue where you left off.'

interface RateLimitInfo {
  status?: unknown
  resetsAt?: unknown
  rateLimitType?: unknown
  overageStatus?: unknown
  isUsingOverage?: unknown
}

interface Payload {
  type?: unknown
  parent_tool_use_id?: unknown
  is_error?: unknown
  error?: unknown
  result?: unknown
  rate_limit_info?: RateLimitInfo
  message?: { content?: unknown }
}

interface Block {
  type?: unknown
  id?: unknown
  name?: unknown
  tool_use_id?: unknown
  is_error?: unknown
  text?: unknown
}

const payloadOf = (event: StoredSessionEvent) =>
  event.type === 'agent' && event.revertedAt === null
    ? (event.rawPayload as Payload | null)
    : undefined

const blocksOf = (payload: Payload): Block[] =>
  Array.isArray(payload.message?.content) ? (payload.message.content as Block[]) : []

/** Epoch ms from the harness's epoch seconds (or ms). */
const milliseconds = (time: number) => (time < 1e12 ? time * 1000 : time)

/** Refused, with no extra usage to carry on with. */
const blocks = (info: RateLimitInfo | undefined) =>
  info?.status === 'rejected' &&
  !info.isUsingOverage &&
  info.overageStatus !== 'allowed' &&
  info.overageStatus !== 'allowed_warning'

/**
 * The usage limit that failed a turn, if one did: Claude Code said a request was refused during
 * it, or its answer was a rate limit error. Events must be a session's, in index order.
 */
export function usageLimitOf(
  events: readonly StoredSessionEvent[],
  turnId: string,
): Omit<UsageLimit, 'autoResume'> | undefined {
  /** The latest news of the limits, which Claude Code only sends when they change. */
  let info: RateLimitInfo | undefined
  let infoInTurn = false
  let refused = false
  let said = ''
  let failedAt: number | undefined
  for (const event of events) {
    const payload = payloadOf(event)
    if (event.type !== 'agent' || !payload || payload.parent_tool_use_id) continue
    const inTurn = event.turnId === turnId
    if (payload.type === 'rate_limit_event') {
      info = payload.rate_limit_info
      infoInTurn = inTurn
    }
    if (!inTurn) continue
    if (payload.type === 'assistant' && payload.error === 'rate_limit') {
      refused = true
      said += blocksOf(payload)
        .map((b) => (typeof b.text === 'string' ? b.text : ''))
        .join('\n')
    }
    if (payload.type === 'result') {
      if (typeof payload.result === 'string') said += `\n${payload.result}`
      failedAt = payload.is_error ? event.receivedAt : undefined
      // What comes after it belongs to no part of this turn.
      if (payload.is_error) break
    }
  }
  if (failedAt === undefined) return undefined
  const blocked = blocks(info)
  if (!refused && !(blocked && infoInTurn)) return undefined
  // Older Claude Code gives the time in its words: `Claude AI usage limit reached|1700000000`.
  const written = /usage limit reached\|(\d{10})/i.exec(said)?.[1]
  const time = blocked && typeof info?.resetsAt === 'number' ? info.resetsAt : Number(written)
  const resetsAt = time > 0 ? milliseconds(time) : undefined
  return {
    turnId,
    // A time already gone is old news, not when this one lifts.
    ...(resetsAt !== undefined && resetsAt > failedAt && { resetsAt }),
    ...(blocked && typeof info?.rateLimitType === 'string' && { limitType: info.rateLimitType }),
  }
}

/** Whether the user approved a plan during a turn: carrying it on needn't plan again. */
export function planApprovedIn(events: readonly StoredSessionEvent[], turnId: string): boolean {
  const proposals = new Set<unknown>()
  for (const event of events) {
    const payload = payloadOf(event)
    if (event.type !== 'agent' || !payload || event.turnId !== turnId) continue
    for (const block of blocksOf(payload)) {
      if (block.type === 'tool_use' && block.name === 'ExitPlanMode') proposals.add(block.id)
      if (block.type === 'tool_result' && proposals.has(block.tool_use_id) && !block.is_error) {
        return true
      }
    }
  }
  return false
}
