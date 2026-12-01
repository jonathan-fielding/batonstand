import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

/** Sidebar widths in pixels. */
export const SIDEBAR = { defaultWidth: 256, minWidth: 192, maxWidth: 480, maxFraction: 0.4 }

/** Main area and right panel sizes in percent; the library normalizes the defaults. */
export const RIGHT_PANEL = { mainDefault: 70, mainMin: 30, panelDefault: 35, panelMin: 30 }

/** The widest the sidebar may be in a window this wide. */
export function sidebarMaxWidth(windowWidth: number): number {
  return Math.max(SIDEBAR.minWidth, Math.min(SIDEBAR.maxWidth, windowWidth * SIDEBAR.maxFraction))
}

/** The lower part of the right panel. Collapsed, only its tab bar shows. */
export interface BottomPanel {
  /** Its share of the panel's height in percent, as last set while it was open. */
  size: number
  collapsed: boolean
}
export const BOTTOM_PANEL = { size: 50, minSize: 20, bar: 32, collapsed: false }

export interface ShellLayoutState {
  sidebarWidth: number
  /** Hidden with ⌘B; the width is kept for when it comes back. */
  sidebarHidden: boolean
  /** The right panel's share of the main area in percent, as last set while it was open. */
  rightPanelSize: number
  rightPanelCollapsed: boolean
  setSidebar(change: { width?: number; hidden?: boolean }): void
  setRightPanel(change: { size?: number; collapsed?: boolean }): void
  /** Zen mode (⌘.): hides both sidebars, and brings back what it hid. */
  toggleZen(): void
  /** What showed before zen mode; not remembered between runs. */
  beforeZen?: { sidebarHidden: boolean; rightPanelCollapsed: boolean }
  /** Each workspace's split of the right panel; `BOTTOM_PANEL` until changed. */
  splits: Record<string, BottomPanel>
  setBottomPanel(workspaceId: string, change: Partial<BottomPanel>): void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const useShellLayout = create<ShellLayoutState>()(
  persist(
    (set) => ({
      sidebarWidth: SIDEBAR.defaultWidth,
      sidebarHidden: false,
      rightPanelSize:
        (100 * RIGHT_PANEL.panelDefault) / (RIGHT_PANEL.mainDefault + RIGHT_PANEL.panelDefault),
      rightPanelCollapsed: false,
      setSidebar: ({ width, hidden }) =>
        set((state) => ({
          sidebarWidth:
            width === undefined
              ? state.sidebarWidth
              : clamp(Math.round(width), SIDEBAR.minWidth, SIDEBAR.maxWidth),
          sidebarHidden: hidden ?? state.sidebarHidden,
        })),
      setRightPanel: ({ size, collapsed }) =>
        set((state) => ({
          rightPanelSize:
            size === undefined
              ? state.rightPanelSize
              : clamp(size, RIGHT_PANEL.panelMin, 100 - RIGHT_PANEL.mainMin),
          rightPanelCollapsed: collapsed ?? state.rightPanelCollapsed,
        })),
      toggleZen: () =>
        set(({ sidebarHidden, rightPanelCollapsed, beforeZen }) =>
          sidebarHidden && rightPanelCollapsed
            ? {
                sidebarHidden: beforeZen?.sidebarHidden ?? false,
                rightPanelCollapsed: beforeZen?.rightPanelCollapsed ?? false,
                beforeZen: undefined,
              }
            : {
                sidebarHidden: true,
                rightPanelCollapsed: true,
                beforeZen: { sidebarHidden, rightPanelCollapsed },
              },
        ),
      splits: {},
      setBottomPanel: (workspaceId, { size, collapsed }) =>
        set((state) => {
          const now = state.splits[workspaceId] ?? BOTTOM_PANEL
          const next = {
            size: size === undefined ? now.size : clamp(size, BOTTOM_PANEL.minSize, 100),
            collapsed: collapsed ?? now.collapsed,
          }
          return { splits: { ...state.splits, [workspaceId]: next } }
        }),
    }),
    {
      name: 'window-shell-layout',
      version: 1,
      // `localStorage` is read lazily, so importing this outside a browser (tests) is fine.
      storage: createJSONStorage(() => localStorage),
      partialize: ({
        sidebarWidth,
        sidebarHidden,
        rightPanelSize,
        rightPanelCollapsed,
        splits,
      }) => ({ sidebarWidth, sidebarHidden, rightPanelSize, rightPanelCollapsed, splits }),
    },
  ),
)
