import { type Repo, unwrap } from '@batonstand/protocol'
import { useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { GoalField, toggled } from './change-bits.tsx'
import { useChanges } from './changes.ts'
import { type AskedStart, useExtensionStarts } from './extension-dialogs.ts'
import { RepositoryPicker } from './RepositoryPicker.tsx'
import { useWorkspaces } from './workspaces.ts'

const NEW = ''

/** An extension's ticket, turned into a change by the user: new, or added to one that exists. */
function Form({ asked, repos }: { asked: AskedStart; repos: Repo[] }) {
  const { id, name, request } = asked
  const close = useExtensionStarts((state) => state.close)
  const changes = useChanges()
  const workspaces = useWorkspaces()
  const [goal, setGoal] = useState(request.goal)
  const [wantedChange, setTarget] = useState(request.changeId ?? NEW)
  // A change that is gone, or archived, isn't offered.
  const target =
    changes.data && !changes.data.some((c) => c.id === wantedChange) ? NEW : wantedChange
  const [picked, setPicked] = useState<string[]>(() =>
    request.repositoryIds.length > 0
      ? request.repositoryIds
      : repos.length === 1
        ? [repos[0]?.id ?? '']
        : [],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // A change has one workspace in each repository: those it has already can't be picked.
  const taken = new Set(
    target === NEW
      ? []
      : (workspaces.data ?? []).filter((w) => w.changeId === target).map((w) => w.repoId),
  )
  const chosen = picked.filter((repoId) => !taken.has(repoId))
  const toggle = (repoId: string) => setPicked((now) => toggled(now, repoId))

  async function answer(given: boolean) {
    setBusy(true)
    setError(undefined)
    try {
      unwrap(
        await window.api.invoke('extensions.answerStart', {
          id,
          answer: given
            ? {
                ...(target !== NEW && { changeId: target }),
                ...(request.title && { title: request.title }),
                goal,
                repositories: chosen.map((repositoryId) => ({ repositoryId })),
              }
            : null,
        }),
      )
      close(id)
    } catch (failure) {
      // Cancelling always closes it: there may be nothing left to answer.
      if (!given) close(id)
      else setError((failure as Error).message)
      setBusy(false)
    }
  }

  return (
    <ConfirmDialog
      title={request.title ? `Start a change: ${request.title}` : 'Start a change'}
      confirmLabel={`Create ${chosen.length} workspace${chosen.length === 1 ? '' : 's'}`}
      disabled={chosen.length < 1 || (target === NEW && goal.trim() === '')}
      busy={busy}
      error={error}
      fields
      wide
      onConfirm={() => void answer(true)}
      onCancel={() => void answer(false)}
    >
      <p className="text-xs text-fg-muted">Asked by the {name} extension</p>
      <GoalField label="What should change?" value={goal} onChange={setGoal} />
      {request.refs.length > 0 && (
        <p className="text-xs text-fg-muted">
          Linked to {request.refs.map((ref) => ref.key).join(', ')}
        </p>
      )}
      <label className="flex items-center gap-2">
        <span className="text-fg-muted">Add to</span>
        <select
          aria-label="Change to add to"
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          className="max-w-72 truncate rounded-md border border-border bg-bg-elevated px-2 py-1"
        >
          <option value={NEW}>A new change</option>
          {(changes.data ?? []).map((change) => (
            <option key={change.id} value={change.id}>
              {change.title}
            </option>
          ))}
        </select>
      </label>
      <RepositoryPicker repos={repos} picked={chosen} onToggle={toggle} taken={taken} />
    </ConfirmDialog>
  )
}

/** The first start-a-change question an extension is waiting on. */
export function StartChangeDialog({ repos }: { repos: Repo[] }) {
  const asked = useExtensionStarts((state) => state.asked[0])
  return asked ? <Form key={asked.id} asked={asked} repos={repos} /> : null
}
