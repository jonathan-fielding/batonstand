import { type ReactNode, useEffect } from 'react'
import {
  Group,
  type LayoutChangedMeta,
  Panel,
  Separator,
  usePanelRef,
} from 'react-resizable-panels'
import { BOTTOM_PANEL, useShellLayout } from './shell-layout.ts'

/**
 * A workspace's right panel in two parts: changes above, terminals below. The
 * lower part collapses to its tab bar; sizes are kept for each workspace.
 */
export function RightPanelSplit({
  workspaceId,
  top,
  bottom,
}: {
  workspaceId: string
  top: ReactNode
  bottom: ReactNode
}) {
  const { size, collapsed } = useShellLayout((s) => s.splits[workspaceId]) ?? BOTTOM_PANEL
  const setBottomPanel = useShellLayout((s) => s.setBottomPanel)
  const ref = usePanelRef()

  useEffect(() => {
    const panel = ref.current
    if (!panel) return
    if (collapsed && !panel.isCollapsed()) panel.collapse()
    if (!collapsed && panel.isCollapsed()) panel.resize(`${size}%`)
  }, [collapsed, size, ref])

  const onResized = (_: unknown, { isUserInteraction }: LayoutChangedMeta) => {
    const panel = ref.current
    if (!isUserInteraction || !panel) return
    if (panel.isCollapsed()) setBottomPanel(workspaceId, { collapsed: true })
    else setBottomPanel(workspaceId, { size: panel.getSize().asPercentage, collapsed: false })
  }

  return (
    <Group
      id={`workspace-right-panels-${workspaceId}`}
      orientation="vertical"
      onLayoutChanged={onResized}
      className="min-h-0 flex-1"
    >
      <Panel id="git-panel" minSize="0%" className="flex flex-col">
        {top}
      </Panel>
      <Separator
        id="bottom-panel-separator"
        className="h-px bg-border outline-none transition-colors data-[separator=hover]:bg-accent data-[separator=active]:bg-accent focus-visible:bg-accent"
      />
      <Panel
        id="bottom-panel"
        panelRef={ref}
        collapsible
        collapsedSize={`${BOTTOM_PANEL.bar}px`}
        defaultSize={collapsed ? `${BOTTOM_PANEL.bar}px` : `${size}%`}
        minSize={`${BOTTOM_PANEL.minSize}%`}
        className="flex flex-col"
      >
        {bottom}
      </Panel>
    </Group>
  )
}
