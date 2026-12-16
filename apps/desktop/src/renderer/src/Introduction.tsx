import { APPEARANCE_MODE_SETTING, type Repo } from '@batonstand/protocol'
import { Check, LoaderCircle, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ThemeCard } from './AppearanceSettings.tsx'
import { useIntroduction, useIntroductionDone, useSystemCheck } from './intro-state.ts'
import { useAddRepository, useRepos } from './repositories.ts'
import { InitRepositoryDialog } from './Sidebar.tsx'
import { useSelection } from './selection.ts'
import { useSetSetting, useSetting } from './settings.ts'
import { themeFor, useThemeChoice, useThemes } from './themes.ts'
import { BUTTON, PRIMARY } from './ui.tsx'
import { useCreateWorkspace } from './workspaces.ts'

const STEPS = ['Welcome', 'What you need', 'Theme', 'Plugins', 'First workspace'] as const

/** The official plugins, which are installed from Settings → Plugins. */
const OFFICIAL_PLUGINS = [
  {
    name: 'GitHub Projects',
    text: 'Start workspaces from the issues on your GitHub project boards, and see them on a board.',
  },
  {
    name: 'Jira',
    text: 'Start workspaces from Jira issues, and see your Jira board next to your workspaces.',
  },
]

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

function WelcomeStep() {
  return (
    <div className="flex flex-col gap-3">
      <p>
        Batonstand lets you give Claude several tasks at once, without them getting in each other’s
        way.
      </p>
      <p>
        Each task is a <strong>workspace</strong>: its own copy of your repository (a git worktree)
        on its own branch, with its own chat. Claude changes files in that copy, so your own
        checkout stays as it is, and you can review what it did before anything is merged.
      </p>
      <p>
        You start by adding a repository, then make a workspace for each thing you want done. This
        takes about two minutes.
      </p>
    </div>
  )
}

function RequirementsStep() {
  const check = useSystemCheck(true)
  const checking = check.isFetching
  const claudeFound = check.data?.claude.path != null
  const gitFound = check.data?.git.version != null
  return (
    <div className="flex flex-col gap-3">
      <p>Batonstand uses programs already on your Mac. It checks for them here.</p>
      <ul className="flex flex-col gap-2">
        <Requirement
          title="Claude Code"
          state={checking ? 'checking' : claudeFound ? 'found' : 'missing'}
        >
          {claudeFound ? (
            <p>
              Found at <Code>{check.data?.claude.path ?? ''}</Code>. Make sure you’re signed in: run{' '}
              <Code>claude</Code> in Terminal and use <Code>/login</Code> if you aren’t, or add an
              API key in Settings.
            </p>
          ) : check.data?.claude.problem ? (
            <p>{check.data.claude.problem}</p>
          ) : (
            <>
              <p>Batonstand can’t find Claude Code, which does the work in each chat.</p>
              <p>
                Install it from <Code>https://claude.com/claude-code</Code>, run <Code>claude</Code>{' '}
                in Terminal and sign in, then check again.
              </p>
            </>
          )}
        </Requirement>
        <Requirement title="Git" state={checking ? 'checking' : gitFound ? 'found' : 'missing'}>
          {gitFound ? (
            <p>{check.data?.git.version}</p>
          ) : (
            <>
              <p>Batonstand needs git to make a workspace’s copy of your repository.</p>
              <p>
                Run <Code>xcode-select --install</Code> in Terminal, or{' '}
                <Code>brew install git</Code> if you use Homebrew, then check again.
              </p>
            </>
          )}
        </Requirement>
        <Requirement title="GitHub" state="optional">
          <p>
            Optional. Sign in from Settings → GitHub to see pull requests and CI next to your
            workspaces and to start workspaces from issues. Everything else works without it.
          </p>
        </Requirement>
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
  const setMode = useSetSetting(APPEARANCE_MODE_SETTING)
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
          ? `Batonstand follows your Mac, which is ${choice.appearance} now. Choose a theme to use it instead.`
          : `Batonstand is set to ${mode.value}.`}{' '}
        You can change this later in Settings → Appearance.
      </p>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
        {ordered.map((theme) => (
          <ThemeCard
            key={theme.id}
            theme={theme}
            chosen={chosen?.id === theme.id}
            onChoose={() => choice.choose(theme)}
          />
        ))}
      </div>
      {mode.value !== 'system' && (
        <div>
          <button type="button" className={BUTTON} onClick={() => setMode.mutate('system')}>
            Follow my Mac’s light or dark
          </button>
        </div>
      )}
    </div>
  )
}

