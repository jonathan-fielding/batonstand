import { describe, expect, it } from 'vitest'
import type { StoredSessionEvent } from './session-events.ts'
import { sessionUsage } from './usage.ts'

const agent = (index: number, rawPayload: object, revertedAt: number | null = null) =>
  ({
    type: 'agent',
    eventId: `e${index}`,
    rawPayload,
    turnId: 't',
    sessionIndex: index,
    receivedAt: index,
    revertedAt,
  }) as StoredSessionEvent

const answer = (index: number, read: number, extra: object = {}) =>
  agent(index, {
    type: 'assistant',
    message: {
      model: 'claude-opus-5-5',
      usage: { input_tokens: 100, cache_read_input_tokens: read, output_tokens: 50 },
    },
    ...extra,
  })

const result = (index: number, cost: number, revertedAt: number | null = null) =>
  agent(
    index,
    {
      type: 'result',
      usage: {
        input_tokens: 4,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 30,
        output_tokens: 7,
      },
      total_cost_usd: cost,
      modelUsage: { 'claude-opus-5-5[1m]': { contextWindow: 1_000_000 } },
    },
    revertedAt,
  )

describe('sessionUsage', () => {
  it('gives each turn its tokens and what it added to the running cost', () => {
    const usage = sessionUsage([answer(0, 1000), result(1, 0.5), result(2, 0.75)])
    expect(usage.turns.get(1)).toEqual({
      inputTokens: 4,
      cacheWriteTokens: 20,
      cacheReadTokens: 30,
      outputTokens: 7,
      costUsd: 0.5,
    })
    expect(usage.turns.get(2)?.costUsd).toBe(0.25)
    expect(usage.costUsd).toBe(0.75)
  })

  it('counts afresh when the running cost starts again', () => {
    const usage = sessionUsage([result(0, 0.5), result(1, 0.1)])
    expect(usage.turns.get(1)?.costUsd).toBe(0.1)
    expect(usage.costUsd).toBeCloseTo(0.6)
  })

  it('takes the context from the latest answer, with the model’s window', () => {
    const usage = sessionUsage([
      answer(0, 1000),
      answer(1, 2000),
      // A sub-agent's context is its own.
      answer(2, 90_000, { parent_tool_use_id: 'task' }),
      result(3, 0.1),
    ])
    expect(usage.context).toEqual({ tokens: 2150, window: 1_000_000 })
  })

  it('doesn’t know the context after a /clear until the next answer', () => {
    const cleared = {
      type: 'userMessage',
      state: 'sent',
      message: '/clear',
      sessionIndex: 2,
      revertedAt: null,
    } as StoredSessionEvent
    const before = [answer(0, 1000), result(1, 0.5), cleared]
    expect(sessionUsage(before).context).toBeUndefined()
    expect(sessionUsage(before).costUsd).toBe(0.5)
    expect(sessionUsage([...before, answer(3, 200)]).context?.tokens).toBe(350)
  })

  it('doesn’t know the context after compaction until the next answer', () => {
    const compacted = agent(2, { type: 'system', subtype: 'compact_boundary' })
    expect(sessionUsage([answer(0, 1000), result(1, 0.1), compacted]).context).toBeUndefined()
  })

  it('leaves out reverted turns and results that report nothing', () => {
    const empty = agent(1, { type: 'result', is_error: true, total_cost_usd: 0 })
    const usage = sessionUsage([result(0, 0.5, 1), empty])
    expect(usage.turns.size).toBe(0)
    expect(usage.costUsd).toBeUndefined()
  })
})
