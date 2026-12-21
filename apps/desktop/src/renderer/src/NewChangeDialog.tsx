import { type ProtocolError, type Repo, unwrap } from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { changesKey } from './changes.ts'
import { useAddRepository } from './repositories.ts'
import { type Selection, useSelection } from './selection.ts'
import { useNewChatAgent } from './settings.ts'

/** Whether the New change dialog is open (the New menu, the palette). */
export const useNewChangeDialog = create<{
  open: boolean
  /** Repositories ticked to begin with. */
  repoIds: string[]
  show(repoIds?: string[]): void
  hide(): void
}>()((set) => ({
  open: false,
  repoIds: [],
  show: (repoIds = []) => set({ open: true, repoIds }),
  hide: () => set({ open: false, repoIds: [] }),
}))

/** One repository's base branch: what its workspace starts from. */
function BaseBranch({
  repo,
  value,
  onChange,
}: {
  repo: Repo
  value: string | undefined
  onChange: (branch: string | undefined) => void
}) {
  const branches = useQuery({
    queryKey: ['repo-branches', repo.id],
    queryFn: async () => unwrap(await window.api.invoke('repos.branches', { id: repo.id })),
  })
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-32 truncate font-medium">{repo.name}</span>
      <select
        aria-label={`Base branch of ${repo.name}`}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
        className="max-w-56 truncate rounded-md border border-border bg-bg-elevated px-2 py-1"
      >
        <option value="">{repo.defaultBranch} (default)</option>
        {(branches.data?.branches ?? [])
          .filter((name) => name !== repo.defaultBranch)
          .map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
      </select>
    </label>
  )
}

/** A workspace in each repository picked, on one branch name, and an agent started in each. */
function Form({ repos, close }: { repos: Repo[]; close: () => void }) {
  const addRepository = useAddRepository()
  const agent = useNewChatAgent()
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const [goal, setGoal] = useState('')
  const [picked, setPicked] = useState<string[]>(() => {
    const asked = useNewChangeDialog.getState().repoIds
    return asked.length > 0 ? asked : repos.length === 1 ? [repos[0]?.id ?? ''] : []
  })
  const [warning, setWarning] = useState<string>()
  /** The base branch picked per repository; the default one where none is. */
  const [bases, setBases] = useState<Record<string, string | undefined>>({})
  const create = useMutation<{ open: Selection; failed: string[] }, ProtocolError>({
    mutationFn: async () => {
      const text = goal.trim()
      const result = unwrap(
        await window.api.invoke('changes.create', {
          goal: text,
          workspaces: picked.map((repoId) => ({
            repoId,
            ...(bases[repoId] && { targetBranch: bases[repoId] }),
          })),
          agent,
          initialMessage: { message: text },
        }),
      )
      const first = result.workspaces[0]
      return {
        // Several workspaces open on the change's own page; one, as the workspace.
        open:
          result.workspaces.length > 1
            ? { kind: 'change', id: result.change.id }
            : first
              ? { kind: 'workspace', id: first.id }
              : undefined,
        failed: result.failed.map(
          (f) => `${repos.find((r) => r.id === f.repoId)?.name}: ${f.message}`,
        ),
      }
    },
    onSuccess: ({ open, failed }) => {
      void queryClient.invalidateQueries({ queryKey: changesKey })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      if (open) select(open)
      // Some repositories failed: say so rather than closing on it.
      if (failed.length > 0) setWarning(failed.join('\n'))
      else close()
    },
  })
  const toggle = (id: string) =>
    setPicked((now) => (now.includes(id) ? now.filter((r) => r !== id) : [...now, id]))
  return (
    <ConfirmDialog
      title="New change"
      confirmLabel={
        warning ? 'Close' : `Create ${picked.length} workspace${picked.length === 1 ? '' : 's'}`
      }
      disabled={!warning && (goal.trim() === '' || picked.length < 1)}
      busy={create.isPending}
      error={warning ?? create.error?.message}
      fields
      wide
      onConfirm={() => (warning ? close() : create.mutate())}
      onCancel={close}
    >
      <label className="flex flex-col gap-1">
        <span className="text-fg-muted">What should change?</span>
        <textarea
          // biome-ignore lint/a11y/noAutofocus: the dialog asks for it
          autoFocus
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          placeholder="Add team billing: subscribe and see invoices"
          rows={6}
          className="min-h-40 resize-y rounded-lg border border-border bg-bg-elevated px-3 py-2.5 text-sm outline-none focus:border-accent/60"
        />
      </label>
      <fieldset className="flex flex-col">
        <legend className="pb-1 text-fg-muted">Repositories involved</legend>
        {repos.map((repo) => (
          <label
            key={repo.id}
            className="flex items-center gap-2 border-t border-border py-1.5 first:border-t-0"
          >
            <input
              type="checkbox"
              checked={picked.includes(repo.id)}
              onChange={() => toggle(repo.id)}
            />
            <b>{repo.name}</b>
          </label>
        ))}
        <button
          type="button"
          disabled={addRepository.isPending}
          onClick={() => addRepository.mutate(undefined)}
          className="w-fit border-t border-border pt-1.5 text-left text-fg-muted hover:text-fg"
        >
          {addRepository.isPending ? 'Adding…' : '+ Add repository…'}
        </button>
      </fieldset>
      {picked.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">Advanced: base branches</summary>
          <div className="flex flex-col gap-1.5 pt-2">
            {repos
              .filter((r) => picked.includes(r.id))
              .map((repo) => (
                <BaseBranch
                  key={repo.id}
                  repo={repo}
                  value={bases[repo.id]}
                  onChange={(branch) => setBases((now) => ({ ...now, [repo.id]: branch }))}
                />
              ))}
          </div>
        </details>
      )}
      <p className="text-xs text-fg-muted">
        A workspace is made in each repository and an agent starts in each with your goal. Each part
        is asked to work and ship on its own.
      </p>
    </ConfirmDialog>
  )
}

export function NewChangeDialog({ repos }: { repos: Repo[] }) {
  const { open, hide } = useNewChangeDialog()
  return open ? <Form repos={repos} close={hide} /> : null
}
