import type { Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { rangesOf } from './Highlight.tsx'
import {
  byLastActive,
  cycle,
  matchWorkspace,
  type PaletteSection,
  rankSections,
  workspaceFields,
} from './palette-model.ts'

/** What the command palette lists. */

const section = (
  id: string,
  keywords: string,
  items: [label: string, keywords?: string][],
): PaletteSection => ({
  id,
  title: id,
  keywords,
  items: items.map(([label, extra]) => ({ id: label, label, keywords: extra })),
})

const sections = [
  section('workspace', 'diff changes archive', [
    ['Show diff', 'diff git changes'],
    ['Archive workspace', 'remove close'],
  ]),
  section('actions', 'toggle sidebar', [
    ['Toggle left sidebar', 'hide show panel'],
    ['New workspace', 'create worktree'],
  ]),
  section('navigation', 'go archive settings', [['View archived workspaces', 'history']]),
  section('chats', 'chat', []),
]

const shown = (query: string) =>
  rankSections(sections, query).map((s) => [s.id, s.items.map((i) => i.label)])

describe('the palette’s sections', () => {
  it('keep their order with nothing typed, leaving out empty ones', () => {
    expect(rankSections(sections, '  ').map((s) => s.id)).toEqual([
      'workspace',
      'actions',
      'navigation',
    ])
  })

  it('keep only what matches, by label or keywords', () => {
    expect(shown('worktree')).toEqual([['actions', ['New workspace']]])
    expect(shown('git')).toEqual([['workspace', ['Show diff']]])
    expect(shown('qqqq')).toEqual([])
  })

  it('come first when the query hits their keywords', () => {
    // Both have a match; "sidebar" is one of the second's words.
    expect(shown('sidebar')[0]?.[0]).toBe('actions')
    expect(shown('arch').map(([id]) => id)).toEqual(['workspace', 'navigation'])
  })

  it('sort their items by how well they match', () => {
    const [first] = rankSections(
      [section('one', '', [['Show all new things'], ['New workspace']])],
      'new',
    )
    expect(first?.items.map((i) => i.label)).toEqual(['New workspace', 'Show all new things'])
  })
})

describe('searching workspaces', () => {
  const workspace = {
    name: 'oak',
    branch: 'jo/fix-login',
    directoryPath: '/work/acme/oak-tree',
    pullRequestNumbers: [12, 40],
  } as Workspace
  const fields = workspaceFields(workspace, 'widgets')

  it('needs every word somewhere in the fields, in any case', () => {
    expect(fields).toMatchObject({ directory: 'oak-tree', pullRequests: '#12 #40' })
    expect(matchWorkspace(fields, 'LOGIN widgets #40')).toBeDefined()
    expect(matchWorkspace(fields, 'login gadgets')).toBeUndefined()
    // Words, not scattered letters.
    expect(matchWorkspace(fields, 'wdgts')).toBeUndefined()
    expect(matchWorkspace(fields, '')).toBeDefined()
  })

  it('says where each word is, in every field', () => {
    expect(matchWorkspace(fields, 'oak i')).toEqual({
      name: [[0, 3]],
      branch: [
        [4, 5],
        [10, 11],
      ],
      directory: [[0, 3]],
      repository: [[1, 2]],
      pullRequests: [],
    })
    // Overlapping words are one stretch.
    expect(matchWorkspace(fields, 'logi gin')?.branch).toEqual([[7, 12]])
  })

  it('lists the latest worked in first', () => {
    const list = [
      { createdAt: 1, lastActivityAt: null },
      { createdAt: 0, lastActivityAt: 5 },
      { createdAt: 3, lastActivityAt: null },
    ] as Workspace[]
    expect(list.sort(byLastActive).map((w) => w.createdAt)).toEqual([0, 3, 1])
  })
})

describe('small helpers', () => {
  it('joins neighbouring characters into ranges', () => {
    expect(rangesOf([0, 1, 2, 5, 7, 8])).toEqual([
      [0, 3],
      [5, 6],
      [7, 9],
    ])
  })

  it('cycles tabs round the ends', () => {
    expect(cycle(['a', 'b', 'c'], 'c', 1)).toBe('a')
    expect(cycle(['a', 'b', 'c'], 'a', -1)).toBe('c')
  })
})
