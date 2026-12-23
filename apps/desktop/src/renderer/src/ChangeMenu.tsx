import type { Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { ChevronRight } from 'lucide-react'
import { useAddWorkspace } from './AddWorkspaceDialog.tsx'
import { useChangeCommand, useChanges } from './changes.ts'
import { useSelection } from './selection.ts'
import { CONTEXT_ITEM, CONTEXT_MENU } from './WorkspaceStatusMenu.tsx'
import { useWorkspaces } from './workspaces.ts'

/**
 * A workspace's context-menu entries for changes: open the one it is part of; or, when it is a
 * change of its own, grow it with a workspace in another repository, or join a change that
 * exists.
 */
export function ChangeMenu({ workspace }: { workspace: Workspace }) {
  const changes = useChanges().data ?? []
  const workspaces = useWorkspaces().data ?? []
  const join = useChangeCommand('changes.join')
  const select = useSelection((state) => state.select)
  const own = changes.find((change) => change.id === workspace.changeId)
  if (!own || workspace.state === 'archived') return null
  const live = (ids: string[]) =>
    workspaces.filter((w) => ids.includes(w.id) && w.state !== 'archived')
  if (live(own.workspaceIds).length > 1) {
    return (
      <ContextMenu.Item
        className={CONTEXT_ITEM}
        onSelect={() => select({ kind: 'change', id: own.id })}
      >
        Open change “{own.title}”
      </ContextMenu.Item>
    )
  }
  // A change takes one workspace in each repository.
  const joinable = changes.filter(
    (change) =>
      change.id !== own.id &&
      !live(change.workspaceIds).some((member) => member.repoId === workspace.repoId),
  )
  return (
    <>
      <ContextMenu.Item
        className={CONTEXT_ITEM}
        onSelect={() => useAddWorkspace.getState().ask(own.id)}
      >
        Start a change from this…
      </ContextMenu.Item>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className={CONTEXT_ITEM} disabled={joinable.length === 0}>
          Add to a change
          <ChevronRight className="ml-auto size-3.5" aria-hidden />
        </ContextMenu.SubTrigger>
        <ContextMenu.Portal>
          <ContextMenu.SubContent className={CONTEXT_MENU}>
            {joinable.map((change) => (
              <ContextMenu.Item
                key={change.id}
                className={CONTEXT_ITEM}
                onSelect={() =>
                  join.mutate(
                    { workspaceId: workspace.id, changeId: change.id },
                    { onSuccess: () => select({ kind: 'change', id: change.id }) },
                  )
                }
              >
                {change.title}
              </ContextMenu.Item>
            ))}
          </ContextMenu.SubContent>
        </ContextMenu.Portal>
      </ContextMenu.Sub>
      <ContextMenu.Separator className="my-1 h-px bg-border" />
    </>
  )
}
