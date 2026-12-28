import type { Repo, Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Archive, TriangleAlert } from 'lucide-react'
import { useRef, useState } from 'react'
import { useArchiveRequests } from '../archive-requests.ts'
import { CHANGE_DEFINITION } from '../ChangeIntro.tsx'
import { ChangeMenu } from '../ChangeMenu.tsx'
import { useComposerState } from '../composer-state.ts'
import { useSelection } from '../selection.ts'
import { useShortcuts } from '../shortcuts.ts'
import { rowStatus, timeAgo } from '../sidebar-model.ts'
import { CONTEXT_ITEM, CONTEXT_MENU, WorkspaceStatusMenu } from '../WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon } from '../workspace-bits.tsx'
import { useRenameWorkspace } from '../workspaces.ts'

import { NAV_ITEM, NameInput, openMenuByKey, SELECTED } from './shared.tsx'

export function WorkspaceRow({
  workspace,
  repo,
  partOf,
  now,
}: {
  workspace: Workspace
  /** Shown when the grouping doesn't already name the repository. */
  repo?: Repo
  /** The change it shares with other workspaces, where the grouping doesn't name it. */
  partOf?: string
  now: number
}) {
  const shortcut = useShortcuts()
  const status = rowStatus(workspace)
  const selected = useSelection((state) => state.selection?.id === workspace.id)
  const select = useSelection((state) => state.select)
  const hasDraft = useComposerState((state) =>
    [`workspace:${workspace.id}`, ...workspace.sessionIds].some((key) => state.drafts[key]),
  )
  const details = [workspace.branch, workspace.error, ...workspace.warnings].filter(Boolean)
  const busy = workspace.state === 'initializing' || workspace.state === 'setting_up'
  const archived = workspace.state === 'archived'
  const requests = useArchiveRequests.getState()
  const rename = useRenameWorkspace()
  const [renaming, setRenaming] = useState(false)
  /** Rename was chosen: the field opens once the menu has closed, so as to keep the focus. */
  const renameNext = useRef(false)
  const rowButton = useRef<HTMLButtonElement>(null)
  const renamed = (text: string | null) => {
    setRenaming(false)
    if (text && text !== workspace.name) rename.mutate({ id: workspace.id, name: text })
    // Back to the row, unless the focus has gone somewhere else.
    setTimeout(() => {
      if (document.activeElement === document.body) rowButton.current?.focus()
    })
  }

  if (renaming) {
    return (
      <li data-state={workspace.state} data-workspace={workspace.name}>
        <NameInput
          label="Workspace name"
          initial={workspace.name}
          placeholder="Workspace name"
          maxLength={100}
          className="w-full"
          onDone={renamed}
        />
      </li>
    )
  }

  return (
    <li
      data-state={workspace.state}
      data-workspace={workspace.name}
      data-status={status}
      className="group/row relative"
    >
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            ref={rowButton}
            type="button"
            data-row
            data-id={workspace.id}
            title={details.join('\n')}
            aria-current={selected || undefined}
            aria-keyshortcuts="Shift+F10"
            onKeyDown={openMenuByKey}
            onClick={() => select({ kind: 'workspace', id: workspace.id })}
            className={`${NAV_ITEM} ${selected ? SELECTED : 'hover:bg-fg/5'} ${busy || archived ? 'opacity-50' : ''}`}
          >
            {repo && <RepoIcon repo={repo} />}
            <span className="flex size-4 shrink-0 items-center justify-center">
              <StatusIcon status={status} />
            </span>
            <span
              className={`min-w-0 flex-1 truncate ${workspace.unread ? 'font-semibold text-fg' : ''}`}
            >
              {workspace.name}
            </span>
            {partOf && (
              <span
                role="img"
                aria-label={`Part of the change ${partOf}`}
                title={`Part of “${partOf}”. ${CHANGE_DEFINITION}`}
                className="shrink-0 text-xs text-accent"
              >
                ◆
              </span>
            )}
            {workspace.state === 'ready' && workspace.warnings.length > 0 && (
              <span className="shrink-0 text-warning group-hover/row:invisible">
                <TriangleAlert className="size-3.5" role="img" aria-label="Warnings" />
              </span>
            )}
            {hasDraft && (
              <span className="rounded bg-fg/10 px-1 text-[10px] text-fg-muted group-hover/row:invisible">
                Draft
              </span>
            )}
            {workspace.lastActivityAt !== null && (
              <span
                className={`shrink-0 text-xs text-fg-muted ${archived ? '' : 'group-hover/row:invisible'}`}
                data-testid="time-ago"
              >
                {timeAgo(workspace.lastActivityAt, now)}
              </span>
            )}
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className={CONTEXT_MENU}
            onCloseAutoFocus={(event) => {
              if (!renameNext.current) return
              renameNext.current = false
              event.preventDefault()
              setRenaming(true)
            }}
          >
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              onSelect={() => {
                renameNext.current = true
              }}
            >
              Rename
            </ContextMenu.Item>
            {workspace.renamed && (
              <ContextMenu.Item
                className={CONTEXT_ITEM}
                onSelect={() => rename.mutate({ id: workspace.id, name: null })}
              >
                Reset name
              </ContextMenu.Item>
            )}
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={workspace.state === 'initializing'}
              onSelect={() =>
                archived ? requests.restore(workspace.id) : requests.archive(workspace.id)
              }
            >
              {archived ? 'Unarchive' : 'Archive'}
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-border" />
            <ChangeMenu workspace={workspace} />
            <WorkspaceStatusMenu workspace={workspace} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {!archived && workspace.state !== 'initializing' && (
        <button
          type="button"
          aria-label={`Archive ${workspace.name}`}
          title={`Archive workspace (${shortcut('archive-workspace')})`}
          onClick={() => requests.archive(workspace.id)}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover/row:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
        >
          <Archive className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  )
}
