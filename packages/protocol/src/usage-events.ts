import { z } from 'zod'
import { ErrorCode } from './errors.ts'
import { McpServerName } from './mcp.ts'

/**
 * How the app is used, as extensions allowed to count it hear of it. Every payload is closed:
 * choices from fixed lists, switches and bounded numbers, with nothing the user wrote and no
 * file, path, branch or repository. The one exception is an MCP server's name, which the user
 * turns on for that server.
 */

/** Which chat, as a code that only means something on this Mac. */
const ChatKey = z.string().regex(/^[0-9a-f]{32}$/)
/** Which change, as a code made like a chat's: it means nothing off this Mac. */
const ChangeCode = z.string().regex(/^[0-9a-f]{32}$/)
const Count = z.int().min(0).max(1_000_000)

export const MODEL_FAMILIES = ['default', 'opus', 'sonnet', 'haiku', 'fable', 'other'] as const
export type ModelFamily = (typeof MODEL_FAMILIES)[number]

/** The family of a model's id: the id itself may be anything the user typed. */
export function modelFamily(model: string | null | undefined): ModelFamily {
  if (!model) return 'default'
  const family = /^claude-(opus|sonnet|haiku|fable)-[0-9-]+$/.exec(model)?.[1]
  return (family as ModelFamily | undefined) ?? 'other'
}

const BUILT_IN_TOOLS = [
  'Agent',
  'AskUserQuestion',
  'Bash',
  'BashOutput',
  'Edit',
  'ExitPlanMode',
  'Glob',
  'Grep',
  'KillShell',
  'MultiEdit',
  'NotebookEdit',
  'Read',
  'Skill',
  'Task',
  'TodoWrite',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Write',
] as const

/** A built-in tool of the agent's, or the kind of any other. */
export const USAGE_TOOLS = [...BUILT_IN_TOOLS, 'builtin-other', 'app', 'extension', 'mcp'] as const
export const UsageTool = z.enum(USAGE_TOOLS)
export type UsageTool = z.infer<typeof UsageTool>

export const builtInTool = (name: string): UsageTool =>
  (BUILT_IN_TOOLS as readonly string[]).includes(name) ? (name as UsageTool) : 'builtin-other'

/** The parts of the app a window says were used. */
export const USAGE_SURFACES = [
  'find',
  'fold',
  'slashMenu',
  'commandPalette',
  'settings',
  'artifacts',
  'board',
  'extensionPage',
  'extensionCommand',
] as const
export const UsageSurface = z.enum(USAGE_SURFACES)
export type UsageSurface = z.infer<typeof UsageSurface>

export const USAGE_AREAS = ['agent', 'git', 'github', 'extension', 'app'] as const

const tool = { tool: UsageTool, mcpServer: McpServerName.optional() }

export const UsageEvents = {
  'usage.launch': z.strictObject({
    version: z
      .string()
      .max(40)
      .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/),
    platform: z.enum(['darwin', 'linux', 'win32', 'other']),
    extensionsOn: Count,
  }),
  'usage.chat.started': z.strictObject({
    chatKey: ChatKey,
    model: z.enum(MODEL_FAMILIES),
    /** The change the chat belongs to, if it does. */
    changeCode: ChangeCode.optional(),
  }),
  'usage.message.sent': z.strictObject({
    chatKey: ChatKey,
    source: z.enum(['user', 'extension', 'agent']),
    mode: z.enum(['normal', 'queue', 'steer']),
    planMode: z.boolean(),
  }),
  'usage.turn.finished': z.strictObject({
    chatKey: ChatKey,
    model: z.enum(MODEL_FAMILIES),
    durationMs: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    toolCalls: Count,
    approvalsAsked: Count,
    approvalsDenied: Count,
    outcome: z.enum(['completed', 'stopped', 'error', 'usageLimit']),
    changeCode: ChangeCode.optional(),
  }),
  'usage.tool.used': z.strictObject({ chatKey: ChatKey, ...tool }),
  'usage.approval.decided': z.strictObject({
    ...tool,
    decision: z.enum(['allow', 'deny']),
    scope: z.enum(['once', 'session', 'always']),
  }),
  'usage.workspace.changed': z.strictObject({
    action: z.enum(['created', 'archived', 'removed']),
    /** Always a repository's, kept for extensions that read it. */
    kind: z.enum(['repository']),
  }),
  'usage.change.created': z.strictObject({
    changeCode: ChangeCode,
    workspaces: Count,
    repositories: Count,
    /** It is for a ticket. */
    fromTicket: z.boolean(),
  }),
  'usage.change.workspace': z.strictObject({
    changeCode: ChangeCode,
    action: z.enum(['added', 'removed']),
  }),
  /** The coordinator's agent sent a message to a workspace's agent. */
  'usage.change.message': z.strictObject({ changeCode: ChangeCode }),
  /** All the change's pull requests are open, or all are merged, this long after it began. */
  'usage.change.shipped': z.strictObject({
    changeCode: ChangeCode,
    stage: z.enum(['open', 'merged']),
    durationMs: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    /** Parts were flagged as unable to work alone. */
    breaking: z.boolean(),
  }),
  'usage.change.archived': z.strictObject({ changeCode: ChangeCode }),
  'usage.pullRequest': z.strictObject({ state: z.enum(['opened', 'merged']) }),
  'usage.ui.used': z.strictObject({ surface: UsageSurface }),
  'usage.error': z.strictObject({ area: z.enum(USAGE_AREAS), code: ErrorCode }),
  'usage.plugin.changed': z.strictObject({
    kind: z.enum(['theme', 'extension']),
    action: z.enum(['installed', 'updated', 'removed', 'enabled', 'disabled']),
  }),
}

export type UsageEventName = keyof typeof UsageEvents
export type UsageEvent<N extends UsageEventName> = z.infer<(typeof UsageEvents)[N]>
export const USAGE_EVENT_NAMES = Object.keys(UsageEvents) as UsageEventName[]

export const usageCommands = {
  /** A window says a part of the app was used. */
  report: { input: z.strictObject({ surface: UsageSurface }), output: z.object({}) },
}
