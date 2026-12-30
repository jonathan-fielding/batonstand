import { existsSync } from 'node:fs'
import {
  type AgentType,
  type Change,
  type CommandInput,
  changeAttention,
  ProtocolError,
  runnable,
  sessionUsage,
  type Workspace,
} from '@batonstand/protocol'
import type { createAttachmentService } from '../attachments/service.ts'
import type { Database } from '../db/index.ts'
import { branchStatus } from '../git/branch-status.ts'
import { pullLatest } from '../git/pull-latest.ts'
import type { CommandHandlers } from '../rpc-server.ts'
import { createSessionLog } from '../sessions/log.ts'
import { type SessionService, toSession } from '../sessions/service.ts'
import type { TerminalService } from '../terminals/service.ts'
import type { Archiver } from '../workspaces/archive.ts'
import { requireCheckout } from '../workspaces/checkouts.ts'
import { lastSaid, liveMembers, mainChat, repoName } from './members.ts'
import { readNotes, writeNotes } from './notes.ts'
import type { ReferenceService } from './references.ts'

/** The goal as the coordinator reads it: the files attached are in every workspace. */
function withFiles(message: string, files: readonly { path: string }[]): string {
  if (files.length === 0) return message
  return [
    message,
    '',
    'Files attached, copied into each workspace at the same path:',
    ...files.map((f) => `- ${f.path}`),
  ].join('\n')
}

type ChangeRow = NonNullable<ReturnType<Database['reads']['getChange']>>
type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>

/** What the commands about changes use of the rest of the backend. */
export interface ChangeCommandDeps {
  db: Database
  /** Each throws when its part of the app isn't there (some tests). */
  archiver: () => Archiver
  terminals: () => TerminalService
  sessions: () => SessionService
  /** The folder a change's chats and notes are kept in. */
  changeFolder?: (changeId: string) => string
  /** The repositories a change reads for context; without it, reading one fails (some tests). */
  references?: ReferenceService
  attachments: Pick<ReturnType<typeof createAttachmentService>, 'dropKept' | 'find'>
  newWorkspace: (
    input: CommandInput<'workspaces.create'>,
    options?: { keepFiles?: boolean; briefedLater?: boolean },
  ) => Promise<{
    workspace: Workspace
    sessionId: string | undefined
    initialized: Promise<unknown>
  }>
  runAgentAction: (input: CommandInput<'workspaces.agentAction'>) => Promise<{ sessionId: string }>
  sendQueued: (workspaceId: string) => Promise<void>
  /** A change as windows see it; throws when it's gone. */
  requireChange: (id: string) => Change
  changeViews: () => (row: ChangeRow) => Change
  workspaceMapper: () => (row: WorkspaceRow) => Workspace
}

