import type {
  AgentAction,
  Checkout,
  GitHubState,
  MergeMethod,
  PullRequest,
  PullRequestCheck,
  Repo,
  Workspace,
} from '@batonstand/protocol'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  GitPullRequest,
  Link2,
  X,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useCommands } from './commands.ts'
import { useGitHubStatus } from './github.ts'
import { type PrButton, type PrButtonAction, type PrButtonTone, prButton } from './pr-button.ts'
import {
  shownPullRequest,
  useAgentAction,
  useAgentActionRequests,
  useBranchStatus,
  useMergeActions,
  useMergeOptions,
  usePullLatest,
  usePullRequestLinks,
  usePullRequests,
  useSetTargetBranch,
  useTargetBranches,
} from './pull-requests.ts'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import { BUTTON, PRIMARY } from './ui.tsx'

const TONES: Record<PrButtonTone, string> = {
  success: 'text-success',
  action: 'text-fg-muted',
  merged: 'text-accent',
  muted: 'text-fg-muted',
  danger: 'text-danger',
}

const METHOD_LABELS: Record<MergeMethod, string> = {
  squash: 'Squash and merge',
  rebase: 'Rebase and merge',
  merge: 'Create a merge commit',
}

/** `owner/name` of a remote URL on GitHub (https or ssh), in lower case. */
export const gitHubName = (url: string | null | undefined) =>
  /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/
    .exec(url ?? '')?.[1]
    ?.toLowerCase()

const CHECK_ICONS = {
  success: { Icon: CircleCheck, className: 'text-success', label: 'Passed' },
  failure: { Icon: CircleX, className: 'text-danger', label: 'Failed' },
  pending: { Icon: CircleDashed, className: 'text-warning', label: 'Running' },
  skipped: { Icon: CircleMinus, className: 'text-fg-muted', label: 'Skipped' },
  neutral: { Icon: CircleMinus, className: 'text-fg-muted', label: 'Neutral' },
} as const

