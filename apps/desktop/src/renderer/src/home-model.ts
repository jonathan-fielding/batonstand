import type { Repo, Workspace } from '@batonstand/protocol'
import type { Range } from './Highlight.tsx'
import {
  byLastActive,
  matchWorkspace,
  type WorkspaceFields,
  workspaceFields,
} from './palette-model.ts'

/** Which workspaces Home lists, and in what order. */

export const HOME_ARCHIVE = ['active', 'all', 'archived'] as const
export type HomeArchive = (typeof HOME_ARCHIVE)[number]
export const HOME_SORTS = ['lastActive', 'created', 'name', 'repository'] as const
export type HomeSort = (typeof HOME_SORTS)[number]

export interface HomeFilters {
  /** A repository id, or null for all. */
  project: string | null
  archive: HomeArchive
  sort: HomeSort
}

export const DEFAULT_FILTERS: HomeFilters = { project: null, archive: 'active', sort: 'lastActive' }

export interface HomeRow {
  workspace: Workspace
  repo: Repo | undefined
  fields: WorkspaceFields
  /** Where the words searched for are, per field. */
  ranges: Record<keyof WorkspaceFields, Range[]>
}

/** Whether anything but the order narrows the list. */
export const isFiltered = ({ project, archive }: HomeFilters, query: string) =>
  project !== null || archive !== 'active' || query.trim() !== ''

export function homeRows({
  active,
  archived,
  repos,
  query,
  filters,
}: {
  active: readonly Workspace[]
  archived: readonly Workspace[]
  repos: readonly Repo[]
  query: string
  filters: HomeFilters
}): HomeRow[] {
  const { archive, sort } = filters
  // A repository since removed filters nothing.
  const project = repos.some((r) => r.id === filters.project) ? filters.project : null
  const listed =
    archive === 'active' ? active : archive === 'archived' ? archived : [...active, ...archived]
  const rows = listed
    .filter((workspace) => !project || workspace.repoId === project)
    .flatMap((workspace): HomeRow[] => {
      const repo = repos.find((r) => r.id === workspace.repoId)
      const fields = workspaceFields(workspace, repo?.name ?? '')
      const ranges = matchWorkspace(fields, query)
      return ranges ? [{ workspace, repo, fields, ranges }] : []
    })
  const compare: Record<HomeSort, (a: HomeRow, b: HomeRow) => number> = {
    lastActive: (a, b) => byLastActive(a.workspace, b.workspace),
    created: (a, b) => b.workspace.createdAt - a.workspace.createdAt,
    name: (a, b) => a.fields.name.localeCompare(b.fields.name),
    repository: (a, b) =>
      a.fields.repository.localeCompare(b.fields.repository) ||
      byLastActive(a.workspace, b.workspace),
  }
  return rows.sort(compare[sort])
}
