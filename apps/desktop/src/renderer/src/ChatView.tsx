import {
  type AgentType,
  awaitsExtensionPlan,
  chatChoice,
  clearsConversation,
  EFFORT_LEVELS,
  EXPAND_TOOL_CALLS_SETTING,
  type FileAttachment,
  FOLLOW_UP_SETTING,
  type FollowUpMode,
  isAgentType,
  leadingCommand,
  NEW_CHAT_PLAN_SETTING,
  pendingMessages,
  signInFailureOf,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import { useShellLayout } from '@batonstand/ui'
import {
  Composer,
  type ModelChoice,
  QueueList,
  SignInBanner,
  UsageLimitBanner,
} from '@batonstand/ui/composer'
import {
  ApprovalCard,
  FindBar,
  Transcript,
  UsageMeter,
  useExpanded,
} from '@batonstand/ui/transcript'
import { useQueryClient } from '@tanstack/react-query'
import { MessageSquare } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AgentSwitchDialog } from './AgentSwitchDialog.tsx'
import { ArtifactEmbed } from './ArtifactViews.tsx'
import { Chip, FileChip, SentImage } from './AttachmentChips.tsx'
import { useArtifactsEnabled, useMentionTemplates } from './artifacts.ts'
import { useAttach, useAttachRequest } from './attachments.ts'
import { BackgroundWork } from './BackgroundWork.tsx'
import { ChatAnnouncer } from './ChatAnnouncer.tsx'
import { ClearChatDialog, type ClearChoice } from './ClearChatDialog.tsx'
import { composerKey, type useChatActions, useChats } from './chats.ts'
import { openClaudeSettings, useClaudeSignIn } from './claude-sign-in.ts'
import { useCommands } from './commands.ts'
import { useComposerRequests, useComposerState, useDraftReloads } from './composer-state.ts'
import { useCenterTabs, useDiffTurn } from './diffs.ts'
import { useMentionSearch } from './extensions.ts'
import { useFollowNewest } from './follow-newest.ts'
import { InitializingCard } from './InitializingCard.tsx'
import { useNewWorkspaceDialog } from './NewWorkspaceDialog.tsx'
import { RewindDialog, UndoFileDialog } from './RewindDialogs.tsx'
import { useSessionFeed, useSessionStream } from './session-stream.ts'
import {
  useInterrupt,
  useQueueActions,
  useResolveApproval,
  useRetryAfterSignIn,
  useSendMessage,
  useSetAgent,
  useUsageLimitActions,
} from './sessions.ts'
import {
  useCopilotModels,
  useDefaultModel,
  useNewChatAgent,
  useNewChatChoice,
  useSetSetting,
  useSetting,
} from './settings.ts'
import { useShortcuts } from './shortcuts.ts'
import { openMcpSettings, useSlashCommands } from './slash-commands.ts'
import { reportUsage } from './usage.ts'
import { isInitializing } from './workspace-logs.ts'

const NO_REVIEWS: string[] = []
/** What's sent when comments go on their own. */
const ADDRESS_COMMENTS = 'Please address these review comments.'
/** …and files. */
const LOOK_AT_FILES = 'Please look at the attached files.'
const NO_FILES: FileAttachment[] = []

