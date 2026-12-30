import type { Logger } from '@batonstand/logger'
import {
  type BackendReadyMessage,
  DEFAULT_NPM_REGISTRY,
  DISABLE_EXTENSIONS_SETTING,
  NPM_REGISTRY_SETTING,
  PROTOCOL_VERSION,
  REQUIRE_PROVENANCE_SETTING,
} from '@batonstand/protocol'
import type { ArtifactService } from './artifacts/service.ts'
import { createChangeLinker } from './changes/linker.ts'
import type { ReferenceService } from './changes/references.ts'
import { createSiblingNotifier } from './changes/siblings.ts'
import type { Database } from './db/index.ts'
import { settingWrite } from './db/writes.ts'
import { createExtensionApp, type ExtensionApp } from './extensions/app.ts'
import { offIn, offInWorkspace } from './extensions/enabled.ts'
import { createAppEvents } from './extensions/events.ts'
import { createExtensionManager, type ExtensionManager } from './extensions/manager.ts'
import { createMainProcesses, type SpawnExtension } from './extensions/processes.ts'
import { createExtensionStore } from './extensions/store.ts'
import { createArchiveOnMerge } from './github/archive-on-merge.ts'
import { createGitHubAuth, type GitHubAuth, type GitHubUrls } from './github/auth.ts'
import { createGitHubClient, type GitHubClient } from './github/client.ts'
import { ghAuthToken } from './github/gh.ts'
import { createPullRequestPoller } from './github/poller.ts'
import type { GitHubProcessEnv } from './github/process-env.ts'
import { createPullRequestService, type PullRequestService } from './github/pull-requests.ts'
import { createCommandHandlers, createStreamHandlers } from './handlers.ts'
import { createHostClient, type HostClient } from './host-client.ts'
import type { McpService } from './mcp/service.ts'
import { createNotices, type Notices } from './notices.ts'
import type { OpenInOptions } from './open-in/service.ts'
import { createPluginService, type PluginService } from './plugins/service.ts'
import { type CommandHandlers, createRpcServer, type StreamHandlers } from './rpc-server.ts'
import { hostSecrets, type Secrets } from './secrets.ts'
import type { GenerateText } from './sessions/naming.ts'
import type { SessionService } from './sessions/service.ts'
import type { SidebarUpdates } from './sidebar-updates.ts'
import type { SpotlightService } from './spotlight/service.ts'
import type { TerminalService } from './terminals/service.ts'
import { createThemeService } from './themes/service.ts'
import type { Transport } from './transport.ts'
import { errorArea, type Usage } from './usage/usage.ts'
import type { Archiver } from './workspaces/archive.ts'
import type { WorkspacePaths } from './workspaces/create.ts'
import type { Env } from './workspaces/shell-env.ts'

export interface Backend {
  /** Secret storage in main, over the host channel. */
  secrets: Secrets
  /** GitHub sign-in and tokens. */
  github: GitHubAuth
  /** GitHub's API, as the signed-in user. */
  githubApi: GitHubClient
  /** Calls to main. */
  host: HostClient
  /** The commands windows call, for the control tools. */
  commands: CommandHandlers
  /** The installed extensions at work, for the mentions in messages. */
  extensions: ExtensionManager | undefined
  stop(): void
}

export interface StartBackendOptions {
  /** Says how the app is used, for extensions allowed to count it. */
  usage?: Usage
  /** The app's version, as usage says it. */
  appVersion?: string
  /** One answer from Claude, for extensions allowed to ask. */
  generate?: GenerateText
  db: Database
  /** `agents.log`. Optional so tests needn't open a file. */
  agentLog?: Logger
  /** Called when the host closes the connection. The process entry exits here. */
  onDisconnect?: () => void
  /** Where workspaces and their logs go. */
  paths?: WorkspacePaths
  /** The folder a change's chats and notes are kept in. */
  changeFolder?: (changeId: string) => string
  /** The repositories changes read for context. */
  references?: ReferenceService
  /** Chat sessions and their agents. */
  sessions?: SessionService
  /** Sidebar change notifications for the `sidebar.updated` stream. */
  sidebarUpdates?: SidebarUpdates
  /** Terminals and their shells. */
  terminals?: TerminalService
  /** What to type in a terminal to sign in to Claude Code. */
  signInCommand?: () => Promise<string>
  spotlight?: SpotlightService
  /** The user's MCP servers. */
  mcp?: McpService
  archiver?: Archiver
  /** GitHub sign-in; made here from `secrets` unless given (tests). */
  github?: GitHubAuth
  /** Where GitHub is: a local fake in debug builds' end-to-end tests. */
  githubUrls?: GitHubUrls
  /** The environment setup scripts start from; the login shell's by default. */
  shellEnv?: () => Promise<Env>
  /** The bundled ripgrep, for Search in files. */
  rgPath?: string
  /** The built-in theme packages; without it, there are no themes. */
  themesDir?: string
  /** Where plugins are installed; without it, there are none. */
  pluginsDir?: string
  /** Where extensions' settings and data go; without it, extensions don't run. */
  extensionDataDir?: string
  /** Starts extension processes; asked of main unless given (tests). */
  spawnExtension?: SpawnExtension
  /** No extension runs, and only the app's own themes are offered. */
  safeMode?: boolean
  /** The built file search worker; without it, files are ranked on this thread. */
  searchWorker?: string | URL
  /** Hands the GitHub token to workspace processes once sign-in exists. */
  githubProcessEnv?: GitHubProcessEnv
  /** Called with the pull request service once it exists (it needs sign-in, made here). */
  onPullRequests?: (service: PullRequestService) => void
  /** Poll GitHub for pull request status; on unless a test turns it off. */
  pollPullRequests?: boolean
  /** How often the pull requests on screen are polled, when not the usual. */
  pullRequestPollMs?: number
  /** Published artifacts; without it, there are none. */
  artifacts?: ArtifactService
  /** Where other apps are looked for and how they're opened; replaced in tests. */
  openIn?: OpenInOptions
  /** Replace the built-in handlers (tests). */
  commands?: CommandHandlers
  streams?: Partial<StreamHandlers>
}

