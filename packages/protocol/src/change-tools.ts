import { z } from 'zod'

/**
 * The tools of a chat about a change, and of a workspace's agent in a change of several: on
 * the same `batonstand` MCP server as the session tools.
 */

const workspace = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe('A workspace of this change: its repository’s name, as ReadChange lists it.')

export const changeToolInputs = {
  ReadChange: {},
  ReadWorkspaceDiff: {
    workspace,
    stat: z.boolean().optional().describe('Only which files changed and by how much.'),
    file: z.string().trim().min(1).max(4096).optional().describe('One file’s diff only.'),
  },
  MessageWorkspace: {
    workspace,
    message: z.string().trim().min(1).max(100_000),
  },
  WaitForWorkspaces: {
    workspaces: z.array(workspace).min(1).max(20).optional().describe('All of them when left out.'),
    timeoutSeconds: z.int().min(0).max(50).optional(),
  },
  UpdateNotes: {
    text: z
      .string()
      .max(1024 * 1024)
      .describe('The whole of the notes, as they should be now.'),
  },
} satisfies Record<string, z.ZodRawShape>

export type ChangeToolName = keyof typeof changeToolInputs
export type ChangeToolInput<N extends ChangeToolName> = z.infer<
  z.ZodObject<(typeof changeToolInputs)[N]>
>

/** Which tools each kind of chat gets. */
export const CHANGE_TOOLS_FOR = {
  /** The change's coordinator: reads everything, writes the notes, messages the agents. */
  coordinator: [
    'ReadChange',
    'ReadWorkspaceDiff',
    'MessageWorkspace',
    'WaitForWorkspaces',
    'UpdateNotes',
  ],
  /** Any other chat about the change: it only reads. */
  context: ['ReadChange', 'ReadWorkspaceDiff'],
  /** A workspace's agent in a change of several: it reads, and asks before messaging another. */
  workspace: ['ReadChange', 'MessageWorkspace'],
} as const satisfies Record<string, readonly ChangeToolName[]>
export type ChangeChatRole = keyof typeof CHANGE_TOOLS_FOR
