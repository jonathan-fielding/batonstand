import { type ReactNode, useEffect, useSyncExternalStore } from 'react'
import {
  Group,
  type LayoutChangedMeta,
  Panel,
  Separator,
  usePanelRef,
} from 'react-resizable-panels'
import { RIGHT_PANEL, SIDEBAR, sidebarMaxWidth, useShellLayout } from './shell-layout.ts'

function subscribeToResize(onChange: () => void) {
  window.addEventListener('resize', onChange)
  return () => window.removeEventListener('resize', onChange)
}
const useWindowWidth = () => useSyncExternalStore(subscribeToResize, () => window.innerWidth)

const separatorClass =
  'w-px bg-border outline-none transition-colors data-[separator=hover]:bg-accent data-[separator=active]:bg-accent focus-visible:bg-accent'

/** A strip along the top of a region that drags the window; macOS draws the traffic lights over it. */
function DragRegion({ inset = false }: { inset?: boolean }) {
  return <div className={`h-8 shrink-0 app-drag ${inset ? 'pl-20' : ''}`} />
}

export interface WindowShellProps {
  sidebar?: ReactNode
  main?: ReactNode
  rightPanel?: ReactNode
  /** The page has no use for a right panel: the main area takes its room. */
  noRightPanel?: boolean
}

/**
 * The window shell: a resizable sidebar, the main area and a collapsible
 * right panel. Sizes are saved when a drag ends and restored on the next start.
 */
export function WindowShell({ sidebar, main, rightPanel, noRightPanel }: WindowShellProps) {
  const layout = useShellLayout()
  const sidebarRef = usePanelRef()
  const rightPanelRef = usePanelRef()
  const windowWidth = useWindowWidth()

  // ⌘B and ⌥⌘B change the store; bring the panels in line with it.
  useEffect(() => {
    const panel = sidebarRef.current
    if (!panel) return
    if (layout.sidebarHidden && !panel.isCollapsed()) panel.collapse()
    if (!layout.sidebarHidden && panel.isCollapsed()) panel.resize(layout.sidebarWidth)
  }, [layout.sidebarHidden, layout.sidebarWidth, sidebarRef])

  useEffect(() => {
    const panel = rightPanelRef.current
    if (!panel) return
    if (layout.rightPanelCollapsed && !panel.isCollapsed()) panel.collapse()
    if (!layout.rightPanelCollapsed && panel.isCollapsed())
      panel.resize(`${layout.rightPanelSize}%`)
  }, [layout.rightPanelCollapsed, layout.rightPanelSize, rightPanelRef])

  // Only drags and keyboard resizes are saved; the layouts that follow from the store aren't.
  const onSidebarResized = (_: unknown, { isUserInteraction }: LayoutChangedMeta) => {
    const panel = sidebarRef.current
    if (!isUserInteraction || !panel) return
    if (panel.isCollapsed()) layout.setSidebar({ hidden: true })
    else layout.setSidebar({ width: panel.getSize().inPixels, hidden: false })
  }
  const onRightPanelResized = (_: unknown, { isUserInteraction }: LayoutChangedMeta) => {
    const panel = rightPanelRef.current
    if (!isUserInteraction || !panel) return
    if (panel.isCollapsed()) layout.setRightPanel({ collapsed: true })
    else layout.setRightPanel({ size: panel.getSize().asPercentage, collapsed: false })
  }

  return (
    <Group id="window-shell" className="bg-bg text-fg" onLayoutChanged={onSidebarResized}>
      <Panel
        id="sidebar"
        panelRef={sidebarRef}
        collapsible
        defaultSize={layout.sidebarHidden ? 0 : layout.sidebarWidth}
        minSize={SIDEBAR.minWidth}
        maxSize={sidebarMaxWidth(windowWidth)}
        groupResizeBehavior="preserve-pixel-size"
        className="flex flex-col bg-bg-elevated"
      >
        <aside aria-label="Sidebar" className="flex min-h-0 flex-1 flex-col">
          <DragRegion />
          {sidebar}
        </aside>
      </Panel>
      <Separator id="sidebar-separator" className={separatorClass} />
      <Panel id="content">
        <Group id="right-panel-layout" onLayoutChanged={onRightPanelResized}>
          <Panel
            id="main-content"
            defaultSize={`${100 - (noRightPanel || layout.rightPanelCollapsed ? 0 : layout.rightPanelSize)}%`}
            minSize={`${RIGHT_PANEL.mainMin}%`}
            className="flex flex-col"
          >
            <main className="flex min-h-0 flex-1 flex-col">
              <DragRegion inset={layout.sidebarHidden} />
              {main}
            </main>
          </Panel>
          {!noRightPanel && (
            <>
              <Separator id="right-panel-separator" className={separatorClass} />
              <Panel
                id="right-panel"
                panelRef={rightPanelRef}
                collapsible
                defaultSize={`${layout.rightPanelCollapsed ? 0 : layout.rightPanelSize}%`}
                minSize={`${RIGHT_PANEL.panelMin}%`}
                className="flex flex-col"
              >
                <aside aria-label="Right panel" className="flex min-h-0 flex-1 flex-col">
                  <DragRegion />
                  {rightPanel}
                </aside>
              </Panel>
            </>
          )}
        </Group>
      </Panel>
    </Group>
  )
}
