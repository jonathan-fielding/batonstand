import { type ProtocolError, type Repo, unwrap } from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { GoalField } from './change-bits.tsx'
import { changesKey, useChanges } from './changes.ts'
import { useAddRepository } from './repositories.ts'
import { type Selection, useSelection } from './selection.ts'
import { useWorkspaces } from './workspaces.ts'

/** The change a workspace is being added to. */
export const useAddWorkspace = create<{
  changeId?: string
  /** What it opens on: a workspace to work in, or a repository to read for context. */
  mode: 'work' | 'read'
  ask(changeId: string, mode?: 'work' | 'read'): void
  close(): void
}>()((set) => ({
  mode: 'work',
  ask: (changeId, mode = 'work') => set({ changeId, mode }),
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
      reading={change?.references.map((r) => r.repoId) ?? []}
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
  reading,
  close,
}: {
  changeId: string
  repos: Repo[]
  title: string
  branch: string | null | undefined
  joined: string[]
  /** Repositories the change already reads for context. */
  reading: string[]
  close: () => void
}) {
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const addRepository = useAddRepository()
  const [repoId, setRepoId] = useState(
    () => (repos.find((r) => !joined.includes(r.id)) ?? repos[0])?.id ?? '',
  )
  const [goal, setGoal] = useState('')
  /** Work in the repository, or only read it for context. */
  const [mode, setMode] = useState<'work' | 'read'>(() => useAddWorkspace.getState().mode)
  const [ref, setRef] = useState('')
  const reads = mode === 'read'
  const branches = useQuery({
    queryKey: ['repo-branches', repoId],
    queryFn: async () => unwrap(await window.api.invoke('repos.branches', { id: repoId })),
    enabled: reads && repoId !== '' && repoId !== ADD,
  })
  const chosen = repos.find((r) => r.id === repoId)
  // A repository the change already works in or reads can't be read again.
  const unavailable = joined.includes(repoId) || reading.includes(repoId)
  const add = useMutation<Selection | undefined, ProtocolError>({
    mutationFn: async () => {
      if (reads) {
        unwrap(
          await window.api.invoke('changes.addReference', {
            changeId,
            repoId,
            ...(ref.trim() && { ref: ref.trim() }),
          }),
        )
        return undefined
      }
      const { workspace } = unwrap(
        await window.api.invoke('workspaces.create', {
          repoId,
          changeId,
          ...(goal.trim() && { initialMessage: { message: goal.trim() } }),
        }),
      )
      return { kind: 'workspace', id: workspace.id }
    },
    onSuccess: (opened) => {
      void queryClient.invalidateQueries({ queryKey: changesKey })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      if (opened) select(opened)
      close()
    },
  })
  const mode_option = (value: 'work' | 'read', label: string, text: string) => (
    <button
      type="button"
      aria-pressed={mode === value}
      onClick={() => setMode(value)}
      className="flex flex-col gap-0.5 rounded-lg border border-border bg-bg px-2.5 py-2 text-left aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
    >
      <b>{label}</b>
      <span className="text-xs text-fg-muted">{text}</span>
    </button>
  )
  return (
    <ConfirmDialog
      title={`Add to “${title}”`}
      confirmLabel={add.isPending ? 'Adding…' : reads ? 'Add for reading' : 'Add workspace'}
      fields
      wide
      busy={add.isPending}
      disabled={repoId === '' || repoId === ADD || (reads && unavailable)}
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
              {joined.includes(repo.id)
                ? reads
                  ? ' (a workspace is in it)'
                  : ' (already has one)'
                : reading.includes(repo.id)
                  ? ' (already read)'
                  : ''}
            </option>
          ))}
          <option value={ADD}>+ Add repository…</option>
        </select>
      </label>
      <fieldset className="flex flex-col gap-1">
        <legend className="pb-1 text-fg-muted">How will the change use it?</legend>
        <div className="grid grid-cols-2 gap-2">
          {mode_option(
            'work',
            'Work in it',
            'A workspace with its own branch, agent and pull request.',
          )}
          {mode_option(
            'read',
            'Read it for context',
            'Every agent in the change can read it. Nothing is changed and there’s no branch.',
          )}
        </div>
      </fieldset>
      {reads ? (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-fg-muted">Read from</span>
            <input
              aria-label="Branch or tag to read"
              list="read-from-branches"
              value={ref}
              onChange={(event) => setRef(event.target.value)}
              placeholder={`${chosen?.defaultBranch ?? 'main'} (latest)`}
              className="rounded-md border border-border bg-bg-elevated px-2 py-1"
            />
            <datalist id="read-from-branches">
              {(branches.data?.branches ?? []).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <p className="text-xs text-fg-muted">
            {unavailable
              ? 'It’s already part of this change.'
              : `Batonstand keeps a separate copy at that commit, so your own checkout of ${chosen?.name ?? 'it'} isn’t touched. Agents can read the files there but can’t edit them.`}
          </p>
        </>
      ) : (
        <>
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
        </>
      )}
    </ConfirmDialog>
  )
}
