import {
  WORKSPACE_STATUS_LABELS,
  WORKSPACE_STATUSES,
  type Workspace,
  WorkspaceStatus,
} from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Check, ChevronRight } from 'lucide-react'
import { useSetStatus } from './workspaces.ts'

export const CONTEXT_MENU =
  'z-50 min-w-44 rounded-md border border-border bg-bg-elevated p-1 text-sm text-fg shadow-lg'
export const CONTEXT_ITEM =
  'relative flex cursor-default items-center gap-2 rounded px-2 py-1 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-fg/10'

/** A workspace's context menu entry for where its work stands. */
export function WorkspaceStatusMenu({ workspace }: { workspace: Workspace }) {
  const setStatus = useSetStatus()
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={CONTEXT_ITEM}>
        Status
        <ChevronRight className="ml-auto size-3.5" aria-hidden />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent className={CONTEXT_MENU}>
          <ContextMenu.RadioGroup
            value={workspace.status}
            onValueChange={(value) =>
              setStatus.mutate({ id: workspace.id, status: WorkspaceStatus.parse(value) })
            }
          >
            {WORKSPACE_STATUSES.map((status) => (
              <ContextMenu.RadioItem key={status} value={status} className={CONTEXT_ITEM}>
                {WORKSPACE_STATUS_LABELS[status]}
                <ContextMenu.ItemIndicator className="ml-auto">
                  <Check className="size-3.5" aria-hidden />
                </ContextMenu.ItemIndicator>
              </ContextMenu.RadioItem>
            ))}
          </ContextMenu.RadioGroup>
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          {/* Back to following its pull requests and chats. */}
          <ContextMenu.Item
            className={CONTEXT_ITEM}
            onSelect={() => setStatus.mutate({ id: workspace.id, status: null })}
          >
            Automatic
          </ContextMenu.Item>
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  )
}
