import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  CLAUDE_NOT_INSTALLED,
  ClaudeRunner,
  type ClaudeRunnerOptions,
  defaultModel,
  findInstalledClaude,
  generateText,
  isExecutableFile,
  type RecordedTurn,
  type RemoteMcpServer,
  recordedQuery,
  type ServerTool,
  serverTools,
  slashCommands,
  toolServer,
} from '@batonstand/agent-claude'
import {
  COPILOT_NOT_INSTALLED,
  type CopilotModel,
  CopilotRunner,
  type CopilotRunnerOptions,
  copilotModels,
  findInstalledCopilot,
} from '@batonstand/agent-copilot'
import type { Logger } from '@batonstand/logger'
import {
  ANTHROPIC_API_KEY_SECRET,
  agentToolShape,
  type ChangeChatRole,
  type CopilotModels,
  ProtocolError,
  SESSION_TOOLS_SERVER,
} from '@batonstand/protocol'
import { type ArtifactToolHandlers, artifactServerTools } from '../artifacts/tools.ts'
import { type ChangeToolHandlers, changeServerTools } from '../changes/tools.ts'
import type { Database } from '../db/index.ts'
import type { OfferedTools } from '../extensions/manager.ts'
import type { GitHubProcessEnv } from '../github/process-env.ts'
import { type Browser, browserServerTools } from '../preview/tools.ts'
import type { Secrets } from '../secrets.ts'
import { workspaceEnv } from '../workspaces/setup.ts'
import { loginShellEnv } from '../workspaces/shell-env.ts'
import {
  ASKING_TOOL_NAMES,
  type ControlToolHandlers,
  controlServerTools,
  createRateLimiter,
} from './control-tools.ts'
import type { GenerateText } from './naming.ts'
import type { RunnerFactory } from './service.ts'
import { type SessionToolHandlers, sessionServerTools } from './session-tools.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

/**
 * The Claude Code to run: the path chosen in Settings → Advanced, when there is one, else the
 * one found on the PATH. A chosen path that can't be run is an error, not a quiet fallback.
 */
export function locateClaude(
  env: Record<string, string | undefined>,
  chosen: string | undefined,
): string | undefined {
  if (!chosen) return findInstalledClaude(env)
  if (!isExecutableFile(chosen)) {
    throw new ProtocolError(
      'agent_unavailable',
      `The Claude Code chosen in Settings → Advanced (${chosen}) can’t be run. Check the path, or clear it to use the one found on your PATH.`,
    )
  }
  return chosen
}

export interface RunnerFactoryOptions {
  /** The Claude Code path chosen in Settings → Advanced, read each time one is started. */
  claudeExecutable?: () => string | undefined
  agentLog?: Logger
  /** Where the Anthropic API key from Settings lives, if one is set. */
  secrets?: Pick<Secrets, 'get'>
  /** Whether "Claude Code tool approvals" is on, read when a runner starts. */
  toolApprovals?: () => boolean
  /** The GitHub Copilot CLI to run; the one found on the PATH or where `gh copilot` keeps it. */
  copilotExecutable?: () => string | undefined
  /** Tests: where Copilot's agent comes from, in place of starting `copilot`. */
  copilotConnect?: CopilotRunnerOptions['connect']
  /** Tests: the SDK's `query` to use in place of the real one. */
  query?: ClaudeRunnerOptions['query']
  /**
   * Debug builds' end-to-end tests: replay this recorded session (agent-claude's fixture
   * format) through the real runner instead of starting Claude Code.
   */
  testRecording?: { path: string; delayMs: number }
  /** Gives agents the GitHub token (`GH_TOKEN`, git's credential helper) and the bundled `gh`. */
  githubEnv?: GitHubProcessEnv
  /** The tools every chat gets, once the services they use exist. */
  sessionTools?: () => SessionToolHandlers | undefined
  /** Whether chats get GetDiffComments (a setting, read when a runner starts). */
  diffCommentsTool?: () => boolean
  /**
   * The artifact tools, which every chat gets, in part, while artifacts are
   * on.
   */
  artifactTools?: () => ArtifactToolHandlers | undefined
  /** Whether artifacts are on, read at each call. */
  artifactsEnabled?: () => boolean
  /**
   * The browser tools, given to chats while "Allow agents to use previews" is
   * on when they start.
   */
  browser?: () => Browser | undefined
  /** The user's own MCP servers for a repository's chats, read when a runner starts. */
  userMcpServers?: (repoId: string) => Promise<Record<string, RemoteMcpServer>>
  /** The tools extensions give a repository's chats, read when a runner starts. */
  extensionTools?: (repoId: string) => Promise<OfferedTools[]>
  /** The change tools, for the chats of a change and the agents of a change of several. */
  changeTools?: () => ChangeToolHandlers | undefined
  /** The variables from Settings → Environment for a repository's chats, read when a runner starts. */
  environment?: (repoId: string) => Record<string, string>
  /** The control tools, given to chats while "Allow agents to edit workspaces" is on. */
  controlTools?: () => ControlToolHandlers | undefined
}

