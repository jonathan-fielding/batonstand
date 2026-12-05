import {
  type ProtocolError,
  unwrap,
  type Workspace,
  type WorkspaceStatus,
} from '@batonstand/protocol'
import {
  keepPreviousData,
  type QueryKey,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'

const workspacesKey = ['workspaces'] as const

const isSettingUp = (workspace: Workspace) =>
  workspace.state === 'initializing' || workspace.state === 'setting_up'

/** Workspaces that aren't archived, oldest first. */
export function useWorkspaces() {
  return useQuery({
    queryKey: workspacesKey,
    queryFn: async () => unwrap(await window.api.invoke('workspaces.list', {})).workspaces,
    // Kept current by the workspaces.changes stream (useSidebarChanges).
  })
}

/** Archived workspaces, the latest first. */
export function useArchivedWorkspaces() {
  return useQuery({
    // Under the same key, so whatever refreshes the workspaces refreshes these too.
    queryKey: [...workspacesKey, 'archived'],
    queryFn: async () =>
      unwrap(await window.api.invoke('workspaces.list', { archived: true })).workspaces,
  })
}

/** Creates a workspace in a repository from its default branch. */
export function useCreateWorkspace() {
  const queryClient = useQueryClient()
  return useMutation<Workspace, ProtocolError, string>({
    mutationFn: async (repoId) =>
      unwrap(await window.api.invoke('workspaces.create', { repoId })).workspace,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: workspacesKey }),
  })
}

/** Gives a workspace a name of the user's; null goes back to the usual one. */
export function useRenameWorkspace() {
  const queryClient = useQueryClient()
  return useMutation<void, ProtocolError, { id: string; name: string | null }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('workspaces.rename', input))
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: workspacesKey }),
  })
}

/** The end of a workspace log, polled while it may still grow. */
export function useWorkspaceLog(workspace: Workspace, log: 'initialization' | 'setup' | 'archive') {
  return useQuery({
    // The state is in the key so the log is read once more when the script ends.
    queryKey: ['workspace-log', workspace.id, log, workspace.state],
    queryFn: async () =>
      unwrap(await window.api.invoke('workspaces.readLog', { id: workspace.id, log })),
    // The archive script runs after the workspace shows as archived, with no later change.
    refetchInterval: isSettingUp(workspace) ? 500 : log === 'archive' ? 1000 : false,
    placeholderData: keepPreviousData,
  })
}

/** Runs the setup script again, or cancels the running one. */
export function useSetupActions() {
  const queryClient = useQueryClient()
  const refresh = () => void queryClient.invalidateQueries({ queryKey: workspacesKey })
  const run = useMutation<Workspace, ProtocolError, string>({
    mutationFn: async (id) =>
      unwrap(await window.api.invoke('workspaces.runSetup', { id })).workspace,
    onSuccess: refresh,
  })
  const cancel = useMutation<boolean, ProtocolError, string>({
    mutationFn: async (id) =>
      unwrap(await window.api.invoke('workspaces.cancelSetup', { id })).cancelled,
    onSuccess: refresh,
  })
  return { run, cancel }
}

/**
 * Sets where a workspace's work stands; null leaves it to follow its pull requests and chats.
 * The lists show the choice at once, and go back to how they were if it can't be saved.
 */
export function useSetStatus() {
  const queryClient = useQueryClient()
  return useMutation<
    void,
    ProtocolError,
    { id: string; status: WorkspaceStatus | null },
    [QueryKey, Workspace[] | undefined][]
  >({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('workspaces.setStatus', input))
    },
    onMutate: async ({ id, status }) => {
      // A list on its way would undo what's shown.
      await queryClient.cancelQueries({ queryKey: workspacesKey })
      const before = queryClient.getQueriesData<Workspace[]>({ queryKey: workspacesKey })
      if (status) {
        queryClient.setQueriesData<Workspace[]>({ queryKey: workspacesKey }, (list) =>
          list?.map((w) => (w.id === id ? { ...w, status } : w)),
        )
      }
      return before
    },
    onError: (_error, _input, before) => {
      for (const [key, list] of before ?? []) queryClient.setQueryData(key, list)
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: workspacesKey }),
  })
}
