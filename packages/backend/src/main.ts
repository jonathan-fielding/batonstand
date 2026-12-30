// Entry point of the backend `utilityProcess`. Main passes `--data-dir=`, `--logs-dir=` and
// `--workspaces-dir=`, then one message carrying a MessagePort; everything after that goes over
// the port.
// stdout and stderr go to backend.log (main captures them), so plain console output is logged.

import { join } from 'node:path'
import { createLogger, LOG_FILES, RotatingFile } from '@batonstand/logger'
import {
  AGENT_CONTROL_SETTING,
  AGENT_PREVIEW_SETTING,
  CLAUDE_EXECUTABLE_SETTING,
  CLAUDE_TOOL_APPROVALS_SETTING,
  DIFF_COMMENTS_TOOL_SETTING,
  INTRO_DONE_SETTING,
  PROTOCOL_VERSION,
  parseClaudeExecutable,
} from '@batonstand/protocol'
import { createArtifactService } from './artifacts/service.ts'
import { createArtifactTools } from './artifacts/tools.ts'
import { createAttention } from './attention.ts'
import { createCoordinatorWaker } from './changes/coordinator.ts'
import { createReferenceService } from './changes/references.ts'
import { type ChangeToolHandlers, createChangeTools } from './changes/tools.ts'
import { pruneCheckpoints } from './checkpoints/prune.ts'
import { turnCheckpointer } from './checkpoints/turns.ts'
import { openDatabase } from './db/index.ts'
import { createDiffService } from './diff/service.ts'
import { environmentFor } from './environment.ts'
import type { ExtensionManager } from './extensions/manager.ts'
import { waitForTools } from './git/git.ts'
import { createGitHubProcessEnv } from './github/process-env.ts'
import type { PullRequestService } from './github/pull-requests.ts'
import type { HostClient } from './host-client.ts'
import { createMcpService } from './mcp/service.ts'
import { recordedOpenIn } from './open-in/service.ts'
import { createKeepAwake } from './power.ts'
import { createBrowser } from './preview/tools.ts'
import { createReviewService } from './reviews/service.ts'
import type { Secrets } from './secrets.ts'
import { startBackend } from './server.ts'
import { type ControlToolHandlers, createControlTools } from './sessions/control-tools.ts'
import { createSessionLog } from './sessions/log.ts'
import { nameAfterFirstMessage } from './sessions/naming.ts'
import {
  agentRunnerFactory,
  claudeCommandLister,
  claudeDefaultModel,
  claudeProbe,
  claudeSignInCommand,
  claudeTextGenerator,
  copilotModelLister,
} from './sessions/runners.ts'
import { createSessionService } from './sessions/service.ts'
import { createSessionTools, type SessionToolHandlers } from './sessions/session-tools.ts'
import { logUnhandledRejections, shutDown } from './shutdown.ts'
import { createSidebarUpdates, touchesSidebar } from './sidebar-updates.ts'
import { createSpotlightService } from './spotlight/service.ts'
import { createTerminalService } from './terminals/service.ts'
import { type MessagePortLike, transportFromPort } from './transport.ts'
import { createUsage } from './usage/usage.ts'
import { createArchiver } from './workspaces/archive.ts'
import { closeSetupScripts } from './workspaces/setup.ts'
import { adoptLoginPath, loginShellEnv } from './workspaces/shell-env.ts'

interface ParentPortLike {
  once(
    event: 'message',
    listener: (event: { data: unknown; ports: MessagePortLike[] }) => void,
  ): void
}

const parentPort = (process as NodeJS.Process & { parentPort?: ParentPortLike }).parentPort
if (!parentPort) {
  throw new Error('The backend must run in an Electron utilityProcess')
}
// A failure while starting (a top-level await, such as migrations) still ends the process.
logUnhandledRejections(process)

const argument = (name: string): string => {
  const value = process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  if (!value) throw new Error(`Missing --${name}`)
  return value
}
// The login shell's PATH, found at once so the first setup script doesn't wait for it, and so
// git is found where the user keeps it (an app from the Dock gets a bare PATH). Git waits for it.
waitForTools(adoptLoginPath())