/** The commands about changes: making, grouping, archiving and running them as a whole. */
export function createChangeCommands({
  db,
  archiver,
  terminals,
  sessions,
  changeFolder,
  references,
  attachments,
  newWorkspace,
  runAgentAction,
  sendQueued,
  requireChange,
  changeViews,
  workspaceMapper,
}: ChangeCommandDeps) {
  /** What `act` gives for one workspace, or why it failed: one failing leaves the rest to go on. */
  const attempt = async <T extends object>(workspaceId: string, act: () => Promise<T>) => {
    try {
      return { workspaceId, ...(await act()) }
    } catch (error) {
      return { workspaceId, error: (error as Error).message }
    }
  }
  /** `act` for each workspace, one after another. */
  const inTurn = async <W, T>(workspaces: readonly W[], act: (workspace: W) => Promise<T>) => {
    const done: T[] = []
    for (const workspace of workspaces) done.push(await act(workspace))
    return done
  }

  const requireReferences = () => {
    if (!references) throw new ProtocolError('internal', 'Reading a repository isn’t available.')
    return references
  }
  /** Agents already running in a change read what it reads from their next turn. */
  const refreshChats = (changeId: string) => {
    let service: SessionService
    try {
      service = sessions()
    } catch {
      return // no agents here (some tests)
    }
    const ids = [
      ...db.reads
        .listChangeWorkspaces(changeId)
        .flatMap((m) => service.list(m.id).map((c) => c.id)),
      ...db.reads.listChangeSessions(changeId).map((c) => c.id),
    ]
    service.refreshRunners(ids)
  }

  /**
   * Gives a new change's goal to its coordinator. With one workspace made (the others failed)
   * or no coordinator to be had, the goal goes straight to the workspaces' chats instead, so
   * nothing waits on a message that never comes.
   */
  const brief = async (
    changeId: string,
    chats: readonly string[],
    {
      files: paths = [],
      ...message
    }: NonNullable<CommandInput<'changes.create'>['initialMessage']>,
    agent: AgentType | undefined,
  ) => {
    const service = sessions()
    const attached = paths.length > 0 ? await attachments.find(null, paths) : []
    if (chats.length > 1) {
      try {
        const coordinator = await service.coordinator(changeId, { agent })
        await service.send(coordinator.id, {
          ...service.openingChoice(coordinator.id),
          ...message,
          message: withFiles(message.message, attached),
        })
        return
      } catch (error) {
        console.error('[changes] couldn’t brief the coordinator:', error)
      }
    }
    for (const chat of chats) {
      await service.send(chat, {
        ...message,
        ...(attached.length > 0 && { attachments: attached }),
      })
    }
  }

  return {
    'changes.list': ({ archived }) => ({
      changes: db.reads.listChanges({ archived }).map(changeViews()),
    }),
    'changes.get': async ({ id }) => ({ change: requireChange(id) }),
    'changes.create': async ({
      title,
      goal,
      branch,
      workspaces: wanted,
      references: toRead,
      refs,
      ...first
    }) => {
      if (new Set(wanted.map((w) => w.repoId)).size < wanted.length) {
        throw new ProtocolError('invalid_input', 'A change has one workspace in each repository.')
      }
      const change = await db.write('createChange', { title, goal, branch })
      if (refs?.length) await db.write('addChangeRefs', { changeId: change.id, refs })
      // Copied while the workspaces are set up: their first messages wait for the copies.
      for (const reference of toRead ?? []) {
        if (wanted.some((w) => w.repoId === reference.repoId)) continue
        await references?.add(change.id, reference).catch((error: Error) => {
          console.error(`[changes] couldn’t read ${reference.repoId} for context:`, error)
        })
      }
      // In several repositories the goal goes to the coordinator, which plans and gives each
      // agent its part; their chats wait for it.
      const coordinated = wanted.length > 1 && first.initialMessage !== undefined
      const made: Workspace[] = []
      const chats: string[] = []
      const setUp: Promise<unknown>[] = []
      const failed: { repoId: string; message: string }[] = []
      // One after another, so they're in the change in the order asked for.
      for (const { repoId, targetBranch } of wanted) {
        try {
          const one = await newWorkspace(
            { repoId, changeId: change.id, ...(targetBranch && { targetBranch }), ...first },
            { keepFiles: true, briefedLater: coordinated },
          )
          made.push(one.workspace)
          if (one.sessionId) chats.push(one.sessionId)
          setUp.push(one.initialized)
        } catch (error) {
          failed.push({ repoId, message: (error as Error).message })
        }
      }
      const files = first.initialMessage?.files ?? []
      const { initialMessage, agent } = first
      if (coordinated && initialMessage && made.length > 0) {
        // Once what the change reads is copied, so the coordinator starts knowing it.
        void (async () => {
          await references?.settled(change.id)
          await brief(change.id, chats, initialMessage, agent)
        })().catch((error) => console.error('[changes] couldn’t give out the goal:', error))
      }
      // Each has its copy of the files once it's set up.
      if (files.length > 0) {
        void Promise.allSettled(setUp)
          .then(async () => attachments.dropKept(await attachments.find(null, files)))
          .catch(() => {})
      }
      if (made.length === 0) {
        await references?.release(change.id).catch(() => {})
        await db.write('deleteEmptyChange', { id: change.id })
        throw new ProtocolError(
          'invalid_input',
          failed.map((f) => f.message).join(' ') || 'No workspace could be made.',
        )
      }
      return { change: requireChange(change.id), workspaces: made, failed }
    },
    'changes.addReference': async ({ changeId, repoId, ref }) => {
      requireChange(changeId)
      await requireReferences().add(changeId, { repoId, ...(ref && { ref }) })
      refreshChats(changeId)
      return { change: requireChange(changeId) }
    },
    'changes.updateReference': async ({ changeId, referenceId, ref }) => {
      requireChange(changeId)
      await requireReferences().update(changeId, referenceId, ref)
      refreshChats(changeId)
      return { change: requireChange(changeId) }
    },
    'changes.removeReference': async ({ changeId, referenceId }) => {
      requireChange(changeId)
      await requireReferences().remove(changeId, referenceId)
      refreshChats(changeId)
      return { change: requireChange(changeId) }
    },
    'changes.update': async ({ id, title, goal }) => {
      requireChange(id)
      await db.write('updateChange', {
        id,
        ...(title !== undefined && { title }),
        ...(goal !== undefined && { goal }),
      })
      return { change: requireChange(id) }
    },
    'changes.group': async ({ workspaceIds, title }) => {
      const rows = workspaceIds.map((id) => db.reads.getWorkspace(id))
      if (rows.some((row) => !row)) {
        throw new ProtocolError('not_found', 'One of those workspaces no longer exists.')
      }
      if (new Set(rows.map((row) => row?.changeId)).size < rows.length) {
        throw new ProtocolError('invalid_input', 'Two of them are already in the same change.')
      }
      for (const row of rows) {
        if (row && db.reads.listChangeWorkspaces(row.changeId).length > 1) {
          throw new ProtocolError(
            'invalid_input',
            'Only workspaces in a change of their own can be grouped.',
          )
        }
      }
      const made = await db.write('groupWorkspaces', { workspaceIds, title })
      if (!made) throw new ProtocolError('not_found', 'Those workspaces no longer exist.')
      return { change: requireChange(made.id) }
    },
    'changes.join': async ({ workspaceId, changeId }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const target = requireChange(changeId)
      if (target.archivedAt !== null) {
        throw new ProtocolError('invalid_input', 'That change is archived.')
      }
      if (workspace.changeId === changeId) {
        throw new ProtocolError('invalid_input', 'It is already in that change.')
      }
      if (db.reads.listChangeWorkspaces(workspace.changeId).length > 1) {
        throw new ProtocolError(
          'invalid_input',
          'Only a workspace in a change of its own can join another.',
        )
      }
      const members = db.reads.listChangeWorkspaces(changeId)
      if (members.some((m) => m.archivedAt === null && m.repoId === workspace.repoId)) {
        throw new ProtocolError('invalid_input', 'That change has a workspace in this repository.')
      }
      await db.write('joinChange', { workspaceId, changeId })
      return { change: requireChange(changeId) }
    },
    'changes.removeWorkspace': async ({ workspaceId }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      const alone = db.reads.listChangeWorkspaces(workspace.changeId).length === 1
      const moved = alone ? workspace : await db.write('detachWorkspace', { workspaceId })
      if (!moved) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      return { workspace: workspaceMapper()(moved) }
    },
    'changes.archive': async ({ id, workspaceIds }) => {
      requireChange(id)
      const failed: { workspaceId: string; message: string }[] = []
      for (const workspace of liveMembers(db, id)) {
        if (workspaceIds && !workspaceIds.includes(workspace.id)) continue
        try {
          await archiver().archive(workspace.id)
        } catch (error) {
          failed.push({ workspaceId: workspace.id, message: (error as Error).message })
        }
      }
      // Archived once all its workspaces are; until then the rest stay where they are.
      const left = liveMembers(db, id).length > 0
      if (failed.length === 0 && !left)
        await db.write('updateChange', { id, archivedAt: Date.now() })
      return { change: requireChange(id), failed }
    },
    'changes.restore': async ({ id }) => {
      requireChange(id)
      await db.write('updateChange', { id, archivedAt: null })
      await references?.restore(id)
      const failed: { workspaceId: string; message: string }[] = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.archivedAt === null) continue
        try {
          const result = await archiver().restore(workspace.id)
          if ('conflict' in result) {
            failed.push({
              workspaceId: workspace.id,
              message: `Its branch ${result.conflict.branch} can’t be used: restore it on its own to choose another.`,
            })
            continue
          }
          void result.initialized.then(async (done) => {
            if (done.state === 'ready') await sendQueued(done.id)
          })
        } catch (error) {
          failed.push({ workspaceId: workspace.id, message: (error as Error).message })
        }
      }
      return { change: requireChange(id), failed }
    },
    'changes.reorder': async ({ id, workspaceIds }) => {
      requireChange(id)
      const members = db.reads.listChangeWorkspaces(id).map((w) => w.id)
      const given = new Set(workspaceIds)
      if (given.size !== workspaceIds.length || members.some((m) => !given.has(m))) {
        throw new ProtocolError('invalid_input', 'Give each of the change’s workspaces once.')
      }
      if (members.length !== workspaceIds.length) {
        throw new ProtocolError('invalid_input', 'Those aren’t all in this change.')
      }
      await db.write('reorderChange', { workspaceIds })
      return { change: requireChange(id) }
    },
    'changes.setDependsOn': async ({ workspaceId, dependsOn }) => {
      const workspace = db.reads.getWorkspace(workspaceId)
      if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      if (dependsOn !== null) {
        const members = new Map(
          db.reads.listChangeWorkspaces(workspace.changeId).map((w) => [w.id, w]),
        )
        if (dependsOn === workspaceId || !members.has(dependsOn)) {
          throw new ProtocolError('invalid_input', 'Pick another workspace of the same change.')
        }
        // Following what each waits on must never lead back here.
        const seen = new Set<string>()
        for (let at = members.get(dependsOn); at && !seen.has(at.id); ) {
          seen.add(at.id)
          if (at.dependsOn === workspaceId) {
            throw new ProtocolError(
              'invalid_input',
              'That would make them wait on each other. Change the other one first.',
            )
          }
          at = members.get(at.dependsOn ?? '')
        }
      }
      const updated = await db.write('updateWorkspace', { id: workspaceId, dependsOn })
      if (!updated) throw new ProtocolError('not_found', 'That workspace no longer exists.')
      return { workspace: workspaceMapper()(updated) }
    },
    'changes.clearBreaking': async ({ id, noticeId }) => {
      requireChange(id)
      await db.write('clearBreakingNotice', { changeId: id, noticeId })
      return { change: requireChange(id) }
    },
    'changes.setStatus': async ({ id, status }) => {
      const row = db.reads.getChange(id)
      if (!row) throw new ProtocolError('not_found', 'That change no longer exists.')
      const usual = changeViews()({ ...row, manualStatus: null }).status
      await db.write('updateChange', { id, manualStatus: status === usual ? null : status })
      return { change: requireChange(id) }
    },
    'changes.attention': async () => {
      const toWorkspace = workspaceMapper()
      /** Merged and nothing open: no more to merge in this workspace. */
      const mergedOnly = (workspaceId: string) => {
        const pulls = db.reads.listPullRequests(workspaceId)
        const merged =
          pulls.some((pr) => pr.state === 'merged') && !pulls.some((pr) => pr.state === 'open')
        return merged ? { merged } : {}
      }
      const byChange = Map.groupBy(db.reads.listWorkspaces().map(toWorkspace), (w) => w.changeId)
      const items = db.reads.listChanges().flatMap((change) =>
        changeAttention(
          change.id,
          (byChange.get(change.id) ?? []).map((workspace) => ({
            id: workspace.id,
            setupFailed: workspace.state === 'failed',
            activity: workspace.activity,
            ...mergedOnly(workspace.id),
            pullRequests: db.reads
              .listPullRequests(workspace.id)
              .filter((pr) => pr.state === 'open')
              .map((pr) => ({
                checksState: pr.status?.checksState ?? null,
                reviewDecision: pr.status?.reviewDecision ?? null,
                mergeable: pr.status?.mergeable ?? null,
              })),
          })),
        ),
      )
      return { items }
    },
    'changes.run': async ({ id }) => {
      requireChange(id)
      const service = terminals()
      // All at once: they're meant to run side by side.
      const started = await Promise.all(
        liveMembers(db, id).map((workspace) =>
          attempt(workspace.id, async () => {
            const repo = db.reads.getRepo(workspace.repoId)
            const action = repo && runnable(repo)[0]
            if (!action) return {}
            await service.start(workspace.id, action.id, { cols: 80, rows: 24 })
            return { action: action.name }
          }),
        ),
      )
      return { workspaces: started }
    },
    'changes.stopRun': async ({ id }) => {
      requireChange(id)
      const service = terminals()
      let stopped = 0
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        stopped += await service.stopActions(workspace.id)
      }
      return { stopped }
    },
    'changes.branchStatus': async ({ id }) => {
      requireChange(id)
      const found = await inTurn(liveMembers(db, id), (workspace) =>
        attempt(workspace.id, async () => {
          const { checkout } = requireCheckout(db, workspace.id)
          if (!existsSync(checkout.path)) throw new Error('The workspace has no files.')
          return { status: await branchStatus(checkout.path, checkout.targetBranch) }
        }),
      )
      return { workspaces: found }
    },
    'changes.openPullRequests': async ({ id }) => {
      requireChange(id)
      // One that already has an open pull request is left as it is.
      const wanted = liveMembers(db, id).filter(
        (w) =>
          w.state === 'ready' && !db.reads.listPullRequests(w.id).some((pr) => pr.state === 'open'),
      )
      const asked = await inTurn(wanted, (workspace) =>
        attempt(workspace.id, async () => {
          await runAgentAction({ workspaceId: workspace.id, action: 'createPullRequest' })
          return {}
        }),
      )
      return { asked }
    },
    'changes.replies': async ({ id }) => {
      requireChange(id)
      const log = createSessionLog(db)
      const replies = liveMembers(db, id).map((w) => {
        const chat = mainChat(db, w.id)
        return {
          workspaceId: w.id,
          repo: w.repo,
          text: chat ? lastSaid(log.read(chat.id), 600) : null,
        }
      })
      return { replies }
    },
    'changes.chats': async ({ id }) => {
      const change = requireChange(id)
      return {
        sessions: db.reads
          .listChangeSessions(id)
          .filter((s) => s.id !== change.coordinatorSessionId && s.closedAt === null)
          .map(toSession),
      }
    },
    'changes.usage': async ({ id }) => {
      const change = requireChange(id)
      const log = createSessionLog(db)
      const parts: {
        label: string
        tokens: number
        costUsd: number | null
        withoutCost: number
      }[] = []
      const sum = (label: string, sessionIds: string[]) => {
        const part = { label, tokens: 0, costUsd: null as number | null, withoutCost: 0 }
        for (const sessionId of sessionIds) {
          const usage = sessionUsage(log.read(sessionId))
          let used = 0
          for (const turn of usage.turns.values()) {
            used +=
              turn.inputTokens + turn.cacheReadTokens + turn.cacheWriteTokens + turn.outputTokens
          }
          part.tokens += used
          if (usage.costUsd !== undefined) part.costUsd = (part.costUsd ?? 0) + usage.costUsd
          else if (used > 0) part.withoutCost += 1
        }
        if (part.tokens > 0) parts.push(part)
      }
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        sum(
          repoName(db, workspace.repoId),
          db.reads.listSessions(workspace.id).map((s) => s.id),
        )
      }
      const chats = db.reads.listChangeSessions(id)
      sum(
        'Coordinator',
        chats.filter((s) => s.id === change.coordinatorSessionId).map((s) => s.id),
      )
      sum(
        'Other chats',
        chats.filter((s) => s.id !== change.coordinatorSessionId).map((s) => s.id),
      )
      return { parts }
    },
    'changes.pullLatest': async ({ id }) => {
      requireChange(id)
      const done = await inTurn(liveMembers(db, id), (workspace) =>
        attempt(workspace.id, async () => {
          const { checkout } = requireCheckout(db, workspace.id)
          if (workspace.state !== 'ready' || !existsSync(checkout.path)) {
            throw new Error('The workspace isn’t ready.')
          }
          const result = await pullLatest(checkout.path, checkout.targetBranch)
          // Left for its own agent, in the workspace's own chat, as Resolve conflicts does.
          if (result.result === 'conflict') {
            await runAgentAction({ workspaceId: workspace.id, action: 'resolveConflicts' }).catch(
              () => {},
            )
          }
          return { result }
        }),
      )
      return { workspaces: done }
    },
    'changes.notes': async ({ id }) => {
      requireChange(id)
      return { text: changeFolder ? readNotes(changeFolder(id)) : '' }
    },
    'changes.setNotes': async ({ id, text }) => {
      requireChange(id)
      if (!changeFolder) throw new ProtocolError('internal', 'No folder is set for changes.')
      writeNotes(changeFolder(id), text)
      return {}
    },
    'changes.coordinator': async ({ id, agent }) => ({
      session: await sessions().coordinator(id, { agent }),
    }),
    'changes.createChat': async ({ changeId, agent }) => ({
      session: await sessions().createChat(changeId, { agent }),
    }),
  } satisfies Partial<CommandHandlers>
}
