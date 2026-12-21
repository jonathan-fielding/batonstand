export {
  CLAUDE_EXECUTABLE_SETTING,
  DEFAULT_SCROLLBACK,
  MAX_SCROLLBACK,
  MIN_SCROLLBACK,
  parseClaudeExecutable,
  parseScrollback,
  TERMINAL_SCROLLBACK_SETTING,
} from './advanced.ts'
export {
  AgentQuestion,
  APPROVAL_DECISIONS,
  ApprovalDecision,
  ApprovalRequest,
  ApprovalResponse,
  abandonedResponse,
  CLAUDE_TOOL_APPROVALS_SETTING,
  EDIT_TOOLS,
  GENERAL_PROMPT_SETTING,
  planFeedbackMessage,
  readPlanFeedback,
} from './approvals.ts'
export {
  FileAttachment,
  FoundFile,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_DATA_BYTES,
  MAX_ATTACHMENTS,
  MAX_PREVIEW_BYTES,
  MessageAttachment,
  ReviewAttachment,
} from './attachments.ts'
export {
  ENVIRONMENT_SETTING,
  type EnvironmentSettingKey,
  EnvironmentVariables,
  MAX_VARIABLE_LENGTH,
  parseEnvironmentVariables,
  problemWithVariableName,
  problemWithVariableValue,
  repoEnvironmentSetting,
} from './environment.ts'
export {
  decodeTarget,
  displayMessage,
  EXTENSION_MENTION,
  type ExtensionMention,
  extensionMentionTarget,
  formatExtensionMention,
  formatMention,
  MENTION,
  mentionLabel,
  mentionText,
  parseExtensionMention,
} from './mentions.ts'
export {
  MAX_REPO_PROMPT_LENGTH,
  REPO_PROMPT_KEYS,
  RepoPromptKey,
  RepoPrompts,
  repoPrompt,
} from './repo-prompts.ts'
/** Version of the renderer ↔ main ↔ backend protocol. Bump on breaking changes. */
export const PROTOCOL_VERSION = 1

