import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useChangeCommand, useChanges } from './changes.ts'
import { useSelection } from './selection.ts'

/** The change the user asked to archive, until they've answered. */
export const useArchiveChange = create<{
  id: string | null
  ask(id: string): void
  done(): void
}>()((set) => ({ id: null, ask: (id) => set({ id }), done: () => set({ id: null }) }))

/** Asks before archiving a change: all its workspaces are archived with it. */
export function ArchiveChangeDialog() {
  const { id, done } = useArchiveChange()
  const change = useChanges().data?.find((c) => c.id === id)
  const archive = useChangeCommand('changes.archive')
  if (!id || !change) return null
  const failed = archive.data?.failed ?? []
  return (
    <ConfirmDialog
      title="Archive this change?"
      confirmLabel={failed.length > 0 ? 'Close' : 'Archive'}
      cautious
      busy={archive.isPending}
      error={failed.map((f) => f.message).join('\n') || archive.error?.message}
      onConfirm={() => {
        if (failed.length > 0) return done()
        archive.mutate(
          { id },
          {
            onSuccess: (result) => {
              if (result.failed.length > 0) return
              const { selection, select } = useSelection.getState()
              if (selection?.id === id) select({ kind: 'dashboard' })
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
        “{change.title}” and its {change.workspaceIds.length} workspaces are archived: agents stop,
        archive scripts run, and work is saved in git. Branches are kept.
      </p>
    </ConfirmDialog>
  )
}
