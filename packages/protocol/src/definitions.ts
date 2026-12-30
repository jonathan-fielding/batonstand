import { z } from 'zod'
import { ApprovalResponse } from './approvals.ts'
import { artifactCommands } from './artifacts.ts'
import {
  attachmentCommands,
  FileAttachment,
  MAX_ATTACHMENTS,
  MessageAttachment,
} from './attachments.ts'
import { ChangeAttention } from './change-status.ts'
import { diffCommands } from './diff.ts'
import { ExtensionEvent, extensionCommands } from './extensions.ts'
import { fileCommands } from './files.ts'
import {
  agentActionCommand,
  BranchStatus,
  GitHubStatus,
  githubCommands,
  IssueChoice,
  PullLatestResult,
  PullRequest,
  PullRequestChoice,
  pullRequestCommands,
  WorkspaceSource,
} from './github.ts'
import { FolderSuggestions, GitIdentity, RepoHealth, SystemCheck } from './intro.ts'
import { McpSignIn, mcpCommands } from './mcp.ts'
import { AGENT_TYPES, EFFORT_LEVELS } from './models.ts'
import { Notice } from './notices.ts'
import { openInCommands } from './open-in.ts'
import { pluginCommands } from './plugins.ts'
import { MAX_PREVIEW_URLS, PreviewUrl } from './preview.ts'
import { FOLLOW_UP_MODES } from './queue.ts'
import { RepoPromptKey, RepoPrompts } from './repo-prompts.ts'
import { reviewCommands } from './review.ts'
import { MAX_ACTIONS, RunAction, RunMode, Script } from './scripts.ts'
import { Session, SessionStreamItem } from './session-events.ts'
import { slashCommands } from './slash-commands.ts'
import { SpotlightStatus, spotlightCommands } from './spotlight.ts'
import { TerminalOutput, TerminalSize, TerminalTab } from './terminals.ts'
import { themeCommands } from './themes.ts'
import { usageCommands } from './usage-events.ts'
import { WorkspaceStatus } from './workspace-status.ts'

/** A request/response command. */
export interface CommandDefinition<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  input: I
  output: O
}

/** A stream: one input, then zero or more items, then an end marker. */
export interface StreamDefinition<
  I extends z.ZodType = z.ZodType,
  T extends z.ZodType = z.ZodType,
> {
  input: I
  item: T
}

export const defineCommand = <I extends z.ZodType, O extends z.ZodType>(
  definition: CommandDefinition<I, O>,
) => definition

const defineStream = <I extends z.ZodType, T extends z.ZodType>(
  definition: StreamDefinition<I, T>,
) => definition

/** Keys for settings and secrets: `github.token`, `ui.theme`. */
export const storageKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_.-]+$/, 'letters, digits, ".", "_" and "-" only')

const secretValue = z
  .string()
  .min(1)
  .max(64 * 1024)

export const SecretStatus = z.enum(['set', 'unset', 'unreadable'])
export type SecretStatus = z.infer<typeof SecretStatus>

/**
 * Writing and checking secrets. Windows send these as commands; the backend passes them on to
 * main as host calls (see host-calls.ts), so both use these same definitions.
 */
export const secretCommands = {
  /** Stores a secret, encrypted with the Keychain-held key. */
  'secrets.set': defineCommand({
    input: z.object({ key: storageKey, value: secretValue }),
    output: z.object({}),
  }),
  'secrets.delete': defineCommand({
    input: z.object({ key: storageKey }),
    output: z.object({}),
  }),
  /** `unreadable`: stored, but it no longer decrypts (for example, the Keychain item was reset). */
  'secrets.status': defineCommand({
    input: z.object({ key: storageKey }),
    output: z.object({ status: SecretStatus }),
  }),
} satisfies Record<string, CommandDefinition>

/** A repository the app knows about. */
/** A message's text: up to 1 MiB. */
const MessageText = z
  .string()
  .min(1)
  .max(1024 * 1024)

export const Repo = z.object({
  id: z.string(),
  name: z.string(),
  /** The repository's top-level folder. */
  rootPath: z.string(),
  remoteUrl: z.string().nullable(),
  defaultBranch: z.string(),
  /** Runs in each new workspace once its worktree exists; null when there is none. */
  setupScript: z.string().nullable(),
  /** Runs in a workspace before it's archived. */
  archiveScript: z.string().nullable(),
  /** What "Run" starts in a workspace, such as its dev server. */
  runScript: z.string().nullable(),
  runMode: RunMode,
  /** Whether archiving deletes the branch; null follows the user's setting. */
  deleteBranchOnArchive: z.boolean().nullable(),
  /** Overrides the Archive on merge setting; null: as set there. */
  archiveOnMerge: z.boolean().nullable(),
  /** The repository's own added instructions for actions; missing ones follow Settings. */
  prompts: RepoPrompts,
  actions: z.array(RunAction),
  /** What the preview opens, the first by default, and the sites besides this Mac it may. */
  previewUrls: z.array(z.string()),
  /** Spotlight testing takes the run script's place in the Run tab. */
  spotlightTesting: z.boolean(),
  /** The user's MCP servers (by id) that chats here don't get. */
  excludedMcpServers: z.array(z.string()),
  /** Extensions (by package name) turned off here: they see and do nothing in it. */
  excludedExtensions: z.array(z.string()),
  createdAt: z.number(),
})
export type Repo = z.infer<typeof Repo>

export const WorkspaceState = z.enum(['initializing', 'setting_up', 'ready', 'failed', 'archived'])
export type WorkspaceState = z.infer<typeof WorkspaceState>

/** A workspace: one git worktree of a repository. */
/**
 * What a workspace's chats are doing: `working` while any turn runs, then `waiting` (for the
 * user), `error`, or `idle`.
 */
export const WorkspaceActivity = z.enum(['working', 'waiting', 'error', 'idle'])
export type WorkspaceActivity = z.infer<typeof WorkspaceActivity>

