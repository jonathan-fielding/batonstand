import {
  ENVIRONMENT_SETTING,
  MAX_ACTIONS,
  MAX_PREVIEW_URLS,
  PreviewUrl,
  REPO_PROMPT_KEYS,
  type Repo,
  type RepoPromptKey,
  type RunAction,
  type RunMode,
  repoEnvironmentSetting,
} from '@batonstand/protocol'
import { Plus, X } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { EnvironmentEditor } from './EnvironmentEditor.tsx'
import { useMcpServers } from './mcp.ts'
import { ProjectMembers } from './ProjectViews.tsx'
import { useInstalledPlugins } from './plugins.ts'
import { projectMembers } from './projects.ts'
import { removeLabel, useRemoveRequest } from './RemoveRepository.tsx'
import { usePromptPreview, useUpdateRepository } from './repositories.ts'
import { useShortcuts } from './shortcuts.ts'
import { BUTTON, PAGE_TITLE, PRIMARY, Switch } from './ui.tsx'

const VARIABLES = [
  'BATONSTAND_WORKSPACE_NAME',
  'BATONSTAND_WORKSPACE_PATH',
  'BATONSTAND_ROOT_PATH',
  'BATONSTAND_DEFAULT_BRANCH',
  'BATONSTAND_PORT',
]

const RUN_MODES: { value: RunMode; label: string; hint: string }[] = [
  { value: 'concurrent', label: 'Side by side', hint: 'Each workspace runs on its own.' },
  {
    value: 'nonconcurrent',
    label: 'One workspace at a time',
    hint: 'Running it in one workspace stops it in the others.',
  },
]

const fieldClass = 'rounded-md border border-border bg-bg-elevated p-2 text-xs select-text'

/** What the form edits. */
interface Draft {
  setupScript: string
  archiveScript: string
  runScript: string
  runMode: RunMode
  spotlightTesting: boolean
  excludedMcpServers: string[]
  excludedExtensions: string[]
  actions: RunAction[]
  /** One a line. */
  previewUrls: string
  deleteBranchOnArchive: boolean | null
  archiveOnMerge: boolean | null
  /** The repository's own instructions, by action; empty follows Settings. */
  prompts: Record<RepoPromptKey, string>
}

const draftOf = (repo: Repo): Draft => ({
  setupScript: repo.setupScript ?? '',
  archiveScript: repo.archiveScript ?? '',
  runScript: repo.runScript ?? '',
  runMode: repo.runMode,
  spotlightTesting: repo.spotlightTesting,
  excludedMcpServers: repo.excludedMcpServers,
  excludedExtensions: repo.excludedExtensions,
  actions: repo.actions,
  previewUrls: repo.previewUrls.join('\n'),
  deleteBranchOnArchive: repo.deleteBranchOnArchive,
  archiveOnMerge: repo.archiveOnMerge,
  prompts: Object.fromEntries(
    REPO_PROMPT_KEYS.map((key) => [key, repo.prompts[key] ?? '']),
  ) as Record<RepoPromptKey, string>,
})

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

/** The select's values for `deleteBranchOnArchive`. */
const BRANCH_CHOICES = [
  { value: 'default', label: 'As set in Settings → Git', setting: null },
  { value: 'delete', label: 'Delete the branch', setting: true },
  { value: 'keep', label: 'Keep the branch', setting: false },
] as const

/** The select's values for `archiveOnMerge`. */
const MERGE_CHOICES = [
  { value: 'default', label: 'As set in Settings → Git', setting: null },
  { value: 'archive', label: 'Archive the workspace', setting: true },
  { value: 'keep', label: 'Keep the workspace', setting: false },
] as const

function ScriptField({
  label,
  hint,
  rows,
  ...input
}: {
  label: string
  hint: ReactNode
  rows: number
  value: string
  placeholder: string
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <p className="text-xs text-fg-muted">{hint}</p>
      <textarea
        id={id}
        value={input.value}
        onChange={(event) => input.onChange(event.target.value)}
        spellCheck={false}
        rows={rows}
        placeholder={input.placeholder}
        className={`${fieldClass} font-mono`}
      />
    </div>
  )
}

