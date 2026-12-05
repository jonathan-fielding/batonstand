import { z } from 'zod'

/**
 * The `/` commands of an agent harness: its own, and the skills and commands of the user, the
 * repository, plugins and MCP servers. The harness is asked for them, so the list is its own.
 */

export const SlashCommand = z.object({
  /** Without the leading slash. */
  name: z.string(),
  description: z.string(),
  /** What it takes, such as `<file>`; empty when it takes nothing or doesn't say. */
  argumentHint: z.string(),
  /** Other names that run it. */
  aliases: z.array(z.string()).optional(),
})
export type SlashCommand = z.infer<typeof SlashCommand>

/** The command a message runs: one it starts with. A path such as `/usr/bin` isn't one. */
export const leadingCommand = (message: string): string | undefined =>
  /^\/([^\s/]+)(?=\s|$)/.exec(message)?.[1]

/** The commands after which the agent no longer has the conversation. */
const CLEARING = new Set(['clear', 'reset', 'new'])

export const clearsConversation = (message: string) => CLEARING.has(leadingCommand(message) ?? '')

/**
 * The events after the last message that cleared the conversation: what the agent still has.
 * All of them when nothing has. Reverted messages don't count.
 */
export function sinceCleared<
  E extends { type: string; state?: unknown; message?: unknown; revertedAt?: unknown },
>(events: readonly E[]): readonly E[] {
  const at = events.findLastIndex(
    (event) =>
      event.type === 'userMessage' &&
      event.state === 'sent' &&
      !event.revertedAt &&
      typeof event.message === 'string' &&
      clearsConversation(event.message),
  )
  return at === -1 ? events : events.slice(at + 1)
}

export const slashCommands = {
  /** The commands a workspace's chats have, or those a new workspace of a repository would. */
  list: {
    input: z.union([z.object({ workspaceId: z.string() }), z.object({ repoId: z.string() })]),
    output: z.object({ commands: z.array(SlashCommand) }),
  },
}
