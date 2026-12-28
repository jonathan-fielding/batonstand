import { type Change, mergeOrder, type PullRequest, type Workspace } from '@batonstand/protocol'
import { useEffect, useState } from 'react'
import { useArchiveChange } from './ArchiveChangeDialog.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import {
  type MergeMember,
  mergeWarning,
  nextToMerge,
  type Readiness,
  readiness,
} from './merge-order.ts'
import { shownPullRequest, useMergeActions, usePullRequests } from './pull-requests.ts'
import { useRepoName } from './repositories.ts'

const LABELS: Record<Readiness, string> = {
  merged: 'Merged',
  ready: 'Ready to merge',
  checksFailing: 'Checks failing',
  checksPending: 'Checks running',
  needsReview: 'Needs a review',
  conflicts: 'Has conflicts',
  noPullRequest: 'No pull request yet',
  closed: 'Closed',
}

const BUTTON =
  'rounded-md border border-border px-2.5 py-1 text-sm hover:bg-fg/5 disabled:opacity-50'

/** Reads one workspace's pull request, and says what it found. */
function Watcher({
  id,
  report,
}: {
  id: string
  report: (id: string, pull: PullRequest | undefined) => void
}) {
  const list = usePullRequests(id)
  const shown = shownPullRequest(list)
  // Nothing is reported until the backend has answered: a remounted watcher knows nothing yet,
  // and saying so would hide the pull request it showed before.
  useEffect(() => {
    if (list) report(id, shown)
  }, [id, list, shown, report])
  return null
}

/**
 * Where each pull request of a change stands, in the order they are best merged. The user
 * merges them one at a time; nothing is promised to be atomic, and a merge out of order is
 * allowed after a warning.
 */
export function ChangeMerge({ change, members }: { change: Change; members: Workspace[] }) {
  const repoName = useRepoName()
  const [pulls, setPulls] = useState<Record<string, PullRequest | undefined>>({})
  const report = (id: string, pull: PullRequest | undefined) =>
    setPulls((now) => (now[id] === pull ? now : { ...now, [id]: pull }))
  const rows: MergeMember[] = members.map((w) => ({
    id: w.id,
    repo: repoName(w),
    dependsOn: w.dependsOn,
    pull: pulls[w.id],
  }))
  const ordered = mergeOrder(rows)
  const next = nextToMerge(rows)
  const merging = useMergeActions()
  const [asking, setAsking] = useState<MergeMember>()
  const withPulls = rows.filter((r) => r.pull)
  const allMerged =
    withPulls.length === rows.length && rows.every((r) => readiness(r.pull) === 'merged')
  const warning = (m: MergeMember) => mergeWarning(m, rows, change.breaking)

  const merge = async (m: MergeMember) => {
    const pull = pulls[m.id]
    if (!pull) return
    // The method the repository allows: the one last used there, else its first.
    const options = await window.api.invoke('pullRequests.mergeOptions', { id: pull.id })
    const method = options.ok ? (options.value.method ?? options.value.methods[0]) : undefined
    merging.merge.mutate({ id: pull.id, method: method ?? 'squash' })
  }
  const start = (m: MergeMember) => (warning(m) ? setAsking(m) : void merge(m))
  // The watchers stay where they are as the list appears, so no subscription restarts.
  const watchers = members.map((w) => <Watcher key={w.id} id={w.id} report={report} />)
  if (withPulls.length === 0) return <>{watchers}</>
  return (
    <>
      {watchers}
      <section aria-label="Merging" className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium">Merging</h2>
          <button
            type="button"
            className={`${BUTTON} ml-auto`}
            disabled={!next || merging.merge.isPending}
            title="Merges the next pull request that is ready, in the suggested order"
            onClick={() => next && start(next)}
          >
            {next ? `Merge next: ${next.repo}` : 'Merge next'}
          </button>
        </div>
        <p className="text-xs text-fg-muted">
          Each is merged on its own: merging all of them isn’t atomic. You decide the order.
        </p>
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {ordered.map((m, index) => (
            <li
              key={m.id}
              data-merge-row={m.repo}
              className="flex items-center gap-3 px-3 py-2 text-sm"
            >
              <span className="w-4 text-xs text-fg-muted">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate font-medium">{m.repo}</span>
              <span className="text-xs text-fg-muted">{LABELS[readiness(m.pull)]}</span>
              <button
                type="button"
                className={BUTTON}
                disabled={m.pull?.state !== 'open' || merging.merge.isPending}
                onClick={() => start(m)}
              >
                Merge
              </button>
            </li>
          ))}
        </ul>
        {merging.merge.error && (
          <p role="alert" className="text-sm text-danger">
            {merging.merge.error.message}
          </p>
        )}
        {allMerged && (
          <p className="flex items-center gap-2 text-sm">
            Every pull request is merged.
            <button
              type="button"
              className={BUTTON}
              onClick={() => useArchiveChange.getState().ask(change.id)}
            >
              Archive the change
            </button>
          </p>
        )}
        {asking && (
          <ConfirmDialog
            title={`Merge ${asking.repo} now?`}
            confirmLabel="Merge anyway"
            cautious
            onConfirm={() => {
              void merge(asking)
              setAsking(undefined)
            }}
            onCancel={() => setAsking(undefined)}
          >
            <p className="whitespace-pre-wrap">{warning(asking)}</p>
          </ConfirmDialog>
        )}
      </section>
    </>
  )
}
