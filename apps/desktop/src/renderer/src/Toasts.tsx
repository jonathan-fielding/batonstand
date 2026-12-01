import type { Notice } from '@batonstand/protocol'
import { useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { refreshPlugins } from './plugins.ts'
import { keepSubscribed } from './subscribe.ts'

/** How long a toast stays, unless the pointer is on it. */
const SHOWN_FOR_MS = 12_000

const TONES: Record<Notice['tone'], string> = {
  info: 'border-border',
  success: 'border-success/50',
  warning: 'border-warning/60',
}

function Toast({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = setTimeout(onClose, SHOWN_FOR_MS)
    return () => clearTimeout(timer)
  }, [held, onClose])
  return (
    <li
      data-testid="toast"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      className={`flex items-start gap-3 rounded-md border bg-bg-elevated px-3 py-2 text-sm shadow-lg ${TONES[notice.tone]}`}
    >
      <p className="flex-1">{notice.text}</p>
      {notice.unarchive && (
        <button
          type="button"
          className="shrink-0 rounded-md border border-border px-2 py-0.5 hover:bg-fg/5"
          onClick={() => {
            if (notice.unarchive) useArchiveRequests.getState().restore(notice.unarchive)
            onClose()
          }}
        >
          Unarchive
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onClose}
        className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-fg/5 hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </li>
  )
}

/** The backend's notices (archived on merge, say), bottom right. */
export function Toasts() {
  const [notices, setNotices] = useState<Notice[]>([])
  const queryClient = useQueryClient()
  useEffect(
    () =>
      keepSubscribed((retry) =>
        window.api.subscribe(
          'notices.watch',
          {},
          {
            onItem: (notice) => {
              setNotices((shown) => [...shown.slice(-4), notice])
              if (notice.plugins) refreshPlugins(queryClient)
            },
            onEnd: () => retry(),
          },
        ),
      ),
    [queryClient],
  )
  if (notices.length === 0) return null
  return (
    <ol
      aria-label="Notifications"
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 flex w-96 flex-col gap-2"
    >
      {notices.map((notice) => (
        <Toast
          key={notice.id}
          notice={notice}
          onClose={() => setNotices((shown) => shown.filter((n) => n.id !== notice.id))}
        />
      ))}
    </ol>
  )
}
