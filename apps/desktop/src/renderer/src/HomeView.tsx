import type { Repo, Workspace } from '@batonstand/protocol'
import { ChangeCounts } from '@batonstand/ui/diff'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, LoaderCircle, Plus, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { useArchiveRequests } from './archive-requests.ts'
import { Highlight } from './Highlight.tsx'
import {
  DEFAULT_FILTERS,
  HOME_ARCHIVE,
  HOME_SORTS,
  type HomeArchive,
  type HomeRow,
  type HomeSort,
  homeRows,
  isFiltered,
} from './home-model.ts'
import { HOME_FIELDS, type HomeField, useHomeView } from './home-view.ts'
import { useLineChanges } from './line-changes.ts'
import { useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { useSelection } from './selection.ts'
import { rowStatus, timeAgo } from './sidebar-model.ts'
import { BUTTON, PAGE_TITLE } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU } from './WorkspaceStatusMenu.tsx'
import { RepoIcon, StatusIcon, useNow } from './workspace-bits.tsx'

const ARCHIVE_LABELS: Record<HomeArchive, string> = {
  active: 'Active',
  all: 'All',
  archived: 'Archived',
}
const SORT_LABELS: Record<HomeSort, string> = {
  lastActive: 'Last active',
  created: 'Created',
  name: 'Name',
  repository: 'Repository',
}

const CONTROL = 'rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm'

