import type { Change, Repo, Workspace } from '@batonstand/protocol'
import { formatCost, formatTokens } from '@batonstand/ui/transcript'
import { ArrowLeft, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAddWorkspace } from './AddWorkspaceDialog.tsx'
import { useArchiveChange } from './ArchiveChangeDialog.tsx'
import { useArchiveRequests } from './archive-requests.ts'
import { ChangeChats } from './ChangeChat.tsx'
import { ChangeActivity, ChangeDiff, useDiffTotals } from './ChangeDiff.tsx'
import { ChangeMerge } from './ChangeMerge.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { BOX, BOX_TITLE, ChangeRefs, Pill, StateIcon } from './change-bits.tsx'
import { memberState } from './change-state.ts'
import {
  useBranchStatus,
  useChangeCommand,
  useChangeNotes,
  useChangeUsage,
  useUpdateChange,
} from './changes.ts'
import { shownPullRequest, usePullRequests } from './pull-requests.ts'
import { useSelection } from './selection.ts'
import { setupLabel } from './setup-label.ts'
import { timeAgo } from './sidebar-model.ts'
import { BUTTON as PAGE_BUTTON, PAGE_TITLE, PRIMARY } from './ui.tsx'

const BUTTON = PAGE_BUTTON

/** A title the user can change in place. */
function Title({ change }: { change: Change }) {
  const update = useUpdateChange()
  const [text, setText] = useState(change.title)
  useEffect(() => setText(change.title), [change.title])
  return (
    <div className="flex items-center gap-1">
      <span className="text-accent" aria-hidden>
        ◆
      </span>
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
    </div>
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
    <section aria-label="Notes" className={`${BOX} flex flex-col gap-1`}>
      <h2 className={BOX_TITLE}>Shared notes</h2>
      <p className="text-xs text-fg-muted">
        Every agent in this change reads these, and writes them too.
      </p>
      <textarea
        aria-label="Change notes"
        value={text}
        rows={10}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => text !== notes.data && save.mutate(text)}
        className="min-h-24 resize-y rounded-md border border-border bg-bg p-2 font-mono text-xs outline-none select-text focus:border-accent/60"
      />
    </section>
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
    <section aria-label="Usage" className={`${BOX} flex flex-col gap-1 text-sm`}>
      <h2 className={BOX_TITLE}>Usage</h2>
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

/** One workspace of the change: where it stands, what it has edited, its checks, and a way in. */
function MemberRow({
  workspace,
  members,
  repoName,
}: {
  workspace: Workspace
  members: Workspace[]
  repoName: (w: Workspace) => string
}) {
  const select = useSelection((state) => state.select)
  const state = memberState(workspace, members)
  const waitsFor = members.find((m) => m.id === workspace.dependsOn)
  const diff = useDiffTotals(workspace)
  const pull = shownPullRequest(usePullRequests(workspace.id))
  const checks = pull?.status?.checksState
  const setup = setupLabel([workspace])
  return (
    <li
      data-workspace={workspace.name}
      className="grid grid-cols-[1.4fr_1fr_auto_auto_auto] items-center gap-3 border-t border-border py-2 first:border-t-0"
    >
      <span className="flex min-w-0 items-center gap-2">
        <StateIcon state={state} />
        <span className="min-w-0">
          <span className="block truncate font-medium">{repoName(workspace)}</span>
          <span className="block truncate text-xs text-fg-muted">{workspace.name}</span>
        </span>
      </span>
      <span className="min-w-0 truncate text-xs text-fg-muted">
        {setup ??
          (state === 'blocked' && waitsFor
            ? `Waiting for ${repoName(waitsFor)}`
            : workspace.lastActivityAt !== null
              ? `${workspace.activity} · ${timeAgo(workspace.lastActivityAt, Date.now())}`
              : 'Not started')}
      </span>
      <span className="text-xs whitespace-nowrap text-fg-muted">
        {diff.data ? (
          <>
            <span className="text-success">+{diff.data.linesAdded}</span>{' '}
            <span className="text-danger">−{diff.data.linesRemoved}</span>
          </>
        ) : null}
      </span>
      {checks ? (
        <Pill tone={checks === 'success' ? 'ok' : checks === 'failure' ? 'bad' : 'warn'}>
          {`CI ${checks === 'success' ? 'passing' : checks === 'failure' ? 'failing' : 'running'}`}
        </Pill>
      ) : (
        <Pill>no CI yet</Pill>
      )}
      <button
        type="button"
        className={BUTTON}
        aria-label={`Open ${repoName(workspace)}`}
        onClick={() => select({ kind: 'workspace', id: workspace.id })}
      >
        Open
      </button>
    </li>
  )
}

/** Which workspace waits for which: the order they are best released in, and the way to change it. */
function OrderBox({
  members,
  repoName,
  onChange,
}: {
  members: Workspace[]
  repoName: (w: Workspace) => string
  onChange: (workspaceId: string, dependsOn: string | null) => void
}) {
  const dependents = members.filter((w) => w.dependsOn)
  return (
    <section aria-label="Order" className={`${BOX} flex flex-col gap-2`}>
      <h2 className={BOX_TITLE}>Order</h2>
      {dependents.length === 0 && (
        <p className="text-sm text-fg-muted">No workspace waits for another.</p>
      )}
      {dependents.length > 0 && (
        <ul className="flex flex-col gap-2 text-sm">
          {dependents.map((w) => {
            const upstream = members.find((m) => m.id === w.dependsOn)
            const satisfied = upstream ? memberState(upstream, members) === 'ready' : true
            return (
              <li
                key={w.id}
                className={`border-l-2 pl-2 ${satisfied ? 'border-success' : 'border-warning'}`}
              >
                <b>{repoName(w)}</b> waits for <b>{upstream ? repoName(upstream) : 'another'}</b>
                <div className="text-xs text-fg-muted">
                  {satisfied ? 'Done.' : `Released after ${upstream ? repoName(upstream) : 'it'}.`}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {members.length > 1 && (
        <div className="flex flex-col gap-1 border-t border-border pt-2 text-xs text-fg-muted">
          {members.map((w) => (
            <label key={w.id} className="flex items-center justify-between gap-2">
              Release {repoName(w)} after
              <select
                aria-label={`Release ${repoName(w)} after`}
                value={w.dependsOn ?? ''}
                onChange={(event) => onChange(w.id, event.target.value || null)}
                className="rounded-md border border-border bg-bg px-1 py-0.5"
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
          ))}
        </div>
      )}
    </section>
  )
}

/** Opening the pull requests: which, in what order, and how they point at each other. */
function ShipDialog({
  change,
  members,
  repoName,
  close,
}: {
  change: Change
  members: Workspace[]
  repoName: (w: Workspace) => string
  close: () => void
}) {
  const openPulls = useChangeCommand('changes.openPullRequests')
  const first = members.find((m) => !m.dependsOn)
  const [done, setDone] = useState<string>()
  return (
    <ConfirmDialog
      title="Open pull requests"
      confirmLabel={done ? 'Close' : `Open ${members.length} pull requests`}
      busy={openPulls.isPending}
      error={openPulls.error?.message}
      wide
      onConfirm={() =>
        done
          ? close()
          : openPulls.mutate(
              { id: change.id },
              {
                onSuccess: ({ asked }) =>
                  setDone(
                    asked.length === 0
                      ? 'Every workspace already has a pull request.'
                      : `Asked ${asked.filter((a) => !a.error).length} agents to open a pull request. Nothing is merged.`,
                  ),
              },
            )
      }
      onCancel={close}
    >
      <ul className="flex flex-col">
        {members.map((m) => (
          <li
            key={m.id}
            className="flex items-center gap-2 border-t border-border py-2 first:border-t-0"
          >
            <b className="w-20 truncate">{repoName(m)}</b>
            <span className="min-w-0 flex-1 truncate text-fg-muted">{m.name}</span>
            <Pill tone={m.id === first?.id ? 'ok' : undefined}>
              {m.id === first?.id ? 'merge first' : 'then'}
            </Pill>
          </li>
        ))}
      </ul>
      <div className="rounded-md bg-fg/5 p-2 font-mono text-xs">
        Part of “{change.title}”
        <br />
        Related: {members.map((m) => repoName(m)).join(' · ')}
        <br />
        {change.refs.length > 0 && (
          <>
            For: {change.refs.map((r) => r.key).join(', ')}
            <br />
          </>
        )}
        {first && <>Merge {repoName(first)} first.</>}
      </div>
      <p className="text-xs text-fg-muted">
        Each agent opens its pull request, and each links to the others. Batonstand shows when
        they’re ready and in what order; you merge them one by one.
      </p>
      {done && (
        <p role="status" className="text-success">
          {done}
        </p>
      )}
    </ConfirmDialog>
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
  const clear = useChangeCommand('changes.clearBreaking')
  const order = useChangeCommand('changes.setDependsOn')
  const behind = useBranchStatus(change.id)
  const [message, setMessage] = useState<string>()
  const [shipping, setShipping] = useState(false)
  const [running, setRunning] = useState(false)
  const behindOf = (id: string) =>
    behind.data?.find((s) => s.workspaceId === id)?.status?.behindTarget ?? 0
  const workspaceName = (id: string | null) => {
    const w = members.find((m) => m.id === id)
    return w ? repoName(w) : 'another workspace'
  }
  const overview = (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 p-4">
      <div className="flex min-w-0 flex-col gap-3">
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

        <section aria-label="Workspaces" className={BOX}>
          <div className="flex items-center justify-between gap-2 pb-2">
            <h2 className={BOX_TITLE}>Workspaces</h2>
            <span className="flex gap-2">
              <button
                type="button"
                className={BUTTON}
                disabled={pull.isPending}
                onClick={() =>
                  pull.mutate(
                    { id: change.id },
                    {
                      onSuccess: ({ workspaces: results }) => {
                        const conflicts = results.filter(
                          (r) => r.result?.result === 'conflict',
                        ).length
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
                className={`${BUTTON} flex items-center gap-1`}
                onClick={() => useAddWorkspace.getState().ask(change.id)}
              >
                <Plus className="size-3.5" aria-hidden /> Add workspace
              </button>
            </span>
          </div>
          {message && (
            <p role="status" className="pb-2 text-sm whitespace-pre-wrap text-fg-muted">
              {message}
            </p>
          )}
          <ul>
            {members.map((w) => (
              <MemberRow key={w.id} workspace={w} members={members} repoName={repoName} />
            ))}
            {gone.map((w) => (
              <li
                key={w.id}
                data-archived={w.name}
                className="flex items-center gap-3 border-t border-border py-2 text-sm text-fg-muted"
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
          {members.some((w) => behindOf(w.id) > 0) && (
            <p className="pt-2 text-xs text-fg-muted">
              {members
                .filter((w) => behindOf(w.id) > 0)
                .map((w) => `${repoName(w)} is ${behindOf(w.id)} behind ${w.targetBranch}`)
                .join(' · ')}
            </p>
          )}
        </section>

        <ChangeDiff members={members} repoName={repoName} />
        <ChangeMerge change={change} members={members} repoName={repoName} />
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <Notes id={change.id} />
        <OrderBox
          members={members}
          repoName={repoName}
          onChange={(workspaceId, dependsOn) => order.mutate({ workspaceId, dependsOn })}
        />
        <ChangeActivity
          members={members}
          repoName={repoName}
          timeAgo={(at) => timeAgo(at, Date.now())}
        />
        <Usage id={change.id} />
      </div>
    </div>
  )
  return (
    <section
      aria-label={`Change ${change.title}`}
      data-change-page={change.id}
      className="flex min-h-0 flex-1 flex-col"
    >
      <header className="flex flex-col gap-2 px-6 pb-3">
        <button
          type="button"
          onClick={() => select({ kind: 'dashboard' })}
          className="flex w-fit items-center gap-1 text-xs text-fg-muted hover:text-fg"
        >
          <ArrowLeft className="size-3" aria-hidden /> Dashboard
        </button>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <Title change={change} />
            <p className="px-1 text-sm text-fg-muted">
              {members.length} workspaces
              {change.branch && (
                <>
                  {' '}
                  · branch <code>{change.branch}</code>
                </>
              )}
            </p>
            {change.goal && (
              <p className="px-1 pt-1 text-sm whitespace-pre-wrap text-fg-muted select-text">
                {change.goal}
              </p>
            )}
            <div className="px-1 pt-1">
              <ChangeRefs refs={change.refs} />
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              className={BUTTON}
              disabled={run.isPending || stop.isPending}
              onClick={() =>
                running
                  ? stop.mutate(
                      { id: change.id },
                      {
                        onSuccess: ({ stopped }) => {
                          setRunning(false)
                          setMessage(`Stopped ${stopped}.`)
                        },
                      },
                    )
                  : run.mutate(
                      { id: change.id },
                      {
                        onSuccess: ({ workspaces: started }) => {
                          setRunning(true)
                          setMessage(
                            `Started ${started.filter((s) => s.action).length} of ${started.length}.`,
                          )
                        },
                      },
                    )
              }
            >
              {running ? 'Stop all' : 'Run together'}
            </button>
            <button type="button" className={PRIMARY} onClick={() => setShipping(true)}>
              Open pull requests…
            </button>
            <button
              type="button"
              className={BUTTON}
              onClick={() => useArchiveChange.getState().ask(change.id)}
            >
              Archive
            </button>
          </div>
        </div>
        {setupLabel(members) && <p className="text-sm text-fg-muted">{setupLabel(members)}</p>}
      </header>
      <ChangeChats
        changeId={change.id}
        targets={members.map((w) => ({ id: w.id, name: repoName(w) }))}
        overview={overview}
      />
      {shipping && (
        <ShipDialog
          change={change}
          members={members}
          repoName={repoName}
          close={() => setShipping(false)}
        />
      )}
    </section>
  )
}
