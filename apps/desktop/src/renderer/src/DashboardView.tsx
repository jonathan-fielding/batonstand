import {
  type AttentionReason,
  type Change,
  type Repo,
  WORKSPACE_STATUS_LABELS,
  WORKSPACE_STATUSES,
  type Workspace,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { useDiffSums } from './ChangeDiff.tsx'
import { ChangeNote } from './ChangeIntro.tsx'
import { ChangeRefs, Pill, StateIcon } from './change-bits.tsx'
import { memberState, readyCount } from './change-state.ts'
import { useArchivedChanges, useChangeAttention, useChangeCommand, useChanges } from './changes.ts'
import { useHomeView } from './home-view.ts'
import { draggableCard, KanbanColumn } from './Kanban.tsx'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { byLastActive } from './palette-model.ts'
import { AddFirstRepository } from './RepositoriesView.tsx'
import { useRepoName } from './repositories.ts'
import { useSelection } from './selection.ts'
import { setupLabel } from './setup-label.ts'
import { rowStatus } from './sidebar-model.ts'
import { PAGE_TITLE } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon } from './workspace-bits.tsx'
import { useSetStatus } from './workspaces.ts'

/** What a column holds: a change of several workspaces, or a workspace by itself. */
type Card =
  | { kind: 'change'; change: Change; members: Workspace[]; archived?: boolean }
  | { kind: 'workspace'; w: Workspace }

/** What a workspace card says: its status and name, its branch, and its repository. */
export function WorkspaceCardBody({
  workspace,
  repo,
}: {
  workspace: Workspace
  repo: Pick<Repo, 'name'> | undefined
}) {
  return (
    <>
      <span className="flex w-full items-center gap-2">
        <StatusIcon status={rowStatus(workspace)} />
        <span className={`min-w-0 flex-1 truncate ${workspace.unread ? 'font-semibold' : ''}`}>
          {workspace.name}
        </span>
        {workspace.pullRequestNumbers.length > 0 && (
          <span className="shrink-0 text-xs text-fg-muted">
            {workspace.pullRequestNumbers.map((n) => `#${n}`).join(' ')}
          </span>
        )}
      </span>
      {workspace.branch !== workspace.name && (
        <span className="truncate text-xs text-fg-muted">{workspace.branch}</span>
      )}
      {repo && (
        <span className="flex items-center gap-1.5 text-xs text-fg-muted">
          <RepoIcon repo={repo} />
          <span className="truncate">{repo.name}</span>
        </span>
      )}
    </>
  )
}

function Card({ workspace, repo }: { workspace: Workspace; repo: Repo | undefined }) {
  const select = useSelection((state) => state.select)
  const archived = workspace.state === 'archived'
  const requests = useArchiveRequests.getState()
  return (
    <li data-card={workspace.name} data-id={workspace.id} {...draggableCard(workspace.id)}>
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            onClick={() => select({ kind: 'workspace', id: workspace.id })}
            className={`flex w-full flex-col gap-1 rounded-md border border-border bg-bg-elevated p-2 text-left text-sm hover:border-fg/30 ${archived ? 'opacity-60' : ''}`}
          >
            <WorkspaceCardBody workspace={workspace} repo={repo} />
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            <WorkspaceStatusMenu workspace={workspace} />
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={workspace.state === 'initializing'}
              onSelect={() =>
                archived ? requests.restore(workspace.id) : requests.archive(workspace.id)
              }
            >
              {archived ? 'Unarchive' : 'Archive'}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </li>
  )
}

/** What each reason in the Needs you strip says. */
const REASONS: Record<AttentionReason, string> = {
  waiting: 'has an agent waiting for you',
  failed: 'has an agent that failed',
  setupFailed: 'couldn’t be set up',
  checksFailing: 'has failing checks',
  changesRequested: 'has changes requested',
  conflicts: 'has conflicts',
  readyToMerge: 'is ready to merge',
}

