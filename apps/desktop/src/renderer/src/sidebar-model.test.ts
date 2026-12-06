import type { Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { sortOrderFor } from './sidebar-data.ts'
import {
  groupRepos,
  moveNav,
  nextAttention,
  orderNav,
  rowStatus,
  splitIcon,
  timeAgo,
} from './sidebar-model.ts'

const workspace = (values: Partial<Workspace>): Workspace => ({
  id: 'w',
  repoId: 'r',
  name: 'oak',
  renamed: false,
  branch: 'oak',
  targetBranch: 'main',
  directoryPath: '/w',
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

describe('sidebar rows', () => {
  it('shows setup before chat status, and unread only when idle', () => {
    expect(rowStatus(workspace({ state: 'setting_up', activity: 'working' }))).toBe('setting-up')
    expect(rowStatus(workspace({ state: 'failed' }))).toBe('failed')
    expect(rowStatus(workspace({ activity: 'working', unread: true }))).toBe('working')
    expect(rowStatus(workspace({ activity: 'waiting' }))).toBe('waiting')
    expect(rowStatus(workspace({ activity: 'error' }))).toBe('error')
    expect(rowStatus(workspace({ unread: true }))).toBe('unread')
    expect(rowStatus(workspace({}))).toBe('idle')
  })

  it('says how long ago', () => {
    const now = 10 * 86_400_000
    expect(timeAgo(now - 30_000, now)).toBe('just now')
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5m')
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3h')
    expect(timeAgo(now - 2 * 86_400_000, now)).toBe('2d')
  })

  it('takes a leading emoji as a section icon', () => {
    expect(splitIcon('🐛 Bugs')).toEqual({ icon: '🐛', name: 'Bugs' })
    expect(splitIcon('👩‍💻Work')).toEqual({ icon: '👩‍💻', name: 'Work' })
    expect(splitIcon('Plain name')).toEqual({ name: 'Plain name' })
    expect(splitIcon('🐛')).toEqual({ name: '🐛' })
  })

  it('places a dropped workspace before another, or last', () => {
    const group = [
      workspace({ id: 'a', sortOrder: 1 }),
      workspace({ id: 'b', sortOrder: 2 }),
      workspace({ id: 'c', sortOrder: 3 }),
    ]
    expect(sortOrderFor(group, 'x', 'a')).toBe(0)
    expect(sortOrderFor(group, 'x', 'b')).toBe(1.5)
    expect(sortOrderFor(group, 'x', undefined)).toBe(4)
    // Moving within the group ignores its own old place.
    expect(sortOrderFor(group, 'a', 'c')).toBe(2.5)
    expect(sortOrderFor([], 'x', undefined)).toBe(1)
  })
})

describe('groupRepos', () => {
  const repo = (id: string, groupId: string | null, groupSortOrder = 0) => ({
    id,
    groupId,
    groupSortOrder,
  })

  it('puts each repository in its group, in order, and the rest ungrouped', () => {
    const tree = groupRepos(
      [repo('a', 'g1', 2), repo('b', null), repo('c', 'g1', 1), repo('d', 'gone'), repo('e', null)],
      [{ id: 'g1' }, { id: 'g2' }],
    )
    expect(tree.groups.map((g) => [g.group.id, g.repos.map((r) => r.id)])).toEqual([
      ['g1', ['c', 'a']],
      ['g2', []],
    ])
    // Ties keep the order given; a missing group counts as none.
    expect(tree.ungrouped.map((r) => r.id)).toEqual(['b', 'd', 'e'])
  })
})

describe('nextAttention', () => {
  it('goes to chats waiting for an answer first, then unread ones, oldest first', () => {
    const list = [
      workspace({ id: 'idle' }),
      workspace({ id: 'newer', unread: true, lastActivityAt: 20 }),
      workspace({ id: 'older', unread: true, lastActivityAt: 10 }),
      workspace({ id: 'asking', activity: 'waiting', lastActivityAt: 30 }),
      workspace({ id: 'working', activity: 'working' }),
    ]
    expect(nextAttention(list, undefined)?.id).toBe('asking')
    expect(nextAttention(list, 'asking')?.id).toBe('older')
    expect(nextAttention(list.slice(0, 1), undefined)).toBeUndefined()
    expect(nextAttention([list[3] as (typeof list)[number]], 'asking')).toBeUndefined()
  })
})

describe('the order under Home', () => {
  const items = ['dashboard', 'artifacts', 'usage'].map((id) => ({ id }))
  const ids = (saved: string[]) => orderNav(items, saved).map((item) => item.id)

  it('follows the saved order, with new items after it', () => {
    expect(ids([])).toEqual(['dashboard', 'artifacts', 'usage'])
    expect(ids(['usage', 'gone', 'dashboard'])).toEqual(['usage', 'dashboard', 'artifacts'])
  })

  it('moves an item before or after another, keeping hidden ones in place', () => {
    const shown = ['dashboard', 'artifacts', 'usage']
    expect(moveNav([], shown, 'usage', 'dashboard', false)).toEqual([
      'usage',
      'dashboard',
      'artifacts',
    ])
    expect(moveNav(['dashboard', 'gone'], shown, 'dashboard', 'usage', true)).toEqual([
      'gone',
      'artifacts',
      'usage',
      'dashboard',
    ])
    expect(moveNav([], shown, 'usage', 'usage', true)).toEqual(shown)
  })
})
