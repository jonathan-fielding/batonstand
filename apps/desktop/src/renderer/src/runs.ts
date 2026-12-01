import { type ProtocolError, type TerminalTab, unwrap } from '@batonstand/protocol'
import { useMutation } from '@tanstack/react-query'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

/** What each workspace's Run tab shows, and requests to run or stop it (⌘R). */
export const useRunSelection = create<{
  /** The action chosen in each workspace, remembered between runs; the first until chosen. */
  chosen: Record<string, string>
  /** Goes up on ⌘R, for the terminal panel to act on. */
  toggleRequest: number
  choose(workspaceId: string, actionId: string): void
  requestToggle(): void
}>()(
  persist(
    (set) => ({
      chosen: {},
      toggleRequest: 0,
      choose: (workspaceId, actionId) =>
        set((state) => ({ chosen: { ...state.chosen, [workspaceId]: actionId } })),
      requestToggle: () => set((state) => ({ toggleRequest: state.toggleRequest + 1 })),
    }),
    {
      name: 'run-actions',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ chosen }) => ({ chosen }),
    },
  ),
)

/** Starting and stopping the repository's run script and actions in a workspace. */
export function useRunActions(workspaceId: string) {
  const start = useMutation<TerminalTab, ProtocolError, string>({
    mutationFn: async (actionId) =>
      unwrap(
        // The panel resizes it to fit as soon as it shows.
        await window.api.invoke('runs.start', { workspaceId, actionId, cols: 80, rows: 24 }),
      ).terminal,
  })
  const stop = useMutation<void, ProtocolError, string>({
    mutationFn: async (terminalId) => {
      unwrap(await window.api.invoke('runs.stop', { terminalId }))
    },
  })
  return { start, stop }
}
