import type { StoredSessionEvent } from './session-events.ts'

/**
 * Why Claude Code couldn't sign in: its login ran out, an API key was refused, or anything
 * else, such as never having signed in.
 */
export type SignInProblem = 'expired' | 'apiKey' | 'signedOut'

/** The problem, from what Claude Code said of an `authentication_failed` error. */
export function signInProblem(said: string): SignInProblem {
  if (/api key/i.test(said)) return 'apiKey'
  return /expired|time limit|cannot be renewed|revoked/i.test(said) ? 'expired' : 'signedOut'
}

export interface SignInFailure {
  /** The turn it stopped. */
  turnId: string
  problem: SignInProblem
  /** Claude had answered or used tools before it failed, so asking again would repeat them. */
  worked: boolean
}

interface Payload {
  type?: unknown
  parent_tool_use_id?: unknown
  error?: unknown
  message?: { content?: unknown }
}

/**
 * The sign-in failure that stopped a chat's latest turn, if one did. Events must be a
 * session's, in index order.
 */
export function signInFailureOf(events: readonly StoredSessionEvent[]): SignInFailure | undefined {
  let turnId: string | undefined
  let problem: SignInProblem | undefined
  let worked = false
  for (const event of events) {
    if (event.revertedAt !== null) continue
    if (event.type === 'userMessage') {
      if (event.state !== 'sent' || event.steered) continue
      turnId = event.turnId
      problem = undefined
      worked = false
      continue
    }
    if (event.type !== 'agent' || event.turnId !== turnId) continue
    const payload = event.rawPayload as Payload | null
    if (payload?.type !== 'assistant' || payload.parent_tool_use_id) continue
    if (payload.error === 'authentication_failed') {
      const content = Array.isArray(payload.message?.content) ? payload.message.content : []
      problem = signInProblem(
        content.map((block: { text?: unknown }) => String(block?.text ?? '')).join('\n'),
      )
    } else if (typeof payload.error !== 'string') worked = true
  }
  return turnId && problem ? { turnId, problem, worked } : undefined
}
