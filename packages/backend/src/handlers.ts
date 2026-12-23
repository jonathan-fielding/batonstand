import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  AGENT_LABELS,
  type AgentAction,
  ANTHROPIC_API_KEY_SECRET,
  BRANCH_PREFIX_SETTING,
  CLAUDE_EXECUTABLE_SETTING,
  CLAUDE_TOOL_APPROVALS_SETTING,
  type CommandInput,
  changeAttention,
  DISABLE_EXTENSIONS_SETTING,
  derivedStatus,
  describeZodError,
  isAgentType,
  KEEP_AWAKE_SETTING,
  MAX_ATTACHMENT_DATA_BYTES,
  mergeMethodSetting,
  ProtocolError,
  parseClaudeExecutable,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  type Repo,
  type RepoPromptKey,
  repoPrompt,
  runnable,
  type SettingKeyOf,
  type StoredSessionEvent,
  sessionUsage,
  settingDefinition,
  type Workspace,
} from '@batonstand/protocol'
import type { ArtifactService } from './artifacts/service.ts'
import { createAttachmentService } from './attachments/service.ts'
import { changeMapper } from './changes/mapper.ts'
import { readNotes, writeNotes } from './changes/notes.ts'
import { changePullRequestNote } from './changes/pull-requests.ts'
import type { Database } from './db/index.ts'
import { settingWrite } from './db/writes.ts'
import { createDiffService } from './diff/service.ts'
import type { ExtensionManager } from './extensions/manager.ts'
import { createContentSearch } from './files/grep.ts'
import { createImageReader } from './files/image.ts'
import { workerRanker } from './files/ranker.ts'
import { createFileReader } from './files/read.ts'
import { createFileSearch } from './files/search.ts'
import { createFileLister } from './files/tree.ts'
import { branchStatus } from './git/branch-status.ts'
import { git } from './git/git.ts'
import { prefersRebase, pullLatest } from './git/pull-latest.ts'
import {
  findRemote,
  githubRepo,
  initRepository,
  inspectRepository,
  listBranches,
} from './git/repository.ts'
import type { GitHubAuth } from './github/auth.ts'
import { collectFailedChecks } from './github/ci-logs.ts'
import type { GitHubClient } from './github/client.ts'
import {
  fromBranch,
  fromIssue,
  fromPullRequest,
  listIssues,
  listPullRequests,
  type Started,
} from './github/create-from.ts'
import {
  approve,
  autoMergeOrMerge,
  chooseMethod,
  closePullRequest,
  disableAutoMerge,
  HEAD_MISMATCH,
  localHead,
  type MergeSettings,
  mergePullRequest,
  mergeSettings,
} from './github/merge.ts'
import type { PullRequestPoller } from './github/poller.ts'
import { type ActionContext, agentActionPrompt, promptPreview } from './github/prompts.ts'
import type { PullRequestService } from './github/pull-requests.ts'
import { replyToThread, resolveThread } from './github/review-threads.ts'
import type { McpService } from './mcp/service.ts'
import type { Notices } from './notices.ts'
import { createOpenIn, type OpenInOptions } from './open-in/service.ts'
import type { PluginService } from './plugins/service.ts'
import { createReviewService } from './reviews/service.ts'
import type { CommandHandlers, StreamHandlers } from './rpc-server.ts'
import type { Secrets } from './secrets.ts'
import { messageItems } from './sessions/control-tools.ts'
import { createSessionLog } from './sessions/log.ts'
import { locateClaude } from './sessions/runners.ts'
import { type SessionService, toSession } from './sessions/service.ts'
import { chatTranscript, HANDOFF_PROMPT, lastReply } from './sessions/transcript.ts'
import type { SidebarUpdates } from './sidebar-updates.ts'
import type { SpotlightService } from './spotlight/service.ts'
import { claudeSignedIn, repoHealth, suggestFolders } from './system-check.ts'
import type { TerminalService } from './terminals/service.ts'
import { createThemeService } from './themes/service.ts'
import type { Usage } from './usage/usage.ts'
import { type Archiver, archiveLogPath } from './workspaces/archive.ts'
import { checkoutsOf, checkoutsOfAll } from './workspaces/checkouts.ts'
import { createWorkspace, validBranchPrefix, type WorkspacePaths } from './workspaces/create.ts'
import { shownName } from './workspaces/names.ts'
import { createRepoRemover } from './workspaces/remove.ts'
import {
  cancelSetupScript,
  hasSetup,
  isSetupRunning,
  isSetupWaiting,
  runSetupScript,
} from './workspaces/setup.ts'
import { type Env, loginShellEnv } from './workspaces/shell-env.ts'
import { activityOf, isUnread } from './workspaces/status.ts'

export interface HandlerContext {
  db: Database
  secrets: Secrets
  /** Where workspaces and their logs go; without it, creating one fails (some tests). */
  paths?: WorkspacePaths
  /** Chat sessions; without it, session commands fail (some tests). */
  sessions?: SessionService
  /** The folder a change's chats and notes are kept in. */
  changeFolder?: (changeId: string) => string
  /** Sidebar change notifications; without it, `sidebar.updated` only sends its first item. */
  sidebarUpdates?: SidebarUpdates
  /** Terminals; without it, terminal commands fail (some tests). */
  terminals?: TerminalService
  /** What to type in a terminal to sign in to Claude Code. */
  signInCommand?: () => Promise<string>
  spotlight?: SpotlightService
  mcp?: McpService
  archiver?: Archiver
  /** GitHub sign-in; without it, GitHub commands fail (some tests). */
  github?: GitHubAuth
  /** The environment setup scripts start from; the login shell's by default. */
  shellEnv?: () => Promise<Env>
  /** Linked pull requests; without it, their commands fail (some tests). */
  pullRequests?: PullRequestService
  /** Polls GitHub; a workspace whose pull requests are being watched is polled more often. */
  pullRequestPoller?: PullRequestPoller
  /** The bundled ripgrep; the one on the PATH without it (tests give theirs). */
  rgPath?: string
  /** The built-in theme packages; without it, there are no themes. */
  themesDir?: string
  /** Plugins installed from npm; without it, their commands fail (tests). */
  plugins?: PluginService
  /** The installed extensions at work; without it, their commands fail (tests). */
  extensions?: ExtensionManager
  /** No extension runs, and only the app's own themes are offered. */
  safeMode?: boolean
  /** The built file search worker (`search-worker.js`); without it, ranking is in-thread. */
  searchWorker?: string | URL
  /** Published artifacts; without it, there are none. */
  artifacts?: ArtifactService
  /** Told which parts of the app windows say were used. */
  usage?: Usage
  /** Where other apps are looked for and how they're opened; replaced in tests. */
  openIn?: OpenInOptions
  /** GitHub's API as the signed-in user: Fix CI's logs, marking a draft ready. */
  /** Toasts from the backend. */
  notices?: Notices
  githubApi?: GitHubClient
}

function requireArchiver(archiver: Archiver | undefined): Archiver {
  if (!archiver) throw new ProtocolError('internal', 'Archiving isn’t available.')
  return archiver
}

function requireGitHub(github: GitHubAuth | undefined): GitHubAuth {
  if (!github) throw new ProtocolError('internal', 'GitHub isn’t available.')
  return github
}

function requirePullRequests(service: PullRequestService | undefined): PullRequestService {
  if (!service) throw new ProtocolError('internal', 'Pull requests aren’t available.')
  return service
}

function requireSignInCommand(command: (() => Promise<string>) | undefined) {
  if (!command) throw new ProtocolError('invalid_input', 'Signing in isn’t available.')
  return command
}

function requireTerminals(terminals: TerminalService | undefined): TerminalService {
  if (!terminals) throw new ProtocolError('internal', 'Terminals aren’t available.')
  return terminals
}

function requirePlugins(plugins: PluginService | undefined): PluginService {
  if (!plugins) throw new ProtocolError('internal', 'Plugins aren’t available.')
  return plugins
}

function requireExtensions(extensions: ExtensionManager | undefined): ExtensionManager {
  if (!extensions) throw new ProtocolError('internal', 'Extensions aren’t available.')
  return extensions
}

function requireMcp(mcp: McpService | undefined): McpService {
  if (!mcp) throw new ProtocolError('internal', 'MCP servers aren’t available.')
  return mcp
}

function requireSpotlight(spotlight: SpotlightService | undefined): SpotlightService {
  if (!spotlight) throw new ProtocolError('internal', 'Spotlight testing isn’t available.')
  return spotlight
}

function requireArtifacts(artifacts: ArtifactService | undefined): ArtifactService {
  if (!artifacts) throw new ProtocolError('internal', 'Artifacts aren’t available.')
  return artifacts
}

function requireSessions(sessions: SessionService | undefined): SessionService {
  if (!sessions) throw new ProtocolError('internal', 'Sessions aren’t available.')
  return sessions
}

const repoMapper = (db: Database) => (row: Parameters<typeof toRepo>[0]) =>
  toRepo(
    row,
    row.kind === 'project' ? db.reads.listProjectRepos(row.id).map((member) => member.id) : [],
  )

function toRepo(
  {
    id,
    kind,
    name,
    rootPath,
    remoteUrl,
    defaultBranch,
    setupScript,
    archiveScript,
    runScript,
    runMode,
    actions,
    deleteBranchOnArchive,
    archiveOnMerge,
    prompts,
    previewUrls,
    spotlightTesting,
    excludedMcpServers,
    excludedExtensions,
    createdAt,
  }: Omit<Repo, 'memberRepoIds'>,
  memberRepoIds: string[],
): Repo {
  return {
    id,
    kind,
    memberRepoIds,
    name,
    rootPath,
    remoteUrl,
    defaultBranch,
    setupScript,
    archiveScript,
    runScript,
    runMode,
    actions,
    deleteBranchOnArchive,
    archiveOnMerge,
    prompts,
    previewUrls,
    spotlightTesting,
    excludedMcpServers,
    excludedExtensions,
    createdAt,
  }
}

const LOG_TAIL_BYTES = 256 * 1024

