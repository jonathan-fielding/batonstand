import * as ContextMenu from '@radix-ui/react-context-menu'
import type { Puzzle } from 'lucide-react'
import { type DragEvent, type ReactNode, useState } from 'react'
import { useSidebarView } from '../sidebar-data.ts'
import { moveNav, orderNav } from '../sidebar-model.ts'
import { CONTEXT_ITEM, CONTEXT_MENU } from '../WorkspaceStatusMenu.tsx'

import { NAV_DRAG_TYPE, NAV_ICON, NAV_ITEM, openMenuByKey, SELECTED } from './shared.tsx'

/** A sidebar item's text and its menu shortcut, on one line however narrow the sidebar is. */
export function NavLabel({ shortcut, children }: { shortcut: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 items-center justify-between gap-1">
      <span className="truncate">{children}</span>
      <kbd className="shrink-0 font-sans text-xs text-fg-muted">{shortcut}</kbd>
    </span>
  )
}

/** A nav item the user can put in order. */
export interface NavEntry {
  id: string
  title: string
  Icon: typeof Puzzle
  tooltip?: string
  current: boolean
  open: () => void
}

/** The nav items. They drag into order, or move with their context menu. */
export function NavEntries({ entries }: { entries: NavEntry[] }) {
  const view = useSidebarView()
  /** Where a dragged item would land: before or after this one. */
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const shown = orderNav(entries, view.navOrder)
  const ids = shown.map((entry) => entry.id)
  const move = (moving: string, target: string, after: boolean) =>
    view.set({ navOrder: moveNav(view.navOrder, ids, moving, target, after) })
  const inLowerHalf = (event: DragEvent) => {
    const { top, height } = event.currentTarget.getBoundingClientRect()
    return event.clientY > top + height / 2
  }

  return shown.map(({ id, title, Icon, tooltip, current, open }, index) => {
    const previous = ids[index - 1]
    const next = ids[index + 1]
    const line = drop?.id !== id ? '' : drop.after ? 'after:-bottom-px' : 'after:-top-px'
    return (
      <ContextMenu.Root key={id} modal={false}>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            draggable
            data-nav={id}
            title={tooltip}
            aria-current={current ? 'page' : undefined}
            aria-keyshortcuts="Shift+F10"
            onKeyDown={openMenuByKey}
            onClick={open}
            onDragStart={(event) => {
              event.dataTransfer.setData(NAV_DRAG_TYPE, id)
              event.dataTransfer.effectAllowed = 'move'
            }}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(NAV_DRAG_TYPE)) return
              event.preventDefault()
              setDrop({ id, after: inLowerHalf(event) })
            }}
            onDragLeave={() => setDrop(null)}
            onDragEnd={() => setDrop(null)}
            onDrop={(event) => {
              setDrop(null)
              const moving = event.dataTransfer.getData(NAV_DRAG_TYPE)
              if (!moving) return
              event.preventDefault()
              move(moving, id, inLowerHalf(event))
            }}
            className={`${NAV_ITEM} relative ${current ? SELECTED : 'hover:bg-fg/5'} ${line && `after:absolute after:inset-x-0 after:h-0.5 after:bg-accent ${line}`}`}
          >
            <Icon className={NAV_ICON} aria-hidden />
            <NavLabel shortcut="">{title}</NavLabel>
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={!previous}
              onSelect={() => previous && move(id, previous, false)}
            >
              Move up
            </ContextMenu.Item>
            <ContextMenu.Item
              className={CONTEXT_ITEM}
              disabled={!next}
              onSelect={() => next && move(id, next, true)}
            >
              Move down
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    )
  })
}
