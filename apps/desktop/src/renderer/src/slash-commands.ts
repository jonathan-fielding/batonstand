import { type SlashCommand, unwrap } from '@batonstand/protocol'
import type { ListCommands } from '@batonstand/ui/composer'
import { useQueryClient } from '@tanstack/react-query'
import { useSelection } from './selection.ts'
import { reportUsage } from './usage.ts'

/** The commands the app answers itself, in part or whole: what the menu says they do here. */
const OURS: Record<string, Partial<SlashCommand>> = {
  clear: { description: 'Clear this chat, or start a new one', argumentHint: '' },
  mcp: { description: 'Open Settings → MCP servers', argumentHint: '' },
}

export const openMcpSettings = () => useSelection.getState().select({ kind: 'settings', id: 'mcp' })

/**
 * The `/` commands of a workspace's chats, or of a repository's new workspace. What was last
 * listed shows at once, while Claude Code is asked again.
 */
export function useSlashCommands(): (
  of: { workspaceId: string } | { repoId: string },
) => ListCommands {
  const queryClient = useQueryClient()
  return (of) => async () => {
    // Asked for each time the menu opens.
    reportUsage('slashMenu')
    const commands = await queryClient.ensureQueryData({
      queryKey: ['agent-commands', of],
      queryFn: async () => unwrap(await window.api.invoke('agent.commands', of)).commands,
      revalidateIfStale: true,
      staleTime: 10_000,
    })
    return commands.map((command) => ({ ...command, ...OURS[command.name] }))
  }
}
