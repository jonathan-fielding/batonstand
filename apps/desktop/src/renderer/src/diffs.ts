import {
  type DiffFile,
  type DiffList,
  type DiffScope,
  type ProtocolError,
  type TurnRef,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import type { DiffMode } from '@batonstand/ui/diff'
import {
  keepPreviousData,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useEffect } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { keepSubscribed } from './subscribe.ts'

/** What the top of the right panel lists: artifacts, every file, or the changed ones. */
export type PanelTab = 'artifacts' | 'files' | 'changes'

/** How the diff is shown: remembered between runs. */
export const useDiffSettings = create<{
  /** Each workspace's panel tab; `changes` until changed. */
  panels: Record<string, PanelTab>
  setPanel(workspaceId: string, panel: PanelTab): void
  /** Each workspace's scope; `all` until changed. */
  scopes: Record<string, DiffScope>
  mode: DiffMode
  setScope(workspaceId: string, scope: DiffScope): void
  setMode(mode: DiffMode): void
}>()(
  persist(
    (set) => ({
      panels: {},
      setPanel: (workspaceId, panel) =>
        set((state) => ({ panels: { ...state.panels, [workspaceId]: panel } })),
      scopes: {},
      mode: 'inline',
      setScope: (workspaceId, scope) =>
        set((state) => ({ scopes: { ...state.scopes, [workspaceId]: scope } })),
      setMode: (mode) => set({ mode }),
    }),
    { name: 'diff-view', version: 1, storage: createJSONStorage(() => localStorage) },
  ),
)

export const useDiffScope = (workspaceId: string) =>
  useDiffSettings((state) => state.scopes[workspaceId] ?? 'all')

/** The one turn whose changes each workspace shows, instead of its scope; not remembered. */
export const useDiffTurn = create<{
  turns: Record<string, TurnRef>
  show(workspaceId: string, turn: TurnRef | undefined): void
}>()((set) => ({
  turns: {},
  show: (workspaceId, turn) =>
    set((state) => {
      const { [workspaceId]: _, ...turns } = state.turns
      return { turns: turn ? { ...turns, [workspaceId]: turn } : turns }
    }),
}))

export type CenterTab =
  | 'chat'
  | 'setup'
  | 'initialization'
  | 'archive'
  | 'terminal'
  | 'diff'
  | 'file'
  | 'artifact'
  | 'preview'

/** The file open in a workspace's file tab. */
export interface FileView {
  path: string
  /** The line to show, counted from 1. */
  line?: number
  /** Goes up each time it's opened, to scroll there again. */
  request: number
}

/** The artifact open in a workspace's artifact tab, and which version of it. */
export interface ArtifactView {
  artifactId: string
  version: number
}

/**
 * What each workspace's main area shows: its chat, a log, one file, one file's diff, an
 * artifact or the browser preview.
 */
export const useCenterTabs = create<{
  tabs: Record<string, CenterTab>
  /** The file open in each workspace's diff tab, if any. */
  files: Record<string, string>
  /** The file open in each workspace's file tab, if any. */
  views: Record<string, FileView>
  /** The artifact open in each workspace's artifact tab, if any. */
  artifacts: Record<string, ArtifactView>
  /** Goes up on ⇧⌘D, for the changes panel to act on. */
  toggleRequest: number
  /** Goes up each time the keyboard should move to the file list. */
  focusRequest: number
  show(workspaceId: string, tab: CenterTab): void
  openFile(workspaceId: string, path: string): void
  closeFile(workspaceId: string): void
  openView(workspaceId: string, path: string, line?: number): void
  closeView(workspaceId: string): void
  openArtifact(workspaceId: string, artifactId: string, version: number): void
  closeArtifact(workspaceId: string): void
  requestToggle(): void
  focusList(): void
}>()((set) => ({
  tabs: {},
  files: {},
  views: {},
  artifacts: {},
  toggleRequest: 0,
  focusRequest: 0,
  show: (workspaceId, tab) => set((s) => ({ tabs: { ...s.tabs, [workspaceId]: tab } })),
  openFile: (workspaceId, path) =>
    set((s) => ({
      files: { ...s.files, [workspaceId]: path },
      tabs: { ...s.tabs, [workspaceId]: 'diff' },
    })),
  closeFile: (workspaceId) =>
    set((s) => {
      const { [workspaceId]: _, ...files } = s.files
      return { files, tabs: { ...s.tabs, [workspaceId]: 'chat' } }
    }),
  openView: (workspaceId, path, line) =>
    set((s) => ({
      views: {
        ...s.views,
        [workspaceId]: { path, line, request: (s.views[workspaceId]?.request ?? 0) + 1 },
      },
      tabs: { ...s.tabs, [workspaceId]: 'file' },
    })),
  closeView: (workspaceId) =>
    set((s) => {
      const { [workspaceId]: _, ...views } = s.views
      return { views, tabs: { ...s.tabs, [workspaceId]: 'chat' } }
    }),
  openArtifact: (workspaceId, artifactId, version) =>
    set((s) => ({
      artifacts: { ...s.artifacts, [workspaceId]: { artifactId, version } },
      tabs: { ...s.tabs, [workspaceId]: 'artifact' },
    })),
  closeArtifact: (workspaceId) =>
    set((s) => {
      const { [workspaceId]: _, ...artifacts } = s.artifacts
      return { artifacts, tabs: { ...s.tabs, [workspaceId]: 'chat' } }
    }),
  requestToggle: () => set((s) => ({ toggleRequest: s.toggleRequest + 1 })),
  focusList: () => set((s) => ({ focusRequest: s.focusRequest + 1 })),
}))

const listKey = (workspaceId: string) => ['diff', workspaceId, 'list'] as const

const hasCheckout = (workspace: Workspace) =>
  workspace.state !== 'initializing' && workspace.state !== 'archived'

/** The files a workspace changed, in its chosen scope, or in one turn. */
export function useDiffList(workspace: Workspace) {
  const scope = useDiffScope(workspace.id)
  const turn = useDiffTurn((s) => s.turns[workspace.id])
  return useQuery<DiffList, ProtocolError>({
    queryKey: [
      ...listKey(workspace.id),
      turn ? turn.turnId : scope,
      workspace.state,
      workspace.targetBranch,
    ],
    queryFn: async () =>
      unwrap(await window.api.invoke('diff.list', { workspaceId: workspace.id, scope, turn })),
    enabled: hasCheckout(workspace),
    // The next change asks again; repeating at once rarely helps.
    retry: false,
  })
}

/** The turns whose changes can be shown on their own, latest first. */
export function useDiffTurns(workspace: Workspace) {
  return useQuery({
    // Asked again when a turn starts or ends.
    queryKey: ['diff-turns', workspace.id, workspace.activity, workspace.lastActivityAt],
    queryFn: async () =>
      unwrap(await window.api.invoke('diff.turns', { workspaceId: workspace.id })).turns,
    enabled: hasCheckout(workspace),
    placeholderData: keepPreviousData,
  })
}

/**
 * Asks again for everything under a key, one round at a time and never cut short: while files
 * keep changing, a request cancelled and restarted might not finish for as long as they do.
 */
export function refresher(queryClient: QueryClient, queryKey: QueryKey): () => Promise<void> {
  let busy = false
  let again = false
  return async () => {
    again = true
    if (busy) return
    busy = true
    while (again) {
      again = false
      // One already under way may have started before this change.
      if (queryClient.isFetching({ queryKey })) {
        await queryClient.refetchQueries({ queryKey, type: 'active' }, { cancelRefetch: false })
      }
      await queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false })
    }
    busy = false
  }
}

