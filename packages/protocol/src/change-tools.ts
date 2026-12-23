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
  ReportBreakingChange: {
    reason: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .describe('Why your part can’t work without another: what breaks, and when.'),
    releaseFirst: workspace
      .optional()
      .describe('The workspace that has to be released before yours, if one does.'),
    workspace: workspace
      .optional()
      .describe('Coordinator only: the workspace whose part can’t work alone. Yours otherwise.'),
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
    'ReportBreakingChange',
    'UpdateNotes',
  ],
  /** Any other chat about the change: it only reads. */
  context: ['ReadChange', 'ReadWorkspaceDiff'],
  /** A workspace's agent in a change of several: it reads, and asks before messaging another. */
  workspace: ['ReadChange', 'MessageWorkspace', 'ReportBreakingChange'],
} as const satisfies Record<string, readonly ChangeToolName[]>
export type ChangeChatRole = keyof typeof CHANGE_TOOLS_FOR

/**
 * Ways to release a part that can't work alone, safely, as the notice suggests them to the
 * user: the first that fits.
 */
export const SAFE_RELEASE_APPROACHES = [
  'Add the new alongside the old, release the part that adds it, then the part that uses it, and remove the old later.',
  'Put the new behaviour behind a flag or a default that stays off until every part is released.',
  'Release the parts in the order given, with a staged rollout if the system is large.',
  'If the old and new can’t both run, plan a short maintenance window, or put the service into maintenance mode while they are released together.',
] as const
