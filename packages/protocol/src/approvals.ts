import { z } from 'zod'

/** Setting ("Claude Code tool approvals"): ask before tools that change things. Off by default. */
export const CLAUDE_TOOL_APPROVALS_SETTING = 'agent.claudeToolApprovals'

/** Setting ("General preferences"): the user's instructions for agents, added to each chat's first message. */
export const GENERAL_PROMPT_SETTING = 'agent.generalPrompt'

/** The tools that edit files: sandboxed to the workspace. */
export const EDIT_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'] as const

/**
 * What the user can answer a tool approval with:
 * - `allow` / `deny`: this call only;
 * - `allow_edits_for_session`: this call, and edit tools for the rest of the session;
 * - `allow_with_permissions`: this call, plus Claude Code's own suggestions for the session;
 * - `always_allow`: this call, and an allow rule in Claude Code's local settings: the repository's
 *   `.claude/settings.local.json`, shared by its workspaces (Claude Code puts a worktree's there).
 */
export const APPROVAL_DECISIONS = [
  'allow',
  'deny',
  'allow_edits_for_session',
  'allow_with_permissions',
  'always_allow',
] as const
export const ApprovalDecision = z.enum(APPROVAL_DECISIONS)
export type ApprovalDecision = z.infer<typeof ApprovalDecision>

/** One AskUserQuestion question (Claude Code's tool input). */
export const AgentQuestion = z.object({
  question: z.string(),
  header: z.string().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
  multiSelect: z.boolean().optional(),
})
export type AgentQuestion = z.infer<typeof AgentQuestion>

/**
 * Something waiting for the user: a tool call to approve (`tool`), a plan to
 * approve or give feedback on (`plan`, ExitPlanMode), or questions to answer (`question`,
 * AskUserQuestion).
 */
export const ApprovalRequest = z.object({
  kind: z.enum(['tool', 'plan', 'question']),
  requestId: z.string(),
  toolName: z.string(),
  input: z.json(),
  /** The tool use this is for, to match it to its card in the transcript. */
  toolUseId: z.string().optional(),
  /** An edit tool: "allow edits for this session" applies. */
  isEdit: z.boolean(),
  /** The rule "always allow" would save, such as `Bash(npm test)`, if there is one. */
  alwaysAllowRule: z.string().optional(),
  /** Claude Code suggested session permissions ("allow for this session" applies). */
  hasSessionSuggestions: z.boolean(),
  /** Why it's being asked, where that isn't the usual reason. */
  note: z.string().optional(),
  /** `plan`: the proposed plan, in Markdown. */
  plan: z.string().optional(),
  /** `question`: what the agent asks. */
  questions: z.array(AgentQuestion).optional(),
})
export type ApprovalRequest = z.infer<typeof ApprovalRequest>

/** The user's answer to a request, by its kind. */
export const ApprovalResponse = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tool'), decision: ApprovalDecision }),
  /** Approve the plan, or send feedback to revise it. */
  z.object({
    kind: z.literal('plan'),
    approved: z.boolean(),
    feedback: z.string().max(100_000).optional(),
  }),
  /** Answers by question text (multi-select joined with ", "); null when not answered. */
  z.object({
    kind: z.literal('question'),
    answers: z.record(z.string(), z.string().max(100_000)).nullable(),
  }),
])
export type ApprovalResponse = z.infer<typeof ApprovalResponse>

/** What a request gets when nobody answers it (the turn stopped or ended). */
export function abandonedResponse(kind: ApprovalRequest['kind']): ApprovalResponse {
  if (kind === 'plan') return { kind: 'plan', approved: false }
  if (kind === 'question') return { kind: 'question', answers: null }
  return { kind: 'tool', decision: 'deny' }
}

const FEEDBACK_START = 'The user reviewed the plan and wants changes before you start:\n\n'
const FEEDBACK_END =
  '\n\nRevise the plan to address this, then present the revised plan with ExitPlanMode. ' +
  'Stay in plan mode: don’t make any changes yet.'

/** What the agent is told when the user sends feedback on its plan (ExitPlanMode denied). */
export function planFeedbackMessage(feedback: string): string {
  return `${FEEDBACK_START}${feedback.trim()}${FEEDBACK_END}`
}

/** The user's feedback in such a message, for the plan card; undefined for other text. */
export function readPlanFeedback(text: string): string | undefined {
  if (!text.startsWith(FEEDBACK_START) || !text.endsWith(FEEDBACK_END)) return undefined
  return text.slice(FEEDBACK_START.length, text.length - FEEDBACK_END.length)
}