export type {
  AgentRunner,
  AgentType,
  EffortLevel,
  RunnerListeners,
  RunnerOutput,
  RunnerStatus,
  TurnConfig,
  TurnRequest,
} from './agent-runner.ts'
export * from './artifact-tools.ts'
export * from './artifacts.ts'
export {
  COMPLETION_SOUNDS,
  CompletionSound,
  DEFAULT_SOUND,
  NOTIFICATIONS_SETTING,
  SOUND_SETTING,
} from './attention.ts'
export type { BackendCrash, BackendStatus } from './backend-lifecycle.ts'
export {
  AGENT_PREVIEW_SETTING,
  BrowserAction,
  type BrowserToolInput,
  type BrowserToolName,
  browserToolInputs,
  MAX_BROWSER_ACTIONS,
  PreviewOperation,
  PreviewReply,
  type PreviewRequest,
} from './browser-tools.ts'
export {
  ATTENTION_REASONS,
  type AttentionInput,
  AttentionReason,
  ChangeAttention,
  changeAttention,
  changeStatus,
} from './change-status.ts'
export {
  CHANGE_TOOLS_FOR,
  type ChangeChatRole,
  type ChangeToolInput,
  type ChangeToolName,
  changeToolInputs,
  SAFE_RELEASE_APPROACHES,
} from './change-tools.ts'
export {
  type ClientEndpoint,
  type ClientOptions,
  createClient,
  type ProtocolClient,
  type StreamHandlers,
} from './client.ts'
export {
  AGENT_CONTROL_SETTING,
  ASKING_CONTROL_TOOLS,
  type ControlToolInput,
  type ControlToolName,
  controlToolInputs,
  LinkedPullRequestItem,
  MessageItem,
  ModelItem,
  RepositoryItem,
  RepositorySettings,
  SectionItem,
  SessionItem,
  TOOL_ERROR_CODES,
  ToolError,
  type ToolErrorCode,
  WorkspaceItem,
} from './control-tools.ts'
export {
  ArchiveCheck,
  BreakingNotice,
  Change,
  ChangeRef,
  type CommandDefinition,
  type CommandInput,
  type CommandName,
  type CommandOutput,
  commands,
  type ParsedCommandInput,
  type ParsedStreamInput,
  Repo,
  RestoreConflict,
  SecretStatus,
  SidebarGroup,
  SidebarSection,
  type StreamDefinition,
  type StreamInput,
  type StreamItem,
  type StreamName,
  storageKey,
  streams,
  Workspace,
  WorkspaceActivity,
  WorkspaceState,
} from './definitions.ts'
export type { DesktopApi } from './desktop-api.ts'
export {
  DIFF_SCOPES,
  DiffFile,
  DiffHunk,
  DiffList,
  DiffScope,
  DiffTurn,
  FileDiff,
  MAX_LISTED_DIFF_FILES,
  TreeRef,
  TurnRef,
} from './diff.ts'
export { describeZodError, ErrorCode, ProtocolError, ProtocolErrorShape } from './errors.ts'
export * from './extensions.ts'
export {
  FileEntry,
  MAX_FILE_BYTES,
  MAX_FOLDER_ENTRIES,
  MAX_SEARCH_MATCHES,
  SearchMatch,
} from './files.ts'
export {
  ARCHIVE_ON_MERGE_SETTING,
  AUTO_RENAME_SETTING,
  BRANCH_PREFIX_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_FIELDS,
  BRANCH_TEMPLATE_SETTING,
  type BranchTemplateField,
  branchTemplateParts,
  branchTemplateProblem,
  DELETE_BRANCH_SETTING,
  isBranchPrefix,
} from './git-settings.ts'
export {
  AGENT_ACTIONS,
  AgentAction,
  BranchStatus,
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  GITHUB_APP_SLUG_SETTING,
  GITHUB_APP_TOKEN_SECRET,
  GITHUB_CLIENT_ID_SETTING,
  GITHUB_PAT_SECRET,
  GITHUB_SOURCE_SETTING,
  GITHUB_SOURCES,
  GitHubRepoAccess,
  GitHubReviewComment,
  GitHubReviewThread,
  GitHubSignIn,
  GitHubSource,
  GitHubState,
  GitHubStatus,
  IssueChoice,
  MERGE_METHODS,
  MergeMethod,
  MergeOptions,
  mergeMethodSetting,
  PullLatestResult,
  PullRequest,
  PullRequestCheck,
  PullRequestChoice,
  PullRequestStatus,
  WorkspaceSource,
} from './github.ts'
export {
  type HostCallInput,
  HostCallMessage,
  type HostCallName,
  type HostCallOutput,
  HostResultMessage,
  hostCalls,
} from './host-calls.ts'
export {
  FolderSuggestions,
  GitIdentity,
  INTRO_DONE_SETTING,
  RepoHealth,
  SystemCheck,
} from './intro.ts'
export {
  MAX_MCP_HEADERS,
  MAX_MCP_SERVERS,
  McpAuth,
  McpServer,
  McpServerInput,
  McpServerName,
  McpSignIn,
  McpState,
  McpStatus,
  McpTransport,
  McpUrl,
  McpUsageLogging,
  mcpCommands,
  mcpUrlAllowed,
} from './mcp.ts'
export {
  AGENT_LABELS,
  AGENT_TYPES,
  ANTHROPIC_API_KEY_SECRET,
  type ChatChoice,
  CLAUDE_DEFAULT_MODEL_SETTING,
  CLAUDE_MODELS,
  COPILOT_HIDDEN_MODELS_SETTING,
  type CopilotModels,
  chatChoice,
  claudeModelLabel,
  EFFORT_LEVELS,
  isAgentType,
  type ModelOption,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  NEW_CHAT_PLAN_SETTING,
  newChatChoice,
  shownCopilotModels,
} from './models.ts'
export { Notice } from './notices.ts'
export { OPEN_IN_SETTING, OpenApp } from './open-in.ts'
export * from './plugins.ts'
export { KEEP_AWAKE_SETTING } from './power.ts'
export {
  isLocalHost,
  MAX_PREVIEW_TABS,
  MAX_PREVIEW_URL_LENGTH,
  MAX_PREVIEW_URLS,
  type PreviewEvent,
  PreviewSites,
  PreviewUrl,
  previewAddress,
  previewAllows,
  previewPartition,
  siteElsewhere,
  withPort,
} from './preview.ts'
export { Checkout, MAX_PROJECT_REPOS, MIN_PROJECT_REPOS, ProjectName } from './projects.ts'
export {
  awaitsExtensionPlan,
  EXPAND_TOOL_CALLS_SETTING,
  FOLLOW_UP_MODES,
  FOLLOW_UP_SETTING,
  type FollowUpMode,
  pendingMessages,
  type QueuedMessage,
  queuePosition,
} from './queue.ts'
export {
  DiffSide,
  LineRange,
  MAX_COMMENT_LINES,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  ReviewComment,
  ReviewThread,
} from './review.ts'
export {
  FILE_REVERTED_SUBTYPE,
  type FileReverted,
  fileRevert,
  REWIND_RESETS_FILES_SETTING,
} from './rewind.ts'
export {
  MAX_ACTIONS,
  RUN_MODES,
  RUN_SCRIPT_ACTION,
  RunAction,
  RunMode,
  runnable,
} from './scripts.ts'
export {
  AgentEvent,
  BackgroundTask,
  CheckpointCreatedEvent,
  CheckpointFileChange,
  isPersistedAgentPayload,
  Session,
  SessionEvent,
  type SessionEventType,
  SessionStatus,
  SessionStreamItem,
  StoredSessionEvent,
  UserMessageEvent,
} from './session-events.ts'
export {
  DIFF_COMMENTS_TOOL_SETTING,
  SESSION_TOOLS_SERVER,
  type SessionToolInput,
  type SessionToolName,
  sessionToolInputs,
} from './session-tools.ts'
export {
  readSetting,
  SETTING_DEFINITIONS,
  type SettingKey,
  type SettingKeyOf,
  type SettingType,
  SIDEBAR_LAYOUT_SETTING,
  SidebarLayout,
  settingDefinition,
} from './settings.ts'
export {
  COMMAND_SHORTCUTS,
  FIXED_SHORTCUTS,
  formatShortcut,
  isShortcut,
  KEYBOARD_SHORTCUTS_SETTING,
  type KeyPress,
  MENU_COMMANDS,
  type MenuAction,
  type MenuCommand,
  readOverrides,
  SHORTCUT_CATEGORIES,
  type ShortcutCategory,
  ShortcutOverrides,
  shortcutFor,
  shortcutFromKeys,
  shortcutProblem,
} from './shortcuts.ts'
export {
  type SignInFailure,
  type SignInProblem,
  signInFailureOf,
  signInProblem,
} from './sign-in.ts'
export {
  clearsConversation,
  leadingCommand,
  SlashCommand,
  sinceCleared,
  slashCommands,
} from './slash-commands.ts'
export { SpotlightLine, SpotlightStatus, spotlightCommands } from './spotlight.ts'
export { type BodyPart, bodyParts } from './suggestions.ts'
export { MAX_TERMINALS, TerminalOutput, TerminalSize, TerminalTab } from './terminals.ts'
export * from './themes.ts'
export {
  AGENT_TURN_STARTED,
  deriveTurns,
  isAgentTurnStart,
  runningTurn,
  type Turn,
} from './turns.ts'
// For TanStack Query and other callers that want failures thrown.
export { unwrap } from './unwrap.ts'
export * from './updates.ts'
export { type ContextUsage, type SessionUsage, sessionUsage, type TurnUsage } from './usage.ts'
export * from './usage-events.ts'
export { planApprovedIn, RESUME_MESSAGE, UsageLimit, usageLimitOf } from './usage-limits.ts'
export {
  BackendReadyMessage,
  ClientMessage,
  type CommandResult,
  ServerMessage,
} from './wire.ts'
export {
  derivedStatus,
  WORKSPACE_STATUS_LABELS,
  WORKSPACE_STATUSES,
  WorkspaceStatus,
} from './workspace-status.ts'
