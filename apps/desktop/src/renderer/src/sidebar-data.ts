import type { Workspace } from '@batonstand/protocol'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * Keeps the sidebar live: every `sidebar.updated` signal refetches workspaces, repositories,
 * sections, session lists and review comments. After the stream drops (a backend restart) it waits for the
 * backend and subscribes again; the first item then refreshes everything.
 */
export function useSidebarChanges() {
  const queryClient = useQueryClient()
  useEffect(() => {
    let stopped = false
    let unsubscribe: (() => void) | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    const refresh = () => {
      // Review comments too: an agent's DiffComment signals a change.
      for (const queryKey of [
        ['workspaces'],
        ['changes'],
        ['repos'],
        ['sessions'],
        ['reviews'],
        // The Artifacts page.
        ['artifacts-all'],
      ]) {
        void queryClient.invalidateQueries({ queryKey })
      }
    }
    const reconnect = () => {
      unsubscribe?.()
      unsubscribe = undefined
      retry = setTimeout(() => void connect(), Math.min(250 * 2 ** attempt++, 4000))
    }
    const connect = async () => {
      if (stopped) return
      if ((await window.api.backend.getStatus()).state !== 'running') return reconnect()
      unsubscribe = window.api.subscribe(
        'sidebar.updated',
        {},
        {
          onItem: () => {
            attempt = 0
            refresh()
          },
          onEnd: () => {
            if (!stopped) reconnect()
          },
        },
      )
    }
    void connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      unsubscribe?.()
    }
  }, [queryClient])
}

const subscribeFocus = (onChange: () => void) => {
  window.addEventListener('focus', onChange)
  window.addEventListener('blur', onChange)
  return () => {
    window.removeEventListener('focus', onChange)
    window.removeEventListener('blur', onChange)
  }
}

/** Clears a workspace's unread mark while its chat is on screen and the window has the focus. */
export function useMarkViewed(workspace: Workspace | undefined) {
  const queryClient = useQueryClient()
  const id = workspace?.id
  const unread = workspace?.unread
  const focused = useSyncExternalStore(subscribeFocus, () => document.hasFocus())
  useEffect(() => {
    if (!id || !unread || !focused) return
    void window.api
      .invoke('workspaces.markViewed', { id })
      .then(() => queryClient.invalidateQueries({ queryKey: ['workspaces'] }))
  }, [id, unread, focused, queryClient])
}

export type GroupBy = 'project' | 'change' | 'status' | 'none'
export type SortBy = 'updated' | 'created'
export type ShowWorkspaces = 'active' | 'archived' | 'all'

/** The workspace list's view menu and the order under Home, remembered across restarts. */
export const useSidebarView = create<{
  groupBy: GroupBy
  sortBy: SortBy
  show: ShowWorkspaces
  /** A repository id, or null for all projects. */
  project: string | null
  /** The ids of the items under Home, as the user ordered them. */
  navOrder: string[]
  set: (
    view: Partial<{
      groupBy: GroupBy
      sortBy: SortBy
      show: ShowWorkspaces
      project: string | null
      navOrder: string[]
    }>,
  ) => void
}>()(
  persist(
    (set) => ({
      groupBy: 'project',
      sortBy: 'updated',
      show: 'active',
      project: null,
      navOrder: [],
      set: (view) => set(view),
    }),
    { name: 'batonstand.sidebar-view', version: 1 },
  ),
)

/** Where a dropped item goes in a list ordered by `sortOrder`: before `before`, or last. */
export function sortOrderFor(
  group: readonly { id: string; sortOrder: number }[],
  moving: string,
  before: string | undefined,
): number {
  const others = group.filter((w) => w.id !== moving)
  const at = before ? others.findIndex((w) => w.id === before) : -1
  if (at === -1) return (others.at(-1)?.sortOrder ?? 0) + 1
  const next = others[at]?.sortOrder ?? 0
  const previous = at > 0 ? others[at - 1]?.sortOrder : undefined
  return previous === undefined ? next - 1 : (previous + next) / 2
}
