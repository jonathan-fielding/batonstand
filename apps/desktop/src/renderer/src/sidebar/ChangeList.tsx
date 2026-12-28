import type { Change, Workspace } from '@batonstand/protocol'
import { Archive, Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { useAddWorkspace } from '../AddWorkspaceDialog.tsx'
import { useArchiveChange } from '../ArchiveChangeDialog.tsx'
import { CHANGE_DEFINITION } from '../ChangeIntro.tsx'
import { readyCount } from '../change-state.ts'
import { useSelection } from '../selection.ts'
import { setupLabel } from '../setup-label.ts'

import { GroupToggle } from './shared.tsx'

/** A list of workspace rows. */
export function RowList({
  label,
  children,
  nested = false,
}: {
  label: string
  children: ReactNode
  /** Under a header that opens and closes: indented, with a line down its side. */
  nested?: boolean
}) {
  return (
    <ul aria-label={label} className={nested ? 'ml-4 border-l border-border pl-1' : 'min-h-2'}>
      {children}
    </ul>
  )
}

/** The workspaces under the change each is part of; one on its own is just a workspace. */
export function ChangeList({
  workspaces,
  changes,
  collapsed,
  toggle,
  row,
}: {
  workspaces: Workspace[]
  changes: Change[]
  collapsed: Record<string, boolean>
  toggle: (key: string) => void
  row: (workspace: Workspace) => ReactNode
}) {
  const selectedId = useSelection((state) => state.selection?.id)
  // `workspaces` comes in the chosen sort: a change sits where its first workspace does.
  const first = (changeId: string) => workspaces.findIndex((w) => w.changeId === changeId)
  const groups = changes
    .map((change) => ({
      change,
      members: workspaces.filter((w) => w.changeId === change.id),
    }))
    .filter((g) => g.members.length > 0)
    .sort((a, b) => first(a.change.id) - first(b.change.id))
  const grouped = new Set(groups.map((g) => g.change.id))
  const loose = workspaces.filter((w) => !grouped.has(w.changeId))
  if (groups.length === 0 && loose.length === 0) {
    return <p className="px-3 pt-2 text-sm text-fg-muted">No workspaces yet. Start one with New.</p>
  }
  return (
    <div className="flex flex-col gap-3 pt-3">
      {groups.length > 0 && (
        <ul aria-label="Changes" className="flex flex-col gap-1">
          {groups.map(({ change, members }) => {
            // A workspace on its own stands for itself: its header opens it.
            const alone = members.length === 1
            const open = !collapsed[change.id]
            const here = selectedId === change.id
            return (
              <li key={change.id} data-change={change.id} data-collapsed={open ? undefined : ''}>
                <div
                  className={`group relative flex items-center rounded-lg ${here ? 'bg-accent/15' : 'hover:bg-fg/5'}`}
                >
                  <GroupToggle
                    open={open}
                    what={`the workspaces of ${change.title}`}
                    onToggle={() => toggle(change.id)}
                  />
                  <button
                    type="button"
                    data-open-change
                    aria-current={here || undefined}
                    onClick={() =>
                      useSelection.getState().select({ kind: 'change', id: change.id })
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-3 text-left text-sm"
                  >
                    <span className="shrink-0 text-accent" title={CHANGE_DEFINITION} aria-hidden>
                      ◆
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate ${members.some((w) => w.unread) ? 'font-semibold' : 'font-medium'}`}
                    >
                      {change.title}
                    </span>
                    {!alone && (
                      <span className="shrink-0 text-xs text-fg-muted group-hover:invisible">
                        {setupLabel(members) ?? `${readyCount(members)}/${members.length}`}
                      </span>
                    )}
                  </button>
                  {!alone && (
                    <>
                      <button
                        type="button"
                        aria-label={`Add a workspace to ${change.title}`}
                        title="Add a workspace"
                        onClick={() => useAddWorkspace.getState().ask(change.id)}
                        className="absolute top-1/2 right-8 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
                      >
                        <Plus className="size-3.5" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={`Archive ${change.title}`}
                        title="Archive change"
                        onClick={() => useArchiveChange.getState().ask(change.id)}
                        className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
                      >
                        <Archive className="size-3.5" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
                {open && (
                  <ul
                    aria-label={`Workspaces in ${change.title}`}
                    className="ml-4 border-l border-border pl-1"
                  >
                    {members.map(row)}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {loose.length > 0 && <ul aria-label="Workspaces">{loose.map(row)}</ul>}
    </div>
  )
}