/** One workspace: its name and branch, then the fields chosen, as columns. */
function Row({ row, now, typed }: { row: HomeRow; now: number; typed: boolean }) {
  const { workspace, repo, fields, ranges } = row
  /** Matches are picked out only while something's searched for; otherwise it's all plain. */
  const marks = (key: keyof typeof ranges) => (typed ? ranges[key] : undefined)
  const shown = useHomeView((state) => state.fields)
  const select = useSelection((state) => state.select)
  const changes = useLineChanges(workspace, shown.lineChanges)
  const archived = workspace.state === 'archived'
  /** Fields shown only when the search found something in them. */
  const found = (['directory', 'pullRequests'] as const).filter((key) => ranges[key].length > 0)
  return (
    <li
      data-home-row={workspace.name}
      data-id={workspace.id}
      className="flex items-center gap-2 border-b border-border last:border-b-0"
    >
      <button
        type="button"
        onClick={() => select({ kind: 'workspace', id: workspace.id })}
        className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-fg/5 ${archived ? 'opacity-60' : ''}`}
      >
        {shown.repositoryIcon && repo && <RepoIcon repo={repo} />}
        <span className="flex size-4 shrink-0 items-center justify-center">
          <StatusIcon status={rowStatus(workspace)} />
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className={`shrink-0 ${workspace.unread ? 'font-semibold' : ''}`}>
            <Highlight text={fields.name} ranges={marks('name')} />
          </span>
          {fields.branch !== fields.name && (
            <span data-field="branch" className="truncate text-xs text-fg-muted">
              <Highlight text={fields.branch} ranges={marks('branch')} />
            </span>
          )}
          {found.map((key) => (
            <span key={key} data-field={key} className="truncate text-xs text-fg-muted">
              <Highlight text={fields[key]} ranges={marks(key)} />
            </span>
          ))}
        </span>
        {shown.repository && (
          <span data-field="repository" className="w-32 truncate text-xs text-fg-muted">
            <Highlight text={fields.repository} ranges={marks('repository')} />
          </span>
        )}
        {shown.lineChanges && (
          <span data-field="lineChanges" className="flex w-24 justify-end text-xs">
            {/* An archived one has no checkout to count in. */}
            {!archived && changes && (changes.added > 0 || changes.removed > 0) && (
              <ChangeCounts added={changes.added} removed={changes.removed} />
            )}
          </span>
        )}
        {shown.lastActive && (
          <span data-field="lastActive" className="w-16 text-right text-xs text-fg-muted">
            {workspace.lastActivityAt !== null && timeAgo(workspace.lastActivityAt, now)}
          </span>
        )}
      </button>
      {archived && (
        <button
          type="button"
          aria-label={`Unarchive ${workspace.name}`}
          onClick={() => useArchiveRequests.getState().restore(workspace.id)}
          className={`shrink-0 ${BUTTON}`}
        >
          Unarchive workspace
        </button>
      )}
    </li>
  )
}

/** Which fields the rows show. */
function DisplayMenu() {
  const { fields, set } = useHomeView()
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className={`flex items-center gap-1.5 ${CONTROL} hover:bg-fg/5`}>
        <SlidersHorizontal className="size-3.5" aria-hidden />
        Display
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="end" sideOffset={4} className={CONTEXT_MENU}>
          {(Object.keys(HOME_FIELDS) as HomeField[]).map((field) => (
            <Menu.CheckboxItem
              key={field}
              checked={fields[field]}
              onCheckedChange={(on) => set({ fields: { ...fields, [field]: on === true } })}
              // Several can be chosen without opening it again.
              onSelect={(event) => event.preventDefault()}
              className={CONTEXT_ITEM}
            >
              {HOME_FIELDS[field]}
              <Menu.ItemIndicator className="ml-auto">
                <Check className="size-3.5" aria-hidden />
              </Menu.ItemIndicator>
            </Menu.CheckboxItem>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}

/** Home: every workspace in one list, to find and open. */
export function HomeView({
  workspaces,
  archived,
  repos,
}: {
  /** Undefined while loading. */
  workspaces: Workspace[] | undefined
  archived: Workspace[] | undefined
  repos: Repo[]
}) {
  const view = useHomeView()
  const [query, setQuery] = useState('')
  const now = useNow()
  const openDialog = useNewWorkspaceDialog((state) => state.openIn)
  const loading = !workspaces || (view.archive !== 'active' && !archived)
  const rows = homeRows({
    active: workspaces ?? [],
    archived: archived ?? [],
    repos,
    query,
    filters: view,
  })
  const filtered = isFiltered(view, query)
  const project = repos.some((r) => r.id === view.project) ? view.project : null
  return (
    <section aria-label="Home" className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-6 pb-3">
        <h1 className={`mr-2 ${PAGE_TITLE}`}>Home</h1>
        <input
          type="search"
          aria-label="Search workspaces"
          placeholder="Search workspaces..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          spellCheck={false}
          className={`min-w-32 flex-1 select-text ${CONTROL}`}
        />
        <select
          aria-label="Filter by repository"
          value={project ?? ''}
          onChange={(event) => view.set({ project: event.target.value || null })}
          className={`max-w-40 ${CONTROL}`}
        >
          <option value="">All repositories</option>
          {repos.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Show"
          value={view.archive}
          onChange={(event) => view.set({ archive: event.target.value as HomeArchive })}
          className={CONTROL}
        >
          {HOME_ARCHIVE.map((value) => (
            <option key={value} value={value}>
              {ARCHIVE_LABELS[value]}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort by"
          value={view.sort}
          onChange={(event) => view.set({ sort: event.target.value as HomeSort })}
          className={CONTROL}
        >
          {HOME_SORTS.map((value) => (
            <option key={value} value={value}>
              {SORT_LABELS[value]}
            </option>
          ))}
        </select>
        <DisplayMenu />
        <button
          type="button"
          onClick={() => openDialog(project ?? undefined)}
          className={`flex items-center gap-1 ${BUTTON}`}
        >
          <Plus className="size-3.5" aria-hidden />
          Create
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {loading ? (
          <p role="status" className="flex justify-center gap-2 p-8 text-sm text-fg-muted">
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
            Loading workspaces
          </p>
        ) : rows.length > 0 ? (
          <ul aria-label="Workspaces">
            {rows.map((row) => (
              <Row key={row.workspace.id} row={row} now={now} typed={query.trim() !== ''} />
            ))}
          </ul>
        ) : (
          <div className="grid justify-items-center gap-3 p-8 text-sm text-fg-muted">
            <p>No matching workspaces</p>
            {filtered ? (
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  setQuery('')
                  view.set({ project: DEFAULT_FILTERS.project, archive: DEFAULT_FILTERS.archive })
                }}
              >
                Clear filters
              </button>
            ) : (
              <button type="button" className={BUTTON} onClick={() => openDialog(undefined)}>
                Create a workspace
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
