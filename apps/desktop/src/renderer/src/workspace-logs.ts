import type { Repo, Workspace } from '@batonstand/protocol'

/** What a workspace is doing, said while it isn't ready. */
export const STATUS: Record<Workspace['state'], string> = {
  initializing: 'Creating the worktree…',
  setting_up: 'Running the setup script…',
  ready: 'Ready',
  failed: 'Failed',
  archived: 'Archived',
}

export type LogName = 'setup' | 'initialization' | 'archive'

export const LOG_TITLES: Record<LogName, string> = {
  setup: 'Setup log',
  initialization: 'Initialization log',
  archive: 'Archive log',
}

/** What a log says before anything is written. */
export const NO_LOG: Record<LogName, string> = {
  setup: 'The setup script hasn’t run.',
  initialization: 'No log yet.',
  archive: 'No archive script ran.',
}

/** The classes of a log's text, wherever it shows. */
export const LOG_CLASS =
  'w-full overflow-auto rounded-md border border-border bg-bg-elevated p-3 font-mono text-xs whitespace-pre-wrap select-text'

/** Whether a setup script runs for the workspace: a project's from each of its repositories. */
export function hasSetupScript(workspace: Workspace, repos: Repo[]) {
  return (
    !!repos.find((r) => r.id === workspace.repoId)?.setupScript ||
    workspace.checkouts.some(
      (checkout) => checkout.folder && repos.find((r) => r.id === checkout.repoId)?.setupScript,
    )
  )
}

/** A workspace still being made, or whose making failed: what the chat's card is about. */
export const isInitializing = (workspace: Workspace) =>
  workspace.state === 'initializing' ||
  workspace.state === 'setting_up' ||
  workspace.state === 'failed'
