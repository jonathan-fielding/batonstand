import type { ServerTool } from '@batonstand/agent-claude'
import {
  CHANGE_TOOLS_FOR,
  type ChangeChatRole,
  type ChangeToolInput,
  type ChangeToolName,
  changeToolInputs,
  ProtocolError,
  SAFE_RELEASE_APPROACHES,
} from '@batonstand/protocol'
import { z } from 'zod'
import type { Database } from '../db/index.ts'
import { messageItems } from '../sessions/control-tools.ts'
import type { SessionLog } from '../sessions/log.ts'
import type { SessionService } from '../sessions/service.ts'
import type { Usage } from '../usage/usage.ts'
import { shownName } from '../workspaces/names.ts'
import { readNotes, writeNotes } from './notes.ts'

/** Which chat calls a change tool, and what it is to the change. */
export interface ChangeCaller {
  sessionId: string
  changeId: string
  /** Set for a workspace's own agent. */
  workspaceId?: string
  role: ChangeChatRole
}

export type ChangeToolHandlers = {
  [N in ChangeToolName]: (input: ChangeToolInput<N>, caller: ChangeCaller) => Promise<string>
}

const refuse = (message: string) => new ProtocolError('invalid_input', message)

/** The most of the notes and of each reply a tool hands back. */
const MAX_NOTES = 20_000
const MAX_REPLY = 4_000

export function createChangeTools({
  db,
  sessions,
  log,
  changeFolder,
  diff,
  sidebarUpdates,
  usage,
}: {
  db: Database
  sessions: SessionService
  log: SessionLog
  changeFolder: (changeId: string) => string
  /** Told when a notice changes what windows show. */
  sidebarUpdates?: { notify(): void }
  /** Told when the coordinator's agent messages another workspace's, for whoever counts usage. */
  usage?: Pick<Usage, 'changeMessage'>
  /** A workspace's diff, as GetWorkspaceDiff gives it. */
  diff?: (workspaceId: string, input: { file?: string; stat?: boolean }) => Promise<string>
}): ChangeToolHandlers {
  /** The change's workspaces that aren't archived, with their repositories' names. */
  function members(changeId: string) {
    return db.reads
      .listChangeWorkspaces(changeId)
      .filter((w) => w.archivedAt === null)
      .map((w) => ({ ...w, repo: db.reads.getRepo(w.repoId)?.name ?? 'unknown' }))
  }

  /** The workspace named, by repository name or id, the caller's own included. */
  function namedAny(caller: ChangeCaller, name: string) {
    const all = members(caller.changeId)
    const wanted = name.trim().toLowerCase()
    const found = all.find((w) => w.id === name || w.repo.toLowerCase() === wanted)
    if (!found) {
      const names = all.map((w) => w.repo).join(', ') || 'none'
      throw refuse(`No workspace “${name}” in this change. Its workspaces: ${names}.`)
    }
    return found
  }

  /** The workspace named, by repository name or id; never the caller's own. */
  function named(caller: ChangeCaller, name: string) {
    const all = members(caller.changeId)
    const wanted = name.trim().toLowerCase()
    const found = all.find((w) => w.id === name || w.repo.toLowerCase() === wanted)
    if (!found) {
      const names = all.map((w) => w.repo).join(', ') || 'none'
      throw refuse(`No workspace “${name}” in this change. Its workspaces: ${names}.`)
    }
    if (found.id === caller.workspaceId) throw refuse('That is your own workspace.')
    return found
  }

  /** The chat a workspace's work goes on in: its first open one, made if there is none. */
  async function mainChat(workspaceId: string) {
    const open = sessions.list(workspaceId).find((s) => s.closedAt === null)
    return open ?? (await sessions.create(workspaceId))
  }

  /** What the workspace's agent said last, cut to a length a reply can hold. */
  function lastReply(sessionId: string): string | null {
    const said = messageItems(log.read(sessionId)).findLast(
      (item) => item.role === 'assistant' && (item.kind === 'text' || item.kind === 'error'),
    )
    if (!said) return null
    return said.text.length > MAX_REPLY ? `${said.text.slice(0, MAX_REPLY)}…` : said.text
  }

  /** Who a message is from, as the workspace's agent reads it. */
  function from(caller: ChangeCaller): string {
    if (caller.role !== 'workspace' || !caller.workspaceId) return 'the change’s coordinator'
    const own = db.reads.getWorkspace(caller.workspaceId)
    const repo = own && db.reads.getRepo(own.repoId)
    return `the agent working on ${repo?.name ?? 'another repository'} in this change`
  }

  return {
    async ReadChange(_input, caller) {
      const change = db.reads.getChange(caller.changeId)
      if (!change) throw new ProtocolError('not_found', 'That change no longer exists.')
      const all = members(caller.changeId)
      const byId = new Map(all.map((w) => [w.id, w.repo]))
      const notes = readNotes(changeFolder(change.id))
      return JSON.stringify({
        title: change.title ?? (all[0] ? shownName(all[0]) : change.branch),
        goal: change.goal,
        notes: notes.length > MAX_NOTES ? `${notes.slice(0, MAX_NOTES)}…` : notes,
        workspaces: all.map((w) => {
          const chat = sessions.list(w.id).find((s) => s.closedAt === null)
          return {
            workspace: w.repo,
            ...(w.id === caller.workspaceId && { you: true }),
            directory: w.directoryPath,
            branch: w.branch,
            targetBranch: w.targetBranch,
            // `setting_up` while its setup script runs, or waits for others to finish.
            state: w.state,
            ...(w.state === 'failed' && w.error && { error: w.error }),
            ...(change.breaking.some((b) => b.workspaceId === w.id) && { cantWorkAlone: true }),
            agent: chat?.status ?? 'no chat yet',
            releasedAfter: w.dependsOn ? (byId.get(w.dependsOn) ?? null) : null,
            pullRequests: db.reads.listPullRequests(w.id).map((pr) => ({
              number: pr.number,
              url: pr.url,
              state: pr.state,
              checks: pr.status?.checksState ?? null,
              review: pr.status?.reviewDecision ?? null,
            })),
          }
        }),
      })
    },

    async ReadWorkspaceDiff({ workspace, file, stat }, caller) {
      const target = named(caller, workspace)
      if (!diff) throw new ProtocolError('internal', 'Diffs aren’t available.')
      return diff(target.id, { ...(file && { file }), ...(stat && { stat }) })
    },

    async MessageWorkspace({ workspace, message }, caller) {
      const target = named(caller, workspace)
      const chat = await mainChat(target.id)
      const sent = await sessions.send(chat.id, {
        ...sessions.openingChoice(chat.id),
        message: `A message from ${from(caller)}:\n\n${message}`,
        senderSessionId: caller.sessionId,
      })
      usage?.changeMessage(caller.changeId, { workspaceId: target.id })
      return sent.state === 'queued'
        ? `Queued for ${target.repo}: its agent gets it after what it's doing now.`
        : `Sent to ${target.repo}. WaitForWorkspaces to hear back.`
    },

    async WaitForWorkspaces({ workspaces, timeoutSeconds = 30 }, caller) {
      const targets = (
        workspaces?.map((name) => named(caller, name)) ??
        members(caller.changeId).filter((w) => w.id !== caller.workspaceId)
      ).map((w) => ({ ...w, chat: sessions.list(w.id).find((s) => s.closedAt === null) }))
      const busy = () =>
        targets.some((t) => t.chat && db.reads.getSession(t.chat.id)?.status === 'running')
      const deadline = Date.now() + timeoutSeconds * 1000
      while (busy() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250))
      return JSON.stringify({
        timedOut: busy(),
        workspaces: targets.map((t) => ({
          workspace: t.repo,
          agent: t.chat ? (db.reads.getSession(t.chat.id)?.status ?? 'idle') : 'no chat yet',
          lastReply: t.chat ? lastReply(t.chat.id) : null,
        })),
      })
    },

    async ReportBreakingChange({ reason, releaseFirst, workspace }, caller) {
      const own =
        caller.workspaceId && members(caller.changeId).find((w) => w.id === caller.workspaceId)
      // A workspace's agent reports its own part; the coordinator names one.
      const part = workspace ? namedAny(caller, workspace) : own
      if (!part) throw refuse('Say which workspace’s part can’t work alone.')
      if (caller.role === 'workspace' && part.id !== caller.workspaceId) {
        throw refuse('You can only report your own part.')
      }
      const first = releaseFirst ? namedAny(caller, releaseFirst) : undefined
      if (first && first.id === part.id) throw refuse('A part can’t be released before itself.')
      await db.write('addBreakingNotice', {
        changeId: caller.changeId,
        workspaceId: part.id,
        reason,
        releaseFirstWorkspaceId: first?.id ?? null,
      })
      sidebarUpdates?.notify()
      return `Reported. The user is told that ${part.repo} can't work alone${first ? ` and that ${first.repo} must be released first` : ''}, with these ways to ship it safely:\n${SAFE_RELEASE_APPROACHES.map((a) => `- ${a}`).join('\n')}\nIf you can make the part work alone instead, do that and say so.`
    },

    async UpdateNotes({ text }, caller) {
      writeNotes(changeFolder(caller.changeId), text)
      return 'The notes are saved. The other agents read them from .context/change-notes.md.'
    },
  }
}

