import type { ModelInfo, Options, Query, query } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { defaultModel } from './default-model.ts'

/** A `query` whose Claude Code lists `models` at start, and what it was started with. */
function fakeQuery(models: Partial<ModelInfo>[] | 'never') {
  const started: { options?: Options; closed: boolean } = { closed: false }
  const fake = ((params: { options?: Options }) => {
    started.options = params.options
    return {
      initializationResult: () =>
        models === 'never' ? new Promise(() => {}) : Promise.resolve({ models }),
      close: () => {
        started.closed = true
      },
    } as unknown as Query
  }) as typeof query
  return { fake, started }
}

describe('defaultModel', () => {
  it('names the model the "default" entry stands for, and stops Claude Code', async () => {
    const { fake, started } = fakeQuery([
      { value: 'default', resolvedModel: 'claude-opus-5-5' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5' },
    ])
    expect(await defaultModel({ cwd: '/home', query: fake })).toBe('claude-opus-5-5')
    expect(started.options?.settingSources).toEqual(['user'])
    expect(started.closed).toBe(true)
  })

  it('is undefined when Claude Code lists no default', async () => {
    const { fake } = fakeQuery([{ value: 'sonnet', resolvedModel: 'claude-sonnet-5-5' }])
    expect(await defaultModel({ cwd: '/home', query: fake })).toBeUndefined()
  })

  it('gives up when Claude Code doesn’t start in time', async () => {
    const { fake, started } = fakeQuery('never')
    await expect(defaultModel({ cwd: '/home', query: fake, timeoutMs: 10 })).rejects.toThrow(
      'too long',
    )
    expect(started.closed).toBe(true)
  })
})