/** The last `LOG_TAIL_BYTES` of a file, or null if it doesn't exist. */
async function readTail(path: string | null) {
  if (!path) return { text: null, truncated: false }
  const file = await open(path).catch(() => undefined)
  if (!file) return { text: null, truncated: false }
  try {
    const { size } = await file.stat()
    const length = Math.min(size, LOG_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    await file.read(buffer, 0, length, size - length)
    return { text: buffer.toString('utf8'), truncated: size > length }
  } finally {
    await file.close()
  }
}

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type SessionStatus = ReturnType<Database['reads']['sessionStatuses']>[number]['status']

/** The status a workspace has unless the user set one. */
const statusOf = (row: WorkspaceRow, links: readonly { state: string | null }[]) =>
  derivedStatus({
    archived: row.state === 'archived',
    pullRequests: links.map((link) => link.state),
    active: row.lastActivityAt !== null,
  })

/**
 * The workspace a chat is in, for what needs one (attached files go in its `.context`). A chat
 * about a whole change has none: `what` is refused for it.
 */
function inWorkspace(session: { workspaceId: string | null }, what: string): string {
  if (session.workspaceId) return session.workspaceId
  throw new ProtocolError('invalid_input', `${what} works only in a workspace’s chat.`)
}

/** Changes as the window sees them, with their workspaces' statuses. */
function changeViews(db: Database) {
  const toWorkspace = workspaceMapper(db)
  const rows = [...db.reads.listWorkspaces(), ...db.reads.listArchivedWorkspaces()]
  const statuses = new Map(rows.map((row) => [row.id, toWorkspace(row).status]))
  return changeMapper(db, (id) => statuses.get(id))
}

/** Workspaces as the window sees them, with their chats' status. */
function workspaceMapper(db: Database) {
  const byWorkspace = new Map<string, { ids: string[]; statuses: SessionStatus[] }>()
  for (const { id, workspaceId, status, closedAt } of db.reads.sessionStatuses()) {
    if (!workspaceId) continue
    const entry = byWorkspace.get(workspaceId) ?? { ids: [], statuses: [] }
    if (closedAt === null) entry.ids.push(id)
    entry.statuses.push(status)
    byWorkspace.set(workspaceId, entry)
  }
  const linked = new Map<string, ReturnType<Database['reads']['linkedPullRequests']>>()
  for (const link of db.reads.linkedPullRequests()) {
    linked.set(link.workspaceId, [...(linked.get(link.workspaceId) ?? []), link])
  }
  const checkoutsFor = checkoutsOfAll(db)
  return (row: WorkspaceRow): Workspace => {
    const sessions = byWorkspace.get(row.id)
    const activity = activityOf(sessions?.statuses ?? [])
    return {
      id: row.id,
      repoId: row.repoId,
      changeId: row.changeId,
      changePosition: row.changePosition,
      dependsOn: row.dependsOn,
      name: shownName(row),
      renamed: row.title !== null,
      branch: row.branch,
      targetBranch: row.targetBranch,
      directoryPath: row.directoryPath,
      checkouts: checkoutsFor(row).map(({ repo, folder, branch, targetBranch }) => ({
        repoId: repo.id,
        folder,
        branch,
        targetBranch,
      })),
      state: row.state,
      setupWaiting: isSetupWaiting(row.id),
      port: row.port,
      error: row.error,
      warnings: row.warnings,
      createdAt: row.createdAt,
      archivedAt: row.archivedAt,
      lastActivityAt: row.lastActivityAt,
      activity,
      unread: isUnread(row, activity),
      sessionIds: sessions?.ids ?? [],
      pullRequestNumbers: (linked.get(row.id) ?? []).map((link) => link.number),
      status: row.manualStatus ?? statusOf(row, linked.get(row.id) ?? []),
    }
  }
}

export function createCommandHandlers({
  db,
  secrets,
  paths,
  sessions,
  sidebarUpdates,
  changeFolder,
  terminals,
  signInCommand,
  spotlight,
  mcp,
  archiver,
  github,
  shellEnv,
  pullRequests,
  githubApi,
  rgPath,
  themesDir,
  plugins,
  extensions,
  safeMode = false,
  searchWorker,
  openIn: openInOptions,
  artifacts,
  usage,
}: HandlerContext): CommandHandlers {
  const themes = createThemeService(themesDir, safeMode ? undefined : plugins?.themeFolders)
  const diffs = createDiffService(db)
  const reviews = createReviewService(db)
  const attachments = createAttachmentService(db, paths?.draftsDir)
  const remover = createRepoRemover({
    db,
    archiver,
    spotlight,
    artifacts,
    changeLost: (changeId, repoName) => {
      const coordinator = db.reads.getChange(changeId)?.coordinatorSessionId
      if (!coordinator || !sessions) return
      void sessions
        .send(coordinator, {
          ...sessions.openingChoice(coordinator),
          message: `${repoName} was removed from Batonstand with its repository, so its workspace is gone from this change. The others carry on.`,
          mode: 'queue',
        })
        .catch(() => {})
    },
  })
  /** A text setting, unless it's unset or blank. */
  const textSetting = (key: SettingKeyOf<string>) => db.reads.getSetting(key).trim() || undefined
  /** The checkouts of a workspace that has files to work with. */
  const requireCheckouts = (workspaceId: string) => {
    const workspace = db.reads.getWorkspace(workspaceId)
    const checkouts = workspace ? checkoutsOf(db, workspace) : []
    const first = checkouts[0]
    if (!workspace || !first) {
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    }
    return { workspace, checkouts, first }
  }
  const checkoutNamed = (workspaceId: string, folder: string | undefined) => {
    const found = requireCheckouts(workspaceId)
    if (folder === undefined) return { ...found, checkout: found.first }
    const checkout = found.checkouts.find((c) => c.folder === folder)
    if (!checkout) throw new ProtocolError('not_found', `The workspace has no ${folder} folder.`)
    return { ...found, checkout }
  }
  /** The checkout of a pull request's repository, going by its remote. */
  const checkoutOfPull = async (workspaceId: string, name: string) => {
    const { checkouts, first } = requireCheckouts(workspaceId)
    if (checkouts.length === 1) return first
    for (const checkout of checkouts) {
      const remote = await findRemote(checkout.repo.rootPath)
      if (githubRepo(remote?.url)?.toLowerCase() === name.toLowerCase()) return checkout
    }
    throw new ProtocolError('invalid_input', `None of the workspace’s repositories is ${name}.`)
  }
  /** The message a git header button sends the workspace's agent. */
  /** What a pull request says about its change, when the change has several workspaces. */
  const changeNoteFor = (workspace: { id: string; changeId: string; dependsOn: string | null }) => {
    const change = db.reads.getChange(workspace.changeId)
    if (!change) return undefined
    const live = db.reads.listChangeWorkspaces(change.id).filter((w) => w.archivedAt === null)
    if (live.length < 2) return undefined
    const repoName = (w: { repoId: string }) =>
      db.reads.getRepo(w.repoId)?.name ?? 'another repository'
    const view = changeViews(db)(change)
    const after = live.find((w) => w.id === workspace.dependsOn)
    return changePullRequestNote({
      title: view.title,
      goal: change.goal,
      refs: db.reads.listChangeRefs().filter((r) => r.changeId === change.id),
      others: live.filter((w) => w.id !== workspace.id).map(repoName),
      releaseAfter: after ? repoName(after) : null,
      breaking: change.breaking.find((b) => b.workspaceId === workspace.id) ?? null,
    })
  }
  const actionMessage = async (
    workspaceId: string,
    action: AgentAction,
    options: Pick<ActionContext, 'draft' | 'title' | 'body' | 'folder'> = {},
  ) => {
    const { workspace, checkouts } = requireCheckouts(workspaceId)
    const aboutPull =
      action === 'fixChecks' || action === 'addressReview' || action === 'resolveConflicts'
    const open = aboutPull
      ? db.reads.listPullRequests(workspaceId).find((pr) => pr.state === 'open')
      : undefined
    // What's about one pull request is about its repository's checkout.
    let { checkout } = checkoutNamed(workspaceId, options.folder)
    if (aboutPull && options.folder === undefined && open) {
      checkout = await checkoutOfPull(workspaceId, open.githubRepo).catch(() => checkout)
    }
    const many = checkouts.length > 1
    const workspaceRepo = db.reads.getRepo(workspace.repoId)
    const remote = await findRemote(checkout.repo.rootPath)
    const context: ActionContext = {
      branch: checkout.branch,
      targetBranch: checkout.targetBranch,
      remote: remote?.remote,
      ...options,
      ...(many && { folder: checkout.folder }),
    }
    // Asked about the whole of a project's workspace.
    if (many && options.folder === undefined && !aboutPull) {
      context.folder = undefined
      context.checkouts = await Promise.all(
        checkouts.map(async ({ folder, targetBranch, repo }) => ({
          folder,
          targetBranch,
          remote: (await findRemote(repo.rootPath))?.remote,
        })),
      )
    }
    if (action === 'createPullRequest') context.change = changeNoteFor(workspace)
    if (aboutPull) {
      const github = githubRepo(remote?.url)?.toLowerCase()
      const mine = many
        ? db.reads
            .listPullRequests(workspaceId)
            .find((pr) => pr.state === 'open' && pr.githubRepo.toLowerCase() === github)
        : open
      if (mine) context.pullRequest = { number: mine.number, githubRepo: mine.githubRepo }
      if (action === 'fixChecks' && mine?.status && githubApi) {
        context.failedChecks = await collectFailedChecks(
          githubApi,
          workspace.directoryPath,
          mine.status.checks,
        )
      }
      if (action === 'resolveConflicts') {
        context.prefersRebase = await prefersRebase(checkout.path)
      }
    }
    // The project's own instructions (a project's workspace) come before its repository's.
    const own = (key: RepoPromptKey) =>
      repoPrompt(workspaceRepo?.prompts, key) ?? repoPrompt(checkout.repo.prompts, key)
    if (action === 'review') {
      context.preferences = own('review') ?? textSetting(REVIEW_PREFERENCES_SETTING)
    } else if (action !== 'commitAndPush' && action !== 'addressReview') {
      context.instructions = own(action)
    }
    return agentActionPrompt(action, context)
  }
  /** A repository on GitHub, its remote and the API, for what needs GitHub. */
  const onGitHub = async (repoId: string) => {
    const repo = db.reads.getRepo(repoId)
    if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
    const remote = await findRemote(repo.rootPath)
    const github = githubRepo(remote?.url)
    if (!remote || !github) {
      throw new ProtocolError('invalid_input', `${repo.name} isn’t on GitHub.`)
    }
    if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    return { repo, remote: remote.remote, github, api: githubApi }
  }
  /** A linked pull request GitHub has been asked about, to act on. */
  const linkedPull = (id: string) => {
    const row = db.reads.getPullRequest(id)
    if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
    const signIn = github?.status().state
    // Signed out is why there's no status, so say that rather than that it wasn't asked.
    if (!githubApi || (!row.status && (signIn === 'signed_out' || signIn === 'reconnect_needed'))) {
      throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    }
    if (!row.status) {
      throw new ProtocolError('invalid_input', 'GitHub hasn’t been asked about it yet.')
    }
    const pull = { githubRepo: row.githubRepo, number: row.number, nodeId: row.status.nodeId }
    return { row, status: row.status, api: githubApi, pull }
  }
  /** Repositories' merge settings, asked for again after ten minutes. */
  const mergeSettingsCache = new Map<string, { at: number; settings: MergeSettings }>()
  const settingsOf = async (api: GitHubClient, githubRepo: string) => {
    const cached = mergeSettingsCache.get(githubRepo)
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.settings
    const settings = await mergeSettings(api, githubRepo)
    mergeSettingsCache.set(githubRepo, { at: Date.now(), settings })
    return settings
  }
  /** A linked pull request and one of its review threads, as GitHub last listed them. */
  const threadOf = (id: string, threadId: string) => {
    const row = db.reads.getPullRequest(id)
    if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
    if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    if (!row.status?.threads?.some((thread) => thread.id === threadId)) {
      throw new ProtocolError('not_found', 'That review thread is no longer on the pull request.')
    }
    return { row, api: githubApi }
  }
  /** The files a chat's messages hold: sent or waiting, or taken back by a rewind. */
  const attachmentsHeld = () => {
    const held = new Set<string>()
    for (const workspace of db.reads.listWorkspaces()) {
      for (const session of db.reads.listSessions(workspace.id)) {
        for (const path of sessions?.attachmentPaths(session.id) ?? []) held.add(path)
      }
    }
    return held
  }
  const searchFiles = createFileSearch(db, searchWorker ? workerRanker(searchWorker) : undefined)
  const searchContents = createContentSearch(db, rgPath)
  const readFile = createFileReader(db)
  const readImage = createImageReader(db)
  const listFolder = createFileLister(db)
  const otherApps = createOpenIn(db, openInOptions)
  /** Sends messages that were waiting for a workspace to be ready. */
  const sendQueued = async (workspaceId: string) => {
    try {
      const sent = await sessions?.sendQueued(workspaceId)
      if (sent) console.log(`[sessions] sent ${sent} queued message(s) in ${workspaceId}`)
    } catch (error) {
      console.error(`[sessions] couldn’t send queued messages in ${workspaceId}:`, error)
    }
  }

  /** A change as windows see it; throws when it's gone. */
  const requireChange = (id: string) => {
    const row = db.reads.getChange(id)
    if (!row) throw new ProtocolError('not_found', 'That change no longer exists.')
    return changeViews(db)(row)
  }

  /** Asks a workspace's agent to do what a git header button does. */
  const runAgentAction = async ({
    workspaceId,
    action,
    sessionId,
    ...options
  }: CommandInput<'workspaces.agentAction'>) => {
    const service = requireSessions(sessions)
    const message = await actionMessage(workspaceId, action, options)
    // The chat on screen, or else the workspace's first open one.
    const open = service.list(workspaceId).filter((chat) => chat.closedAt === null)
    const session =
      open.find((chat) => chat.id === sessionId) ?? open[0] ?? (await service.create(workspaceId))
    const opening = service.openingChoice(session.id)
    const review = action === 'review' ? textSetting(REVIEW_MODEL_SETTING) : undefined
    await service.send(session.id, {
      message,
      mode: 'queue',
      ...opening,
      ...(review && { model: review }),
    })
    return { sessionId: session.id }
  }

  /** A short note to the change's coordinator, queued behind what it is doing. */
  const tellCoordinator = (changeId: string, message: string) => {
    const coordinator = db.reads.getChange(changeId)?.coordinatorSessionId
    if (!coordinator || !sessions) return
    void sessions
      .send(coordinator, { ...sessions.openingChoice(coordinator), message, mode: 'queue' })
      .catch(() => {})
  }

  /** Says so to the change's coordinator, if it has one, when a workspace couldn't be set up. */
  const tellCoordinatorOfFailure = async (workspace: {
    changeId: string
    repoId: string
    error: string | null
  }) => {
    const coordinator = db.reads.getChange(workspace.changeId)?.coordinatorSessionId
    if (!coordinator || !sessions) return
    const repo = db.reads.getRepo(workspace.repoId)?.name ?? 'A workspace'
    await sessions
      .send(coordinator, {
        ...sessions.openingChoice(coordinator),
        message: `${repo}'s workspace couldn’t be set up: ${workspace.error ?? 'its setup script failed'}. Don’t wait on it; the user has been told.`,
        mode: 'queue',
      })
      .catch(() => {})
  }

  /** Makes a workspace, in a change of its own or joining `changeId`, with its first chat. */
  const newWorkspace = async (
    { initialMessage, from, agent, ...input }: CommandInput<'workspaces.create'>,
    /** The first message's files go to other workspaces too: they're dropped after. */
    { keepFiles = false }: { keepFiles?: boolean } = {},
  ) => {
    if (!paths) throw new ProtocolError('internal', 'No workspaces folder is configured.')
    remover.requireStaying(input.repoId)
    // A new workspace is about to be used: bring Copilot's models up to date if they're old.
    sessions?.warmCopilotModels()
    const service = initialMessage ? requireSessions(sessions) : undefined
    const { files: filePaths = [], ...message } = initialMessage ?? { message: '' }
    // Checked before anything is created.
    const files = filePaths.length > 0 ? await attachments.find(null, filePaths) : []
    // Created from something: where it starts, and what comes with it.
    let started: Started | undefined
    if (from?.kind === 'branch') {
      const repo = db.reads.getRepo(input.repoId)
      const remote = repo && (await findRemote(repo.rootPath))
      started = remote
        ? fromBranch(remote.remote, from.branch)
        : { start: { branch: from.branch, reuse: true } }
    } else if (from) {
      const { repo, remote, github, api } = await onGitHub(input.repoId)
      started =
        from.kind === 'pullRequest'
          ? await fromPullRequest(api, github, remote, from.number)
          : await fromIssue(
              api,
              github,
              from.number,
              await validBranchPrefix(repo.rootPath, db.reads.getSetting(BRANCH_PREFIX_SETTING)),
            )
    }
    if (started?.issueFile) {
      const { name, content } = started.issueFile
      files.push(
        await attachments.add({
          workspaceId: null,
          name,
          data: Buffer.from(content).toString('base64'),
        }),
      )
    }
    const { workspace, initialized } = await createWorkspace(
      db,
      paths,
      {
        ...input,
        ...(started?.targetBranch && { targetBranch: started.targetBranch }),
        ...(started && { start: started.start }),
      },
      {
        shellEnv,
        ...(files.length > 0 && {
          prepare: (made) => attachments.deliver(files, made.directoryPath, { keep: keepFiles }),
        }),
      },
    )
    // The first message waits in a new chat until setup has finished.
    let sessionId: string | undefined
    if (service && initialMessage) {
      sessionId = (await service.create(workspace.id, { agent })).id
      await service.queue(sessionId, {
        ...message,
        ...(files.length > 0 && { attachments: files }),
      })
    }
    void initialized.then(async (done) => {
      console.log(`[workspaces] ${done.name} (${done.id}) is ${done.state}`)
      if (done.state === 'failed') {
        await tellCoordinatorOfFailure(done)
        return
      }
      // Bound to the pull request it was made from.
      if (started?.pullRequestUrl && pullRequests) {
        await pullRequests
          .link(done.id, started.pullRequestUrl)
          .catch((error) => console.error(`[workspaces] linking ${done.name}:`, error))
      }
      if (done.state === 'ready') await sendQueued(done.id)
    })
    // The others' agents now share a change: they get its tools when they next start a turn.
    if (input.changeId && sessions) {
      const ids = db.reads
        .listChangeWorkspaces(input.changeId)
        .flatMap((member) => sessions.list(member.id).map((chat) => chat.id))
      sessions.refreshRunners(ids)
    }
    return { workspace: workspaceMapper(db)(workspace), sessionId, initialized }
  }

  return {
    ping: ({ message }) => ({ message, receivedAt: Date.now() }),
    'settings.get': ({ key }) => {
      const setting = db.reads.getStoredSetting(key)
      return setting
        ? { value: setting.value as never, version: setting.version }
        : { value: null, version: 0 }
    },
    'settings.set': async ({ key, value }) => {
      const checked = settingDefinition(key)?.schema.safeParse(value)
      if (checked && !checked.success) {
        throw new ProtocolError('invalid_input', `${key}: ${describeZodError(checked.error)}`)
      }
      const result = await db.write('setSetting', { key, value })
      // Takes effect on a turn already running.
      if (key === KEEP_AWAKE_SETTING) sidebarUpdates?.notify()
      // Runners pick up the new permission mode before their next turn.
      if (key === CLAUDE_TOOL_APPROVALS_SETTING) sessions?.refreshRunners()
      // Not waited for: one that's slow to stop doesn't hold up the switch.
      if (key === DISABLE_EXTENSIONS_SETTING) {
        void extensions
          ?.reconcile()
          .catch((error) => console.error('[extensions] switching:', error))
      }
      return result
    },
    'secrets.set': async ({ key, value }) => {
      await secrets.set(key, value)
      if (key === ANTHROPIC_API_KEY_SECRET) sessions?.refreshRunners()
      return {}
    },
    'secrets.delete': async ({ key }) => {
      await secrets.delete(key)
      if (key === ANTHROPIC_API_KEY_SECRET) sessions?.refreshRunners()
      return {}
    },
    'system.check': async () => {
      const env = (await shellEnv?.()) ?? (await loginShellEnv())
      let path: string | null = null
      let problem: string | null = null
      try {
        path =
          locateClaude(
            env,
            parseClaudeExecutable(db.reads.getSetting(CLAUDE_EXECUTABLE_SETTING)),
          ) ?? null
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      const version = await git(homedir(), ['--version'], { timeoutMs: 10_000 })
      const signedIn = await claudeSignedIn({
        env,
        home: homedir(),
        hasSettingsKey:
          (await secrets.status(ANTHROPIC_API_KEY_SECRET).catch(() => 'unset')) === 'set',
      })
      const configured = async (key: string) => {
        const value = await git(homedir(), ['config', '--get', key], { timeoutMs: 10_000 })
        return value.ok && value.stdout.trim() ? value.stdout.trim() : null
      }
      return {
        claude: { path, signedIn, problem },
        git: {
          version: version.ok ? version.stdout.trim() : null,
          name: await configured('user.name'),
          email: await configured('user.email'),
        },
      }
    },
    'system.setGitIdentity': async ({ name, email }) => {
      for (const [key, value] of [
        ['user.name', name],
        ['user.email', email],
      ] as const) {
        const result = await git(homedir(), ['config', '--global', key, value])
        if (!result.ok) {
          throw new ProtocolError(
            'internal',
            `Couldn’t save your git ${key.slice(5)}: ${result.stderr || result.reason || 'git failed'}`,
          )
        }
      }
      return {}
    },
    'repos.suggestions': async () => ({
      folders: suggestFolders(
        homedir(),
        db.reads.listRepos().map((repo) => repo.rootPath),
      ),
    }),
    'repos.health': async ({ id }) => {
      const repo = db.reads.getRepo(id)
      if (!repo || repo.kind === 'project')
        throw new ProtocolError('not_found', 'No such repository.')
      return repoHealth(repo.rootPath, repo.setupScript)
    },
    'claude.defaultModel': async () => ({ model: (await sessions?.defaultModel()) ?? null }),
    'copilot.models': async ({ refresh }) =>
      (await sessions?.copilotModels(refresh)) ?? {
        models: [],
        problem: 'GitHub Copilot isn’t available.',
        executable: null,
      },
    'secrets.status': async ({ key }) => ({ status: await secrets.status(key) }),
    'github.signIn': () => requireGitHub(github).signIn(),
    'github.cancelSignIn': () => {
      requireGitHub(github).cancelSignIn()
      return {}
    },
    'github.signOut': async () => {
      await requireGitHub(github).signOut()
      return {}
    },
    'github.useSource': async ({ source }) => {
      await requireGitHub(github).useSource(source)
      return {}
    },
    'github.saveToken': async ({ token }) => ({
      login: await requireGitHub(github).saveToken(token),
    }),
    'github.recheck': () => requireGitHub(github).check(),
    'github.access': () => requireGitHub(github).access(),
    'pullRequests.link': async ({ workspaceId, url }) => ({
      pullRequest: await requirePullRequests(pullRequests).link(workspaceId, url),
    }),
    'pullRequests.unlink': async ({ id }) => {
      await requirePullRequests(pullRequests).unlink(id)
      return {}
    },
    'pullRequests.mergeOptions': async ({ id }) => {
      // Only the repository's settings: no status needed yet.
      const row = db.reads.getPullRequest(id)
      if (!row) throw new ProtocolError('not_found', 'That pull request is no longer linked.')
      if (!githubApi) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
      const api = githubApi
      const settings = await settingsOf(api, row.githubRepo)
      const remembered = db.reads.getSetting(mergeMethodSetting(row.githubRepo))
      return { ...settings, method: chooseMethod(settings, remembered) }
    },
    'pullRequests.merge': async ({ id, method, auto }) => {
      const service = requirePullRequests(pullRequests)
      const { row, status, api, pull } = linkedPull(id)
      const workspace = db.reads.getWorkspace(row.workspaceId)
      if (!workspace || workspace.state === 'archived' || !existsSync(workspace.directoryPath)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files to merge from.')
      }
      const settings = await settingsOf(api, row.githubRepo)
      if (!settings.methods.includes(method)) {
        mergeSettingsCache.delete(row.githubRepo)
        throw new ProtocolError(
          'invalid_input',
          `${row.githubRepo} doesn’t allow ${method} merges.`,
        )
      }
      if (auto && !settings.autoMergeAllowed) {
        throw new ProtocolError('invalid_input', `${row.githubRepo} doesn’t allow auto-merge.`)
      }
      // Merge exactly what the workspace has, and only if GitHub has the same.
      const checkout = await checkoutOfPull(row.workspaceId, row.githubRepo)
      const sha = await localHead(checkout.path)
      let githubHead = status.headSha
      if (sha !== githubHead) {
        await service.refresh(row.workspaceId)
        githubHead = db.reads.getPullRequest(id)?.status?.headSha ?? githubHead
      }
      if (sha !== githubHead) throw new ProtocolError('invalid_input', HEAD_MISMATCH)
      const outcome = auto
        ? await autoMergeOrMerge(api, pull, method, sha)
        : await mergePullRequest(api, pull, method, sha)
      await db.write('setSetting', settingWrite(mergeMethodSetting(row.githubRepo), method))
      await service.refresh(row.workspaceId)
      return { outcome }
    },
    'pullRequests.disableAutoMerge': async ({ id }) => {
      const { row, api, pull } = linkedPull(id)
      await disableAutoMerge(api, pull)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.approve': async ({ id }) => {
      const { row, status, api, pull } = linkedPull(id)
      await approve(api, pull, status.headSha)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.replyToThread': async ({ id, threadId, body }) => {
      const { row, api } = threadOf(id, threadId)
      await replyToThread(api, threadId, body)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.resolveThread': async ({ id, threadId, resolved }) => {
      const { row, api } = threadOf(id, threadId)
      await resolveThread(api, threadId, resolved)
      await requirePullRequests(pullRequests).refresh(row.workspaceId)
      return {}
    },
    'pullRequests.close': async ({ id }) => {
      const service = requirePullRequests(pullRequests)
      const { row, api, pull } = linkedPull(id)
      await closePullRequest(api, pull)
      await service.refresh(row.workspaceId)
      return {}
    },
    'pullRequests.markReady': async ({ id }) => {
      const service = requirePullRequests(pullRequests)
      const { row, api, pull } = linkedPull(id)
      await api.graphql(
        'mutation ($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
        { id: pull.nodeId },
      )
      await service.refresh(row.workspaceId)
      return {}
    },
    'git.branchStatus': async ({ workspaceId, folder }) => {
      const { workspace, checkout } = checkoutNamed(workspaceId, folder)
      if (workspace.state === 'archived' || !existsSync(checkout.path)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files.')
      }
      return branchStatus(checkout.path, checkout.targetBranch)
    },
    'git.pullLatest': async ({ workspaceId, folder }) => {
      const { workspace, checkout } = checkoutNamed(workspaceId, folder)
      if (workspace.state === 'archived' || !existsSync(checkout.path)) {
        throw new ProtocolError('invalid_input', 'The workspace has no files.')
      }
      return pullLatest(checkout.path, checkout.targetBranch)
    },
    'git.branches': async ({ workspaceId, folder }) => {
      const { checkout } = checkoutNamed(workspaceId, folder)
      return { branches: await listBranches(checkout.repo.rootPath) }
    },
    'git.setTargetBranch': async ({ workspaceId, folder, targetBranch }) => {
      const { workspace, checkouts, checkout } = checkoutNamed(workspaceId, folder)
      const branch = targetBranch.replace(/^refs\/heads\//, '')
      if (!(await listBranches(checkout.repo.rootPath)).includes(branch)) {
        throw new ProtocolError('invalid_input', `There’s no branch ${branch} in this repository.`)
      }
      if (checkout.folder) {
        await db.write('updateCheckout', {
          workspaceId,
          folder: checkout.folder,
          targetBranch: branch,
        })
      }
      // The workspace itself says the first one's.
      if (checkout.folder === checkouts[0]?.folder) {
        await db.write('updateWorkspace', { id: workspace.id, targetBranch: branch })
      }
      sidebarUpdates?.notify()
      return {}
    },
    'pullRequests.refresh': async ({ workspaceId }) => {
      await requirePullRequests(pullRequests).refresh(workspaceId)
      return {}
    },
    'workspaces.agentAction': (input) => runAgentAction(input),
    'reviews.prompt': async ({ workspaceId }) => ({
      message: await actionMessage(workspaceId, 'review'),
    }),
    'repos.list': () => ({ repos: db.reads.listRepos().map(repoMapper(db)) }),
    'repos.add': async ({ path, init }) => {
      if (init) await initRepository(path)
      const info = await inspectRepository(path)
      const { repo, existing } = await db.write('addRepo', info)
      if (existing) {
        throw new ProtocolError('already_exists', `“${repo.name}” is already added.`)
      }
      return { repo: repoMapper(db)(repo) }
    },
    'repos.remove': async ({ id }) => {
      await remover.remove(id)
      return {}
    },
    'repos.promptPreview': async ({ id, key, text }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      return { text: promptPreview(key, repo.kind === 'project', text) }
    },
    'repos.update': async ({ id, setupScript, archiveScript, runScript, prompts, ...settings }) => {
      if (settings.spotlightTesting && db.reads.getRepo(id)?.kind === 'project') {
        throw new ProtocolError(
          'invalid_input',
          'Spotlight testing works in a repository’s folder, which a project doesn’t have.',
        )
      }
      // First, so the setting isn't off while the repository's folder is still Spotlight's.
      if (settings.spotlightTesting === false) await spotlight?.stop(id)
      /** A blank script is no script. */
      const script = (text: string | null) => (text?.trim() ? text : null)
      const repo = await db.write('updateRepo', {
        id,
        ...(setupScript !== undefined && { setupScript: script(setupScript) }),
        ...(archiveScript !== undefined && { archiveScript: script(archiveScript) }),
        ...(runScript !== undefined && { runScript: script(runScript) }),
        // Blank instructions are none, so that the app's settings apply.
        ...(prompts !== undefined && {
          prompts: Object.fromEntries(Object.entries(prompts).filter(([, text]) => text?.trim())),
        }),
        ...settings,
      })
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      // Chats start again before their next turn, with the tools they may now have.
      if (settings.excludedExtensions) sessions?.refreshRunners()
      // Terminals of actions that are gone go with them.
      await terminals?.prune(repo.id)
      return { repo: repoMapper(db)(repo) }
    },
    'changes.list': ({ archived }) => ({
      changes: db.reads.listChanges({ archived }).map(changeViews(db)),
    }),
    'changes.get': async ({ id }) => ({ change: requireChange(id) }),
    'changes.create': async ({ title, goal, branch, workspaces: wanted, refs, ...first }) => {
      if (new Set(wanted.map((w) => w.repoId)).size < wanted.length) {
        throw new ProtocolError('invalid_input', 'A change has one workspace in each repository.')
      }
      const change = await db.write('createChange', { title, goal, branch })
      if (refs?.length) await db.write('addChangeRefs', { changeId: change.id, refs })
      const made: Workspace[] = []
      const setUp: Promise<unknown>[] = []
      const failed: { repoId: string; message: string }[] = []
      // One after another, so they're in the change in the order asked for.
      for (const { repoId, targetBranch } of wanted) {
        try {
          const one = await newWorkspace(
            { repoId, changeId: change.id, ...(targetBranch && { targetBranch }), ...first },
            { keepFiles: true },
          )
          made.push(one.workspace)
          setUp.push(one.initialized)
        } catch (error) {
          failed.push({ repoId, message: (error as Error).message })
        }
      }
      // Each has its copy of the files once it's set up.
      const files = first.initialMessage?.files ?? []
      if (files.length > 0) {
        void Promise.allSettled(setUp)
          .then(async () => attachments.dropKept(await attachments.find(null, files)))
          .catch(() => {})
      }
      if (made.length === 0) {
        await db.write('deleteEmptyChange', { id: change.id })
        throw new ProtocolError(
          'invalid_input',
          failed.map((f) => f.message).join(' ') || 'No workspace could be made.',
        )
      }
      return { change: requireChange(change.id), workspaces: made, failed }
    },
    'changes.update': async ({ id, title, goal }) => {
      requireChange(id)
      await db.write('updateChange', {
        id,
        ...(title !== undefined && { title }),
        ...(goal !== undefined && { goal }),
      })
      return { change: requireChange(id) }
    },
    'changes.group': async ({ workspaceIds, title }) => {
      const rows = workspaceIds.map((id) => db.reads.getWorkspace(id))
      if (rows.some((row) => !row)) {
        throw new ProtocolError('not_found', 'One of those workspaces no longer exists.')
      }
      if (new Set(rows.map((row) => row?.changeId)).size < rows.length) {
        throw new ProtocolError('invalid_input', 'Two of them are already in the same change.')
      }
      for (const row of rows) {
        if (row && db.reads.listChangeWorkspaces(row.changeId).length > 1) {
          throw new ProtocolError(
            'invalid_input',
            'Only workspaces in a change of their own can be grouped.',
          )
        }
      }
      const made = await db.write('groupWorkspaces', { workspaceIds, title })
      if (!made) throw new ProtocolError('not_found', 'Those workspaces no longer exist.')
      return { change: requireChange(made.id) }
    },
    'changes.join': async ({ workspaceId, changeId }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const target = requireChange(changeId)
      if (target.archivedAt !== null) {
        throw new ProtocolError('invalid_input', 'That change is archived.')
      }
      if (workspace.changeId === changeId) {
        throw new ProtocolError('invalid_input', 'It is already in that change.')
      }
      if (db.reads.listChangeWorkspaces(workspace.changeId).length > 1) {
        throw new ProtocolError(
          'invalid_input',
          'Only a workspace in a change of its own can join another.',
        )
      }
      const members = db.reads.listChangeWorkspaces(changeId)
      if (members.some((m) => m.archivedAt === null && m.repoId === workspace.repoId)) {
        throw new ProtocolError('invalid_input', 'That change has a workspace in this repository.')
      }
      await db.write('joinChange', { workspaceId, changeId })
      return { change: requireChange(changeId) }
    },
    'changes.removeWorkspace': async ({ workspaceId }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const alone = db.reads.listChangeWorkspaces(workspace.changeId).length === 1
      const moved = alone ? workspace : await db.write('detachWorkspace', { workspaceId })
      if (!moved) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      return { workspace: workspaceMapper(db)(moved) }
    },
    'changes.archive': async ({ id, workspaceIds }) => {
      requireChange(id)
      const failed: { workspaceId: string; message: string }[] = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.state === 'archived') continue
        if (workspaceIds && !workspaceIds.includes(workspace.id)) continue
        try {
          await requireArchiver(archiver).archive(workspace.id)
        } catch (error) {
          failed.push({ workspaceId: workspace.id, message: (error as Error).message })
        }
      }
      // Archived once all its workspaces are; until then the rest stay where they are.
      const left = db.reads.listChangeWorkspaces(id).some((w) => w.state !== 'archived')
      if (failed.length === 0 && !left)
        await db.write('updateChange', { id, archivedAt: Date.now() })
      return { change: requireChange(id), failed }
    },
    'changes.restore': async ({ id }) => {
      requireChange(id)
      await db.write('updateChange', { id, archivedAt: null })
      const failed: { workspaceId: string; message: string }[] = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.state !== 'archived') continue
        try {
          const result = await requireArchiver(archiver).restore(workspace.id)
          if ('conflict' in result) {
            failed.push({
              workspaceId: workspace.id,
              message: `Its branch ${result.conflict.branch} can’t be used: restore it on its own to choose another.`,
            })
            continue
          }
          void result.initialized.then(async (done) => {
            if (done.state === 'ready') await sendQueued(done.id)
          })
        } catch (error) {
          failed.push({ workspaceId: workspace.id, message: (error as Error).message })
        }
      }
      return { change: requireChange(id), failed }
    },
    'changes.reorder': async ({ id, workspaceIds }) => {
      requireChange(id)
      const members = db.reads.listChangeWorkspaces(id).map((w) => w.id)
      const given = new Set(workspaceIds)
      if (given.size !== workspaceIds.length || members.some((m) => !given.has(m))) {
        throw new ProtocolError('invalid_input', 'Give each of the change’s workspaces once.')
      }
      if (members.length !== workspaceIds.length) {
        throw new ProtocolError('invalid_input', 'Those aren’t all in this change.')
      }
      await db.write('reorderChange', { workspaceIds })
      return { change: requireChange(id) }
    },
    'changes.setDependsOn': async ({ workspaceId, dependsOn }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (dependsOn !== null) {
        const members = new Map(
          db.reads.listChangeWorkspaces(workspace.changeId).map((w) => [w.id, w]),
        )
        if (dependsOn === workspaceId || !members.has(dependsOn)) {
          throw new ProtocolError('invalid_input', 'Pick another workspace of the same change.')
        }
        // Following what each waits on must never lead back here.
        const seen = new Set<string>()
        for (let at = members.get(dependsOn); at && !seen.has(at.id); ) {
          seen.add(at.id)
          if (at.dependsOn === workspaceId) {
            throw new ProtocolError(
              'invalid_input',
              'That would make them wait on each other. Change the other one first.',
            )
          }
          at = members.get(at.dependsOn ?? '')
        }
      }
      const updated = await db.write('updateWorkspace', { id: workspaceId, dependsOn })
      if (!updated) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      return { workspace: workspaceMapper(db)(updated) }
    },
    'changes.clearBreaking': async ({ id, noticeId }) => {
      requireChange(id)
      await db.write('clearBreakingNotice', { changeId: id, noticeId })
      return { change: requireChange(id) }
    },
    'changes.setStatus': async ({ id, status }) => {
      const row = db.reads.getChange(id)
      if (!row) throw new ProtocolError('not_found', 'That change no longer exists.')
      const usual = changeViews(db)({ ...row, manualStatus: null }).status
      await db.write('updateChange', { id, manualStatus: status === usual ? null : status })
      return { change: requireChange(id) }
    },
    'changes.attention': async () => {
      const toWorkspace = workspaceMapper(db)
      /** Merged and nothing open: no more to merge in this workspace. */
      const mergedOnly = (workspaceId: string) => {
        const pulls = db.reads.listPullRequests(workspaceId)
        const merged =
          pulls.some((pr) => pr.state === 'merged') && !pulls.some((pr) => pr.state === 'open')
        return merged ? { merged } : {}
      }
      const byChange = new Map<string, Workspace[]>()
      for (const workspace of db.reads.listWorkspaces().map(toWorkspace)) {
        byChange.set(workspace.changeId, [...(byChange.get(workspace.changeId) ?? []), workspace])
      }
      const items = db.reads.listChanges().flatMap((change) =>
        changeAttention(
          change.id,
          (byChange.get(change.id) ?? []).map((workspace) => ({
            id: workspace.id,
            setupFailed: workspace.state === 'failed',
            activity: workspace.activity,
            ...mergedOnly(workspace.id),
            pullRequests: db.reads
              .listPullRequests(workspace.id)
              .filter((pr) => pr.state === 'open')
              .map((pr) => ({
                checksState: pr.status?.checksState ?? null,
                reviewDecision: pr.status?.reviewDecision ?? null,
                mergeable: pr.status?.mergeable ?? null,
              })),
          })),
        ),
      )
      return { items }
    },
    'changes.run': async ({ id }) => {
      requireChange(id)
      const service = requireTerminals(terminals)
      const started = await Promise.all(
        db.reads
          .listChangeWorkspaces(id)
          .filter((workspace) => workspace.archivedAt === null)
          .map(async (workspace) => {
            const repo = db.reads.getRepo(workspace.repoId)
            const action = repo && runnable(repo)[0]
            if (!action) return { workspaceId: workspace.id }
            try {
              await service.start(workspace.id, action.id, { cols: 80, rows: 24 })
              return { workspaceId: workspace.id, action: action.name }
            } catch (error) {
              return { workspaceId: workspace.id, error: (error as Error).message }
            }
          }),
      )
      return { workspaces: started }
    },
    'changes.stopRun': async ({ id }) => {
      requireChange(id)
      const service = requireTerminals(terminals)
      let stopped = 0
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        stopped += await service.stopActions(workspace.id)
      }
      return { stopped }
    },
    'changes.branchStatus': async ({ id }) => {
      requireChange(id)
      const found = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.archivedAt !== null) continue
        try {
          const { checkout } = checkoutNamed(workspace.id, undefined)
          if (!existsSync(checkout.path)) throw new Error('The workspace has no files.')
          found.push({
            workspaceId: workspace.id,
            status: await branchStatus(checkout.path, checkout.targetBranch),
          })
        } catch (error) {
          found.push({ workspaceId: workspace.id, error: (error as Error).message })
        }
      }
      return { workspaces: found }
    },
    'changes.openPullRequests': async ({ id }) => {
      requireChange(id)
      const asked: { workspaceId: string; error?: string }[] = []
      const live = db.reads
        .listChangeWorkspaces(id)
        .filter((w) => w.archivedAt === null && w.state === 'ready')
      for (const workspace of live) {
        // One that already has an open pull request is left as it is.
        if (db.reads.listPullRequests(workspace.id).some((pr) => pr.state === 'open')) continue
        try {
          await runAgentAction({ workspaceId: workspace.id, action: 'createPullRequest' })
          asked.push({ workspaceId: workspace.id })
        } catch (error) {
          asked.push({
            workspaceId: workspace.id,
            error: error instanceof Error ? error.message : 'Couldn’t ask its agent.',
          })
        }
      }
      return { asked }
    },
    'changes.replies': async ({ id }) => {
      requireChange(id)
      const log = createSessionLog(db)
      const replies = db.reads
        .listChangeWorkspaces(id)
        .filter((w) => w.archivedAt === null)
        .map((w) => {
          const chat = db.reads.listSessions(w.id).find((s) => s.closedAt === null)
          const said = chat
            ? messageItems(log.read(chat.id)).findLast(
                (item) => item.role === 'assistant' && item.kind === 'text',
              )
            : undefined
          const text = said
            ? said.text.length > 600
              ? `${said.text.slice(0, 600)}…`
              : said.text
            : null
          return { workspaceId: w.id, repo: db.reads.getRepo(w.repoId)?.name ?? 'repository', text }
        })
      return { replies }
    },
    'changes.chats': async ({ id }) => {
      const change = requireChange(id)
      return {
        sessions: db.reads
          .listChangeSessions(id)
          .filter((s) => s.id !== change.coordinatorSessionId && s.closedAt === null)
          .map(toSession),
      }
    },
    'changes.usage': async ({ id }) => {
      const change = requireChange(id)
      const log = createSessionLog(db)
      const parts: {
        label: string
        tokens: number
        costUsd: number | null
        withoutCost: number
      }[] = []
      const sum = (label: string, sessionIds: string[]) => {
        const part = { label, tokens: 0, costUsd: null as number | null, withoutCost: 0 }
        for (const sessionId of sessionIds) {
          const usage = sessionUsage(log.read(sessionId))
          let used = 0
          for (const turn of usage.turns.values()) {
            used +=
              turn.inputTokens + turn.cacheReadTokens + turn.cacheWriteTokens + turn.outputTokens
          }
          part.tokens += used
          if (usage.costUsd !== undefined) part.costUsd = (part.costUsd ?? 0) + usage.costUsd
          else if (used > 0) part.withoutCost += 1
        }
        if (part.tokens > 0) parts.push(part)
      }
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        const repo = db.reads.getRepo(workspace.repoId)?.name ?? 'repository'
        sum(
          repo,
          db.reads.listSessions(workspace.id).map((s) => s.id),
        )
      }
      const chats = db.reads.listChangeSessions(id)
      sum(
        'Coordinator',
        chats.filter((s) => s.id === change.coordinatorSessionId).map((s) => s.id),
      )
      sum(
        'Other chats',
        chats.filter((s) => s.id !== change.coordinatorSessionId).map((s) => s.id),
      )
      return { parts }
    },
    'changes.pullLatest': async ({ id }) => {
      requireChange(id)
      const done = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.archivedAt !== null) continue
        try {
          const { checkout } = checkoutNamed(workspace.id, undefined)
          if (workspace.state !== 'ready' || !existsSync(checkout.path)) {
            throw new Error('The workspace isn’t ready.')
          }
          const result = await pullLatest(checkout.path, checkout.targetBranch)
          done.push({ workspaceId: workspace.id, result })
          // Left for its own agent, in the workspace's own chat, as Resolve conflicts does.
          if (result.result === 'conflict') {
            await runAgentAction({
              workspaceId: workspace.id,
              action: 'resolveConflicts',
            }).catch(() => {})
          }
        } catch (error) {
          done.push({ workspaceId: workspace.id, error: (error as Error).message })
        }
      }
      return { workspaces: done }
    },
    'changes.notes': async ({ id }) => {
      requireChange(id)
      return { text: changeFolder ? readNotes(changeFolder(id)) : '' }
    },
    'changes.setNotes': async ({ id, text }) => {
      requireChange(id)
      if (!changeFolder) throw new ProtocolError('internal', 'No folder is set for changes.')
      writeNotes(changeFolder(id), text)
      return {}
    },
    'changes.coordinator': async ({ id, agent }) => ({
      session: await requireSessions(sessions).coordinator(id, { agent }),
    }),
    'changes.createChat': async ({ changeId, agent }) => ({
      session: await requireSessions(sessions).createChat(changeId, { agent }),
    }),
    'workspaces.list': ({ archived }) => ({
      workspaces: (archived ? db.reads.listArchivedWorkspaces() : db.reads.listWorkspaces()).map(
        workspaceMapper(db),
      ),
    }),
    'workspaces.archiveCheck': ({ id }) => requireArchiver(archiver).check(id),
    'workspaces.archive': async ({ id, ...discard }) => {
      const { workspace } = await requireArchiver(archiver).archive(id, discard)
      // The rest of its change carries on; the coordinator is told.
      const others = db.reads
        .listChangeWorkspaces(workspace.changeId)
        .filter((w) => w.id !== workspace.id && w.state !== 'archived')
      if (others.length > 0)
        tellCoordinator(
          workspace.changeId,
          `${db.reads.getRepo(workspace.repoId)?.name ?? 'A workspace'}’s workspace was archived by the user. The other workspaces carry on.`,
        )
      return { workspace: workspaceMapper(db)(workspace) }
    },
    'workspaces.restore': async ({ id, newBranch }) => {
      const result = await requireArchiver(archiver).restore(id, { newBranch })
      if ('conflict' in result) return result
      void result.initialized.then(async (done) => {
        console.log(`[workspaces] ${done.name} (${done.id}) is restored: ${done.state}`)
        if (done.state === 'ready') await sendQueued(done.id)
      })
      return { workspace: workspaceMapper(db)(result.workspace) }
    },
    'workspaces.setStatus': async ({ id, status }) => {
      const workspace = db.reads.getWorkspace(id)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const usual = statusOf(workspace, db.reads.listPullRequests(id))
      await db.write('updateWorkspace', { id, manualStatus: status === usual ? null : status })
      return {}
    },
    'workspaces.rename': async ({ id, name }) => {
      if (!db.reads.getWorkspace(id)) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      await db.write('updateWorkspace', { id, title: name })
      return {}
    },
    'workspaces.markViewed': async ({ id }) => {
      if (!db.reads.getWorkspace(id)) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      await db.write('updateWorkspace', { id, lastViewedAt: Date.now() })
      return {}
    },
    'workspaces.create': async (input) => {
      const { workspace, sessionId } = await newWorkspace(input)
      return { workspace, sessionId }
    },
    'repos.pullRequests': async ({ id }) => {
      const { github, api } = await onGitHub(id)
      return { pullRequests: await listPullRequests(api, github) }
    },
    'repos.issues': async ({ id }) => {
      const { github, api } = await onGitHub(id)
      return { issues: await listIssues(api, github) }
    },
    'repos.branches': async ({ id }) => {
      const repo = db.reads.getRepo(id)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      // A project's workspaces start from each repository's default branch.
      if (repo.kind === 'project') return { branches: [], defaultBranch: repo.defaultBranch }
      return { branches: await listBranches(repo.rootPath), defaultBranch: repo.defaultBranch }
    },
    'workspaces.runSetup': async ({ id }) => {
      if (!paths) throw new ProtocolError('internal', 'No workspaces folder is configured.')
      const workspace = db.reads.getWorkspace(id)
      const repo = workspace && db.reads.getRepo(workspace.repoId)
      if (!workspace || !repo)
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (workspace.state === 'archived') {
        throw new ProtocolError('invalid_input', 'Unarchive the workspace first.')
      }
      if (workspace.state === 'initializing' || isSetupRunning(id)) {
        throw new ProtocolError('invalid_input', 'The workspace is still being set up.')
      }
      if (!existsSync(workspace.directoryPath)) {
        throw new ProtocolError(
          'not_found',
          'The workspace’s folder is missing, so setup can’t run.',
        )
      }
      // Stored before replying, so a window that refreshes straight away sees it running.
      const started = await db.write('updateWorkspace', {
        id,
        state: hasSetup(db, repo, workspace) ? 'setting_up' : 'ready',
        error: null,
      })
      const done = runSetupScript(
        { db, logsDir: paths.logsDir, shellEnv },
        repo,
        started ?? workspace,
      )
      void done.then(async (row) => {
        console.log(`[workspaces] setup of ${row.name} ended: ${row.state}`)
        if (row.state === 'ready') await sendQueued(row.id)
      })
      return { workspace: workspaceMapper(db)(started ?? workspace) }
    },
    'sessions.list': ({ workspaceId }) => ({
      sessions: requireSessions(sessions).list(workspaceId),
    }),
    'sessions.create': async ({ workspaceId, agent }) => ({
      session: await requireSessions(sessions).create(workspaceId, { agent }),
    }),
    'sessions.setAgent': async ({ sessionId, agent }) => ({
      session: await requireSessions(sessions).setAgent(sessionId, agent),
    }),
    'sessions.send': async ({ sessionId, files, reviewThreadIds, ...message }) => {
      const service = requireSessions(sessions)
      if (!files?.length && !reviewThreadIds?.length) return service.send(sessionId, message)
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      const workspaceId = inWorkspace(session, 'Files and review comments')
      const attached = await attachments.find(workspaceId, files ?? [])
      const review = reviewThreadIds?.length
        ? await reviews.attach(workspaceId, reviewThreadIds)
        : undefined
      const result = await service.send(sessionId, {
        ...message,
        attachments: [...attached, ...(review ? [review.attachment] : [])],
      })
      await review?.sent()
      return result
    },
    'attachments.add': async (request) => ({ attachment: await attachments.add(request) }),
    'attachments.discard': async ({ workspaceId, path }) => {
      await attachments.discard(workspaceId, path)
      return {}
    },
    'attachments.preview': async ({ workspaceId, path }) => ({
      image: await attachments.preview(workspaceId, path),
    }),
    'attachments.prune': async ({ keep }) => ({
      // Without the chats, nothing says what's still needed.
      removed: sessions ? await attachments.prune(attachmentsHeld(), keep) : 0,
    }),
    'agent.commands': async (of) => ({ commands: await requireSessions(sessions).commands(of) }),
    'files.search': async ({ workspaceId, query, filesOnly }) => ({
      files: await searchFiles(workspaceId, query, { filesOnly }),
    }),
    'files.grep': (input) => searchContents(input),
    'artifacts.list': ({ workspaceId }) => requireArtifacts(artifacts).list(workspaceId),
    'artifacts.get': ({ artifactId }) => requireArtifacts(artifacts).get(artifactId),
    'artifacts.publish': async ({ workspaceId, directory }) => ({
      artifact: await requireArtifacts(artifacts).publish(workspaceId, directory),
    }),
    'artifacts.listAll': () => ({ artifacts: requireArtifacts(artifacts).listAll() }),
    'artifacts.delete': async ({ artifactId }) => {
      await requireArtifacts(artifacts).remove(artifactId)
      return {}
    },
    'artifacts.templates': async ({ previews = false }) => ({
      templates: await requireArtifacts(artifacts).listTemplates(previews),
    }),
    'artifacts.template': ({ id, version }) => {
      const { templates } = requireArtifacts(artifacts)
      return {
        template: { ...templates.get(id, version), enabled: templates.enabled(id), preview: null },
        versions: templates.versions(id),
      }
    },
    'artifacts.saveTemplate': async ({ id, name, ...content }) => {
      const { templates } = requireArtifacts(artifacts)
      if (id === undefined) return { id: (await templates.create(name, content)).id }
      await templates.update(id, { name, ...content })
      return { id }
    },
    'artifacts.duplicateTemplate': async ({ id }) => ({
      id: (await requireArtifacts(artifacts).templates.duplicate(id)).id,
    }),
    'artifacts.restoreTemplate': async ({ id, version }) => {
      await requireArtifacts(artifacts).templates.restore(id, version)
      return {}
    },
    'artifacts.deleteTemplate': async ({ id }) => {
      await requireArtifacts(artifacts).templates.remove(id)
      return {}
    },
    'artifacts.setTemplateEnabled': async ({ id, enabled }) => {
      await requireArtifacts(artifacts).templates.setEnabled(id, enabled)
      return {}
    },
    'artifacts.exportTemplate': async ({ id, folder }) => ({
      path: await requireArtifacts(artifacts).templates.exportTo(id, folder),
    }),
    'artifacts.importTemplates': ({ paths }) =>
      requireArtifacts(artifacts).templates.importFrom(paths),
    'apps.list': () => ({ apps: otherApps.apps() }),
    'workspaces.openIn': async ({ workspaceId, appId, path }) => {
      await otherApps.open(workspaceId, appId, path)
      return {}
    },
    'files.list': ({ workspaceId, path }) => listFolder(workspaceId, path),
    'files.read': ({ workspaceId, path }) => readFile(workspaceId, path),
    'files.image': ({ workspaceId, path }) => readImage(workspaceId, path),
    'reviews.list': async ({ workspaceId, ...compared }) => ({
      threads: await reviews.list(workspaceId, compared),
    }),
    'reviews.add': async (comment) => ({ threadId: await reviews.add(comment) }),
    'reviews.reply': async ({ threadId, body }) => {
      await reviews.reply(threadId, body)
      return {}
    },
    'reviews.edit': async ({ commentId, body }) => {
      await reviews.edit(commentId, body)
      return {}
    },
    'reviews.delete': async ({ commentId }) => {
      await reviews.delete(commentId)
      return {}
    },
    'reviews.resolve': async ({ threadId, resolved }) => {
      await reviews.resolve(threadId, resolved)
      return {}
    },
    'reviews.applySuggestion': async ({ commentId, index }) => {
      await reviews.applySuggestion(commentId, index, (workspaceId) => {
        if (sessions?.workspaceBusy(workspaceId)) {
          throw new ProtocolError(
            'invalid_input',
            'A chat in this workspace is working. Stop it before changing files.',
          )
        }
      })
      return {}
    },
    'sessions.resolveApproval': ({ sessionId, requestId, response }) => {
      requireSessions(sessions).resolveApproval(sessionId, requestId, response)
      return {}
    },
    'diff.list': ({ workspaceId, scope, turn }) => diffs.list(workspaceId, scope, turn),
    'diff.turns': ({ workspaceId }) => ({ turns: diffs.turns(workspaceId) }),
    'diff.file': async ({ workspaceId, ...file }) => ({
      diff: await diffs.file(workspaceId, file),
    }),
    'diff.setViewed': async ({ workspaceId, path, version }) => {
      await diffs.setViewed(workspaceId, path, version)
      return {}
    },
    'runs.start': async ({ workspaceId, actionId, cols, rows }) => ({
      terminal: await requireTerminals(terminals).start(workspaceId, actionId, { cols, rows }),
    }),
    'runs.stop': async ({ terminalId }) => {
      await requireTerminals(terminals).stop(terminalId)
      return {}
    },
    'plugins.list': async () => ({ ...(await requirePlugins(plugins).list()), safeMode }),
    'plugins.search': ({ query }) => requirePlugins(plugins).search(query),
    'plugins.image': ({ name, version }) => requirePlugins(plugins).image(name, version),
    'plugins.prepare': ({ name, version }) => requirePlugins(plugins).prepare(name, version),
    'plugins.prepareFolder': ({ path }) => requirePlugins(plugins).prepareFolder(path),
    'plugins.confirm': async ({ token }) => {
      await requirePlugins(plugins).confirm(token)
      return {}
    },
    'plugins.cancel': async ({ token }) => {
      await requirePlugins(plugins).cancel(token)
      return {}
    },
    'plugins.setEnabled': async ({ name, enabled }) => {
      await requirePlugins(plugins).setEnabled(name, enabled)
      return {}
    },
    'plugins.remove': async ({ name }) => {
      await requirePlugins(plugins).remove(name)
      // What it stored goes with it.
      await extensions?.forget(name)
      return {}
    },
    'plugins.checkUpdates': () => requirePlugins(plugins).checkUpdates(),
    'extensions.list': () => requireExtensions(extensions).list(),
    'extensions.openPage': async ({ name, page }) => {
      await requireExtensions(extensions).openPage(name, page)
      return {}
    },
    'extensions.runCommand': async ({ name, command }) => {
      await requireExtensions(extensions).runCommand(name, command)
      return {}
    },
    'extensions.pageRequest': async ({ name, page, message }) => ({
      reply: (await requireExtensions(extensions).pageRequest(name, page, message)) as never,
    }),
    'extensions.setSetting': async ({ name, key, value }) => {
      await requireExtensions(extensions).setSetting(name, key, value)
      return {}
    },
    'extensions.forgetAddress': async ({ name, address }) => {
      await requireExtensions(extensions).forgetAddress(name, address)
      return {}
    },
    'extensions.restart': async ({ name }) => {
      await requireExtensions(extensions).restart(name)
      return {}
    },
    'extensions.board': ({ name, page }) => requireExtensions(extensions).board(name, page),
    'extensions.moveCard': async ({ name, page, cardId, columnId }) => {
      await requireExtensions(extensions).moveCard(name, page, cardId, columnId)
      return {}
    },
    'extensions.cardDetails': async ({ name, page, cardId }) => ({
      details: await requireExtensions(extensions).cardDetails(name, page, cardId),
    }),
    'extensions.cardAction': async ({ name, page, cardId, actionId }) => {
      await requireExtensions(extensions).cardAction(name, page, cardId, actionId)
      return {}
    },
    'extensions.laneAction': async ({ name, page, laneId, actionId }) => {
      await requireExtensions(extensions).laneAction(name, page, laneId, actionId)
      return {}
    },
    'extensions.setBoardOption': async ({ name, page, optionId, value }) => {
      await requireExtensions(extensions).setBoardOption(name, page, optionId, value)
      return {}
    },
    'extensions.openBoardSettings': async ({ name, page }) => {
      await requireExtensions(extensions).openBoardSettings(name, page)
      return {}
    },
    'extensions.answerStart': ({ id, answer }) => {
      requireExtensions(extensions).answerStart(id, answer)
      return {}
    },
    'extensions.answerDialog': ({ id, values }) => {
      requireExtensions(extensions).answerDialog(id, values)
      return {}
    },
    'extensions.searchDialog': async ({ id, field, query }) => ({
      options: await requireExtensions(extensions).searchDialog(id, field, query),
    }),
    // The composer asks on every keystroke: without extensions, nothing is found.
    'extensions.searchMentions': async ({ query, repositoryId }) =>
      extensions ? await extensions.searchMentions(query, repositoryId) : { results: [] },
    'themes.list': () => themes.list(),
    'themes.syntax': ({ id }) => themes.syntax(id),
    'mcp.list': () => ({ servers: requireMcp(mcp).list() }),
    'mcp.save': async (input) => ({ server: await requireMcp(mcp).save(input) }),
    'mcp.setEnabled': async ({ id, enabled }) => {
      await requireMcp(mcp).setEnabled(id, enabled)
      return {}
    },
    'mcp.setUsageLogging': async ({ id, usageLogging }) => {
      await requireMcp(mcp).setUsageLogging(id, usageLogging)
      return {}
    },
    'usage.report': ({ surface }) => {
      usage?.uiUsed(surface)
      return {}
    },
    'mcp.delete': async ({ id }) => {
      await requireMcp(mcp).remove(id)
      return {}
    },
    'mcp.check': async () => ({ statuses: await requireMcp(mcp).check() }),
    'mcp.signOut': async ({ id }) => {
      await requireMcp(mcp).signOut(id)
      return {}
    },
    'spotlight.start': async ({ workspaceId }) => {
      await requireSpotlight(spotlight).start(workspaceId)
      return {}
    },
    'spotlight.stop': async ({ repoId, leave }) => {
      await requireSpotlight(spotlight).stop(repoId, { leave })
      return {}
    },
    'terminals.create': async ({ workspaceId, cols, rows }) => ({
      terminal: await requireTerminals(terminals).create(workspaceId, { cols, rows }),
    }),
    'terminals.signIn': async ({ workspaceId, cols, rows }) => {
      const command = await requireSignInCommand(signInCommand)()
      const service = requireTerminals(terminals)
      const terminal = await service.create(workspaceId, { cols, rows })
      // Typed ahead: the shell reads it once it has started.
      service.write(terminal.id, `${command}\r`)
      return { terminal }
    },
    'terminals.ports': async ({ workspaceId }) => ({
      ports: await requireTerminals(terminals).ports(workspaceId),
    }),
    'terminals.close': async ({ id }) => {
      await requireTerminals(terminals).close(id)
      return {}
    },
    'terminals.write': ({ id, data }) => {
      requireTerminals(terminals).write(id, data)
      return {}
    },
    'terminals.resize': ({ id, cols, rows }) => {
      requireTerminals(terminals).resize(id, { cols, rows })
      return {}
    },
    'sessions.rewind': ({ sessionId, userMessageId, resetFiles }) =>
      requireSessions(sessions).rewind(sessionId, userMessageId, { resetFiles }),
    'sessions.undoFileChanges': async ({ sessionId, turnId, path }) => {
      await requireSessions(sessions).undoFileChanges(sessionId, turnId, path)
      return {}
    },
    'sessions.editQueued': async ({ sessionId, id, message }) => {
      await requireSessions(sessions).editQueued(sessionId, id, message)
      return {}
    },
    'sessions.moveQueued': async ({ sessionId, id, before }) => {
      await requireSessions(sessions).moveQueued(sessionId, id, before)
      return {}
    },
    'sessions.cancelQueued': async ({ sessionId, id }) => {
      await requireSessions(sessions).cancelQueued(sessionId, id)
      return {}
    },
    'sessions.steerQueued': ({ sessionId, id }) =>
      requireSessions(sessions).steerQueued(sessionId, id),
    'sessions.pauseQueue': async ({ sessionId, paused }) => {
      await requireSessions(sessions).pauseQueue(sessionId, paused)
      return {}
    },
    'sessions.resumeAfterLimit': async ({ sessionId, model }) => {
      await requireSessions(sessions).resumeAfterLimit(sessionId, { model })
      return {}
    },
    'sessions.retryAfterSignIn': async ({ sessionId, model }) => {
      await requireSessions(sessions).retryAfterSignIn(sessionId, { model })
      return {}
    },
    'sessions.scheduleLimitResume': async ({ sessionId, scheduled }) => {
      await requireSessions(sessions).scheduleLimitResume(sessionId, scheduled)
      return {}
    },
    'sessions.dismissLimit': async ({ sessionId }) => {
      await requireSessions(sessions).dismissLimit(sessionId)
      return {}
    },
    'sessions.holdQueued': async ({ sessionId, id, held }) => {
      await requireSessions(sessions).holdQueued(sessionId, id, held)
      return {}
    },
    'sessions.close': async ({ sessionId, discard }) => {
      await requireSessions(sessions).close(sessionId, { discard })
      return {}
    },
    'sessions.reopen': async ({ sessionId }) => {
      await requireSessions(sessions).reopen(sessionId)
      return {}
    },
    'sessions.markViewed': async ({ sessionId }) => {
      await requireSessions(sessions).markViewed(sessionId)
      return {}
    },
    'sessions.fork': async ({ sessionId, turnId }) => {
      const service = requireSessions(sessions)
      const source = db.reads.getSession(sessionId)
      if (!source) throw new ProtocolError('not_found', 'That session no longer exists.')
      const log = createSessionLog(db)
      let events = log.read(sessionId)
      if (turnId !== undefined) {
        const turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        if (!turn) throw new ProtocolError('invalid_input', 'That turn is no longer in the chat.')
        const end = turn.endIndex
        if (end !== null) events = events.filter((event) => event.sessionIndex <= end)
      }
      if (!events.some((e) => e.type === 'userMessage' && e.state === 'sent')) {
        throw new ProtocolError('invalid_input', 'There’s nothing in this chat to fork yet.')
      }
      const title = source.title ?? 'a chat'
      let document = Buffer.from(chatTranscript(title, events))
      // A very long chat keeps its latest part.
      if (document.length > MAX_ATTACHMENT_DATA_BYTES) {
        document = document.subarray(document.length - MAX_ATTACHMENT_DATA_BYTES)
      }
      // Saved first: a chat that couldn't take its transcript isn't left behind.
      const workspaceId = inWorkspace(source, 'Forking')
      const file = await attachments.add({
        workspaceId,
        name: `Transcript of ${title.slice(0, 80)}.md`,
        data: document.toString('base64'),
      })
      const session = await service.create(workspaceId, {
        title: `Fork of ${title}`.slice(0, 200),
        model: source.model ?? undefined,
      })
      return { session, file }
    },
    'sessions.handOff': async ({ sessionId, agent, kind, model }) => {
      const service = requireSessions(sessions)
      const source = db.reads.getSession(sessionId)
      if (!source) throw new ProtocolError('not_found', 'That session no longer exists.')
      const log = createSessionLog(db)
      const said = (events: readonly StoredSessionEvent[]) =>
        events.some((e) => e.type === 'userMessage' && e.state === 'sent' && !e.revertedAt)
      if (!said(log.read(sessionId))) {
        throw new ProtocolError('invalid_input', 'There’s nothing in this chat to hand over yet.')
      }
      if (source.status === 'running' || source.status === 'waiting_for_user') {
        throw new ProtocolError('invalid_input', 'Wait for this chat to finish its turn first.')
      }
      const title = source.title ?? 'a chat'
      let name: string
      let text: string
      if (kind === 'summary') {
        // The chat's own agent writes it, in a turn of the chat itself.
        const asked = await service.send(sessionId, { message: HANDOFF_PROMPT, mode: 'queue' })
        const turnId = asked.turnId
        if (asked.state !== 'sent' || !turnId) {
          throw new ProtocolError('invalid_input', 'This chat couldn’t be asked just now.')
        }
        const deadline = Date.now() + 10 * 60_000
        let turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        while (turn?.outcome === 'running' || !turn) {
          if (Date.now() > deadline) {
            throw new ProtocolError('internal', 'Writing the handoff took too long.')
          }
          await new Promise((resolve) => setTimeout(resolve, 400))
          turn = log.turns(sessionId).find((t) => t.turnId === turnId)
        }
        const end = turn.endIndex
        const events = log
          .read(sessionId)
          .filter(
            (e) => e.sessionIndex >= turn.startIndex && (end === null || e.sessionIndex <= end),
          )
        const reply = lastReply(events)
        if (turn.outcome === 'failed' || !reply) {
          throw new ProtocolError('internal', 'The agent didn’t write a handoff. Try again.')
        }
        name = `Handoff from ${title.slice(0, 80)}.md`
        text = `# Handoff from ${title}\n\n${reply}\n`
      } else {
        const events = log.read(sessionId).filter((e) => !e.revertedAt)
        name = `Transcript of ${title.slice(0, 80)}.md`
        text = chatTranscript(
          title,
          events,
          AGENT_LABELS[isAgentType(source.agentType) ? source.agentType : 'claude'],
        )
      }
      let document = Buffer.from(text)
      // A very long chat keeps its latest part.
      if (document.length > MAX_ATTACHMENT_DATA_BYTES) {
        document = document.subarray(document.length - MAX_ATTACHMENT_DATA_BYTES)
      }
      // Saved first: a chat that couldn't take its document isn't left behind.
      const workspaceId = inWorkspace(source, 'Handing off')
      const file = await attachments.add({
        workspaceId,
        name,
        data: document.toString('base64'),
      })
      const session = await service.create(workspaceId, {
        title: `${kind === 'summary' ? 'Handoff' : 'Continuing'}: ${title}`.slice(0, 200),
        agent,
        ...(model && { model }),
      })
      return { session, file }
    },
    'sessions.interrupt': async ({ sessionId }) => {
      await requireSessions(sessions).interrupt(sessionId)
      return {}
    },
    'workspaces.cancelSetup': ({ id }) => ({ cancelled: cancelSetupScript(id) }),
    'workspaces.readLog': ({ id, log }) => {
      const workspace = db.reads.getWorkspace(id)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (log === 'archive') return readTail(paths ? archiveLogPath(paths, id) : null)
      return readTail(log === 'setup' ? workspace.setupLogPath : workspace.initLogPath)
    },
  }
}

