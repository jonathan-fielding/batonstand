import type { Change, Repo, Workspace } from '@batonstand/protocol'
import { type ProtocolError, unwrap } from '@batonstand/protocol'
import { formatCost, formatTokens } from '@batonstand/ui/transcript'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useArchiveChange } from './ArchiveChangeDialog.tsx'
import { useArchiveRequests } from './archive-requests.ts'
import { ChangeChat } from './ChangeChat.tsx'
import { ChangeActivity, ChangeDiff } from './ChangeDiff.tsx'
import { ChangeMerge } from './ChangeMerge.tsx'
import {
  useBranchStatus,
  useChangeCommand,
  useChangeNotes,
  useChangeUsage,
  useUpdateChange,
} from './changes.ts'
import { useSelection } from './selection.ts'
import { setupLabel } from './setup-label.ts'
import { rowStatus, timeAgo } from './sidebar-model.ts'
import { PAGE_TITLE } from './ui.tsx'
import { StatusIcon } from './workspace-bits.tsx'

const BUTTON =
  'rounded-md border border-border px-2.5 py-1 text-sm hover:bg-fg/5 disabled:opacity-50'

/** A title the user can change in place. */
function Title({ change }: { change: Change }) {
  const update = useUpdateChange()
  const [text, setText] = useState(change.title)
  useEffect(() => setText(change.title), [change.title])
  return (
    <input
      aria-label="Change name"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        const name = text.trim()
        if (name && name !== change.title) update.mutate({ id: change.id, title: name })
        else setText(change.title)
      }}
      onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
      className={`${PAGE_TITLE} w-full rounded-md border border-transparent bg-transparent px-1 hover:border-border focus:border-accent/60 focus:outline-none`}
    />
  )
}

/** The shared notes every workspace's agent reads, saved when the box is left. */
function Notes({ id }: { id: string }) {
  const { notes, save } = useChangeNotes(id)
  const [text, setText] = useState('')
  useEffect(() => {
    if (notes.data !== undefined) setText(notes.data)
  }, [notes.data])
  return (
    <section aria-label="Notes" className="flex flex-col gap-1">
      <h2 className="text-sm font-medium">Notes</h2>
      <p className="text-xs text-fg-muted">
        Shared with every agent of this change, who read and write them too.
      </p>
      <textarea
        aria-label="Change notes"
        value={text}
        rows={6}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => text !== notes.data && save.mutate(text)}
        className="min-h-24 resize-y rounded-lg border border-border bg-bg-elevated px-3 py-2 text-sm outline-none select-text focus:border-accent/60"
      />
    </section>
  )
}

/** Starts a workspace in another repository, as part of this change. */
function AddWorkspace({ change, repos }: { change: Change; repos: Repo[] }) {
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const [repoId, setRepoId] = useState('')
  const add = useMutation<Workspace, ProtocolError, string>({
    mutationFn: async (id) =>
      unwrap(await window.api.invoke('workspaces.create', { repoId: id, changeId: change.id }))
        .workspace,
    onSuccess: (workspace) => {
      void queryClient.invalidateQueries({ queryKey: ['changes'] })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
      select({ kind: 'workspace', id: workspace.id })
    },
  })
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
      <select
        aria-label="Repository to add"
        value={repoId}
        onChange={(event) => setRepoId(event.target.value)}
        className="rounded-md border border-border bg-bg-elevated px-2 py-1"
      >
        <option value="">Add a workspace…</option>
        {repos.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={BUTTON}
        disabled={!repoId || add.isPending}
        onClick={() => add.mutate(repoId)}
      >
        {add.isPending ? 'Adding…' : 'Add'}
      </button>
      {add.error && (
        <p role="alert" className="text-danger">
          {add.error.message}
        </p>
      )}
    </div>
  )
}

