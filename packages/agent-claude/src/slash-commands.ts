import {
  type McpServerConfig,
  type SDKUserMessage,
  type SlashCommand as SdkCommand,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk'
import type { SlashCommand } from '@batonstand/protocol'
import { AsyncQueue } from './async-queue.ts'

export interface SlashCommandOptions {
  /** Where Claude Code starts: its project's commands and skills are listed. */
  cwd: string
  env?: Record<string, string>
  /** The `claude` binary; the SDK's own lookup when unset. */
  executablePath?: string
  /** Servers a chat there is given besides Claude Code's own. Their headers go over stdin. */
  servers?: Record<string, McpServerConfig>
  /** The SDK's `query`; tests pass a fake one. */
  query?: typeof sdkQuery
  /** The longest to wait for Claude Code to start. */
  timeoutMs?: number
}

/**
 * Claude Code's own commands with no use here: the app chooses the model and effort, keeps its
 * own settings and names its chats; `color` and `focus` change how a terminal looks,
 * `heapdump` is for debugging Claude Code, and `extra-usage` is the old name of `usage-credits`.
 * `loop` and `batch` carry on after their turn, which the app doesn't show yet.
 */
const NO_USE = new Set([
  'model',
  'effort',
  'config',
  'color',
  'focus',
  'rename',
  'heapdump',
  'extra-usage',
  'loop',
  'batch',
])

/** Those, Claude Code's own plumbing, and commands it only keeps to say they've gone. */
const hidden = ({ name, description, builtin }: SdkCommand) =>
  (builtin && NO_USE.has(name)) ||
  name.startsWith('__') ||
  name === 'workflow-launch-exec' ||
  description.startsWith('(removed)')

/**
 * The commands as they're offered. Where one of Claude Code's own shares its name with
 * another's, `/name` runs its own, so only that one is listed.
 */
export function offeredCommands(commands: readonly SdkCommand[]): SlashCommand[] {
  const byName = new Map<string, SdkCommand>()
  for (const command of commands) {
    if (hidden(command)) continue
    if (!byName.has(command.name) || command.builtin) byName.set(command.name, command)
  }
  return [...byName.values()].map(({ name, description, argumentHint, aliases }) => ({
    name,
    description,
    argumentHint,
    ...(aliases?.length && { aliases }),
  }))
}

/**
 * The `/` commands Claude Code has in `cwd`. It's started and asked, sent no message, so no
 * model is called, and its hooks don't run.
 */
export async function slashCommands({
  cwd,
  env,
  executablePath,
  servers,
  query = sdkQuery,
  timeoutMs = 30_000,
}: SlashCommandOptions): Promise<SlashCommand[]> {
  const input = new AsyncQueue<SDKUserMessage>()
  const run = query({
    prompt: input,
    options: {
      cwd,
      env,
      pathToClaudeCodeExecutable: executablePath,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: ['user', 'project', 'local'],
      settings: { disableAllHooks: true },
      persistSession: false,
      ...(servers &&
        Object.keys(servers).length > 0 && {
          mcpServers: servers,
          mcpServersDelivery: 'initialize' as const,
        }),
    },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return offeredCommands(
      await Promise.race([
        run.supportedCommands(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Claude Code took too long to start.')),
            timeoutMs,
          )
        }),
      ]),
    )
  } finally {
    clearTimeout(timer)
    input.end()
    run.close()
  }
}