const dataDir = argument('data-dir')
/** Each change's own folder: its notes, and where its chats work. */
const changeFolder = (changeId: string) => join(dataDir, 'changes', changeId)
const logsDir = argument('logs-dir')
const workspacesDir = argument('workspaces-dir')
/** Debug builds' end-to-end tests: replay a recorded agent session instead of Claude Code. */
const testRecording = process.argv
  .find((arg) => arg.startsWith('--test-agent-recording='))
  ?.slice('--test-agent-recording='.length)
/** …and how far apart its messages come, in milliseconds. */
const testDelay = process.argv
  .find((arg) => arg.startsWith('--test-agent-delay='))
  ?.slice('--test-agent-delay='.length)
/** Debug builds' end-to-end tests: the first-run introduction is already done. */
const testSkipIntro = process.argv.includes('--test-skip-intro')
/** Where bundled tools such as `gh` are, when there are any. */
const toolsDir = process.argv
  .find((arg) => arg.startsWith('--tools-dir='))
  ?.slice('--tools-dir='.length)
/** The folder of the built-in theme packages. */
const themesDir = process.argv
  .find((arg) => arg.startsWith('--themes-dir='))
  ?.slice('--themes-dir='.length)
/** Held ⌥ at launch, or asked for: no extension runs, and no installed theme is offered. */
const safeMode = process.argv.includes('--safe-mode')
/** The bundled ripgrep, when there is one. */
const rgPath = process.argv.find((arg) => arg.startsWith('--rg-path='))?.slice('--rg-path='.length)
/** Debug builds' end-to-end tests: a local fake GitHub for both the API and sign-in. */
const testGitHubUrl = process.argv
  .find((arg) => arg.startsWith('--test-github-url='))
  ?.slice('--test-github-url='.length)

/** Debug builds' end-to-end tests: where apps are looked for; nothing is opened in them. */
const testAppsDir = process.argv
  .find((arg) => arg.startsWith('--test-apps-dir='))
  ?.slice('--test-apps-dir='.length)

console.log(
  `[backend] starting (pid ${process.pid}, protocol ${PROTOCOL_VERSION}, Node ${process.versions.node})`,
)
// Agent runners write here, one scope per agent.
const agentLog = createLogger(new RotatingFile(join(logsDir, LOG_FILES.agents)), 'agents')

// Listen before the slow part, so main's message isn't missed.
const port = new Promise<MessagePortLike>((resolve, reject) => {
  parentPort.once('message', ({ ports }) => {
    const port = ports[0]
    if (port) resolve(port)
    else reject(new Error('Main did not send a MessagePort'))
  })
})

// Migrations run here; a failure crashes the backend and main's restart policy takes over.
// The sidebar hears about every write that changes what it shows.
const sidebarUpdates = createSidebarUpdates()
const db = await openDatabase({
  path: join(dataDir, 'batonstand.db'),
  migrationsFolder: join(import.meta.dirname, 'drizzle'),
  workerPath: join(import.meta.dirname, 'db-worker.js'),
  onWrite: (op, args) => {
    if (touchesSidebar(op, args)) sidebarUpdates.notify()
  },
  onWriterExit: (error) => {
    console.error('[backend] database writer stopped:', error)
    process.exit(1)
  },
})
/** The repositories a change reads for context, as copies in its folder. */
const references = createReferenceService({ db, changeFolder })

if (testSkipIntro) await db.write('setSetting', { key: INTRO_DONE_SETTING, value: true })

// Workspace processes get the GitHub token once sign-in starts, with the server below.
const githubEnv = createGitHubProcessEnv({ toolsDir })
/** The login shell's environment plus GitHub's, for setup scripts and archiving. */
const workspaceShellEnv = async () => githubEnv.forProcess(await loginShellEnv())