/** Tokens and estimated cost over all the change's chats. */
function Usage({ id }: { id: string }) {
  const usage = useChangeUsage(id)
  const parts = usage.data ?? []
  if (parts.length === 0) return null
  const tokens = parts.reduce((n, p) => n + p.tokens, 0)
  const priced = parts.some((p) => p.costUsd !== null)
  const cost = parts.reduce((n, p) => n + (p.costUsd ?? 0), 0)
  const partial = parts.some((p) => p.withoutCost > 0)
  return (
    <section aria-label="Usage" className="flex flex-col gap-1 text-sm">
      <h2 className="font-medium">Usage</h2>
      <p data-testid="change-usage" className="text-fg-muted">
        {formatTokens(tokens)} tokens
        {priced && ` · ${partial ? 'at least ' : ''}${formatCost(cost)} estimated`}
      </p>
      <ul className="text-xs text-fg-muted">
        {parts.map((p) => (
          <li key={p.label}>
            {p.label}: {formatTokens(p.tokens)}
            {p.costUsd !== null && ` · ${formatCost(p.costUsd)}`}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One page for a change of several workspaces: where each stands, and its coordinator. */
export function ChangeView({
  change,
  workspaces,
  archived,
  repos,
}: {
  change: Change
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const select = useSelection((state) => state.select)
  const members = change.workspaceIds
    .map((id) => workspaces.find((w) => w.id === id))
    .filter((w): w is Workspace => w !== undefined)
  const gone = archived.filter((w) => w.changeId === change.id)
  const requests = useArchiveRequests.getState()
  const repoName = (w: Workspace) => repos.find((r) => r.id === w.repoId)?.name ?? 'repository'
  const run = useChangeCommand('changes.run')
  const stop = useChangeCommand('changes.stopRun')
  const pull = useChangeCommand('changes.pullLatest')
  const openPulls = useChangeCommand('changes.openPullRequests')
  const clear = useChangeCommand('changes.clearBreaking')
  const order = useChangeCommand('changes.setDependsOn')
  const behind = useBranchStatus(change.id)
  const [message, setMessage] = useState<string>()
  const behindOf = (id: string) =>
    behind.data?.find((s) => s.workspaceId === id)?.status?.behindTarget ?? 0
  const workspaceName = (id: string | null) => {
    const w = members.find((m) => m.id === id)
    return w ? repoName(w) : 'another workspace'
  }
  return (
    <section
      aria-label={`Change ${change.title}`}
      data-change-page={change.id}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6"
    >
      <header className="flex flex-col gap-1">
        <Title change={change} />
        {change.goal && (
          <p className="px-1 text-sm whitespace-pre-wrap text-fg-muted select-text">
            {change.goal}
          </p>
        )}
        <div className="flex flex-wrap gap-2 px-1 pt-2">
          <button
            type="button"
            className={BUTTON}
            disabled={run.isPending}
            onClick={() =>
              run.mutate(
                { id: change.id },
                {
                  onSuccess: ({ workspaces: started }) =>
                    setMessage(
                      `Started ${started.filter((s) => s.action).length} of ${started.length}.`,
                    ),
                },
              )
            }
          >
            Run together
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={stop.isPending}
            onClick={() =>
              stop.mutate(
                { id: change.id },
                { onSuccess: ({ stopped }) => setMessage(`Stopped ${stopped}.`) },
              )
            }
          >
            Stop all
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={pull.isPending}
            onClick={() =>
              pull.mutate(
                { id: change.id },
                {
                  onSuccess: ({ workspaces: results }) => {
                    const conflicts = results.filter((r) => r.result?.result === 'conflict').length
                    setMessage(
                      conflicts > 0
                        ? `${conflicts} stopped on conflicts; their agents were asked to resolve them.`
                        : 'Pulled the latest into each workspace.',
                    )
                  },
                },
              )
            }
          >
            Pull latest in all
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={openPulls.isPending}
            title="Asks each workspace’s agent to open its pull request. Nothing is merged."
            onClick={() =>
              openPulls.mutate(
                { id: change.id },
                {
                  onSuccess: ({ asked }) =>
                    setMessage(
                      asked.length === 0
                        ? 'Every workspace already has a pull request.'
                        : `Asked ${asked.filter((a) => !a.error).length} agents to open a pull request.`,
                    ),
                },
              )
            }
          >
            Open pull requests
          </button>
          <button
            type="button"
            className={`${BUTTON} ml-auto`}
            onClick={() => useArchiveChange.getState().ask(change.id)}
          >
            Archive change
          </button>
        </div>
        {setupLabel(members) && (
          <p className="px-1 pt-1 text-sm text-fg-muted">{setupLabel(members)}</p>
        )}
        {message && (
          <p role="status" className="px-1 pt-1 text-sm whitespace-pre-wrap text-fg-muted">
            {message}
          </p>
        )}
      </header>

      {change.breaking.length > 0 && (
        <section
          aria-label="Parts that can't work alone"
          className="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm"
        >
          <h2 className="font-medium">Some parts can’t work alone</h2>
          {change.breaking.map((notice) => (
            <div key={notice.id} className="flex flex-col gap-1">
              <p>
                <b>{workspaceName(notice.workspaceId)}</b>: {notice.reason}
              </p>
              {notice.releaseFirstWorkspaceId && (
                <p className="text-fg-muted">
                  Release {workspaceName(notice.releaseFirstWorkspaceId)} first.
                </p>
              )}
              <p className="text-fg-muted">
                To ship it safely: put the old behaviour behind a flag, release the additive part
                first, or use a maintenance window.
              </p>
              <button
                type="button"
                className={`${BUTTON} w-fit`}
                onClick={() => clear.mutate({ id: change.id, noticeId: notice.id })}
              >
                Dismiss
              </button>
            </div>
          ))}
        </section>
      )}

      <section aria-label="Workspaces" className="flex flex-col">
        <h2 className="pb-1 text-sm font-medium">Workspaces</h2>
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {members.map((w) => (
            <li key={w.id} data-workspace={w.name} className="flex items-center gap-3 px-3 py-2">
              <StatusIcon status={rowStatus(w)} />
              <button
                type="button"
                onClick={() => select({ kind: 'workspace', id: w.id })}
                className="flex min-w-0 flex-1 flex-col text-left hover:underline"
              >
                <span className="truncate text-sm font-medium">{repoName(w)}</span>
                <span className="truncate text-xs text-fg-muted">
                  {w.branch}
                  {behindOf(w.id) > 0 && ` · ${behindOf(w.id)} behind ${w.targetBranch}`}
                </span>
              </button>
              <label className="flex items-center gap-1 text-xs text-fg-muted">
                Release after
                <select
                  aria-label={`Release ${repoName(w)} after`}
                  value={w.dependsOn ?? ''}
                  onChange={(event) =>
                    order.mutate({ workspaceId: w.id, dependsOn: event.target.value || null })
                  }
                  className="rounded-md border border-border bg-bg-elevated px-1 py-0.5"
                >
                  <option value="">no one</option>
                  {members
                    .filter((other) => other.id !== w.id)
                    .map((other) => (
                      <option key={other.id} value={other.id}>
                        {repoName(other)}
                      </option>
                    ))}
                </select>
              </label>
            </li>
          ))}
          {gone.map((w) => (
            <li
              key={w.id}
              data-archived={w.name}
              className="flex items-center gap-3 px-3 py-2 text-sm text-fg-muted"
            >
              <span className="min-w-0 flex-1 truncate">
                {repoName(w)} · {w.branch} · archived
              </span>
              <button type="button" className={BUTTON} onClick={() => requests.restore(w.id)}>
                Restore
              </button>
            </li>
          ))}
        </ul>
        <AddWorkspace change={change} repos={repos} />
      </section>

      <ChangeDiff members={members} repoName={repoName} />
      <ChangeActivity
        members={members}
        repoName={repoName}
        timeAgo={(at) => timeAgo(at, Date.now())}
      />

      <ChangeMerge change={change} members={members} repoName={repoName} />

      <Usage id={change.id} />

      <Notes id={change.id} />

      <section aria-label="Coordinator" className="flex min-h-96 flex-col gap-1">
        <h2 className="text-sm font-medium">Coordinator</h2>
        <ChangeChat
          changeId={change.id}
          targets={members.map((w) => ({ id: w.id, name: repoName(w) }))}
        />
      </section>
    </section>
  )
}
