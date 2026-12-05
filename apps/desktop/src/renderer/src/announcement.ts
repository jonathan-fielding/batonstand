import type { SessionStatus } from '@batonstand/protocol'

/** What to say as a chat's status goes from one to another; empty for nothing. */
export function announcement(was: SessionStatus, now: SessionStatus): string {
  if (now === 'running') return was === 'waiting_for_user' ? '' : 'Claude is working.'
  if (now === 'waiting_for_user') return 'Claude is waiting for you.'
  if (now === 'error') return 'Claude ran into an error.'
  // Idle at the end of work; not a chat's first status arriving.
  return was === 'running' || was === 'waiting_for_user' ? 'Claude has finished.' : ''
}
