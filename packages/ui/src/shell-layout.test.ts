import { beforeEach, describe, expect, it } from 'vitest'
import { SIDEBAR, sidebarMaxWidth, useShellLayout } from './shell-layout.ts'

const initial = useShellLayout.getState()

describe('sidebarMaxWidth', () => {
  it('is 480 px in a wide window', () => expect(sidebarMaxWidth(2000)).toBe(480))
  it('is 40 % of a narrower window', () => expect(sidebarMaxWidth(1000)).toBe(400))
  it('never goes under the minimum width', () =>
    expect(sidebarMaxWidth(300)).toBe(SIDEBAR.minWidth))
})

describe('useShellLayout', () => {
  beforeEach(() => useShellLayout.setState(initial, true))

  it('starts with the default sizes', () => {
    const state = useShellLayout.getState()
    expect(state.sidebarWidth).toBe(256)
    expect(state.sidebarHidden).toBe(false)
    expect(state.rightPanelSize).toBeCloseTo(33.33, 1)
    expect(state.rightPanelCollapsed).toBe(false)
  })

  it('keeps the sidebar width while it is hidden', () => {
    const { setSidebar } = useShellLayout.getState()
    setSidebar({ width: 300.4 })
    setSidebar({ hidden: true })
    expect(useShellLayout.getState()).toMatchObject({ sidebarWidth: 300, sidebarHidden: true })
  })

  it('clamps sizes to their limits', () => {
    const { setSidebar, setRightPanel } = useShellLayout.getState()
    setSidebar({ width: 10 })
    setRightPanel({ size: 95 })
    expect(useShellLayout.getState()).toMatchObject({ sidebarWidth: 192, rightPanelSize: 70 })
  })
})
