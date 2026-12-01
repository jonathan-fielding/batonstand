import type { Options, query, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { generateText } from './generate-text.ts'

/** A `query` that answers with these messages and remembers its options. */
function fakeQuery(messages: Partial<SDKMessage>[], seen: Options[] = []): typeof query {
  return (({ options }: { options: Options }) => {
    seen.push(options)
    return (async function* () {
      yield* messages
    })()
  }) as unknown as typeof query
}

describe('generateText', () => {
  it('returns the result, from a run with no tools, settings or saved session', async () => {
    const seen: Options[] = []
    const text = await generateText({
      prompt: 'Name this',
      systemPrompt: 'You name things',
      cwd: '/work',
      query: fakeQuery(
        [
          { type: 'system' } as Partial<SDKMessage>,
          { type: 'result', subtype: 'success', is_error: false, result: 'branch: x' } as never,
        ],
        seen,
      ),
    })
    expect(text).toBe('branch: x')
    expect(seen[0]).toMatchObject({
      cwd: '/work',
      systemPrompt: 'You name things',
      tools: [],
      settingSources: [],
      maxTurns: 1,
      persistSession: false,
    })
  })

  it('throws on an error result, or no result', async () => {
    const run = (messages: Partial<SDKMessage>[]) =>
      generateText({ prompt: 'p', systemPrompt: 's', cwd: '/', query: fakeQuery(messages) })
    await expect(
      run([
        { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in' } as never,
      ]),
    ).rejects.toThrow('Not logged in')
    await expect(run([{ type: 'result', subtype: 'error_max_turns' } as never])).rejects.toThrow(
      'error_max_turns',
    )
    await expect(run([])).rejects.toThrow('without an answer')
  })
})
