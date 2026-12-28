import type { Repo } from '@batonstand/protocol'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, ListFilter } from 'lucide-react'
import { type GroupBy, type ShowWorkspaces, useSidebarView } from '../sidebar-data.ts'
import { CONTEXT_ITEM, CONTEXT_MENU } from '../WorkspaceStatusMenu.tsx'

export function ViewMenu({ repos, groupBy = true }: { repos: Repo[]; groupBy?: boolean }) {
  const view = useSidebarView()
  const radio = (value: string, label: string) => (
    <Menu.RadioItem key={value} value={value} className={`${CONTEXT_ITEM} pl-6`}>
      <Menu.ItemIndicator className="absolute left-2">
        <Check className="size-3.5" aria-hidden />
      </Menu.ItemIndicator>
      {label}
    </Menu.RadioItem>
  )
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        aria-label="View options"
        className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <ListFilter className="size-4" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" className={CONTEXT_MENU}>
          {groupBy && (
            <>
              <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Group by</Menu.Label>
              <Menu.RadioGroup
                value={view.groupBy}
                onValueChange={(groupBy) => view.set({ groupBy: groupBy as GroupBy })}
              >
                {radio('project', 'Repository')}
                {radio('status', 'Status')}
                {radio('change', 'Change')}
                {radio('none', 'Ungrouped')}
              </Menu.RadioGroup>
              <Menu.Separator className="my-1 h-px bg-border" />
            </>
          )}
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Sort by</Menu.Label>
          <Menu.RadioGroup
            value={view.sortBy}
            onValueChange={(sortBy) => view.set({ sortBy: sortBy as 'updated' | 'created' })}
          >
            {radio('updated', 'Updated')}
            {radio('created', 'Created')}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Show</Menu.Label>
          <Menu.RadioGroup
            value={view.show}
            onValueChange={(show) => view.set({ show: show as ShowWorkspaces })}
          >
            {radio('active', 'Active')}
            {radio('archived', 'Archived')}
            {radio('all', 'All')}
          </Menu.RadioGroup>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Filter by repository</Menu.Label>
          <Menu.RadioGroup
            value={view.project ?? 'all'}
            onValueChange={(project) => view.set({ project: project === 'all' ? null : project })}
          >
            {radio('all', 'All repositories')}
            {repos.map((repo) => radio(repo.id, repo.name))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
