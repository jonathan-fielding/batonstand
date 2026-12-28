import { unwrap, type Workspace } from '@batonstand/protocol'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { BOX, BOX_TITLE } from './change-bits.tsx'
import { refresher } from './diffs.ts'
import { useRepoName } from './repositories.ts'
import { useSelection } from './selection.ts'
import { keepSubscribed } from './subscribe.ts'

/** What each workspace of a change edits, a tab to a repository. */
/** What one workspace has edited against its target branch. */
export function useDiffTotals(workspace: Workspace | undefined) {
  return useQuery({
    queryKey: ['change-diff', workspace?.id],
    enabled: workspace !== undefined && workspace.state === 'ready',
    queryFn: async () =>
      unwrap(
        await window.api.invoke('diff.list', {
          workspaceId: workspace?.id ?? '',
          scope: 'all',
        }),
      ),
    staleTime: 10_000,
  })
}

/**
 * Lists each workspace's diff again whenever the backend says its files or commits changed, and
 * once on opening: what a change's page shows keeps up with its agents' edits.
 */
export function useChangeDiffsFollow(members: readonly Workspace[]) {
  const queryClient = useQueryClient()
  const ids = members
    .filter((w) => w.state === 'ready')
    .map((w) => w.id)
    .join(' ')
  useEffect(() => {
    const stops = ids
      .split(' ')
      .filter(Boolean)
      .map((workspaceId) => {
        const refresh = refresher(queryClient, ['change-diff', workspaceId])
        return keepSubscribed((retry) =>
          window.api.subscribe(
            'diff.changes',
            { workspaceId },
            {
              onItem: () => void refresh(),
              onEnd: (error) => {
                if (error?.code !== 'not_found') retry()
              },
            },
          ),
        )
      })
    return () => {
      for (const stop of stops) stop()
    }
  }, [ids, queryClient])
}

/** The lines the workspaces of a change have added and removed, together. */
export function useDiffSums(members: Workspace[]) {
  const results = useQueries({
    queries: members.map((workspace) => ({
      queryKey: ['change-diff', workspace.id],
      enabled: workspace.state === 'ready',
      queryFn: async () =>
        unwrap(await window.api.invoke('diff.list', { workspaceId: workspace.id, scope: 'all' })),
      staleTime: 10_000,
    })),
  })
  return {
    added: results.reduce((n, r) => n + (r.data?.linesAdded ?? 0), 0),
    removed: results.reduce((n, r) => n + (r.data?.linesRemoved ?? 0), 0),
  }
}

export function ChangeDiff({ members }: { members: Workspace[] }) {
  const repoName = useRepoName()
  const [picked, setPicked] = useState<string>()
  const select = useSelection((state) => state.select)
  const current = members.find((w) => w.id === picked) ?? members[0]
  const diff = useDiffTotals(current)
  if (!current) return null
  return (
    <section aria-label="Diff" className={`${BOX} flex flex-col gap-2`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className={BOX_TITLE}>Combined diff</h2>
        <div
          role="tablist"
          aria-label="Repositories in the diff"
          className="flex flex-wrap gap-1 text-xs"
        >
          {members.map((w) => (
            <button
              key={w.id}
              type="button"
              role="tab"
              aria-selected={w.id === current.id}
              onClick={() => setPicked(w.id)}
              className="rounded-md px-2 py-0.5 text-fg-muted hover:bg-fg/5 aria-selected:bg-fg/10 aria-selected:text-fg"
            >
              {repoName(w)}
            </button>
          ))}
        </div>
      </div>
      {diff.data && (
        <>
          <p className="text-xs text-fg-muted">
            {diff.data.total} files · +{diff.data.linesAdded} −{diff.data.linesRemoved}
          </p>
          <ul className="flex max-h-56 flex-col overflow-y-auto rounded-lg border border-border text-xs">
            {diff.data.files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  onClick={() => select({ kind: 'workspace', id: current.id })}
                  className="flex w-full items-center gap-2 px-3 py-1 text-left hover:bg-fg/5"
                >
                  <span className="min-w-0 flex-1 truncate">{file.path}</span>
                  <span className="text-success">+{file.linesAdded}</span>
                  <span className="text-danger">−{file.linesRemoved}</span>
                </button>
              </li>
            ))}
            {diff.data.files.length === 0 && (
              <li className="px-3 py-2 text-fg-muted">No edits yet.</li>
            )}
          </ul>
        </>
      )}
    </section>
  )
}

/** Which workspace did something last, and what it is doing. */
export function ChangeActivity({
  members,
  timeAgo,
}: {
  members: Workspace[]
  timeAgo: (at: number) => string
}) {
  const repoName = useRepoName()
  const recent = [...members]
    .filter((w) => w.lastActivityAt !== null)
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  return (
    <section aria-label="Activity" className={`${BOX} flex flex-col gap-2`}>
      <h2 className={BOX_TITLE}>Activity</h2>
      {recent.length === 0 ? (
        <p className="text-sm text-fg-muted">Nothing yet.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-xs text-fg-muted">
          {recent.map((w) => (
            <li key={w.id}>
              {repoName(w)}: {w.activity} · {timeAgo(w.lastActivityAt ?? 0)}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
