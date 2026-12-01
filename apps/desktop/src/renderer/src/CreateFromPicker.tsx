import {
  type IssueChoice,
  type PullRequestChoice,
  unwrap,
  type WorkspaceSource,
} from '@batonstand/protocol'
import { useQuery } from '@tanstack/react-query'
import { CircleDot, GitBranch, GitPullRequest } from 'lucide-react'
import { useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** A choice in the picker, with how the dialog shows it. */
export interface PickedSource {
  source: WorkspaceSource
  label: string
  /** The target branch it brings (a pull request's base). */
  targetBranch?: string
}

type Tab = 'pullRequests' | 'branches' | 'issues'
const TABS: { id: Tab; label: string }[] = [
  { id: 'pullRequests', label: 'PRs' },
  { id: 'branches', label: 'Branches' },
  { id: 'issues', label: 'Issues' },
]

/** The tab used last (remembered, PRs by default). */
const useLastTab = create<{ tab: Tab; set: (tab: Tab) => void }>()(
  persist((set) => ({ tab: 'pullRequests', set: (tab) => set({ tab }) }), {
    name: 'batonstand.create-from',
    version: 1,
  }),
)

const ROW =
  'flex w-full items-baseline gap-2 rounded px-2 py-1 text-left text-sm hover:bg-fg/5 focus-visible:bg-fg/5'

function stateLabel(pull: PullRequestChoice): string | undefined {
  if (pull.state === 'merged') return 'Merged'
  if (pull.state === 'closed') return 'Closed'
  if (pull.draft) return 'Draft'
  return undefined
}

/**
 * Create from: the repository's pull requests, branches and GitHub issues, to
 * start a workspace from.
 */
export function CreateFromPicker({
  repoId,
  branches,
  onPick,
}: {
  repoId: string
  branches: string[]
  onPick: (picked: PickedSource) => void
}) {
  const { tab, set: setTab } = useLastTab()
  const [filter, setFilter] = useState('')
  const pulls = useQuery({
    queryKey: ['repo-pull-requests', repoId],
    queryFn: async () => unwrap(await window.api.invoke('repos.pullRequests', { id: repoId })),
    enabled: tab === 'pullRequests',
    retry: false,
  })
  const issues = useQuery({
    queryKey: ['repo-issues', repoId],
    queryFn: async () => unwrap(await window.api.invoke('repos.issues', { id: repoId })),
    enabled: tab === 'issues',
    retry: false,
  })
  const needle = filter.trim().toLowerCase()
  const matches = (...texts: (string | number | null)[]) =>
    !needle ||
    texts.some((text) =>
      String(text ?? '')
        .toLowerCase()
        .includes(needle),
    )

  const query = tab === 'pullRequests' ? pulls : tab === 'issues' ? issues : undefined
  let rows: React.ReactNode
  if (query?.error) {
    rows = (
      <p role="alert" className="px-2 py-1 text-sm text-danger">
        {query.error.message}
      </p>
    )
  } else if (query && !query.data) {
    rows = <p className="px-2 py-1 text-sm text-fg-muted">Loading…</p>
  } else if (tab === 'pullRequests') {
    const shown = (pulls.data?.pullRequests ?? []).filter((p) =>
      matches(p.number, p.title, p.author, p.headRef),
    )
    rows = shown.length ? (
      shown.map((pull) => (
        <li key={pull.number}>
          <button
            type="button"
            className={ROW}
            onClick={() =>
              onPick({
                source: { kind: 'pullRequest', number: pull.number },
                label: `PR #${pull.number} ${pull.title}`,
                targetBranch: pull.baseRef,
              })
            }
          >
            <GitPullRequest className="size-3.5 shrink-0 self-center text-fg-muted" aria-hidden />
            <span className="shrink-0 text-fg-muted">#{pull.number}</span>
            <span className="truncate">{pull.title}</span>
            <span className="ml-auto flex shrink-0 gap-1.5 text-xs text-fg-muted">
              {pull.fork && <span>Fork</span>}
              {stateLabel(pull) && <span>{stateLabel(pull)}</span>}
              {pull.author && <span>{pull.author}</span>}
            </span>
          </button>
        </li>
      ))
    ) : (
      <p className="px-2 py-1 text-sm text-fg-muted">No pull requests.</p>
    )
  } else if (tab === 'issues') {
    const shown = (issues.data?.issues ?? []).filter((i) =>
      matches(i.number, i.title, i.author, ...i.labels),
    )
    rows = shown.length ? (
      shown.map((issue: IssueChoice) => (
        <li key={issue.number}>
          <button
            type="button"
            className={ROW}
            onClick={() =>
              onPick({
                source: { kind: 'issue', number: issue.number },
                label: `Issue #${issue.number} ${issue.title}`,
              })
            }
          >
            <CircleDot className="size-3.5 shrink-0 self-center text-fg-muted" aria-hidden />
            <span className="shrink-0 text-fg-muted">#{issue.number}</span>
            <span className="truncate">{issue.title}</span>
            <span className="ml-auto shrink-0 text-xs text-fg-muted">
              {issue.labels.join(', ')}
            </span>
          </button>
        </li>
      ))
    ) : (
      <p className="px-2 py-1 text-sm text-fg-muted">No open issues.</p>
    )
  } else {
    const shown = branches.filter((branch) => matches(branch))
    rows = shown.length ? (
      shown.map((branch) => (
        <li key={branch}>
          <button
            type="button"
            className={ROW}
            onClick={() =>
              onPick({ source: { kind: 'branch', branch }, label: `Branch ${branch}` })
            }
          >
            <GitBranch className="size-3.5 shrink-0 self-center text-fg-muted" aria-hidden />
            <span className="truncate">{branch}</span>
          </button>
        </li>
      ))
    ) : (
      <p className="px-2 py-1 text-sm text-fg-muted">No branches.</p>
    )
  }

  return (
    <section
      aria-label="Create from"
      className="flex flex-col gap-2 rounded-md border border-border bg-bg p-2"
    >
      <div className="flex items-center gap-2">
        <div role="tablist" className="flex gap-1">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className="rounded-md px-2 py-0.5 text-sm text-fg-muted aria-selected:bg-fg/10 aria-selected:text-fg"
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label="Search"
          placeholder="Search…"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="ml-auto w-48 rounded-md border border-border bg-bg px-2 py-0.5 text-sm"
        />
      </div>
      <ul className="max-h-60 overflow-y-auto">{rows}</ul>
    </section>
  )
}
