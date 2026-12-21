import { unwrap, type Workspace } from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSelection } from './selection.ts'

/** What each workspace of a change edits, a tab to a repository. */
export function ChangeDiff({
  members,
  repoName,
}: {
  members: Workspace[]
  repoName: (w: Workspace) => string
}) {
  const [picked, setPicked] = useState<string>()
  const select = useSelection((state) => state.select)
  const current = members.find((w) => w.id === picked) ?? members[0]
  const diff = useQuery({
    queryKey: ['change-diff', current?.id],
    enabled: current !== undefined && current.state === 'ready',
    queryFn: async () =>
      unwrap(
        await window.api.invoke('diff.list', { workspaceId: current?.id ?? '', scope: 'all' }),
      ),
    staleTime: 10_000,
  })
  if (!current) return null
  return (
    <section aria-label="Diff" className="flex flex-col gap-1">
      <h2 className="text-sm font-medium">Diff</h2>
      <div
        role="tablist"
        aria-label="Repositories in the diff"
        className="flex flex-wrap gap-1 text-sm"
      >
        {members.map((w) => (
          <button
            key={w.id}
            type="button"
            role="tab"
            aria-selected={w.id === current.id}
            onClick={() => setPicked(w.id)}
            className="rounded-md px-2 py-1 text-fg-muted hover:bg-fg/5 aria-selected:bg-fg/10 aria-selected:text-fg"
          >
            {repoName(w)}
          </button>
        ))}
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
  repoName,
  timeAgo,
}: {
  members: Workspace[]
  repoName: (w: Workspace) => string
  timeAgo: (at: number) => string
}) {
  const recent = [...members]
    .filter((w) => w.lastActivityAt !== null)
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  if (recent.length === 0) return null
  return (
    <section aria-label="Activity" className="flex flex-col gap-1">
      <h2 className="text-sm font-medium">Activity</h2>
      <ul className="text-xs text-fg-muted">
        {recent.map((w) => (
          <li key={w.id}>
            {repoName(w)}: {w.activity} · {timeAgo(w.lastActivityAt ?? 0)}
          </li>
        ))}
      </ul>
    </section>
  )
}
