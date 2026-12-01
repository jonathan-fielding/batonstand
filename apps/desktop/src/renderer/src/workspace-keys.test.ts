import { describe, expect, it } from 'vitest'
import { workspaceFor } from './workspace-keys.ts'

/** Switching workspaces by key. */
describe('switching workspaces', () => {
  const listed = ['a', 'b', 'c']

  it('counts from the top for ⌘1–9', () => {
    expect(workspaceFor('workspace-1', listed, 'c')).toBe('a')
    expect(workspaceFor('workspace-3', listed, undefined)).toBe('c')
    expect(workspaceFor('workspace-4', listed, 'a')).toBeUndefined()
  })

  it('steps round the list, or into it from elsewhere', () => {
    expect(workspaceFor('next-workspace', listed, 'c')).toBe('a')
    expect(workspaceFor('previous-workspace', listed, 'a')).toBe('c')
    expect(workspaceFor('next-workspace', listed, 'a')).toBe('b')
    expect(workspaceFor('next-workspace', listed, 'settings')).toBe('a')
    expect(workspaceFor('previous-workspace', listed, undefined)).toBe('c')
    expect(workspaceFor('next-workspace', [], 'a')).toBeUndefined()
  })
})
