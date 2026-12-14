import type { BackgroundTask } from '@batonstand/protocol'
import { formatDuration } from '@batonstand/ui/transcript'
import { LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'

/** Whole seconds: a ticking tenth would only flicker. */
const elapsed = (since: number, now: number) =>
  formatDuration(Math.max(0, Math.floor((now - since) / 1000)) * 1000)

/**
 * What Claude left running in the background while the chat is idle: a command, a monitor or a
 * sub-agent. Claude picks up again by itself when one finishes, so the chat isn't done yet.
 */
export function BackgroundWork({ tasks }: { tasks: BackgroundTask[] }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  const since = Math.min(...tasks.map((task) => task.startedAt))
  return (
    <div
      data-testid="background-work"
      className="mt-3 flex items-start gap-2 text-sm text-fg-muted"
    >
      <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-accent" aria-hidden />
      <div className="min-w-0">
        <p>
          {tasks.length === 1
            ? 'Running in the background'
            : `${tasks.length} tasks running in the background`}
          {' · '}
          <span className="tabular-nums">{elapsed(since, now)}</span>
          {'. Claude carries on when '}
          {tasks.length === 1 ? 'it finishes' : 'they finish'}.
        </p>
        <ul className="mt-0.5">
          {tasks.map((task) => (
            <li key={task.id} className="truncate text-xs" title={task.description}>
              {task.description}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