// Secrets live in main and are reachable once it connects; runners only start after that.
let secrets: Secrets | undefined
const agentOptions = {
  environment: (repoId: string) => environmentFor(db, repoId),
  claudeExecutable: () => parseClaudeExecutable(db.reads.getSetting(CLAUDE_EXECUTABLE_SETTING)),
  agentLog,
  toolApprovals: () => db.reads.getSetting(CLAUDE_TOOL_APPROVALS_SETTING),
  secrets: { get: async (key: string) => secrets?.get(key) },
  testRecording: testRecording
    ? { path: testRecording, delayMs: Number(testDelay ?? 150) }
    : undefined,
  githubEnv,
  sessionTools: () => sessionTools,
  changeTools: () => changeTools,
  artifactTools: () => artifactTools,
  artifactsEnabled: () => artifacts.enabled(),
  diffCommentsTool: () => db.reads.getSetting(DIFF_COMMENTS_TOOL_SETTING),
  controlTools: () => (db.reads.getSetting(AGENT_CONTROL_SETTING) ? controlTools : undefined),
  browser: () => (previewsAllowed() ? browser : undefined),
  userMcpServers: async (repoId: string) => mcp.forSession(repoId),
  extensionTools: async (repoId: string) => (await extensions?.agentTools(repoId)) ?? [],
}
const previewsAllowed = () => db.reads.getSetting(AGENT_PREVIEW_SETTING)
/** Main, which drives the preview's pages; there once it's connected. */
let mainHost: HostClient | undefined
const browser = createBrowser({ db, host: () => mainHost, enabled: previewsAllowed })
const generate = claudeTextGenerator(agentOptions)
/** Secret storage, which a connection to main must be up for. */
const connectedSecrets = () => {
  if (!secrets) throw new Error('Secret storage isn’t connected yet.')
  return secrets
}
const mcp = createMcpService({
  db,
  secrets: {
    get: async (key) => connectedSecrets().get(key),
    set: async (key, value) => connectedSecrets().set(key, value),
    delete: async (key) => connectedSecrets().delete(key),
  },
  claude: claudeProbe(agentOptions),
  logger: agentLog.child('mcp'),
})
/** How the app is used, said to the extensions allowed to count it. */
const usage = createUsage({
  secrets: {
    get: async (key) => connectedSecrets().get(key),
    set: async (key, value) => connectedSecrets().set(key, value),
  },
  mcpLogging: (server) =>
    db.reads.listMcpServers().find((one) => one.name === server)?.usageLogging,
})
/** Made once the server and its commands exist. */
let controlTools: ControlToolHandlers | undefined
/** Made with the server, which owns GitHub sign-in. */
let pullRequests: PullRequestService | undefined
/** Set once the connection to main is up. */
let attention: ReturnType<typeof createAttention> | undefined
const namingLog = agentLog.child('naming')
const sessionLog = createSessionLog(db)
const artifacts = createArtifactService({ db, dir: join(dataDir, 'artifacts') })
const artifactTools = createArtifactTools({ db, artifacts })
/** Made with the server, below. */
let extensions: ExtensionManager | undefined
const sessions = createSessionService({
  db,
  log: sessionLog,
  usage,
  createRunner: agentRunnerFactory(agentOptions),
  probeDefaultModel: claudeDefaultModel(agentOptions),
  probeCopilotModels: copilotModelLister(agentOptions),
  probeCommands: claudeCommandLister(agentOptions),
  changeFolder,
  references,
  artifactTemplate: (id) => artifacts.mentioned(id),
  extensionMention: async (workspaceId, mention, typed) => {
    if (!extensions) throw new Error('Extensions aren’t available.')
    return extensions.resolveMention(workspaceId, mention, typed)
  },
  typedMentions: async (workspaceId, message) =>
    (await extensions?.typedMentions(workspaceId, message)) ?? [],
  checkpoint: turnCheckpointer(agentLog.child('checkpoints')),
  onAttention: (event) => attention?.notify(event),
  // A pull request the agent opened, or one from the branch, gets linked.
  onTurnEnd: (turn) => {
    void pullRequests?.afterTurn(turn.workspaceId, turn.events)
    void coordinators?.afterTurn(turn)
  },
  // Names the branch and chat in the background; the turn doesn't wait for it.
  onFirstMessage: (context) =>
    void nameAfterFirstMessage({ db, ...context, generate, log: namingLog }),
})
// Nothing survives a backend restart: end turns that were running.
const recovered = await sessions.recoverInterrupted()
if (recovered > 0) console.log(`[backend] stopped ${recovered} interrupted session(s)`)
// Chats asked to carry on once a usage limit resets, even if it reset while the app was shut.
sessions.watchUsageLimits()

