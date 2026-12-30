import type { Repo } from '@batonstand/protocol'
import { Archive, Circle, CircleAlert, CircleX, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { RowStatus } from './sidebar-model.ts'

/** The small parts every list of workspaces draws: the sidebar, Home and the Dashboard. */

const STATUS_LABELS: Record<RowStatus, string> = {
  'setting-up': 'Setting up',
  failed: 'Failed to set up',
  archived: 'Archived',
  working: 'Working',
  waiting: 'Waiting for you',
  error: 'Stopped with an error',
  unread: 'Finished, unread',
  idle: 'Idle',
}

const ICON = 'size-3.5 shrink-0'

/** What a workspace is doing now. */
export function StatusIcon({ status }: { status: RowStatus }) {
  const props = { 'aria-label': STATUS_LABELS[status], role: 'img' }
  switch (status) {
    case 'setting-up':
      return <LoaderCircle {...props} className={`${ICON} animate-spin text-fg-muted`} />
    case 'working':
      return <LoaderCircle {...props} className={`${ICON} animate-spin text-accent`} />
    case 'waiting':
      return <CircleAlert {...props} className={`${ICON} text-warning`} />
    case 'error':
      return <CircleAlert {...props} className={`${ICON} text-danger`} />
    case 'archived':
      return <Archive {...props} className={`${ICON} text-fg-muted`} />
    case 'failed':
      return <CircleX {...props} className={`${ICON} text-danger`} />
    case 'unread':
      return <Circle {...props} className={`${ICON} fill-accent text-accent`} />
    case 'idle':
      return <Circle {...props} className={`${ICON} text-fg-muted/50`} />
  }
}

/** A repository's first letter, standing in for its icon. */
export function RepoIcon({ repo }: { repo: Pick<Repo, 'name'> }) {
  return (
    <span
      title={repo.name}
      className="flex size-4 shrink-0 items-center justify-center rounded bg-fg/10 text-[10px] font-semibold uppercase"
    >
      {repo.name.charAt(0)}
    </span>
  )
}

/** The current time, refreshed every minute. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
