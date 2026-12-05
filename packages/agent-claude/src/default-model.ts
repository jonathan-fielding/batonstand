import { type SDKUserMessage, query as sdkQuery } from '@anthropic-ai/claude-agent-sdk'
import { AsyncQueue } from './async-queue.ts'

export interface DefaultModelOptions {
  /** Where Claude Code starts; only the user's own settings apply. */
  cwd: string
  env?: Record<string, string>
  /** The `claude` binary; the SDK's own lookup when unset. */
  executablePath?: string
  /** The SDK's `query`; tests pass a fake one. */
  query?: typeof sdkQuery
  /** The longest to wait for Claude Code to start. */
  timeoutMs?: number
}

/**
 * The model Claude Code uses when none is chosen, such as "claude-opus-5-5": it comes from the
 * user's settings and account. Claude Code is started and asked, sent no message, so no model
 * is called. Undefined when Claude Code doesn't say.
 */
export async function defaultModel({
  cwd,
  env,
  executablePath,
  query = sdkQuery,
  timeoutMs = 30_000,
}: DefaultModelOptions): Promise<string | undefined> {
  const input = new AsyncQueue<SDKUserMessage>()
  const run = query({
    prompt: input,
    options: {
      cwd,
      env,
      pathToClaudeCodeExecutable: executablePath,
      settingSources: ['user'],
      persistSession: false,
    },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const ask = async () => {
    const init = await run.initializationResult()
    // The model it would use now, the user's settings included. The model list's "default"
    // entry leaves those out, so it only stands in when Claude Code can't say.
    const current = await run.getContextUsage({ detail: 'summary' }).then(
      (usage) => usage.model,
      () => undefined,
    )
    return current || init.models.find((model) => model.value === 'default')?.resolvedModel
  }
  try {
    return await Promise.race([
      ask(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Claude Code took too long to start.')),
          timeoutMs,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
    input.end()
    run.close()
  }
}