/** What each action's instructions are for, and what the field follows when empty. */
const PROMPT_FIELDS: { key: RepoPromptKey; label: string; hint: string }[] = [
  {
    key: 'general',
    label: 'General instructions',
    hint: 'Added to the first message of every chat here. Empty: General preferences in Settings.',
  },
  {
    key: 'createPullRequest',
    label: 'Create pull request',
    hint: 'Added to the request when you click Create PR, such as how to word descriptions.',
  },
  {
    key: 'fixChecks',
    label: 'Fix errors',
    hint: 'Added to the request to fix failing checks, such as how to run the tests.',
  },
  {
    key: 'resolveConflicts',
    label: 'Resolve conflicts',
    hint: 'Added to the request to resolve conflicts, such as merge or rebase.',
  },
  {
    key: 'branchRename',
    label: 'Branch rename',
    hint: 'Added to the request for a branch name. Empty: Branch rename preferences in Settings.',
  },
  {
    key: 'review',
    label: 'Code review',
    hint: 'Added to every review request. Empty: Code review preferences in Settings.',
  },
]

function PromptField({
  repoId,
  field,
  value,
  onChange,
}: {
  repoId: string
  field: (typeof PROMPT_FIELDS)[number]
  value: string
  onChange: (value: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const preview = usePromptPreview(repoId, field.key, value, open)
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {field.label}
      </label>
      <p className="text-xs text-fg-muted">{field.hint}</p>
      <textarea
        id={id}
        aria-label={`${field.label} instructions`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={3}
        className={fieldClass}
      />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="self-start text-xs text-fg-muted underline"
      >
        {open ? 'Hide' : 'Preview'} what’s sent
      </button>
      {open && (
        <pre className={`${fieldClass} max-h-64 overflow-auto font-mono whitespace-pre-wrap`}>
          {preview.data ?? '…'}
        </pre>
      )}
    </div>
  )
}

/** The repository's own instructions for each action, added to the app’s wording. */
function PromptsEditor({
  repoId,
  prompts,
  onChange,
}: {
  repoId: string
  prompts: Record<RepoPromptKey, string>
  onChange: (prompts: Record<RepoPromptKey, string>) => void
}) {
  return (
    <section aria-label="Instructions" className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">Instructions</h2>
      <p className="text-xs text-fg-muted">
        Your own words for each action, added to the app’s. Empty ones follow Settings, where there
        is one.
      </p>
      {PROMPT_FIELDS.map((field) => (
        <PromptField
          key={field.key}
          repoId={repoId}
          field={field}
          value={prompts[field.key]}
          onChange={(value) => onChange({ ...prompts, [field.key]: value })}
        />
      ))}
    </section>
  )
}

/** A repository's details, scripts and actions. */
export function RepositoryView({ repo, repos }: { repo: Repo; repos: Repo[] }) {
  const project = repo.kind === 'project'
  const shortcut = useShortcuts()
  const [draft, setDraft] = useState(() => draftOf(repo))
  const update = useUpdateRepository()
  const mcpServers = useMcpServers().data
  const extensions = useInstalledPlugins().data?.plugins.filter((p) => p.kind === 'extension') ?? []
  const members = project ? projectMembers(repo, repos) : []
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(repo))
  const complete = draft.actions.every((a) => a.name.trim() && a.command.trim())
  const urls = lines(draft.previewUrls)
  const wrongUrl = urls.find((url) => !PreviewUrl.safeParse(url).success)
  const tooMany = urls.length > MAX_PREVIEW_URLS
  const edit = (change: Partial<Draft>) => setDraft((draft) => ({ ...draft, ...change }))
  const editAction = (id: string, change: Partial<RunAction>) =>
    edit({ actions: draft.actions.map((a) => (a.id === id ? { ...a, ...change } : a)) })

  return (
    <section
      aria-label={`${project ? 'Project' : 'Repository'} ${repo.name}`}
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6"
    >
      <header>
        <h1 className={PAGE_TITLE}>{repo.name}</h1>
        {project ? (
          <p className="truncate text-sm text-fg-muted">
            Project ·{' '}
            {projectMembers(repo, repos)
              .map((member) => member.name)
              .join(', ')}
          </p>
        ) : (
          <>
            <p className="truncate text-sm text-fg-muted select-text" title={repo.rootPath}>
              {repo.rootPath}
            </p>
            <p className="truncate text-sm text-fg-muted select-text">
              {repo.remoteUrl ?? 'No remote'} · default branch {repo.defaultBranch}
            </p>
          </>
        )}
      </header>
      {project && <ProjectMembers key={repo.id} project={repo} repos={repos} />}
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault()
          // As it'll be saved, so that the form then has nothing left to save.
          const blank = (script: string) => (script.trim() ? script : '')
          const saved: Draft = {
            setupScript: blank(draft.setupScript),
            archiveScript: blank(draft.archiveScript),
            runScript: blank(draft.runScript),
            runMode: draft.runMode,
            spotlightTesting: draft.spotlightTesting,
            excludedMcpServers: draft.excludedMcpServers,
            excludedExtensions: draft.excludedExtensions,
            actions: draft.actions.map((a) => ({ ...a, name: a.name.trim() })),
            previewUrls: lines(draft.previewUrls).join('\n'),
            deleteBranchOnArchive: draft.deleteBranchOnArchive,
            archiveOnMerge: draft.archiveOnMerge,
            prompts: draft.prompts,
          }
          setDraft(saved)
          update.mutate({ id: repo.id, ...saved, previewUrls: lines(saved.previewUrls) })
        }}
      >
        <p className="text-xs text-fg-muted">
          Scripts run with zsh from a workspace’s folder. They can use{' '}
          {VARIABLES.filter((name) => !project || name !== 'BATONSTAND_ROOT_PATH').join(', ')}.
        </p>
        <ScriptField
          label="Setup script"
          hint={
            project
              ? 'Runs in each new workspace’s folder, after each repository’s own setup script.'
              : 'Runs in each new workspace.'
          }
          rows={6}
          value={draft.setupScript}
          placeholder={
            project ? 'docker compose up -d' : 'npm install\ncp "$BATONSTAND_ROOT_PATH/.env" .'
          }
          onChange={(setupScript) => edit({ setupScript })}
        />
        <ScriptField
          label="Run script"
          hint={
            draft.spotlightTesting
              ? 'Not offered while spotlight testing is on: Spotlight takes its place.'
              : `Started and stopped with Run (${shortcut('toggle-run')}), for example your dev server.`
          }
          rows={3}
          value={draft.runScript}
          placeholder={'npm run dev -- --port "$BATONSTAND_PORT"'}
          onChange={(runScript) => edit({ runScript })}
        />
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1 font-medium">Run mode</legend>
          {RUN_MODES.map((mode) => (
            <label key={mode.value} className="flex items-baseline gap-2">
              <input
                type="radio"
                name="run-mode"
                checked={draft.runMode === mode.value}
                onChange={() => edit({ runMode: mode.value })}
              />
              <span>{mode.label}</span>
              <span className="text-xs text-fg-muted">{mode.hint}</span>
            </label>
          ))}
        </fieldset>
        <div className={`flex items-start justify-between gap-4 ${project ? 'hidden' : ''}`}>
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">Use spotlight testing</p>
            <p className="text-xs text-fg-muted">
              For apps that only run from this folder. Spotlight takes the run script’s place in the
              Run tab: while it’s on, this folder follows one workspace’s files. No branch is moved,
              ignored files such as .env are left alone, and what the folder held is put back when
              you stop.
            </p>
          </div>
          <Switch
            label="Use spotlight testing"
            checked={draft.spotlightTesting}
            onChange={(spotlightTesting) => edit({ spotlightTesting })}
          />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Actions</legend>
          <p className="text-xs text-fg-muted">
            Other commands to run from the Run tab, such as tests or a build.
          </p>
          {draft.actions.map((action, index) => (
            <div key={action.id} className="flex items-start gap-2">
              <input
                aria-label={`Name of action ${index + 1}`}
                value={action.name}
                maxLength={60}
                placeholder="Test"
                onChange={(event) => editAction(action.id, { name: event.target.value })}
                className={`${fieldClass} w-36`}
              />
              <textarea
                aria-label={`Command of action ${index + 1}`}
                value={action.command}
                spellCheck={false}
                rows={1}
                placeholder="npm test"
                onChange={(event) => editAction(action.id, { command: event.target.value })}
                className={`${fieldClass} flex-1 font-mono`}
              />
              <button
                type="button"
                aria-label={`Remove action ${index + 1}`}
                onClick={() => edit({ actions: draft.actions.filter((a) => a.id !== action.id) })}
                className="mt-1.5 rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          ))}
          <button
            type="button"
            disabled={draft.actions.length >= MAX_ACTIONS}
            onClick={() =>
              edit({
                actions: [...draft.actions, { id: crypto.randomUUID(), name: '', command: '' }],
              })
            }
            className="flex items-center gap-1 self-start rounded-md border border-border px-2 py-1 text-xs disabled:opacity-50"
          >
            <Plus className="size-3" aria-hidden />
            Add action
          </button>
        </fieldset>
        {!!mcpServers?.length && (
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-1 font-medium">MCP servers</legend>
            <p className="text-xs text-fg-muted">
              Which of your servers this repository’s chats get, from those started afterwards.
            </p>
            {mcpServers.map((server) => (
              <div key={server.id} className="flex items-center justify-between gap-4">
                <span>
                  {server.name}
                  {!server.enabled && (
                    <span className="text-xs text-fg-muted"> · off in Settings</span>
                  )}
                </span>
                <Switch
                  label={`Use ${server.name} in this repository`}
                  disabled={!server.enabled}
                  checked={server.enabled && !draft.excludedMcpServers.includes(server.id)}
                  onChange={(on) =>
                    edit({
                      excludedMcpServers: on
                        ? draft.excludedMcpServers.filter((id) => id !== server.id)
                        : [...draft.excludedMcpServers, server.id],
                    })
                  }
                />
              </div>
            ))}
          </fieldset>
        )}
        {extensions.length > 0 && (
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-1 font-medium">Extensions</legend>
            <p className="text-xs text-fg-muted">
              Which of your extensions work here. One that’s off can’t see or change this{' '}
              {project ? 'project' : 'repository'} or its workspaces through Batonstand, and its
              mentions and agent tools aren’t offered in their chats.
            </p>
            {extensions.map(({ name, enabled }) => {
              /** A project's workspaces hold its repositories' files, so theirs counts too. */
              const offThere = members.find((one) => one.excludedExtensions.includes(name))
              return (
                <div key={name} className="flex items-center justify-between gap-4">
                  <span className="break-all">
                    {name}
                    {!enabled && <span className="text-xs text-fg-muted"> · off in Settings</span>}
                    {offThere && (
                      <span className="text-xs text-fg-muted"> · off in {offThere.name}</span>
                    )}
                  </span>
                  <Switch
                    label={`Use ${name} in this ${project ? 'project' : 'repository'}`}
                    disabled={!enabled || !!offThere}
                    checked={enabled && !offThere && !draft.excludedExtensions.includes(name)}
                    onChange={(on) =>
                      edit({
                        excludedExtensions: on
                          ? draft.excludedExtensions.filter((one) => one !== name)
                          : [...draft.excludedExtensions, name],
                      })
                    }
                  />
                </div>
              )
            })}
          </fieldset>
        )}
        <ScriptField
          label="Preview URLs"
          hint="One a line. Open preview goes to the first. The preview always shows pages on this Mac; other sites, such as a staging site or a sign-in page, only if listed here. $BATONSTAND_PORT is the workspace’s port."
          rows={3}
          value={draft.previewUrls}
          placeholder={'http://localhost:$BATONSTAND_PORT\nhttps://login.example.com'}
          onChange={(previewUrls) => edit({ previewUrls })}
        />
        {(wrongUrl || tooMany) && (
          <p role="alert" className="-mt-3 text-xs text-danger">
            {tooMany
              ? `At most ${MAX_PREVIEW_URLS} preview URLs.`
              : `“${wrongUrl}” isn’t a web address.`}
          </p>
        )}
        <ScriptField
          label="Archive script"
          hint={
            project
              ? 'Runs in a workspace’s folder before it’s archived, after each repository’s own.'
              : 'Runs in a workspace before it’s archived.'
          }
          rows={3}
          value={draft.archiveScript}
          placeholder="docker compose down"
          onChange={(archiveScript) => edit({ archiveScript })}
        />
        <section aria-label="Environment variables" className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Environment variables</h2>
          <p className="text-xs text-fg-muted">
            Passed to {project ? 'this project’s' : 'this repository’s'} chats, terminals and
            scripts, on top of the ones in Settings → Environment. A change applies at once and
            reaches what starts afterwards.
          </p>
          <EnvironmentEditor
            settingKey={repoEnvironmentSetting(repo.id)}
            inheritedKey={ENVIRONMENT_SETTING}
          />
        </section>
        <label className={`flex items-center gap-2 text-sm ${project ? 'hidden' : ''}`}>
          <span className="font-medium">When a workspace is archived</span>
          <select
            aria-label="When a workspace is archived"
            value={BRANCH_CHOICES.find((c) => c.setting === draft.deleteBranchOnArchive)?.value}
            onChange={(event) =>
              edit({
                deleteBranchOnArchive:
                  BRANCH_CHOICES.find((c) => c.value === event.target.value)?.setting ?? null,
              })
            }
            className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
          >
            {BRANCH_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <span className="font-medium">When its pull request is merged</span>
          <select
            aria-label="When its pull request is merged"
            value={MERGE_CHOICES.find((c) => c.setting === draft.archiveOnMerge)?.value}
            onChange={(event) =>
              edit({
                archiveOnMerge:
                  MERGE_CHOICES.find((c) => c.value === event.target.value)?.setting ?? null,
              })
            }
            className="rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm"
          >
            {MERGE_CHOICES.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <PromptsEditor
          repoId={repo.id}
          prompts={draft.prompts}
          onChange={(prompts) => edit({ prompts })}
        />
        {/* Always in reach, however far down the change was. */}
        <div className="sticky bottom-0 flex items-center gap-3 border-t border-border bg-bg py-3">
          <button
            type="submit"
            disabled={!changed || !complete || !!wrongUrl || tooMany || update.isPending}
            className={PRIMARY}
          >
            Save
          </button>
          {!complete && (
            <span className="text-xs text-fg-muted">Each action needs a name and a command.</span>
          )}
          {update.isSuccess && !changed && <span className="text-xs text-fg-muted">Saved</span>}
          {update.error && (
            <span role="alert" className="text-xs text-danger">
              {update.error.message}
            </span>
          )}
        </div>
      </form>
      <section
        aria-label={removeLabel(repo)}
        className="flex items-start justify-between gap-4 pb-6"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">{removeLabel(repo)}</h2>
          <p className="text-xs text-fg-muted">
            Takes it and its workspaces out of Batonstand.{' '}
            {project ? 'Its repositories stay.' : 'Its folder and branches are kept.'}
          </p>
        </div>
        <button
          type="button"
          className={`${BUTTON} shrink-0 text-danger`}
          onClick={() => useRemoveRequest.getState().ask(repo.id)}
        >
          Remove…
        </button>
      </section>
    </section>
  )
}