/** The pull request's checks, failed ones first, each opening its details: over the page. */
function ChecksMenu({ checks }: { checks: PullRequestCheck[] }) {
  const order = ['failure', 'pending', 'success', 'neutral', 'skipped']
  const sorted = [...checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        aria-label="Checks"
        align="start"
        sideOffset={4}
        className="z-50 max-h-[min(16rem,var(--radix-dropdown-menu-content-available-height))] w-96 overflow-y-auto rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
      >
        {sorted.map((check) => {
          const { Icon, className, label } = CHECK_ICONS[check.state]
          return (
            <DropdownMenu.Item
              key={`${check.name}:${check.url}`}
              data-check-state={check.state}
              disabled={!check.url}
              onSelect={() => check.url && window.open(check.url)}
              className={MENU_ITEM}
            >
              <Icon className={`size-3.5 shrink-0 ${className}`} aria-label={label} />
              <span className="truncate">{check.name}</span>
            </DropdownMenu.Item>
          )
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  )
}

/** The pull request icon's colour, by its state. */
function stateColour(pr: PullRequest): string {
  if (pr.state === 'merged') return 'text-accent'
  if (pr.state === 'open' && !pr.draft) return 'text-success'
  return 'text-fg-muted'
}

/** What the badge says after the number: the checks of an open pull request, else its state. */
function badgeStatus(pr: PullRequest): { text: string; className: string; Icon?: typeof CircleX } {
  if (pr.state === 'merged') return { text: 'Merged', className: 'text-accent' }
  if (pr.state === 'closed') return { text: 'Closed', className: 'text-fg-muted' }
  if (pr.state !== 'open' || !pr.status) return { text: 'Loading…', className: 'text-fg-muted' }
  const { checks, checksState } = pr.status
  if (checks.length === 0) return { text: 'No checks', className: 'text-fg-muted' }
  const failing = checks.filter((check) => check.state === 'failure').length
  if (checksState === 'failure' || failing > 0) {
    return { ...CHECK_ICONS.failure, text: `${failing || 'Some'} failing` }
  }
  if (checksState === 'pending') {
    const done = checks.filter((check) => check.state !== 'pending').length
    return { ...CHECK_ICONS.pending, text: `Checks ${done}/${checks.length}` }
  }
  return { ...CHECK_ICONS.success, text: 'Checks passed' }
}

/** Whether the badge already says what the status would, so the header needn't repeat it. */
function saysAlready(kind: PrButton['kind'], pr: PullRequest): boolean {
  if (pr.state === 'closed' || kind === 'merged') return true
  if (kind === 'checksFailing' || kind === 'checksPending') return true
  return kind === 'loading' && badgeStatus(pr).text === 'Loading…'
}

/** The linked pull request: its number and title open it; its checks open their list. */
function PullRequestBadge({ pr, onRemove }: { pr: PullRequest; onRemove: () => void }) {
  const status = badgeStatus(pr)
  const listable = pr.state === 'open' && (pr.status?.checks.length ?? 0) > 0
  const Icon = status.Icon
  const statusContent = (
    <>
      {Icon && <Icon className={`size-3.5 shrink-0 ${status.className}`} aria-hidden />}
      <span className={status.className}>{status.text}</span>
      {listable && <ChevronDown className="size-3 text-fg-muted" aria-hidden />}
    </>
  )
  return (
    <span
      data-testid="pull-request"
      data-state={pr.state ?? 'unknown'}
      className="flex max-w-full min-w-0 items-center rounded-md border border-border"
    >
      <button
        type="button"
        title={`Open #${pr.number} on GitHub`}
        onClick={() => window.open(pr.url)}
        className="flex min-w-0 items-center gap-1.5 rounded-l-md px-2 py-1 text-sm hover:bg-fg/5"
      >
        <GitPullRequest className={`size-3.5 shrink-0 ${stateColour(pr)}`} aria-hidden />
        <span className="font-medium">#{pr.number}</span>
        {pr.title && <span className="truncate text-fg-muted">{pr.title}</span>}
      </button>
      {listable ? (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger
            data-testid="pull-request-checks"
            aria-label={`Checks: ${status.text}`}
            title="Show the checks"
            className="flex shrink-0 items-center gap-1 border-l border-border px-2 py-1 text-sm whitespace-nowrap hover:bg-fg/5"
          >
            {statusContent}
          </DropdownMenu.Trigger>
          <ChecksMenu checks={pr.status?.checks ?? []} />
        </DropdownMenu.Root>
      ) : (
        <span
          data-testid="pull-request-checks"
          className="flex shrink-0 items-center gap-1 border-l border-border px-2 py-1 text-sm whitespace-nowrap"
        >
          {statusContent}
        </span>
      )}
      <button
        type="button"
        aria-label={pr.state === 'open' ? `Close #${pr.number}` : `Unlink #${pr.number}`}
        title={
          pr.state === 'open' ? 'Close the pull request on GitHub' : 'Unlink from this workspace'
        }
        onClick={onRemove}
        className="rounded-r-md border-l border-border px-1.5 py-1 text-fg-muted hover:bg-fg/5 hover:text-fg"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  )
}

const MENU_ITEM =
  'flex cursor-default items-center gap-2 rounded px-2 py-1 text-sm outline-none select-none data-highlighted:bg-fg/10'

/** Create PR, with a menu on its right that switches it to Create draft PR. */
function CreatePullRequestButton({
  disabled,
  title,
  onCreate,
}: {
  disabled: boolean
  title?: string
  onCreate: (draft: boolean) => void
}) {
  const [draft, setDraft] = useState(false)
  const options = [
    { draft: false, label: 'Create PR', hint: 'Ready for review' },
    { draft: true, label: 'Create draft PR', hint: 'Not ready for review yet' },
  ]
  return (
    <span className="flex shrink-0">
      <button
        type="button"
        data-testid="git-status-button"
        className={`${PRIMARY} rounded-r-none`}
        disabled={disabled}
        title={title ?? `Ask the agent to open a ${draft ? 'draft ' : ''}pull request`}
        onClick={() => onCreate(draft)}
      >
        {draft ? 'Create draft PR' : 'Create PR'}
      </button>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger
          aria-label="Choose the kind of pull request"
          disabled={disabled}
          className={`${PRIMARY} rounded-l-none border-l border-l-on-accent/30 px-1.5`}
        >
          <ChevronDown className="size-3.5" aria-hidden />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 min-w-52 rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
          >
            {options.map((option) => (
              <DropdownMenu.Item
                key={option.label}
                className={MENU_ITEM}
                onSelect={() => setDraft(option.draft)}
              >
                <span className="flex flex-col">
                  <span>{option.label}</span>
                  <span className="text-xs text-fg-muted">{option.hint}</span>
                </span>
                {option.draft === draft && (
                  <Check className="ml-auto size-3.5" aria-label="Chosen" />
                )}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </span>
  )
}

/**
 * A workspace's header: its title, with Open in (`trailing`) and its git buttons, and below it
 * the pull request; for a project's workspace, a line for each repository instead. The menu's
 * git commands go to the first line with an open pull request.
 */
export function WorkspaceGitActions({
  workspace,
  repos,
  lead,
  subtitle,
  trailing,
}: {
  workspace: Workspace
  repos: Repo[]
  lead: ReactNode
  /** In a project's workspace, the line under the title; one repository's draws its own. */
  subtitle?: ReactNode
  trailing: ReactNode
}) {
  const pullRequests = usePullRequests(workspace.id)
  const gitHub = useGitHubStatus()?.state
  const [first, ...others] = workspace.checkouts
  const repoOf = (checkout: Checkout | undefined) => repos.find((r) => r.id === checkout?.repoId)
  if (others.length === 0 && !first?.folder) {
    return (
      <GitActions
        workspace={workspace}
        repo={repoOf(first)}
        pullRequests={pullRequests}
        gitHub={gitHub}
        primary
        lead={lead}
        trailing={trailing}
      />
    )
  }
  const rows = workspace.checkouts.map((checkout) => ({ checkout, repo: repoOf(checkout) }))
  const owner = (pr: PullRequest) =>
    rows.find((row) => gitHubName(row.repo?.remoteUrl) === pr.githubRepo.toLowerCase()) ?? rows[0]
  const lines = rows.map((row) => ({
    ...row,
    pullRequests: pullRequests?.filter((pr) => owner(pr) === row),
  }))
  const primary = lines.find((line) => line.pullRequests?.some((pr) => pr.state === 'open'))
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{lead}</div>
        {trailing}
      </div>
      {subtitle}
      {lines.map((line) => (
        <GitActions
          key={line.checkout.folder}
          workspace={workspace}
          repo={line.repo}
          checkout={line.checkout}
          pullRequests={line.pullRequests}
          gitHub={gitHub}
          primary={line === (primary ?? lines[0])}
        />
      ))}
    </div>
  )
}

/**
 * The git header: the linked pull request, a status that names
 * its state with the one button that moves it on, its checks, Commit and push, and linking a
 * pull request by URL.
 */
function GitActions({
  workspace,
  repo,
  checkout,
  pullRequests,
  gitHub,
  primary,
  lead,
  trailing,
}: {
  workspace: Workspace
  repo: Repo | undefined
  /** In a project's workspace, the one this line is about. */
  checkout?: Checkout
  pullRequests: PullRequest[] | undefined
  /** The app's GitHub connection; undefined until known. */
  gitHub: GitHubState | undefined
  /** The line that answers the menu, and that links pull requests. */
  primary: boolean
  /** A workspace with one repository: its title, which this line sits beside. */
  lead?: ReactNode
  /** And what goes after the buttons, beside the title. */
  trailing?: ReactNode
}) {
  const folder = checkout?.folder
  const shown = shownPullRequest(pullRequests)
  const ready = workspace.state === 'ready'
  const branch = useBranchStatus(workspace.id, ready, folder)
  const action = useAgentAction(workspace.id)
  const pull = usePullLatest(workspace.id, folder)
  const behindTarget = branch.data?.behindTarget ?? 0
  const [retargeting, setRetargeting] = useState(false)
  const [picked, setPicked] = useState('')
  const targets = useTargetBranches(workspace.id, retargeting, folder)
  const setTarget = useSetTargetBranch(workspace.id, folder)
  const { link, unlink, close, markReady } = usePullRequestLinks(workspace.id)
  const [closing, setClosing] = useState<PullRequest>()
  const [linking, setLinking] = useState(false)
  const [url, setUrl] = useState('')
  const mergeActions = useMergeActions()
  const open = shown?.state === 'open'
  const options = useMergeOptions(shown?.id, open && ready)
  const [chosen, setChosen] = useState<MergeMethod>()
  const method =
    chosen && options.data?.methods.includes(chosen) ? chosen : (options.data?.method ?? undefined)
  const onGitHub = gitHubName(repo?.remoteUrl) !== undefined
  /** No pull request yet, or only a closed one: the left holds the button that makes one. */
  const creates = onGitHub && (!shown || shown.state === 'closed')
  const state = prButton({
    pullRequest: shown,
    branch: branch.data,
    working: workspace.activity === 'working',
    onGitHub,
    autoMergeAllowed: options.data?.autoMergeAllowed,
    gitHub,
  })
  const shortcut = useShortcuts()
  // Left out when the badge already says it: closed, merged, loading, or the checks.
  const label = shown && saysAlready(state.kind, shown) ? '' : state.label

  /** From the menu, about the whole workspace; from a button, about this line's repository. */
  const run = (name: AgentAction, draft?: boolean, whole?: boolean) => {
    if (!ready || action.isPending) return
    action.mutate({ action: name, ...(draft && { draft }), ...(!whole && { folder }) })
  }
  const act = (what: PrButtonAction) => {
    if (what === 'archive') useArchiveRequests.getState().archive(workspace.id)
    else if (what === 'openOnGitHub') shown && window.open(shown.url)
    else if (what === 'connectGitHub')
      useSelection.getState().select({ kind: 'settings', id: 'github' })
    else if (what === 'markReady') shown && markReady.mutate(shown.id)
    else if (what === 'merge' || what === 'autoMerge') {
      if (shown && method) {
        mergeActions.merge.mutate({ id: shown.id, method, auto: what === 'autoMerge' })
      }
    } else if (what === 'disableAutoMerge') shown && mergeActions.disableAutoMerge.mutate(shown.id)
    else run(what)
  }

  // ⇧⌘Y and ⇧⌘P from the menu.
  const request = useAgentActionRequests((s) => s.request)
  const handled = useRef(request?.at)
  useEffect(() => {
    if (!request || request.at === handled.current) return
    handled.current = request.at
    if (!primary || request.workspaceId !== workspace.id) return
    // Another repository of a project may still need one.
    if (request.action === 'createPullRequest' && !checkout && shown?.state === 'open') return
    run(request.action, false, true)
  })

  // ⇧⌘G, ⇧⌘M and ⇧⌘X from the menu. A key press asks before it merges.
  const [confirming, setConfirming] = useState(false)
  const [nothing, setNothing] = useState<{ text: string }>()
  useEffect(() => {
    if (!nothing) return
    const timer = setTimeout(() => setNothing(undefined), 4000)
    return () => clearTimeout(timer)
  }, [nothing])
  const mergeable =
    state.button?.action === 'merge' || state.button?.action === 'autoMerge'
      ? method !== undefined
      : false
  useCommands((command) => {
    if (!primary || document.querySelector('dialog[open]')) return
    const say = (text: string) => setNothing({ text })
    if (command === 'pull-latest') {
      if (!busy) pull.mutate()
    } else if (command === 'open-pull-request') {
      if (shown) window.open(shown.url)
      else say('No pull request is linked.')
    } else if (command === 'merge-pull-request') {
      if (mergeable) setConfirming(true)
      else say('There’s nothing ready to merge.')
    } else if (command === 'fix-errors') {
      if (state.button?.action === 'fixChecks') act('fixChecks')
      else say('No failing checks to fix.')
    }
  })

  const error =
    action.error ??
    pull.error ??
    link.error ??
    unlink.error ??
    markReady.error ??
    mergeActions.merge.error ??
    mergeActions.disableAutoMerge.error ??
    mergeActions.approve.error ??
    options.error
  const merging = mergeActions.merge.isPending
  const busy =
    !ready ||
    action.isPending ||
    pull.isPending ||
    markReady.isPending ||
    merging ||
    mergeActions.disableAutoMerge.isPending
  const merges = state.button?.action === 'merge' || state.button?.action === 'autoMerge'
  const methods = options.data?.methods ?? []

  const pullRequest = (shown || creates || label) && (
    // The pull request's title gives way before the buttons move to a line of their own.
    <span className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
      {shown && (
        <PullRequestBadge
          pr={shown}
          onRemove={() => {
            // An open one is closed on GitHub, once confirmed; any other is only unlinked.
            if (shown.state === 'open') {
              close.reset()
              setClosing(shown)
            } else unlink.mutate(shown.id)
          }}
        />
      )}
      {creates && (
        <CreatePullRequestButton
          disabled={busy || state.button?.action !== 'createPullRequest'}
          title={
            state.button?.action === 'createPullRequest'
              ? undefined
              : 'Nothing on this branch to make a pull request of yet'
          }
          onCreate={(draft) => run('createPullRequest', draft)}
        />
      )}
      {label && (
        <span
          data-testid="git-status"
          data-kind={state.kind}
          className={`text-sm whitespace-nowrap ${TONES[state.tone]}`}
        >
          {label}
        </span>
      )}
    </span>
  )
  const nextStep = state.button && state.button.action !== 'createPullRequest' && (
    <span className="flex">
      <button
        type="button"
        data-testid="git-status-button"
        className={`${PRIMARY} ${merges && methods.length > 0 ? 'rounded-r-none' : ''}`}
        disabled={busy || (merges && !method)}
        title={merges && method ? METHOD_LABELS[method] : undefined}
        onClick={() => state.button && act(state.button.action)}
      >
        {merging ? 'Merging…' : state.button.text}
      </button>
      {merges && methods.length > 0 && (
        <select
          aria-label="Merge method"
          value={method}
          disabled={busy || methods.length < 2}
          onChange={(event) => setChosen(event.target.value as MergeMethod)}
          className={`${BUTTON} -ml-px rounded-l-none bg-bg text-fg-muted`}
        >
          {methods.map((option) => (
            <option key={option} value={option}>
              {METHOD_LABELS[option]}
            </option>
          ))}
        </select>
      )}
    </span>
  )
  const approve = state.kind === 'blocked' &&
    shown?.status?.reviewDecision === 'REVIEW_REQUIRED' && (
      <button
        type="button"
        className={BUTTON}
        disabled={busy || mergeActions.approve.isPending}
        title="Approve the pull request on GitHub (not your own)"
        onClick={() => shown && mergeActions.approve.mutate(shown.id)}
      >
        Approve
      </button>
    )
  const commit = state.button?.action !== 'commitAndPush' && (
    <button
      type="button"
      className={BUTTON}
      disabled={busy}
      title={`Ask the agent to commit and push (${shortcut('commit-and-push')})`}
      onClick={() => run('commitAndPush')}
    >
      Commit and push
    </button>
  )
  const pullButton = (behindTarget > 0 || pull.isPending) && (
    <button
      type="button"
      data-testid="pull-latest"
      className={BUTTON}
      disabled={busy}
      title={`Fetch and bring this branch up to date with ${checkout?.targetBranch ?? 'its target'} (${shortcut('pull-latest')})`}
      onClick={() => pull.mutate()}
    >
      {pull.isPending ? 'Pulling…' : `Pull latest (${behindTarget} behind)`}
    </button>
  )
  const currentTarget = checkout?.targetBranch ?? workspace.targetBranch
  const targetButton = (
    <button
      type="button"
      data-testid="target-branch"
      className="underline decoration-dotted underline-offset-2 hover:text-fg disabled:no-underline"
      disabled={busy}
      title="Change the branch this workspace is compared with and its pull request targets"
      onClick={() => {
        setPicked(currentTarget)
        setTarget.reset()
        setRetargeting(true)
      }}
    >
      {currentTarget}
    </button>
  )
  const pulled = pull.data?.result === 'upToDate' && (
    <p role="status" className="self-end text-right text-sm text-fg-muted">
      Already up to date.
    </p>
  )
  const conflicted = pull.data?.result === 'conflict' && (
    <div role="alert" className="flex items-center gap-2 self-end text-sm text-danger">
      <span>The {pull.data.how} stopped with conflicts. They’re left in the workspace.</span>
      <button
        type="button"
        className={BUTTON}
        disabled={busy}
        onClick={() => {
          pull.reset()
          run('resolveConflicts')
        }}
      >
        Resolve conflicts
      </button>
    </div>
  )
  const linkButton = (
    <button
      type="button"
      aria-label="Link a pull request"
      aria-expanded={linking}
      title="Link a pull request by its URL"
      // Kept in place on the other lines, so their buttons line up.
      className={`${BUTTON} flex items-center self-stretch text-fg-muted ${primary ? '' : 'invisible'}`}
      onClick={() => setLinking(!linking)}
    >
      <Link2 className="size-4" aria-hidden />
    </button>
  )

  return (
    <div className="flex flex-col gap-2">
      {lead !== undefined ? (
        <>
          {/* The title, with the buttons that are always there beside it; the pull request on a
              line of its own below, when there's one to show. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-40 flex-1">{lead}</div>
            <div className="flex shrink-0 items-center gap-2">
              {approve}
              {pullButton}
              {commit}
              {linkButton}
              {trailing}
            </div>
          </div>
          {/* A project's workspace has its own line under the title; one repository's is here. */}
          {!checkout && (
            <p className="-mt-1 truncate text-sm text-fg-muted" title={workspace.directoryPath}>
              {workspace.branch} from {targetButton}
            </p>
          )}
          {(pullRequest || nextStep) && (
            <div data-testid="git-actions" className="flex flex-wrap items-center gap-2">
              {pullRequest}
              {nextStep}
            </div>
          )}
        </>
      ) : (
        <div
          data-testid="git-actions"
          data-repository={folder}
          className="flex w-full flex-wrap items-center justify-end gap-2"
        >
          {checkout && (
            <span
              className={`truncate text-sm font-medium ${shown || creates || label ? '' : 'mr-auto'}`}
            >
              {checkout.folder}
              <span className="font-normal text-fg-muted"> → {targetButton}</span>
            </span>
          )}
          {pullRequest}
          {nextStep}
          {approve}
          {pullButton}
          {commit}
          {linkButton}
        </div>
      )}
      {linking && (
        <form
          className="flex items-center gap-2 self-end"
          onSubmit={(event) => {
            event.preventDefault()
            if (!url.trim()) return
            link.mutate(url.trim(), {
              onSuccess: () => {
                setUrl('')
                setLinking(false)
              },
            })
          }}
        >
          <input
            // biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
            autoFocus
            aria-label="Pull request URL"
            placeholder="https://github.com/owner/repo/pull/123"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className="w-80 rounded-md border border-border bg-bg px-2 py-1 text-sm"
          />
          <button type="submit" className={BUTTON} disabled={link.isPending}>
            Link
          </button>
        </form>
      )}
      {retargeting && (
        <ConfirmDialog
          title={`Change target branch${folder ? ` of ${folder}` : ''}`}
          confirmLabel={setTarget.isPending ? 'Changing…' : 'Change target'}
          busy={setTarget.isPending}
          disabled={!picked || picked === currentTarget}
          error={setTarget.error?.message ?? targets.error?.message}
          onCancel={() => setRetargeting(false)}
          onConfirm={() => setTarget.mutate(picked, { onSuccess: () => setRetargeting(false) })}
        >
          <label className="flex flex-col gap-1 text-sm">
            Compare with and open pull requests against
            <select
              aria-label="Target branch"
              value={picked}
              onChange={(event) => setPicked(event.target.value)}
              className="rounded-md border border-border bg-bg px-2 py-1"
            >
              {[...new Set([currentTarget, ...(targets.data?.branches ?? [])])].map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-2 text-sm text-fg-muted">
            {open && shown
              ? `Pull request #${shown.number} stays open against ${shown.baseRef ?? currentTarget} on GitHub; change its base there. Changes and "Pull latest" use the new branch straight away.`
              : 'The diff, “Pull latest” and the next pull request use the new branch straight away.'}
          </p>
        </ConfirmDialog>
      )}
      {conflicted}
      {pulled}
      {nothing && (
        <p role="status" className="self-end text-right text-sm text-fg-muted">
          {nothing.text}
        </p>
      )}
      {closing && (
        <ConfirmDialog
          title={`Close pull request #${closing.number}?`}
          confirmLabel={close.isPending ? 'Closing…' : 'Close pull request'}
          cautious
          busy={close.isPending}
          error={close.error?.message}
          onCancel={() => setClosing(undefined)}
          onConfirm={() => close.mutate(closing.id, { onSuccess: () => setClosing(undefined) })}
        >
          <p>
            {closing.title ? `“${closing.title}” ` : 'It '}will be closed on GitHub without being
            merged. Its branch and this workspace stay, and you can reopen it on GitHub.
          </p>
        </ConfirmDialog>
      )}
      {confirming && mergeable && state.button && shown && (
        <ConfirmDialog
          title={`${state.button.action === 'autoMerge' ? 'Auto-merge' : 'Merge'} pull request #${shown.number}?`}
          confirmLabel={state.button.text}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false)
            if (state.button) act(state.button.action)
          }}
        >
          <p>{method && METHOD_LABELS[method]}</p>
        </ConfirmDialog>
      )}
      {error && (
        <p role="alert" className="max-w-md self-end text-right text-sm text-danger">
          {error.message}
        </p>
      )}
    </div>
  )
}
