import { type FileAttachment, type ProtocolError, type Repo, unwrap } from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { create } from 'zustand'
import { FileChip } from './AttachmentChips.tsx'
import { useAttach } from './attachments.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { GoalField, toggled } from './change-bits.tsx'
import { changesKey } from './changes.ts'
import { useComposerState } from './composer-state.ts'
import { RepositoryPicker } from './RepositoryPicker.tsx'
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

/** Where the files pasted into the goal wait, until the workspaces are made. */
const FILES_KEY = 'new-change'
const NO_FILES: FileAttachment[] = []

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
function Form({ repos, close: hide }: { repos: Repo[]; close: () => void }) {
  const addRepository = useAddRepository()
  const files = useComposerState((state) => state.files[FILES_KEY]) ?? NO_FILES
  const attach = useAttach(null, FILES_KEY)
  /** Closed without making the change: the files pasted in go. */
  const cancel = () => {
    for (const file of useComposerState.getState().files[FILES_KEY] ?? []) attach.remove(file)
    hide()
  }
  /** The change is made: its workspaces have the files now. */
  const close = () => {
    useComposerState.getState().removeFiles(
      FILES_KEY,
      files.map((file) => file.path),
    )
    hide()
  }
  const agent = useNewChatAgent()
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const [goal, setGoal] = useState('')
  const [picked, setPicked] = useState<string[]>(() => {
    const asked = useNewChangeDialog.getState().repoIds
    return asked.length > 0 ? asked : repos.length === 1 ? [repos[0]?.id ?? ''] : []
  })
  const [warning, setWarning] = useState<string>()
  /** Picked repositories that are only read for context, not worked in. */
  const [reading, setReading] = useState<string[]>([])
  const working = picked.filter((id) => !reading.includes(id))
  const read = picked.filter((id) => reading.includes(id))
  /** The base branch picked per repository; the default one where none is. */
  const [bases, setBases] = useState<Record<string, string | undefined>>({})
  const create = useMutation<{ open: Selection; failed: string[] }, ProtocolError>({
    mutationFn: async () => {
      const text = goal.trim()
      const result = unwrap(
        await window.api.invoke('changes.create', {
          goal: text,
          workspaces: working.map((repoId) => ({
            repoId,
            ...(bases[repoId] && { targetBranch: bases[repoId] }),
          })),
          ...(read.length > 0 && { references: read.map((repoId) => ({ repoId })) }),
          agent,
          initialMessage: {
            message: text,
            ...(files.length > 0 && { files: files.map((file) => file.path) }),
          },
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
  const toggle = (id: string) => {
    setPicked((now) => toggled(now, id))
    setReading((now) => now.filter((other) => other !== id))
  }
  return (
    <ConfirmDialog
      title="New change"
      confirmLabel={
        warning
          ? 'Close'
          : `Create ${working.length} workspace${working.length === 1 ? '' : 's'}${
              read.length > 0 ? ` · read ${read.length}` : ''
            }`
      }
      disabled={!warning && (goal.trim() === '' || working.length < 1 || attach.pending > 0)}
      busy={create.isPending}
      error={warning ?? create.error?.message ?? attach.error}
      fields
      wide
      onConfirm={() => (warning ? close() : create.mutate())}
      onCancel={warning ? close : cancel}
    >
      <GoalField
        label="What should change?"
        value={goal}
        onChange={setGoal}
        placeholder="Add team billing: subscribe and see invoices"
        onFiles={(pasted) => void attach.addFiles(pasted)}
      />
      {(files.length > 0 || attach.pending > 0) && (
        <ul aria-label="Attached files" className="flex flex-wrap gap-1.5">
          {files.map((file) => (
            <FileChip
              key={file.path}
              workspaceId={null}
              file={file}
              onRemove={() => attach.remove(file)}
            />
          ))}
          {attach.pending > 0 && <li className="py-0.5 text-xs text-fg-muted">Attaching…</li>}
        </ul>
      )}
      <RepositoryPicker
        repos={repos}
        picked={picked}
        onToggle={toggle}
        reading={new Set(reading)}
        onReadingChange={(repoId, now) =>
          setReading((was) =>
            now
              ? [...was.filter((id) => id !== repoId), repoId]
              : was.filter((id) => id !== repoId),
          )
        }
      >
        <button
          type="button"
          disabled={addRepository.isPending}
          onClick={() => addRepository.mutate(undefined)}
          className="w-fit border-t border-border pt-1.5 text-left text-fg-muted hover:text-fg"
        >
          {addRepository.isPending ? 'Adding…' : '+ Add repository…'}
        </button>
      </RepositoryPicker>
      {working.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">Advanced: base branches</summary>
          <div className="flex flex-col gap-1.5 pt-2">
            {repos
              .filter((r) => working.includes(r.id))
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
        {working.length > 1
          ? 'A workspace is made in each repository you work in. The coordinator gets your goal, plans the work and gives each agent its part, which is asked to work and ship on its own.'
          : 'A workspace is made in the repository you work in, and its agent starts with your goal.'}
        {read.length > 0 &&
          ' Repositories marked read only are copied for every agent to read, and are never changed.'}
      </p>
    </ConfirmDialog>
  )
}

export function NewChangeDialog({ repos }: { repos: Repo[] }) {
  const { open, hide } = useNewChangeDialog()
  return open ? <Form repos={repos} close={hide} /> : null
}
