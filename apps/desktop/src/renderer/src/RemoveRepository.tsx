import { type ProtocolError, type Repo, unwrap, type Workspace } from '@batonstand/protocol'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useSelection } from './selection.ts'
import { useSidebarView } from './sidebar-data.ts'

/** The repository or project the user asked to remove, until they've answered. */
export const useRemoveRequest = create<{
  id: string | null
  ask(id: string): void
  done(): void
}>()((set) => ({
  id: null,
  ask: (id) => set({ id }),
  done: () => set({ id: null }),
}))

export const removeLabel = (repo: Repo) =>
  repo.kind === 'project' ? 'Remove project' : 'Remove repository'

const count = (n: number) => (n === 1 ? '1 workspace' : `${n} workspaces`)

function Confirm({ repo, workspaces }: { repo: Repo; workspaces: Workspace[] }) {
  const queryClient = useQueryClient()
  const close = () => useRemoveRequest.getState().done()
  const own = workspaces.filter((w) => w.repoId === repo.id)
  const open = own.filter((w) => w.state !== 'archived').length
  const working = own.some((w) => w.activity === 'working' || w.activity === 'waiting')
  const project = repo.kind === 'project'
  const remove = useMutation<void, ProtocolError>({
    mutationFn: async () => {
      unwrap(await window.api.invoke('repos.remove', { id: repo.id }))
    },
    onSuccess: () => {
      const { selection, select } = useSelection.getState()
      if (selection?.id === repo.id || own.some((w) => w.id === selection?.id)) {
        select({ kind: 'home' })
      }
      // Or the sidebar would go on showing only what's gone.
      if (useSidebarView.getState().project === repo.id) {
        useSidebarView.getState().set({ project: null })
      }
      close()
    },
    // Some workspaces may have been archived even if it failed.
    onSettled: () => {
      for (const queryKey of [['repos'], ['workspaces']]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })

  return (
    <ConfirmDialog
      title={`${removeLabel(repo)}?`}
      confirmLabel={remove.isPending ? 'Removing…' : 'Remove'}
      cautious
      busy={remove.isPending}
      error={remove.error?.message}
      onCancel={close}
      onConfirm={() => remove.mutate()}
    >
      <p>
        “{repo.name}” {own.length > 0 && `and its ${count(own.length)} `}will be removed from
        Batonstand. Its settings{own.length > 0 && ', chats, review comments and artifacts'} are
        deleted for good.
      </p>
      {working && <p>Agents are still running. Removing will stop them.</p>}
      {open > 0 && (
        <p>
          {open === 1 ? 'The open workspace is' : `The ${open} open workspaces are`} archived first:
          archive scripts run, work is saved in git and the worktrees are removed. Branches are
          kept.
        </p>
      )}
      <p className="text-fg-muted">
        {project ? (
          'Its repositories stay in Batonstand.'
        ) : (
          <>
            The folder <span className="break-all">{repo.rootPath}</span> and the files in it are
            left alone.
          </>
        )}
      </p>
    </ConfirmDialog>
  )
}

/** The dialog for the repository or project being removed, if any. */
export function RemoveRepositoryDialog({
  repos,
  workspaces,
}: {
  repos: Repo[]
  workspaces: Workspace[]
}) {
  const id = useRemoveRequest((state) => state.id)
  const repo = repos.find((r) => r.id === id)
  return repo ? <Confirm key={repo.id} repo={repo} workspaces={workspaces} /> : null
}
