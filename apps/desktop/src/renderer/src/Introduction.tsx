import {
  AGENT_LABELS,
  AGENT_TYPES,
  ANTHROPIC_API_KEY_SECRET,
  APPEARANCE_MODE_SETTING,
  CLAUDE_TOOL_APPROVALS_SETTING,
  GitIdentity,
  KEEP_AWAKE_SETTING,
  NEW_CHAT_AGENT_SETTING,
  NOTIFICATIONS_SETTING,
  type ProtocolError,
  unwrap,
} from '@batonstand/protocol'
import { useMutation } from '@tanstack/react-query'
import { Check, LoaderCircle, Puzzle, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ThemeCard } from './AppearanceSettings.tsx'
import { ChangeExample, WorkspaceExample } from './change-demo.tsx'
import { dispatchCommand } from './commands.ts'
import { useComposerState } from './composer-state.ts'
import { useGitHubActions, useGitHubStatus } from './github.ts'
import {
  FIRST_PROMPTS,
  useFolderSuggestions,
  useIntroduction,
  useIntroductionDone,
  useRepoHealth,
  useSystemCheck,
} from './intro-state.ts'
import { Confirming } from './PluginsSettings.tsx'
import {
  useInstall,
  useInstalledPlugins,
  usePluginGallery,
  usePluginImage,
  usePrefetchPluginImages,
} from './plugins.ts'
import { useAddRepository, useRepos, useUpdateRepository } from './repositories.ts'
import { InitRepositoryDialog } from './Sidebar.tsx'
import { useSelection } from './selection.ts'
import { useCopilotStatus, useSetSetting, useSetting } from './settings.ts'
import { themeFor, useThemeChoice, useThemes } from './themes.ts'
import { useTour } from './tour-stops.ts'
import { BUTTON, PRIMARY, Switch } from './ui.tsx'
import { useCreateWorkspace } from './workspaces.ts'

const STEPS = [
  'Welcome to Batonstand',
  'Across repositories',
  'What you need',
  'Theme',
  'Preferences',
  'Plugins',
  'First workspace',
] as const

function Code({ children }: { children: string }) {
  return <code className="rounded bg-fg/10 px-1 py-0.5 text-xs">{children}</code>
}