/** How often the app looks whether a day has passed since updates were last checked. */
const PLUGIN_CHECK_TICK_MS = 60 * 60 * 1000

/** The plugin service, which looks for updates daily while the app runs. */
function createPlugins(
  dir: string,
  options: StartBackendOptions,
  notices: Notices,
  onChange: () => Promise<void>,
): PluginService {
  const { db } = options
  const themes = createThemeService(options.themesDir)
  const plugins = createPluginService({
    dir,
    registry: () => {
      return db.reads.getSetting(NPM_REGISTRY_SETTING).trim() || DEFAULT_NPM_REGISTRY
    },
    requireProvenance: () => db.reads.getSetting(REQUIRE_PROVENANCE_SETTING),
    reserved: themes.builtInPackages,
    notices,
    onChange,
    onPluginChange: (event) => options.usage?.pluginChanged(event),
  })
  const check = () =>
    plugins
      .checkIfDue()
      .catch((error: Error) => console.warn('[plugins] couldn’t check for updates:', error.message))
  setTimeout(check, 10_000).unref()
  setInterval(check, PLUGIN_CHECK_TICK_MS).unref()
  return plugins
}

/** Starts the backend on a connected transport and tells the host it's ready. */
export function startBackend(transport: Transport, options: StartBackendOptions): Backend {
  const host = createHostClient((message) => transport.send(message))
  const secrets = hostSecrets(host)
  const { db } = options
  const github =
    options.github ??
    createGitHubAuth({
      secrets,
      getSetting: (key) => db.reads.getSetting(key),
      setSetting: async (key, value) => {
        await db.write('setSetting', settingWrite(key, value))
      },
      listRepos: () => db.reads.listRepos(),
      ghToken: ghAuthToken,
      urls: options.githubUrls,
    })
  const githubApi = createGitHubClient({
    token: () => github.token(),
    unauthorized: () => github.check(),
    apiUrl: options.githubUrls?.api,
  })
  const notices = createNotices()
  const siblings = options.sessions && createSiblingNotifier({ db, sessions: options.sessions })
  const archiveOnMerge =
    options.archiver && createArchiveOnMerge({ db, archiver: options.archiver, notices })
  const linker = createChangeLinker({ db, api: githubApi })
  const link = () => {
    if (github.status().state === 'connected') void linker.syncAll()
  }
  const pullRequests = createPullRequestService({
    db,
    api: githubApi,
    onMerged: (pullRequest) => {
      void archiveOnMerge?.(pullRequest)
      void siblings?.(pullRequest)
      link()
    },
    onLinksChanged: () => {
      options.sidebarUpdates?.notify()
      link()
    },
  })
  options.onPullRequests?.(pullRequests)
  const pullRequestPoller = createPullRequestPoller({
    db,
    refresh: (workspaceId) => pullRequests.refresh(workspaceId),
    connected: () => github.status().state === 'connected',
    rateLimits: () => githubApi.rateLimits(),
    focusedEveryMs: options.pullRequestPollMs,
  })
  if (options.pollPullRequests !== false) pullRequestPoller.start()
  options.githubProcessEnv?.attach(github)
  let extensions: ExtensionManager | undefined
  const plugins =
    options.pluginsDir === undefined
      ? undefined
      : createPlugins(options.pluginsDir, options, notices, async () => {
          await extensions
            ?.reconcile()
            .catch((error) => console.error('[extensions] reloading:', error))
        })
  const processes = createMainProcesses(host)
  /** What extensions may ask of the app, and what they hear of it; made below. */
  let extensionApp: ExtensionApp | undefined
  let appEvents: ReturnType<typeof createAppEvents> | undefined
  if (plugins && options.extensionDataDir !== undefined) {
    extensions = createExtensionManager({
      installed: async () =>
        options.safeMode || db.reads.getSetting(DISABLE_EXTENSIONS_SETTING)
          ? []
          : plugins.extensions(),
      offIn: (name, repoId) => offIn(db, name, repoId),
      offInWorkspace: (name, workspaceId) => offInWorkspace(db, name, workspaceId),
      // Chats start again before their next turn, with the tools there are now.
      onToolsChanged: () => options.sessions?.refreshRunners(),
      spawn: options.spawnExtension ?? processes.spawn,
      servePages: async (pages) => {
        await host.call('extensions.servePages', { pages })
      },
      app: () => extensionApp,
      onLoaded: async () => appEvents?.refresh(),
      onStarted: ({ extensions }) =>
        options.usage?.launch({
          version: options.appVersion ?? '0.0.0',
          platform: ['darwin', 'linux', 'win32'].includes(process.platform)
            ? (process.platform as 'darwin' | 'linux' | 'win32')
            : 'other',
          extensionsOn: extensions,
        }),
      store: createExtensionStore(options.extensionDataDir),
      secrets,
      notices,
      generate: options.generate,
      github: {
        token: () => github.token(),
        status: () => github.status(),
        check: () => github.check(),
        reportUnauthorized: () => github.reportUnauthorized(),
        api: options.githubUrls?.api,
      },
    })
  }
  const commands =
    options.commands ??
    createCommandHandlers({
      db: options.db,
      secrets,
      paths: options.paths,
      sessions: options.sessions,
      sidebarUpdates: options.sidebarUpdates,
      changeFolder: options.changeFolder,
      references: options.references,
      terminals: options.terminals,
      signInCommand: options.signInCommand,
      spotlight: options.spotlight,
      mcp: options.mcp,
      archiver: options.archiver,
      github,
      shellEnv: options.shellEnv,
      pullRequests,
      githubApi,
      rgPath: options.rgPath,
      themesDir: options.themesDir,
      plugins,
      extensions,
      safeMode: options.safeMode,
      searchWorker: options.searchWorker,
      openIn: options.openIn,
      artifacts: options.artifacts,
      usage: options.usage,
    })
  const unwatchUsage =
    extensions &&
    options.usage?.watch((name, event, scope) => extensions?.deliver(name, event, scope))
  if (extensions && options.sessions && options.paths) {
    extensionApp = createExtensionApp({
      db,
      commands,
      sessions: options.sessions,
      paths: options.paths,
      shellEnv: options.shellEnv,
    })
  }
  if (extensions && options.sidebarUpdates) {
    const manager = extensions
    appEvents = createAppEvents({
      db,
      sidebarUpdates: options.sidebarUpdates,
      workspaces: async () => {
        const lists = await Promise.all([
          commands['workspaces.list']({}),
          commands['workspaces.list']({ archived: true }),
        ])
        return lists.flatMap((list) => list.workspaces)
      },
      changes: async () => {
        const lists = await Promise.all([
          commands['changes.list']({}),
          commands['changes.list']({ archived: true }),
        ])
        return lists.flatMap((list) => list.changes)
      },
      wanted: () => manager.wantsEvents(),
      emit: (name, event, members) => manager.deliver(name, event, undefined, members),
      usage: options.usage,
    })
  }
  const server = createRpcServer({
    commands,
    streams: {
      ...createStreamHandlers({
        db: options.db,
        sessions: options.sessions,
        sidebarUpdates: options.sidebarUpdates,
        terminals: options.terminals,
        spotlight: options.spotlight,
        mcp: options.mcp,
        artifacts: options.artifacts,
        github,
        pullRequests,
        pullRequestPoller,
        notices,
        extensions,
      }),
      ...options.streams,
    },
    send: (message) => transport.send(message),
    onInternalError: (error, context) => console.error(`[backend] ${context}:`, error),
    // One refused for what was typed isn't something going wrong.
    onCommandError: (command, code) => {
      if (code !== 'invalid_input') options.usage?.error(errorArea(command), code)
    },
  })
  // Main sends relayed window traffic, replies to host calls and news of extension processes.
  transport.onMessage((message, ports = []) => {
    if (processes.handle(message, ports)) return
    if (!host.handle(message)) server.handle(message)
  })
  transport.onClose(() => {
    github.close()
    pullRequestPoller.stop()
    options.githubProcessEnv?.close()
    appEvents?.close()
    unwatchUsage?.()
    // Extensions finish over their own ports, before the process is let go.
    const deactivated = extensions?.close()
    host.close()
    server.close()
    if (deactivated) void deactivated.finally(() => options.onDisconnect?.())
    else options.onDisconnect?.()
  })

  const ready: BackendReadyMessage = {
    kind: 'ready',
    pid: process.pid,
    protocolVersion: PROTOCOL_VERSION,
  }
  transport.send(ready)
  // The ones that start with the app.
  void extensions?.reconcile().catch((error) => console.error('[extensions] loading:', error))

  return {
    secrets,
    github,
    githubApi,
    host,
    commands,
    extensions,
    stop: () => {
      github.close()
      pullRequestPoller.stop()
      options.githubProcessEnv?.close()
      appEvents?.close()
      unwatchUsage?.()
      void extensions?.close()
      host.close()
      server.close()
      transport.close()
    },
  }
}
