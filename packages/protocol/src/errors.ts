import { z } from 'zod'

export const ErrorCode = z.enum([
  /** The message isn't a valid envelope. */
  'invalid_request',
  /** The command or stream input failed its schema. */
  'invalid_input',
  /** The backend's reply failed its schema: a backend bug. */
  'invalid_output',
  'unknown_command',
  'unknown_stream',
  /** The backend isn't running, or stopped before replying. */
  'backend_unavailable',
  /** The thing named in the input doesn't exist (a folder, a record). */
  'not_found',
  /** It's already there: adding the same repository twice. */
  'already_exists',
  'not_a_git_repository',
  /** A plain folder, not in any git repository: `repos.add` with `init` can make it one. */
  'no_git_repository',
  /** The agent can't start, e.g. Claude Code isn't installed or signed in. */
  'agent_unavailable',
  /** GitHub couldn't be reached, or refused the credential; the message says which. */
  'github_unavailable',
  /** The npm registry couldn't be reached, or sent something unusable. */
  'registry_unavailable',
  /** A plugin failed a check, or isn't one this app can install; the message says which. */
  'plugin_refused',
  /** An extension couldn't do what was asked: it failed, crashed or took too long. */
  'extension_failed',
  /** Git couldn't be run at all. */
  'git_unavailable',
  'internal',
])
export type ErrorCode = z.infer<typeof ErrorCode>

export const ProtocolErrorShape = z.object({
  code: ErrorCode,
  message: z.string(),
})
export type ProtocolErrorShape = z.infer<typeof ProtocolErrorShape>

/** Thrown by `unwrap` and by command handlers that want to return a specific code. */
export class ProtocolError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
  }

  toShape(): ProtocolErrorShape {
    return { code: this.code, message: this.message }
  }
}

/** Turns a z.ZodError into a short message naming the failing paths. */
export function describeZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length ? issue.path.join('.') : '(root)'}: ${issue.message}`)
    .join('; ')
}