export const Workspace = z.object({
  id: z.string(),
  repoId: z.string(),
  /** The change it is part of: its own, unless other workspaces share it. */
  changeId: z.string(),
  /** Its place among its change's workspaces; lower comes first. */
  changePosition: z.number(),
  /** The workspace in its change better released before this one, if any. */
  dependsOn: z.string().nullable(),
  name: z.string(),
  /** The user gave it that name. */
  renamed: z.boolean(),
  branch: z.string(),
  targetBranch: z.string(),
  directoryPath: z.string(),
  state: WorkspaceState,
  /** Its setup script is waiting for others to finish: only so many run at once. */
  setupWaiting: z.boolean(),
  /** The first of the ports set aside for it (`BATONSTAND_PORT`). */
  port: z.number().nullable(),
  /** Why it failed, for the user. */
  error: z.string().nullable(),
  /** Problems that didn't stop it, such as creating it offline. */
  warnings: z.array(z.string()),
  createdAt: z.number(),
  /** When it was archived; null while it isn't. */
  archivedAt: z.number().nullable(),
  /** When a turn last started or ended. */
  lastActivityAt: z.number().nullable(),
  /** What its chats are doing: from the busiest session. */
  activity: WorkspaceActivity,
  /** A turn ended since the user last looked. */
  unread: z.boolean(),
  /** The chats with a tab; closed ones are left out. */
  sessionIds: z.array(z.string()),
  /** The numbers of the pull requests linked to it. */
  pullRequestNumbers: z.array(z.int()),
  /** Where its work stands: the user's choice, or else worked out (`derivedStatus`). */
  status: WorkspaceStatus,
})
export type Workspace = z.infer<typeof Workspace>

/** A ticket or issue a change is for, from Jira, GitHub or another plugin. */
export const ChangeRef = z.object({
  /** Who it is from, such as `jira` or `github`. */
  kind: z.string(),
  /** Its key, such as `PAY-142` or `org/web#101`. */
  key: z.string(),
  url: z.string(),
  title: z.string().nullable(),
})
export type ChangeRef = z.infer<typeof ChangeRef>

/**
 * A repository a change reads for context. Its copy is at one commit, away from the user's own
 * checkout; every chat of the change can read it and none can change it.
 */
export const ChangeReference = z.object({
  id: z.string(),
  repoId: z.string(),
  repoName: z.string(),
  /** The branch or tag asked for; null follows the repository's default branch. */
  ref: z.string().nullable(),
  /** The commit the copy is at; null until it has been made. */
  commit: z.string().nullable(),
  /** Where the copy is, for agents. */
  path: z.string(),
  /** Why the copy couldn't be made or updated; null when it's fine. */
  error: z.string().nullable(),
  /** When it last moved to the latest commit; null until it has been made. */
  fetchedAt: z.number().nullable(),
})
export type ChangeReference = z.infer<typeof ChangeReference>

/** A repository to read for context, as asked for when making a change or workspace. */
export const ReferenceRequest = z.object({
  repoId: z.string(),
  /** A branch or tag; the repository's default branch when left out. */
  ref: z.string().min(1).max(255).optional(),
})
export type ReferenceRequest = z.infer<typeof ReferenceRequest>

/**
 * The first message of a new workspace's chat (the New workspace dialog): queued in a new chat
 * and sent once the workspace is set up.
 */
export const FirstMessage = z.object({
  message: z
    .string()
    .min(1)
    .max(1024 * 1024),
  model: z.string().max(100).optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  planMode: z.boolean().optional(),
  /** Files saved with `attachments.add` for no workspace yet; they move into it. */
  files: z.array(z.string().max(4096)).max(MAX_ATTACHMENTS).optional(),
})
export type FirstMessage = z.infer<typeof FirstMessage>

/** A part of a change that can't work alone, as its agent reported it. */
export const BreakingNotice = z.object({
  id: z.string(),
  /** The workspace that can't work alone. */
  workspaceId: z.string(),
  /** Why, in the agent's words. */
  reason: z.string(),
  /** The workspace that has to be released first, if one does. */
  releaseFirstWorkspaceId: z.string().nullable(),
  at: z.number(),
})
export type BreakingNotice = z.infer<typeof BreakingNotice>

/** One goal carried out in one or more workspaces, each in its own repository. */
export const Change = z.object({
  id: z.string(),
  /** What it's called: the user's name for it, or else its first workspace's. */
  title: z.string(),
  /** The user gave it that name. */
  named: z.boolean(),
  /** What it is for, as the user put it when starting it. */
  goal: z.string().nullable(),
  /** The branch name each new workspace starts on. */
  branch: z.string().nullable(),
  /** Its workspaces in order, archived ones included. */
  workspaceIds: z.array(z.string()),
  refs: z.array(ChangeRef),
  /** Repositories it reads for context, oldest first. */
  references: z.array(ChangeReference),
  /** Parts that can't work alone: shown until the user clears them. */
  breaking: z.array(BreakingNotice),
  /** Its coordinator chat, once it has one. */
  coordinatorSessionId: z.string().nullable(),
  /** Where it stands: the user's choice, or else worked out from its workspaces (`changeStatus`). */
  status: WorkspaceStatus,
  createdAt: z.number(),
  /** When it was archived; null while it isn't. */
  archivedAt: z.number().nullable(),
})
export type Change = z.infer<typeof Change>

/** What archiving a workspace would stop, or can't keep. */
export const ArchiveCheck = z.object({
  agentsRunning: z.boolean(),
  actionsRunning: z.boolean(),
  /** A merge, rebase, cherry-pick or revert in progress, which has to be discarded. */
  gitOperation: z.string().nullable(),
  /** Submodules and nested repositories with work that would be deleted. */
  unsaved: z.array(z.string()),
})
export type ArchiveCheck = z.infer<typeof ArchiveCheck>

/** Why a workspace can't come back on its branch. */
export const RestoreConflict = z.object({
  reason: z.enum(['branchTaken', 'branchDiverged', 'branchDeleted']),
  branch: z.string(),
})
export type RestoreConflict = z.infer<typeof RestoreConflict>