/** What each tool is for, as the agent reads it. */
const DESCRIPTIONS: Record<ChangeToolName, string> = {
  ReadChange:
    'Read this change: its goal, its shared notes, and each workspace with its repository, branch, what its agent is doing and its pull requests.',
  ReadWorkspaceDiff:
    'Read a workspace’s diff against its target branch, as its agent sees it. Use stat for an overview first.',
  MessageWorkspace:
    'Send a message to the agent working in another workspace of this change. It reaches that workspace’s chat, and is queued if the agent is busy.',
  WaitForWorkspaces:
    'Wait for agents of this change to finish what they’re doing, up to timeoutSeconds, then read what each said last.',
  ReportBreakingChange:
    'Say that a part of this change can’t work without another: why, and which workspace has to be released first. The user is told, with ways to ship it safely. Use it only when you can’t make the part work alone.',
  UpdateNotes:
    'Replace the change’s shared notes, which every workspace’s agent reads. Keep what is still true: decisions, contracts, what is left.',
}

const READ_ONLY: ReadonlySet<ChangeToolName> = new Set([
  'ReadChange',
  'ReadWorkspaceDiff',
  'WaitForWorkspaces',
])

/** The tools a chat of `caller.role` gets, as `ServerTool`s. */
export function changeServerTools(
  handlers: ChangeToolHandlers,
  caller: ChangeCaller,
): ServerTool[] {
  return CHANGE_TOOLS_FOR[caller.role].map((name: ChangeToolName) => {
    const shape = changeToolInputs[name]
    const schema = z.object(shape)
    return {
      name,
      description: DESCRIPTIONS[name],
      input: shape,
      readOnly: READ_ONLY.has(name),
      run: async (input) => {
        const parsed = schema.safeParse(input)
        if (!parsed.success) throw refuse(z.prettifyError(parsed.error))
        const handler = handlers[name] as (input: unknown, caller: ChangeCaller) => Promise<string>
        return handler(parsed.data, caller)
      },
    }
  })
}