/** One tool the app needs: found or not, and how to fix it. */
function Requirement({
  title,
  state,
  children,
}: {
  title: string
  state: 'checking' | 'found' | 'missing' | 'optional'
  children: React.ReactNode
}) {
  return (
    <li
      data-requirement={title}
      data-state={state}
      className="flex gap-3 rounded-lg border border-border p-3"
    >
      <span className="mt-0.5 shrink-0" aria-hidden>
        {state === 'checking' ? (
          <LoaderCircle className="size-4 animate-spin text-fg-muted" />
        ) : state === 'found' ? (
          <Check className="size-4 text-success" />
        ) : state === 'missing' ? (
          <TriangleAlert className="size-4 text-warning" />
        ) : (
          <span className="block size-4 rounded-full border border-border" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="font-medium">
          {title}
          <span className="sr-only">
            {' '}
            {state === 'found'
              ? '(found)'
              : state === 'missing'
                ? '(not found)'
                : state === 'optional'
                  ? '(optional)'
                  : '(checking)'}
          </span>
        </h3>
        <div className="mt-1 flex flex-col gap-1 text-fg-muted">{children}</div>
      </div>
    </li>
  )
}

/** The official plugins shown, installed from here or later from Plugins → Find Plugins…. */
const OFFICIAL_PLUGINS = [
  {
    name: '@batonstand/github-projects',
    title: 'GitHub Projects',
    text: 'Start workspaces from the issues on your GitHub project boards, and see them on a board.',
  },
  {
    name: '@batonstand/jira',
    title: 'Jira',
    text: 'Start workspaces from Jira issues, and see your Jira board next to your workspaces.',
  },
  {
    name: '@batonstand/analytics',
    title: 'Analytics',
    text: 'See how you use Batonstand: how many workspaces and chats, and when. It stays on your Mac.',
  },
]

/** A command to run in Terminal, with a button to copy it. */
function Command({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <span className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded border border-border bg-bg-elevated px-2 py-1 text-xs select-all">
        {command}
      </code>
      <button
        type="button"
        className={BUTTON}
        onClick={() => {
          void navigator.clipboard.writeText(command)
          setCopied(true)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  )
}

function WelcomeStep() {
  return (
    <div className="flex flex-col gap-4">
      <p>
        Batonstand is your AI control plane, it is responsible for running your coding agents, such
        as Claude Code, on your own repositories. It’s built for giving several agents different
        tasks at the same time.
      </p>
      <p>
        That normally goes wrong when they all edit one checkout: one agent’s half-finished changes
        break another’s tests, and you can’t tell whose work is whose. That is why Batonstand gives
        each task its own space instead, and you review each code change separately before anything
        is merged into your code.
      </p>
      <p>
        Say you want a CSV export button in your web app. You start a <strong>change</strong> for
        it. A change is a single, well defined piece of work, which in this case is implemented in a
        single repository on its own branch, with its own chat.
      </p>
      <section
        aria-label="How a workspace works"
        className="grid grid-cols-1 items-start gap-4 rounded-lg border border-border p-4 sm:grid-cols-[minmax(0,20rem)_1fr]"
      >
        <WorkspaceExample />
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-fg-muted">
          <li>
            Your agent works in its own copy of the repository (a git worktree, which Batonstand
            calls a workspace), so your own checkout stays as it is. The spinner means it’s still
            working.
          </li>
          <li>
            While it works, start another change for the next task. They don’t affect each other.
          </li>
          <li>When the agent finishes, read through what changed and open a pull request.</li>
        </ul>
      </section>
      <p>
        To begin, add a repository and start a change for each task. It takes about two minutes. If
        a task turns out to need another repository too, you can add it to the same change. The next
        step shows how.
      </p>
    </div>
  )
}

/** What a change is, with the example the rest of the app uses. */
function ChangesStep() {
  return (
    <div className="flex flex-col gap-4">
      <p>
        Now say the button also needs a new endpoint in your API. You don’t start over: you add the
        API repository to the same change, with Add workspace on the change or the + beside it in
        the sidebar. It gets a workspace on the same branch name, with its own agent.
      </p>
      <section
        aria-label="How a change spans repositories"
        className="grid grid-cols-1 items-start gap-4 rounded-lg border border-border p-4 sm:grid-cols-[minmax(0,22rem)_1fr]"
      >
        <ChangeExample />
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-fg-muted">
          <li>
            The card shows the goal once, with a row for each workspace and a count of how many are
            ready.
          </li>
          <li>One chat talks to every agent, or to just one.</li>
          <li>
            Shared notes hold what the repositories have to agree on, such as the shape of the
            endpoint.
          </li>
          <li>
            Each repository gets its own pull request. They link to each other and list the order to
            merge in.
          </li>
        </ul>
      </section>
      <p className="text-fg-muted">
        If you know up front that a task spans repositories, start it from New → Change… and pick
        them all. Batonstand also suggests combining changes in different repositories that share a
        branch name. The cards in this step use made-up data.
      </p>
    </div>
  )
}

/** GitHub is optional: signing in is offered, with the code GitHub asks for. */
function GitHubRequirement() {
  const status = useGitHubStatus()
  const actions = useGitHubActions()
  const connected = status?.state === 'connected'
  const error = actions.signIn.error ?? actions.recheck.error
  return (
    <Requirement title="GitHub" state={connected ? 'found' : 'optional'}>
      {connected ? (
        <p>Signed in as @{status?.login}.</p>
      ) : (
        <>
          <p>
            Optional. Signing in shows pull requests and CI next to your workspaces and lets you
            start workspaces from issues. Everything else works without it.
          </p>
          {status?.signIn ? (
            <>
              <p>Enter this code on the GitHub page that opened, then approve Batonstand.</p>
              <span className="flex flex-wrap items-center gap-2">
                <code
                  data-testid="github-user-code"
                  className="rounded-md border border-border px-2 py-1 font-mono text-base text-fg select-all"
                >
                  {status.signIn.userCode}
                </code>
                <button
                  type="button"
                  className={BUTTON}
                  onClick={() => void navigator.clipboard.writeText(status.signIn?.userCode ?? '')}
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
            <span>
              <button
                type="button"
                className={BUTTON}
                disabled={actions.signIn.isPending}
                onClick={() => actions.signIn.mutate()}
              >
                Sign in with GitHub
              </button>
            </span>
          )}
          {error && <p className="text-danger">{error.message}</p>}
        </>
      )}
    </Requirement>
  )
}

/** An API key to sign in with, saved the way Settings → Claude Code saves it. */
function ApiKeyForm({ saved }: { saved: () => void }) {
  const [key, setKey] = useState('')
  const save = useMutation<void, ProtocolError, string>({
    mutationFn: async (value) => {
      unwrap(await window.api.invoke('secrets.set', { key: ANTHROPIC_API_KEY_SECRET, value }))
    },
    onSuccess: () => {
      setKey('')
      saved()
    },
  })
  return (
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
        className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1 text-xs"
      />
      <button type="submit" className={BUTTON} disabled={!key.trim() || save.isPending}>
        Save key
      </button>
      {save.error && <span className="text-danger">{save.error.message}</span>}
    </form>
  )
}

function ClaudeRequirement({ check }: { check: ReturnType<typeof useSystemCheck> }) {
  const found = check.data?.claude.path != null
  const state = check.isFetching ? 'checking' : found ? 'found' : 'missing'
  return (
    <Requirement title="Claude Code" state={check.isError ? 'optional' : state}>
      {check.isError ? (
        <p>Couldn’t check for Claude Code: {check.error.message}. Try Check again.</p>
      ) : found ? (
        <>
          <p>
            Found at <Code>{check.data?.claude.path ?? ''}</Code>.
          </p>
          {check.data?.claude.signedIn ? (
            <p data-signed-in="true">You’re signed in.</p>
          ) : (
            <>
              <p data-signed-in="false">
                No sign-in found. Run this in Terminal and use <Code>/login</Code>, or sign in with
                an API key:
              </p>
              <Command command="claude" />
              <ApiKeyForm saved={() => void check.refetch()} />
            </>
          )}
        </>
      ) : check.data?.claude.problem ? (
        <p>{check.data.claude.problem}</p>
      ) : (
        <>
          <p>Batonstand can’t find Claude Code, which does the work in each chat.</p>
          <p>
            Run this in Terminal, then run <Code>claude</Code> to sign in, and check again:
          </p>
          <Command command="curl -fsSL https://claude.ai/install.sh | bash" />
          <span>
            <button
              type="button"
              className={BUTTON}
              onClick={() => window.open('https://claude.com/claude-code')}
            >
              Open the install page
            </button>
          </span>
        </>
      )}
    </Requirement>
  )
}

function CopilotRequirement() {
  const { status, asking, refresh } = useCopilotStatus(true)
  const found = status.executable !== null && status.problem === null
  return (
    <Requirement title="GitHub Copilot" state={asking ? 'checking' : found ? 'found' : 'missing'}>
      {found ? (
        <p>
          Found at <Code>{status.executable ?? ''}</Code>, and signed in.
        </p>
      ) : (
        <>
          <p>{status.problem ?? 'Batonstand can’t find the GitHub Copilot CLI.'}</p>
          <p>
            Install it, then run <Code>copilot</Code> in Terminal and use <Code>/login</Code>:
          </p>
          <Command command="npm install -g @github/copilot" />
          <span>
            <button type="button" className={BUTTON} onClick={refresh}>
              Check Copilot again
            </button>
          </span>
        </>
      )}
    </Requirement>
  )
}

/** Which agent new chats start with; each has its own check below. */
function AgentChoice() {
  const agent = useSetting(NEW_CHAT_AGENT_SETTING).value
  const setAgent = useSetSetting(NEW_CHAT_AGENT_SETTING)
  return (
    <fieldset className="flex flex-wrap items-center gap-3">
      <legend className="sr-only">Agent</legend>
      <span className="text-fg-muted">Which agent will you use?</span>
      <span className="flex rounded-md border border-border p-0.5">
        {AGENT_TYPES.map((type) => (
          <label
            key={type}
            className="cursor-pointer rounded px-3 py-0.5 text-fg-muted has-checked:bg-accent/15 has-checked:text-fg has-focus-visible:outline-2 has-focus-visible:outline-accent"
          >
            <input
              type="radio"
              name="intro-agent"
              checked={agent === type}
              onChange={() => setAgent.mutate(type)}
              className="sr-only"
            />
            {AGENT_LABELS[type]}
          </label>
        ))}
      </span>
    </fieldset>
  )
}

/** The name and email git puts on commits, which it won't make one without. */
function GitIdentityRequirement({
  name,
  email,
  checking,
  saved,
}: {
  name: string | null
  email: string | null
  checking: boolean
  saved: () => void
}) {
  const [typedName, setName] = useState(name ?? '')
  const [typedEmail, setEmail] = useState(email ?? '')
  const [shown, setShown] = useState(false)
  const parsed = GitIdentity.safeParse({ name: typedName, email: typedEmail })
  const save = useMutation<void, ProtocolError, GitIdentity>({
    mutationFn: async (identity) => {
      unwrap(await window.api.invoke('system.setGitIdentity', identity))
    },
    onSuccess: saved,
  })
  const complete = name !== null && email !== null
  const problems = parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
  return (
    <Requirement
      title="Git name and email"
      state={checking ? 'checking' : complete ? 'found' : 'missing'}
    >
      {complete ? (
        <p>
          Commits are made as {name} &lt;{email}&gt;.
        </p>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            setShown(true)
            if (parsed.success) save.mutate(parsed.data)
          }}
        >
          <p>
            Git puts a name and email on every commit, and won’t make one without them. This saves
            them for all your repositories, as <Code>git config --global</Code> would.
          </p>
          <span className="flex gap-2">
            <input
              aria-label="Your name"
              placeholder="Your name"
              value={typedName}
              onChange={(event) => setName(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1 text-xs"
            />
            <input
              aria-label="Your email"
              placeholder="you@example.com"
              value={typedEmail}
              onChange={(event) => setEmail(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1 text-xs"
            />
            <button type="submit" className={BUTTON} disabled={save.isPending}>
              Save
            </button>
          </span>
          {shown &&
            problems.map((problem) => (
              <p key={problem} className="text-danger">
                {problem}
              </p>
            ))}
          {save.error && <p className="text-danger">{save.error.message}</p>}
        </form>
      )}
    </Requirement>
  )
}

function RequirementsStep() {
  const check = useSystemCheck(true)
  const agent = useSetting(NEW_CHAT_AGENT_SETTING).value
  const checking = check.isFetching
  const gitFound = check.data?.git.version != null
  return (
    <div className="flex flex-col gap-3">
      <p>Batonstand uses programs already on your Mac. It checks for them here.</p>
      <AgentChoice />
      <ul className="flex flex-col gap-2">
        {agent === 'copilot' ? <CopilotRequirement /> : <ClaudeRequirement check={check} />}
        <Requirement
          title="Git"
          state={
            checking ? 'checking' : check.isError ? 'optional' : gitFound ? 'found' : 'missing'
          }
        >
          {check.isError ? (
            <p>Couldn’t check for git. Try Check again.</p>
          ) : gitFound ? (
            <p>{check.data?.git.version}</p>
          ) : (
            <>
              <p>Batonstand needs git to make a workspace’s copy of your repository.</p>
              <p>Run this in Terminal, follow the installer, then check again:</p>
              <Command command="xcode-select --install" />
              <p>
                If you use Homebrew, <Code>brew install git</Code> works too.
              </p>
            </>
          )}
        </Requirement>
        {gitFound && !checking && (
          <GitIdentityRequirement
            key={`${check.data?.git.name}${check.data?.git.email}`}
            name={check.data?.git.name ?? null}
            email={check.data?.git.email ?? null}
            checking={false}
            saved={() => void check.refetch()}
          />
        )}
        <GitHubRequirement />
      </ul>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className={BUTTON}
          disabled={checking}
          onClick={() => void check.refetch()}
        >
          Check again
        </button>
        {check.isError && <p className="text-danger">Couldn’t check: {check.error.message}</p>}
      </div>
    </div>
  )
}

function ThemeStep() {
  const choice = useThemeChoice()
  const mode = useSetting(APPEARANCE_MODE_SETTING)
  const themes = useThemes().data?.themes ?? []
  const chosen = themeFor(themes, choice.appearance, choice.ids[choice.appearance])
  const ordered = [
    ...themes.filter((theme) => theme.appearance === 'light'),
    ...themes.filter((theme) => theme.appearance === 'dark'),
  ]
  return (
    <div className="flex flex-col gap-3">
      <p>
        {mode.value === 'system'
          ? `Your Mac is in ${choice.appearance} mode, so ${chosen?.label ?? 'a'} theme is selected to match.`
          : 'Pick the theme you like.'}{' '}
        Choose another if you’d like; you can change it any time in Settings → Appearance.
      </p>
      <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Theme">
        {ordered.map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            chosen={chosen?.id === theme.id}
            onChoose={() => choice.choose(theme)}
          />
        ))}
      </div>
    </div>
  )
}

/** A plugin's picture from the registry, when the gallery has the plugin. */
function PluginImage({ name, version }: { name: string; version: string }) {
  const image = usePluginImage(name, version).data
  return (
    <div className="flex aspect-video items-center justify-center overflow-hidden rounded-md border border-border bg-fg/5">
      {image ? (
        <img src={image} alt="" className="size-full object-cover object-top" />
      ) : (
        <Puzzle className="size-8 text-fg-muted" aria-hidden />
      )}
    </div>
  )
}

/** One choice from Settings, with what it does. */
function Preference({
  title,
  text,
  checked,
  onChange,
}: {
  title: string
  text: string
  checked: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <li className="flex items-center gap-4 rounded-lg border border-border p-3">
      <div className="min-w-0 flex-1">
        <h3 className="font-medium">{title}</h3>
        <p className="mt-0.5 text-fg-muted">{text}</p>
      </div>
      <Switch label={title} checked={checked} onChange={onChange} />
    </li>
  )
}

function PreferencesStep() {
  const notify = useSetting(NOTIFICATIONS_SETTING).value
  const setNotify = useSetSetting(NOTIFICATIONS_SETTING)
  const approvals = useSetting(CLAUDE_TOOL_APPROVALS_SETTING).value
  const setApprovals = useSetSetting(CLAUDE_TOOL_APPROVALS_SETTING)
  const awake = useSetting(KEEP_AWAKE_SETTING).value
  const setAwake = useSetSetting(KEEP_AWAKE_SETTING)
  return (
    <div className="flex flex-col gap-3">
      <p>
        A few choices that are worth making now. Each one is in Settings if you change your mind.
      </p>
      <ul className="flex flex-col gap-2">
        <Preference
          title="Notify me when an agent needs me"
          text="Show a notification when a chat you aren’t looking at finishes or has a question."
          checked={notify}
          onChange={(on) => setNotify.mutate(on)}
        />
        <Preference
          title="Ask before tool calls"
          text="Your agent asks before it runs commands or edits files. Off, it works without asking."
          checked={approvals}
          onChange={(on) => setApprovals.mutate(on)}
        />
        <Preference
          title="Keep my Mac awake while agents work"
          text="A long task isn’t cut short by your Mac going to sleep."
          checked={awake}
          onChange={(on) => setAwake.mutate(on)}
        />
      </ul>
    </div>
  )
}

function PluginsStep() {
  const gallery = usePluginGallery().data
  const install = useInstall()
  const installed = useInstalledPlugins().data?.plugins ?? []
  const error = install.prepare.error
  return (
    <div className="flex flex-col gap-3">
      <p>
        Plugins connect other tools and add themes. These are made by the Batonstand project. They
        are optional, and more are in Plugins → Find Plugins… whenever you want them.
      </p>
      <ul aria-label="Plugins" className="grid grid-cols-3 gap-3">
        {OFFICIAL_PLUGINS.map((plugin) => {
          const done = installed.some((one) => one.name === plugin.name)
          const listing = gallery?.find((one) => one.name === plugin.name)
          const checking =
            install.prepare.isPending && install.prepare.variables?.name === plugin.name
          return (
            <li
              key={plugin.name}
              data-plugin={plugin.name}
              className="flex flex-col gap-2 rounded-lg border border-border bg-bg-elevated p-3"
            >
              {listing ? (
                <PluginImage name={listing.name} version={listing.version} />
              ) : (
                <div className="flex aspect-video items-center justify-center rounded-md border border-border bg-fg/5">
                  <Puzzle className="size-8 text-fg-muted" aria-hidden />
                </div>
              )}
              <h3 className="font-medium">{plugin.title}</h3>
              <p className="flex-1 text-fg-muted">{plugin.text}</p>
              <span>
                <button
                  type="button"
                  className={BUTTON}
                  disabled={done || install.prepare.isPending}
                  onClick={() => install.prepare.mutate({ name: plugin.name })}
                >
                  {done ? 'Installed' : checking ? 'Checking…' : 'Install'}
                </button>
              </span>
            </li>
          )
        })}
      </ul>
      {error && (
        <p role="alert" className="text-danger">
          {error.message}
        </p>
      )}
      <Confirming install={install} />
    </div>
  )
}

/** What the last step has chosen so far. */
interface FirstChoices {
  repoId: string | undefined
  setRepoId: (id: string) => void
  /** The message the new chat starts with; null for none. */
  prompt: string | null
  setPrompt: (prompt: string | null) => void
  /** Whether to run the suggested install in each new workspace. */
  setup: boolean
  setSetup: (setup: boolean) => void
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 text-fg-muted">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <span>{children}</span>
    </p>
  )
}

function FirstWorkspaceStep({
  addRepository,
  createWorkspace,
  choices,
}: {
  addRepository: ReturnType<typeof useAddRepository>
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  choices: FirstChoices
}) {
  const repos = useRepos().data ?? []
  const repo = repos.find((one) => one.id === choices.repoId)
  const suggestions = useFolderSuggestions(repos.length === 0)
  const health = useRepoHealth(repo?.id).data
  return (
    <div className="flex flex-col gap-4">
      {repo ? (
        <div className="flex flex-col gap-2">
          {repos.length > 1 ? (
            <label className="flex items-center gap-2">
              <span className="text-fg-muted">Repository</span>
              <select
                value={repo.id}
                onChange={(event) => choices.setRepoId(event.target.value)}
                className="rounded-md border border-border bg-bg-elevated px-2 py-1"
              >
                {repos.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>
              <strong>{repo.name}</strong> is added.
            </p>
          )}
          {health && (
            <div data-testid="repo-health" className="flex flex-col gap-1">
              {!health.hasCommits && (
                <Warning>
                  <strong>It has no commits yet.</strong> A workspace starts from a commit, so make
                  one first (<Code>git add -A && git commit -m "First commit"</Code>), then come
                  back.
                </Warning>
              )}
              {health.hasUncommittedChanges && (
                <Warning>
                  It has uncommitted changes. They stay in your own checkout; a workspace starts
                  from the last commit.
                </Warning>
              )}
              {!health.hasRemote && (
                <Warning>
                  It has no remote, so there’s nowhere to push. Workspaces still work; pull requests
                  need a remote.
                </Warning>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p>
            Choose the folder of a git repository. Batonstand leaves it alone; each workspace is a
            separate copy.
          </p>
          {suggestions.data && suggestions.data.length > 0 && (
            <>
              <p className="text-fg-muted">Found on this Mac:</p>
              <ul aria-label="Suggested repositories" className="flex flex-wrap gap-2">
                {suggestions.data.map((folder) => (
                  <li key={folder.path}>
                    <button
                      type="button"
                      title={folder.path}
                      className={BUTTON}
                      disabled={addRepository.isPending}
                      onClick={() => addRepository.mutate({ path: folder.path })}
                    >
                      {folder.name}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div>
            <button
              type="button"
              className={PRIMARY}
              disabled={addRepository.isPending}
              onClick={() => addRepository.mutate(undefined)}
            >
              Choose a folder…
            </button>
          </div>
        </div>
      )}
      {addRepository.error && !addRepository.needsInit && (
        <p role="alert" className="text-danger">
          Couldn’t add the repository: {addRepository.error.message}
        </p>
      )}
      {repo && health?.setupSuggestion && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={choices.setup}
            onChange={(event) => choices.setSetup(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            Run <Code>{health.setupSuggestion}</Code> in each new workspace. A fresh copy of the
            repository doesn’t have its installed dependencies. You can change this in the
            repository’s settings.
          </span>
        </label>
      )}
      {repo && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-medium">Start the chat with</legend>
          {[...FIRST_PROMPTS, null].map((prompt) => (
            <label key={prompt ?? 'none'} className="flex items-start gap-2">
              <input
                type="radio"
                name="first-prompt"
                checked={choices.prompt === prompt}
                onChange={() => choices.setPrompt(prompt)}
                className="mt-0.5"
              />
              <span className={prompt ? '' : 'text-fg-muted'}>
                {prompt ?? 'Nothing: I’ll write my own'}
              </span>
            </label>
          ))}
          <p className="text-xs text-fg-muted">
            It’s put in the message box for you to read and send; nothing is sent by itself.
          </p>
        </fieldset>
      )}
      {createWorkspace.error && (
        <p role="alert" className="text-danger">
          Couldn’t create the workspace: {createWorkspace.error.message}
        </p>
      )}
      {addRepository.needsInit && (
        <InitRepositoryDialog
          path={addRepository.needsInit}
          busy={addRepository.isPending}
          error={addRepository.error?.message}
          onConfirm={(path) => addRepository.init(path)}
          onCancel={addRepository.cancelInit}
        />
      )}
    </div>
  )
}

/**
 * The first-run introduction: what a workspace and a change are, what's needed, a theme, the official
 * plugins, and a first repository and workspace. It opens by itself once, while there's no
 * repository; Help → Welcome to Batonstand… opens it again.
 */
export function Introduction() {
  const { open, setOpen } = useIntroduction()
  const { done, markDone } = useIntroductionDone()
  const repos = useRepos()
  const [step, setStep] = useState(0)
  const addRepository = useAddRepository()
  const createWorkspace = useCreateWorkspace()
  const updateRepository = useUpdateRepository()
  const [picked, setPicked] = useState<string>()
  const [prompt, setPrompt] = useState<string | null>(FIRST_PROMPTS[0] ?? null)
  const [setup, setSetup] = useState(true)
  const ref = useRef<HTMLDialogElement>(null)
  // While the earlier steps are read, so the plugins' pictures are there when that step is.
  usePrefetchPluginImages(
    OFFICIAL_PLUGINS.map((plugin) => plugin.name),
    open,
  )

  // A fresh install: opens by itself, once. Someone who already has repositories has no need.
  useEffect(() => {
    if (done === false && repos.data && repos.data.length === 0) setOpen(true)
  }, [done, repos.data, setOpen])
  useEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
  }, [open])
  useEffect(() => {
    if (open) setStep(0)
  }, [open])

  const repoList = repos.data ?? []
  const repoId = picked ?? addRepository.data?.id ?? repoList[0]?.id
  const repo = repoList.find((one) => one.id === repoId)
  const health = useRepoHealth(repo?.id).data
  if (!open) return null
  const close = () => {
    markDone()
    setOpen(false)
    addRepository.reset()
    createWorkspace.reset()
  }
  const last = step === STEPS.length - 1
  const finish = async () => {
    if (!repo) return close()
    if (setup && health?.setupSuggestion) {
      await updateRepository.mutateAsync({ id: repo.id, setupScript: health.setupSuggestion })
    }
    createWorkspace.mutate(repo.id, {
      onSuccess: (workspace) => {
        if (prompt) useComposerState.getState().setDraft(`workspace:${workspace.id}`, prompt)
        useSelection.getState().select({ kind: 'workspace', id: workspace.id })
        close()
        useTour.getState().start()
        // The chat is still opening.
        setTimeout(() => dispatchCommand('focus-chat'), 400)
      },
    })
  }
  return (
    <dialog
      ref={ref}
      aria-label="Welcome to Batonstand"
      data-testid="introduction"
      onClose={close}
      className="m-auto h-[min(42rem,92vh)] w-[min(56rem,92vw)] open:flex open:flex-col overflow-hidden rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <div className="flex min-h-0 flex-1 flex-col text-sm">
        <div className="shrink-0 px-5 pt-5 pb-3">
          <p className="text-xs text-fg-muted">
            Step {step + 1} of {STEPS.length}
          </p>
          <h2 className="text-lg font-semibold">{STEPS[step]}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
          {step === 0 && <WelcomeStep />}
          {step === 1 && <ChangesStep />}
          {step === 2 && <RequirementsStep />}
          {step === 3 && <ThemeStep />}
          {step === 4 && <PreferencesStep />}
          {step === 5 && <PluginsStep />}
          {step === 6 && (
            <FirstWorkspaceStep
              addRepository={addRepository}
              createWorkspace={createWorkspace}
              choices={{ repoId, setRepoId: setPicked, prompt, setPrompt, setup, setSetup }}
            />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-3">
          <button type="button" className={BUTTON} onClick={close}>
            Skip
          </button>
          <span className="flex-1" />
          {step > 0 && (
            <button type="button" className={BUTTON} onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
          {last ? (
            <button
              type="button"
              className={PRIMARY}
              disabled={
                createWorkspace.isPending || (repo !== undefined && health?.hasCommits === false)
              }
              onClick={() => void finish()}
            >
              {repo ? 'Create workspace' : 'Finish'}
            </button>
          ) : (
            <button type="button" className={PRIMARY} onClick={() => setStep(step + 1)}>
              Next
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}
