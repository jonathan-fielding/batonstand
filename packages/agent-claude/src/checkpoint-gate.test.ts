import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { checkpointGate } from './checkpoint-gate.ts'

const call = (gate: ReturnType<typeof checkpointGate>, tool_name: string) =>
  gate({ hook_event_name: 'PreToolUse', tool_name } as HookInput, 'id', {
    signal: new AbortController().signal,
  })

/** Whether the hook has answered once pending work has run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  void promise.then(() => {
    done = true
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  return done
}

describe('checkpointGate', () => {
  it('holds tools that can change files until the checkpoint is saved', async () => {
    const saved = Promise.withResolvers<void>()
    const gate = checkpointGate(() => saved.promise)
    const waiting = ['Bash', 'Write', 'Edit', 'Agent', 'mcp__x__y'].map((tool) => call(gate, tool))
    for (const wait of waiting) expect(await settled(wait)).toBe(false)
    saved.resolve()
    for (const wait of waiting) expect(await wait).toEqual({})
  })

  it('lets read-only tools run meanwhile', async () => {
    const gate = checkpointGate(() => new Promise(() => {}))
    for (const tool of ['Read', 'Grep', 'Glob', 'WebSearch']) {
      expect(await settled(call(gate, tool))).toBe(true)
    }
  })

  it('doesn’t hold anything without a wait, or when the checkpoint failed', async () => {
    expect(
      await call(
        checkpointGate(() => undefined),
        'Bash',
      ),
    ).toEqual({})
    const failed = checkpointGate(() => Promise.reject(new Error('disk full')))
    expect(await call(failed, 'Bash')).toEqual({})
  })
})
