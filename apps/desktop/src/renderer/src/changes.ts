import { type Change, type ChangeAttention, type ProtocolError, unwrap } from '@batonstand/protocol'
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
