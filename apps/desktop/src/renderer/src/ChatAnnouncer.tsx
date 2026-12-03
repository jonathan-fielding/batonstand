import type { SessionStatus } from '@batonstand/protocol'
import { useState } from 'react'
import { announcement } from './announcement.ts'

/**
 * Says to a screen reader what becomes of the chat on screen, as its status changes: what's added
 * to a transcript is otherwise silent.
 */
export function ChatAnnouncer({ status }: { status: SessionStatus }) {
  const [heard, setHeard] = useState({ status, say: '' })
  if (heard.status !== status) setHeard({ status, say: announcement(heard.status, status) })
  return (
    <p aria-live="polite" data-testid="chat-announcement" className="sr-only">
      {heard.say}
    </p>
  )
}
