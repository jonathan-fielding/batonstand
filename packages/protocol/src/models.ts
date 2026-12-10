import type { AgentType, EffortLevel } from './agent-runner.ts'
import type { SessionEvent } from './session-events.ts'

/**
 * The models and effort levels the composer offers for Claude Code (the
 * agent/model picker). Leaving the model unset uses Claude Code's own default.
 */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export interface ModelOption {
  id: string
  label: string
}

export const CLAUDE_MODELS: readonly ModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
]

/**
 * The model Claude Code uses when none is chosen, as it last reported at the start of a session
 * (it comes from the user's own Claude Code settings and account). Unset until one has run.
 */
export const CLAUDE_DEFAULT_MODEL_SETTING = 'claude.defaultModel'

/** Settings → Chat: the model new chats start with. Unset or empty: Claude Code's own. */
export const NEW_CHAT_MODEL_SETTING = 'chat.newChatModel'
/** Settings → Chat: the effort new chats start with. Unset or empty: Claude Code's own. */
export const NEW_CHAT_EFFORT_SETTING = 'chat.newChatEffort'
/** Settings → Chat: new chats start in plan mode. Off when unset. */
export const NEW_CHAT_PLAN_SETTING = 'chat.newChatPlan'

/** The agents a chat can have, as Settings names them. */
export const AGENT_TYPES = ['claude', 'copilot'] as const satisfies readonly AgentType[]

export const AGENT_LABELS: Record<AgentType, string> = {
  claude: 'Claude Code',
  copilot: 'GitHub Copilot',
}

/** Settings → Chat: the agent new chats start with. Unset: Claude Code. */
export const NEW_CHAT_AGENT_SETTING = 'chat.newChatAgent'

/** Whether `agent` is one of ours, for a value stored or sent by someone. */
export const isAgentType = (agent: unknown): agent is AgentType =>
  AGENT_TYPES.some((type) => type === agent)

/** The model and effort a message is sent with; whatever is unset is Claude Code's own. */
export interface ChatChoice {
  model?: string
  effort?: EffortLevel
}

/** What new chats start with, from the two settings as stored. */
export function newChatChoice(model: unknown, effort: unknown): ChatChoice {
  const level = EFFORT_LEVELS.find((one) => one === effort)
  return {
    ...(typeof model === 'string' && model && { model }),
    ...(level && { effort: level }),
  }
}

/**
 * What a chat's next message goes with when the user hasn't picked anything for it: what its
 * latest message that named a model or effort asked for. A chat with nothing said starts with
 * the model it was made with, else what new chats start with.
 */
export function chatChoice(
  events: readonly (SessionEvent & { revertedAt?: number | null })[],
  sessionModel: string | null | undefined,
  forNew: ChatChoice,
): ChatChoice {
  const said = events.flatMap((e) => (e.type === 'userMessage' && !e.revertedAt ? [e] : []))
  if (said.length === 0) return { ...forNew, ...(sessionModel && { model: sessionModel }) }
  const asked = said.findLast((e) => e.model || e.effort)
  return {
    ...(asked?.model && { model: asked.model }),
    ...(asked?.effort && { effort: asked.effort }),
  }
}

/**
 * The models the user's Copilot account offers (they differ by plan), as `copilot.models` says;
 * `problem` is why there are none, such as Copilot not being installed.
 */
export interface CopilotModels {
  models: ModelOption[]
  problem: string | null
  /** Where the Copilot CLI was found, or null when it wasn't. */
  executable: string | null
}

/**
 * Settings → GitHub Copilot: the ids of Copilot models the user has turned off for the model
 * pickers. A list of what's off, so a model the account gains later shows without a visit.
 */
export const COPILOT_HIDDEN_MODELS_SETTING = 'copilot.hiddenModels'

/** `models` without the ones in `hidden`. */
export const shownCopilotModels = (
  models: readonly ModelOption[],
  hidden: readonly string[],
): ModelOption[] => models.filter((model) => !hidden.includes(model.id))

/** A model's name for people: its label, or its id when it isn't one of ours. */
export const claudeModelLabel = (id: string): string =>
  CLAUDE_MODELS.find((model) => model.id === id)?.label ?? id

/**
 * The secret holding an Anthropic API key (Settings). When set, Claude Code uses it instead of
 * the user's own Claude Code login.
 */
export const ANTHROPIC_API_KEY_SECRET = 'anthropic.apiKey'