/**
 * Lists the diff again, and reads the file tab and tree again, whenever the backend says the
 * workspace's files or commits changed.
 */
export function useDiffChanges(workspace: Workspace) {
  const queryClient = useQueryClient()
  const watch = hasCheckout(workspace)
  const { id } = workspace
  useEffect(() => {
    if (!watch) return
    const refreshed = [
      listKey(id),
      // The file tab, the folders of the file tree, and the list of artifacts.
      ['file', id],
      ['file-image', id],
      ['tree', id],
      ['artifacts', id],
    ].map((queryKey) => refresher(queryClient, queryKey))
    const refreshOthers = () => {
      void queryClient.invalidateQueries({ queryKey: ['diff-turns', id] })
      // An embedded or open artifact may have a new version.
      void queryClient.invalidateQueries({ queryKey: ['artifact'] }, { cancelRefetch: false })
      // The git header's status: uncommitted files, commits to push.
      void queryClient.invalidateQueries({ queryKey: ['branch-status', id] })
    }
    return keepSubscribed((retry) =>
      window.api.subscribe(
        'diff.changes',
        { workspaceId: id },
        {
          onItem: () => {
            for (const refresh of refreshed) void refresh()
            refreshOthers()
          },
          onEnd: (error) => {
            if (error?.code !== 'not_found') retry()
          },
        },
      ),
    )
  }, [id, watch, queryClient])
}

/** One listed file's changes. Fetched again only when its content, or what it's against, does. */
export function useFileDiff(workspaceId: string, list: DiffList, file: DiffFile) {
  const { path, oldPath, version } = file
  return useQuery({
    queryKey: ['diff', workspaceId, 'file', path, oldPath ?? '', version, list.base],
    queryFn: async () =>
      unwrap(
        await window.api.invoke('diff.file', {
          workspaceId,
          base: list.base,
          tree: list.tree,
          path,
          oldPath,
        }),
      ).diff,
    staleTime: Number.POSITIVE_INFINITY,
    // The same file's last diff stays up while its new one loads.
    placeholderData: (previous, query) => (query?.queryKey[3] === path ? previous : undefined),
    retry: false,
  })
}

/** Marks a file viewed, or not, showing it at once. */
export function useSetViewed(workspaceId: string) {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, { file: DiffFile; viewed: boolean }>({
    mutationFn: async ({ file, viewed }) => {
      unwrap(
        await window.api.invoke('diff.setViewed', {
          workspaceId,
          path: file.path,
          version: viewed ? file.version : null,
        }),
      )
    },
    onMutate: ({ file, viewed }) => {
      queryClient.setQueriesData<DiffList>({ queryKey: listKey(workspaceId) }, (list) =>
        list
          ? {
              ...list,
              files: list.files.map((f) =>
                f.path === file.path ? { ...f, viewed: viewed && f.version === file.version } : f,
              ),
            }
          : list,
      )
    },
    // Replaces any listing that began before the mark was stored, and undoes a failed one.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: listKey(workspaceId) }),
  })
}
