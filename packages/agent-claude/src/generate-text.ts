import { type Options, query as sdkQuery } from '@anthropic-ai/claude-agent-sdk'

export interface GenerateTextOptions {
  prompt: string
  systemPrompt: string
  /** A small, quick model; the default is Haiku. */
  model?: string
  cwd: string
  executablePath?: string
  env?: Record<string, string>
  /** Tests: the SDK's `query`. */
  query?: typeof sdkQuery
  /** Gives up after this long (default 60 s). */
  timeoutMs?: number
}

/**
 * One short answer from Claude, with no tools, no settings or plugins and no saved session:
 * for small jobs like naming a branch. Throws when Claude Code reports an error.
 */
export async function generateText({
  prompt,
  systemPrompt,
  model = 'claude-haiku-5-5',
  cwd,
  executablePath,
  env,
  query = sdkQuery,
  timeoutMs = 60_000,
}: GenerateTextOptions): Promise<string> {
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), timeoutMs)
  const options: Options = {
    cwd,
    model,
    systemPrompt,
    tools: [],
    settingSources: [],
    maxTurns: 1,
    persistSession: false,
    pathToClaudeCodeExecutable: executablePath,
    env,
    abortController,
  }
  try {
    for await (const message of query({ prompt, options })) {
      if (message.type !== 'result') continue
      if (message.subtype === 'success' && !message.is_error) return message.result
      throw new Error(
        message.subtype === 'success' ? message.result : `Claude Code stopped: ${message.subtype}`,
      )
    }
    throw new Error('Claude Code ended without an answer.')
  } finally {
    clearTimeout(timer)
  }
}
