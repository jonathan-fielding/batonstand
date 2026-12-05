import { describe, expect, it } from 'vitest'
import type { StoredSessionEvent } from './session-events.ts'
import { signInFailureOf, signInProblem } from './sign-in.ts'

let index = 0
const stored = (event: object) =>
  ({ revertedAt: null, sessionIndex: ++index, ...event }) as unknown as StoredSessionEvent
const asked = (turnId: string) =>
  stored({ type: 'userMessage', state: 'sent', turnId, message: 'Hi' })
const said = (turnId: string, text: string, error?: string, parent?: string) =>
  stored({
    type: 'agent',
    turnId,
    rawPayload: {
      type: 'assistant',
      error,
      parent_tool_use_id: parent ?? null,
      message: { content: [{ type: 'text', text }] },
    },
  })
const failed = (turnId: string) => said(turnId, 'Not logged in', 'authentication_failed')

describe('signInProblem', () => {
  it('tells an expired login, a refused key and a missing login apart', () => {
    expect(
      signInProblem(
        'Failed to authenticate: this login reached its time limit and cannot be renewed',
      ),
    ).toBe('expired')
    expect(signInProblem('Invalid API key · Fix external API key')).toBe('apiKey')
    expect(signInProblem('Not logged in · Please run /login')).toBe('signedOut')
  })
})

describe('signInFailureOf', () => {
  it('finds the failure that stopped the latest turn', () => {
    expect(signInFailureOf([asked('a'), failed('a')])).toEqual({
      turnId: 'a',
      problem: 'signedOut',
      worked: false,
    })
  })

  it('knows when Claude had started on the turn', () => {
    expect(signInFailureOf([asked('a'), said('a', 'On it'), failed('a')])?.worked).toBe(true)
  })

  it('forgets it once another message is sent', () => {
    expect(signInFailureOf([asked('a'), failed('a'), asked('b')])).toBeUndefined()
  })

  it('leaves a sub-agent’s own failure to its card', () => {
    expect(
      signInFailureOf([asked('a'), said('a', 'Not logged in', 'authentication_failed', 'tool')]),
    ).toBeUndefined()
  })
})
