import {
  AGENT_CONTROL_SETTING,
  AGENT_LABELS,
  AGENT_PREVIEW_SETTING,
  AGENT_TYPES,
  ANTHROPIC_API_KEY_SECRET,
  ARCHIVE_ON_MERGE_SETTING,
  ARTIFACTS_ENABLED_SETTING,
  ARTIFACTS_TAB_SETTING,
  AUTO_DOWNLOAD_SETTING,
  AUTO_RENAME_SETTING,
  BRANCH_PREFIX_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_SETTING,
  branchTemplateProblem,
  CLAUDE_EXECUTABLE_SETTING,
  CLAUDE_MODELS,
  CLAUDE_TOOL_APPROVALS_SETTING,
  COMPLETION_SOUNDS,
  COPILOT_HIDDEN_MODELS_SETTING,
  CompletionSound,
  claudeModelLabel,
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  DEFAULT_SCROLLBACK,
  DELETE_BRANCH_SETTING,
  DIFF_COMMENTS_TOOL_SETTING,
  EFFORT_LEVELS,
  ENVIRONMENT_SETTING,
  EXPAND_TOOL_CALLS_SETTING,
  FOLLOW_UP_SETTING,
  GENERAL_PROMPT_SETTING,
  GITHUB_APP_SLUG_SETTING,
  GITHUB_CLIENT_ID_SETTING,
  GitHubSource,
  type GitHubStatus,
  isBranchPrefix,
  KEEP_AWAKE_SETTING,
  MAX_SCROLLBACK,
  MIN_SCROLLBACK,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  NEW_CHAT_PLAN_SETTING,
  NOTIFICATIONS_SETTING,
  type ProtocolError,
  parseScrollback,
  REVIEW_MODEL_SETTING,
  REVIEW_PREFERENCES_SETTING,
  SEND_WITH_COMMAND_SETTING,
  type SecretStatus,
  type SettingKeyOf,
  SKIPPED_VERSION_SETTING,
  SOUND_SETTING,
  TERMINAL_SCROLLBACK_SETTING,
  UPDATE_CHANNEL_SETTING,
  UPDATE_CHECKS_SETTING,
  UpdateChannel,
  unwrap,
} from '@batonstand/protocol'
import { EFFORT_LABELS } from '@batonstand/ui/composer'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell,
  Bot,
  Braces,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Keyboard,
  MessageSquare,
  PackageSearch,
  Palette,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  Shapes,
  SlidersHorizontal,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { AppearancePage } from './AppearanceSettings.tsx'
import { useArtifactsEnabled } from './artifacts.ts'
import { EnvironmentEditor } from './EnvironmentEditor.tsx'
import { useGitHubAccess, useGitHubActions, useGitHubStatus } from './github.ts'
import { McpSettingsPage } from './McpSettings.tsx'
import { FindPluginsPage, InstalledPluginsPage, PluginOptionsPage } from './PluginsSettings.tsx'
import { useRepos } from './repositories.ts'
import { ShortcutsPage } from './ShortcutsPage.tsx'
import { useSelection } from './selection.ts'
import {
  useCopilotModels,
  useCopilotStatus,
  useDefaultModel,
  useSetSetting,
  useSetting,
} from './settings.ts'
import { pageMatches } from './settings-search.ts'
import { TemplateLibrary } from './TemplateLibrary.tsx'
import { BUTTON, PAGE_TITLE, Switch } from './ui.tsx'
import { describeUpdateStatus, useUpdatePreferences, useUpdateStatus } from './updates.ts'

