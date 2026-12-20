import { describe, expect, it } from 'vitest'
import { touchesSidebar } from './sidebar-updates.ts'

describe('touchesSidebar', () => {
  it('ignores writes that are not sidebar writes', () => {
    expect(touchesSidebar('appendSessionEvents', { sessionId: 's' })).toBe(false)
  })

  it('hears about a status change', () => {
    expect(touchesSidebar('updateSession', { id: 's', status: 'running' })).toBe(true)
    expect(touchesSidebar('updateWorkspace', { id: 'w', lastActivityAt: 1 })).toBe(true)
  })

  it('ignores writes that only set fields the sidebar does not show', () => {
    expect(touchesSidebar('updateSession', { id: 's', harnessSessionId: 'h' })).toBe(false)
    expect(touchesSidebar('updateWorkspace', { id: 'w', trackedFileCount: 3 })).toBe(false)
  })

  it('hears about a write that sets both kinds', () => {
    expect(
      touchesSidebar('updateSession', { id: 's', harnessSessionId: 'h', status: 'idle' }),
    ).toBe(true)
  })

  it('always hears about other sidebar writes', () => {
    expect(touchesSidebar('createSession', { workspaceId: 'w' })).toBe(true)
  })
})
