import {
  type McpServerConfig,
  type McpServerStatus,
  type Query,
  type SDKUserMessage,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk'
import { AsyncQueue } from './async-queue.ts'

/**
 * Asking Claude Code about MCP servers without asking a model anything: whether they connect,
 * and signing in to those that use OAuth. Claude Code keeps the sign-ins, so a chat's session
 * finds the ones made here.
 */

/** A server reached over the network. */
export interface RemoteMcpServer {
  type: 'http' | 'sse'
  url: string
  headers?: Record<string, string>
}

export interface McpSessionOptions {
  /** Where Claude Code starts; its user settings, and their servers, apply anywhere. */
  cwd: string
  env?: Record<string, string>
  /** The `claude` binary; the SDK's own lookup when unset. */
  executablePath?: string
  /** The servers to add to Claude Code's own. Their headers go over stdin. */
  servers: Record<string, McpServerConfig>
  /** The SDK's `query`; tests pass a recorded one. */
  query?: typeof sdkQuery
  /** Gives up. */
  signal?: AbortSignal
  /** How often the state is asked for while waiting. */
  pollMs?: number
}

/** The longest a server is given to connect before it's reported as it is. */
const SETTLE_MS = 30_000
/** The shortest: Claude Code's own servers may not be listed at first. */
const FIRST_LOOK_MS = 2_000
const SIGN_IN_MS = 5 * 60_000

/** The control requests behind these, which the SDK has but doesn't declare. */
type SignInQuery = Query & {
  mcpAuthenticate?(server: string): Promise<{ authUrl?: string; requiresUserAction?: boolean }>
  mcpClearAuth?(server: string): Promise<unknown>
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Runs `use` with a Claude Code session that's sent no message, and ends it afterwards. Fails
 * if Claude Code stops first, the signal aborts or `withinMs` passes.
 */
async function withSession<T>(
  { cwd, env, executablePath, servers, query = sdkQuery, signal }: McpSessionOptions,
  withinMs: number,
  use: (run: SignInQuery, over: () => boolean) => Promise<T>,
): Promise<T> {
  signal?.throwIfAborted()
  const input = new AsyncQueue<SDKUserMessage>()
  const said: string[] = []
  const run = query({
    prompt: input,
    options: {
      cwd,
      env,
      pathToClaudeCodeExecutable: executablePath,
      settingSources: ['user'],
      persistSession: false,
      mcpServers: servers,
      mcpServersDelivery: 'initialize',
      stderr: (line) => said.push(line.trim()),
    },
  })
  let over = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    const why = () => said.filter(Boolean).slice(-3).join(' ')
    void (async () => {
      for await (const _ of run) {
        // Nothing is asked of it, so what it says doesn't matter.
      }
    })().then(
      () => reject(new Error(`Claude Code stopped. ${why()}`.trim())),
      (error: Error) => reject(new Error(`Claude Code stopped: ${error.message} ${why()}`.trim())),
    )
    timer = setTimeout(() => reject(new Error('Claude Code took too long to answer.')), withinMs)
    onAbort = () => reject(signal?.reason ?? new Error('Cancelled'))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([use(run, () => over), stopped])
  } finally {
    over = true
    clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    input.end()
    run.close()
  }
}

/** The servers' states once none of those asked for is still connecting. */
async function settled(
  run: Query,
  names: readonly string[],
  { pollMs = 500, over }: { pollMs?: number; over: () => boolean },
): Promise<McpServerStatus[]> {
  const started = Date.now()
  for (;;) {
    const statuses = await run.mcpServerStatus()
    const waited = Date.now() - started
    const listed = names.every((name) => statuses.some((status) => status.name === name))
    const done = listed && statuses.every((status) => status.status !== 'pending')
    if ((done && waited >= Math.min(FIRST_LOOK_MS, pollMs * 4)) || waited >= SETTLE_MS || over()) {
      return statuses
    }
    await wait(pollMs)
  }
}

/** How every server Claude Code knows of answers: those given and its own. */
export function mcpStatuses(options: McpSessionOptions): Promise<McpServerStatus[]> {
  return withSession(options, SETTLE_MS + 30_000, (run, over) =>
    settled(run, Object.keys(options.servers), { pollMs: options.pollMs, over }),
  )
}

const unsupported = () =>
  new Error(
    'This version of Claude Code can’t sign in from here. Add the server with “claude mcp ' +
      'add” and sign in with “claude mcp login” instead.',
  )

/**
 * Signs in to one of `servers`: `onUrl` gets the page where the user approves it. Resolves
 * once the server is connected.
 */
export function mcpSignIn(
  options: McpSessionOptions & { name: string; onUrl: (url: string) => void },
): Promise<void> {
  const { name, onUrl, pollMs = 1000 } = options
  return withSession(options, SIGN_IN_MS, async (run, over) => {
    const find = (statuses: McpServerStatus[]) => statuses.find((status) => status.name === name)
    const before = find(await settled(run, [name], { pollMs: options.pollMs, over }))
    if (before?.status === 'connected') return
    if (!run.mcpAuthenticate) throw unsupported()
    const answer = await run.mcpAuthenticate(name)
    if (answer.requiresUserAction) {
      if (!answer.authUrl) throw unsupported()
      onUrl(answer.authUrl)
    }
    // Claude Code connects again by itself once the user has approved.
    while (!over()) {
      const now = find(await run.mcpServerStatus())
      if (now?.status === 'connected') return
      if (now?.status === 'failed') throw new Error(now.error ?? 'The server couldn’t connect.')
      await wait(pollMs)
    }
  })
}

/** Forgets the sign-in to one of `servers`. */
export function mcpSignOut(options: McpSessionOptions & { name: string }): Promise<void> {
  return withSession(options, SETTLE_MS + 30_000, async (run, over) => {
    await settled(run, [options.name], { pollMs: options.pollMs, over })
    if (!run.mcpClearAuth) throw unsupported()
    await run.mcpClearAuth(options.name)
  })
}