const terminals = createTerminalService({ db, dataDir, githubEnv })
const spotlight = createSpotlightService({ db, logger: agentLog.child('spotlight') })
/** Wakes a change's coordinator when an agent finishes what it asked. */
const coordinators = createCoordinatorWaker({ db, sessions })
/** The tools of a change's chats, and of the agents of a change of several. */
const changeTools: ChangeToolHandlers = createChangeTools({
  db,
  sessions,
  log: sessionLog,
  changeFolder,
  sidebarUpdates,
  usage,
  diff: (workspaceId, input) =>
    sessionTools.GetWorkspaceDiff(input, { sessionId: '', workspaceId }),
})
/** The tools every chat gets. */
const sessionTools: SessionToolHandlers = createSessionTools({
  db,
  diffs: createDiffService(db),
  reviews: createReviewService(db),
  terminals,
  spotlight,
  notify: (event) => attention?.notify(event),
  sidebarUpdates,
})
const paths = {
  workspacesDir,
  logsDir,
  archiveDir: join(dataDir, 'archive'),
  draftsDir: join(dataDir, 'drafts'),
}
const archiver = createArchiver({
  db,
  paths,
  references,
  shellEnv: workspaceShellEnv,
  users: {
    agentsRunning: (id) => sessions.workspaceBusy(id),
    actionsRunning: (id) => terminals.actionsRunning(id),
    stop: async (id) => {
      // First: if the repository's folder can't be put back, nothing else has been stopped.
      await spotlight.stopWorkspace(id)
      await sessions.stopWorkspace(id)
      await terminals.closeWorkspace(id)
    },
  },
})
const connected = await port
const backend = startBackend(transportFromPort(connected), {
  db,
  agentLog,
  paths,
  changeFolder,
  references,
  sessions,
  sidebarUpdates,
  terminals,
  signInCommand: claudeSignInCommand(agentOptions),
  spotlight,
  mcp,
  archiver,
  artifacts,
  usage,
  appVersion: process.argv.find((arg) => arg.startsWith('--app-version='))?.slice(14),
  shellEnv: workspaceShellEnv,
  rgPath,
  themesDir,
  safeMode,
  generate,
  pluginsDir: join(dataDir, 'plugins'),
  extensionDataDir: join(dataDir, 'extension-data'),
  searchWorker: join(import.meta.dirname, 'search-worker.js'),
  openIn: testAppsDir ? recordedOpenIn(testAppsDir) : undefined,
  githubProcessEnv: githubEnv,
  onPullRequests: (service) => {
    pullRequests = service
  },
  githubUrls: testGitHubUrl ? { api: testGitHubUrl, web: testGitHubUrl } : undefined,
  // A fake GitHub has no quota to spare, and tests shouldn't sit waiting for it to be asked.
  pullRequestPollMs: testGitHubUrl ? 1000 : undefined,
  onDisconnect: () => {
    void shutDown([
      ['setup scripts', () => closeSetupScripts()],
      ['archives', () => archiver.close()],
      ['Spotlight', () => spotlight.close()],
      ['terminals', () => terminals.closeAll()],
      ['agents', () => sessions.closeAll()],
      ['the database', () => db.close()],
    ]).finally(() => process.exit(0))
  },
})
secrets = backend.secrets
mainHost = backend.host
extensions = backend.extensions
/** What agents may do to the app, while the setting allows it. */
controlTools = createControlTools({
  db,
  commands: backend.commands,
  sessions,
  pullRequests,
  paths,
  shellEnv: workspaceShellEnv,
  toolApprovals: agentOptions.toolApprovals,
})
connected.start()
// Copilot's models are asked for now, so the pickers have them when first opened.
sessions.warmCopilotModels()
attention = createAttention({ db, host: backend.host, sidebarUpdates })
createKeepAwake({ db, host: backend.host, sidebarUpdates })
console.log('[backend] ready')
// Archives the app was closed in the middle of, then any Spotlight it was closed during.
void archiver
  .recover()
  .catch((error) => console.error('[backend] finishing archives:', error))
  .then(() => spotlight.resume())
  .catch((error) => console.error('[backend] resuming Spotlight:', error))
// Checkpoints nothing can use any more go, at the start and then daily.
const checkpointLog = agentLog.child('checkpoints')
const prune = () =>
  void pruneCheckpoints({ db, log: sessionLog, logger: checkpointLog }).catch((error) =>
    console.error('[backend] pruning checkpoints:', error),
  )
prune()
setInterval(prune, 24 * 60 * 60_000).unref()