/** The workspace's chosen chat: its live event feed and a message box. */
export function ChatView({
  workspace,
  hasSetup,
  onFork,
  onNewChat,
  handOff,
}: {
  workspace: Workspace
  /** Whether a setup script runs for the workspace, so has a log to show. */
  hasSetup: boolean
  /** Starts a new chat from this one, up to a turn's end. */
  onFork: (sessionId: string, turnId?: string) => void
  /** Opens a new chat; with `agent`, one for that agent, started with `choice` and `draftFrom`'s message. */
  handOff: ReturnType<typeof useChatActions>['handOff']
  onNewChat: (options?: { agent: AgentType; choice: ModelChoice; draftFrom: string }) => void
}) {
  const { active: session, open } = useChats(workspace.id)
  useSessionStream(session?.id)
  const feed = useSessionFeed(session?.id)
  const send = useSendMessage(workspace.id)
  const interrupt = useInterrupt()
  const draftKey = composerKey(workspace.id, session)
  // A failed send belongs to the chat it was typed in.
  const shownBefore = useRef(session?.id)
  const reset = send.reset
  useEffect(() => {
    if (shownBefore.current !== undefined && shownBefore.current !== session?.id) reset()
    shownBefore.current = session?.id
  }, [session?.id, reset])
  const reviews = useComposerState((state) => state.reviews[draftKey]) ?? NO_REVIEWS
  const files = useComposerState((state) => state.files[draftKey]) ?? NO_FILES
  const attach = useAttach(workspace.id, draftKey)
  const picked = useComposerState((state) => state.choices[draftKey])
  // Before the first message makes a chat, it starts with the agent Settings names, or the one
  // picked here.
  const [pickedAgent, setPickedAgent] = useState<AgentType>()
  const settingAgent = useNewChatAgent()
  const agent: AgentType = isAgentType(session?.agentType)
    ? session.agentType
    : (pickedAgent ?? settingAgent)
  const forNew = useNewChatChoice(agent)
  const chosen: ModelChoice =
    picked ?? (session ? chatChoice(feed.events, session.model, forNew) : forNew)
  // An extension's message was sent to be planned: replies are too, until a plan is approved.
  const planFirst = useMemo(() => awaitsExtensionPlan(feed.events), [feed.events])
  // A chat not yet started is in plan mode when Settings says new chats are.
  const newChatPlan = useSetting(NEW_CHAT_PLAN_SETTING).value && !session
  const choice =
    (planFirst || newChatPlan) && chosen.planMode === undefined
      ? { ...chosen, planMode: true }
      : chosen
  const { setDraft, setChoice, promote, detachReviews, addFile, removeFiles } =
    useComposerState.getState()
  const queryClient = useQueryClient()
  // Waiting for an approval is still a turn under way.
  const running = feed.status === 'running' || feed.status === 'waiting_for_user'
  const defaultModel = useDefaultModel(running)
  const resolveApproval = useResolveApproval()
  const queue = useMemo(() => pendingMessages(feed.events), [feed.events])
  const queueActions = useQueueActions()
  const limitActions = useUsageLimitActions()
  const signInFailure = useMemo(() => signInFailureOf(feed.events), [feed.events])
  const signIn = useClaudeSignIn(workspace.id)
  const retry = useRetryAfterSignIn()
  const limitError =
    limitActions.resume.error ?? limitActions.schedule.error ?? limitActions.dismiss.error
  const followUpMode = useSetting(FOLLOW_UP_SETTING).value
  const ready = workspace.state === 'ready'
  const archived = workspace.state === 'archived'
  // Messages sent while it's set up wait for setup (once there's a chat to queue them in).
  const settingUp = workspace.state === 'initializing' || workspace.state === 'setting_up'
  const canQueue = settingUp && session !== undefined
  const expandSetting = useSetting(EXPAND_TOOL_CALLS_SETTING).data
  const { mutate: setExpandSetting } = useSetSetting(EXPAND_TOOL_CALLS_SETTING)
  useEffect(() => {
    if (expandSetting !== undefined) useExpanded.getState().setExpandAll(expandSetting)
  }, [expandSetting])
  /** Find in chat: which chat it's open on, and how often it's been asked for. */
  const [finding, setFinding] = useState<{ chat: string; asked: number }>()
  const [rewindTo, setRewindTo] = useState<string | null>(null)
  const [undoing, setUndoing] = useState<{ turnId: string; path: string } | null>(null)
  const draftVersion = useDraftReloads((state) => state.versions[draftKey] ?? 0)
  const requests = useComposerRequests()
  const [pickerOpen, setPickerOpen] = useState(false)
  /** A `/clear` waiting to be told what to do. */
  const [askingToClear, setAskingToClear] = useState<(choice: ClearChoice) => void>()
  const askToClear = () =>
    new Promise<ClearChoice>((resolve) => {
      setAskingToClear(() => (choice: ClearChoice) => {
        setAskingToClear(undefined)
        resolve(choice)
      })
    })
  // ⌘/, from the menu: perhaps asked while another tab showed.
  useEffect(() => {
    if (!requests.picker) return
    requests.done('picker')
    setPickerOpen(true)
  }, [requests.picker, requests.done])
  const focused = useCallback(() => useComposerRequests.getState().done('focus'), [])
  const artifactsOn = useArtifactsEnabled()
  const mentionTemplates = useMentionTemplates()
  const searchMentions = useMentionSearch(workspace.repoId)
  const slashCommands = useSlashCommands()
  const newest = useFollowNewest()
  const transcript = useRef<HTMLElement>(null)
  const followNewest = newest.ref
  const transcriptRef = useCallback(
    (element: HTMLElement | null) => {
      transcript.current = element
      return followNewest(element)
    },
    [followNewest],
  )
  // ⌘F, from the menu: perhaps asked while another tab showed.
  const sessionId = session?.id
  useEffect(() => {
    if (!requests.find) return
    requests.done('find')
    if (sessionId) {
      reportUsage('find')
      setFinding((was) => ({ chat: sessionId, asked: (was?.asked ?? 0) + 1 }))
    }
  }, [requests.find, requests.done, sessionId])
  useEffect(() => {
    setFinding((was) => (was && was.chat !== sessionId ? undefined : was))
  }, [sessionId])
  const shortcut = useShortcuts()
  // ⇧⌘/: round the effort levels, and back to Claude Code's own.
  useCommands((command) => {
    if (command !== 'cycle-effort' || document.querySelector('dialog[open]')) return
    const levels = [undefined, ...EFFORT_LEVELS]
    setChoice(draftKey, {
      ...choice,
      effort: levels[(levels.indexOf(choice.effort) + 1) % levels.length],
    })
  })
  /** Nothing said yet, in a chat that can be spoken to. */
  const empty =
    ready && (!session || feed.connected) && !feed.events.some((e) => e.type === 'userMessage')
  // Both agents' models are always offered. While nothing is said, picking the other agent's
  // switches this chat; after that a chat keeps its agent, so it opens a new one.
  const said = feed.events.some((e) => e.type === 'userMessage')
  const copilotModels = useCopilotModels(true).models
  const [switching, setSwitching] = useState<{ agent: AgentType; choice: ModelChoice }>()
  const setAgent = useSetAgent(workspace.id)
  /** The files from before a message's turn were saved. */
  const filesSavedBefore = (messageId: string) => {
    const turnId = feed.events.flatMap((e) =>
      e.type === 'userMessage' && e.id === messageId && e.turnId && !e.revertedAt ? [e.turnId] : [],
    )[0]
    return feed.events.some(
      (e) => e.type === 'checkpointCreated' && e.turnId === turnId && e.checkpointType === 'start',
    )
  }

  // ⌘U, from the menu.
  const attachRequested = useAttachRequest((state) => state.requested)
  // The New workspace dialog, while it's open, takes the request.
  const dialogOpen = useNewWorkspaceDialog((state) => state.open)
  const pickFiles = useRef(attach.pick)
  pickFiles.current = attach.pick
  // A workspace still being created has nowhere to keep files yet.
  const takesFiles = ready || canQueue
  useEffect(() => {
    if (!attachRequested || dialogOpen) return
    useAttachRequest.getState().taken()
    if (takesFiles) void pickFiles.current()
  }, [attachRequested, takesFiles, dialogOpen])

  // ⌃O: expand every tool call, or fold them again.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        reportUsage('fold')
        setExpandSetting(!useExpanded.getState().expandAll)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setExpandSetting])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a place to drop files; ⌘U does the same
    <div
      className="flex min-h-0 flex-1 flex-col gap-3"
      onDragOver={(event) => {
        if (takesFiles && event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={(event) => {
        const dropped = [...event.dataTransfer.files]
        if (!takesFiles || dropped.length === 0) return
        event.preventDefault()
        void attach.addFiles(dropped)
      }}
    >
      {/* Above the transcript, so its log growing doesn't scroll it away. */}
      {isInitializing(workspace) && <InitializingCard workspace={workspace} hasSetup={hasSetup} />}
      {session && finding?.chat === session.id && (
        <FindBar
          key={`find:${session.id}`}
          events={feed.events}
          container={() => transcript.current}
          focus={finding.asked}
          onJump={newest.release}
          onClose={() => {
            setFinding(undefined)
            useComposerRequests.getState().ask('focus')
          }}
        />
      )}
      <section
        // Each chat scrolls on its own, opening at its newest message.
        key={session?.id}
        ref={transcriptRef}
        aria-label="Transcript"
        data-testid="transcript"
        data-status={feed.status}
        data-connected={String(feed.connected)}
        data-event-count={feed.events.length}
        data-last-index={feed.events.at(-1)?.sessionIndex ?? -1}
        // The arrow and page keys scroll it.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region has to be reachable
        tabIndex={0}
        className="-mx-1 min-h-0 flex-1 overflow-y-auto p-1"
      >
        {/* What's in the chat, as one element whose growth can be followed. */}
        <div className={empty ? 'h-full' : undefined}>
          {empty && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm text-fg-muted">
              <p className="text-base text-fg">What should Claude work on?</p>
              <p>
                Type <kbd>/</kbd> for commands, <kbd>@</kbd> to mention a file. <kbd>⇧Tab</kbd> has
                Claude plan first.
              </p>
            </div>
          )}
          <Transcript
            forkShortcut={shortcut('fork-chat')}
            renderArtifact={(artifactId, version) => (
              <ArtifactEmbed artifactId={artifactId} version={version} />
            )}
            onOpenArtifact={
              artifactsOn
                ? (artifactId, version) =>
                    useCenterTabs.getState().openArtifact(workspace.id, artifactId, version)
                : undefined
            }
            events={feed.events}
            renderImage={
              archived ? undefined : (file) => <SentImage workspaceId={workspace.id} file={file} />
            }
            // Only Claude Code can carry on a conversation from an earlier point.
            onRewind={session && !archived && agent === 'claude' ? setRewindTo : undefined}
            onFork={session && !archived ? (turnId) => onFork(session.id, turnId) : undefined}
            onShowTurn={
              session && !archived
                ? (turnId, path) => {
                    useDiffTurn.getState().show(workspace.id, { sessionId: session.id, turnId })
                    useShellLayout.getState().setRightPanel({ collapsed: false })
                    useCenterTabs.getState().openFile(workspace.id, path)
                  }
                : undefined
            }
            // Files only change under a chat that isn't working.
            onUndoFile={
              session && !running && !archived
                ? (turnId, path) => setUndoing({ turnId, path })
                : undefined
            }
          />
          {session && !running && feed.connected && feed.background.length > 0 && (
            <BackgroundWork tasks={feed.background} />
          )}
          {session && !feed.connected && (
            <p className="mt-3 text-sm text-fg-muted">Reconnecting…</p>
          )}
        </div>
      </section>
      <ChatAnnouncer key={`announce:${session?.id}`} status={feed.status} />
      {session &&
        feed.approvals.map((request) => (
          <ApprovalCard
            key={request.requestId}
            request={request}
            onRespond={(response) => {
              resolveApproval.mutate({
                sessionId: session.id,
                requestId: request.requestId,
                response,
              })
              // An approved plan ends plan mode: Claude goes ahead and works.
              if (response.kind === 'plan' && response.approved && choice.planMode) {
                setChoice(draftKey, { ...chosen, planMode: false })
              }
            }}
          />
        ))}
      {session && !archived && feed.usageLimit && !running && (
        <UsageLimitBanner
          limit={feed.usageLimit}
          held={queue.length}
          busy={limitActions.resume.isPending}
          onResume={() =>
            limitActions.resume.mutate({
              sessionId: session.id,
              // The model picked since, say one the limit doesn't cover.
              ...(choice.model && { model: choice.model }),
            })
          }
          onSchedule={(scheduled) =>
            limitActions.schedule.mutate({ sessionId: session.id, scheduled })
          }
          onDismiss={() => limitActions.dismiss.mutate({ sessionId: session.id })}
        />
      )}
      {session && !archived && ready && signInFailure && !running && !feed.usageLimit && (
        <SignInBanner
          key={`${session.id}:${signInFailure.turnId}`}
          problem={signInFailure.problem}
          worked={signInFailure.worked}
          held={queue.length}
          busy={signIn.pending || retry.isPending}
          onSignIn={signIn.start}
          onOpenSettings={openClaudeSettings}
          onRetry={() => {
            newest.toEnd()
            retry.mutate({ sessionId: session.id, ...(choice.model && { model: choice.model }) })
          }}
        />
      )}
      {signInFailure && (signIn.error ?? retry.error) && (
        <p role="alert" className="text-sm text-danger">
          {(signIn.error ?? retry.error)?.message}
        </p>
      )}
      {limitError && feed.usageLimit && (
        <p role="alert" className="text-sm text-danger">
          {limitError.message}
        </p>
      )}
      {session && !archived && (
        <QueueList
          items={queue}
          running={running}
          paused={feed.queuePaused}
          onPause={(paused) => queueActions.pause.mutate({ sessionId: session.id, paused })}
          waitingFor={
            !ready
              ? 'Queued: sends when the workspace is ready'
              : signInFailure && !running
                ? 'Held: sends once Claude has signed in'
                : feed.usageLimit
                  ? 'Held: sends once the chat carries on after the usage limit'
                  : undefined
          }
          onEdit={(id, message) => queueActions.edit.mutate({ sessionId: session.id, id, message })}
          onMove={(id, before) => queueActions.move.mutate({ sessionId: session.id, id, before })}
          onCancel={(id) => queueActions.cancel.mutate({ sessionId: session.id, id })}
          onSteer={(id) => queueActions.steer.mutate({ sessionId: session.id, id })}
          onHold={(id, held) => queueActions.hold.mutate({ sessionId: session.id, id, held })}
        />
      )}
      {send.error && (
        <p role="alert" className="text-sm text-danger">
          {send.error.message}
        </p>
      )}
      {attach.error && (
        <p role="alert" className="text-sm text-danger">
          {attach.error}
        </p>
      )}
      {session && rewindTo && (
        <RewindDialog
          sessionId={session.id}
          messageId={rewindTo}
          filesSaved={filesSavedBefore(rewindTo)}
          otherChats={open.length > 1}
          running={running}
          onClose={() => setRewindTo(null)}
          onDone={({ message, attachments }) => {
            setRewindTo(null)
            // The removed message, to change and send again, unless something is being typed.
            const { drafts, files } = useComposerState.getState()
            if (!drafts[draftKey] && !files[draftKey]) {
              for (const attachment of attachments ?? []) {
                if (attachment.kind === 'file') addFile(draftKey, attachment)
              }
              setDraft(draftKey, message)
              useDraftReloads.getState().reload(draftKey)
            }
          }}
        />
      )}
      {askingToClear && <ClearChatDialog running={running} onChoose={askingToClear} />}
      {session && undoing && (
        <UndoFileDialog sessionId={session.id} {...undoing} onClose={() => setUndoing(null)} />
      )}
      {session && <UsageMeter events={feed.events} />}
      {archived ? (
        <p className="text-sm text-fg-muted">Unarchive the workspace to continue the chat.</p>
      ) : (
        <Composer
          key={`${draftKey}:${draftVersion}`}
          autoFocus={draftVersion > 0}
          focusRequested={requests.focus}
          onFocused={focused}
          pickerOpen={pickerOpen}
          onPickerOpenChange={setPickerOpen}
          attachShortcut={shortcut('add-attachment')}
          initialDraft={useComposerState.getState().drafts[draftKey] ?? ''}
          onDraftChange={(text) => setDraft(draftKey, text)}
          placeholder={empty || !session ? 'Ask Claude to…' : 'Ask a follow-up…'}
          disabledReason={
            !takesFiles
              ? 'The workspace isn’t ready yet'
              : attach.pending > 0
                ? 'Still attaching files'
                : undefined
          }
          running={running}
          followUpMode={followUpMode}
          onStop={() => session && interrupt.mutate(session.id)}
          choice={choice}
          onChoiceChange={(next) => setChoice(draftKey, next)}
          defaultModel={agent === 'claude' ? defaultModel : undefined}
          agent={agent}
          copilotModels={copilotModels}
          onAgentChange={(next, picked) => {
            if (!session) {
              setPickedAgent(next)
              setChoice(draftKey, picked)
            } else if (!said) {
              setAgent.mutate({ sessionId: session.id, agent: next })
              setChoice(draftKey, picked)
            } else {
              setSwitching({ agent: next, choice: picked })
            }
          }}
          searchFiles={
            takesFiles
              ? async (query) =>
                  unwrap(
                    await window.api.invoke('files.search', { workspaceId: workspace.id, query }),
                  ).files
              : undefined
          }
          listCommands={takesFiles ? slashCommands({ workspaceId: workspace.id }) : undefined}
          templates={takesFiles ? mentionTemplates : undefined}
          searchMentions={takesFiles ? searchMentions : undefined}
          onAttach={takesFiles ? () => void attach.pick() : undefined}
          onFiles={takesFiles ? (pasted) => void attach.addFiles(pasted) : undefined}
          onLongText={takesFiles ? (text) => void attach.addText(text) : undefined}
          allowEmpty={reviews.length > 0 || files.length > 0}
          attachments={
            (reviews.length > 0 || files.length > 0 || attach.pending > 0) && (
              <ul aria-label="To be sent" className="flex flex-wrap gap-1 px-3 pt-2">
                {files.map((file) => (
                  <FileChip
                    key={file.path}
                    workspaceId={workspace.id}
                    file={file}
                    onRemove={() => attach.remove(file)}
                  />
                ))}
                {reviews.length > 0 && (
                  <Chip
                    icon={MessageSquare}
                    label={`Review comments · ${reviews.length}`}
                    remove="Remove review comments"
                    onRemove={() => detachReviews(reviews)}
                  />
                )}
                {attach.pending > 0 && <li className="py-0.5 text-xs text-fg-muted">Attaching…</li>}
              </ul>
            )
          }
          onSubmit={async (message, { alternate }) => {
            const command = leadingCommand(message)
            // Claude Code's own screen for these is a terminal's: Settings has them here.
            if (command === 'mcp') {
              setDraft(draftKey, '')
              openMcpSettings()
              return true
            }
            if (clearsConversation(message)) {
              // With nothing said, there's nothing to clear.
              const said = feed.events.some((e) => e.type === 'userMessage')
              const choice = said ? await askToClear() : undefined
              if (choice === 'cancel') return false
              if (choice !== 'clear') {
                setDraft(draftKey, '')
                if (choice === 'new') onNewChat()
                return true
              }
            }
            // What's attached stays for the message after a `/clear`, which would forget it.
            const clearing = clearsConversation(message)
            const sent = clearing ? NO_FILES : files
            const commented = clearing ? NO_REVIEWS : reviews
            // What's sent is to be seen, wherever the chat was scrolled to.
            newest.toEnd()
            // While a turn runs, ↵ follows the setting and ⌘↵ does the other.
            const mode: FollowUpMode | undefined = running
              ? alternate === (followUpMode === 'queue')
                ? 'steer'
                : 'queue'
              : undefined
            try {
              const { sessionId } = await send.mutateAsync({
                session,
                agent,
                message: message || (sent.length > 0 ? LOOK_AT_FILES : ADDRESS_COMMENTS),
                mode,
                ...choice,
                ...(sent.length > 0 && { files: sent.map((file) => file.path) }),
                ...(commented.length > 0 && { reviewThreadIds: commented }),
              })
              setDraft(draftKey, '')
              removeFiles(
                draftKey,
                sent.map((file) => file.path),
              )
              detachReviews(commented)
              promote(draftKey, sessionId, chosen)
              if (commented.length > 0) {
                void queryClient.invalidateQueries({ queryKey: ['reviews', workspace.id] })
              }
              return true
            } catch {
              return false // The error shows above the composer; the draft stays.
            }
          }}
        />
      )}
      {switching && session && (
        <AgentSwitchDialog
          from={agent}
          to={switching.agent}
          busy={handOff.isPending}
          error={handOff.error?.message}
          onCancel={() => {
            if (handOff.isPending) return
            handOff.reset()
            setSwitching(undefined)
          }}
          onConfirm={(kind) => {
            if (kind === 'new') {
              onNewChat({ agent: switching.agent, choice: switching.choice, draftFrom: draftKey })
              setSwitching(undefined)
              return
            }
            handOff.mutate(
              { sessionId: session.id, agent: switching.agent, kind, choice: switching.choice },
              { onSuccess: () => setSwitching(undefined) },
            )
          }}
        />
      )}
    </div>
  )
}