/** Settings pages, by group. Only what exists so far. */
const GROUPS = [
  {
    title: 'General',
    pages: [
      {
        id: 'chat',
        icon: MessageSquare,
        title: 'Chat',
        description: 'What new chats start with, and how messages reach the agent.',
        keywords:
          'model effort default new chats follow-up behavior queue steer send expand collapse tool calls caffeinate keep awake sleep',
      },
      {
        id: 'notifications',
        icon: Bell,
        title: 'Notifications',
        description: 'How you hear that a chat has finished or needs you.',
        keywords: 'agent notifications completion sound alert',
      },
      {
        id: 'appearance',
        icon: Palette,
        title: 'Appearance',
        description: 'The app’s colours, in code and the terminal too.',
        keywords: 'theme light dark system colours colors catppuccin gruvbox nord tokyo night',
      },
      {
        id: 'git',
        icon: GitBranch,
        title: 'Git',
        description: 'The branches of your workspaces.',
        keywords: 'branch name prefix rename delete on archive merge',
      },
      {
        id: 'shortcuts',
        icon: Keyboard,
        title: 'Keyboard shortcuts',
        description: 'The keys for what you do most. Click one to change it.',
        keywords: 'keys bindings hotkeys',
      },
      {
        id: 'updates',
        icon: RefreshCw,
        title: 'Updates',
        description: 'New versions of Batonstand, from its releases on GitHub.',
        keywords: 'update upgrade version release beta channel download check skip',
      },
    ],
  },
  {
    title: 'Plugins',
    pages: [
      {
        id: 'plugins-find',
        icon: PackageSearch,
        title: 'Find plugins',
        description: 'Themes and extensions from npm. A package is checked before it’s installed.',
        keywords: 'plugins themes extensions npm install packages gallery search browse folder',
      },
      {
        id: 'plugins-installed',
        icon: Puzzle,
        title: 'Installed plugins',
        description: 'What you’ve installed, its settings and its updates.',
        keywords: 'plugins themes extensions updates upgrade remove disable permissions settings',
      },
      {
        id: 'plugins-options',
        icon: Settings2,
        title: 'Plugin options',
        description: 'How plugins are installed and run.',
        keywords: 'extensions disable plan registry mirror provenance npm',
      },
    ],
  },
  {
    title: 'Connections',
    pages: [
      {
        id: 'github',
        icon: GitPullRequest,
        title: 'GitHub',
        description: 'Your GitHub account, for pushing branches, pull requests and checks.',
        keywords: 'account sign in access token app repositories',
      },
    ],
  },
  {
    title: 'Agents & environment',
    pages: [
      {
        id: 'claude-code',
        icon: Bot,
        title: 'Claude Code',
        description: 'How Claude Code runs in your workspaces.',
        keywords:
          'sign in tool approvals api key review comments edit workspaces review model preferences',
      },
      {
        id: 'copilot',
        icon: Bot,
        title: 'GitHub Copilot',
        description: 'Whether the Copilot CLI is found, and which of its models you can pick.',
        keywords:
          'copilot github cli install sign in login models model picker agent gh copilot status',
      },
      {
        id: 'environment',
        icon: Braces,
        title: 'Environment',
        description:
          'Variables passed to agents, terminals and scripts in every repository. They reach chats, terminals and scripts started after you save.',
        keywords: 'environment variables env vars api key path token',
      },
      {
        id: 'mcp',
        icon: Plug,
        title: 'MCP servers',
        description:
          'Tools from servers you choose, for your agents. Changes apply to chats started afterwards.',
        keywords: 'mcp tools connect oauth token headers integrations',
      },
      {
        id: 'artifacts',
        icon: Shapes,
        title: 'Artifacts',
        description: 'The pages agents publish, and the templates they can make them from.',
        keywords: 'enable artifacts tab published templates import export diagram slides',
      },
    ],
  },
  {
    title: 'Repositories & advanced',
    pages: [
      {
        id: 'repositories',
        icon: FolderGit2,
        title: 'Repositories',
        description:
          'Each repository’s scripts, preview addresses, variables and branch, on its own page.',
        keywords:
          'setup script archive script run script actions preview urls copy files default branch spotlight environment per repository',
      },
      {
        id: 'advanced',
        icon: SlidersHorizontal,
        title: 'Advanced',
        description: 'Where Claude Code is run from, and how much history a terminal keeps.',
        keywords: 'claude executable path binary location cli terminal scrollback history lines',
      },
    ],
  },
] as const

type Page = (typeof GROUPS)[number]['pages'][number]
type PageId = Page['id']
export const PAGES: readonly Page[] = GROUPS.flatMap((group): readonly Page[] => group.pages)

const secretKey = ['secrets', ANTHROPIC_API_KEY_SECRET] as const

/** A settings row: title and description on the left, the control on the right. */
function Row({
  title,
  description,
  children,
}: {
  title: string
  description: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex items-start gap-6 border-b border-border py-4 last:border-b-0">
      <div className="min-w-48 flex-1">
        <h2 className="text-sm font-medium">{title}</h2>
        <div className="mt-1 text-sm text-fg-muted select-text">{description}</div>
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  )
}

const SOUND_NAMES: Record<CompletionSound, string> = {
  chime: 'Chime',
  knock: 'Knock',
  rise: 'Rise',
  none: 'None',
}