/** Every command the backend serves. */
export const commands = {
  /** Round trip check: echoes the message back. */
  ping: defineCommand({
    input: z.object({ message: z.string().max(1000) }),
    output: z.object({ message: z.string(), receivedAt: z.number() }),
  }),
  /** A stored setting; `version` is 0 and `value` null if it was never set. */
  'settings.get': defineCommand({
    input: z.object({ key: storageKey }),
    output: z.object({ value: z.json().nullable(), version: z.int().nonnegative() }),
  }),
  /**
   * Stores a setting and returns its new version. For one of the app’s own (settings.ts), a value
   * of the wrong kind fails with `invalid_input`; any other key takes any JSON.
   */
  'settings.set': defineCommand({
    input: z.object({ key: storageKey, value: z.json() }),
    output: z.object({ version: z.int().positive() }),
  }),
  /**
   * Windows can store, delete and check secrets, but there is deliberately no command to read
   * one back: secrets are for the backend, and the UI only needs their status.
   */
  ...secretCommands,
  /**
   * Whether Claude Code and git can be found, for the first-run introduction. Never fails:
   * what's missing is reported in the answer.
   */
  'system.check': defineCommand({
    input: z.object({}),
    output: SystemCheck,
  }),
  /**
   * The model Claude Code uses when none is chosen, such as "claude-opus-5-5"; null when it
   * isn't known. The first call asks Claude Code, which takes a few seconds.
   */
  'claude.defaultModel': defineCommand({
    input: z.object({}),
    output: z.object({ model: z.string().nullable() }),
  }),
  /**
   * The models the user's GitHub Copilot account offers. Never fails: when Copilot isn't
   * installed or signed in there are none, and `problem` says why. The first call starts
   * Copilot, which takes a few seconds. `refresh` asks again rather than using what was
   * kept; `executable` is where the Copilot CLI was found, null when it wasn't.
   */
  'copilot.models': defineCommand({
    input: z.object({ refresh: z.boolean().optional() }),
    output: z.object({
      models: z.array(z.object({ id: z.string(), label: z.string() })),
      problem: z.string().nullable(),
      executable: z.string().nullable(),
    }),
  }),
  /** Repositories in sidebar order. */
  'repos.list': defineCommand({
    input: z.object({}),
    output: z.object({ repos: z.array(Repo) }),
  }),
  /**
   * Adds the git repository that contains `path`. Fails with
   * `no_git_repository` (a plain folder), `not_a_git_repository` (a bare one), `not_found` or
   * `already_exists`, each with a message for the user. With `init`, a plain folder is made into
   * a repository first, with its files as the first commit.
   */
  'repos.add': defineCommand({
    input: z.object({ path: z.string().min(1).max(4096), init: z.boolean().optional() }),
    output: z.object({ repo: Repo }),
  }),
  /** Sets the name and email git puts on commits, for every repository (`git config --global`). */
  'system.setGitIdentity': defineCommand({
    input: GitIdentity,
    output: z.object({}),
  }),
  /** Git repositories in the usual places for code that aren't added yet, newest first. */
  'repos.suggestions': defineCommand({
    input: z.object({}),
    output: FolderSuggestions,
  }),
  /** Checks a repository for what would get in the way of a first workspace. */
  'repos.health': defineCommand({
    input: z.object({ id: z.string() }),
    output: RepoHealth,
  }),
  /**
   * What a repository says it is, for its card: its description on GitHub when its remote is
   * there and the user is signed in, else the one in its package.json; null when neither has one.
   */
  'repos.description': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      description: z
        .object({ text: z.string(), source: z.enum(['github', 'package.json']) })
        .nullable(),
      /** The website it says it has: GitHub's, else its package.json's. */
      homepage: z.string().nullable(),
    }),
  }),
  /**
   * Takes a repository out of the app, with its workspaces and their chats. Its workspaces are
   * archived first, keeping their branches; the repository's folder isn't touched. Fails,
   * changing nothing, while a workspace needs the user's say before it can be archived. Returns once the worktrees are gone.
   */
  'repos.remove': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({}),
  }),
  /** Changes a repository's settings. */
  'repos.update': defineCommand({
    input: z.object({
      id: z.string(),
      setupScript: Script.nullable().optional(),
      archiveScript: Script.nullable().optional(),
      runScript: Script.nullable().optional(),
      runMode: RunMode.optional(),
      deleteBranchOnArchive: z.boolean().nullable().optional(),
      archiveOnMerge: z.boolean().nullable().optional(),
      prompts: RepoPrompts.optional(),
      previewUrls: z.array(PreviewUrl).max(MAX_PREVIEW_URLS).optional(),
      /** Turning it off stops a Spotlight that's on, putting the folder back. */
      spotlightTesting: z.boolean().optional(),
      excludedMcpServers: z.array(z.string()).max(1000).optional(),
      excludedExtensions: z.array(z.string().max(214)).max(1000).optional(),
      actions: z
        .array(RunAction)
        .max(MAX_ACTIONS)
        .refine((list) => new Set(list.map((a) => a.id)).size === list.length, 'ids repeat')
        .optional(),
    }),
    output: z.object({ repo: Repo }),
  }),
  /**
   * The text an action sends for a repository, with `text` as the repository's instructions
   * (as typed, not yet saved), using example details. For previewing what's being written.
   */
  'repos.promptPreview': defineCommand({
    input: z.object({ id: z.string(), key: RepoPromptKey, text: z.string().max(20_000) }),
    output: z.object({ text: z.string() }),
  }),
  /** Workspaces oldest first; or, with `archived`, the archived ones, newest first. */
  /**
   * Starts a change in several repositories at once: a workspace in each, on the change's
   * branch, each with `initialMessage` queued in a first chat. A repository that fails is
   * reported in `failed` and the others go on; if none can start, nothing is kept.
   */
  'changes.create': defineCommand({
    input: z.object({
      title: z.string().min(1).max(200).optional(),
      goal: z.string().max(10_000).optional(),
      /** The branch each workspace starts on; a placeholder name when left out. */
      branch: z.string().min(1).max(255).optional(),
      workspaces: z
        .array(
          z.object({
            repoId: z.string(),
            targetBranch: z.string().min(1).max(255).optional(),
          }),
        )
        .min(1)
        .max(20),
      /** Repositories every chat of the change reads, and none changes. */
      references: z.array(ReferenceRequest).max(20).optional(),
      refs: z
        .array(ChangeRef.extend({ title: z.string().nullable().optional() }))
        .max(50)
        .optional(),
      agent: z.enum(AGENT_TYPES).optional(),
      initialMessage: FirstMessage.optional(),
    }),
    output: z.object({
      change: Change,
      workspaces: z.array(Workspace),
      failed: z.array(z.object({ repoId: z.string(), message: z.string() })),
    }),
  }),
  /**
   * Has a change read a repository for context: a copy of it at the latest commit (or the
   * branch or tag given) is made, which every chat of the change can read and none can change.
   */
  'changes.addReference': defineCommand({
    input: z.object({ changeId: z.string() }).extend(ReferenceRequest.shape),
    output: z.object({ change: Change }),
  }),
  /** Moves a reference's copy to the latest commit of its branch, or to another branch or tag. */
  'changes.updateReference': defineCommand({
    input: z.object({
      changeId: z.string(),
      referenceId: z.string(),
      /** Another branch or tag; the same one's latest commit when left out. */
      ref: z.string().min(1).max(255).nullable().optional(),
    }),
    output: z.object({ change: Change }),
  }),
  /** Stops a change reading a repository, and deletes the copy. */
  'changes.removeReference': defineCommand({
    input: z.object({ changeId: z.string(), referenceId: z.string() }),
    output: z.object({ change: Change }),
  }),
  /** Names a change, or says what it is for. */
  'changes.update': defineCommand({
    input: z.object({
      id: z.string(),
      title: z.string().min(1).max(200).nullable().optional(),
      goal: z.string().max(10_000).nullable().optional(),
    }),
    output: z.object({ change: Change }),
  }),
  /** Puts workspaces, each in a change of its own now, together into one change. */
  'changes.group': defineCommand({
    input: z.object({
      workspaceIds: z.array(z.string()).min(2).max(20),
      title: z.string().min(1).max(200).optional(),
    }),
    output: z.object({ change: Change }),
  }),
  /**
   * Puts a workspace that is in a change of its own into an existing change, which has none in
   * its repository yet.
   */
  'changes.join': defineCommand({
    input: z.object({ workspaceId: z.string(), changeId: z.string() }),
    output: z.object({ change: Change }),
  }),
  /** Takes a workspace out of its change, into a change of its own. */
  'changes.removeWorkspace': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: z.object({ workspace: Workspace }),
  }),
  /**
   * Archives a change and its workspaces, each as archiving one would. One that can't be (an
   * agent working, say) is in `failed`, and the change stays until all of them are archived.
   */
  'changes.archive': defineCommand({
    /** With `workspaceIds`, only those; the change goes once none is left. */
    input: z.object({ id: z.string(), workspaceIds: z.array(z.string()).optional() }),
    output: z.object({
      change: Change,
      failed: z.array(z.object({ workspaceId: z.string(), message: z.string() })),
    }),
  }),
  /** Brings a change back with its workspaces; one that can't come back is in `failed`. */
  'changes.restore': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      change: Change,
      failed: z.array(z.object({ workspaceId: z.string(), message: z.string() })),
    }),
  }),
  /** Puts a change's workspaces in this order (all of them, each once). */
  'changes.reorder': defineCommand({
    input: z.object({ id: z.string(), workspaceIds: z.array(z.string()).min(1).max(50) }),
    output: z.object({ change: Change }),
  }),
  /**
   * Says which workspace of the same change is better released before this one, or none. It's
   * advice for shipping: no agent waits for it.
   */
  'changes.setDependsOn': defineCommand({
    input: z.object({ workspaceId: z.string(), dependsOn: z.string().nullable() }),
    output: z.object({ workspace: Workspace }),
  }),
  /** The user has dealt with a breaking-change notice (or doesn't need telling again). */
  'changes.clearBreaking': defineCommand({
    input: z.object({ id: z.string(), noticeId: z.string() }),
    output: z.object({ change: Change }),
  }),
  /** Puts a change in a column; the one it would be in by itself goes back to following. */
  'changes.setStatus': defineCommand({
    input: z.object({ id: z.string(), status: WorkspaceStatus }),
    output: z.object({ change: Change }),
  }),
  /** What in the live changes needs the user: the Dashboard's Needs you. */
  'changes.attention': defineCommand({
    input: z.object({}),
    output: z.object({ items: z.array(ChangeAttention) }),
  }),
  /**
   * Starts each live workspace's run script (or the first action its repository has), all at
   * once; ports are set aside per workspace, so they don't clash. One already running is left.
   */
  'changes.run': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      workspaces: z.array(
        z.object({
          workspaceId: z.string(),
          /** What was started; absent when the repository has nothing to run, or it failed. */
          action: z.string().optional(),
          error: z.string().optional(),
        }),
      ),
    }),
  }),
  /** Stops everything running in a change's workspaces; how many actions were stopped. */
  'changes.stopRun': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ stopped: z.int() }),
  }),
  /** Where each of a change's live workspaces stands against its own target branch. */
  'changes.branchStatus': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      workspaces: z.array(
        z.object({
          workspaceId: z.string(),
          /** Why it couldn't be read, such as no files; the status is then absent. */
          error: z.string().optional(),
          status: BranchStatus.optional(),
        }),
      ),
    }),
  }),
  /**
   * Pulls the latest target branch into each live workspace, one at a time. One that conflicts
   * stops where it is, and its own agent is asked to resolve the conflicts; the others go on.
   */
  'changes.pullLatest': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      workspaces: z.array(
        z.object({
          workspaceId: z.string(),
          result: PullLatestResult.optional(),
          error: z.string().optional(),
        }),
      ),
    }),
  }),
  /**
   * Asks each live workspace's agent, one after another, to open its pull request, each told
   * about the change, its tickets and the release order. Nothing is merged.
   */
  'changes.openPullRequests': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      asked: z.array(z.object({ workspaceId: z.string(), error: z.string().optional() })),
    }),
  }),
  /**
   * What a change's chats have used: tokens and estimated cost, summed over all of them
   * (workspaces', archived ones included, the coordinator and other chats), worked out on read.
   */
  'changes.usage': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      parts: z.array(
        z.object({
          /** A repository's name, `Coordinator` or `Other chats`. */
          label: z.string(),
          tokens: z.int(),
          costUsd: z.number().nullable(),
          /** Chats that reported tokens but no cost (Copilot's). */
          withoutCost: z.int(),
        }),
      ),
    }),
  }),
  /** A change's shared notes: Markdown its workspaces' agents read and write. */
  'changes.notes': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ text: z.string() }),
  }),
  'changes.setNotes': defineCommand({
    input: z.object({ id: z.string(), text: z.string().max(1024 * 1024) }),
    output: z.object({}),
  }),
  /** Changes, oldest first; archived ones instead, latest first, with `archived`. */
  'changes.list': defineCommand({
    input: z.object({ archived: z.boolean().optional() }),
    output: z.object({ changes: z.array(Change) }),
  }),
  'changes.get': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ change: Change }),
  }),
  'workspaces.list': defineCommand({
    input: z.object({ archived: z.boolean().optional() }),
    output: z.object({ workspaces: z.array(Workspace) }),
  }),
  /** What to tell or ask the user before archiving. */
  'workspaces.archiveCheck': defineCommand({
    input: z.object({ id: z.string() }),
    output: ArchiveCheck,
  }),
  /**
   * Saves a workspace's files and `.context/`, stops what runs in it and removes its worktree,
   * keeping the branch and the chats. A git operation in progress, or work in nested
   * repositories, is an error unless agreed to be discarded. Returns once it's saved; the
   * archive script and the removal follow.
   */
  'workspaces.archive': defineCommand({
    input: z.object({
      id: z.string(),
      discardGitState: z.boolean().optional(),
      discardUnsaved: z.boolean().optional(),
    }),
    output: z.object({ workspace: Workspace }),
  }),
  /**
   * Brings an archived workspace back. If its branch isn't as it was left,
   * returns why in `conflict`; with `newBranch` it comes back on a new one.
   */
  'workspaces.restore': defineCommand({
    input: z.object({ id: z.string(), newBranch: z.boolean().optional() }),
    output: z.object({ workspace: Workspace.optional(), conflict: RestoreConflict.optional() }),
  }),
  /**
   * Creates a workspace. Returns it in `initializing` straight away; the worktree
   * is set up in the background and the state moves to `ready` or `failed`.
   */
  'workspaces.create': defineCommand({
    input: z.object({
      repoId: z.string(),
      /** The change to join; it starts a change of its own otherwise. */
      changeId: z.string().optional(),
      targetBranch: z.string().min(1).max(255).optional(),
      /** Start from a branch, a pull request (whose base it then targets) or an issue. */
      from: WorkspaceSource.optional(),
      /** The agent of the first chat (with `initialMessage`); Settings → Chat's when left out. */
      agent: z.enum(AGENT_TYPES).optional(),
      /** Repositories its change reads for context; the first message waits for their copies. */
      references: z.array(ReferenceRequest).max(20).optional(),
      /**
       * The first message (the New workspace dialog): queued in a new chat and sent once the
       * workspace is set up.
       */
      initialMessage: FirstMessage.optional(),
    }),
    output: z.object({ workspace: Workspace, sessionId: z.string().optional() }),
  }),
  /** The repository's pull requests on GitHub, for creating a workspace from one. */
  'repos.pullRequests': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ pullRequests: z.array(PullRequestChoice) }),
  }),
  /** The repository's open GitHub issues, for creating a workspace from one. */
  'repos.issues': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ issues: z.array(IssueChoice) }),
  }),
  /** A repository's branches for the target branch picker: remote ones first, then local. */
  'repos.branches': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ branches: z.array(z.string()), defaultBranch: z.string() }),
  }),
  /**
   * Sets where a workspace's work stands. Null, or the status it would have anyway, leaves it
   * to follow its pull requests and chats again.
   */
  'workspaces.setStatus': defineCommand({
    input: z.object({ id: z.string(), status: WorkspaceStatus.nullable() }),
    output: z.object({}),
  }),
  /**
   * Gives a workspace a name of the user's; null goes back to the usual one, which follows its
   * branch. Its folder and branch keep their names.
   */
  'workspaces.rename': defineCommand({
    input: z.object({ id: z.string(), name: z.string().trim().min(1).max(100).nullable() }),
    output: z.object({}),
  }),
  /** Marks a workspace's chat as seen now, clearing its unread mark. */
  'workspaces.markViewed': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({}),
  }),
  /** Runs the setup script again (retry after a failure, or "run again"). Returns at once. */
  'workspaces.runSetup': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ workspace: Workspace }),
  }),
  /** Stops a running setup script; the workspace becomes `failed` ("Setup was cancelled."). */
  'workspaces.cancelSetup': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ cancelled: z.boolean() }),
  }),
  /** The end of a workspace log (at most 256 KB); null if it hasn't been written. */
  'workspaces.readLog': defineCommand({
    input: z.object({ id: z.string(), log: z.enum(['initialization', 'setup', 'archive']) }),
    output: z.object({ text: z.string().nullable(), truncated: z.boolean() }),
  }),
  /** A workspace's chat sessions, oldest first. */
  'sessions.list': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: z.object({ sessions: z.array(Session) }),
  }),
  /**
   * Starts a new chat session in a workspace, with the agent Settings → Chat names for new
   * chats (Claude Code unless changed).
   */
  'sessions.create': defineCommand({
    input: z.object({ workspaceId: z.string(), agent: z.enum(AGENT_TYPES).optional() }),
    output: z.object({ session: Session }),
  }),
  /**
   * Changes the agent of a chat nothing has been said in (picking the other agent's model in
   * the composer). A chat keeps its agent once it has a message.
   */
  /** The change's coordinator chat, which talks to its workspaces' agents; made if need be. */
  'changes.coordinator': defineCommand({
    input: z.object({ id: z.string(), agent: z.enum(AGENT_TYPES).optional() }),
    output: z.object({ session: Session }),
  }),
  /** What each live workspace's agent said last, cut short: the coordinator's labelled replies. */
  'changes.replies': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({
      replies: z.array(
        z.object({ workspaceId: z.string(), repo: z.string(), text: z.string().nullable() }),
      ),
    }),
  }),
  /** A change's open chats other than its coordinator, oldest first. */
  'changes.chats': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({ sessions: z.array(Session) }),
  }),
  /** A chat about a whole change, not in any one workspace. */
  'changes.createChat': defineCommand({
    input: z.object({ changeId: z.string(), agent: z.enum(AGENT_TYPES).optional() }),
    output: z.object({ session: Session }),
  }),
  'sessions.setAgent': defineCommand({
    input: z.object({ sessionId: z.string(), agent: z.enum(AGENT_TYPES) }),
    output: z.object({ session: Session }),
  }),
  /**
   * Closes a chat's tab, stopping its agent; its messages are kept and it can be reopened.
   * With `discard`, a chat nothing was said in is removed instead.
   */
  'sessions.close': defineCommand({
    input: z.object({ sessionId: z.string(), discard: z.boolean().optional() }),
    output: z.object({}),
  }),
  'sessions.reopen': defineCommand({
    input: z.object({ sessionId: z.string() }),
    output: z.object({}),
  }),
  /** The chat is on screen. */
  'sessions.markViewed': defineCommand({
    input: z.object({ sessionId: z.string() }),
    output: z.object({}),
  }),
  /**
   * Starts a new chat from this one: its conversation, or up to the end of
   * `turnId`, saved as a transcript for the new chat's first message to carry.
   */
  'sessions.fork': defineCommand({
    input: z.object({ sessionId: z.string(), turnId: z.string().optional() }),
    output: z.object({ session: Session, file: FileAttachment }),
  }),
  /**
   * Moves a chat's conversation to a new chat with `agent` (and `model`): as a `summary`, a
   * handoff document the chat's own agent writes first (it runs a turn in the chat, which takes
   * a while), or as the whole `transcript`. Either is saved as a file for the new chat's first
   * message to carry. Fails while the chat is working.
   */
  'sessions.handOff': defineCommand({
    input: z.object({
      sessionId: z.string(),
      agent: z.enum(AGENT_TYPES),
      kind: z.enum(['summary', 'transcript']),
      model: z.string().max(100).optional(),
    }),
    output: z.object({ session: Session, file: FileAttachment }),
  }),
  /**
   * Sends a message: it starts a turn when the session is idle. While a turn runs it waits in
   * the queue or steers that turn: `mode`, or the "Follow-up behavior" setting. The events
   * arrive on the session's stream.
   */
  'sessions.send': defineCommand({
    input: z.object({
      sessionId: z.string(),
      message: MessageText,
      model: z.string().max(100).optional(),
      effort: z.enum(EFFORT_LEVELS).optional(),
      mode: z.enum(FOLLOW_UP_MODES).optional(),
      /** Plan mode (⇧Tab) for the turn this message starts. */
      planMode: z.boolean().optional(),
      /** Files saved with `attachments.add` to send along. */
      files: z.array(z.string().max(4096)).max(MAX_ATTACHMENTS).optional(),
      /** Review comment threads to attach: the agent gets them as a file. */
      reviewThreadIds: z.array(z.string()).max(200).optional(),
    }),
    output: z.object({
      userMessageId: z.string(),
      /** The turn it started or joined; none while it waits in the queue. */
      turnId: z.string().optional(),
      state: z.enum(['sent', 'queued']),
    }),
  }),
  /** Answers a tool approval, a plan or questions. */
  'sessions.resolveApproval': defineCommand({
    input: z.object({
      sessionId: z.string(),
      requestId: z.string(),
      response: ApprovalResponse,
    }),
    output: z.object({}),
  }),
  /**
   * Rewinds a chat to just before one of the user's messages: that message and
   * everything after it are reverted, and with `resetFiles` the workspace's files go back to
   * how that turn found them. Stops a running turn. Returns the message's text.
   */
  'sessions.rewind': defineCommand({
    input: z.object({ sessionId: z.string(), userMessageId: z.string(), resetFiles: z.boolean() }),
    output: z.object({ message: z.string(), attachments: z.array(MessageAttachment).optional() }),
  }),
  /** Puts one file back as it was before a turn changed it, and tells the agent. */
  'sessions.undoFileChanges': defineCommand({
    input: z.object({ sessionId: z.string(), turnId: z.string(), path: z.string().min(1) }),
    output: z.object({}),
  }),
  /**
   * The files a workspace changed: against its target branch, or only what isn't
   * committed. Untracked files count; ignored ones don't.
   */
  'diff.list': defineCommand(diffCommands.list),
  /** The turns of a workspace's chats whose changes can be listed on their own. */
  'diff.turns': defineCommand(diffCommands.turns),
  /** One of those files' changes, line by line. */
  'diff.file': defineCommand(diffCommands.file),
  /** Marks a file as looked at, or not. */
  'diff.setViewed': defineCommand(diffCommands.setViewed),
  /**
   * A workspace's review comments, placed against the two trees of its diff: where their lines
   * are now, or that they're outdated.
   */
  'reviews.list': defineCommand(reviewCommands.list),
  /** Comments on some lines of the diff. */
  'reviews.add': defineCommand(reviewCommands.add),
  'reviews.reply': defineCommand(reviewCommands.reply),
  'reviews.edit': defineCommand(reviewCommands.edit),
  'reviews.delete': defineCommand(reviewCommands.delete),
  'reviews.resolve': defineCommand(reviewCommands.resolve),
  'reviews.applySuggestion': defineCommand(reviewCommands.applySuggestion),
  'reviews.prompt': defineCommand(reviewCommands.prompt),
  'github.signIn': defineCommand(githubCommands.signIn),
  'github.cancelSignIn': defineCommand(githubCommands.cancelSignIn),
  'github.signOut': defineCommand(githubCommands.signOut),
  'github.useSource': defineCommand(githubCommands.useSource),
  'github.saveToken': defineCommand(githubCommands.saveToken),
  'github.recheck': defineCommand(githubCommands.recheck),
  'github.access': defineCommand(githubCommands.access),
  'pullRequests.link': defineCommand(pullRequestCommands.link),
  'pullRequests.unlink': defineCommand(pullRequestCommands.unlink),
  'pullRequests.refresh': defineCommand(pullRequestCommands.refresh),
  'pullRequests.close': defineCommand(pullRequestCommands.close),
  'pullRequests.markReady': defineCommand(pullRequestCommands.markReady),
  'pullRequests.mergeOptions': defineCommand(pullRequestCommands.mergeOptions),
  'pullRequests.merge': defineCommand(pullRequestCommands.merge),
  'pullRequests.disableAutoMerge': defineCommand(pullRequestCommands.disableAutoMerge),
  'pullRequests.approve': defineCommand(pullRequestCommands.approve),
  'pullRequests.replyToThread': defineCommand(pullRequestCommands.replyToThread),
  'pullRequests.resolveThread': defineCommand(pullRequestCommands.resolveThread),
  /** Where the workspace's branch stands: uncommitted files, ahead and behind. */
  'git.branchStatus': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: BranchStatus,
  }),
  /** Fetches and brings the branch up to date with its target, as `pull.rebase` says. */
  'git.pullLatest': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: PullLatestResult,
  }),
  /** The branches of a workspace's repository it can target: remote ones first. */
  'git.branches': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: z.object({ branches: z.array(z.string()) }),
  }),
  /**
   * Changes the branch a workspace is compared with and its pull request targets. A pull request
   * that's open keeps its base on GitHub.
   */
  'git.setTargetBranch': defineCommand({
    input: z.object({
      workspaceId: z.string(),
      targetBranch: z.string().min(1),
    }),
    output: z.object({}),
  }),
  /** Sends one of the git header's prompts to the workspace's chat. */
  'workspaces.agentAction': defineCommand(agentActionCommand),
  'attachments.add': defineCommand(attachmentCommands.add),
  'attachments.discard': defineCommand(attachmentCommands.discard),
  'attachments.preview': defineCommand(attachmentCommands.preview),
  'attachments.prune': defineCommand(attachmentCommands.prune),
  /** A workspace's files and folders, for `@` mentions: tracked and untracked, not ignored. */
  'files.search': defineCommand(attachmentCommands.search),
  /** The `/` commands the agent harness has there, asked of it each time. */
  'agent.commands': defineCommand(slashCommands.list),
  'files.grep': defineCommand(fileCommands.grep),
  'artifacts.list': defineCommand(artifactCommands.list),
  'artifacts.get': defineCommand(artifactCommands.get),
  'artifacts.publish': defineCommand(artifactCommands.publish),
  'artifacts.listAll': defineCommand(artifactCommands.listAll),
  'artifacts.delete': defineCommand(artifactCommands.delete),
  'artifacts.templates': defineCommand(artifactCommands.templates),
  'artifacts.template': defineCommand(artifactCommands.template),
  'artifacts.saveTemplate': defineCommand(artifactCommands.saveTemplate),
  'artifacts.duplicateTemplate': defineCommand(artifactCommands.duplicateTemplate),
  'artifacts.restoreTemplate': defineCommand(artifactCommands.restoreTemplate),
  'artifacts.deleteTemplate': defineCommand(artifactCommands.deleteTemplate),
  'artifacts.setTemplateEnabled': defineCommand(artifactCommands.setTemplateEnabled),
  'artifacts.exportTemplate': defineCommand(artifactCommands.exportTemplate),
  'artifacts.importTemplates': defineCommand(artifactCommands.importTemplates),
  'apps.list': defineCommand(openInCommands.apps),
  'workspaces.openIn': defineCommand(openInCommands.open),
  'files.list': defineCommand(fileCommands.list),
  'files.read': defineCommand(fileCommands.read),
  'files.image': defineCommand(fileCommands.image),
  /**
   * Runs the repository's run script or one of its actions in a workspace, in a terminal of its
   * own, stopping it first if it's running. In `nonconcurrent` run mode, the same action is
   * stopped in the repository's other workspaces before it starts.
   */
  'runs.start': defineCommand({
    input: z.object({ workspaceId: z.string(), actionId: z.string(), ...TerminalSize.shape }),
    output: z.object({ terminal: TerminalTab }),
  }),
  /** Stops a running action and everything it started. Returns once it has ended. */
  'runs.stop': defineCommand({
    input: z.object({ terminalId: z.string() }),
    output: z.object({}),
  }),
  'plugins.list': defineCommand(pluginCommands.list),
  'plugins.search': defineCommand(pluginCommands.search),
  'plugins.image': defineCommand(pluginCommands.image),
  'plugins.prepareFolder': defineCommand(pluginCommands.prepareFolder),
  'plugins.prepare': defineCommand(pluginCommands.prepare),
  'plugins.confirm': defineCommand(pluginCommands.confirm),
  'plugins.cancel': defineCommand(pluginCommands.cancel),
  'plugins.setEnabled': defineCommand(pluginCommands.setEnabled),
  'plugins.remove': defineCommand(pluginCommands.remove),
  'plugins.checkUpdates': defineCommand(pluginCommands.checkUpdates),
  'extensions.list': defineCommand(extensionCommands.list),
  'extensions.openPage': defineCommand(extensionCommands.openPage),
  'extensions.runCommand': defineCommand(extensionCommands.runCommand),
  'extensions.pageRequest': defineCommand(extensionCommands.pageRequest),
  'extensions.setSetting': defineCommand(extensionCommands.setSetting),
  'extensions.restart': defineCommand(extensionCommands.restart),
  'extensions.forgetAddress': defineCommand(extensionCommands.forgetAddress),
  'extensions.board': defineCommand(extensionCommands.board),
  'extensions.moveCard': defineCommand(extensionCommands.moveCard),
  'extensions.cardDetails': defineCommand(extensionCommands.cardDetails),
  'extensions.cardAction': defineCommand(extensionCommands.cardAction),
  'extensions.laneAction': defineCommand(extensionCommands.laneAction),
  'extensions.setBoardOption': defineCommand(extensionCommands.setBoardOption),
  'extensions.openBoardSettings': defineCommand(extensionCommands.openBoardSettings),
  'extensions.answerStart': defineCommand(extensionCommands.answerStart),
  'extensions.answerDialog': defineCommand(extensionCommands.answerDialog),
  'extensions.searchDialog': defineCommand(extensionCommands.searchDialog),
  'extensions.searchMentions': defineCommand(extensionCommands.searchMentions),
  'themes.list': defineCommand(themeCommands.list),
  'themes.syntax': defineCommand(themeCommands.syntax),
  'mcp.list': defineCommand(mcpCommands.list),
  'mcp.save': defineCommand(mcpCommands.save),
  'mcp.setEnabled': defineCommand(mcpCommands.setEnabled),
  'mcp.setUsageLogging': defineCommand(mcpCommands.setUsageLogging),
  'usage.report': defineCommand(usageCommands.report),
  'mcp.delete': defineCommand(mcpCommands.delete),
  'mcp.check': defineCommand(mcpCommands.check),
  'mcp.signOut': defineCommand(mcpCommands.signOut),
  'spotlight.start': defineCommand(spotlightCommands.start),
  'spotlight.stop': defineCommand(spotlightCommands.stop),
  /** Opens a new terminal in a workspace; at most `MAX_TERMINALS`. */
  'terminals.create': defineCommand({
    input: z.object({ workspaceId: z.string(), ...TerminalSize.shape }),
    output: z.object({ terminal: TerminalTab }),
  }),
  /** Opens a new terminal in a workspace and signs in to Claude Code there. */
  'terminals.signIn': defineCommand({
    input: z.object({ workspaceId: z.string(), ...TerminalSize.shape }),
    output: z.object({ terminal: TerminalTab }),
  }),
  /** Ends a terminal's shell and removes it, with its history. */
  'terminals.close': defineCommand({
    input: z.object({ id: z.string() }),
    output: z.object({}),
  }),
  /** The local ports that what runs in a workspace's terminals listens on, its own first. */
  'terminals.ports': defineCommand({
    input: z.object({ workspaceId: z.string() }),
    output: z.object({ ports: z.array(z.int().min(1).max(65535)) }),
  }),
  /** Keys typed or text pasted. After the shell has exited, ↵ starts a new one. */
  'terminals.write': defineCommand({
    input: z.object({ id: z.string(), data: z.string().max(1024 * 1024) }),
    output: z.object({}),
  }),
  'terminals.resize': defineCommand({
    input: z.object({ id: z.string(), ...TerminalSize.shape }),
    output: z.object({}),
  }),
  /** Changes a queued message's text. */
  'sessions.editQueued': defineCommand({
    input: z.object({ sessionId: z.string(), id: z.string(), message: MessageText }),
    output: z.object({}),
  }),
  /** Moves a queued message before another one, or to the end. */
  'sessions.moveQueued': defineCommand({
    input: z.object({ sessionId: z.string(), id: z.string(), before: z.string().optional() }),
    output: z.object({}),
  }),
  /** Takes a message off the queue. */
  'sessions.cancelQueued': defineCommand({
    input: z.object({ sessionId: z.string(), id: z.string() }),
    output: z.object({}),
  }),
  /**
   * Sends a queued message now: into the running turn, or as a new turn when idle. No
   * `turnId` when it stays queued, behind a busy turn it can't join.
   */
  'sessions.steerQueued': defineCommand({
    input: z.object({ sessionId: z.string(), id: z.string() }),
    output: z.object({ turnId: z.string().optional() }),
  }),
  /** Holds a queued message back while the user edits it; releasing it may send it. */
  'sessions.holdQueued': defineCommand({
    input: z.object({ sessionId: z.string(), id: z.string(), held: z.boolean() }),
    output: z.object({}),
  }),
  /**
   * Pauses a session's queue, or resumes it: while paused nothing is sent from it unless the
   * user sends that message. Resuming an idle session sends the first one.
   */
  'sessions.pauseQueue': defineCommand({
    input: z.object({ sessionId: z.string(), paused: z.boolean() }),
    output: z.object({}),
  }),
  /**
   * Carries on a turn a usage limit stopped, now, with `model` if given. Held messages then
   * send as usual. If the limit hasn't lifted, the chat is held again.
   */
  'sessions.resumeAfterLimit': defineCommand({
    input: z.object({ sessionId: z.string(), model: z.string().min(1).max(100).optional() }),
    output: z.object({}),
  }),
  /**
   * Tries the turn a sign-in failure stopped again: the same message, or, if Claude had
   * started on it, one asking it to carry on.
   */
  'sessions.retryAfterSignIn': defineCommand({
    input: z.object({ sessionId: z.string(), model: z.string().min(1).max(100).optional() }),
    output: z.object({}),
  }),
  /** Whether a chat a usage limit stopped carries on by itself once the limit resets. */
  'sessions.scheduleLimitResume': defineCommand({
    input: z.object({ sessionId: z.string(), scheduled: z.boolean() }),
    output: z.object({}),
  }),
  /** Leaves a turn a usage limit stopped as it is; queued messages wait, paused. */
  'sessions.dismissLimit': defineCommand({
    input: z.object({ sessionId: z.string() }),
    output: z.object({}),
  }),
  /** Stops the running turn. */
  'sessions.interrupt': defineCommand({
    input: z.object({ sessionId: z.string() }),
    output: z.object({}),
  }),
} satisfies Record<string, CommandDefinition>

