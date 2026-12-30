import { open } from 'node:fs/promises'
import {
  type AgentAction,
  type CommandInput,
  derivedStatus,
  ProtocolError,
  type Repo,
  type SettingKeyOf,
  type Workspace,
} from '@batonstand/protocol'
import type { ArtifactService } from '../artifacts/service.ts'
import type { createAttachmentService } from '../attachments/service.ts'
import { changeMapper } from '../changes/mapper.ts'
import type { ReferenceService } from '../changes/references.ts'
import type { Database } from '../db/index.ts'
import type { createDiffService } from '../diff/service.ts'
import type { ExtensionManager } from '../extensions/manager.ts'
import type { createContentSearch } from '../files/grep.ts'
import type { createImageReader } from '../files/image.ts'
import type { createFileReader } from '../files/read.ts'
import type { createFileSearch } from '../files/search.ts'
import type { createFileLister } from '../files/tree.ts'
import type { GitHubAuth } from '../github/auth.ts'
import type { GitHubClient } from '../github/client.ts'
import type { MergeSettings } from '../github/merge.ts'
import type { PullRequestPoller } from '../github/poller.ts'
import type { ActionContext } from '../github/prompts.ts'
import type { PullRequestService } from '../github/pull-requests.ts'
import type { McpService } from '../mcp/service.ts'
import type { Notices } from '../notices.ts'
import type { createOpenIn, OpenInOptions } from '../open-in/service.ts'
import type { PluginService } from '../plugins/service.ts'
import type { createReviewService } from '../reviews/service.ts'
import type { Secrets } from '../secrets.ts'
import type { SessionService } from '../sessions/service.ts'
import type { SidebarUpdates } from '../sidebar-updates.ts'
import type { SpotlightService } from '../spotlight/service.ts'
import type { TerminalService } from '../terminals/service.ts'
import type { createThemeService } from '../themes/service.ts'
import type { Usage } from '../usage/usage.ts'
import type { Archiver } from '../workspaces/archive.ts'
import type { WorkspacePaths } from '../workspaces/create.ts'
import { shownName } from '../workspaces/names.ts'
import type { createRepoRemover } from '../workspaces/remove.ts'
import { isSetupWaiting } from '../workspaces/setup.ts'
import type { Env } from '../workspaces/shell-env.ts'
import { activityOf, isUnread } from '../workspaces/status.ts'

