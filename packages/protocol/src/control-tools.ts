import { z } from 'zod'
import { AGENT_TYPES } from './models.ts'
import { MAX_PROJECT_REPOS, MIN_PROJECT_REPOS, ProjectName } from './projects.ts'
import { WORKSPACE_STATUSES } from './workspace-status.ts'

/**
 * The control tools: agents managing workspaces, chats, repositories, sections
 * and pull requests, when "Allow agents to edit workspaces" is on. Inputs and the items they
 * return, shared by the server and its contract tests.
 */

/** "Allow agents to edit workspaces": off by default. */
export const AGENT_CONTROL_SETTING = 'agent.allowWorkspaceEdits'

/** The only control tool that asks the user first. */
export const ASKING_CONTROL_TOOLS = ['UpdateRepositorySettings'] as const

// ——— Conventions ———

const uuid = z.uuid()
const id = z.string().min(1).max(100)
const ids = (max: number) => z.array(id).min(1).max(max)
const sort = <F extends [string, ...string[]]>(fields: F) =>
  z.object({ field: z.enum(fields), direction: z.enum(['asc', 'desc']).optional() }).optional()
const listing = {
  limit: z.int().min(1).max(200).optional(),
  cursor: z.string().max(200).optional(),
}

export const TOOL_ERROR_CODES = [
  'invalid_input',
  'invalid_cursor',
  'not_found',
  'forbidden',
  'conflict',
  'timeout',
  'unavailable',
  'internal',
  'rate_limited',
] as const
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number]

export const ToolError = z.object({
  code: z.enum(TOOL_ERROR_CODES),
  message: z.string(),
  retryAfterSeconds: z.number().optional(),
})
export type ToolError = z.infer<typeof ToolError>

// ——— What the tools return ———

export const WorkspaceItem = z.object({
  id: z.string(),
  name: z.string(),
  repositoryId: z.string(),
  branch: z.string().nullable(),
  targetBranch: z.string(),
  path: z.string(),
  state: z.enum(['initializing', 'setting_up', 'ready', 'failed', 'archived']),
  failureReason: z.string().nullable(),
  /** Set by the user, or else worked out from its chats and pull requests. */
  status: z.enum(WORKSPACE_STATUSES),
  sectionId: z.string().nullable(),
  createdAt: z.number(),
  lastActivityAt: z.number().nullable(),
  /** A project's workspace only: its repositories' checkouts, in folders of `path`. */
  checkouts: z
    .array(
      z.object({
        repositoryId: z.string(),
        directory: z.string(),
        branch: z.string(),
        targetBranch: z.string(),
      }),
    )
    .optional(),
})
export type WorkspaceItem = z.infer<typeof WorkspaceItem>

export const SESSION_STATES = ['idle', 'running', 'waiting_for_user', 'error'] as const

export const SessionItem = z.object({
  id: z.string(),
  workspaceId: z.string(),
  title: z.string().nullable(),
  agent: z.string(),
  model: z.string().nullable(),
  state: z.enum(SESSION_STATES),
  /** Closed by the user or an agent; its messages are kept. */
  archived: z.boolean(),
  createdAt: z.number(),
  lastMessageAt: z.number().nullable(),
})
export type SessionItem = z.infer<typeof SessionItem>

export const RepositoryItem = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  defaultBranch: z.string(),
  remoteUrl: z.string().nullable(),
  /** A project only (it has no path of its own): the repositories it groups. */
  repositoryIds: z.array(z.string()).optional(),
})
export type RepositoryItem = z.infer<typeof RepositoryItem>

export const SectionItem = z.object({
  id: z.string(),
  name: z.string(),
  emoji: z.string().nullable(),
  kind: z.enum(['custom', 'pinned']),
  sortOrder: z.number(),
})
export type SectionItem = z.infer<typeof SectionItem>

export const LinkedPullRequestItem = z.object({
  id: z.string(),
  workspaceId: z.string(),
  repositoryId: z.string(),
  pullRequestRepository: z.string(),
  number: z.int(),
  url: z.string(),
  state: z.enum(['open', 'closed', 'merged']).nullable(),
  linkSource: z.enum(['agent', 'user', 'branch-match']),
  linkedAt: z.number(),
})
export type LinkedPullRequestItem = z.infer<typeof LinkedPullRequestItem>

/** A chat message as the control tools show it. */
export const MessageItem = z.object({
  index: z.int(),
  role: z.enum(['user', 'assistant']),
  kind: z.enum(['text', 'tool_call', 'error']),
  text: z.string(),
  toolName: z.string().optional(),
  createdAt: z.number(),
})
export type MessageItem = z.infer<typeof MessageItem>

export const ModelItem = z.object({
  agent: z.string(),
  id: z.string(),
  label: z.string(),
  effortLevels: z.array(z.string()),
  defaultEffortLevel: z.string().nullable(),
})

export const RepositorySettings = z.object({
  setupScript: z.string().nullable(),
  archiveScript: z.string().nullable(),
  runScript: z.string().nullable(),
  runMode: z.enum(['concurrent', 'nonconcurrent']),
  actions: z.array(z.object({ id: z.string(), name: z.string(), command: z.string() })),
})