/** The `count` stream: emits from..to, `intervalMs` apart (a round-trip check). */
export const countStream: StreamHandlers['count'] = async ({ from, to, intervalMs }, sink) => {
  for (let n = from; n <= to; n++) {
    if (n > from && intervalMs > 0) {
      await sleep(intervalMs, undefined, { signal: sink.signal }).catch(() => {})
    }
    if (!sink.next({ n })) return
  }
}

/** Runs until the window unsubscribes or the connection closes. */
function untilAborted(signal: AbortSignal, onStop: () => void): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      onStop()
      resolve()
    }
    if (signal.aborted) finish()
    else signal.addEventListener('abort', finish, { once: true })
  })
}

export function createStreamHandlers({
  db,
  sessions,
  sidebarUpdates,
  terminals,
  spotlight,
  mcp,
  github,
  pullRequests,
  pullRequestPoller,
  notices,
  artifacts,
  extensions,
}: Pick<
  HandlerContext,
  | 'db'
  | 'sessions'
  | 'sidebarUpdates'
  | 'terminals'
  | 'spotlight'
  | 'mcp'
  | 'github'
  | 'pullRequests'
  | 'pullRequestPoller'
  | 'notices'
  | 'artifacts'
  | 'extensions'
>): StreamHandlers {
  const diffs = createDiffService(db)
  return {
    count: countStream,
    'extensions.events': async (_input, sink) => {
      const stop = extensions?.watch((event) => {
        sink.next(event)
      })
      // What was missed before this: ask again.
      sink.next({ type: 'changed' })
      for (const waiting of extensions?.openDialogs() ?? []) sink.next(waiting)
      await untilAborted(sink.signal, () => stop?.())
    },
    'notices.watch': async (_input, sink) => {
      const stop = notices?.watch((notice) => {
        sink.next(notice)
      })
      await untilAborted(sink.signal, () => stop?.())
    },
    'diff.changes': async ({ workspaceId }, sink) => {
      const changed = () => {
        sink.next({ at: Date.now() })
      }
      const stop = await diffs.watch(workspaceId, changed)
      // A publish changes nothing in the checkout, but the artifacts shown.
      const unwatch = artifacts?.watch(workspaceId, changed)
      // Sent once watching, so nothing changes unnoticed after it.
      changed()
      await untilAborted(sink.signal, () => {
        unwatch?.()
        stop()
      })
    },
    'terminals.output': async ({ id, cols, rows }, sink) => {
      const stop = requireTerminals(terminals).subscribe(id, { cols, rows }, (output) => {
        sink.next(output)
      })
      await untilAborted(sink.signal, stop)
    },
    'terminals.list': async ({ workspaceId }, sink) => {
      const stop = requireTerminals(terminals).watch(workspaceId, (list) => {
        sink.next({ terminals: list })
      })
      await untilAborted(sink.signal, stop)
    },
    'mcp.signIn': async ({ id }, sink) => {
      try {
        await requireMcp(mcp).signIn(id, {
          signal: sink.signal,
          onUrl: (url) => {
            sink.next({ state: 'waiting', url })
          },
        })
      } catch (error) {
        // The window stopped waiting.
        if (sink.signal.aborted) return
        throw error
      }
      sink.next({ state: 'done' })
    },
    'spotlight.watch': async ({ repoId }, sink) => {
      const stop = requireSpotlight(spotlight).watch(repoId, (status) => {
        sink.next(status)
      })
      await untilAborted(sink.signal, stop)
    },
    'github.status': async (_input, sink) => {
      const auth = requireGitHub(github)
      if (!sink.next(auth.status())) return
      const stop = auth.watch((status) => {
        sink.next(status)
      })
      // Each window that opens asks GitHub once; the watch carries the answer.
      void auth.check()
      await untilAborted(sink.signal, stop)
    },
    'pullRequests.list': async ({ workspaceId }, sink) => {
      const service = requirePullRequests(pullRequests)
      if (!sink.next({ pullRequests: service.list(workspaceId) })) return
      const stop = service.watch(workspaceId, (list) => {
        sink.next({ pullRequests: list })
      })
      // Opening a workspace asks GitHub about its pull requests; the watch carries the answer.
      // While it's on screen it's polled often.
      void service.refresh(workspaceId).catch(() => undefined)
      const unfocus = pullRequestPoller?.focus(workspaceId)
      await untilAborted(sink.signal, () => {
        stop()
        unfocus?.()
      })
    },
    'sidebar.updated': async (_input, sink) => {
      // One straight away, so a window that (re)subscribes loads the current state.
      if (!sink.next({ at: Date.now() })) return
      const stop = sidebarUpdates?.subscribe(() => {
        sink.next({ at: Date.now() })
      })
      await untilAborted(sink.signal, () => stop?.())
    },
    'sessions.events': async ({ sessionId, afterIndex }, sink) => {
      if (!sessions) throw new ProtocolError('internal', 'Sessions aren’t available.')
      // Runs until the window unsubscribes or the connection closes.
      await new Promise<void>((resolve) => {
        let done = false
        let stop: (() => void) | undefined
        const finish = () => {
          done = true
          stop?.()
          resolve()
        }
        stop = sessions.subscribe(sessionId, afterIndex, (item) => {
          if (!done && !sink.next(item)) finish()
        })
        if (done) stop()
        if (sink.signal.aborted) finish()
        else sink.signal.addEventListener('abort', finish, { once: true })
      })
    },
  }
}
