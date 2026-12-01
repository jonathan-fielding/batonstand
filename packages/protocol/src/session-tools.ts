import { z } from 'zod'

/**
 * The tools every chat's agent gets, from an MCP server named
 * `batonstand`: their inputs, shared by the server and its contract tests. Claude sees them as
 * `mcp__batonstand__<name>`.
 */
export const SESSION_TOOLS_SERVER = 'batonstand'

/** Whether agents get GetDiffComments, to read review comments themselves. On by default. */
export const DIFF_COMMENTS_TOOL_SETTING = 'agent.diffCommentsTool'

const path = z.string().trim().min(1).max(4096)

export const sessionToolInputs = {
  NotifyUser: {
    message: z.string().trim().min(1).max(300).describe('One short sentence: what needs the user.'),
  },
  GetWorkspaceDiff: {
    file: path.optional().describe('A file, absolute or relative to the workspace: its diff only.'),
    stat: z.boolean().optional().describe('Only which files changed and by how much.'),
  },
  GetDiffComments: {
    file: path.optional().describe('Only comments on this file (relative to the workspace).'),
  },
  DiffComment: {
    comments: z
      .array(
        z.object({
          file: path.describe('Relative to the workspace.'),
          lineNumber: z.int().min(1).describe('A line of the file as it is now.'),
          body: z.string().trim().min(1).max(16_000),
        }),
      )
      .min(1)
      .max(50),
  },
  GetTerminalOutput: {
    source: z
      .enum(['auto', 'run_script', 'terminal', 'spotlight'])
      .optional()
      .describe('auto: whatever is running, the run script first.'),
    maxLines: z.int().min(1).max(10_000).optional(),
  },
  SetTargetBranch: {
    targetBranch: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .describe('A branch name without the remote, such as main.'),
    repository: z
      .string()
      .max(255)
      .optional()
      .describe('In a project’s workspace, the folder of the repository it’s for.'),
  },
} satisfies Record<string, z.ZodRawShape>

export type SessionToolName = keyof typeof sessionToolInputs
export type SessionToolInput<N extends SessionToolName> = z.infer<
  z.ZodObject<(typeof sessionToolInputs)[N]>
>
