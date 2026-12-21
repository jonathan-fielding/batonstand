import { useState } from 'react'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useChangeCommand, useChanges } from './changes.ts'
import { useSelection } from './selection.ts'
import { useWorkspaces } from './workspaces.ts'

/** The change the user asked to archive, until they've answered. */
export const useArchiveChange = create<{
  id: string | null
  ask(id: string): void
  done(): void
}>()((set) => ({ id: null, ask: (id) => set({ id }), done: () => set({ id: null }) }))

/** Asks before archiving a change, and which of its workspaces go with it. */
function Form({ id }: { id: string }) {
  const { done } = useArchiveChange()
  const change = useChanges().data?.find((c) => c.id === id)
  const live = (useWorkspaces().data ?? []).filter((w) => w.changeId === id)
  const [unticked, setUnticked] = useState<string[]>([])
  const archive = useChangeCommand('changes.archive')
  if (!change) return null
  const chosen = live.filter((w) => !unticked.includes(w.id))
  const failed = archive.data?.failed ?? []
  return (
    <ConfirmDialog
      title="Archive this change?"
      confirmLabel={failed.length > 0 ? 'Close' : 'Archive'}
      cautious
      disabled={failed.length === 0 && chosen.length === 0}
      busy={archive.isPending}
      error={failed.map((f) => f.message).join('\n') || archive.error?.message}
      onConfirm={() => {
        if (failed.length > 0) return done()
        archive.mutate(
          { id, workspaceIds: chosen.map((w) => w.id) },
          {
            onSuccess: (result) => {
              if (result.failed.length > 0) return
              const { selection, select } = useSelection.getState()
              if (selection?.id === id && result.change.archivedAt !== null) {
                select({ kind: 'dashboard' })
              }
              done()
            },
          },
        )
      }}
      onCancel={() => {
        archive.reset()
        done()
      }}
    >
      <p>
        Agents stop, archive scripts run, and work is saved in git. Branches are kept. The change
        goes once none of its workspaces are left.
      </p>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-fg-muted">Workspaces of “{change.title}”</legend>
        {live.map((w) => (
          <label key={w.id} className="flex items-center gap-2 py-0.5">
            <input
              type="checkbox"
              checked={!unticked.includes(w.id)}
              onChange={() =>
                setUnticked((now) =>
                  now.includes(w.id) ? now.filter((x) => x !== w.id) : [...now, w.id],
                )
              }
            />
            {w.name}
          </label>
        ))}
      </fieldset>
    </ConfirmDialog>
  )
}

export function ArchiveChangeDialog() {
  const id = useArchiveChange((state) => state.id)
  return id ? <Form key={id} id={id} /> : null
}