function ChangeCard({
  change,
  members,
  archived = false,
}: {
  change: Change
  members: Workspace[]
  archived?: boolean
}) {
  const repoName = useRepoName()
  const select = useSelection((state) => state.select)
  const attention = useChangeAttention()
  const { added, removed } = useDiffSums(members)
  const failing = attention.some((a) => a.changeId === change.id && a.reason === 'checksFailing')
  return (
    <li
      data-card={change.title}
      data-id={`change:${change.id}`}
      {...draggableCard(`change:${change.id}`)}
    >
      <ChangeCardView
        change={change}
        members={members}
        archived={archived}
        repoName={repoName}
        added={added}
        removed={removed}
        failing={failing}
        onSelect={() => select({ kind: 'change', id: change.id })}
      />
    </li>
  )
}

/**
 * A change as a card: its workspaces, how many are ready, and what is waiting on what. It takes
 * all it shows as props, so the introduction can show one with made-up data (without `onSelect`
 * it only looks like a card).
 */
export function ChangeCardView({
  change,
  members,
  repoName,
  added,
  removed,
  failing,
  archived = false,
  onSelect,
}: {
  change: Change
  members: Workspace[]
  repoName: (workspace: { repoId: string }) => string
  added: number
  removed: number
  failing: boolean
  archived?: boolean
  onSelect?: () => void
}) {
  const ready = readyCount(members)
  const total = members.length
  const prs = members.reduce((n, w) => n + w.pullRequestNumbers.length, 0)
  return (
    <button
      type="button"
      onClick={onSelect}
      tabIndex={onSelect ? undefined : -1}
      className={`flex w-full flex-col gap-2 rounded-md border border-accent/50 bg-accent/5 p-2 text-left text-sm ${onSelect ? 'hover:border-accent' : 'cursor-default'} ${archived ? 'opacity-60' : ''}`}
    >
      <span className="flex w-full items-center gap-2">
        <span className="shrink-0 text-accent">◆</span>
        <span className="min-w-0 flex-1 truncate font-medium">{change.title}</span>
        {archived && <Pill>Archived</Pill>}
      </span>
      <ChangeRefs refs={change.refs} />
      <span className="flex items-center gap-2 text-xs text-fg-muted">
        <span
          role="progressbar"
          aria-label="Workspaces ready"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={ready}
          className="h-1 flex-1 rounded-full bg-fg/10"
        >
          <span
            className="block h-1 rounded-full bg-accent"
            style={{ width: `${(ready / Math.max(total, 1)) * 100}%` }}
          />
        </span>
        {ready}/{total} ready
      </span>
      <span className="flex flex-col gap-0.5">
        {members.map((w) => {
          const state = memberState(w, members)
          const waitsFor = members.find((m) => m.id === w.dependsOn)
          return (
            <span key={w.id} className="flex items-center gap-2 py-0.5">
              <StateIcon state={state} />
              <span className="min-w-0 flex-1 truncate">
                <span className="text-fg-muted">{repoName(w)}: </span>
                {w.name}
              </span>
              {state === 'blocked' && waitsFor && (
                <span className="shrink-0 text-xs text-danger">waits for {repoName(waitsFor)}</span>
              )}
              {w.pullRequestNumbers.length > 0 && (
                <span className="shrink-0 text-xs text-fg-muted">
                  {w.pullRequestNumbers.map((n) => `#${n}`).join(' ')}
                </span>
              )}
            </span>
          )
        })}
      </span>
      {(setupLabel(members) ||
        change.breaking.length > 0 ||
        added + removed > 0 ||
        prs > 0 ||
        failing) && (
        <span className="flex flex-wrap items-center gap-2 border-t border-border pt-1.5 text-xs">
          {setupLabel(members) && <span className="text-fg-muted">{setupLabel(members)}</span>}
          {added + removed > 0 && (
            <span>
              <span className="text-success">+{added}</span>{' '}
              <span className="text-danger">−{removed}</span>
            </span>
          )}
          {prs > 0 && <span className="text-fg-muted">{prs} PRs</span>}
          {failing && <Pill tone="bad">CI failing</Pill>}
          {change.breaking.length > 0 && <Pill tone="warn">Can’t be released in any order</Pill>}
        </span>
      )}
    </button>
  )
}

type Tone = 'bad' | 'warn' | 'ok' | 'accent'

