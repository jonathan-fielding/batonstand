import type { Workspace } from '@batonstand/protocol'
import { ChevronRight, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { BUTTON } from './ui.tsx'
import { LOG_CLASS, LOG_TITLES, NO_LOG, STATUS } from './workspace-logs.ts'
import { useSetupActions, useWorkspaceLog } from './workspaces.ts'

/** One of the workspace's logs, read while it may still grow. */
function Log({ workspace, name }: { workspace: Workspace; name: 'initialization' | 'setup' }) {
  const log = useWorkspaceLog(workspace, name)
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-fg-muted">{LOG_TITLES[name]}</p>
      <pre role="log" aria-label={LOG_TITLES[name]} className={`max-h-48 ${LOG_CLASS}`}>
        {log.data?.truncated && '…\n'}
        {log.data?.text ?? NO_LOG[name]}
      </pre>
    </div>
  )
}

/**
 * A workspace being made, at the top of its chat: where it's got to, and opened, its logs.
 * A failure opens it, to show what went wrong.
 */
export function InitializingCard({
  workspace,
  hasSetup,
}: {
  workspace: Workspace
  hasSetup: boolean
}) {
  const failed = workspace.state === 'failed'
  const [open, setOpen] = useState(failed)
  useEffect(() => {
    if (failed) setOpen(true)
  }, [failed])
  const { run, cancel } = useSetupActions()
  const actionError = run.error ?? cancel.error

  return (
    <section
      aria-label="Initialization"
      className={`shrink-0 rounded-md border bg-bg-elevated text-sm ${failed ? 'border-danger/50' : 'border-border'}`}
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronRight
            className={`size-4 shrink-0 text-fg-muted transition-transform ${open ? 'rotate-90' : ''}`}
            aria-hidden
          />
          {!failed && <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />}
          <span className={`font-medium ${failed ? 'text-danger' : ''}`}>
            {failed ? 'Initialization failed' : 'Initializing'}
          </span>
          <span className={`truncate ${failed ? 'text-danger' : 'text-fg-muted'}`}>
            {failed ? (workspace.error ?? STATUS.failed) : STATUS[workspace.state]}
          </span>
        </button>
        {workspace.state === 'setting_up' && (
          <button type="button" className={BUTTON} onClick={() => cancel.mutate(workspace.id)}>
            Cancel setup
          </button>
        )}
        {failed && hasSetup && (
          <button
            type="button"
            className={BUTTON}
            disabled={run.isPending}
            onClick={() => run.mutate(workspace.id)}
          >
            Retry setup
          </button>
        )}
      </div>
      {actionError && (
        <p role="alert" className="px-3 pb-2 text-danger">
          {actionError.message}
        </p>
      )}
      {open && (
        <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
          <Log workspace={workspace} name="initialization" />
          {hasSetup && <Log workspace={workspace} name="setup" />}
        </div>
      )}
    </section>
  )
}
