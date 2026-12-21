import { type ProtocolError, type Repo, unwrap, type Workspace } from '@batonstand/protocol'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useAddRepository } from './repositories.ts'
import { useSelection } from './selection.ts'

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
export function AddWorkspaceDialog({
  repos,
  titleOf,
  branchOf,
  joined,
}: {
  repos: Repo[]
  /** The name of the change being added to. */
  titleOf: (changeId: string) => string | undefined
  branchOf: (changeId: string) => string | null | undefined
  /** The repositories the change already has a workspace in. */
  joined: (changeId: string) => string[]
}) {
  const { changeId, close } = useAddWorkspace()
  if (!changeId) return null
  return (
    <Form
      key={changeId}
      changeId={changeId}
      repos={repos}
      title={titleOf(changeId) ?? 'this change'}
      branch={branchOf(changeId)}
      joined={joined(changeId)}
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
      void queryClient.invalidateQueries({ queryKey: ['changes'] })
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
      <label className="flex flex-col gap-1">
        <span className="text-fg-muted">What’s it for?</span>
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the dialog asks for it
          autoFocus
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          placeholder="Update the mobile app"
          rows={6}
          className="min-h-40 resize-y rounded-lg border border-border bg-bg-elevated px-3 py-2.5 text-sm outline-none focus:border-accent/60"
        />
      </label>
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
