import {
  type CommandInput,
  type ProtocolError,
  SIDEBAR_LAYOUT_SETTING,
  type SidebarGroup,
  type SidebarLayout,
  type SidebarSection,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useSetting } from './settings.ts'

const sectionsKey = ['sections'] as const
const groupsKey = ['groups'] as const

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
        sectionsKey,
        groupsKey,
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

export function useSections() {
  return useQuery({
    queryKey: sectionsKey,
    queryFn: async () => unwrap(await window.api.invoke('sections.list', {})).sections,
  })
}

export function useGroups() {
  return useQuery({
    queryKey: groupsKey,
    queryFn: async () => unwrap(await window.api.invoke('groups.list', {})).groups,
  })
}

/** Sidebar edits. The change stream refreshes the lists; these also refetch at once. */
export function useSidebarActions() {
  const queryClient = useQueryClient()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
    void queryClient.invalidateQueries({ queryKey: sectionsKey })
    void queryClient.invalidateQueries({ queryKey: groupsKey })
    void queryClient.invalidateQueries({ queryKey: ['repos'] })
  }
  const place = useMutation<void, ProtocolError, CommandInput<'workspaces.place'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('workspaces.place', input))
    },
    onSuccess: refresh,
  })
  const createSection = useMutation<SidebarSection, ProtocolError, { name: string; icon?: string }>(
    {
      mutationFn: async (input) =>
        unwrap(await window.api.invoke('sections.create', input)).section,
      onSuccess: refresh,
    },
  )
  const updateSection = useMutation<void, ProtocolError, CommandInput<'sections.update'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('sections.update', input))
    },
    onSuccess: refresh,
  })
  const deleteSection = useMutation<void, ProtocolError, string>({
    mutationFn: async (id) => {
      unwrap(await window.api.invoke('sections.delete', { id }))
    },
    onSuccess: refresh,
  })
  const placeRepo = useMutation<void, ProtocolError, CommandInput<'repos.place'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('repos.place', input))
    },
    onSuccess: refresh,
  })
  const createGroup = useMutation<SidebarGroup, ProtocolError, { name: string; icon?: string }>({
    mutationFn: async (input) => unwrap(await window.api.invoke('groups.create', input)).group,
    onSuccess: refresh,
  })
  const updateGroup = useMutation<void, ProtocolError, CommandInput<'groups.update'>>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('groups.update', input))
    },
    onSuccess: refresh,
  })
  const deleteGroup = useMutation<void, ProtocolError, string>({
    mutationFn: async (id) => {
      unwrap(await window.api.invoke('groups.delete', { id }))
    },
    onSuccess: refresh,
  })
  return {
    place,
    createSection,
    updateSection,
    deleteSection,
    placeRepo,
    createGroup,
    updateGroup,
    deleteGroup,
  }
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

/** What of the sidebar's passing state others can ask for: naming a new section or group. */
export const useSidebarUi = create<{
  creatingSection: boolean
  setCreatingSection(creatingSection: boolean): void
  creatingGroup: boolean
  setCreatingGroup(creatingGroup: boolean): void
}>()((set) => ({
  creatingSection: false,
  setCreatingSection: (creatingSection) => set({ creatingSection }),
  creatingGroup: false,
  setCreatingGroup: (creatingGroup) => set({ creatingGroup }),
}))

/**
 * How the sidebar is laid out: `workspaces` (Pinned, sections, then workspaces by repository) or
 * `groups` (user-made groups of repositories, each with its workspaces).
 */
export const useSidebarLayout = (): SidebarLayout => useSetting(SIDEBAR_LAYOUT_SETTING).value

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
  /** The Groups layout's Other projects (the ungrouped ones) is closed. */
  otherCollapsed: boolean
  /** The ids of the items under Home, as the user ordered them. */
  navOrder: string[]
  set: (
    view: Partial<{
      groupBy: GroupBy
      sortBy: SortBy
      show: ShowWorkspaces
      project: string | null
      otherCollapsed: boolean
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
      otherCollapsed: false,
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
