import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import {
  type AgentRunner,
  type AgentType,
  type ApprovalRequest,
  type ApprovalResponse,
  abandonedResponse,
  type BackgroundTask,
  type ChangeChatRole,
  type ChatChoice,
  CLAUDE_DEFAULT_MODEL_SETTING,
  type CopilotModels,
  chatChoice,
  clearsConversation,
  deriveTurns,
  displayMessage,
  type EffortLevel,
  EXTENSION_SERVER_PREFIX,
  type ExtensionMention,
  FILE_REVERTED_SUBTYPE,
  type FileReverted,
  FOLLOW_UP_SETTING,
  type FollowUpMode,
  GENERAL_PROMPT_SETTING,
  isAgentType,
  leadingCommand,
  type MessageAttachment,
  NEW_CHAT_AGENT_SETTING,
  NEW_CHAT_EFFORT_SETTING,
  NEW_CHAT_MODEL_SETTING,
  newChatChoice,
  ProtocolError,
  pendingMessages,
  planApprovedIn,
  queuePosition,
  RESUME_MESSAGE,
  type RunnerListeners,
  repoPrompt,
  runningTurn,
  type Session,
  SessionEvent,
  type SessionStreamItem,
  type SlashCommand,
  type StoredSessionEvent,
  signInFailureOf,
  type UsageLimit,
  usageLimitOf,
} from '@batonstand/protocol'
import type { AttentionEvent } from '../attention.ts'
import { ensureNotes, linkNotes, NOTES_LINK } from '../changes/notes.ts'
import {
  CheckpointError,
  checkpointTree,
  restoreCheckpoint,
  restorePaths,
  saveCheckpoint,
} from '../checkpoints/checkpointer.ts'
import type { TurnCheckpointer } from '../checkpoints/turns.ts'
import type { Database } from '../db/index.ts'
import { settingWrite } from '../db/writes.ts'
import { requireGitIdle } from '../git/busy.ts'
import { findRemote, githubRepo } from '../git/repository.ts'
import type { ApprovalAnswer, Usage } from '../usage/usage.ts'
import { about, type Checkout, checkoutsOf, requireCheckout } from '../workspaces/checkouts.ts'
import { shownName } from '../workspaces/names.ts'
import {
  type ChangeChatContext,
  type ChatContext,
  enrichMessage,
  type WorkspaceContext,
} from './enrich.ts'
import type { SessionLog } from './log.ts'
import { isPlaceholderBranch } from './naming.ts'
import { type ResumePoint, revertedSinceLastMessage, rewoundResume } from './rewind.ts'

type SessionRow = NonNullable<ReturnType<Database['reads']['getSession']>>
type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>
type ChangeRow = NonNullable<ReturnType<Database['reads']['getChange']>>

/**
 * Where a chat works: a workspace's worktree, in its repository; or, for a chat about a whole
 * change, the change's own folder.
 */
type Home =
  | { workspace: WorkspaceRow; repo: RepoRow; change?: undefined; cwd: string }
  | { workspace?: undefined; repo?: undefined; change: ChangeRow; cwd: string }

/** Builds the runner for a session; throws `agent_unavailable` when the agent can't start. */
export type RunnerFactory = (
  context: {
    session: SessionRow
    /** The folder it works in. */
    cwd: string
    /** Its workspace and repository; neither for a chat about a whole change. */
    workspace?: WorkspaceRow
    repo?: RepoRow
    /** The change it has a part in, and what part: it gets the change tools for it. */
    change?: { id: string; role: ChangeChatRole }
    /** Set after a rewind: where the agent's conversation carries on from. */
    resume?: ResumePoint
    /** Whether the agent asks before fetching a web page while planning, as things stand. */
    askBeforeWeb: () => boolean
  },
  listeners: RunnerListeners,
) => Promise<AgentRunner>

/** How often chats waiting for a usage limit to reset are looked at. */
const LIMIT_CHECK_MS = 15_000
/** …and how long after the reset one carries on, so a clock a little ahead doesn't try early. */
export const LIMIT_GRACE_MS = 30_000

export const BACKEND_RESTARTED =
  'Batonstand’s backend restarted during this turn, so it was stopped. Send a message to continue.'

/** What the first-message block says about a workspace. */
async function workspaceContext(
  db: Database,
  workspace: WorkspaceRow,
  repo: RepoRow,
  changeFolder?: (changeId: string) => string,
): Promise<WorkspaceContext> {
  if (repo.kind === 'project') {
    const checkouts = await Promise.all(
      checkoutsOf(db, workspace).map(async (checkout) => {
        const remote = await findRemote(checkout.repo.rootPath)
        return {
          name: checkout.repo.name,
          folder: checkout.folder,
          repoRoot: checkout.repo.rootPath,
          branch: checkout.branch,
          targetBranch: checkout.targetBranch,
          remote: remote?.remote,
          githubRepo: githubRepo(remote?.url),
        }
      }),
    )
    return {
      directory: workspace.directoryPath,
      repoRoot: '',
      branch: workspace.branch,
      placeholderBranch: isPlaceholderBranch(workspace),
      targetBranch: workspace.targetBranch,
      checkouts,
    }
  }
  const remote = await findRemote(repo.rootPath)
  const change = changeFolder && inChange(db, workspace, changeFolder)
  return {
    directory: workspace.directoryPath,
    repoRoot: repo.rootPath,
    branch: workspace.branch,
    placeholderBranch: isPlaceholderBranch(workspace),
    targetBranch: workspace.targetBranch,
    remote: remote?.remote,
    githubRepo: githubRepo(remote?.url),
    ...(change && { change }),
  }
}

/**
 * The change a workspace shares with others, with its notes linked in; undefined while it's the
 * only live workspace in its change.
 */
function inChange(
  db: Database,
  workspace: WorkspaceRow,
  changeFolder: (changeId: string) => string,
): WorkspaceContext['change'] {
  const change = db.reads.getChange(workspace.changeId)
  const live = db.reads
    .listChangeWorkspaces(workspace.changeId)
    .filter((w) => w.archivedAt === null)
  if (!change || live.length < 2) return undefined
  const first = live[0]
  const title = change.title ?? (first ? shownName(first) : workspace.branch)
  const file = ensureNotes(changeFolder(change.id), title, change.goal)
  linkNotes(workspace.directoryPath, file)
  return {
    title,
    notes: NOTES_LINK,
    others: live
      .filter((w) => w.id !== workspace.id)
      .map((w) => ({
        repo: db.reads.getRepo(w.repoId)?.name ?? 'unknown',
        directory: w.directoryPath,
        branch: w.branch,
      })),
  }
}

/** What the first-message block says about a change, for a chat about all of it. */
function changeChatContext(
  db: Database,
  change: ChangeRow,
  directory: string,
  role: ChangeChatContext['role'],
): ChangeChatContext {
  const members = db.reads.listChangeWorkspaces(change.id).filter((w) => w.archivedAt === null)
  const first = members[0]
  return {
    directory,
    role,
    change: {
      title: change.title ?? (first ? shownName(first) : (change.branch ?? 'Untitled change')),
      goal: change.goal,
      workspaces: members.map((workspace) => ({
        repo: db.reads.getRepo(workspace.repoId)?.name ?? 'unknown',
        directory: workspace.directoryPath,
        branch: workspace.branch,
        targetBranch: workspace.targetBranch,
      })),
    },
  }
}

/** A turn is under way: running, or waiting for the user's approval. */
const isBusy = (status: Session['status']) => status === 'running' || status === 'waiting_for_user'

/** Whether an event brought an extension's words into its chat: a message, or a tool's use. */
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

/** The attached pictures, by path (absolute) and type. */
function imageAttachments(
  attachments: readonly MessageAttachment[] | undefined,
  directory: string,
): { path: string; mimeType: string }[] {
  const images: { path: string; mimeType: string }[] = []
  for (const attachment of attachments ?? []) {
    if (attachment.kind !== 'file') continue
    const mimeType = IMAGE_TYPES[extname(attachment.path).toLowerCase()]
    if (mimeType) images.push({ path: resolve(directory, attachment.path), mimeType })
  }
  return images
}

function fromExtension(event: StoredSessionEvent): boolean {
  if (event.type === 'userMessage') return event.state === 'sent' && !!event.senderExtension
  if (event.type !== 'agent') return false
  const content = (event.rawPayload as { message?: { content?: unknown } } | null)?.message?.content
  return (
    Array.isArray(content) &&
    content.some(
      (block: { type?: unknown; name?: unknown } | null) =>
        block?.type === 'tool_use' &&
        typeof block.name === 'string' &&
        block.name.startsWith(`mcp__${EXTENSION_SERVER_PREFIX}`),
    )
  )
}

/** The tool calls a harness message holds. */
function toolCalls(rawPayload: unknown): { id: string; name: string }[] {
  const message = rawPayload as { type?: unknown; message?: { content?: unknown } } | null
  if (message?.type !== 'assistant' || !Array.isArray(message.message?.content)) return []
  return message.message.content.flatMap(
    (block: { type?: unknown; id?: unknown; name?: unknown } | null) =>
      block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string'
        ? [{ id: block.id, name: block.name }]
        : [],
  )
}

/** Who a message is from. */
const sender = ({
  senderSessionId,
  senderExtension,
}: {
  senderSessionId?: string
  senderExtension?: string
}) => (senderExtension ? 'extension' : senderSessionId ? 'agent' : 'user')

/** How the user answered a request to use a tool, or a plan. */
function approvalAnswer(response: ApprovalResponse): ApprovalAnswer {
  if (response.kind === 'plan') return response.approved ? 'allow' : 'deny'
  if (response.kind !== 'tool' || response.decision === 'deny') return 'deny'
  if (response.decision === 'allow') return 'allow'
  return response.decision === 'always_allow' ? 'always' : 'session'
}