function PluginsStep({ browse }: { browse: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p>
        Plugins add themes and connect other tools. These are made by the Batonstand project. They
        are optional and can be installed whenever you like.
      </p>
      <ul className="flex flex-col gap-2">
        {OFFICIAL_PLUGINS.map((plugin) => (
          <li key={plugin.name} className="rounded-lg border border-border p-3">
            <h3 className="font-medium">{plugin.name}</h3>
            <p className="mt-1 text-fg-muted">{plugin.text}</p>
          </li>
        ))}
      </ul>
      <div>
        <button type="button" className={BUTTON} onClick={browse}>
          Find plugins
        </button>
      </div>
      <p className="text-xs text-fg-muted">
        This closes the introduction. Plugins → Find Plugins… is in the menu bar, and Help → Welcome
        to Batonstand… brings this back.
      </p>
    </div>
  )
}

function FirstWorkspaceStep({
  repo,
  addRepository,
  createWorkspace,
  existing,
}: {
  repo: Repo | undefined
  addRepository: ReturnType<typeof useAddRepository>
  createWorkspace: ReturnType<typeof useCreateWorkspace>
  existing: boolean
}) {
  return (
    <div className="flex flex-col gap-3">
      {repo ? (
        <p>
          <strong>{repo.name}</strong> is added. Make a workspace in it, and ask Claude for
          something in its chat.
        </p>
      ) : existing ? (
        <p>You already have a repository. Choose Finish, or add another one.</p>
      ) : (
        <p>
          Choose the folder of a git repository. Batonstand leaves it alone; each workspace is a
          separate copy.
        </p>
      )}
      {!repo && (
        <div>
          <button
            type="button"
            className={PRIMARY}
            disabled={addRepository.isPending}
            onClick={() => addRepository.mutate()}
          >
            Add a repository
          </button>
        </div>
      )}
      {addRepository.error && !addRepository.needsInit && (
        <p role="alert" className="text-danger">
          Couldn’t add the repository: {addRepository.error.message}
        </p>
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
 * The first-run introduction: what a workspace is, what's needed, a theme, the official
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
  const ref = useRef<HTMLDialogElement>(null)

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

  if (!open) return null
  const repo = addRepository.data ?? undefined
  const close = () => {
    markDone()
    setOpen(false)
    addRepository.reset()
    createWorkspace.reset()
  }
  const last = step === STEPS.length - 1
  const finish = () => {
    if (repo) {
      createWorkspace.mutate(repo.id, {
        onSuccess: (workspace) => {
          useSelection.getState().select({ kind: 'workspace', id: workspace.id })
          close()
        },
      })
    } else close()
  }
  const browsePlugins = () => {
    close()
    useSelection.getState().select({ kind: 'settings', id: 'plugins-find' })
  }
  return (
    <dialog
      ref={ref}
      aria-label="Welcome to Batonstand"
      data-testid="introduction"
      onClose={close}
      className="m-auto max-h-[90vh] w-[min(36rem,90vw)] overflow-hidden rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <div className="flex max-h-[90vh] flex-col text-sm">
        <div className="shrink-0 px-5 pt-5 pb-3">
          <p className="text-xs text-fg-muted">
            Step {step + 1} of {STEPS.length}
          </p>
          <h2 className="text-lg font-semibold">{STEPS[step]}</h2>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-4">
          {step === 0 && <WelcomeStep />}
          {step === 1 && <RequirementsStep />}
          {step === 2 && <ThemeStep />}
          {step === 3 && <PluginsStep browse={browsePlugins} />}
          {step === 4 && (
            <FirstWorkspaceStep
              repo={repo}
              addRepository={addRepository}
              createWorkspace={createWorkspace}
              existing={(repos.data?.length ?? 0) > 0}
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
              disabled={createWorkspace.isPending}
              onClick={finish}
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