export interface HandlerContext {
  db: Database
  secrets: Secrets
  /** Where workspaces and their logs go; without it, creating one fails (some tests). */
  paths?: WorkspacePaths
  /** Chat sessions; without it, session commands fail (some tests). */
  sessions?: SessionService
  /** The folder a change's chats and notes are kept in. */
  changeFolder?: (changeId: string) => string
  /** The repositories changes read for context; without it, reading one fails (some tests). */
  references?: ReferenceService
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

export function requireArchiver(archiver: Archiver | undefined): Archiver {
  if (!archiver) throw new ProtocolError('internal', 'Archiving isn’t available.')
  return archiver
}

export function requireGitHub(github: GitHubAuth | undefined): GitHubAuth {
  if (!github) throw new ProtocolError('internal', 'GitHub isn’t available.')
  return github
}

export function requirePullRequests(service: PullRequestService | undefined): PullRequestService {
  if (!service) throw new ProtocolError('internal', 'Pull requests aren’t available.')
  return service
}

export function requireSignInCommand(command: (() => Promise<string>) | undefined) {
  if (!command) throw new ProtocolError('invalid_input', 'Signing in isn’t available.')
  return command
}

export function requireTerminals(terminals: TerminalService | undefined): TerminalService {
  if (!terminals) throw new ProtocolError('internal', 'Terminals aren’t available.')
  return terminals
}

export function requirePlugins(plugins: PluginService | undefined): PluginService {
  if (!plugins) throw new ProtocolError('internal', 'Plugins aren’t available.')
  return plugins
}

export function requireExtensions(extensions: ExtensionManager | undefined): ExtensionManager {
  if (!extensions) throw new ProtocolError('internal', 'Extensions aren’t available.')
  return extensions
}

export function requireMcp(mcp: McpService | undefined): McpService {
  if (!mcp) throw new ProtocolError('internal', 'MCP servers aren’t available.')
  return mcp
}

export function requireSpotlight(spotlight: SpotlightService | undefined): SpotlightService {
  if (!spotlight) throw new ProtocolError('internal', 'Spotlight testing isn’t available.')
  return spotlight
}

export function requireArtifacts(artifacts: ArtifactService | undefined): ArtifactService {
  if (!artifacts) throw new ProtocolError('internal', 'Artifacts aren’t available.')
  return artifacts
}

export function requireSessions(sessions: SessionService | undefined): SessionService {
  if (!sessions) throw new ProtocolError('internal', 'Sessions aren’t available.')
  return sessions
}

export function toRepo({
  id,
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
}: Repo): Repo {
  return {
    id,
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

export const LOG_TAIL_BYTES = 256 * 1024

/** The last `LOG_TAIL_BYTES` of a file, or null if it doesn't exist. */
export async function readTail(path: string | null) {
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

export type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
export type SessionStatus = ReturnType<Database['reads']['sessionStatuses']>[number]['status']

/** The status a workspace has unless the user set one. */
export const statusOf = (row: WorkspaceRow, links: readonly { state: string | null }[]) =>
  derivedStatus({
    archived: row.state === 'archived',
    pullRequests: links.map((link) => link.state),
    active: row.lastActivityAt !== null,
  })

/**
 * The workspace a chat is in, for what needs one (attached files go in its `.context`). A chat
 * about a whole change has none: `what` is refused for it.
 */
export function inWorkspace(session: { workspaceId: string | null }, what: string): string {
  if (session.workspaceId) return session.workspaceId
  throw new ProtocolError('invalid_input', `${what} works only in a workspace’s chat.`)
}

/** Changes as the window sees them, with their workspaces' statuses. */
export function changeViews(db: Database) {
  const toWorkspace = workspaceMapper(db)
  const rows = [...db.reads.listWorkspaces(), ...db.reads.listArchivedWorkspaces()]
  const statuses = new Map(rows.map((row) => [row.id, toWorkspace(row).status]))
  return changeMapper(db, (id) => statuses.get(id))
}

/** Workspaces as the window sees them, with their chats' status. */
export function workspaceMapper(db: Database) {
  const byWorkspace = new Map<string, { ids: string[]; statuses: SessionStatus[] }>()
  for (const { id, workspaceId, status, closedAt } of db.reads.sessionStatuses()) {
    if (!workspaceId) continue
    const entry = byWorkspace.get(workspaceId) ?? { ids: [], statuses: [] }
    if (closedAt === null) entry.ids.push(id)
    entry.statuses.push(status)
    byWorkspace.set(workspaceId, entry)
  }
  const linked = Map.groupBy(db.reads.linkedPullRequests(), (link) => link.workspaceId)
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

/** What the handler groups share: the app's services and the helpers built on them. */
export interface Kit extends HandlerContext {
  safeMode: boolean
  themes: ReturnType<typeof createThemeService>
  diffs: ReturnType<typeof createDiffService>
  reviews: ReturnType<typeof createReviewService>
  attachments: ReturnType<typeof createAttachmentService>
  remover: ReturnType<typeof createRepoRemover>
  tellCoordinator: (changeId: string, message: string) => Promise<void>
  textSetting: (key: SettingKeyOf<string>) => string | undefined
  actionMessage: (
    workspaceId: string,
    action: AgentAction,
    options?: Pick<ActionContext, 'draft' | 'title' | 'body'>,
  ) => Promise<string>
  onGitHub: (repoId: string) => Promise<{
    repo: Repo
    remote: string
    github: string
    api: GitHubClient
  }>
  linkedPull: (id: string) => LinkedPull
  settingsOf: (api: GitHubClient, githubRepo: string) => Promise<MergeSettings>
  forgetMergeSettings: (githubRepo: string) => void
  threadOf: (id: string, threadId: string) => { row: PullRow; api: GitHubClient }
  attachmentsHeld: () => Set<string>
  searchFiles: ReturnType<typeof createFileSearch>
  searchContents: ReturnType<typeof createContentSearch>
  readFile: ReturnType<typeof createFileReader>
  readImage: ReturnType<typeof createImageReader>
  listFolder: ReturnType<typeof createFileLister>
  otherApps: ReturnType<typeof createOpenIn>
  sendQueued: (workspaceId: string) => Promise<void>
  runAgentAction: (input: CommandInput<'workspaces.agentAction'>) => Promise<{ sessionId: string }>
  newWorkspace: (
    input: CommandInput<'workspaces.create'>,
    options?: { keepFiles?: boolean; briefedLater?: boolean },
  ) => Promise<{
    workspace: Workspace
    sessionId: string | undefined
    initialized: Promise<unknown>
  }>
}

type PullRow = NonNullable<ReturnType<Database['reads']['getPullRequest']>>
interface LinkedPull {
  row: PullRow
  status: NonNullable<PullRow['status']>
  api: GitHubClient
  pull: { githubRepo: string; number: number; nodeId: string }
}
