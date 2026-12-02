import {
  SKIPPED_VERSION_SETTING,
  type UpdateRelease,
  type UpdateStatus,
} from '@batonstand/protocol'
import { Markdown } from '@batonstand/ui/transcript'
import { X } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useSetSetting } from './settings.ts'
import { BUTTON, PRIMARY } from './ui.tsx'
import { describeUpdateStatus, useUpdateStatus } from './updates.ts'
import { useWorkspaces } from './workspaces.ts'

/** How long "you're up to date" and the like stay, after Check for Updates…. */
const ANSWER_SHOWN_FOR_MS = 8000

/** A status the user can wave away; a new one comes back. */
const statusKey = (status: UpdateStatus) =>
  'release' in status && status.release ? `${status.state}:${status.release.version}` : status.state

function Notes({ release }: { release: UpdateRelease }) {
  if (!release.notes.trim()) return null
  return (
    <details className="text-fg-muted">
      <summary className="cursor-pointer select-none">What’s new</summary>
      <div className="mt-1 max-h-60 overflow-y-auto pr-1 text-fg">
        <Markdown text={release.notes} />
      </div>
    </details>
  )
}

function Card({
  children,
  onClose,
  label,
}: {
  children: ReactNode
  onClose: () => void
  label: string
}) {
  return (
    <section
      aria-label={label}
      data-testid="update-banner"
      className="flex flex-col gap-2 rounded-md border border-accent/50 bg-bg-elevated px-3 py-2 text-sm shadow-lg"
    >
      <div className="flex items-start gap-3">
        <div className="flex flex-1 flex-col gap-2">{children}</div>
        <button
          type="button"
          aria-label="Later"
          title="Later"
          onClick={onClose}
          className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-fg/5 hover:text-fg"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </section>
  )
}

/**
 * The app's update, bottom right: found, downloading, ready to install, or what went wrong;
 * and, after Check for Updates…, the answer. Restarting asks first while agents are working.
 */
export function UpdateBanner() {
  const status = useUpdateStatus()
  const [dismissed, setDismissed] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const skip = useSetSetting(SKIPPED_VERSION_SETTING)
  const workspaces = useWorkspaces().data ?? []
  const working = workspaces.filter((w) => w.activity === 'working' || w.activity === 'waiting')
  const key = status && statusKey(status)
  const answer =
    status &&
    'manual' in status &&
    status.manual &&
    (status.state === 'up-to-date' || status.state === 'unavailable')

  // Waved away until the status changes: trying again and failing again shows the card again.
  useEffect(() => {
    if (dismissed !== undefined && dismissed !== key) setDismissed(undefined)
  }, [dismissed, key])

  // An answer to Check for Updates… goes by itself.
  useEffect(() => {
    if (!answer) return
    const timer = setTimeout(() => setDismissed(key), ANSWER_SHOWN_FOR_MS)
    return () => clearTimeout(timer)
  }, [answer, key])

  if (!status || dismissed === key) return null
  const close = () => setDismissed(key)
  const restart = () => {
    if (working.length > 0) setConfirming(true)
    else window.api.updates.install()
  }

  switch (status.state) {
    case 'idle':
      return null
    case 'checking':
    case 'up-to-date':
    case 'unavailable':
      if (!status.manual) return null
      return (
        <Card label="Updates" onClose={close}>
          <p role="status">
            {status.state === 'up-to-date'
              ? 'Batonstand is up to date.'
              : describeUpdateStatus(status)}
          </p>
        </Card>
      )
    case 'available':
      return (
        <Card label="Update available" onClose={close}>
          <p>Batonstand {status.release.version} is available.</p>
          <Notes release={status.release} />
          <div className="flex gap-2">
            <button type="button" className={PRIMARY} onClick={() => window.api.updates.download()}>
              Download
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                skip.mutate(status.release.version)
                close()
              }}
            >
              Skip This Version
            </button>
          </div>
        </Card>
      )
    case 'downloading':
      return (
        <Card label="Downloading update" onClose={close}>
          <p>Downloading Batonstand {status.release.version}…</p>
          <progress
            aria-label="Download progress"
            value={status.progress}
            max={1}
            className="h-1.5 w-full accent-accent"
          />
        </Card>
      )
    case 'ready':
      return (
        <>
          <Card label="Update ready" onClose={close}>
            <p>
              Update ready: restart to install Batonstand {status.release.version}. If you don’t,
              it’s installed when you quit.
            </p>
            <Notes release={status.release} />
            <div className="flex gap-2">
              <button type="button" className={PRIMARY} onClick={restart}>
                Restart to Update
              </button>
            </div>
          </Card>
          {confirming && (
            <ConfirmDialog
              title="Restart while agents are working?"
              confirmLabel="Restart"
              cautious
              onConfirm={() => {
                setConfirming(false)
                window.api.updates.install()
              }}
              onCancel={() => setConfirming(false)}
            >
              <p>
                {working.length === 1
                  ? 'An agent is working in 1 workspace.'
                  : `Agents are working in ${working.length} workspaces.`}{' '}
                Restarting stops them. You can restart later, or quit once they’ve finished: the
                update is installed then.
              </p>
            </ConfirmDialog>
          )}
        </>
      )
    case 'failed':
      if (!status.release && !status.manual) return null
      return (
        <Card label="Update failed" onClose={close}>
          <p>{describeUpdateStatus(status)}</p>
          {status.release && (
            <a href={status.release.url} target="_blank" rel="noreferrer" className={BUTTON}>
              Download from GitHub
            </a>
          )}
        </Card>
      )
  }
}