// ——— Inputs ———

const firstMessage = {
  messageId: uuid,
  model: z.string().max(100).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  message: z.string().trim().min(1).max(100_000),
}

export const controlToolInputs = {
  WhoAmI: {},

  ListWorkspaces: {
    filter: z
      .object({
        states: z.array(WorkspaceItem.shape.state).optional(),
        statuses: z.array(z.enum(WORKSPACE_STATUSES)).optional(),
        repositoryIds: z.array(id).optional(),
        branch: z.string().max(255).optional(),
      })
      .optional(),
    sort: sort(['lastActivityAt', 'createdAt']),
    ...listing,
  },
  GetWorkspaces: { ids: ids(100) },
  CreateWorkspace: {
    workspaceId: uuid,
    repositoryId: id.optional(),
    baseBranch: z.string().min(1).max(255).optional(),
    sectionId: id.optional(),
    firstSession: z.object({
      sessionId: uuid,
      /** The agent to run; the user's default for new chats when left out. */
      agent: z.enum(AGENT_TYPES).optional(),
      ...firstMessage,
    }),
  },
  MoveWorkspacesToSection: { ids: ids(20), sectionId: id.nullable() },
  ArchiveWorkspaces: { ids: ids(20) },

  ListSessions: {
    filter: z
      .object({
        workspaceIds: z.array(id).optional(),
        repositoryIds: z.array(id).optional(),
        states: z.array(z.enum(SESSION_STATES)).optional(),
        /** True for closed chats only; open ones otherwise. */
        archived: z.boolean().optional(),
      })
      .optional(),
    sort: sort(['lastMessageAt', 'createdAt']),
    ...listing,
  },
  GetSessions: { ids: ids(100) },
  CreateSession: {
    sessionId: uuid,
    workspaceId: id.optional(),
    /** The agent to run; the user's default for new chats when left out. */
    agent: z.enum(AGENT_TYPES).optional(),
    ...firstMessage,
  },
  SendSessionMessage: {
    sessionId: id,
    messageId: uuid,
    message: firstMessage.message,
    mode: z.enum(['steer', 'queue']).optional(),
  },
  WaitForSessions: {
    ids: ids(50),
    until: z.enum(['allSettled', 'anySettled']).optional(),
    timeoutMs: z.int().min(0).max(50_000).optional(),
  },
  ListSessionMessages: {
    sessionId: id,
    filter: z
      .object({ afterIndex: z.int().optional(), beforeIndex: z.int().optional() })
      .optional(),
    sort: z
      .object({ field: z.literal('index'), direction: z.enum(['asc', 'desc']).optional() })
      .optional(),
    ...listing,
  },
  RenameSessions: { ids: ids(20), title: z.string().trim().min(1).max(200) },
  CancelSessions: { ids: ids(20) },
  ArchiveSessions: { ids: ids(20) },
  ListModels: {},

  ListRepositories: {
    filter: z.object({ name: z.string().max(200).optional() }).optional(),
    ...listing,
  },
  AddRepository: { repositoryId: uuid, path: z.string().min(1).max(4096) },
  CloneRepository: {
    repositoryId: uuid,
    url: z.string().min(1).max(2000),
    parentDirectory: z.string().min(1).max(4096).optional(),
  },
  CreateProject: {
    projectId: uuid,
    name: ProjectName,
    repositoryIds: ids(MAX_PROJECT_REPOS).min(MIN_PROJECT_REPOS),
  },
  AddRepositoriesToProject: { projectId: id, repositoryIds: ids(MAX_PROJECT_REPOS) },
  GetRepositorySettings: {},
  UpdateRepositorySettings: {
    setupScript: z.string().max(100_000).optional(),
    archiveScript: z.string().max(100_000).optional(),
    runScript: z.string().max(100_000).optional(),
    runMode: z.enum(['concurrent', 'nonconcurrent']).optional(),
    actions: z
      .array(
        z.object({
          id: id,
          name: z.string().trim().min(1).max(100),
          command: z.string().max(10_000),
        }),
      )
      .max(50)
      .optional(),
    removeActionIds: z.array(id).max(50).optional(),
  },

  ListSections: { ...listing },
  GetSections: { ids: ids(100) },
  CreateSection: {
    sectionId: uuid,
    name: z.string().trim().min(1).max(100),
    emoji: z.string().max(16).optional(),
  },
  RenameSections: { ids: ids(20), name: z.string().trim().min(1).max(100) },
  DeleteSections: { ids: ids(20) },

  LinkPullRequest: { id: uuid, url: z.string().min(1).max(500), workspaceId: id.optional() },
  UnlinkPullRequests: { ids: ids(20) },
  ListWorkspacePullRequests: { workspaceId: id.optional() },
} satisfies Record<string, z.ZodRawShape>

export type ControlToolName = keyof typeof controlToolInputs
export type ControlToolInput<N extends ControlToolName> = z.infer<
  z.ZodObject<(typeof controlToolInputs)[N]>
>