/**
 * An API key from Settings wins; otherwise Claude Code uses its own login (or the
 * ANTHROPIC_API_KEY the user's shell sets). The key itself is never logged.
 */
async function addApiKey(
  env: Record<string, string>,
  secrets: Pick<Secrets, 'get'> | undefined,
  log: Logger | undefined,
): Promise<string | undefined> {
  const apiKey = await secrets?.get(ANTHROPIC_API_KEY_SECRET).catch((error: unknown) => {
    log?.warn(`couldn't read the API key from Settings: ${String(error)}`)
    return undefined
  })
  if (apiKey) env.ANTHROPIC_API_KEY = apiKey
  return apiKey
}

/**
 * What to type in a terminal to sign in to Claude Code: the one chats use, by its path when
 * it's known.
 */
export function claudeSignInCommand({ claudeExecutable }: RunnerFactoryOptions) {
  return async () => {
    const path = locateClaude(await loginShellEnv(), claudeExecutable?.())
    const claude = path ? `'${path.replaceAll("'", `'\\''`)}'` : 'claude'
    return `${claude} auth login`
  }
}

/**
 * Short one-off answers from Claude (branch names, titles), signed in the same way as runners.
 * With a test recording there is no Claude Code: names come from the message's first words.
 */
export function claudeTextGenerator({
  agentLog,
  secrets,
  query,
  testRecording,
  claudeExecutable,
}: RunnerFactoryOptions): GenerateText {
  if (testRecording && !query) {
    return async ({ prompt }) => {
      const message = /<message>\n([\s\S]*)\n<\/message>/.exec(prompt)?.[1] ?? ''
      const words = message.split(/\s+/).filter(Boolean).slice(0, 4)
      return `branch: ${words.join('-')}\ntitle: ${words.join(' ')}`
    }
  }
  return async ({ prompt, systemPrompt, cwd, model, timeoutMs }) => {
    const env: Record<string, string> = { ...(await loginShellEnv()) }
    await addApiKey(env, secrets, agentLog)
    const executablePath = query ? undefined : locateClaude(env, claudeExecutable?.())
    if (!query && !executablePath) throw new Error(CLAUDE_NOT_INSTALLED)
    return generateText({
      prompt,
      systemPrompt,
      cwd,
      model,
      timeoutMs,
      env,
      executablePath,
      query,
    })
  }
}

/**
 * Asks Claude Code, signed in as chats are, which model it uses when none is chosen. With a
 * test recording or a fake `query` there is no Claude Code to ask: it isn't known.
 */
export function claudeDefaultModel({
  agentLog,
  secrets,
  query,
  testRecording,
  claudeExecutable,
}: RunnerFactoryOptions) {
  return async (): Promise<string | undefined> => {
    if (query || testRecording) return undefined
    const env: Record<string, string> = { ...(await loginShellEnv()) }
    await addApiKey(env, secrets, agentLog)
    let executablePath: string | undefined
    try {
      executablePath = locateClaude(env, claudeExecutable?.())
    } catch {
      return undefined
    }
    if (!executablePath) return undefined
    return defaultModel({ cwd: homedir(), env, executablePath })
  }
}

/**
 * Asks Claude Code, started as a chat there would be, for its `/` commands. A repository
 * without a workspace is asked about in its own checkout.
 */
export function claudeCommandLister({
  agentLog,
  secrets,
  query,
  testRecording,
  claudeExecutable,
  environment,
  userMcpServers,
}: RunnerFactoryOptions) {
  return async ({ repo, workspace }: { repo: RepoRow; workspace?: WorkspaceRow }) => {
    const env: Record<string, string> = {
      ...(await loginShellEnv()),
      ...environment?.(repo.id),
      ...(workspace && workspaceEnv(repo, workspace)),
    }
    await addApiKey(env, secrets, agentLog)
    const fake = query ?? (testRecording && recordedQuery([], { loop: true }).fake)
    const executablePath = fake ? undefined : locateClaude(env, claudeExecutable?.())
    if (!fake && !executablePath) {
      throw new ProtocolError('agent_unavailable', CLAUDE_NOT_INSTALLED)
    }
    // A workspace still being set up has no folder to ask in yet.
    const cwd = workspace?.state === 'ready' ? workspace.directoryPath : repo.rootPath
    return slashCommands({
      cwd,
      env,
      executablePath,
      servers: await userMcpServers?.(repo.id),
      query: fake,
    })
  }
}

/**
 * Where and how to start Claude Code to ask it about MCP servers: in the home folder, with
 * only the user's own settings. With a test recording there is no Claude Code, and the
 * stand-in connects to the servers itself.
 */
export function claudeProbe({ query, testRecording, claudeExecutable }: RunnerFactoryOptions) {
  return async () => {
    const env: Record<string, string> = { ...(await loginShellEnv()) }
    const fake = query ?? (testRecording && recordedQuery([], { loop: true }).fake)
    const executablePath = fake ? undefined : locateClaude(env, claudeExecutable?.())
    if (!fake && !executablePath) {
      throw new ProtocolError('agent_unavailable', CLAUDE_NOT_INSTALLED)
    }
    return { cwd: homedir(), env, executablePath, query: fake }
  }
}

/**
 * Extensions' tools as MCP servers. They're asked about as the user's own servers' are, and
 * one that changes things every time, with a note saying whose it is.
 */
function extensionServers(
  offered: OfferedTools[],
  caller: { sessionId: string; workspaceId: string },
) {
  /** Tool name → what the user is told when asked. */
  const asking: Record<string, string> = {}
  const servers = Object.fromEntries(
    offered.map(({ server, extension, tools }) => {
      for (const tool of tools.filter((one) => !one.readOnly)) {
        asking[`mcp__${server}__${tool.name}`] =
          `A tool of the extension ${extension} that may change things, so you’re asked each time.`
      }
      return [
        server,
        toolServer(
          server,
          tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input: agentToolShape(tool.inputSchema),
            readOnly: tool.readOnly,
            run: (input: Record<string, unknown>) => tool.run(input, caller),
          })),
        ),
      ]
    }),
  )
  return { servers, asking, names: offered.map((one) => one.extension) }
}

/** A workspace's agent asks the user before it messages another workspace's. */
const ASK_BEFORE_MESSAGING = `mcp__${SESSION_TOOLS_SERVER}__MessageWorkspace`

/**
 * The app's tools with the change tools added, for a chat with a part in a change: none
 * of them when there are none.
 */
function withChangeTools(
  { changeTools }: RunnerFactoryOptions,
  own: ServerTool[] | undefined,
  sessionId: string,
  workspaceId: string | undefined,
  change: { id: string; role: ChangeChatRole } | undefined,
  log: Logger | undefined,
): ServerTool[] | undefined {
  const handlers = change && changeTools?.()
  if (!change || !handlers) return own
  log?.info(`with the change tools, as its ${change.role}`)
  const caller = {
    sessionId,
    changeId: change.id,
    role: change.role,
    ...(workspaceId && { workspaceId }),
  }
  return [...(own ?? []), ...changeServerTools(handlers, caller)]
}

/**
 * The tools every chat gets, whichever agent it has: the session tools, and the artifact,
 * browser and control tools while those are on. Undefined `tools` when the services behind
 * them don't exist yet.
 */
function appTools(
  {
    sessionTools,
    diffCommentsTool,
    controlTools,
    artifactTools,
    artifactsEnabled = () => true,
    browser: browserTools,
  }: RunnerFactoryOptions,
  rateLimit: ReturnType<typeof createRateLimiter>,
  caller: { sessionId: string; workspaceId: string },
  log: Logger | undefined,
): { tools?: ServerTool[]; control?: ControlToolHandlers; browser?: Browser } {
  const handlers = sessionTools?.()
  const control = controlTools?.()
  const artifacts = artifactsEnabled() ? artifactTools?.() : undefined
  const browser = browserTools?.()
  if (control) log?.info('with the control tools')
  const tools = handlers && [
    ...sessionServerTools(handlers, caller, { diffComments: diffCommentsTool?.() ?? true }),
    ...(artifacts
      ? artifactServerTools(artifacts, caller, {
          templateWrites: control !== undefined,
          enabled: artifactsEnabled,
        })
      : []),
    ...(browser ? browserServerTools(browser, caller) : []),
    ...(control ? controlServerTools(control, caller, rateLimit) : []),
  ]
  return { ...(tools && { tools }), ...(control && { control }), ...(browser && { browser }) }
}

/** Claude Code runners for sessions, using the installed `claude`. */
export function claudeRunnerFactory(options: RunnerFactoryOptions): RunnerFactory {
  const {
    agentLog,
    secrets,
    toolApprovals,
    query: testQuery,
    testRecording,
    githubEnv,
    userMcpServers,
    extensionTools,
    environment,
    claudeExecutable,
  } = options
  const rateLimit = createRateLimiter()
  const recorded = testRecording && {
    turns: (JSON.parse(readFileSync(testRecording.path, 'utf8')) as { turns: RecordedTurn[] })
      .turns,
    delayMs: testRecording.delayMs,
  }
  return async (
    { session, cwd, workspace, repo, change, resume, askBeforeWeb, readOnlyDirectories },
    listeners,
  ) => {
    // After a rewind, the conversation carries on from an earlier point, or starts afresh.
    const harnessSession = resume ? resume.sessionId : (session.harnessSessionId ?? undefined)
    const base = {
      ...(await loginShellEnv()),
      ...(repo && environment?.(repo.id)),
      ...(repo && workspace && workspaceEnv(repo, workspace)),
    }
    const env: Record<string, string> = githubEnv ? await githubEnv.forProcess(base) : base
    const log = agentLog?.child(`claude:${session.id.slice(0, 8)}`)
    const apiKey = await addApiKey(env, secrets, log)
    let executablePath: string | undefined
    let query = testQuery
    if (query) {
      // Tests supply the SDK.
    } else if (recorded) {
      query = recordedQuery(recorded.turns, {
        delayMs: recorded.delayMs,
        loop: true,
        freshIds: true,
      }).fake
    } else {
      executablePath = locateClaude(env, claudeExecutable?.())
      if (!executablePath) throw new ProtocolError('agent_unavailable', CLAUDE_NOT_INSTALLED)
    }
    log?.info(
      `starting in ${cwd}` +
        (harnessSession ? `, resuming ${harnessSession}` : '') +
        (resume?.at ? ` at ${resume.at}` : '') +
        `, signing in with ${apiKey ? 'the API key from Settings' : 'Claude Code’s own login'}` +
        (toolApprovals?.() ? ', asking before tool calls' : ''),
    )
    // A chat about a whole change has none of a repository's servers and tools, nor the app's
    // tools, which are all about one workspace.
    const caller = workspace && { sessionId: session.id, workspaceId: workspace.id }
    const { tools: own, control, browser } = caller ? appTools(options, rateLimit, caller, log) : {}
    const tools = withChangeTools(options, own, session.id, workspace?.id, change, log)
    const userServers = (repo && (await userMcpServers?.(repo.id))) ?? {}
    // Their names only: the addresses and headers stay out of the log.
    const names = Object.keys(userServers)
    if (names.length) log?.info(`with the MCP servers ${names.join(', ')}`)
    const theirs = extensionServers(
      (caller && repo && (await extensionTools?.(repo.id))) || [],
      caller ?? { sessionId: session.id, workspaceId: '' },
    )
    if (theirs.names.length) log?.info(`with the tools of ${theirs.names.join(', ')}`)
    const alwaysAsk = [
      ...(control ? ASKING_TOOL_NAMES : []),
      ...(change?.role === 'workspace' ? [ASK_BEFORE_MESSAGING] : []),
      ...Object.keys(theirs.asking),
    ]
    if (readOnlyDirectories?.length) {
      log?.info(`reading ${readOnlyDirectories.join(', ')} for context`)
    }
    return new ClaudeRunner(
      {
        cwd,
        ...(readOnlyDirectories?.length && { readOnlyDirectories }),
        resume: harnessSession,
        resumeAt: resume?.at,
        executablePath,
        env,
        query,
        toolApprovals: toolApprovals?.() ?? false,
        askBeforeWeb,
        userServers: { ...userServers, ...theirs.servers },
        onStderr: (line) => log?.warn(line.trimEnd()),
        ...(tools && {
          mcpServers: { [SESSION_TOOLS_SERVER]: toolServer(SESSION_TOOLS_SERVER, tools) },
        }),
        ...(alwaysAsk.length > 0 && { alwaysAsk, askNotes: theirs.asking }),
        ...(browser &&
          caller && {
            askBefore: (tool, input, planning) => browser.askBefore(caller, tool, input, planning),
          }),
      },
      listeners,
    )
  }
}

/**
 * The GitHub Copilot CLI to run: the one chosen when there is one, else `copilot` on the PATH or
 * where `gh copilot` keeps its download.
 */
function locateCopilot(
  env: Record<string, string | undefined>,
  chosen: string | undefined,
): string {
  const path = chosen ?? findInstalledCopilot(env)
  if (!path) throw new ProtocolError('agent_unavailable', COPILOT_NOT_INSTALLED)
  return path
}

/**
 * GitHub Copilot runners for sessions, using the installed `copilot`. The app's tools, the
 * user's MCP servers and extensions' tools reach it as MCP servers over HTTP, as it has no
 * other way to take them.
 */
export function copilotRunnerFactory(options: RunnerFactoryOptions): RunnerFactory {
  const {
    agentLog,
    toolApprovals,
    githubEnv,
    userMcpServers,
    extensionTools,
    environment,
    copilotExecutable,
    copilotConnect,
  } = options
  const rateLimit = createRateLimiter()
  return async ({ session, cwd, workspace, repo, change }, listeners) => {
    const base = {
      ...(await loginShellEnv()),
      ...(repo && environment?.(repo.id)),
      ...(repo && workspace && workspaceEnv(repo, workspace)),
    }
    const env: Record<string, string> = githubEnv ? await githubEnv.forProcess(base) : base
    const log = agentLog?.child(`copilot:${session.id.slice(0, 8)}`)
    const executablePath = copilotConnect ? undefined : locateCopilot(env, copilotExecutable?.())
    log?.info(
      `starting in ${cwd}` +
        (session.harnessSessionId ? `, resuming ${session.harnessSessionId}` : '') +
        (toolApprovals?.() ? ', asking before tool calls' : ''),
    )
    // A chat about a whole change has none of a repository's servers and tools, nor the app's
    // tools, which are all about one workspace.
    const caller = workspace && { sessionId: session.id, workspaceId: workspace.id }
    const { tools: own, control, browser } = caller ? appTools(options, rateLimit, caller, log) : {}
    const tools = withChangeTools(options, own, session.id, workspace?.id, change, log)
    const userServers = (repo && (await userMcpServers?.(repo.id))) ?? {}
    const names = Object.keys(userServers)
    if (names.length) log?.info(`with the MCP servers ${names.join(', ')}`)
    const theirs = extensionServers(
      (caller && repo && (await extensionTools?.(repo.id))) || [],
      caller ?? { sessionId: session.id, workspaceId: '' },
    )
    if (theirs.names.length) log?.info(`with the tools of ${theirs.names.join(', ')}`)
    const alwaysAsk = [
      ...(control ? ASKING_TOOL_NAMES : []),
      ...(change?.role === 'workspace' ? [ASK_BEFORE_MESSAGING] : []),
      ...Object.keys(theirs.asking),
    ]
    const runnerOptions: CopilotRunnerOptions = {
      cwd,
      resume: session.harnessSessionId ?? undefined,
      executablePath,
      env,
      connect: copilotConnect,
      toolApprovals: toolApprovals?.() ?? false,
      onStderr: (line) => log?.warn(line.trimEnd()),
      userServers,
      extensionTools: Object.fromEntries(
        Object.entries(theirs.servers).map(([name, server]) => [name, serverTools(server)]),
      ),
      ...(tools && { ownTools: { [SESSION_TOOLS_SERVER]: tools } }),
      ...(alwaysAsk.length > 0 && { alwaysAsk, askNotes: theirs.asking }),
      ...(browser &&
        caller && {
          askBefore: (tool: string, input: unknown, planning: boolean) =>
            browser.askBefore(caller, tool, input, planning),
        }),
    }
    return new CopilotRunner(runnerOptions, listeners)
  }
}

/**
 * Asks Copilot, started as a chat's would be, which models the account offers. Rejects with a
 * message for the user when it isn't installed or signed in.
 */
export function copilotModelLister({ copilotExecutable, copilotConnect }: RunnerFactoryOptions) {
  return async (): Promise<CopilotModels> => {
    const env: Record<string, string> = { ...(await loginShellEnv()) }
    const found = copilotConnect ? undefined : (copilotExecutable?.() ?? findInstalledCopilot(env))
    // Not installed is an answer for the Settings page to show, not a failure.
    if (!copilotConnect && !found) {
      return { models: [], problem: COPILOT_NOT_INSTALLED, executable: null }
    }
    let models: CopilotModel[]
    try {
      models = await copilotModels({
        executablePath: found,
        env,
        cwd: homedir(),
        connect: copilotConnect,
      })
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error)
      return {
        models: [],
        problem: /auth/i.test(said)
          ? 'GitHub Copilot isn’t signed in. Run `copilot login` in a terminal, then try again.'
          : `Couldn’t ask GitHub Copilot for its models (${said}).`,
        executable: found ?? null,
      }
    }
    return { models, problem: null, executable: found ?? null }
  }
}

/** Runners for every agent: each chat gets the one its `agentType` names. */
export function agentRunnerFactory(options: RunnerFactoryOptions): RunnerFactory {
  const claude = claudeRunnerFactory(options)
  const copilot = copilotRunnerFactory(options)
  return (context, listeners) =>
    (context.session.agentType === 'copilot' ? copilot : claude)(context, listeners)
}
