import { existsSync } from 'node:fs'
import {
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
import { messageItems } from '../sessions/control-tools.ts'
import { createSessionLog } from '../sessions/log.ts'
import { type SessionService, toSession } from '../sessions/service.ts'
import type { TerminalService } from '../terminals/service.ts'
import type { Archiver } from '../workspaces/archive.ts'
import { requireCheckout } from '../workspaces/checkouts.ts'
import { readNotes, writeNotes } from './notes.ts'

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
  attachments: Pick<ReturnType<typeof createAttachmentService>, 'dropKept' | 'find'>
  newWorkspace: (
    input: CommandInput<'workspaces.create'>,
    options?: { keepFiles?: boolean },
  ) => Promise<{ workspace: Workspace; initialized: Promise<unknown> }>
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
  attachments,
  newWorkspace,
  runAgentAction,
  sendQueued,
  requireChange,
  changeViews,
  workspaceMapper,
}: ChangeCommandDeps) {
  return {
    'changes.list': ({ archived }) => ({
      changes: db.reads.listChanges({ archived }).map(changeViews()),
    }),
    'changes.get': async ({ id }) => ({ change: requireChange(id) }),
    'changes.create': async ({ title, goal, branch, workspaces: wanted, refs, ...first }) => {
      if (new Set(wanted.map((w) => w.repoId)).size < wanted.length) {
        throw new ProtocolError('invalid_input', 'A change has one workspace in each repository.')
      }
      const change = await db.write('createChange', { title, goal, branch })
      if (refs?.length) await db.write('addChangeRefs', { changeId: change.id, refs })
      const made: Workspace[] = []
      const setUp: Promise<unknown>[] = []
      const failed: { repoId: string; message: string }[] = []
      // One after another, so they're in the change in the order asked for.
      for (const { repoId, targetBranch } of wanted) {
        try {
          const one = await newWorkspace(
            { repoId, changeId: change.id, ...(targetBranch && { targetBranch }), ...first },
            { keepFiles: true },
          )
          made.push(one.workspace)
          setUp.push(one.initialized)
        } catch (error) {
          failed.push({ repoId, message: (error as Error).message })
        }
      }
      // Each has its copy of the files once it's set up.
      const files = first.initialMessage?.files ?? []
      if (files.length > 0) {
        void Promise.allSettled(setUp)
          .then(async () => attachments.dropKept(await attachments.find(null, files)))
          .catch(() => {})
      }
      if (made.length === 0) {
        await db.write('deleteEmptyChange', { id: change.id })
        throw new ProtocolError(
          'invalid_input',
          failed.map((f) => f.message).join(' ') || 'No workspace could be made.',
        )
      }
      return { change: requireChange(change.id), workspaces: made, failed }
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
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.state === 'archived') continue
        if (workspaceIds && !workspaceIds.includes(workspace.id)) continue
        try {
          await archiver().archive(workspace.id)
        } catch (error) {
          failed.push({ workspaceId: workspace.id, message: (error as Error).message })
        }
      }
      // Archived once all its workspaces are; until then the rest stay where they are.
      const left = db.reads.listChangeWorkspaces(id).some((w) => w.state !== 'archived')
      if (failed.length === 0 && !left)
        await db.write('updateChange', { id, archivedAt: Date.now() })
      return { change: requireChange(id), failed }
    },
    'changes.restore': async ({ id }) => {
      requireChange(id)
      await db.write('updateChange', { id, archivedAt: null })
      const failed: { workspaceId: string; message: string }[] = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.state !== 'archived') continue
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
      const byChange = new Map<string, Workspace[]>()
      for (const workspace of db.reads.listWorkspaces().map(toWorkspace)) {
        byChange.set(workspace.changeId, [...(byChange.get(workspace.changeId) ?? []), workspace])
      }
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
      const started = await Promise.all(
        db.reads
          .listChangeWorkspaces(id)
          .filter((workspace) => workspace.archivedAt === null)
          .map(async (workspace) => {
            const repo = db.reads.getRepo(workspace.repoId)
            const action = repo && runnable(repo)[0]
            if (!action) return { workspaceId: workspace.id }
            try {
              await service.start(workspace.id, action.id, { cols: 80, rows: 24 })
              return { workspaceId: workspace.id, action: action.name }
            } catch (error) {
              return { workspaceId: workspace.id, error: (error as Error).message }
            }
          }),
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
      const found = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.archivedAt !== null) continue
        try {
          const { checkout } = requireCheckout(db, workspace.id)
          if (!existsSync(checkout.path)) throw new Error('The workspace has no files.')
          found.push({
            workspaceId: workspace.id,
            status: await branchStatus(checkout.path, checkout.targetBranch),
          })
        } catch (error) {
          found.push({ workspaceId: workspace.id, error: (error as Error).message })
        }
      }
      return { workspaces: found }
    },
    'changes.openPullRequests': async ({ id }) => {
      requireChange(id)
      const asked: { workspaceId: string; error?: string }[] = []
      const live = db.reads
        .listChangeWorkspaces(id)
        .filter((w) => w.archivedAt === null && w.state === 'ready')
      for (const workspace of live) {
        // One that already has an open pull request is left as it is.
        if (db.reads.listPullRequests(workspace.id).some((pr) => pr.state === 'open')) continue
        try {
          await runAgentAction({ workspaceId: workspace.id, action: 'createPullRequest' })
          asked.push({ workspaceId: workspace.id })
        } catch (error) {
          asked.push({
            workspaceId: workspace.id,
            error: error instanceof Error ? error.message : 'Couldn’t ask its agent.',
          })
        }
      }
      return { asked }
    },
    'changes.replies': async ({ id }) => {
      requireChange(id)
      const log = createSessionLog(db)
      const replies = db.reads
        .listChangeWorkspaces(id)
        .filter((w) => w.archivedAt === null)
        .map((w) => {
          const chat = db.reads.listSessions(w.id).find((s) => s.closedAt === null)
          const said = chat
            ? messageItems(log.read(chat.id)).findLast(
                (item) => item.role === 'assistant' && item.kind === 'text',
              )
            : undefined
          const text = said
            ? said.text.length > 600
              ? `${said.text.slice(0, 600)}…`
              : said.text
            : null
          return { workspaceId: w.id, repo: db.reads.getRepo(w.repoId)?.name ?? 'repository', text }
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
        const repo = db.reads.getRepo(workspace.repoId)?.name ?? 'repository'
        sum(
          repo,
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
      const done = []
      for (const workspace of db.reads.listChangeWorkspaces(id)) {
        if (workspace.archivedAt !== null) continue
        try {
          const { checkout } = requireCheckout(db, workspace.id)
          if (workspace.state !== 'ready' || !existsSync(checkout.path)) {
            throw new Error('The workspace isn’t ready.')
          }
          const result = await pullLatest(checkout.path, checkout.targetBranch)
          done.push({ workspaceId: workspace.id, result })
          // Left for its own agent, in the workspace's own chat, as Resolve conflicts does.
          if (result.result === 'conflict') {
            await runAgentAction({
              workspaceId: workspace.id,
              action: 'resolveConflicts',
            }).catch(() => {})
          }
        } catch (error) {
          done.push({ workspaceId: workspace.id, error: (error as Error).message })
        }
      }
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
