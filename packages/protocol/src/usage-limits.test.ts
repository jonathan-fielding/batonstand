import { describe, expect, it } from 'vitest'
import type { StoredSessionEvent } from './session-events.ts'
import { planApprovedIn, usageLimitOf } from './usage-limits.ts'

const NOW = 1_800_000_000_000
const LATER = NOW / 1000 + 3600

const agent = (index: number, rawPayload: object, turnId = 'turn') =>
  ({
    type: 'agent',
    eventId: `e${index}`,
    rawPayload,
    turnId,
    sessionIndex: index,
    receivedAt: NOW,
    revertedAt: null,
  }) as StoredSessionEvent

const limitNews = (info: object, turnId?: string) =>
  agent(0, { type: 'rate_limit_event', rate_limit_info: info }, turnId)
const rejected = { status: 'rejected', resetsAt: LATER, rateLimitType: 'five_hour' }
const refusal = (text = 'You’ve hit your limit') =>
  agent(1, {
    type: 'assistant',
    error: 'rate_limit',
    message: { content: [{ type: 'text', text }] },
  })
const failed = agent(2, { type: 'result', is_error: true })
const finished = agent(2, { type: 'result', is_error: false })

describe('usageLimitOf', () => {
  it('finds the limit that refused a failed turn, and when it resets', () => {
    expect(usageLimitOf([limitNews(rejected), refusal(), failed], 'turn')).toEqual({
      turnId: 'turn',
      resetsAt: LATER * 1000,
      limitType: 'five_hour',
    })
  })

  it('remembers news from an earlier turn, which Claude Code doesn’t repeat', () => {
    const events = [limitNews(rejected, 'before'), refusal(), failed]
    expect(usageLimitOf(events, 'turn')?.resetsAt).toBe(LATER * 1000)
  })

  it('reads the time from an older Claude Code’s words', () => {
    const events = [refusal(`Claude AI usage limit reached|${LATER}`), failed]
    expect(usageLimitOf(events, 'turn')).toEqual({ turnId: 'turn', resetsAt: LATER * 1000 })
  })

  it('holds without a time when a rate limit error gives none', () => {
    const events = [limitNews({ status: 'allowed', resetsAt: LATER }), refusal(), failed]
    expect(usageLimitOf(events, 'turn')).toEqual({ turnId: 'turn' })
  })

  it('says nothing of turns that finished, or failed for other reasons', () => {
    expect(usageLimitOf([limitNews(rejected), finished], 'turn')).toBeUndefined()
    expect(usageLimitOf([failed], 'turn')).toBeUndefined()
    // Refused earlier, but this turn didn't run into it.
    expect(usageLimitOf([limitNews(rejected, 'before'), failed], 'turn')).toBeUndefined()
    // Extra usage carries on past the plan's limit.
    const extra = { ...rejected, overageStatus: 'allowed' }
    expect(usageLimitOf([limitNews(extra), failed], 'turn')).toBeUndefined()
  })
})

describe('planApprovedIn', () => {
  const proposal = agent(0, {
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: 'p', name: 'ExitPlanMode' }] },
  })
  const answered = (isError: boolean) =>
    agent(1, {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'p', is_error: isError }] },
    })

  it('says whether the turn’s plan was approved', () => {
    expect(planApprovedIn([proposal, answered(false)], 'turn')).toBe(true)
    expect(planApprovedIn([proposal, answered(true)], 'turn')).toBe(false)
    expect(planApprovedIn([proposal], 'turn')).toBe(false)
  })
})
