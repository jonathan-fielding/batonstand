import type { Repo, Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FILTERS, type HomeFilters, homeRows, isFiltered } from './home-model.ts'

/** Home's list. */

const workspace = (name: string, values: Partial<Workspace> = {}): Workspace => ({
  id: name,
  repoId: 'loom',
  changeId: name,
  changePosition: 0,
  dependsOn: null,
  setupWaiting: false,
  name,
  renamed: false,
  branch: `me/${name}`,
  targetBranch: 'main',
  directoryPath: `/w/${name}`,
  checkouts: [],
  state: 'ready',
  port: null,
  error: null,
  warnings: [],
  createdAt: 0,
  archivedAt: null,
  pinned: false,
  sectionId: null,
  sortOrder: 0,
  pullRequestNumbers: [],
  status: 'backlog',
  lastActivityAt: null,
  activity: 'idle',
  unread: false,
  sessionIds: [],
  ...values,
})

const repos = [
  { id: 'loom', name: 'loom' },
  { id: 'anvil', name: 'anvil' },
] as Repo[]
const active = [
  workspace('oak', { createdAt: 1, lastActivityAt: 9 }),
  workspace('elm', { createdAt: 3, repoId: 'anvil' }),
  workspace('ash', { createdAt: 2, pullRequestNumbers: [41] }),
]
const archived = [workspace('yew', { state: 'archived', createdAt: 5 })]

const names = (filters: Partial<HomeFilters> = {}, query = '') =>
  homeRows({
    active,
    archived,
    repos,
    query,
    filters: { ...DEFAULT_FILTERS, ...filters },
  }).map((row) => row.workspace.name)

describe('Home’s list', () => {
  it('lists the active ones, the latest worked in first', () => {
    expect(names()).toEqual(['oak', 'elm', 'ash'])
  })

  it('sorts by when made, name or repository', () => {
    expect(names({ sort: 'created' })).toEqual(['elm', 'ash', 'oak'])
    expect(names({ sort: 'name' })).toEqual(['ash', 'elm', 'oak'])
    expect(names({ sort: 'repository' })).toEqual(['elm', 'oak', 'ash'])
  })

  it('filters by repository and whether archived', () => {
    expect(names({ project: 'anvil' })).toEqual(['elm'])
    expect(names({ archive: 'archived' })).toEqual(['yew'])
    expect(names({ archive: 'all', sort: 'name' })).toEqual(['ash', 'elm', 'oak', 'yew'])
    // One since removed.
    expect(names({ project: 'gone' })).toHaveLength(3)
  })

  it('searches by every word, in any field', () => {
    expect(names({}, 'loom #41')).toEqual(['ash'])
    expect(names({}, 'me/o')).toEqual(['oak'])
    expect(names({}, 'oak anvil')).toEqual([])
  })

  it('knows when something narrows it', () => {
    expect(isFiltered(DEFAULT_FILTERS, ' ')).toBe(false)
    expect(isFiltered({ ...DEFAULT_FILTERS, sort: 'name' }, '')).toBe(false)
    expect(isFiltered({ ...DEFAULT_FILTERS, archive: 'all' }, '')).toBe(true)
    expect(isFiltered(DEFAULT_FILTERS, 'oak')).toBe(true)
  })
})
