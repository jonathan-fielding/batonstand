import type { Change, ChangeReference } from '@batonstand/protocol'
import { Plus, Search } from 'lucide-react'
import { useAddWorkspace } from './AddWorkspaceDialog.tsx'
import { BOX, BOX_TITLE } from './change-bits.tsx'
import { useChangeCommand } from './changes.ts'
import { timeAgo } from './sidebar-model.ts'
import { BUTTON } from './ui.tsx'

/** What a copy is at: its branch or tag, and the start of its commit. */
function where(reference: ChangeReference): string {
  const name = reference.ref ?? 'default branch'
  return reference.commit ? `${name} @ ${reference.commit.slice(0, 7)}` : name
}

function Row({ change, reference }: { change: Change; reference: ChangeReference }) {
  const update = useChangeCommand('changes.updateReference')
  const remove = useChangeCommand('changes.removeReference')
  const making = reference.commit === null && reference.error === null
  const error = update.error?.message ?? remove.error?.message ?? reference.error
  return (
    <li
      data-reference={reference.repoName}
      className="flex flex-col gap-1 border-t border-border py-2 text-sm first:border-t-0"
    >
      <div className="flex items-center gap-3">
        <Search className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
        <b className="min-w-0 truncate">{reference.repoName}</b>
        <code className="min-w-0 truncate text-xs text-fg-muted">
          {making ? 'copying…' : where(reference)}
        </code>
        {reference.fetchedAt !== null && (
          <span className="text-xs text-fg-muted">{timeAgo(reference.fetchedAt, Date.now())}</span>
        )}
        <span className="rounded-full border border-border px-2 text-xs text-fg-muted">
          read-only
        </span>
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            className={BUTTON}
            disabled={making || update.isPending}
            title="Move the copy to the latest commit"
            onClick={() => update.mutate({ changeId: change.id, referenceId: reference.id })}
          >
            Update to latest
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={remove.isPending}
            onClick={() => remove.mutate({ changeId: change.id, referenceId: reference.id })}
          >
            Remove
          </button>
        </span>
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </li>
  )
}

/**
 * The repositories a change reads for context: copies every agent in it can read and none can
 * change. They have no branch, agent, diff or pull request, and don't count towards its status.
 */
export function ReadForContext({ change }: { change: Change }) {
  return (
    <section aria-label="Read for context" className={BOX}>
      <div className="flex items-center justify-between gap-2 pb-2">
        <h2 className={BOX_TITLE}>Read for context</h2>
        <button
          type="button"
          className={`${BUTTON} flex items-center gap-1`}
          onClick={() => useAddWorkspace.getState().ask(change.id, 'read')}
        >
          <Plus className="size-3.5" aria-hidden /> Add repository
        </button>
      </div>
      {change.references.length === 0 ? (
        <p className="text-sm text-fg-muted">
          Nothing yet. A repository added here can be read by every agent in the change, and is
          never changed.
        </p>
      ) : (
        <>
          <ul>
            {change.references.map((reference) => (
              <Row key={reference.id} change={change} reference={reference} />
            ))}
          </ul>
          <p className="pt-2 text-xs text-fg-muted">
            Each is a separate copy, so your own checkout isn’t touched. They have no diff or pull
            request and don’t count towards the change’s status.
          </p>
        </>
      )}
    </section>
  )
}

/** A line under a workspace's name: what its change reads for context, and a way to add more. */
export function ReadingLine({ change, canAdd }: { change: Change; canAdd: boolean }) {
  if (change.references.length === 0 && !canAdd) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm text-fg-muted">
      {change.references.length > 0 && <span>Reading for context:</span>}
      {change.references.map((reference) => (
        <span
          key={reference.id}
          data-reference={reference.repoName}
          title={reference.error ?? reference.path}
          className="flex items-center gap-1 rounded-full border border-border bg-bg px-2 text-xs"
        >
          <Search className="size-3" aria-hidden />
          {reference.repoName}
          <code className={reference.error ? 'text-danger' : undefined}>
            {reference.error ? 'failed' : reference.commit ? where(reference) : 'copying…'}
          </code>
        </span>
      ))}
      {canAdd && (
        <button
          type="button"
          title="Lets every agent in this change read another repository, without changing it"
          onClick={() => useAddWorkspace.getState().ask(change.id, 'read')}
          className="text-left hover:text-fg hover:underline"
        >
          + Read another repository
        </button>
      )}
    </div>
  )
}
