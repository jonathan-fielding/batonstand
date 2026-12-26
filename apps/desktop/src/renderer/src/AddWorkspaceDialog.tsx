import { type ProtocolError, type Repo, unwrap, type Workspace } from '@batonstand/protocol'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { GoalField } from './change-bits.tsx'
import { changesKey, useChanges } from './changes.ts'
import { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'
import { useWorkspaces } from './workspaces.ts'

/** The change a workspace is being added to. */
export const useAddWorkspace = create<{
  changeId?: string
  ask(changeId: string): void
  close(): void
}>()((set) => ({
  ask: (changeId) => set({ changeId }),
  close: () => set({ changeId: undefined }),
}))

const ADD = '__add__'

/** Starts a workspace in a repository as part of a change, with what it is for as its first message. */
export function AddWorkspaceDialog({ repos }: { repos: Repo[] }) {
  const { changeId, close } = useAddWorkspace()
  const change = useChanges().data?.find((c) => c.id === changeId)
  const workspaces = useWorkspaces().data ?? []
  if (!changeId) return null
  return (
    <Form
      key={changeId}
      changeId={changeId}
      repos={repos}
      title={change?.title ?? 'this change'}
      branch={change?.branch}
      joined={workspaces.filter((w) => w.changeId === changeId).map((w) => w.repoId)}
      close={close}
    />
  )
}

function Form({
  changeId,
  repos,
  title,
  branch,
  joined,
  close,
}: {
  changeId: string
  repos: Repo[]
  title: string
  branch: string | null | undefined
  joined: string[]
  close: () => void
}) {
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const addRepository = useAddRepository()
  const [repoId, setRepoId] = useState(
    () => (repos.find((r) => !joined.includes(r.id)) ?? repos[0])?.id ?? '',
  )
  const [goal, setGoal] = useState('')
  const add = useMutation<Workspace, ProtocolError>({
    mutationFn: async () =>
      unwrap(
        await window.api.invoke('workspaces.create', {
          repoId,
          changeId,
          ...(goal.trim() && { initialMessage: { message: goal.trim() } }),
        }),
      ).workspace,
    onSuccess: (workspace) => {
      void queryClient.invalidateQueries({ queryKey: changesKey })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      select({ kind: 'workspace', id: workspace.id })
      close()
    },
  })
  return (
    <ConfirmDialog
      title={`Add a workspace to “${title}”`}
      confirmLabel={add.isPending ? 'Adding…' : 'Add workspace'}
      fields
      wide
      busy={add.isPending}
      disabled={repoId === '' || repoId === ADD}
      error={add.error?.message}
      onConfirm={() => add.mutate()}
      onCancel={close}
    >
      <label className="flex flex-col gap-1">
        <span className="text-fg-muted">Repository</span>
        <select
          aria-label="Repository to add"
          value={repoId}
          onChange={(event) => {
            if (event.target.value === ADD) addRepository.mutate()
            else setRepoId(event.target.value)
          }}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1"
        >
          {repos.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.name}
              {joined.includes(repo.id) ? ' (already has one)' : ''}
            </option>
          ))}
          <option value={ADD}>+ Add repository…</option>
        </select>
      </label>
      <GoalField
        label="What’s it for?"
        value={goal}
        onChange={setGoal}
        placeholder="Update the mobile app"
      />
      <p className="text-xs text-fg-muted">
        {branch ? (
          <>
            It starts on <code>{branch}</code> and reads
          </>
        ) : (
          'It reads'
        )}{' '}
        the change’s shared notes.
      </p>
    </ConfirmDialog>
  )
}