/** Every stream the backend serves. */
export const streams = {
  /** Stream check: emits `from`…`to` inclusive, `intervalMs` apart. */
  count: defineStream({
    input: z
      .object({
        from: z.int(),
        to: z.int(),
        intervalMs: z.int().min(0).max(1000).default(0),
      })
      .refine((input) => input.to >= input.from && input.to - input.from <= 10_000, {
        message: 'to must be between from and from + 10000',
      }),
    item: z.object({ n: z.int() }),
  }),
  /**
   * A session's events after `afterIndex` (-1 for all), then new ones as they are stored, and
   * its status. Resubscribe from the last index seen to catch up after a reconnect.
   */
  'sessions.events': defineStream({
    input: z.object({ sessionId: z.string(), afterIndex: z.int().min(-1).default(-1) }),
    item: SessionStreamItem,
  }),
  /**
   * A terminal's output: what it shows so far, then what follows. Starts a shell if it has
   * none yet (after a restart).
   */
  'terminals.output': defineStream({
    input: z.object({ id: z.string(), ...TerminalSize.shape }),
    item: TerminalOutput,
  }),
  /**
   * A signal whenever a workspace's files, commits or target branch may have changed: list its
   * diff again. Sent once on subscribing too.
   */
  'diff.changes': defineStream({
    input: z.object({ workspaceId: z.string() }),
    item: z.object({ at: z.number() }),
  }),
  /** A workspace's terminals, whenever they change (and on subscribing). */
  'terminals.list': defineStream({
    input: z.object({ workspaceId: z.string() }),
    item: z.object({ terminals: z.array(TerminalTab) }),
  }),
  /**
   * Signs in to an MCP server that uses OAuth: says where the user approves it, then that
   * it's done. Ending the stream gives up.
   */
  'mcp.signIn': defineStream({ input: z.object({ id: z.string() }), item: McpSignIn }),
  /** A repository's Spotlight, on subscribing and whenever it changes or logs something. */
  'spotlight.watch': defineStream({
    input: z.object({ repoId: z.string() }),
    item: SpotlightStatus,
  }),
  /**
   * A signal whenever workspaces, their chats' status or the sidebar sections change: list
   * them again. Sent once on subscribing too, so a reconnect catches up.
   */
  'sidebar.updated': defineStream({
    input: z.object({}),
    item: z.object({ at: z.number() }),
  }),
  /** The GitHub account's status, on subscribing and whenever it changes. */
  'github.status': defineStream({
    input: z.object({}),
    item: GitHubStatus,
  }),
  /** A workspace's linked pull requests, on subscribing and whenever they change. */
  'pullRequests.list': defineStream({
    input: z.object({ workspaceId: z.string() }),
    item: z.object({ pullRequests: z.array(PullRequest) }),
  }),
  /** Notices from now on (archived on merge). */
  'notices.watch': defineStream({ input: z.object({}), item: Notice }),
  /** What extensions do that windows should know of, from now on. */
  'extensions.events': defineStream({ input: z.object({}), item: ExtensionEvent }),
} satisfies Record<string, StreamDefinition>

type Commands = typeof commands
type Streams = typeof streams
export type CommandName = keyof Commands
export type StreamName = keyof Streams

/** What callers pass (defaults may be omitted). */
export type CommandInput<N extends CommandName> = z.input<Commands[N]['input']>
export type CommandOutput<N extends CommandName> = z.output<Commands[N]['output']>
export type StreamInput<N extends StreamName> = z.input<Streams[N]['input']>
export type StreamItem<N extends StreamName> = z.output<Streams[N]['item']>
/** What handlers receive, after parsing and defaults. */
export type ParsedCommandInput<N extends CommandName> = z.output<Commands[N]['input']>
export type ParsedStreamInput<N extends StreamName> = z.output<Streams[N]['input']>
