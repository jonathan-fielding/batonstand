import type { Repo } from '@batonstand/protocol'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { dispatchCommand } from './commands.ts'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { useSelection } from './selection.ts'
import { CONTEXT_ITEM, CONTEXT_MENU } from './WorkspaceStatusMenu.tsx'
import type { useCreateWorkspace } from './workspaces.ts'

/**
 * The sidebar's main action, at the top: New opens the dialog ⌘N does, and its arrow offers a
 * change across repositories, or a workspace in one repository.
 */
export function NewButton({
  repos,
  createWorkspace,
  shortcut,
}: {
  repos: Repo[]
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  shortcut: string
}) {
  const select = useSelection((state) => state.select)
  return (
    <div className="mb-0.5 flex rounded-lg border border-accent/60 text-sm">
      <button
        type="button"
        data-tour="new-change"
        onClick={() => dispatchCommand('new-workspace')}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-l-lg px-3 py-1 text-left hover:bg-accent/10"
      >
        <Plus className="size-4 shrink-0 text-accent" aria-hidden />
        <span className="flex min-w-0 flex-1 items-center justify-between gap-1">
          <span className="truncate font-medium">New</span>
          <kbd className="shrink-0 font-sans text-xs text-fg-muted">{shortcut}</kbd>
        </span>
      </button>
      <Menu.Root modal={false}>
        <Menu.Trigger
          aria-label="More ways to start"
          className="rounded-r-lg border-l border-accent/60 px-2 text-fg-muted hover:bg-accent/10 hover:text-fg data-[state=open]:bg-accent/10"
        >
          <ChevronDown className="size-4" aria-hidden />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content align="end" className={CONTEXT_MENU}>
            <Menu.Item
              className={CONTEXT_ITEM}
              onSelect={() => useNewChangeDialog.getState().show()}
            >
              Change…
            </Menu.Item>
            <Menu.Sub>
              <Menu.SubTrigger className={CONTEXT_ITEM}>
                Workspace in
                <ChevronRight className="ml-auto size-3.5" aria-hidden />
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent className={CONTEXT_MENU}>
                  {repos.map((repo) => (
                    <Menu.Item
                      key={repo.id}
                      className={CONTEXT_ITEM}
                      disabled={createWorkspace.isPending}
                      onSelect={() =>
                        createWorkspace.mutate(repo.id, {
                          onSuccess: (workspace) => select({ kind: 'workspace', id: workspace.id }),
                        })
                      }
                    >
                      {repo.name}
                    </Menu.Item>
                  ))}
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </div>
  )
}

/** The + beside the workspace list's heading: the same two ways to start as New's arrow. */
export function NewMenu({
  repos,
  createWorkspace,
}: {
  repos: Repo[]
  createWorkspace: ReturnType<typeof useCreateWorkspace>
}) {
  const select = useSelection((state) => state.select)
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        aria-label="New"
        title="New change or workspace"
        className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg data-[state=open]:bg-fg/10"
      >
        <Plus className="size-4" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" className={CONTEXT_MENU}>
          <Menu.Item className={CONTEXT_ITEM} onSelect={() => useNewChangeDialog.getState().show()}>
            New change…
          </Menu.Item>
          <Menu.Sub>
            <Menu.SubTrigger className={CONTEXT_ITEM}>
              New workspace in
              <ChevronRight className="ml-auto size-3.5" aria-hidden />
            </Menu.SubTrigger>
            <Menu.Portal>
              <Menu.SubContent className={CONTEXT_MENU}>
                {repos.map((repo) => (
                  <Menu.Item
                    key={repo.id}
                    className={CONTEXT_ITEM}
                    disabled={createWorkspace.isPending}
                    onSelect={() =>
                      createWorkspace.mutate(repo.id, {
                        onSuccess: (workspace) => select({ kind: 'workspace', id: workspace.id }),
                      })
                    }
                  >
                    {repo.name}
                  </Menu.Item>
                ))}
              </Menu.SubContent>
            </Menu.Portal>
          </Menu.Sub>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
