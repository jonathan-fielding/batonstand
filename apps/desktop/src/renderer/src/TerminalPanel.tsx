import {
  MAX_TERMINALS,
  parseScrollback,
  type Repo,
  RUN_SCRIPT_ACTION,
  runnable,
  TERMINAL_SCROLLBACK_SETTING,
  type TerminalTab,
  type Workspace,
} from '@batonstand/protocol'
import { BOTTOM_PANEL, tabListKeys, useShellLayout } from '@batonstand/ui'
import { TerminalView } from '@batonstand/ui/terminal'
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Square,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useCenterTabs } from './diffs.ts'
import { openDefaultPreview, showPreview } from './preview.ts'
import { useRunActions, useRunSelection } from './runs.ts'
import { SpotlightLog } from './SpotlightLog.tsx'
import { useSetting } from './settings.ts'
import { useShortcuts } from './shortcuts.ts'
import { SPOTLIGHT_ACTION, useSpotlight, useSpotlightActions } from './spotlight.ts'
import {
  localUrl,
  resizeTerminal,
  subscribeTerminal,
  useLocalPorts,
  useTerminalActions,
  useTerminalSelection,
  useTerminals,
  writeTerminal,
} from './terminals.ts'
import { BUTTON } from './ui.tsx'
import { useWorkspaces } from './workspaces.ts'

const baseName = ({ number }: TerminalTab) => (number === 1 ? 'Terminal' : `Terminal ${number}`)

/** The most local servers offered at once. */
const MAX_PORT_CHIPS = 3

/** The Run tab, as a workspace's selected terminal. */
const RUN_TAB = 'run-tab'

/** Spotlight's place among a repository's actions, where the run script would be. */
const SPOTLIGHT = { id: SPOTLIGHT_ACTION, name: 'Spotlight' }

/** What the Run tab offers: with spotlight testing, Spotlight instead of the run script. */
function runChoices(repo: Repo | undefined): { id: string; name: string }[] {
  if (!repo) return []
  if (!repo.spotlightTesting) return runnable(repo)
  return [SPOTLIGHT, ...repo.actions]
}

/**
 * A workspace's terminals, as tabs in the lower part of the right panel;
 * collapsed, only the tab bar shows. The Run tab, there when the repository has a run script,
 * actions or spotlight testing, shows the one chosen and starts or stops it.
 */
