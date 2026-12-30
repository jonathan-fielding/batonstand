import {
  type AgentType,
  type FileAttachment,
  leadingCommand,
  mentionedRepositories,
  type ProtocolError,
  type Repo,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import { Composer, type ModelChoice } from '@batonstand/ui/composer'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { FileChip } from './AttachmentChips.tsx'
import { useMentionTemplates } from './artifacts.ts'
import { useAttach, useAttachRequest } from './attachments.ts'
import { CreateFromPicker, type PickedSource } from './CreateFromPicker.tsx'
import { composerKey } from './chats.ts'
import { useComposerState } from './composer-state.ts'
import { useMentionSearch } from './extensions.ts'
import { useNewChangeDialog } from './NewChangeDialog.tsx'
import { useSelection } from './selection.ts'
import { useCopilotModels, useDefaultModel, useNewChatAgent, useNewChatChoice } from './settings.ts'
import { openMcpSettings, useSlashCommands } from './slash-commands.ts'

/** The composer draft and model choice of the New workspace dialog. */
const DRAFT_KEY = 'new-workspace'
const NO_FILES: FileAttachment[] = []
/** What's sent when files go on their own. */
const LOOK_AT_FILES = 'Please look at the attached files.'
/** What's sent with an issue when nothing else is written. */
const LOOK_AT_ISSUE = 'Please look at the attached issue.'

/** Whether the dialog is open (⌘N, File → New Workspace…). */
export const useNewWorkspaceDialog = create<{
  open: boolean
  /** It opened to pick what to start from (⇧⌘N). */
  picking: boolean
  /** The repository it was asked to open for, instead of the last one used. */
  repoId?: string
  setOpen: (open: boolean) => void
  openFrom: () => void
  openIn: (repoId: string | undefined) => void
}>()((set) => ({
  open: false,
  picking: false,
  setOpen: (open) => set({ open, picking: false, repoId: undefined }),
  openFrom: () => set({ open: true, picking: true, repoId: undefined }),
  openIn: (repoId) => set({ open: true, picking: false, repoId }),
}))

/** The last repository used, and the target branch per repository. */
const useDialogMemory = create<{
  repoId: string | null
  branches: Record<string, string>
  remember: (repoId: string, branch: string) => void
}>()(
  persist(
    (set) => ({
      repoId: null,
      branches: {},
      remember: (repoId, branch) =>
        set((state) => ({ repoId, branches: { ...state.branches, [repoId]: branch } })),
    }),
    { name: 'batonstand.new-workspace', version: 1 },
  ),
)

const SELECT =
  'max-w-56 truncate rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm disabled:opacity-50'

function DialogBody({ repos, container }: { repos: Repo[]; container: HTMLElement | null }) {
  const mentionTemplates = useMentionTemplates()
  const memory = useDialogMemory()
  const queryClient = useQueryClient()
  const select = useSelection((state) => state.select)
  const setOpen = useNewWorkspaceDialog((state) => state.setOpen)
  const [repoId, setRepoId] = useState(() => {
    const asked = useNewWorkspaceDialog.getState().repoId ?? memory.repoId
    return repos.find((r) => r.id === asked)?.id ?? repos[0]?.id ?? null
  })
  const searchMentions = useMentionSearch(repoId ?? undefined)
  const branches = useQuery({
    queryKey: ['repo-branches', repoId],
    enabled: repoId !== null,
    queryFn: async () => unwrap(await window.api.invoke('repos.branches', { id: repoId ?? '' })),
  })
  const [branch, setBranch] = useState<string | null>(null)
  const [picking, setPicking] = useState(() => useNewWorkspaceDialog.getState().picking)
  const [from, setFrom] = useState<PickedSource>()
  // The branch: the user's pick, else the one last used here, else the repository's default.
  const remembered = repoId ? memory.branches[repoId] : undefined
  const available = branches.data?.branches ?? []
  const targetBranch =
    from?.targetBranch ??
    branch ??
    (remembered && available.includes(remembered) ? remembered : branches.data?.defaultBranch)

  const defaultModel = useDefaultModel()
  const slashCommands = useSlashCommands()
  const [pickedAgent, setPickedAgent] = useState<AgentType>()
  const settingAgent = useNewChatAgent()
  const agent = pickedAgent ?? settingAgent
  const forNew = useNewChatChoice(agent)
  const copilotModels = useCopilotModels(true).models
  const picked = useComposerState((state) => state.choices[DRAFT_KEY])
  const choice: ModelChoice = picked ?? forNew
  const { setDraft, setChoice, clearChoice, removeFiles } = useComposerState.getState()
  const files = useComposerState((state) => state.files[DRAFT_KEY]) ?? NO_FILES
  const attach = useAttach(null, DRAFT_KEY)
  // Other repositories the change reads for context: those `@` mentioned in the message, and
  // those ticked under Context, less any whose chip was removed.
  const draft = useComposerState((state) => state.drafts[DRAFT_KEY]) ?? ''
  const [ticked, setTicked] = useState<string[]>([])
  const [dismissed, setDismissed] = useState<string[]>([])
  const [contextOpen, setContextOpen] = useState(false)
  const others = repos.filter((r) => r.id !== repoId)
  const reading = [...new Set([...mentionedRepositories(draft), ...ticked])].filter(
    (id) => !dismissed.includes(id) && others.some((r) => r.id === id),
  )
  const readsRepo = (id: string, on: boolean) => {
    setTicked((now) => [...now.filter((other) => other !== id), ...(on ? [id] : [])])
    setDismissed((now) => [...now.filter((other) => other !== id), ...(on ? [] : [id])])
  }
  // ⌘U, from the menu.
  const attachRequested = useAttachRequest((state) => state.requested)
  const pickFiles = useRef(attach.pick)
  pickFiles.current = attach.pick
  useEffect(() => {
    if (!attachRequested) return
    useAttachRequest.getState().taken()
    void pickFiles.current()
  }, [attachRequested])
  const create = useMutation<
    { workspace: Workspace; sessionId?: string },
    ProtocolError,
    { repoId: string; targetBranch?: string; message: string; reading: string[] }
  >({
    mutationFn: async ({ repoId, targetBranch, message, reading }) => {
      const issue = from?.source.kind === 'issue'
      // Created from something, a workspace can start without a message.
      const sending = message || files.length > 0 || issue || !from
      return unwrap(
        await window.api.invoke('workspaces.create', {
          repoId,
          targetBranch,
          agent,
          ...(reading.length > 0 && {
            references: reading.map((id) => ({ repoId: id })),
          }),
          ...(from && { from: from.source }),
          ...(sending && {
            initialMessage: {
              message: message || (issue ? LOOK_AT_ISSUE : LOOK_AT_FILES),
              ...choice,
              ...(files.length > 0 && { files: files.map((file) => file.path) }),
            },
          }),
        }),
      )
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
  })

  // Sending before the branch list loads is fine: it starts from the repository's default.
  const reason = repoId ? undefined : 'Add a repository first'
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a place to drop files; ⌘U does the same
    <div
      className="flex flex-col gap-3 p-4"
      onKeyDown={(event) => {
        // ⌘I: the create-from picker.
        const create = event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'i'
        if (create && repoId) {
          event.preventDefault()
          setPicking((open) => !open)
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event) => {
        const dropped = [...event.dataTransfer.files]
        if (dropped.length === 0) return
        event.preventDefault()
        void attach.addFiles(dropped)
      }}
    >
      <div className="flex items-center gap-2">
        <select
          aria-label="Repository"
          value={repoId ?? ''}
          disabled={repos.length === 0}
          onChange={(event) => {
            setRepoId(event.target.value)
            setBranch(null)
            setFrom(undefined)
          }}
          className={SELECT}
        >
          {repos.length === 0 && <option value="">No repositories yet</option>}
          {repos.map((repo) => (
            <option key={repo.id} value={repo.id}>
              {repo.name}
            </option>
          ))}
        </select>
        {
          <>
            <span className="text-xs text-fg-muted">from</span>
            <select
              aria-label="Target branch"
              value={targetBranch ?? ''}
              disabled={!branches.data || from?.targetBranch !== undefined}
              title={from?.targetBranch ? 'The pull request’s base' : undefined}
              onChange={(event) => setBranch(event.target.value)}
              className={SELECT}
            >
              {available.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {targetBranch && !available.includes(targetBranch) && (
                <option value={targetBranch}>{targetBranch}</option>
              )}
            </select>
            <button
              type="button"
              aria-expanded={picking}
              disabled={!repoId}
              title="Start from a pull request, a branch or an issue (⌘I)"
              onClick={() => setPicking(!picking)}
              className="ml-auto rounded-md border border-border px-2 py-1 text-sm text-fg-muted hover:bg-fg/5 aria-expanded:text-fg"
            >
              Create from
            </button>
            {others.length > 0 && (
              <button
                type="button"
                aria-expanded={contextOpen}
                title="Repositories every agent in the change can read, and none can change (or type @ and a name)"
                onClick={() => setContextOpen(!contextOpen)}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-sm text-fg-muted hover:bg-fg/5 aria-expanded:text-fg"
              >
                <Search className="size-3" aria-hidden /> Context
                {reading.length > 0 && <span className="text-xs">({reading.length})</span>}
              </button>
            )}
            {repos.length > 1 && (
              <button
                type="button"
                title="Start one goal in several repositories"
                onClick={() => {
                  setOpen(false)
                  useNewChangeDialog.getState().show(repoId ? [repoId] : [])
                }}
                className="rounded-md border border-border px-2 py-1 text-sm text-fg-muted hover:bg-fg/5"
              >
                Several repositories…
              </button>
            )}
          </>
        }
      </div>
      {from && (
        <p data-testid="create-from" className="flex items-center gap-2 text-sm">
          <span className="truncate">From {from.label}</span>
          <button
            type="button"
            aria-label="Don’t create from it"
            onClick={() => setFrom(undefined)}
            className="rounded px-1 text-fg-muted hover:bg-fg/5 hover:text-fg"
          >
            ×
          </button>
        </p>
      )}
      {picking && repoId && (
        <CreateFromPicker
          repoId={repoId}
          branches={available}
          onPick={(picked) => {
            setFrom(picked)
            setPicking(false)
          }}
        />
      )}
      {contextOpen && others.length > 0 && (
        <fieldset className="flex flex-col gap-1 rounded-md border border-border p-2 text-sm">
          <legend className="px-1 text-fg-muted">Read for context</legend>
          {others.map((repo) => (
            <label key={repo.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={reading.includes(repo.id)}
                onChange={(event) => readsRepo(repo.id, event.target.checked)}
              />
              {repo.name}
            </label>
          ))}
          <p className="text-xs text-fg-muted">
            Batonstand keeps a separate copy of each, so your own checkout isn’t touched. Agents can
            read the files there but can’t edit them.
          </p>
        </fieldset>
      )}
      <Composer
        initialDraft={useComposerState.getState().drafts[DRAFT_KEY] ?? ''}
        onDraftChange={(text) => setDraft(DRAFT_KEY, text)}
        placeholder="What do you want to work on?"
        disabledReason={reason ?? (attach.pending > 0 ? 'Still attaching files' : undefined)}
        running={false}
        onStop={() => {}}
        choice={choice}
        onChoiceChange={(next) => setChoice(DRAFT_KEY, next)}
        defaultModel={agent === 'claude' ? defaultModel : undefined}
        agent={agent}
        copilotModels={copilotModels}
        onAgentChange={(next, chosen) => {
          setPickedAgent(next)
          setChoice(DRAFT_KEY, chosen)
        }}
        submitLabel="Create workspace"
        tall
        autoFocus
        menuContainer={container}
        listCommands={repoId ? slashCommands({ repoId }) : undefined}
        templates={mentionTemplates}
        repositories={others.map((r) => ({ id: r.id, name: r.name }))}
        searchMentions={searchMentions}
        onAttach={() => void attach.pick()}
        onFiles={(pasted) => void attach.addFiles(pasted)}
        onLongText={(text) => void attach.addText(text)}
        allowEmpty={files.length > 0 || from !== undefined}
        attachments={
          (files.length > 0 || attach.pending > 0 || reading.length > 0) && (
            <ul aria-label="To be sent" className="flex flex-wrap gap-1 px-3 pt-2">
              {reading.length > 0 && (
                <li className="flex items-center py-0.5 text-xs text-fg-muted">
                  Reading for context:
                </li>
              )}
              {reading.map((id) => (
                <li
                  key={id}
                  data-reading={others.find((r) => r.id === id)?.name}
                  className="flex items-center gap-1 rounded-full border border-border bg-bg px-2 py-0.5 text-xs"
                >
                  <Search className="size-3 text-fg-muted" aria-hidden />
                  {others.find((r) => r.id === id)?.name}
                  <button
                    type="button"
                    aria-label={`Don’t read ${others.find((r) => r.id === id)?.name}`}
                    onClick={() => readsRepo(id, false)}
                    className="rounded px-0.5 text-fg-muted hover:bg-fg/5 hover:text-fg"
                  >
                    ×
                  </button>
                </li>
              ))}
              {files.map((file) => (
                <FileChip
                  key={file.path}
                  workspaceId={null}
                  file={file}
                  onRemove={() => attach.remove(file)}
                />
              ))}
              {attach.pending > 0 && <li className="py-0.5 text-xs text-fg-muted">Attaching…</li>}
            </ul>
          )
        }
        onSubmit={async (message) => {
          if (leadingCommand(message) === 'mcp') {
            setDraft(DRAFT_KEY, '')
            useNewWorkspaceDialog.getState().setOpen(false)
            openMcpSettings()
            return true
          }
          if (!repoId) return false
          try {
            const { workspace, sessionId } = await create.mutateAsync({
              repoId,
              targetBranch,
              message,
              reading,
            })
            // The new chat carries on with what was chosen here; the next one starts afresh.
            setChoice(sessionId ?? composerKey(workspace.id, undefined), choice)
            clearChoice(DRAFT_KEY)
            setPickedAgent(undefined)
            if (targetBranch) memory.remember(repoId, targetBranch)
            setDraft(DRAFT_KEY, '')
            setFrom(undefined)
            setTicked([])
            setDismissed([])
            removeFiles(
              DRAFT_KEY,
              files.map((file) => file.path),
            )
            select({ kind: 'workspace', id: workspace.id })
            setOpen(false)
            return true
          } catch {
            return false // shown below; the draft stays
          }
        }}
      />
      {attach.error && (
        <p role="alert" className="text-sm text-danger">
          {attach.error}
        </p>
      )}
      {create.error && (
        <p role="alert" className="text-sm text-danger">
          {create.error.message}
        </p>
      )}
      <p className="text-xs text-fg-muted">
        The workspace is created and set up first
        {reading.length > 0 && ', along with a read-only copy of each repository above'}; your
        message is sent to the agent as soon as {reading.length > 1 ? 'they’re' : 'it’s'} ready.
      </p>
    </div>
  )
}

/**
 * The New workspace dialog: pick the repository and target branch, write the first
 * message, and send. A modal <dialog>: Esc or clicking outside closes it, the draft stays.
 */
export function NewWorkspaceDialog({ repos }: { repos: Repo[] }) {
  const { open, setOpen } = useNewWorkspaceDialog()
  const ref = useRef<HTMLDialogElement>(null)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  // Stable, so React doesn't detach and reattach it (and set state) on every render.
  const attach = useCallback((element: HTMLDialogElement | null) => {
    ref.current = element
    setContainer(element)
  }, [])
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // The editor's own autofocus can run before the dialog is shown (children mount
      // first), so focus the message box once it's on screen.
      const frame = requestAnimationFrame(() =>
        dialog.querySelector<HTMLElement>('[role="textbox"][contenteditable="true"]')?.focus(),
      )
      return () => cancelAnimationFrame(frame)
    }
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog
      ref={attach}
      aria-label="New workspace"
      onClose={(event) => {
        // The event comes a frame after closing, when it may have been opened again.
        if (!event.currentTarget.open) setOpen(false)
      }}
      onKeyDown={(event) => {
        // Esc closes it ourselves too: the browser's own Esc-to-close needs a focused window.
        // (Not via defaultPrevented: the editor marks Esc handled.) Esc in the open model
        // menu only closes the menu.
        const inMenu = event.target instanceof Element && event.target.closest('[role="menu"]')
        if (event.key === 'Escape' && !inMenu) {
          event.preventDefault()
          setOpen(false)
        }
      }}
      onMouseDown={(event) => {
        // A click on the backdrop (the dialog itself, outside its card) closes it.
        if (event.target === event.currentTarget) setOpen(false)
      }}
      className="mx-auto mt-24 w-[min(48rem,90vw)] rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      {open && <DialogBody repos={repos} container={container} />}
    </dialog>
  )
}