/** General → Notifications. */
function NotificationsPage() {
  const notify = useSetting(NOTIFICATIONS_SETTING).value
  const setNotify = useSetSetting(NOTIFICATIONS_SETTING)
  const sound = useSetting(SOUND_SETTING).value
  const setSound = useSetSetting(SOUND_SETTING)
  return (
    <>
      <Row
        title="Agent notifications"
        description="Show a macOS notification when a chat you aren’t looking at finishes or needs you."
      >
        <Switch
          label="Agent notifications"
          checked={notify}
          onChange={(on) => setNotify.mutate(on)}
        />
      </Row>
      <Row title="Completion sound" description="Played at the same moments.">
        <select
          aria-label="Completion sound"
          value={sound}
          onChange={(event) => {
            const next = CompletionSound.parse(event.target.value)
            setSound.mutate(next)
            window.api.previewSound(next)
          }}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          {COMPLETION_SOUNDS.map((name) => (
            <option key={name} value={name}>
              {SOUND_NAMES[name]}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={sound === 'none'}
          onClick={() => window.api.previewSound(sound)}
          className={BUTTON}
        >
          Play
        </button>
      </Row>
    </>
  )
}

/** One of Artifacts' switches, on unless turned off. */
function ArtifactSwitch({
  setting,
  title,
  description,
  disabled,
}: {
  setting: SettingKeyOf<boolean>
  title: string
  description: string
  disabled?: boolean
}) {
  const on = useSetting(setting).value
  const set = useSetSetting(setting)
  return (
    <Row title={title} description={description}>
      <Switch label={title} checked={on} disabled={disabled} onChange={(on) => set.mutate(on)} />
    </Row>
  )
}

/** Agents & environment → Artifacts. */
function ArtifactsSettingsPage() {
  const enabled = useArtifactsEnabled()
  const select = useSelection((state) => state.select)
  return (
    <>
      <ArtifactSwitch
        setting={ARTIFACTS_ENABLED_SETTING}
        title="Enable artifacts"
        description="Let agents publish pages, and show them in chats, tabs and on the Artifacts page. Chats already open lose the ability at once; what’s published is kept."
      />
      <ArtifactSwitch
        setting={ARTIFACTS_TAB_SETTING}
        title="Show Artifacts tab"
        description="In the right panel, beside the workspace’s files."
        disabled={!enabled}
      />
      <Row title="Published artifacts" description="From all your workspaces, on one page.">
        <button
          type="button"
          disabled={!enabled}
          onClick={() => select({ kind: 'artifacts' })}
          className={BUTTON}
        >
          Show
        </button>
      </Row>
      {enabled && <TemplateLibrary />}
    </>
  )
}

/** The AI review's model; the first choice leaves it to Claude Code. */
function ReviewModel() {
  const stored = useSetting(REVIEW_MODEL_SETTING).value
  const set = useSetSetting(REVIEW_MODEL_SETTING)
  return (
    <select
      aria-label="Review model"
      value={stored}
      onChange={(event) => set.mutate(event.target.value)}
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      <option value="">Default</option>
      {CLAUDE_MODELS.map((model) => (
        <option key={model.id} value={model.id}>
          {model.label}
        </option>
      ))}
    </select>
  )
}

/** A text setting, saved with its own button. */
function TextSetting({
  settingKey,
  label,
  placeholder,
  rows,
  problem,
}: {
  settingKey: SettingKeyOf<string>
  label: string
  placeholder: string
  /** More than one: a text area. */
  rows?: number
  /** Why a value can't be saved. */
  problem?: (value: string) => string | undefined
}) {
  const query = useSetting(settingKey)
  const set = useSetSetting(settingKey)
  const stored = query.value
  /** What's being typed; null shows the stored value. */
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? stored
  const wrong = problem?.(value)
  const field = {
    'aria-label': label,
    value,
    placeholder,
    spellCheck: false,
    disabled: query.isPending,
    className: 'w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text',
  }
  return (
    <form
      className={`flex gap-2 ${rows ? 'flex-col items-end' : 'flex-wrap items-center justify-end'}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (wrong) return
        set.mutate(value)
        setDraft(null)
      }}
    >
      {rows ? (
        <textarea {...field} rows={rows} onChange={(event) => setDraft(event.target.value)} />
      ) : (
        <input {...field} onChange={(event) => setDraft(event.target.value)} />
      )}
      <button
        type="submit"
        aria-label={`Save ${label.toLowerCase()}`}
        disabled={Boolean(wrong) || value === stored}
        className={BUTTON}
      >
        Save
      </button>
      {wrong && (
        <span role="alert" className="w-full text-right text-xs text-danger">
          {wrong}
        </span>
      )}
    </form>
  )
}

/** A setting that's on or off. */
function Toggle({ settingKey, label }: { settingKey: SettingKeyOf<boolean>; label: string }) {
  const on = useSetting(settingKey).value
  const set = useSetSetting(settingKey)
  return <Switch label={label} checked={on} onChange={(on) => set.mutate(on)} />
}

/** Personal → Git: how workspaces' branches are named and tidied away. */
function GitPage() {
  return (
    <>
      <Row
        title="Branch name prefix"
        description="Put before the branch name of each new workspace, such as your initials followed by a slash."
      >
        <TextSetting
          settingKey={BRANCH_PREFIX_SETTING}
          label="Branch name prefix"
          placeholder="alex/"
          problem={(value) =>
            isBranchPrefix(value) ? undefined : 'Git can’t start a branch name with that.'
          }
        />
      </Row>
      <Row
        title="Branch name format"
        description="Optional. How a renamed branch is laid out, using {type}, {ticketId} and {description}. Parts that can’t be filled in, such as a ticket when there is none, are left out with their separator."
      >
        <TextSetting
          settingKey={BRANCH_TEMPLATE_SETTING}
          label="Branch name format"
          placeholder="{type}/{ticketId}-{description}"
          problem={branchTemplateProblem}
        />
      </Row>
      <Row
        title="Automatically rename new branches"
        description="After a workspace’s first message, give its branch a name that says what the work is."
      >
        <Toggle settingKey={AUTO_RENAME_SETTING} label="Automatically rename new branches" />
      </Row>
      <Row
        title="Branch rename preferences"
        description="Optional. Added to the request for a branch name, such as “start with the ticket number”."
      >
        <TextSetting
          settingKey={BRANCH_RENAME_PROMPT_SETTING}
          label="Branch rename preferences"
          placeholder="Start with the ticket number"
          rows={3}
        />
      </Row>
      <Row
        title="Delete branch on archive"
        description="Delete a workspace’s local branch when you archive it. Its commits are kept, and unarchiving restores them to a new branch. A repository can choose differently."
      >
        <Toggle settingKey={DELETE_BRANCH_SETTING} label="Delete branch on archive" />
      </Row>
      <Row
        title="Archive on merge"
        description="Archive a workspace once its pull request is merged, here or on GitHub. Not while agents are running in it, or while it has other pull requests open. A repository can choose differently."
      >
        <Toggle settingKey={ARCHIVE_ON_MERGE_SETTING} label="Archive on merge" />
      </Row>
    </>
  )
}

const signInHelp = (
  <>
    Claude Code uses its own login. If it isn’t signed in, run <code>claude</code> in Terminal and
    sign in with <code>/login</code>, or add an API key below.
  </>
)

/**
 * Agents → Claude Code: how Claude Code signs in. An API key saved
 * here wins over the user's own Claude Code login. The key is stored encrypted by main and is
 * never sent back to the window.
 */
function ClaudeCodePage() {
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: secretKey,
    queryFn: async (): Promise<SecretStatus> =>
      unwrap(await window.api.invoke('secrets.status', { key: ANTHROPIC_API_KEY_SECRET })).status,
  })
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const refresh = () => queryClient.invalidateQueries({ queryKey: secretKey })
  const save = useMutation<void, ProtocolError, string>({
    mutationFn: async (value) => {
      unwrap(await window.api.invoke('secrets.set', { key: ANTHROPIC_API_KEY_SECRET, value }))
    },
    onSuccess: () => {
      setKey('')
      setReplacing(false)
      void refresh()
    },
  })
  const remove = useMutation<void, ProtocolError>({
    mutationFn: async () => {
      unwrap(await window.api.invoke('secrets.delete', { key: ANTHROPIC_API_KEY_SECRET }))
    },
    onSuccess: () => void refresh(),
  })

  const approvals = useSetting(CLAUDE_TOOL_APPROVALS_SETTING).value
  const setApprovals = useSetSetting(CLAUDE_TOOL_APPROVALS_SETTING)
  const hasKey = status.data === 'set'
  const editing = status.data === 'unset' || replacing
  return (
    <>
      <Row
        title="Sign-in"
        description={
          <span data-testid="sign-in-mode">
            {hasKey ? 'Claude Code uses the API key below.' : signInHelp}
          </span>
        }
      />
      <Row
        title="Anthropic API key"
        description={
          status.data === 'unreadable'
            ? 'A key is saved but can no longer be read (the Keychain item may have been reset). Remove it and add it again.'
            : 'Optional. Used instead of your Claude Code login, for new and existing chats from their next message. Stored encrypted on this Mac.'
        }
      >
        {editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (key.trim()) save.mutate(key.trim())
            }}
          >
            <input
              type="password"
              aria-label="Anthropic API key"
              placeholder="sk-ant-…"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 font-mono text-sm select-text"
            />
            <button type="submit" disabled={!key.trim() || save.isPending} className={BUTTON}>
              Save
            </button>
            {replacing && (
              <button type="button" className={BUTTON} onClick={() => setReplacing(false)}>
                Cancel
              </button>
            )}
          </form>
        ) : (
          <>
            {hasKey && (
              <>
                <span className="font-mono text-sm text-fg-muted" data-testid="api-key-saved">
                  Saved
                </span>
                <button type="button" className={BUTTON} onClick={() => setReplacing(true)}>
                  Replace
                </button>
              </>
            )}
            <button
              type="button"
              disabled={remove.isPending}
              className={BUTTON}
              onClick={() => remove.mutate()}
            >
              Remove
            </button>
          </>
        )}
      </Row>
      <Row
        title="Tool approvals"
        description="Ask before Claude runs commands or edits files that your Claude Code settings don’t already allow. Off, Claude works without asking. GitHub Copilot chats follow this too: they ask before commands, edits and MCP tools, and always allow only once. Edits outside the workspace are refused either way. Applies from each chat’s next message."
      >
        <Switch
          label="Ask before tool calls"
          checked={approvals}
          onChange={(on) => setApprovals.mutate(on)}
        />
      </Row>
      <Row
        title="Agents read review comments"
        description="Let Claude read the open review comments on a workspace’s diff whenever it wants. Off, it only sees the comments you add to a message. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={DIFF_COMMENTS_TOOL_SETTING} label="Agents read review comments" />
      </Row>
      <Row
        title="Allow agents to use previews"
        description="Let Claude open pages in a workspace’s browser preview, read them, click and type in them, run scripts there and take pictures. On this Mac it does so without asking; on a site in a repository’s preview URLs, where you may be signed in, it asks you each time. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={AGENT_PREVIEW_SETTING} label="Allow agents to use previews" />
      </Row>
      <Row
        title="Allow agents to edit workspaces"
        description="Let Claude create and archive workspaces, start other chats and send them messages, add repositories and organise the sidebar. It asks you before changing a repository’s scripts. Applies to chats started or resumed afterwards."
      >
        <Toggle settingKey={AGENT_CONTROL_SETTING} label="Allow agents to edit workspaces" />
      </Row>
      <Row
        title="General preferences"
        description="Optional. Your own instructions, added to the first message of every chat, such as how you like code written or explained."
      >
        <TextSetting
          settingKey={GENERAL_PROMPT_SETTING}
          label="General preferences"
          placeholder="Keep answers short; prefer small functions"
          rows={4}
        />
      </Row>
      <Row
        title="Review model"
        description="The model that reviews a workspace’s changes when you click Review."
      >
        <ReviewModel />
      </Row>
      <Row
        title="Code review preferences"
        description="Optional. Added to every review request, such as “check error handling closely”."
      >
        <TextSetting
          settingKey={REVIEW_PREFERENCES_SETTING}
          label="Code review preferences"
          placeholder="Check error handling closely"
          rows={3}
        />
      </Row>
      {(save.error ?? remove.error) && (
        <p role="alert" className="text-sm text-danger">
          {(save.error ?? remove.error)?.message}
        </p>
      )}
    </>
  )
}

const SOURCE_LABELS: Record<GitHubSource, string> = {
  app: 'Batonstand GitHub App',
  gh: 'My GitHub CLI (gh) login',
  token: 'A personal access token',
}

function accountText(status: GitHubStatus): string {
  switch (status.state) {
    case 'connected':
      return `Signed in as @${status.login}.`
    case 'reconnect_needed':
      return `Reconnect needed. ${status.message ?? ''}`
    case 'offline':
      return `${status.login ? `Signed in as @${status.login}, but o` : 'O'}ffline. ${status.message ?? ''}`
    case 'signed_out':
      return status.message ?? 'Not signed in.'
  }
}

/** Connections → GitHub: sign-in from one of three sources. */
function GitHubPage() {
  const status = useGitHubStatus()
  const actions = useGitHubActions()
  const [token, setToken] = useState('')
  const connectedApp = status?.source === 'app' && status.state === 'connected'
  if (!status) return <p className="text-sm text-fg-muted">Loading…</p>
  const error = [
    actions.signIn.error,
    actions.signOut.error,
    actions.useSource.error,
    actions.saveToken.error,
    actions.recheck.error,
  ].find(Boolean)
  const canSignOut = status.source !== 'gh' && status.state !== 'signed_out'
  return (
    <>
      <Row
        title="Account"
        description={
          <span data-testid="github-account" data-state={status.state}>
            {accountText(status)}
          </span>
        }
      >
        <button
          type="button"
          className={BUTTON}
          disabled={actions.recheck.isPending}
          onClick={() => actions.recheck.mutate()}
        >
          Check again
        </button>
        {canSignOut && (
          <button
            type="button"
            className={BUTTON}
            disabled={actions.signOut.isPending}
            onClick={() => actions.signOut.mutate()}
          >
            {status.source === 'token' ? 'Remove token' : 'Sign out'}
          </button>
        )}
      </Row>
      <Row
        title="Sign in with"
        description="The Batonstand GitHub App is the default. If your organisation hasn’t approved it, use your GitHub CLI login or an access token instead."
      >
        <select
          aria-label="GitHub sign-in source"
          value={status.source}
          disabled={actions.useSource.isPending}
          onChange={(event) => actions.useSource.mutate(GitHubSource.parse(event.target.value))}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          {GitHubSource.options.map((source) => (
            <option key={source} value={source}>
              {SOURCE_LABELS[source]}
            </option>
          ))}
        </select>
      </Row>
      {status.source === 'app' && status.state !== 'connected' && (
        <Row
          title="Sign in to GitHub"
          description={
            status.signIn ? (
              <>
                Enter this code on the GitHub page that opened, then approve Batonstand. This page
                updates by itself.
                <span className="mt-3 flex flex-wrap items-center gap-2">
                  <code
                    data-testid="github-user-code"
                    className="rounded-md border border-border px-2 py-1 font-mono text-base text-fg select-all"
                  >
                    {status.signIn.userCode}
                  </code>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() =>
                      void navigator.clipboard.writeText(status.signIn?.userCode ?? '')
                    }
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => window.open(status.signIn?.verificationUri)}
                  >
                    Open GitHub
                  </button>
                  <button type="button" className={BUTTON} onClick={actions.cancelSignIn}>
                    Cancel
                  </button>
                </span>
              </>
            ) : (
              'Opens GitHub in your browser, where you enter a code and approve Batonstand.'
            )
          }
        >
          {status.signIn ? null : (
            <button
              type="button"
              className={BUTTON}
              disabled={actions.signIn.isPending}
              onClick={() => actions.signIn.mutate()}
            >
              Sign in with GitHub
            </button>
          )}
        </Row>
      )}
      {status.source === 'token' && (
        <Row
          title="Access token"
          description="A fine-grained or classic token for your repositories: Contents and Pull requests read & write; Checks, Actions and Issues read. Checked with GitHub, then stored encrypted on this Mac."
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (token.trim())
                actions.saveToken.mutate(token.trim(), { onSuccess: () => setToken('') })
            }}
          >
            <input
              type="password"
              aria-label="GitHub access token"
              placeholder="github_pat_… or ghp_…"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className="w-64 rounded-md border border-border bg-bg-elevated px-2 py-1 font-mono text-sm select-text"
            />
            <button
              type="submit"
              disabled={!token.trim() || actions.saveToken.isPending}
              className={BUTTON}
            >
              {actions.saveToken.isPending ? 'Checking…' : 'Save'}
            </button>
          </form>
        </Row>
      )}
      {(status.signInError ?? error) && (
        <p role="alert" className="text-sm text-danger">
          {status.signInError ?? error?.message}
        </p>
      )}
      {connectedApp && <GitHubAccess />}
      <Row
        title="GitHub App"
        description="Advanced: sign in with your own GitHub App instead (it needs device flow on). Its client ID and the name in its github.com/apps/… address."
      >
        <div className="flex flex-col gap-2">
          <TextSetting
            settingKey={GITHUB_CLIENT_ID_SETTING}
            label="GitHub App client ID"
            placeholder={DEFAULT_GITHUB_CLIENT_ID}
          />
          <TextSetting
            settingKey={GITHUB_APP_SLUG_SETTING}
            label="GitHub App name"
            placeholder={DEFAULT_GITHUB_APP_SLUG}
          />
        </div>
      </Row>
    </>
  )
}

/** Which added repositories the app is installed on, with a way to install it. */
function GitHubAccess() {
  const access = useGitHubAccess(true)
  const { recheckAccess } = useGitHubActions()
  const repos = access.data?.repos ?? []
  return (
    <Row
      title="Repositories"
      description="The app reaches only the repositories it’s installed on. In an organisation, an owner may have to approve it; until then, use your GitHub CLI login."
    >
      <div className="flex flex-col items-end gap-2 text-sm" data-testid="github-access">
        {access.isPending && <span className="text-fg-muted">Checking…</span>}
        {access.error && (
          <span role="alert" className="text-danger">
            {access.error.message}
          </span>
        )}
        {access.data && repos.length === 0 && (
          <span className="text-fg-muted">No added repositories are on GitHub.</span>
        )}
        {repos.map((repo) => (
          <div
            key={repo.repoId}
            data-github-repo={repo.githubRepo}
            className="flex items-center gap-2"
          >
            <span className="font-mono">{repo.githubRepo}</span>
            {repo.covered ? (
              <span className="text-fg-muted">Installed</span>
            ) : (
              <button
                type="button"
                className={BUTTON}
                onClick={() => window.open(access.data?.installUrl)}
              >
                Install on {repo.owner}
              </button>
            )}
          </div>
        ))}
        <button type="button" className={BUTTON} onClick={recheckAccess}>
          Check again
        </button>
      </div>
    </Row>
  )
}

/** General → Updates: how Batonstand looks for and gets new versions of itself. */
function UpdatesPage() {
  const status = useUpdateStatus()
  const preferences = useUpdatePreferences()
  const setChannel = useSetSetting(UPDATE_CHANNEL_SETTING)
  const setSkipped = useSetSetting(SKIPPED_VERSION_SETTING)
  const busy =
    status?.state === 'checking' || status?.state === 'downloading' || status?.state === 'ready'
  return (
    <>
      <Row title="Status" description={describeUpdateStatus(status)}>
        <button
          type="button"
          className={BUTTON}
          disabled={busy}
          onClick={() => window.api.updates.check()}
        >
          Check Now
        </button>
      </Row>
      <Row
        title="Check for updates automatically"
        description="Look for a new version when Batonstand starts and every six hours. Only GitHub is asked, without signing in, and all it’s told is the version you have."
      >
        <Toggle settingKey={UPDATE_CHECKS_SETTING} label="Check for updates automatically" />
      </Row>
      <Row
        title="Download updates automatically"
        description="Download a new version as soon as it’s found, ready to install when Batonstand restarts. Otherwise you’re asked first."
      >
        <Toggle settingKey={AUTO_DOWNLOAD_SETTING} label="Download updates automatically" />
      </Row>
      <Row
        title="Update channel"
        description="Beta also offers pre-releases: new things sooner, with more rough edges."
      >
        <select
          aria-label="Update channel"
          value={preferences?.channel ?? 'stable'}
          onChange={(event) => setChannel.mutate(UpdateChannel.parse(event.target.value))}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          <option value="stable">Stable</option>
          <option value="beta">Beta</option>
        </select>
      </Row>
      {preferences?.skipped && (
        <Row
          title="Skipped version"
          description={`Batonstand ${preferences.skipped} isn’t offered unless you check by hand.`}
        >
          <button type="button" className={BUTTON} onClick={() => setSkipped.mutate(null)}>
            Offer It Again
          </button>
        </Row>
      )}
    </>
  )
}

/**
 * The model new chats start with, from every agent in one list. Picking one also picks the
 * agent: each option is `agent:model`, with nothing after the colon for that agent's own default.
 */
function NewChatModel() {
  const agent = useSetting(NEW_CHAT_AGENT_SETTING).value
  const model = useSetting(NEW_CHAT_MODEL_SETTING).value
  const setAgent = useSetSetting(NEW_CHAT_AGENT_SETTING)
  const setModel = useSetSetting(NEW_CHAT_MODEL_SETTING)
  const defaultModel = useDefaultModel()
  const copilot = useCopilotModels(true).models
  const current = `${agent}:${model}`
  const options = [
    {
      value: 'claude:',
      label: `Default${defaultModel ? ` (${claudeModelLabel(defaultModel)})` : ''} (${AGENT_LABELS.claude})`,
    },
    ...CLAUDE_MODELS.map((one) => ({
      value: `claude:${one.id}`,
      label: `${one.label} (${AGENT_LABELS.claude})`,
    })),
    { value: 'copilot:', label: `Default (${AGENT_LABELS.copilot})` },
    ...copilot.map((one) => ({
      value: `copilot:${one.id}`,
      label: `${one.label} (${AGENT_LABELS.copilot})`,
    })),
  ]
  // A choice that's no longer offered (a model turned off, or Copilot signed out) still shows.
  if (!options.some((option) => option.value === current)) {
    options.push({ value: current, label: `${model} (${AGENT_LABELS[agent]})` })
  }
  return (
    <select
      aria-label="Model for new chats"
      value={current}
      onChange={(event) => {
        const [which, ...rest] = event.target.value.split(':')
        const next = AGENT_TYPES.find((one) => one === which) ?? 'claude'
        setAgent.mutate(next)
        setModel.mutate(rest.join(':'))
      }}
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

function NewChatEffort() {
  const stored = useSetting(NEW_CHAT_EFFORT_SETTING).value
  const set = useSetSetting(NEW_CHAT_EFFORT_SETTING)
  return (
    <select
      aria-label="Effort for new chats"
      value={stored}
      onChange={(event) =>
        set.mutate(EFFORT_LEVELS.find((level) => level === event.target.value) ?? '')
      }
      className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
    >
      <option value="">Claude Code’s default</option>
      {EFFORT_LEVELS.map((level) => (
        <option key={level} value={level}>
          {EFFORT_LABELS[level]}
        </option>
      ))}
    </select>
  )
}

/** Agents & environment → GitHub Copilot: whether it's found, and which of its models to offer. */
function CopilotPage() {
  const { status, asking, refresh } = useCopilotStatus(true)
  const hidden = useSetting(COPILOT_HIDDEN_MODELS_SETTING).value
  const setHidden = useSetSetting(COPILOT_HIDDEN_MODELS_SETTING)
  const installed = status.executable !== null
  const signedIn = installed && status.problem === null
  const toggle = (id: string, on: boolean) =>
    setHidden.mutate(on ? hidden.filter((one) => one !== id) : [...hidden, id])
  return (
    <>
      <Row
        title="Copilot CLI"
        description={
          asking && !installed ? (
            'Looking for it…'
          ) : installed ? (
            <>
              Found at <code className="break-all">{status.executable}</code>.
            </>
          ) : (
            <>
              Not found. Run <code>gh copilot</code> once in a terminal to download it, or install
              it from github.com/features/copilot/cli.
            </>
          )
        }
      >
        <button type="button" disabled={asking} onClick={refresh} className={BUTTON}>
          {asking ? 'Checking…' : 'Check again'}
        </button>
      </Row>
      <Row
        title="Sign-in"
        description={
          !installed
            ? 'Needs the CLI first.'
            : signedIn
              ? 'Signed in; Copilot answered with your account’s models.'
              : `${status.problem} Run \`copilot login\` in a terminal, then check again.`
        }
      />
      <Row
        title="Models"
        description={
          signedIn
            ? 'The models your Copilot account offers. Untick one to leave it out of the model pickers. A model your account gains later is on until you untick it.'
            : 'Your account’s models show here once Copilot is found and signed in.'
        }
      />
      {signedIn && (
        <ul aria-label="Copilot models" className="flex flex-col">
          {status.models.map((model) => (
            <li key={model.id} className="border-b border-border last:border-b-0">
              <label className="flex items-center gap-3 py-2 text-sm">
                <input
                  type="checkbox"
                  checked={!hidden.includes(model.id)}
                  onChange={(event) => toggle(model.id, event.target.checked)}
                />
                <span>{model.label}</span>
                <span className="text-xs text-fg-muted">{model.id}</span>
              </label>
            </li>
          ))}
          {status.models.length === 0 && (
            <li className="py-2 text-sm text-fg-muted">Copilot offered no models.</li>
          )}
        </ul>
      )}
    </>
  )
}

/** General → Chat: what new chats start with, what a message sent while the agent works does, and how chats read. */
function ChatPage() {
  const value = useSetting(FOLLOW_UP_SETTING).value
  const set = useSetSetting(FOLLOW_UP_SETTING)
  const expand = useSetting(EXPAND_TOOL_CALLS_SETTING).value
  const setExpand = useSetSetting(EXPAND_TOOL_CALLS_SETTING)
  const newChatPlan = useSetting(NEW_CHAT_PLAN_SETTING).value
  const setNewChatPlan = useSetSetting(NEW_CHAT_PLAN_SETTING)
  const sendWithCommand = useSetting(SEND_WITH_COMMAND_SETTING).value
  const setSendWithCommand = useSetSetting(SEND_WITH_COMMAND_SETTING)
  const keepAwake = useSetting(KEEP_AWAKE_SETTING).value
  const setKeepAwake = useSetSetting(KEEP_AWAKE_SETTING)
  return (
    <>
      <Row
        title="Model for new chats"
        description="What a new chat or workspace starts with, from Claude Code or GitHub Copilot; a chat keeps its agent. Picking another in a chat changes that chat only. Choose which Copilot models appear under Agents & environment → GitHub Copilot."
      >
        <NewChatModel />
      </Row>
      <Row title="Effort for new chats" description="How hard a new chat starts out thinking.">
        <NewChatEffort />
      </Row>
      <Row
        title="Plan mode for new chats"
        description="New chats start in plan mode: the agent plans and asks before it changes anything. Switch it off in a chat's composer for that chat."
      >
        <Switch
          label="Plan mode for new chats"
          checked={newChatPlan}
          onChange={(on) => setNewChatPlan.mutate(on)}
        />
      </Row>
      <Row
        title="Send messages with ⌘↵"
        description="⌘↵ sends a message and ↵ starts a new line. Off, ↵ sends and ⇧↵ starts a new line."
      >
        <Switch
          label="Send messages with ⌘↵"
          checked={sendWithCommand}
          onChange={(on) => setSendWithCommand.mutate(on)}
        />
      </Row>
      <Row
        title="Follow-up behavior"
        description="What a message you send while Claude is working does. ⌘↵ does the other for one message, and a queued message can be steered in later."
      >
        <select
          aria-label="Follow-up behavior"
          value={value}
          onChange={(event) => set.mutate(event.target.value === 'steer' ? 'steer' : 'queue')}
          className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
        >
          <option value="queue">Queue it until Claude finishes</option>
          <option value="steer">Steer: add it to the running turn</option>
        </select>
      </Row>
      <Row
        title="Expand tool calls"
        description="Show every tool call and the work of finished turns opened out, instead of folded. ⌃O switches this in a chat."
      >
        <Switch
          label="Expand tool calls"
          checked={expand}
          onChange={(on) => setExpand.mutate(on)}
        />
      </Row>
      <Row
        title="Caffeinate while agents are running"
        description="Keep your Mac from going to sleep while a chat is working. The display can still sleep, and closing the lid still sleeps the Mac."
      >
        <Switch
          label="Caffeinate while agents are running"
          checked={keepAwake}
          onChange={(on) => setKeepAwake.mutate(on)}
        />
      </Row>
    </>
  )
}

/** Settings → Advanced. */
function AdvancedPage() {
  const stored = useSetting(TERMINAL_SCROLLBACK_SETTING).data
  const set = useSetSetting(TERMINAL_SCROLLBACK_SETTING)
  const current = parseScrollback(stored)
  const [draft, setDraft] = useState<string | null>(null)
  const typed = draft ?? String(current)
  const number = Number(typed)
  const wrong =
    !Number.isInteger(number) || number < MIN_SCROLLBACK || number > MAX_SCROLLBACK
      ? `Use a whole number from ${MIN_SCROLLBACK.toLocaleString()} to ${MAX_SCROLLBACK.toLocaleString()}.`
      : undefined
  return (
    <>
      <Row
        title="Claude Code executable"
        description={
          <>
            The <code>claude</code> program to run for chats. Leave it empty to use the one found on
            your PATH, then in the usual install places. If the path can’t be run, chats say so
            instead of falling back.
          </>
        }
      >
        <TextSetting
          settingKey={CLAUDE_EXECUTABLE_SETTING}
          label="Claude Code executable"
          placeholder="/usr/local/bin/claude"
          problem={(value) =>
            value.trim() !== '' && !value.trim().startsWith('/')
              ? 'Give the full path, starting with “/”.'
              : undefined
          }
        />
      </Row>
      <Row
        title="Terminal scrollback"
        description={`How many lines of history each terminal keeps (${DEFAULT_SCROLLBACK.toLocaleString()} to start with). Applies to terminals opened afterwards.`}
      >
        <form
          className="flex flex-wrap items-center justify-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (wrong) return
            set.mutate(number)
            setDraft(null)
          }}
        >
          <input
            type="number"
            aria-label="Terminal scrollback lines"
            value={typed}
            min={MIN_SCROLLBACK}
            max={MAX_SCROLLBACK}
            step={500}
            onChange={(event) => setDraft(event.target.value)}
            className="w-32 rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm select-text"
          />
          <button
            type="submit"
            aria-label="Save terminal scrollback"
            disabled={Boolean(wrong) || number === current}
            className={BUTTON}
          >
            Save
          </button>
          {wrong && (
            <span role="alert" className="w-full text-right text-xs text-danger">
              {wrong}
            </span>
          )}
        </form>
      </Row>
    </>
  )
}

/** Settings → Repositories: each repository's own settings are one click away. */
function RepositoriesPage() {
  const repos = useRepos().data
  const select = useSelection((state) => state.select)
  if (!repos) return null
  if (repos.length === 0) {
    return (
      <p className="text-sm text-fg-muted">Add a repository from the sidebar to see it here.</p>
    )
  }
  return (
    <ul aria-label="Repositories" className="flex flex-col">
      {repos.map((repo) => (
        <li key={repo.id} className="border-b border-border last:border-b-0">
          <button
            type="button"
            onClick={() => select({ kind: 'repo', id: repo.id })}
            className="flex w-full items-center gap-3 py-3 text-left hover:bg-fg/5"
          >
            <FolderGit2 className="size-4 shrink-0 text-fg-muted" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{repo.name}</span>
              <span className="block truncate text-xs text-fg-muted">
                {repo.kind === 'project' ? 'Project' : repo.rootPath}
              </span>
            </span>
            <span className="text-xs text-fg-muted">Open settings</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Settings: a tab list on the left and the page on the right. */
export function SettingsView({ page }: { page: PageId }) {
  const select = useSelection((state) => state.select)
  const current = PAGES.find((p) => p.id === page)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const found = query.trim() === '' ? undefined : PAGES.filter((p) => pageMatches(p, query))
  // ⌘F searches the settings, as it searches a chat or a page elsewhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label="Settings"
        className="flex w-52 shrink-0 flex-col gap-6 overflow-y-auto border-r border-border px-2 pt-1 pb-6"
      >
        <div className="relative px-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 size-3.5 -translate-y-1/2 text-fg-muted"
            aria-hidden
          />
          <input
            ref={search}
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setQuery('')
              if (event.key === 'Enter' && found?.[0]) {
                select({ kind: 'settings', id: found[0].id })
              }
            }}
            className="w-full rounded-lg border border-border bg-bg-elevated py-1.5 pr-2 pl-8 text-sm select-text"
          />
        </div>
        {found ? (
          <ul aria-label="Matching settings" className="flex flex-col gap-0.5">
            {found.length === 0 && <li className="px-3 text-sm text-fg-muted">Nothing matches.</li>}
            {found.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item.id === page ? 'page' : undefined}
                  onClick={() => select({ kind: 'settings', id: item.id })}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm ${item.id === page ? 'bg-accent/15 text-fg' : 'text-fg/80 hover:bg-fg/5 hover:text-fg'}`}
                >
                  <item.icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                  {item.title}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          GROUPS.map((group) => (
            <div key={group.title}>
              {/* Lines up with the icons below it. */}
              <h2 className="px-3 pb-2 text-xs font-medium text-fg-muted">{group.title}</h2>
              <ul className="flex flex-col gap-0.5">
                {group.pages.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-current={item.id === page ? 'page' : undefined}
                      onClick={() => select({ kind: 'settings', id: item.id })}
                      className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm ${item.id === page ? 'bg-accent/15 text-fg' : 'text-fg/80 hover:bg-fg/5 hover:text-fg'}`}
                    >
                      <item.icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </nav>
      <section aria-label={current?.title} className="min-w-0 flex-1 overflow-y-auto px-6 pb-6">
        <h1 className={PAGE_TITLE}>{current?.title}</h1>
        <p className="mt-1 text-sm text-fg-muted">{current?.description}</p>
        <div className="mt-4">
          {page === 'claude-code' && <ClaudeCodePage />}
          {page === 'copilot' && <CopilotPage />}
          {page === 'chat' && <ChatPage />}
          {page === 'notifications' && <NotificationsPage />}
          {page === 'appearance' && <AppearancePage />}
          {page === 'plugins-find' && <FindPluginsPage />}
          {page === 'plugins-installed' && <InstalledPluginsPage />}
          {page === 'plugins-options' && <PluginOptionsPage />}
          {page === 'git' && <GitPage />}
          {page === 'github' && <GitHubPage />}
          {page === 'shortcuts' && <ShortcutsPage />}
          {page === 'updates' && <UpdatesPage />}
          {page === 'environment' && <EnvironmentEditor settingKey={ENVIRONMENT_SETTING} />}
          {page === 'mcp' && <McpSettingsPage />}
          {page === 'artifacts' && <ArtifactsSettingsPage />}
          {page === 'repositories' && <RepositoriesPage />}
          {page === 'advanced' && <AdvancedPage />}
        </div>
      </section>
    </div>
  )
}