export function TerminalPanel({
  workspace,
  repo,
  big = false,
}: {
  workspace: Workspace
  repo: Repo | undefined
  /** In the main area, where there's nothing to collapse. */
  big?: boolean
}) {
  const shortcut = useShortcuts()
  const scrollback = parseScrollback(useSetting(TERMINAL_SCROLLBACK_SETTING).data)
  const terminals = useTerminals(workspace.id)
  const { selected, focusRequest, select, setBig } = useTerminalSelection()
  const panel = useRef<HTMLElement>(null)
  const { create, close } = useTerminalActions(workspace.id)
  const [closing, setClosing] = useState<TerminalTab | null>(null)
  const shells = terminals?.filter((t) => !t.action)
  const ready = workspace.state !== 'initializing' && workspace.state !== 'archived'

  const actions = runChoices(repo)
  const chosenId = useRunSelection((s) => s.chosen[workspace.id])
  const toggleRequest = useRunSelection((s) => s.toggleRequest)
  const action = actions.find((a) => a.id === chosenId) ?? actions[0]
  const stateOf = (actionId: string) =>
    terminals?.find((t) => t.action?.id === actionId)?.action?.state
  const run = terminals?.find((t) => t.action?.id === action?.id)
  const { start, stop } = useRunActions(workspace.id)
  const spotlightRepo = repo?.spotlightTesting ? repo.id : undefined
  const spotlight = useSpotlight(spotlightRepo)
  const spotlightActions = useSpotlightActions(workspace.id, spotlightRepo)
  const spotlighting = action?.id === SPOTLIGHT_ACTION
  const spotlightHere = spotlight?.workspaceId === workspace.id
  const workspaces = useWorkspaces()
  const spotlightElsewhere =
    spotlight?.workspaceId && !spotlightHere
      ? (workspaces.data?.find((w) => w.id === spotlight.workspaceId)?.name ?? 'another workspace')
      : undefined
  const spotlightBusy = spotlightActions.start.isPending || spotlightActions.stop.isPending
  const showingRun =
    action !== undefined &&
    (selected[workspace.id] === RUN_TAB || (shells !== undefined && shells.length === 0))
  const shell = shells?.find((t) => t.id === selected[workspace.id]) ?? shells?.[0]
  const current = showingRun ? run : shell
  const running = spotlighting ? spotlightHere : run?.action?.state === 'running'
  const stopping = spotlighting
    ? spotlightActions.stop.isPending
    : run?.action?.state === 'stopping' || stop.isPending
  const starting = spotlighting ? spotlightActions.start.isPending : start.isPending
  const anyRunning = terminals?.some((t) => t.action && t.action.state !== 'stopped') ?? false
  const failed = run?.action?.exitCode !== undefined && run.action.exitCode !== 0

  const spotlightError = spotlightActions.start.error ?? spotlightActions.stop.error
  const error = create.error ?? close.error ?? start.error ?? stop.error ?? spotlightError
  const [leaving, setLeaving] = useState(false)
  const folded = useShellLayout((s) => s.splits[workspace.id]?.collapsed) ?? BOTTOM_PANEL.collapsed
  const collapsed = !big && folded
  const ports = useLocalPorts(
    workspace.id,
    anyRunning || (shells?.some((t) => t.command !== undefined) ?? false),
  )
  const canCreate = ready && !create.isPending && (shells?.length ?? 0) < MAX_TERMINALS
  const setBottomPanel = useShellLayout((s) => s.setBottomPanel)
  const expand = () => setBottomPanel(workspace.id, { collapsed: false })

  // ⌘J with no terminal yet opens one.
  const handled = useRef(focusRequest)
  useEffect(() => {
    if (!terminals || focusRequest === handled.current) return
    handled.current = focusRequest
    if (!terminals.some((t) => !t.action) && ready) create.mutate()
  }, [focusRequest, terminals, ready, create.mutate])

  function newTerminal() {
    if (!canCreate) return
    expand()
    create.mutate()
  }

  /** Closes a shell's tab, keeping the keyboard here: another ⌘W mustn't close the window. */
  function closeShell(terminal: TerminalTab) {
    setClosing(null)
    close.mutate(terminal.id)
    const next = shells?.filter((t) => t.id !== terminal.id).at(-1)
    if (next) {
      select(workspace.id, next.id)
      useTerminalSelection.getState().focus()
    } else panel.current?.focus()
  }

  const askToClose = (terminal: TerminalTab) =>
    terminal.command ? setClosing(terminal) : closeShell(terminal)

  function resetRunErrors() {
    start.reset()
    stop.reset()
    spotlightActions.start.reset()
    spotlightActions.stop.reset()
  }

  /** Runs the chosen action, or stops it if it's running. */
  function toggleRun() {
    if (!action || !ready || starting || stopping) return
    select(workspace.id, RUN_TAB)
    resetRunErrors()
    if (spotlighting) {
      // Not before it's known whether this is starting or stopping.
      if (!spotlight || spotlightBusy) return
      if (spotlightHere) spotlightActions.stop.mutate({})
      else spotlightActions.start.mutate()
    } else if (running && run) stop.mutate(run.id)
    else start.mutate(action.id)
  }
  const toggled = useRef(toggleRequest)
  useEffect(() => {
    if (!terminals || toggleRequest === toggled.current) return
    toggled.current = toggleRequest
    toggleRun()
  })

  return (
    <section
      ref={panel}
      aria-label="Terminals"
      tabIndex={-1}
      // ⌘T and ⌘W, while the keyboard is here.
      onKeyDown={(event) => {
        if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
        if (event.key !== 't' && event.key !== 'w') return
        // Kept from the menu, where ⌘W closes the window.
        event.preventDefault()
        if (event.key === 't') newTerminal()
        else if (!showingRun && shell && !closing) askToClose(shell)
      }}
      className={`flex min-h-0 flex-1 flex-col outline-none ${big ? '' : 'px-3'}`}
    >
      {/* Wraps rather than scrolls (a scrollbar would cover it); collapsed, one row shows. */}
      <div
        role="tablist"
        aria-label="Terminals"
        onKeyDown={tabListKeys}
        className={`flex shrink-0 flex-wrap content-start items-center gap-1 py-0.5 ${
          collapsed ? 'h-8 overflow-hidden' : 'min-h-8'
        }`}
      >
        {!big && (
          <button
            type="button"
            aria-label={collapsed ? 'Show terminals' : 'Hide terminals'}
            title={`${collapsed ? 'Show' : 'Hide'} terminals (${shortcut('toggle-terminal')})`}
            aria-expanded={!collapsed}
            onClick={() => setBottomPanel(workspace.id, { collapsed: !collapsed })}
            className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
          >
            {collapsed ? (
              <ChevronUp className="size-3.5" aria-hidden />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden />
            )}
          </button>
        )}
        {action && (
          <button
            type="button"
            role="tab"
            aria-selected={showingRun}
            onClick={() => {
              expand()
              select(workspace.id, RUN_TAB)
            }}
            className={`flex items-center gap-1.5 rounded-md px-2 py-1 text-sm ${
              showingRun ? 'bg-fg/10' : 'text-fg-muted'
            }`}
          >
            {anyRunning || spotlightHere ? (
              <span role="img" aria-label="Running" className="size-1.5 rounded-full bg-accent" />
            ) : (
              failed && (
                <span
                  role="img"
                  aria-label={`It failed with code ${run?.action?.exitCode}`}
                  className="size-1.5 rounded-full bg-danger"
                />
              )
            )}
            {spotlighting ? 'Spotlight' : 'Run'}
          </button>
        )}
        {shells?.map((terminal) => {
          const active = terminal.id === current?.id
          const failed = !terminal.command && (terminal.lastExit ?? 0) !== 0
          return (
            <span
              key={terminal.id}
              className={`flex items-center rounded-md text-sm ${active ? 'bg-fg/10' : 'text-fg-muted'}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                title={terminal.command ?? baseName(terminal)}
                onClick={() => {
                  expand()
                  select(workspace.id, terminal.id)
                  useTerminalSelection.getState().focus()
                }}
                className="flex max-w-40 items-center gap-1.5 py-1 pr-1 pl-2"
              >
                {failed && (
                  <span
                    role="img"
                    aria-label={`The last command failed with code ${terminal.lastExit}`}
                    className="size-1.5 shrink-0 rounded-full bg-danger"
                  />
                )}
                <span className="truncate">{terminal.program ?? baseName(terminal)}</span>
              </button>
              <button
                type="button"
                aria-label={`Close ${baseName(terminal)}`}
                onClick={() => askToClose(terminal)}
                className="mr-1 rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          )
        })}
        <button
          type="button"
          aria-label="New terminal"
          title={
            (shells?.length ?? 0) >= MAX_TERMINALS
              ? `Maximum ${MAX_TERMINALS} terminals allowed`
              : 'New terminal'
          }
          disabled={!canCreate}
          onClick={newTerminal}
          className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg disabled:opacity-40"
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
        <span className="ml-auto flex items-center gap-1.5">
          {ports.slice(0, MAX_PORT_CHIPS).map((port) => (
            <button
              key={port}
              type="button"
              title={`Preview ${localUrl(port)} (⌘-click for your browser)`}
              onClick={(event) => {
                if (event.metaKey) window.open(localUrl(port))
                else showPreview(workspace.id, `${localUrl(port)}/`)
              }}
              className="rounded-md border border-border px-1.5 py-0.5 text-xs text-fg-muted hover:bg-fg/10 hover:text-fg"
            >
              localhost:{port}
            </button>
          ))}
          {showingRun && action && (
            <>
              {actions.length > 1 && (
                <select
                  aria-label="Action to run"
                  value={action.id}
                  onChange={(event) => {
                    expand()
                    resetRunErrors()
                    useRunSelection.getState().choose(workspace.id, event.target.value)
                  }}
                  className="max-w-36 rounded-md border border-border bg-bg-elevated px-1 py-0.5 text-xs"
                >
                  {actions.map((option) => {
                    const state = stateOf(option.id)
                    return (
                      <option key={option.id} value={option.id}>
                        {option.name}
                        {state && state !== 'stopped' ? ' (running)' : ''}
                      </option>
                    )
                  })}
                </select>
              )}
              <button
                type="button"
                title={`${running ? 'Stop' : spotlighting ? 'Spotlight' : 'Run'} (${shortcut('toggle-run')})`}
                disabled={
                  !ready || starting || stopping || (spotlighting && (!spotlight || spotlightBusy))
                }
                onClick={() => {
                  expand()
                  toggleRun()
                }}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs hover:bg-fg/10 disabled:opacity-50"
              >
                {running || stopping ? (
                  <Square className="size-3" aria-hidden />
                ) : (
                  <Play className="size-3" aria-hidden />
                )}
                {stopping
                  ? 'Stopping…'
                  : starting
                    ? 'Starting…'
                    : running
                      ? 'Stop'
                      : spotlighting
                        ? spotlightElsewhere
                          ? 'Spotlight here'
                          : 'Spotlight'
                        : 'Run'}
              </button>
            </>
          )}
          {ready && (
            <button
              type="button"
              aria-label="Open preview"
              title={`Open preview (${shortcut('open-localhost')})`}
              onClick={() => void openDefaultPreview(workspace, repo)}
              className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
            >
              <Globe className="size-3.5" aria-hidden />
            </button>
          )}
          <button
            type="button"
            aria-label={big ? 'Move terminals to the side panel' : 'Big terminal'}
            title={`${big ? 'Move back to the side panel' : 'Show in the main area'} (${shortcut('toggle-big-terminal')})`}
            onClick={() => {
              if (!big) useCenterTabs.getState().show(workspace.id, 'terminal')
              else {
                useCenterTabs.getState().show(workspace.id, 'chat')
                expand()
              }
              setBig(workspace.id, !big)
              useTerminalSelection.getState().focus()
            }}
            className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
          >
            {big ? (
              <Minimize2 className="size-3.5" aria-hidden />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden />
            )}
          </button>
        </span>
      </div>
      {error && (
        <p role="alert" className="pb-2 text-sm break-words text-danger">
          {error.message}
        </p>
      )}
      {/* For when the folder can't be put back and Spotlight should end all the same. */}
      {showingRun && spotlighting && spotlight?.workspaceId && spotlightActions.stop.error && (
        <button
          type="button"
          onClick={() => setLeaving(true)}
          className={`${BUTTON} mb-2 self-start`}
        >
          Turn off without putting the folder back
        </button>
      )}
      {!collapsed && showingRun && spotlighting && spotlightElsewhere && (
        <p className="pb-2 text-sm text-fg-muted">
          The repository folder is following {spotlightElsewhere}.
        </p>
      )}
      {/* Not drawn while collapsed: a terminal with no room would be resized to nothing. */}
      {collapsed ? null : showingRun && spotlighting && spotlight?.lines.length ? (
        <SpotlightLog lines={spotlight.lines} />
      ) : current && !(showingRun && spotlighting) ? (
        <div className="mb-3 min-h-0 flex-1 rounded-md border border-border bg-(--baton-terminal-background) p-1.5">
          <TerminalView
            key={current.id}
            subscribe={subscribeTerminal(current.id)}
            onInput={(data) => writeTerminal(current.id, data)}
            onResize={(size) => resizeTerminal(current.id, size)}
            focusRequest={focusRequest}
            scrollback={scrollback}
          />
        </div>
      ) : (
        terminals && (
          <p className="m-auto text-center text-sm text-fg-muted">
            {!ready ? (
              'The workspace isn’t ready yet.'
            ) : showingRun && spotlighting ? (
              <>
                Sync your changes to the repository root.
                <br />
                <span className="break-all">{repo?.rootPath}</span> follows this workspace until you
                stop, then gets back what it holds now.
                <br />
                Press {shortcut('toggle-run')} to start.
              </>
            ) : showingRun ? (
              <>
                Test your changes here.
                <br />
                Press {shortcut('toggle-run')} to run{' '}
                {action?.id === RUN_SCRIPT_ACTION ? 'the run script' : action?.name}.
              </>
            ) : (
              `No terminal yet. Press ${shortcut('toggle-terminal')} to open one.`
            )}
          </p>
        )
      )}
      {leaving && (
        <ConfirmDialog
          title="Turn off Spotlight?"
          confirmLabel="Turn off"
          cautious
          onCancel={() => setLeaving(false)}
          onConfirm={() => {
            setLeaving(false)
            resetRunErrors()
            spotlightActions.stop.mutate({ leave: true })
          }}
        >
          <p>
            The repository folder stays as it is now. What it held before Spotlight stays saved in
            git, and the log says where.
          </p>
        </ConfirmDialog>
      )}
      {closing && (
        <ConfirmDialog
          title="Close this terminal?"
          confirmLabel="Close terminal"
          onCancel={() => setClosing(null)}
          onConfirm={() => closeShell(closing)}
        >
          <p>
            <span className="font-mono">{closing.program ?? closing.command}</span> is still
            running. Closing the terminal stops it.
          </p>
        </ConfirmDialog>
      )}
    </section>
  )
}