/** How pressing each reason is: failures first, then what waits, then what is ready. */
const TONE: Record<AttentionReason, Tone> = {
  waiting: 'warn',
  failed: 'bad',
  setupFailed: 'bad',
  checksFailing: 'bad',
  changesRequested: 'warn',
  conflicts: 'bad',
  readyToMerge: 'ok',
}
const TONE_DOT: Record<Tone, string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  bad: 'bg-danger',
  accent: 'bg-accent',
}
const TONE_ORDER: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, accent: 3 }

/** One thing that needs the user, and where it leads. */
interface Needed {
  key: string
  tone: Tone
  title: string
  reason: string
  open: () => void
}

/**
 * Across everything: what needs the user, most pressing first. A change's parts are told by the
 * change; a workspace on its own, by its own agent and whether it finished unread.
 */
function NeedsYou({
  changes,
  workspaces,
  inChange,
}: {
  changes: Change[]
  workspaces: Workspace[]
  /** The workspaces drawn in a change's card: their news is the change's. */
  inChange: ReadonlySet<string>
}) {
  const items = useChangeAttention()
  const select = useSelection((state) => state.select)
  const needed: Needed[] = [
    ...items
      .filter((item) => changes.some((c) => c.id === item.changeId))
      .map((item) => ({
        key: `${item.changeId}:${item.workspaceId}:${item.reason}`,
        tone: TONE[item.reason],
        title: changes.find((c) => c.id === item.changeId)?.title ?? '',
        reason: REASONS[item.reason],
        open: () =>
          select(
            item.workspaceId
              ? { kind: 'workspace', id: item.workspaceId }
              : { kind: 'change', id: item.changeId },
          ),
      })),
    ...workspaces
      .filter((w) => !inChange.has(w.id) && (w.activity === 'waiting' || w.unread))
      .map((w) => ({
        key: w.id,
        tone: w.activity === 'waiting' ? ('warn' as const) : ('accent' as const),
        title: w.name,
        reason: w.activity === 'waiting' ? 'Waiting for you' : 'Finished, unread',
        open: () => select({ kind: 'workspace', id: w.id }),
      })),
  ].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone])
  return (
    <section aria-label="Needs you" className="flex flex-col gap-2 px-6 pt-3">
      <h2 className="text-xs font-medium text-fg-muted">
        {needed.length === 0 ? 'Nothing needs you' : `Needs you · ${needed.length}`}
      </h2>
      {needed.length > 0 && (
        <ul className="flex gap-2 overflow-x-auto pb-1">
          {needed.map((item) => (
            <li key={item.key} className="shrink-0">
              <button
                type="button"
                onClick={item.open}
                className="flex max-w-72 items-start gap-2 rounded-md border border-border bg-bg-elevated px-2.5 py-1.5 text-left text-sm hover:border-fg/30"
              >
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${TONE_DOT[item.tone]}`} />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.title}</span>
                  <span className="block truncate text-xs text-fg-muted">{item.reason}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The Dashboard: workspaces on a board, by where their work stands. */
export function DashboardView({
  workspaces,
  archived,
  repos,
}: {
  workspaces: Workspace[]
  archived: Workspace[]
  repos: Repo[]
}) {
  const { board, set } = useHomeView()
  const setStatus = useSetStatus()
  const changeStatus = useChangeCommand('changes.setStatus')
  const changes = useChanges().data ?? []
  const archivedChanges = useArchivedChanges().data ?? []
  const [filter, setFilter] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const openDialog = useNewWorkspaceDialog((state) => state.openIn)
  // A repository since removed has no tab.
  const project = repos.some((r) => r.id === board) ? board : null
  const everything = [...workspaces, ...archived]
  const listed = everything.filter((w) => !project || w.repoId === project).sort(byLastActive)
  const words = filter.trim().toLowerCase()
  const matches = (...texts: string[]) =>
    words === '' || texts.some((text) => text.toLowerCase().includes(words))
  const repoOf = useRepoName()
  // A change of several workspaces is one card; a workspace alone, or archived, is its own.
  const grouped = [
    ...changes.map((change) => ({ change, gone: false })),
    ...(showArchived ? archivedChanges.map((change) => ({ change, gone: true })) : []),
  ]
    .map(({ change, gone }) => ({
      change,
      archived: gone,
      members: change.workspaceIds
        .map((id) => (gone ? archived : workspaces).find((w) => w.id === id))
        .filter((w): w is Workspace => w !== undefined)
        .filter((w) => !project || w.repoId === project),
    }))
    .filter((g) => g.members.length > 1)
    .filter((g) => matches(g.change.title, ...g.members.flatMap((w) => [repoOf(w), w.name])))
  const inChange = new Set(grouped.flatMap((g) => g.members.map((w) => w.id)))
  const cards: Card[] = [
    ...grouped.map((g) => ({ kind: 'change' as const, ...g })),
    ...listed
      .filter((w) => !inChange.has(w.id) && matches(w.name, w.branch, repoOf(w)))
      .map((w) => ({ kind: 'workspace' as const, w })),
  ]
  const statusOf = (card: Card) => (card.kind === 'change' ? card.change.status : card.w.status)
  const move = (id: string, status: WorkspaceStatus) => {
    if (id.startsWith('change:')) {
      const change = changes.find((c) => c.id === id.slice('change:'.length))
      if (change && change.status !== status) changeStatus.mutate({ id: change.id, status })
    } else if (everything.find((w) => w.id === id)?.status !== status) {
      setStatus.mutate({ id, status })
    }
  }
  if (repos.length === 0) {
    return (
      <section aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col">
        <header className="border-b border-border px-6 pb-3">
          <h1 className={PAGE_TITLE}>Dashboard</h1>
        </header>
        <AddFirstRepository>
          Your changes and workspaces show here as cards, in a column for where each one is, with
          what needs you at the top.
        </AddFirstRepository>
      </section>
    )
  }
  return (
    <section aria-label="Dashboard" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-2 border-b border-border px-6 pb-3">
        <h1 className={PAGE_TITLE}>Dashboard</h1>
        <div role="tablist" aria-label="Repositories" className="flex flex-wrap gap-1 text-sm">
          {[{ id: null, name: 'All repositories' }, ...repos].map((repo) => (
            <button
              key={repo.id ?? 'all'}
              type="button"
              role="tab"
              aria-selected={project === repo.id}
              onClick={() => set({ board: repo.id })}
              className="rounded-md px-2 py-1 text-fg-muted hover:bg-fg/5 aria-selected:bg-fg/10 aria-selected:text-fg"
            >
              {repo.name}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <input
            type="search"
            aria-label="Filter the board"
            placeholder="Filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="w-48 rounded-md border border-border bg-bg px-2 py-1"
          />
          <label className="flex items-center gap-1.5 text-fg-muted">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(event) => setShowArchived(event.target.checked)}
            />
            Show archived changes
          </label>
          <button
            type="button"
            onClick={() => useNewChangeDialog.getState().show()}
            className="ml-auto rounded-md border border-border px-3 py-1 hover:bg-fg/5"
          >
            New change
          </button>
        </div>
        {(setStatus.error ?? changeStatus.error) && (
          <p role="alert" className="text-sm text-danger">
            Couldn’t move it: {(setStatus.error ?? changeStatus.error)?.message}
          </p>
        )}
      </header>
      <ChangeNote />
      <NeedsYou changes={changes} workspaces={workspaces} inChange={inChange} />
      {cards.length === 0 ? (
        <div className="grid flex-1 place-content-center justify-items-center gap-3 text-sm text-fg-muted">
          <p>No workspaces yet.</p>
          <button
            type="button"
            onClick={() => openDialog(project ?? undefined)}
            className="rounded-md border border-border px-3 py-1 hover:bg-fg/5"
          >
            New workspace
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {WORKSPACE_STATUSES.map((status) => (
            <KanbanColumn
              key={status}
              id={status}
              title={WORKSPACE_STATUS_LABELS[status]}
              cards={cards.filter((card) => statusOf(card) === status)}
              onDrop={(id) => move(id, status)}
            >
              {(card) =>
                card.kind === 'change' ? (
                  <ChangeCard
                    key={card.change.id}
                    change={card.change}
                    members={card.members}
                    archived={card.archived}
                  />
                ) : (
                  <Card
                    key={card.w.id}
                    workspace={card.w}
                    repo={repos.find((r) => r.id === card.w.repoId)}
                  />
                )
              }
            </KanbanColumn>
          ))}
        </div>
      )}
    </section>
  )
}
