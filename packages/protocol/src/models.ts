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

/** A model's name for people: its label, or its id when it isn't one of ours. */
export const claudeModelLabel = (id: string): string =>
  CLAUDE_MODELS.find((model) => model.id === id)?.label ?? id

/**
 * The secret holding an Anthropic API key (Settings). When set, Claude Code uses it instead of
 * the user's own Claude Code login.
 */
export const ANTHROPIC_API_KEY_SECRET = 'anthropic.apiKey'
