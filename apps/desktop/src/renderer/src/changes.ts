import {
  type Change,
  type ChangeAttention,
  type CommandInput,
  type CommandOutput,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

/** Under this key, so the sidebar.updated stream refreshes every change query at once. */
export const changesKey = ['changes'] as const

/** Changes that aren't archived, oldest first. */
export function useChanges() {
  return useQuery({
    queryKey: changesKey,
    queryFn: async () => unwrap(await window.api.invoke('changes.list', {})).changes,
  })
}

/** Archived changes, the latest first. */
export function useArchivedChanges() {
  return useQuery({
    queryKey: [...changesKey, 'archived'],
    queryFn: async () =>
      unwrap(await window.api.invoke('changes.list', { archived: true })).changes,
  })
}

/** What in the live changes needs the user. */
export function useChangeAttention(): ChangeAttention[] {
  const { data } = useQuery({
    queryKey: [...changesKey, 'attention'],
    queryFn: async () => unwrap(await window.api.invoke('changes.attention', {})).items,
  })
  return data ?? EMPTY
}
const EMPTY: ChangeAttention[] = []

/** The change a workspace is in. */
export function changeOf(changes: readonly Change[], workspaceId: string): Change | undefined {
  return changes.find((c) => c.workspaceIds.includes(workspaceId))
}

/** Names a change, or says what it is for. */
export function useUpdateChange() {
  const queryClient = useQueryClient()
  return useMutation<
    Change,
    ProtocolError,
    { id: string; title?: string | null; goal?: string | null }
  >({
    mutationFn: async (input) => unwrap(await window.api.invoke('changes.update', input)).change,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: changesKey }),
  })
}

type ChangeCommand =
  | 'changes.run'
  | 'changes.stopRun'
  | 'changes.pullLatest'
  | 'changes.openPullRequests'
  | 'changes.archive'
  | 'changes.restore'
  | 'changes.clearBreaking'
  | 'changes.setDependsOn'
  | 'changes.removeWorkspace'
  | 'changes.group'
  | 'changes.join'
  | 'changes.setStatus'
  | 'changes.addReference'
  | 'changes.updateReference'
  | 'changes.removeReference'

/** Runs one of a change's commands, then refreshes what shows changes and workspaces. */
export function useChangeCommand<K extends ChangeCommand>(command: K) {
  const queryClient = useQueryClient()
  return useMutation<CommandOutput<K>, ProtocolError, CommandInput<K>>({
    mutationFn: async (input) => unwrap(await window.api.invoke(command, input)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: changesKey })
      void queryClient.invalidateQueries({ queryKey: ['workspaces'] })
    },
  })
}

/** A change's shared notes. */
export function useChangeNotes(id: string) {
  const queryClient = useQueryClient()
  const key = [...changesKey, 'notes', id]
  const notes = useQuery({
    queryKey: key,
    queryFn: async () => unwrap(await window.api.invoke('changes.notes', { id })).text,
  })
  const save = useMutation<void, ProtocolError, string>({
    mutationFn: async (text) => {
      unwrap(await window.api.invoke('changes.setNotes', { id, text }))
    },
    onSuccess: (_, text) => queryClient.setQueryData(key, text),
  })
  return { notes, save }
}

/** What a change's chats have used, by workspace, coordinator and other chats. */
export function useChangeUsage(id: string) {
  return useQuery({
    queryKey: [...changesKey, 'usage', id],
    queryFn: async () => unwrap(await window.api.invoke('changes.usage', { id })).parts,
    staleTime: 15_000,
  })
}

/** Where each workspace of a change stands against its own target branch. */
export function useBranchStatus(id: string) {
  return useQuery({
    queryKey: [...changesKey, 'branch-status', id],
    queryFn: async () => unwrap(await window.api.invoke('changes.branchStatus', { id })).workspaces,
    staleTime: 30_000,
  })
}
