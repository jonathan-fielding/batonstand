import type { Repo } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Plus } from 'lucide-react'
import { gitHubName } from '../GitActions.tsx'
import { removeLabel, useRemoveRequest } from '../RemoveRepository.tsx'
import { useSelection } from '../selection.ts'
import { CONTEXT_ITEM, CONTEXT_MENU } from '../WorkspaceStatusMenu.tsx'
import type { useCreateWorkspace } from '../workspaces.ts'

import { GroupToggle, openMenuByKey, SELECTED } from './shared.tsx'

/** A repository's row: its name, default branch, and a new workspace button. */
export function RepoHeader({
  repo,
  createWorkspace,
  open,
  onToggle,
}: {
  repo: Repo
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  /** A chevron opens and closes the workspaces beneath. */
  open: boolean
  onToggle: () => void
}) {
  const { selection, select } = useSelection()
  const gitHub = gitHubName(repo.remoteUrl)
  const header = (
    <div
      title={repo.rootPath}
      className={`group relative flex items-center rounded-lg text-sm ${selection?.id === repo.id ? SELECTED : 'hover:bg-fg/5'}`}
    >
      <GroupToggle open={open} what={`the workspaces of ${repo.name}`} onToggle={onToggle} />
      <button
        type="button"
        aria-current={selection?.id === repo.id || undefined}
        aria-keyshortcuts="Shift+F10"
        onKeyDown={openMenuByKey}
        onClick={() => select({ kind: 'repo', id: repo.id })}
        className="flex min-w-0 flex-1 items-baseline gap-2 rounded-lg py-1.5 pr-3 text-left"
      >
        <span className="truncate font-medium">{repo.name}</span>
        {/* Gives way to the name, which matters more. */}
        <span className="shrink-[100] truncate text-xs text-fg-muted">{repo.defaultBranch}</span>
      </button>
      <button
        type="button"
        aria-label={`New workspace in ${repo.name}`}
        title="New workspace"
        disabled={createWorkspace.isPending}
        onClick={() =>
          createWorkspace.mutate(repo.id, {
            onSuccess: (workspace) => select({ kind: 'workspace', id: workspace.id }),
          })
        }
        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
      >
        <Plus className="size-3.5" aria-hidden />
      </button>
    </div>
  )
  return (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger asChild>{header}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTEXT_MENU}>
          <ContextMenu.Item
            className={CONTEXT_ITEM}
            onSelect={() => select({ kind: 'repo', id: repo.id })}
          >
            Settings
          </ContextMenu.Item>
          {gitHub && (
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              onSelect={() => window.open(`https://github.com/${gitHub}`)}
            >
              Open GitHub repository
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className={CONTEXT_ITEM}
            onSelect={() => useRemoveRequest.getState().ask(repo.id)}
          >
            {removeLabel(repo)}…
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
