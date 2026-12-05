import type { EffortLevel } from './agent-runner.ts'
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

/** A model's name for people: its label, or its id when it isn't one of ours. */
export const claudeModelLabel = (id: string): string =>
  CLAUDE_MODELS.find((model) => model.id === id)?.label ?? id

/**
 * The secret holding an Anthropic API key (Settings). When set, Claude Code uses it instead of
 * the user's own Claude Code login.
 */
export const ANTHROPIC_API_KEY_SECRET = 'anthropic.apiKey'
