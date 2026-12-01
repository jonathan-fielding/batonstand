import { ProtocolError } from './errors.ts'
import type { CommandResult } from './wire.ts'

export function unwrap<T>(result: CommandResult<T>): T {
  if (result.ok) return result.value
  throw new ProtocolError(result.error.code, result.error.message)
}
