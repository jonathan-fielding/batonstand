import type { Workspace } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import { groupSuggestions } from './group-suggestion.ts'

const w = (id: string, repoId: string, branch: string, changeId = id) =>
  ({ id, repoId, branch, changeId, state: 'ready' }) as unknown as Workspace

describe('suggesting a change', () => {
  it('finds workspaces of different repositories on one branch, each alone', () => {
    const list = [w('a', 'r1', 'feat/billing'), w('b', 'r2', 'feat/billing'), w('c', 'r3', 'other')]
    expect(
      groupSuggestions(list, []).map((s) => [s.branch, s.workspaces.map((x) => x.id)]),
    ).toEqual([['feat/billing', ['a', 'b']]])
  })

  it('leaves out main, the same repository twice, grouped ones and ones turned down', () => {
    expect(groupSuggestions([w('a', 'r1', 'main'), w('b', 'r2', 'main')], [])).toEqual([])
    expect(groupSuggestions([w('a', 'r1', 'x'), w('b', 'r1', 'x')], [])).toEqual([])
    expect(groupSuggestions([w('a', 'r1', 'x', 'c'), w('b', 'r2', 'x', 'c')], [])).toEqual([])
    expect(groupSuggestions([w('a', 'r1', 'x'), w('b', 'r2', 'x')], ['x'])).toEqual([])
  })
})