export function toSession(row: SessionRow): Session {
  const { id, workspaceId, changeId, agentType, model, title, status, createdAt, closedAt } = row
  return {
    id,
    workspaceId,
    changeId,
    agentType,
    model,
    title,
    status,
    createdAt,
    closedAt,
    unread: row.unread,
  }
}

/** The most stored events one message of a subscription's replay holds. */
const REPLAY_BATCH = 500

/**
 * Chat sessions: sends messages to agent runners, stores what they
 * produce in the session log, and pushes stored events and status changes to subscribers.
 */
export function createSessionService({
  db,
  log,
  createRunner,
  artifactTemplate,
  extensionMention,
  typedMentions,
  onFirstMessage,
  checkpoint,
  onAttention,
  onTurnEnd,
  probeDefaultModel,
  probeCopilotModels,
  probeCommands,
  usage,
  changeFolder,
}: {
  db: Database
  /** The folder a change's chats work in, made when one starts. */
  changeFolder?: (changeId: string) => string
  /** Told of chats, messages, turns, tools and approvals, for whoever counts usage. */
  usage?: Usage
  log: SessionLog
  createRunner: RunnerFactory
  /** An artifact template a message mentions, while it can be used. */
  artifactTemplate?: (id: string) => { name: string; instructions: string } | undefined
  /** Saves what an extension's mention points at into a workspace; the file's path. */
  extensionMention?: (
    workspaceId: string,
    mention: ExtensionMention,
    typed?: boolean,
  ) => Promise<string>
  /** What a message's own words mention, for extensions to fetch. */
  typedMentions?: (workspaceId: string, message: string) => Promise<ExtensionMention[]>
  /** Called once a session's first message is sent: names the branch and chat. */
  onFirstMessage?: (context: {
    session: SessionRow
    workspace: WorkspaceRow
    repo: RepoRow
    message: string
  }) => void
  /** Saves the files at the start and end of each turn. */
  checkpoint?: TurnCheckpointer
  /** A turn ended with nothing more to send, or one waits for the user. */
  onAttention?: (event: AttentionEvent) => void
  /** A turn was wrapped up; `events` is everything it stored (pull request linking reads it). */
  onTurnEnd?: (context: {
    workspaceId: string
    sessionId: string
    events: StoredSessionEvent[]
  }) => void
  /** Asks Claude Code which model it uses when none is chosen, without starting a chat. */
  probeDefaultModel?: () => Promise<string | undefined>
  /** Asks GitHub Copilot which models the user's account offers, without starting a chat. */
  probeCopilotModels?: () => Promise<CopilotModels>
  /** Asks the agent harness which `/` commands it has in a repository or one of its workspaces. */
  probeCommands?: (context: { repo: RepoRow; workspace?: WorkspaceRow }) => Promise<SlashCommand[]>
}) {
  /** Which chat, for whoever counts usage: and which change it belongs to, if any. */
  const chatRef = ({
    id,
    workspaceId,
    changeId,
  }: {
    id: string
    workspaceId: string | null
    changeId?: string | null
  }) => {
    const change =
      changeId ?? (workspaceId ? db.reads.getWorkspace(workspaceId)?.changeId : undefined)
    return {
      sessionId: id,
      ...(workspaceId && { workspaceId }),
      ...(change && { changeId: change }),
    }
  }
  /** The lists being asked for, so one question serves everyone waiting on it. */
  const listing = new Map<string, Promise<SlashCommand[]>>()
  const runners = new Map<string, Promise<AgentRunner>>()
  /** Sessions whose runner should be replaced before its next turn (sign-in changed). */
  const stale = new Set<string>()
  /** Stale because Claude Code couldn't sign in: it can do nothing until it starts again. */
  const signInFailed = new Set<string>()
  const subscribers = new Map<string, Set<(item: SessionStreamItem) => void>>()
  /** Per session, so stored events keep the order the runner produced them in. */
  const writes = new Map<string, Promise<unknown>>()
  /** Per session, the turn that started last: only its end drains the queue. */
  const latestTurn = new Map<string, string>()
  /** What each chat's agent runs in the background: known only while its runner is alive. */
  const background = new Map<string, BackgroundTask[]>()
  function setBackground(sessionId: string, tasks: BackgroundTask[]) {
    if (tasks.length === 0 && !background.has(sessionId)) return
    if (tasks.length > 0) background.set(sessionId, tasks)
    else background.delete(sessionId)
    publish(sessionId, { kind: 'background', tasks })
  }
  /** Queued messages held back while the user edits them. */
  const held = new Set<string>()
  /** Turns the user stopped: their end leaves the queue waiting for the user. */
  const stopped = new Set<string>()
  /** Per turn, its start checkpoint being saved. */
  const startCheckpoints = new Map<string, Promise<void>>()
  /** Per session, a turn that has ended and is being wrapped up (its end checkpoint). */
  const ending = new Map<string, Promise<void>>()
  /** The backend is stopping: no more checkpoints. */
  let closing = false
  /** Sessions being rewound, and workspaces whose files are being put back: nothing is sent. */
  const rewinding = new Set<string>()
  const restoring = new Set<string>()
  /** Runners a rewind dropped: whatever they still say is ignored. */
  const dropped = new WeakSet<Promise<AgentRunner>>()
  /** Claude Code being asked for its default model: once per launch, or per sign-in change. */
  let probing: Promise<void> | undefined
  /** What Copilot offered, kept for a while: asking starts a process. */
  let copilotAsked: { at: number; models: CopilotModels } | undefined
  /** The same question asked by several at once is one process. */
  let copilotAsking: Promise<CopilotModels> | undefined
  /** When Copilot was last asked in the background, so a problem isn't asked about again at once. */
  let copilotWarmedAt = 0
  const COPILOT_MODELS_TTL_MS = 60 * 60_000
  const COPILOT_WARM_RETRY_MS = 60_000

  /** The agent new chats start with (Settings → Chat). */
  function newChatAgent() {
    const stored = db.reads.getSetting(NEW_CHAT_AGENT_SETTING)
    return isAgentType(stored) ? stored : 'claude'
  }
  const saveDefaultModel = async (model: string) => {
    if (db.reads.getSetting(CLAUDE_DEFAULT_MODEL_SETTING) === model) return
    await db.write('setSetting', settingWrite(CLAUDE_DEFAULT_MODEL_SETTING, model))
  }
  /** Per session, the drain in progress. */
  const draining = new Map<string, Promise<boolean>>()
  /** Sessions carrying on after a usage limit, so one isn't carried on twice. */
  const resuming = new Set<string>()
  let limitTimer: ReturnType<typeof setInterval> | undefined
  /** Per session, the message being sent: the next waits until it has its turn. */
  const sending = new Map<string, Promise<unknown>>()
  /** Per session, tool calls waiting for the user, in the order they came. */
  const approvals = new Map<
    string,
    Map<
      string,
      {
        request: ApprovalRequest
        /** Abandons it. */
        abandon: () => void
        /** The user's answer. */
        answer: (response: ApprovalResponse) => void
      }
    >
  >()

  /** Keeps a session's latest promise until it settles, unless a later one has replaced it. */
  function keep(map: Map<string, Promise<unknown>>, sessionId: string, latest: Promise<unknown>) {
    map.set(sessionId, latest)
    const forget = () => {
      if (map.get(sessionId) === latest) map.delete(sessionId)
    }
    void latest.then(forget, forget)
  }

  /**
   * Forgets the last turn of a chat that has been closed or archived, unless a message sent
   * meanwhile has started its agent again.
   */
  function forgetTurn(sessionId: string) {
    if (runners.has(sessionId)) return
    const turn = latestTurn.get(sessionId)
    if (turn !== undefined) stopped.delete(turn)
    latestTurn.delete(sessionId)
  }

  const pendingApprovals = (sessionId: string): ApprovalRequest[] =>
    [...(approvals.get(sessionId)?.values() ?? [])].map((entry) => entry.request)

  /**
   * Publishes the session's pending approvals, and its status: waiting while there are some.
   * Approvals abandoned because the turn is ending leave the status to the turn's end.
   */
  async function approvalsChanged(sessionId: string, updateStatus = true) {
    publish(sessionId, { kind: 'approvals', pending: pendingApprovals(sessionId) })
    if (!updateStatus) return
    const status = db.reads.getSession(sessionId)?.status
    const waiting = pendingApprovals(sessionId).length > 0
    if (waiting && status === 'running') await setStatus(sessionId, 'waiting_for_user')
    if (!waiting && status === 'waiting_for_user') await setStatus(sessionId, 'running')
  }

  /** Answers every pending approval of a session (the turn stopped or ended): deny. */
  function abandonApprovals(sessionId: string) {
    const pending = approvals.get(sessionId)
    if (!pending?.size) return
    const entries = [...pending.values()]
    pending.clear()
    for (const { abandon } of entries) abandon()
    void approvalsChanged(sessionId, false).catch(() => {})
  }

  const publish = (sessionId: string, item: SessionStreamItem) => {
    for (const listener of subscribers.get(sessionId) ?? []) listener(item)
  }

  /** Appends events in order and publishes the ones that were stored. */
  function append(sessionId: string, events: unknown[]): Promise<void> {
    const previous = writes.get(sessionId) ?? Promise.resolve()
    const next = previous.then(async () => {
      const { appended } = await log.append(sessionId, events)
      const first = appended[0]?.sessionIndex
      if (first === undefined) return
      for (const event of log.read(sessionId, { fromIndex: first, includeReverted: true })) {
        publish(sessionId, { kind: 'event', event })
      }
    })
    keep(
      writes,
      sessionId,
      next.catch((error) =>
        console.error(`[sessions] couldn’t store events for ${sessionId}:`, error),
      ),
    )
    return next
  }

  async function setStatus(sessionId: string, status: Session['status']) {
    await log.setStatus(sessionId, status)
    publish(sessionId, { kind: 'status', status })
  }

  /** Takes a turn's checkpoint and records it; a turn goes on without one if it can't. */
  async function takeCheckpoint(
    sessionId: string,
    workspace: WorkspaceRow,
    turnId: string,
    type: 'start' | 'end',
  ): Promise<void> {
    if (closing) return
    try {
      const folders = db.reads.listCheckouts(workspace.id).map((checkout) => checkout.folder)
      const event = await checkpoint?.({
        cwd: workspace.directoryPath,
        ...(folders.length > 0 && { folders }),
        sessionId,
        turnId,
        type,
      })
      if (event) await append(sessionId, [event])
    } catch (error) {
      console.error(`[sessions] ${type} checkpoint of turn ${turnId}:`, error)
    }
  }

  /**
   * Wraps up a finished turn: once its events are stored, the end checkpoint, then idle. The
   * session counts as running until then, so the next turn can't change files meanwhile.
   */
  async function endTurn(session: SessionRow, turnId: string | undefined, stoppedByUser = false) {
    await writes.get(session.id)
    const workspace = session.workspaceId ? db.reads.getWorkspace(session.workspaceId) : undefined
    const started = turnId === undefined ? undefined : startCheckpoints.get(turnId)
    if (turnId !== undefined && started && workspace) {
      startCheckpoints.delete(turnId)
      await started
      await takeCheckpoint(session.id, workspace, turnId, 'end')
    }
    // The log is read once, with the end checkpoint in it: a long chat's log is slow to read.
    const events = turnId === undefined ? [] : log.read(session.id)
    const turn = deriveTurns(events).find((t) => t.turnId === turnId)
    // Before the chat is idle, so nothing is sent into a limit meanwhile.
    if (turnId !== undefined && !stoppedByUser) {
      const limit = usageLimitOf(events, turnId)
      if (limit) await setUsageLimit(session.id, { ...limit, autoResume: false })
    }
    await setStatus(session.id, 'idle')
    if (turnId !== undefined) {
      const failed = turn?.outcome === 'failed'
      const limited = db.reads.getSession(session.id)?.usageLimit?.turnId === turnId
      usage?.turnFinished(
        chatRef(session),
        turnId,
        stoppedByUser ? 'stopped' : limited ? 'usageLimit' : failed ? 'error' : 'completed',
      )
    }
    // A finished turn is news: unread until the user looks (the chat's tab, and the sidebar).
    await db.write('updateSession', { id: session.id, unread: true })
    if (session.workspaceId) {
      await db.write('updateWorkspace', { id: session.workspaceId, lastActivityAt: Date.now() })
    }
    if (onTurnEnd && turn && session.workspaceId) {
      const { startIndex, endIndex } = turn
      onTurnEnd({
        workspaceId: session.workspaceId,
        sessionId: session.id,
        events: events.filter(
          ({ sessionIndex }) =>
            sessionIndex >= startIndex && (endIndex === null || sessionIndex <= endIndex),
        ),
      })
    }
  }

  /** Says how a turn ended, unless another has started since. */
  function announceEnd(sessionId: string, turnId: string) {
    if (closing || latestTurn.get(sessionId) !== turnId) return
    const turn = log.turns(sessionId).find((t) => t.turnId === turnId)
    if (!turn || turn.outcome === 'running') return
    onAttention?.({ sessionId, kind: turn.outcome === 'failed' ? 'failed' : 'finished' })
  }

  function runnerFor(session: SessionRow): Promise<AgentRunner> {
    const existing = runners.get(session.id)
    // A restart would stop what runs in the background: it waits, unless the sign-in failed.
    const waits = background.has(session.id) && !signInFailed.has(session.id)
    if (existing && stale.has(session.id) && !isBusy(session.status) && !waits) {
      signInFailed.delete(session.id)
      // Picks up new settings, such as an API key, by starting again (it resumes the session).
      stale.delete(session.id)
      runners.delete(session.id)
      void existing.then((runner) => runner.close()).catch(() => {})
    } else if (existing) {
      return existing
    }
    const home = homeOf(session)
    requireChatUnarchived(session)
    const resume = rewoundResume(log.read(session.id, { includeReverted: true }))
    // Once an extension has put words here, by a message or a tool of its, they stay. Only what
    // was stored since the last look is read; a rewind, which takes events back, starts a new
    // runner and so a new look.
    let extensionSpoke = false
    let lookedTo = -1
    const askBeforeWeb = () => {
      if (extensionSpoke) return true
      const since = log.read(session.id, { fromIndex: lookedTo + 1 })
      extensionSpoke = since.some(fromExtension)
      lookedTo = since.at(-1)?.sessionIndex ?? lookedTo
      return extensionSpoke
    }
    const created: Promise<AgentRunner> = createRunner(
      {
        session,
        cwd: home.cwd,
        ...(home.workspace && { workspace: home.workspace, repo: home.repo }),
        ...partIn(session, home),
        askBeforeWeb,
        ...(resume && { resume }),
      },
      {
        onOutput: ({ rawPayload, turnId, userMessageId }) => {
          if (dropped.has(created)) return
          // A runner that couldn't sign in starts again, to read the new login.
          if ((rawPayload as { error?: unknown } | null)?.error === 'authentication_failed') {
            stale.add(session.id)
            signInFailed.add(session.id)
          }
          for (const call of toolCalls(rawPayload)) {
            usage?.toolUsed(chatRef(session), turnId, call.name, call.id)
          }
          const uuid = (rawPayload as { uuid?: unknown } | null)?.uuid
          void append(session.id, [
            {
              type: 'agent',
              eventId: typeof uuid === 'string' ? uuid : randomUUID(),
              rawPayload,
              turnId,
              userMessageId,
            },
          ]).catch(() => {})
        },
        onStatus: (status, endedTurnId) => {
          if (status === 'idle' && !dropped.has(created)) {
            // A turn the user stopped is no news to them.
            const stoppedByUser = endedTurnId !== undefined && stopped.has(endedTurnId)
            abandonApprovals(session.id)
            const ended = endTurn(session, endedTurnId, stoppedByUser)
            keep(
              ending,
              session.id,
              ended.catch(() => {}),
            )
            void ended
              // Then the next queued message, if this was the turn that ran last.
              .then(async () => {
                if (!endedTurnId) return
                const more = await drain(session.id, endedTurnId)
                // With nothing more to send, the chat is the user's again.
                if (!more && !stoppedByUser) announceEnd(session.id, endedTurnId)
              })
              .catch((error) => console.error(`[sessions] after a turn in ${session.id}:`, error))
          }
        },
        // Claude carries on by itself (a background task finished): a turn like any other,
        // with checkpoints, usage and news when it ends, but no message of the user's.
        onTurnStarted: (turnId) => {
          if (dropped.has(created)) return undefined
          latestTurn.set(session.id, turnId)
          const current = db.reads.getSession(session.id)
          usage?.turnStarted(turnId, current?.model ?? session.model)
          void setStatus(session.id, 'running').catch(() => {})
          // As when a message starts a turn: the limit no longer holds the chat.
          if (current?.usageLimit) void setUsageLimit(session.id, null).catch(() => {})
          const workspace = session.workspaceId
            ? db.reads.getWorkspace(session.workspaceId)
            : undefined
          if (!checkpoint || !workspace) return undefined
          const writesAllowed = takeCheckpoint(session.id, workspace, turnId, 'start')
          startCheckpoints.set(turnId, writesAllowed)
          return writesAllowed
        },
        onBackgroundTasks: (tasks) => {
          if (!dropped.has(created)) setBackground(session.id, tasks)
        },
        onHarnessSessionId: (harnessSessionId) => {
          if (dropped.has(created)) return
          void db.write('updateSession', { id: session.id, harnessSessionId })
        },
        onDefaultModel: (model) => void saveDefaultModel(model).catch(() => {}),
        requestApproval: (request, signal) =>
          new Promise<ApprovalResponse>((resolve) => {
            const pending = approvals.get(session.id) ?? new Map()
            approvals.set(session.id, pending)
            // A question to the user isn't a tool being approved.
            const counted = request.kind !== 'question'
            const turnId = latestTurn.get(session.id)
            if (counted) usage?.approvalAsked(turnId, request.toolName)
            let settled = false
            // The user answered (updates the status), or it was abandoned (leaves it).
            const settle = (response: ApprovalResponse, answered: boolean) => {
              if (settled) return
              settled = true
              pending.delete(request.requestId)
              if (pending.size === 0 && approvals.get(session.id) === pending) {
                approvals.delete(session.id)
              }
              resolve(response)
              void approvalsChanged(session.id, answered).catch(() => {})
            }
            const abandon = () => settle(abandonedResponse(request.kind), false)
            pending.set(request.requestId, {
              request,
              abandon,
              answer: (response: ApprovalResponse) => {
                if (!settled && counted) {
                  usage?.approvalDecided(
                    chatRef(session),
                    turnId,
                    request.toolName,
                    approvalAnswer(response),
                  )
                }
                settle(response, true)
              },
            })
            // Claude Code gave up on it (the turn was stopped): it's abandoned.
            signal.addEventListener('abort', abandon)
            void approvalsChanged(session.id).catch(() => {})
            // Once, however many are waiting.
            if (!settled && pending.size === 1) {
              onAttention?.({ sessionId: session.id, kind: 'needs_input', request: request.kind })
            }
          }),
      },
    )
    runners.set(session.id, created)
    // A runner that couldn't start isn't kept, so the next send tries again.
    created.catch(() => runners.delete(session.id))
    return created
  }

  /** Throws for an archived workspace: nothing happens in its chats until it's back. */
  function requireUnarchived(workspaceId: string) {
    if (db.reads.getWorkspace(workspaceId)?.state === 'archived') {
      throw new ProtocolError('invalid_input', 'Unarchive the workspace first.')
    }
  }

  /** Throws for a chat whose workspace or change is archived. */
  function requireChatUnarchived(session: SessionRow) {
    if (session.workspaceId) return requireUnarchived(session.workspaceId)
    const change = session.changeId ? db.reads.getChange(session.changeId) : undefined
    if (change?.archivedAt != null) {
      throw new ProtocolError('invalid_input', 'Restore the change first.')
    }
  }

  /**
   * The workspace whose files a chat can change. A chat about a whole change has none: what
   * changes files (rewinding them, undoing a file) is refused for it.
   */
  function filesOf(session: SessionRow): string {
    if (session.workspaceId) return session.workspaceId
    throw new ProtocolError(
      'invalid_input',
      'This chat is about a whole change, so it has no files of its own to put back.',
    )
  }

  /** Where a chat works, and what with; throws when that's gone. */
  function homeOf(session: SessionRow): Home {
    if (session.workspaceId) {
      const workspace = db.reads.getWorkspace(session.workspaceId)
      const repo = workspace && db.reads.getRepo(workspace.repoId)
      if (!workspace || !repo) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      return { workspace, repo, cwd: workspace.directoryPath }
    }
    const change = session.changeId ? db.reads.getChange(session.changeId) : undefined
    if (!change || !changeFolder) {
      throw new ProtocolError('not_found', 'That change no longer exists.')
    }
    const cwd = changeFolder(change.id)
    mkdirSync(cwd, { recursive: true })
    return { change, cwd }
  }

  /**
   * A chat's part in a change: its coordinator, another chat of it, or the agent of one of its
   * workspaces once there are others. Nothing for a workspace on its own.
   */
  function partIn(
    session: SessionRow,
    home: Home,
  ): { change?: { id: string; role: ChangeChatRole } } {
    if (home.change) {
      const role = home.change.coordinatorSessionId === session.id ? 'coordinator' : 'context'
      return { change: { id: home.change.id, role } }
    }
    const { changeId } = home.workspace
    const live = db.reads.listChangeWorkspaces(changeId).filter((w) => w.archivedAt === null)
    return live.length > 1 ? { change: { id: changeId, role: 'workspace' } } : {}
  }

  /** What the first-message block and mentions are worked out from. */
  async function chatContext(session: SessionRow, home: Home): Promise<ChatContext> {
    if (home.workspace) return workspaceContext(db, home.workspace, home.repo, changeFolder)
    const role = home.change.coordinatorSessionId === session.id ? 'coordinator' : 'context'
    return changeChatContext(db, home.change, home.cwd, role)
  }

  /** Throws while git is mid-operation in the workspace's files. */
  async function requireWorkspaceGitIdle(workspaceId: string, before: string) {
    for (const checkout of checkoutsIn(workspaceId)) {
      await requireGitIdle(checkout.path, before)
    }
  }

  /** Throws while files can't safely change: a chat in the workspace is working. */
  function requireQuietWorkspace(workspaceId: string, except?: string) {
    if (db.reads.getWorkspace(workspaceId)?.state !== 'ready') {
      throw new ProtocolError('invalid_input', 'The workspace isn’t ready yet.')
    }
    if (restoring.has(workspaceId)) {
      throw new ProtocolError('invalid_input', 'Files are already being put back.')
    }
    const busy = db.reads
      .listSessions(workspaceId)
      .some((other) => other.id !== except && isBusy(other.status))
    if (busy) {
      throw new ProtocolError(
        'invalid_input',
        'A chat in this workspace is working. Stop it before changing files.',
      )
    }
  }

  const checkoutsIn = (workspaceId: string) => {
    const workspace = db.reads.getWorkspace(workspaceId)
    return workspace ? checkoutsOf(db, workspace) : []
  }

  /** Changes files in checkouts, after saving every one of them as it is. */
  async function changeFiles(
    session: SessionRow,
    why: 'rewind' | 'undo',
    checkouts: readonly Checkout[],
    change: (checkout: Checkout) => Promise<void>,
  ) {
    if (checkouts.length === 0) {
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    }
    let current: Checkout | undefined
    try {
      // Nothing is overwritten or removed that isn't saved first.
      const id = `session-${session.id}-before-${why}-${Date.now()}`
      for (const checkout of checkouts) {
        current = checkout
        await saveCheckpoint(checkout.path, id)
      }
      console.log(`[sessions] saved ${id} before changing files`)
      for (const checkout of checkouts) {
        current = checkout
        await change(checkout)
      }
    } catch (error) {
      if (!(error instanceof CheckpointError)) throw error
      const message = `The files couldn’t be put back. ${error.message}`
      throw new ProtocolError('invalid_input', current ? about(current, message) : message)
    }
  }

  /**
   * Stops a session's agent and forgets it: its turn is wrapped up, then anything more it
   * says is ignored. The next message starts a new one.
   */
  async function dropRunner(sessionId: string) {
    const created = runners.get(sessionId)
    // A turn stopped this way doesn't send what's queued.
    const turn = latestTurn.get(sessionId)
    const status = db.reads.getSession(sessionId)?.status
    if (turn && status && isBusy(status)) stopped.add(turn)
    abandonApprovals(sessionId)
    runners.delete(sessionId)
    stale.delete(sessionId)
    signInFailed.delete(sessionId)
    const runner = await created?.catch(() => undefined)
    runner?.close()
    await ending.get(sessionId)
    if (created) dropped.add(created)
    setBackground(sessionId, [])
    await writes.get(sessionId)
  }

  /** A closed chat that's sent something is open again, where the user can see it. */
  async function reopenIfClosed(session: SessionRow) {
    if (session.closedAt !== null) {
      await db.write('updateSession', { id: session.id, closedAt: null })
    }
  }

  /** The session's queue, or an error if `id` isn't in it. */
  function queuedMessage(sessionId: string, id: string) {
    if (!db.reads.getSession(sessionId)) {
      throw new ProtocolError('not_found', 'That session no longer exists.')
    }
    const queue = pendingMessages(log.read(sessionId))
    const message = queue.find((m) => m.id === id)
    if (!message) throw new ProtocolError('invalid_input', 'That message is no longer queued.')
    return { queue, message }
  }

  async function setQueuePaused(sessionId: string, paused: boolean) {
    await db.write('updateSession', { id: sessionId, queuePaused: paused })
    publish(sessionId, { kind: 'queue', paused })
  }

  async function setUsageLimit(sessionId: string, limit: UsageLimit | null) {
    await db.write('updateSession', { id: sessionId, usageLimit: limit })
    publish(sessionId, { kind: 'usageLimit', limit })
  }

  /** A chat that won't be looked at (closed, or archived) doesn't carry on by itself. */
  async function unschedule(sessionId: string) {
    const limit = db.reads.getSession(sessionId)?.usageLimit
    if (limit?.autoResume) await setUsageLimit(sessionId, { ...limit, autoResume: false })
  }

  /**
   * Whether a message is held by the chat's usage limit. Once it has reset, with nothing
   * waiting and nothing due to carry on by itself, a new message goes ahead.
   */
  function heldByLimit(session: SessionRow): boolean {
    const limit = session.usageLimit
    if (!limit) return false
    if (limit.autoResume || limit.resetsAt === undefined || limit.resetsAt > Date.now()) return true
    return pendingMessages(log.read(session.id)).length > 0
  }

  /** A pause is about the messages waiting: it ends with the last of them. */
  async function unpauseEmptyQueue(sessionId: string) {
    if (!db.reads.getSession(sessionId)?.queuePaused) return
    if (pendingMessages(log.read(sessionId)).length === 0) await setQueuePaused(sessionId, false)
  }

  /** What the agent is given for a message with files or mentions, steered into a turn. */
  async function steeredPrompt(
    sessionId: string,
    message: string,
    attachments: MessageAttachment[] | undefined,
    fromUser: boolean,
    /** What the message's words mention, if that has been looked up already. */
    typed: ExtensionMention[] | undefined,
  ): Promise<string> {
    const session = db.reads.getSession(sessionId)
    let home: Home
    try {
      if (!session) return message
      home = homeOf(session)
    } catch {
      return message
    }
    const { prompt } = await enrichMessage({
      message,
      first: false,
      workspace: await chatContext(session, home),
      attachments,
      template: artifactTemplate,
      ...(fromUser && home.workspace && mentionsIn(home.workspace.id)),
      // Not looked for a second time.
      ...(typed && { typedMentions: async () => typed }),
    })
    return prompt
  }

  /**
   * What fetches the things a message mentions from extensions: for the user's own messages.
   * An agent's or an extension's doesn't make an extension fetch anything.
   */
  const mentionsIn = (workspaceId: string) => ({
    extensionMention:
      extensionMention &&
      ((mention: ExtensionMention, typed?: boolean) =>
        extensionMention(workspaceId, mention, typed)),
    typedMentions: typedMentions && ((text: string) => typedMentions(workspaceId, text)),
  })

  /** Records a queued message's new text or place (a later `queued` event with its id). */
  async function requeue(
    sessionId: string,
    message: {
      id: string
      message: string
      model?: string
      effort?: EffortLevel
      planMode?: boolean
      attachments?: MessageAttachment[]
      senderSessionId?: string
      senderExtension?: string
    },
    position: number,
  ) {
    const { id, model, effort, planMode, attachments, senderSessionId, senderExtension } = message
    await append(sessionId, [
      {
        type: 'userMessage',
        eventId: randomUUID(),
        id,
        message: message.message,
        state: 'queued',
        position,
        ...(model && { model }),
        ...(effort && { effort }),
        ...(planMode && { planMode }),
        ...(attachments && { attachments }),
        ...(senderSessionId && { senderSessionId }),
        ...(senderExtension && { senderExtension }),
      },
    ])
  }

  /**
   * After a turn ends: sends the first queued message that isn't held, as
   * a new turn. An end that isn't the latest turn's is stale and ignored, so one ending never
   * sends twice; a turn the user stopped sends nothing, and neither does a paused queue. If a
   * message can't be sent it stays queued and the next one is tried.
   */
  function drain(sessionId: string, endedTurnId?: string): Promise<boolean> {
    // One at a time per session, so two drains can't both send the same message.
    const previous = draining.get(sessionId) ?? Promise.resolve(false)
    const next = previous.catch(() => false).then(() => drainNow(sessionId, endedTurnId))
    keep(draining, sessionId, next)
    return next
  }

  async function drainNow(sessionId: string, endedTurnId?: string): Promise<boolean> {
    if (rewinding.has(sessionId)) return false
    if (endedTurnId !== undefined && latestTurn.get(sessionId) !== endedTurnId) return false
    if (endedTurnId !== undefined && stopped.delete(endedTurnId)) return false
    const session = db.reads.getSession(sessionId)
    if (!session || session.queuePaused || session.usageLimit || isBusy(session.status)) {
      return false
    }
    // A closed chat's queue waits for it to be opened again.
    if (session.closedAt !== null) return false
    if (session.workspaceId && db.reads.getWorkspace(session.workspaceId)?.state !== 'ready') {
      return false
    }
    const events = log.read(sessionId)
    // What's queued would only fail too: it waits for a turn that gets through.
    if (endedTurnId !== undefined && signInFailureOf(events)) return false
    for (const next of pendingMessages(events)) {
      if (held.has(next.id)) continue
      try {
        await service.send(
          sessionId,
          {
            message: next.message,
            model: next.model,
            effort: next.effort,
            planMode: next.planMode,
            attachments: next.attachments,
            senderSessionId: next.senderSessionId,
            senderExtension: next.senderExtension,
          },
          next.id,
        )
        return true
      } catch (error) {
        console.error(`[sessions] couldn’t send queued message ${next.id}:`, error)
      }
    }
    return false
  }

  /** Runs `send` after the session's earlier sends have finished. */
  function inTurn<T>(sessionId: string, send: () => Promise<T>): Promise<T> {
    const previous = sending.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(send)
    keep(sending, sessionId, next)
    return next
  }

  const service = {
    /** A workspace's chats, oldest first, closed ones among them. */
    list(workspaceId: string): Session[] {
      return db.reads.listSessions(workspaceId).map(toSession)
    },

    /**
     * Closes a chat: its agent stops and its tab goes, with its messages kept. With
     * `discard`, a chat nothing was said in is removed altogether.
     */
    async close(sessionId: string, { discard = false }: { discard?: boolean } = {}) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      if (rewinding.has(sessionId)) {
        throw new ProtocolError('invalid_input', 'The chat is being rewound. Try again shortly.')
      }
      await dropRunner(sessionId)
      const status = db.reads.getSession(sessionId)?.status
      if (status && isBusy(status)) await setStatus(sessionId, 'idle')
      if (discard && log.read(sessionId, { includeReverted: true }).length === 0) {
        await db.write('deleteSession', { id: sessionId })
        forgetTurn(sessionId)
        return
      }
      await unschedule(sessionId)
      await db.write('updateSession', { id: sessionId, closedAt: Date.now(), unread: false })
      forgetTurn(sessionId)
    },

    async reopen(sessionId: string) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      await reopenIfClosed(session)
    },

    async markViewed(sessionId: string) {
      if (db.reads.getSession(sessionId)?.unread) {
        await db.write('updateSession', { id: sessionId, unread: false })
      }
    },

    async create(
      workspaceId: string,
      {
        id,
        title,
        model,
        agent,
      }: { id?: string; title?: string; model?: string; agent?: AgentType } = {},
    ): Promise<Session> {
      if (!db.reads.getWorkspace(workspaceId)) {
        throw new ProtocolError('not_found', 'That workspace no longer exists.')
      }
      requireUnarchived(workspaceId)
      const made = await db.write('createSession', {
        workspaceId,
        agentType: agent ?? newChatAgent(),
        ...(id && { id }),
        ...(title && { title }),
        ...(model && { model }),
      })
      usage?.chatStarted(chatRef(made), made.model)
      return toSession(made)
    },

    /**
     * The change's coordinator: the chat that talks to its workspaces' agents, made the first
     * time it's asked for.
     */
    async coordinator(changeId: string, { agent }: { agent?: AgentType } = {}): Promise<Session> {
      const change = db.reads.getChange(changeId)
      if (!change) throw new ProtocolError('not_found', 'That change no longer exists.')
      const existing =
        change.coordinatorSessionId && db.reads.getSession(change.coordinatorSessionId)
      if (existing) return toSession(existing)
      const made = await service.createChat(changeId, { title: 'Coordinator', agent })
      await db.write('updateChange', { id: changeId, coordinatorSessionId: made.id })
      return made
    },

    /** A chat about a whole change, working in the change's own folder. */
    async createChat(
      changeId: string,
      { title, model, agent }: { title?: string; model?: string; agent?: AgentType } = {},
    ): Promise<Session> {
      const change = db.reads.getChange(changeId)
      if (!change) throw new ProtocolError('not_found', 'That change no longer exists.')
      if (change.archivedAt !== null) {
        throw new ProtocolError('invalid_input', 'Restore the change first.')
      }
      const made = await db.write('createSession', {
        changeId,
        agentType: agent ?? newChatAgent(),
        ...(title && { title }),
        ...(model && { model }),
      })
      usage?.chatStarted(chatRef(made), made.model)
      return toSession(made)
    },

    /** Gives a chat nothing has been said in the other agent; a chat keeps its agent after. */
    async setAgent(sessionId: string, agent: AgentType): Promise<Session> {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That chat no longer exists.')
      if (session.agentType === agent) return toSession(session)
      if (
        runners.has(sessionId) ||
        log.read(sessionId, { types: ['userMessage'] }).some((e) => e.type === 'userMessage')
      ) {
        throw new ProtocolError('invalid_input', 'A chat keeps the agent it started with.')
      }
      const updated = await db.write('updateSession', { id: sessionId, agentType: agent })
      return toSession(updated ?? session)
    },

    /**
     * What to send a chat's first message with when whoever sends it names nothing: a pull
     * request action, an agent or an extension. Empty once something has been said.
     */
    openingChoice(sessionId: string): ChatChoice {
      const events = log.read(sessionId, { types: ['userMessage'] })
      if (events.some((e) => e.type === 'userMessage')) return {}
      const session = db.reads.getSession(sessionId)
      // The model setting belongs to the agent new chats start with: another agent's chat
      // starts with its own default.
      const forNew = newChatChoice(
        session?.agentType === newChatAgent()
          ? db.reads.getSetting(NEW_CHAT_MODEL_SETTING)
          : undefined,
        db.reads.getSetting(NEW_CHAT_EFFORT_SETTING),
      )
      return chatChoice(events, session?.model, forNew)
    },

    /**
     * Sends a message. Idle, it starts a turn; while a turn runs it queues or steers (`mode`,
     * or the "Follow-up behavior" setting).
     */
    async send(
      sessionId: string,
      {
        message,
        model,
        effort,
        mode,
        planMode,
        attachments,
        id,
        senderSessionId,
        senderExtension,
      }: {
        message: string
        model?: string
        effort?: EffortLevel
        mode?: FollowUpMode
        planMode?: boolean
        attachments?: MessageAttachment[]
        /** The message's id, chosen by the caller (an agent's SendSessionMessage). */
        id?: string
        /** Another agent's session sent it. */
        senderSessionId?: string
        /** An extension sent it: its package name. */
        senderExtension?: string
      },
      /** A queued message being sent now: its `sent` event shares the queued one's id. */
      queuedId?: string,
      /** Carrying on after a usage limit: sent although the limit is still on the chat. */
      { resume = false }: { resume?: boolean } = {},
    ): Promise<{ userMessageId: string; turnId?: string; state: 'sent' | 'queued' }> {
      // One at a time: fetching what a message mentions takes a while, and another sent
      // meanwhile must find this one's turn running.
      return inTurn(sessionId, async () => {
        // A turn that's ending still shows as busy: a queued message waits for it to finish.
        if (queuedId) await ending.get(sessionId)
        const session = db.reads.getSession(sessionId)
        if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
        if (
          rewinding.has(sessionId) ||
          (session.workspaceId !== null && restoring.has(session.workspaceId))
        ) {
          throw new ProtocolError(
            'invalid_input',
            'Files are being put back. Try again in a moment.',
          )
        }
        requireChatUnarchived(session)
        await reopenIfClosed(session)
        // Still being set up: it waits for setup, like the workspace's first message. A usage
        // limit holds it too, until the chat carries on.
        const setup = session.workspaceId
          ? db.reads.getWorkspace(session.workspaceId)?.state
          : 'ready'
        const waitsForSetup = setup === 'initializing' || setup === 'setting_up'
        const limited = !resume && !isBusy(session.status) && heldByLimit(session)
        if (!queuedId && (waitsForSetup || limited)) {
          const queued = await service.queue(sessionId, {
            message,
            model,
            effort,
            planMode,
            attachments,
            id,
            senderSessionId,
            senderExtension,
          })
          return { ...queued, state: 'queued' }
        }
        /** The chat is busy: the message joins the turn under way, or waits for it to end. */
        const whileBusy = async (): Promise<{
          userMessageId: string
          turnId?: string
          state: 'sent' | 'queued'
        }> => {
          // A queued message never starts a second turn: it stays where it is.
          if (queuedId) return { userMessageId: queuedId, state: 'queued' }
          const chosen = mode ?? db.reads.getSetting(FOLLOW_UP_SETTING)
          if (chosen === 'steer') {
            const steered = await service.steer(
              sessionId,
              { message, model, effort, attachments, senderSessionId, senderExtension },
              id,
            )
            if (steered) return { ...steered, state: 'sent' }
          }
          // Waits for the turn to end, behind anything queued before it.
          const queued = await service.queue(sessionId, {
            message,
            model,
            effort,
            planMode,
            attachments,
            id,
            senderSessionId,
            senderExtension,
          })
          // The turn may have ended (and drained an empty queue) while this was stored.
          void drain(sessionId).catch(() => {})
          return { ...queued, state: 'queued' }
        }
        if (isBusy(session.status)) return whileBusy()
        const home = homeOf(session)
        const { workspace, repo } = home
        if (workspace && workspace.state !== 'ready') {
          throw new ProtocolError('invalid_input', 'The workspace isn’t ready yet.')
        }
        // The agent sees the message with its context; the log keeps it as typed.
        const events = log.read(sessionId)
        const lastSent = events.findLast(
          (event) => event.type === 'userMessage' && event.state === 'sent',
        )
        const first = !lastSent
        // The agent knows nothing of the workspace at the start, or once it has cleared.
        const unaware =
          first || (lastSent?.type === 'userMessage' && clearsConversation(lastSent.message))
        // A change's chat has no one repository: the user's general prompt alone.
        const general = db.reads.getSetting(GENERAL_PROMPT_SETTING)
        const preferences = repo ? repoPrompt(repo.prompts, 'general', general) : general
        const enriched = await enrichMessage({
          message,
          first: unaware,
          workspace: await chatContext(session, home),
          preferences,
          attachments,
          revertedFiles: revertedSinceLastMessage(events),
          template: artifactTemplate,
          ...(!senderSessionId && !senderExtension && workspace && mentionsIn(workspace.id)),
        })
        // A turn that just ended finishes first (a queued message can be promoted meanwhile).
        await ending.get(sessionId)
        // Starts the agent first: if it can't run, the message isn't stored.
        const runner = await runnerFor(session)
        // Claude started a turn by itself meanwhile (a background task finished): this message
        // is one sent to a busy chat. From here to the runner nothing is awaited, so that
        // can't happen after this look.
        if (runner.status === 'working') return whileBusy()
        // A turn is starting, whoever asked for it: the limit no longer holds the chat.
        const unlimited = db.reads.getSession(sessionId)?.usageLimit
          ? setUsageLimit(sessionId, null)
          : undefined
        const turnId = randomUUID()
        const userMessageId = queuedId ?? id ?? randomUUID()
        const sentEvent = {
          type: 'userMessage',
          eventId: randomUUID(),
          id: userMessageId,
          message,
          state: 'sent',
          turnId,
          ...(model && { model }),
          ...(effort && { effort }),
          ...(planMode && { planMode }),
          ...(attachments && { attachments }),
          ...(senderSessionId && { senderSessionId }),
          ...(senderExtension && { senderExtension }),
        }
        // Checked now: the agent starts before it's stored, and mustn't run what can't be.
        const checked = SessionEvent.safeParse(sentEvent)
        if (!checked.success) {
          throw new ProtocolError(
            'invalid_input',
            `The message can’t be stored: ${checked.error.issues[0]?.message}`,
          )
        }
        latestTurn.set(sessionId, turnId)
        held.delete(userMessageId)
        // Started in order, awaited once the turn is under way.
        const stored = append(sessionId, [sentEvent])
        // One that was queued was counted when it was.
        if (!queuedId) {
          usage?.messageSent(chatRef(session), {
            source: sender({ senderSessionId, senderExtension }),
            mode: 'normal',
            planMode: !!planMode,
          })
        }
        usage?.turnStarted(turnId, model ?? session.model)
        const running = setStatus(sessionId, 'running')
        // The user is here, so this activity is seen.
        const now = Date.now()
        const seen =
          workspace &&
          db.write('updateWorkspace', { id: workspace.id, lastActivityAt: now, lastViewedAt: now })
        // The session shows the model its latest turn asked for.
        const shown =
          model && model !== session.model
            ? db.write('updateSession', { id: sessionId, model })
            : undefined
        // The turn starts now; its tools wait for the checkpoint before changing anything.
        let writesAllowed: Promise<void> | undefined
        if (checkpoint && workspace) {
          writesAllowed = takeCheckpoint(sessionId, workspace, turnId, 'start')
          startCheckpoints.set(turnId, writesAllowed)
        }
        const images =
          session.agentType === 'copilot' ? imageAttachments(attachments, home.cwd) : []
        runner.send({
          turnId,
          userMessageId,
          ...enriched,
          ...(images.length && { images }),
          model,
          effort,
          planMode,
          writesAllowed,
        })
        await Promise.all([unlimited, stored, running, seen, shown])
        // Names the workspace's branch and chat; a change's chat keeps its name.
        if (first && workspace) {
          onFirstMessage?.({ session, workspace, repo, message: displayMessage(message) })
        }
        return { userMessageId, turnId, state: 'sent' }
      })
    },

    /**
     * Adds a message to the running turn; it's stored as `sent` in
     * that turn. Undefined when no turn is running: the caller starts or queues one instead.
     */
    async steer(
      sessionId: string,
      {
        message,
        model,
        effort,
        attachments,
        senderSessionId,
        senderExtension,
      }: {
        message: string
        model?: string
        effort?: EffortLevel
        attachments?: MessageAttachment[]
        senderSessionId?: string
        senderExtension?: string
      },
      id: string = randomUUID(),
      /** A queued message joining the turn: it was counted when it was queued. */
      { wasQueued = false }: { wasQueued?: boolean } = {},
    ): Promise<{ userMessageId: string; turnId: string } | undefined> {
      // Claude Code only runs a command at the start of a turn: it waits for one of its own.
      if (leadingCommand(message)) return undefined
      const runner = await runners.get(sessionId)?.catch(() => undefined)
      const fromUser = !senderSessionId && !senderExtension
      // Files and mentions need naming; anything else goes in as typed.
      const workspaceId = db.reads.getSession(sessionId)?.workspaceId
      const named = message.includes('⟦')
      // With mentions in it, enriching looks for typed ones itself, outside them.
      const typed =
        fromUser && !named && workspaceId ? await typedMentions?.(workspaceId, message) : undefined
      const prompt =
        attachments || named || typed?.length
          ? await steeredPrompt(sessionId, message, attachments, fromUser, typed)
          : message
      const turnId = runner?.steer({ userMessageId: id, prompt })
      if (!turnId) return undefined
      held.delete(id)
      await append(sessionId, [
        {
          type: 'userMessage',
          eventId: randomUUID(),
          id,
          message,
          state: 'sent',
          turnId,
          steered: true,
          ...(model && { model }),
          ...(effort && { effort }),
          ...(attachments && { attachments }),
          ...(senderSessionId && { senderSessionId }),
          ...(senderExtension && { senderExtension }),
        },
      ])
      const steered = db.reads.getSession(sessionId)
      if (steered && !wasQueued) {
        usage?.messageSent(chatRef(steered), {
          source: sender({ senderSessionId, senderExtension }),
          mode: 'steer',
          planMode: false,
        })
      }
      return { userMessageId: id, turnId }
    },

    async editQueued(sessionId: string, id: string, text: string) {
      const { message } = queuedMessage(sessionId, id)
      // Rewritten by the user, it's theirs.
      const { senderSessionId: _s, senderExtension: _e, ...rest } = message
      await requeue(sessionId, { ...rest, message: text }, message.position)
    },

    async moveQueued(sessionId: string, id: string, before: string | undefined) {
      const { queue, message } = queuedMessage(sessionId, id)
      await requeue(sessionId, message, queuePosition(queue, id, before))
    },

    async cancelQueued(sessionId: string, id: string) {
      const { message } = queuedMessage(sessionId, id)
      held.delete(id)
      await append(sessionId, [
        {
          type: 'userMessage',
          eventId: randomUUID(),
          id,
          message: message.message,
          state: 'cancelled',
        },
      ])
      await unpauseEmptyQueue(sessionId)
    },

    /**
     * Rewinds to just before a message that started a turn: stops the agent,
     * puts the files back if asked (saving them first), and reverts the message and all after
     * it. The next message carries the conversation on from there.
     */
    async rewind(
      sessionId: string,
      userMessageId: string,
      { resetFiles }: { resetFiles: boolean },
    ): Promise<{ message: string; attachments?: MessageAttachment[] }> {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      // Copilot has no way to continue a conversation from an earlier point.
      if (session.agentType !== 'claude') {
        throw new ProtocolError(
          'invalid_input',
          'Rewinding isn’t available in chats with this agent yet.',
        )
      }
      // Checked before anything is stopped.
      const files = resetFiles ? filesOf(session) : undefined
      if (files) await requireWorkspaceGitIdle(files, 'resetting its files')
      const events = log.read(sessionId, { types: ['userMessage', 'checkpointCreated'] })
      const target = events.find(
        (e) => e.type === 'userMessage' && e.state === 'sent' && e.id === userMessageId,
      )
      if (target?.type !== 'userMessage' || !target.turnId || target.steered) {
        throw new ProtocolError('invalid_input', 'The chat can’t be rewound to that message.')
      }
      if (rewinding.has(sessionId)) {
        throw new ProtocolError('invalid_input', 'The chat is already being rewound.')
      }
      const start = events.find(
        (e) =>
          e.type === 'checkpointCreated' &&
          e.turnId === target.turnId &&
          e.checkpointType === 'start',
      )
      const checkpointId = start?.type === 'checkpointCreated' ? start.checkpointId : undefined
      if (resetFiles && !checkpointId) {
        throw new ProtocolError(
          'invalid_input',
          'The files from before that message weren’t saved. Rewind without resetting files.',
        )
      }
      if (files) requireQuietWorkspace(files, sessionId)
      rewinding.add(sessionId)
      if (files) restoring.add(files)
      try {
        await dropRunner(sessionId)
        if (files && checkpointId) {
          const checkouts = checkoutsIn(files)
          // All are there before any is changed.
          for (const checkout of checkouts) {
            await checkpointTree(checkout.path, checkpointId).catch((error) => {
              if (!(error instanceof CheckpointError)) throw error
              throw new ProtocolError(
                'invalid_input',
                about(checkout, `The files couldn’t be put back. ${error.message}`),
              )
            })
          }
          await changeFiles(session, 'rewind', checkouts, (checkout) =>
            restoreCheckpoint(checkout.path, checkpointId),
          )
        }
        // The message, everything after it, and the messages that were queued among those.
        const after = log.read(sessionId, { fromIndex: target.sessionIndex })
        const messages = new Set(after.flatMap((e) => (e.type === 'userMessage' ? [e.id] : [])))
        const queuedBefore = log
          .read(sessionId, { types: ['userMessage'] })
          .filter(
            (e) =>
              e.type === 'userMessage' &&
              e.sessionIndex < target.sessionIndex &&
              messages.has(e.id),
          )
        const indexes = [...queuedBefore, ...after].map((e) => e.sessionIndex)
        const { revertedAt } = await db.write('revertSessionEvents', { sessionId, indexes })
        publish(sessionId, {
          kind: 'reverted',
          events: indexes.map((sessionIndex) => ({ sessionIndex, revertedAt })),
        })
        await setStatus(sessionId, 'idle')
        // The turn a limit stopped may be gone.
        const limit = db.reads.getSession(sessionId)?.usageLimit
        if (limit && !log.turns(sessionId).some((turn) => turn.turnId === limit.turnId)) {
          await setUsageLimit(sessionId, null)
        }
        return {
          message: target.message,
          ...(target.attachments && { attachments: target.attachments }),
        }
      } finally {
        rewinding.delete(sessionId)
        if (files) restoring.delete(files)
      }
    },

    /**
     * Puts one file back as it was before a turn changed it, saving the
     * files first, and records it so the agent hears with the next message.
     */
    async undoFileChanges(sessionId: string, turnId: string, path: string) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      const checkpoints = log
        .read(sessionId, { types: ['checkpointCreated'] })
        .flatMap((e) => (e.type === 'checkpointCreated' && e.turnId === turnId ? [e] : []))
      const start = checkpoints.find((e) => e.checkpointType === 'start')?.checkpointId
      const change = checkpoints
        .find((e) => e.checkpointType === 'end')
        ?.diff?.find((file) => file.path === path)
      if (!start || !change) {
        throw new ProtocolError('invalid_input', 'That turn’s change to the file wasn’t saved.')
      }
      const files = filesOf(session)
      await requireWorkspaceGitIdle(files, 'undoing changes')
      requireQuietWorkspace(files)
      restoring.add(files)
      try {
        const checkouts = checkoutsIn(files)
        const found = requireCheckout(checkouts, path)
        const old = change.oldPath && requireCheckout(checkouts, change.oldPath).path
        const paths = old ? [found.path, old] : [found.path]
        await changeFiles(session, 'undo', [found.checkout], (checkout) =>
          restorePaths(checkout.path, start, paths),
        )
        const reverted: FileReverted = {
          type: 'system',
          subtype: FILE_REVERTED_SUBTYPE,
          path,
          reverted_turn_id: turnId,
        }
        await append(sessionId, [
          { type: 'agent', eventId: randomUUID(), rawPayload: { ...reverted } },
        ])
      } finally {
        restoring.delete(files)
      }
    },

    /** The user's answer to a pending approval, plan or question. */
    resolveApproval(sessionId: string, requestId: string, response: ApprovalResponse) {
      const entry = approvals.get(sessionId)?.get(requestId)
      if (!entry) throw new ProtocolError('invalid_input', 'That request is no longer pending.')
      if (entry.request.kind !== response.kind) {
        throw new ProtocolError(
          'invalid_input',
          `That request needs a ${entry.request.kind} answer.`,
        )
      }
      entry.answer(response)
    },

    /**
     * Promotes a queued message: steers it into the running turn, or sends it now. No
     * `turnId` when the chat is busy with a turn it can't join: it stays queued.
     */
    async steerQueued(sessionId: string, id: string): Promise<{ turnId?: string }> {
      const { message } = queuedMessage(sessionId, id)
      const status = db.reads.getSession(sessionId)?.status
      if (status && isBusy(status) && leadingCommand(message.message)) {
        throw new ProtocolError('invalid_input', 'A command can’t join a running turn.')
      }
      const steered = await service.steer(sessionId, message, id, { wasQueued: true })
      const turnId = steered?.turnId ?? (await service.send(sessionId, message, id)).turnId
      await unpauseEmptyQueue(sessionId)
      return { turnId }
    },

    async pauseQueue(sessionId: string, paused: boolean) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      if (paused && pendingMessages(log.read(sessionId)).length === 0) return
      await setQueuePaused(sessionId, paused)
      if (!paused) await drain(sessionId)
    },

    /**
     * Carries on the turn a usage limit stopped, as it was asked for (with `model` if given).
     * Anything held then sends as usual.
     */
    async resumeAfterLimit(sessionId: string, { model }: { model?: string } = {}) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      const limit = session.usageLimit
      if (!limit || resuming.has(sessionId)) return
      if (isBusy(session.status)) {
        throw new ProtocolError('invalid_input', 'The chat is already working.')
      }
      resuming.add(sessionId)
      try {
        const events = log.read(sessionId)
        const stoppedTurn = events.find(
          (e) => e.type === 'userMessage' && e.state === 'sent' && e.turnId === limit.turnId,
        )
        const asked = stoppedTurn?.type === 'userMessage' ? stoppedTurn : undefined
        const planMode = asked?.planMode && !planApprovedIn(events, limit.turnId)
        await service.send(
          sessionId,
          {
            message: RESUME_MESSAGE,
            model: model ?? asked?.model,
            effort: asked?.effort,
            // Still unplanned: an extension's request stays one, to be planned first.
            ...(planMode && { planMode, senderExtension: asked.senderExtension }),
          },
          undefined,
          { resume: true },
        )
      } finally {
        resuming.delete(sessionId)
      }
    },

    /**
     * Tries the turn a sign-in failure stopped again, as it was asked (with `model` if
     * given). If Claude had started on it, it's asked to carry on instead.
     */
    async retryAfterSignIn(sessionId: string, { model }: { model?: string } = {}) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      if (isBusy(session.status) || resuming.has(sessionId)) {
        throw new ProtocolError('invalid_input', 'The chat is already working.')
      }
      const events = log.read(sessionId)
      const failure = signInFailureOf(events)
      if (!failure) return
      const asked = events
        .filter((e) => e.type === 'userMessage')
        .find((e) => e.state === 'sent' && !e.steered && e.turnId === failure.turnId)
      if (!asked) return
      const planMode = asked.planMode && !planApprovedIn(events, failure.turnId)
      resuming.add(sessionId)
      try {
        await service.send(sessionId, {
          message: failure.worked ? RESUME_MESSAGE : asked.message,
          model: model ?? asked.model,
          effort: asked.effort,
          ...(planMode && { planMode }),
          ...((planMode || !failure.worked) && {
            senderExtension: asked.senderExtension,
            senderSessionId: asked.senderSessionId,
          }),
          ...(!failure.worked && { attachments: asked.attachments }),
        })
      } finally {
        resuming.delete(sessionId)
      }
    },

    async scheduleLimitResume(sessionId: string, scheduled: boolean) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      const limit = session.usageLimit
      if (!limit) throw new ProtocolError('invalid_input', 'The chat isn’t held by a usage limit.')
      if (scheduled && limit.resetsAt === undefined) {
        throw new ProtocolError('invalid_input', 'Claude didn’t say when this limit resets.')
      }
      await setUsageLimit(sessionId, { ...limit, autoResume: scheduled })
    },

    async dismissLimit(sessionId: string) {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      if (!session.usageLimit) return
      // What was held doesn't send by surprise: the user resumes the queue.
      if (pendingMessages(log.read(sessionId)).length > 0) await setQueuePaused(sessionId, true)
      await setUsageLimit(sessionId, null)
    },

    /** Carries on the chats asked to, whose usage limit has reset. */
    async resumeDueLimits(now = Date.now()): Promise<void> {
      for (const session of db.reads.sessionsWithUsageLimit()) {
        const limit = session.usageLimit
        if (!limit?.autoResume || limit.resetsAt === undefined) continue
        if (limit.resetsAt + LIMIT_GRACE_MS > now || closing) continue
        try {
          await service.resumeAfterLimit(session.id)
        } catch (error) {
          console.error(`[sessions] couldn’t carry on ${session.id} after its limit:`, error)
          // Left for the user, rather than tried over and over.
          await unschedule(session.id)
        }
      }
    },

    /**
     * Watches for limits resetting. By the clock on an interval, not one long timer, which
     * wouldn't count time the Mac was asleep.
     */
    watchUsageLimits(): void {
      limitTimer ??= setInterval(() => {
        void service
          .resumeDueLimits()
          .catch((error) => console.error('[sessions] usage limits:', error))
      }, LIMIT_CHECK_MS)
      limitTimer.unref?.()
    },

    /** Holds a queued message while it's edited; releasing it sends it if nothing runs. */
    async holdQueued(sessionId: string, id: string, hold: boolean) {
      queuedMessage(sessionId, id)
      if (hold) held.add(id)
      else {
        held.delete(id)
        await drain(sessionId)
      }
    },

    /**
     * Stores a message to send later (a new workspace's first message, sent once setup ends).
     * It shows as queued until `sendQueued` sends it.
     */
    async queue(
      sessionId: string,
      {
        message,
        model,
        effort,
        planMode,
        attachments,
        id,
        senderSessionId,
        senderExtension,
      }: {
        message: string
        model?: string
        effort?: EffortLevel
        planMode?: boolean
        attachments?: MessageAttachment[]
        id?: string
        senderSessionId?: string
        senderExtension?: string
      },
    ): Promise<{ userMessageId: string }> {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      requireChatUnarchived(session)
      await reopenIfClosed(session)
      const userMessageId = id ?? randomUUID()
      await append(sessionId, [
        {
          type: 'userMessage',
          eventId: randomUUID(),
          id: userMessageId,
          message,
          state: 'queued',
          ...(model && { model }),
          ...(effort && { effort }),
          ...(planMode && { planMode }),
          ...(attachments && { attachments }),
          ...(senderSessionId && { senderSessionId }),
          ...(senderExtension && { senderExtension }),
        },
      ])
      usage?.messageSent(chatRef(session), {
        source: sender({ senderSessionId, senderExtension }),
        mode: 'queue',
        planMode: !!planMode,
      })
      return { userMessageId }
    },

    /**
     * Sends each idle session's oldest queued message in a workspace that is now ready. Returns
     * how many were sent; one that can't be sent (no agent) stays queued.
     */
    async sendQueued(workspaceId: string): Promise<number> {
      let sent = 0
      for (const session of db.reads.listSessions(workspaceId)) {
        if (await drain(session.id)) sent++
      }
      return sent
    },

    /** Stops the running turn; anything queued then waits until the user sends it. */
    async interrupt(sessionId: string) {
      const turnId = latestTurn.get(sessionId)
      const status = db.reads.getSession(sessionId)?.status
      if (turnId && status && isBusy(status)) stopped.add(turnId)
      // Pending approvals are abandoned on cancel.
      abandonApprovals(sessionId)
      await (await runners.get(sessionId))?.interrupt()
    },

    /**
     * Stored events after `afterIndex`, then each new one, and status changes: one place to
     * replay and stream, so a subscriber sees no gap and no repeat.
     */
    subscribe(
      sessionId: string,
      afterIndex: number,
      listener: (item: SessionStreamItem) => void,
    ): () => void {
      const session = db.reads.getSession(sessionId)
      if (!session) throw new ProtocolError('not_found', 'That session no longer exists.')
      let last = afterIndex
      const deliver = (item: SessionStreamItem) => {
        if (item.kind === 'event') {
          if (item.event.sessionIndex <= last) return
          last = item.event.sessionIndex
        }
        listener(item)
      }
      // Listen first, so nothing stored during the replay is missed; `deliver` drops repeats.
      const listeners = subscribers.get(sessionId) ?? new Set()
      subscribers.set(sessionId, listeners)
      listeners.add(deliver)
      listener({ kind: 'status', status: session.status })
      listener({ kind: 'approvals', pending: pendingApprovals(sessionId) })
      listener({ kind: 'queue', paused: session.queuePaused })
      listener({ kind: 'usageLimit', limit: session.usageLimit })
      listener({ kind: 'background', tasks: background.get(sessionId) ?? [] })
      // What the subscriber already holds may have been reverted since.
      const reverted = log.reverted(sessionId, afterIndex)
      if (reverted.length > 0) listener({ kind: 'reverted', events: reverted })
      // In batches: a long chat has thousands of events, too many to send one at a time.
      const history = log.read(sessionId, { fromIndex: afterIndex + 1, includeReverted: true })
      for (let at = 0; at < history.length; at += REPLAY_BATCH) {
        listener({ kind: 'events', events: history.slice(at, at + REPLAY_BATCH) })
      }
      last = history.at(-1)?.sessionIndex ?? last
      return () => {
        listeners.delete(deliver)
        if (listeners.size === 0 && subscribers.get(sessionId) === listeners) {
          subscribers.delete(sessionId)
        }
      }
    },

    /**
     * After a restart no runner is alive: a turn left running is ended with an error result,
     * and the session goes back to idle.
     */
    async recoverInterrupted(): Promise<number> {
      const interrupted = db.reads.sessionsWithStatus(['running', 'waiting_for_user'])
      for (const session of interrupted) {
        const turn = runningTurn(log.turns(session.id))
        if (turn) {
          await append(session.id, [
            {
              type: 'agent',
              eventId: randomUUID(),
              turnId: turn.turnId,
              userMessageId: turn.userMessageId,
              rawPayload: {
                type: 'result',
                subtype: 'error_during_execution',
                is_error: true,
                errors: [BACKEND_RESTARTED],
                batonstand_runner_error: true,
              },
            },
          ])
        }
        await setStatus(session.id, 'idle')
      }
      return interrupted.length
    },

    /**
     * The files the chat's messages hold: those sent or waiting, and those a rewind took back
     * (they're offered again). A cancelled message holds none.
     */
    attachmentPaths(sessionId: string): string[] {
      const latest = new Map<string, readonly MessageAttachment[]>()
      for (const event of log.read(sessionId, { includeReverted: true, types: ['userMessage'] })) {
        if (event.type !== 'userMessage') continue
        latest.set(event.id, event.state === 'cancelled' ? [] : (event.attachments ?? []))
      }
      return [...latest.values()].flat().map((attachment) => attachment.path)
    },

    /** Whether any chat in the workspace is working. */
    workspaceBusy(workspaceId: string): boolean {
      return db.reads.listSessions(workspaceId).some((session) => isBusy(session.status))
    },

    /** Stops every agent in the workspace (it's being archived); queued messages stay. */
    async stopWorkspace(workspaceId: string): Promise<void> {
      if (restoring.has(workspaceId)) {
        throw new ProtocolError('invalid_input', 'Files are being put back. Try again shortly.')
      }
      for (const session of db.reads.listSessions(workspaceId)) {
        await dropRunner(session.id)
        const status = db.reads.getSession(session.id)?.status
        if (status && isBusy(status)) await setStatus(session.id, 'idle')
        await unschedule(session.id)
        forgetTurn(session.id)
      }
    },

    /** Runners start again before their next turn, for a sign-in change. */
    refreshRunners(sessionIds?: readonly string[]): void {
      for (const sessionId of sessionIds ?? runners.keys()) {
        if (runners.has(sessionId)) stale.add(sessionId)
      }
      // The default model can depend on the sign-in.
      probing = undefined
    },

    /**
     * The model Claude Code uses when none is chosen, or null if it isn't known. Claude Code is
     * asked the first time, so it's known before any chat has run; chats keep it up to date.
     */
    async defaultModel(): Promise<string | null> {
      probing ??= (async () => {
        const model = await probeDefaultModel?.()
        if (model) await saveDefaultModel(model)
      })().catch((error: unknown) => {
        console.warn('[sessions] couldn’t ask Claude Code for its default model:', error)
      })
      await probing
      return db.reads.getSetting(CLAUDE_DEFAULT_MODEL_SETTING) || null
    },

    /**
     * The models the user's Copilot account offers. Asked once at start and kept for an hour
     * (`warmCopilotModels` keeps it fresh); `refresh` asks again. A problem is reported, not
     * kept, so fixing it (signing in) shows at once.
     */
    copilotModels(refresh = false): Promise<CopilotModels> {
      if (!refresh && copilotAsked && Date.now() - copilotAsked.at < COPILOT_MODELS_TTL_MS) {
        return Promise.resolve(copilotAsked.models)
      }
      if (!probeCopilotModels) {
        return Promise.resolve({
          models: [],
          problem: 'GitHub Copilot isn’t available.',
          executable: null,
        })
      }
      const probe = probeCopilotModels
      copilotAsking ??= (async (): Promise<CopilotModels> => {
        try {
          const models = await probe()
          if (!models.problem) copilotAsked = { at: Date.now(), models }
          return models
        } catch (error) {
          return {
            models: [],
            problem: error instanceof Error ? error.message : String(error),
            executable: null,
          }
        }
      })().finally(() => {
        copilotAsking = undefined
      })
      return copilotAsking
    },

    /**
     * Has Copilot's models ready before anyone asks: at start, and when a workspace is made if
     * what's kept is over an hour old. Quiet when it can't (Copilot missing or signed out), and
     * not tried again for a minute.
     */
    warmCopilotModels(): void {
      const now = Date.now()
      if (copilotAsked && now - copilotAsked.at < COPILOT_MODELS_TTL_MS) return
      if (copilotAsking || now - copilotWarmedAt < COPILOT_WARM_RETRY_MS) return
      copilotWarmedAt = now
      void this.copilotModels(true)
    },

    /** The `/` commands of a workspace's chats, or of those a repository's new one would have. */
    async commands(of: { workspaceId: string } | { repoId: string }): Promise<SlashCommand[]> {
      const workspace = 'workspaceId' in of ? db.reads.getWorkspace(of.workspaceId) : undefined
      const repoId = 'repoId' in of ? of.repoId : workspace?.repoId
      const repo = repoId ? db.reads.getRepo(repoId) : undefined
      if (('workspaceId' in of && !workspace) || !repo) {
        throw new ProtocolError('not_found', 'That workspace or repository no longer exists.')
      }
      const key = workspace?.id ?? repo.id
      let asked = listing.get(key)
      if (!asked) {
        asked = (probeCommands?.({ repo, workspace }) ?? Promise.resolve([])).finally(() =>
          listing.delete(key),
        )
        listing.set(key, asked)
      }
      return asked
    },

    /** What is still being remembered about a chat, by name: for tests of the clean-up. */
    remembered(sessionId: string): string[] {
      const kept = { subscribers, writes, latestTurn, draining, sending, ending, approvals }
      return Object.entries(kept).flatMap(([name, map]) => (map.has(sessionId) ? [name] : []))
    },

    /** Ends every harness process (the backend is stopping). */
    async closeAll(): Promise<void> {
      closing = true
      clearInterval(limitTimer)
      for (const runner of runners.values()) (await runner.catch(() => undefined))?.close()
      runners.clear()
    },
  }
  return service
}

export type SessionService = ReturnType<typeof createSessionService>
