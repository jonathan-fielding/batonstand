import { type ProtocolError, type TerminalTab, unwrap } from '@batonstand/protocol'
import { useShellLayout } from '@batonstand/ui'
import { useMutation } from '@tanstack/react-query'
import { useCenterTabs } from './diffs.ts'
import { useSelection } from './selection.ts'
import { useTerminalSelection } from './terminals.ts'

export const openClaudeSettings = () =>
  useSelection.getState().select({ kind: 'settings', id: 'claude-code' })

/** Signing in to Claude Code in a terminal of the workspace, which is brought into view. */
export function useClaudeSignIn(workspaceId: string) {
  const mutation = useMutation<TerminalTab, ProtocolError>({
    mutationFn: async () =>
      unwrap(await window.api.invoke('terminals.signIn', { workspaceId, cols: 80, rows: 24 }))
        .terminal,
    onSuccess: (terminal) => {
      const terminals = useTerminalSelection.getState()
      terminals.select(workspaceId, terminal.id)
      if (terminals.big[workspaceId]) useCenterTabs.getState().show(workspaceId, 'terminal')
      else {
        const layout = useShellLayout.getState()
        layout.setRightPanel({ collapsed: false })
        layout.setBottomPanel(workspaceId, { collapsed: false })
      }
      terminals.focus()
    },
  })
  return {
    start: () =>
      mutation.mutateAsync().then(
        () => true,
        () => false,
      ),
    pending: mutation.isPending,
    error: mutation.error,
  }
}
