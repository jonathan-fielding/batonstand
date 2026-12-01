import { type ArchiveCheck, type RestoreConflict, unwrap } from '@batonstand/protocol'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'

const messageOf = (error: unknown) => (error as Error).message

/** Runs `start` once, however often the component is mounted or drawn again. */
function useOnce(start: () => void) {
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    start()
  })
}

/**
 * Archiving: at once, unless something would be stopped or lost that the user
 * should agree to first.
 */
function ArchiveFlow({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const [check, setCheck] = useState<ArchiveCheck>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => useArchiveRequests.getState().done('archiving')

  const archive = useCallback(
    async (agreed: ArchiveCheck) => {
      setBusy(true)
      setError(undefined)
      try {
        unwrap(
          await window.api.invoke('workspaces.archive', {
            id,
            discardGitState: agreed.gitOperation !== null,
            discardUnsaved: agreed.unsaved.length > 0,
          }),
        )
        await queryClient.invalidateQueries({ queryKey: ['workspaces'] })
        useArchiveRequests.getState().done('archiving')
      } catch (failure) {
        setCheck(agreed)
        setError(messageOf(failure))
        setBusy(false)
      }
    },
    [id, queryClient],
  )

  const look = async () => {
    try {
      const found = unwrap(await window.api.invoke('workspaces.archiveCheck', { id }))
      if (found.agentsRunning || found.gitOperation || found.unsaved.length > 0) setCheck(found)
      else await archive(found)
    } catch (failure) {
      setError(messageOf(failure))
    }
  }
  useOnce(() => void look())

  if (!check && !error) return null
  const loses = Boolean(check?.gitOperation) || (check?.unsaved.length ?? 0) > 0
  return (
    <ConfirmDialog
      title="Archive workspace?"
      confirmLabel={!check ? 'Try again' : loses ? 'Discard and archive' : 'Archive'}
      cautious={loses}
      busy={busy}
      error={error}
      onCancel={close}
      onConfirm={() => {
        if (check) void archive(check)
        else {
          setError(undefined)
          void look()
        }
      }}
    >
      {check?.agentsRunning && <p>Agents are still running. Archiving will stop them.</p>}
      {check?.actionsRunning && <p>Running scripts will be stopped.</p>}
      {check?.gitOperation && (
        <p>
          A {check.gitOperation} is in progress. To archive the workspace, it has to be discarded:
          the files stay as they are now, but the {check.gitOperation} can’t be continued.
        </p>
      )}
      {check && check.unsaved.length > 0 && (
        <div>
          <p>These repositories inside the workspace have work that would be deleted:</p>
          <ul className="mt-1 list-disc pl-5 font-mono text-xs">
            {check.unsaved.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      )}
    </ConfirmDialog>
  )
}

const CONFLICTS: Record<RestoreConflict['reason'], string> = {
  branchTaken: 'but that branch is being used by another workspace.',
  branchDiverged: 'but someone updated that branch in the meantime.',
  branchDeleted: 'but that branch has been deleted or renamed.',
}

/** Unarchiving: on its branch, or asking to use a new one. */
function RestoreFlow({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const [conflict, setConflict] = useState<RestoreConflict>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const close = () => useArchiveRequests.getState().done('restoring')

  const restore = async (newBranch: boolean) => {
    setBusy(true)
    setError(undefined)
    try {
      const result = unwrap(
        await window.api.invoke('workspaces.restore', { id, ...(newBranch && { newBranch }) }),
      )
      if (result.conflict) {
        setConflict(result.conflict)
        setBusy(false)
        return
      }
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      close()
    } catch (failure) {
      setError(messageOf(failure))
      setBusy(false)
    }
  }
  useOnce(() => void restore(false))

  if (!conflict && !error) return null
  return (
    <ConfirmDialog
      title={conflict ? 'Restore to new branch?' : 'Couldn’t unarchive the workspace'}
      confirmLabel={busy ? 'Restoring…' : conflict ? 'Restore to new branch' : 'Try again'}
      busy={busy}
      error={error}
      onCancel={close}
      onConfirm={() => void restore(conflict !== undefined)}
    >
      {conflict && (
        <p>
          {conflict.repository ? `In ${conflict.repository}, this` : 'This'} workspace was last on{' '}
          <span className="font-mono">{conflict.branch}</span>, {CONFLICTS[conflict.reason]} Restore
          to a new branch to preserve your work.
        </p>
      )}
    </ConfirmDialog>
  )
}

/** The dialogs of the workspace being archived or restored, if any. */
export function ArchiveFlows() {
  const { archiving, restoring } = useArchiveRequests()
  return (
    <>
      {archiving && <ArchiveFlow key={archiving} id={archiving} />}
      {restoring && <RestoreFlow key={restoring} id={restoring} />}
    </>
  )
}
