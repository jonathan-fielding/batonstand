import { randomUUID } from 'node:crypto'
import {
  FILE_REVERTED_SUBTYPE,
  type FileReverted,
  type MessageAttachment,
  ProtocolError,
  type Session,
  type SessionStreamItem,
  type UsageLimit,
} from '@batonstand/protocol'
import {
  CheckpointError,
  checkpointTree,
  restoreCheckpoint,
  restorePaths,
  saveCheckpoint,
} from '../checkpoints/checkpointer.ts'
import type { Database } from '../db/index.ts'
import { requireGitIdle } from '../git/busy.ts'
import { isBusy, type SessionRow } from './busy.ts'
import type { SessionLog } from './log.ts'

/** Putting a chat's files back: rewinding to an earlier message, and undoing one file. */
export function createFileChanges({
  db,
  log,
  publish,
  append,
  setStatus,
  setUsageLimit,
  dropRunner,
  requireChatUnarchived,
  filesOf,
  rewinding,
  restoring,
}: {
  db: Database
  log: SessionLog
  publish: (sessionId: string, item: SessionStreamItem) => void
  append: (sessionId: string, events: unknown[]) => Promise<void>
  setStatus: (sessionId: string, status: Session['status']) => Promise<void>
  setUsageLimit: (sessionId: string, limit: UsageLimit | null) => Promise<void>
  dropRunner: (sessionId: string) => Promise<void>
  requireChatUnarchived: (session: SessionRow) => void
  filesOf: (session: SessionRow) => string
  /** Chats being rewound. */
  rewinding: Set<string>
  /** Workspaces whose files are being put back. */
  restoring: Set<string>
}) {
  /** Throws while git is mid-operation in the workspace's files. */
  async function requireWorkspaceGitIdle(workspaceId: string, before: string) {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (workspace) await requireGitIdle(workspace.directoryPath, before)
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

  /** Where a workspace's files are. */
  const folderOf = (workspaceId: string) => {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    return workspace.directoryPath
  }

  /** Changes a workspace's files, after saving them as they are. */
  async function changeFiles(
    session: SessionRow,
    why: 'rewind' | 'undo',
    folder: string,
    change: () => Promise<void>,
  ) {
    try {
      // Nothing is overwritten or removed that isn't saved first.
      const id = `session-${session.id}-before-${why}-${Date.now()}`
      await saveCheckpoint(folder, id)
      console.log(`[sessions] saved ${id} before changing files`)
      await change()
    } catch (error) {
      if (!(error instanceof CheckpointError)) throw error
      throw new ProtocolError('invalid_input', `The files couldn’t be put back. ${error.message}`)
    }
  }

  /**
   * Rewinds to just before a message that started a turn: stops the agent,
   * puts the files back if asked (saving them first), and reverts the message and all after
   * it. The next message carries the conversation on from there.
   */
  async function rewind(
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
        const folder = folderOf(files)
        // It's there before anything is changed.
        await checkpointTree(folder, checkpointId).catch((error) => {
          if (!(error instanceof CheckpointError)) throw error
          throw new ProtocolError(
            'invalid_input',
            `The files couldn’t be put back. ${error.message}`,
          )
        })
        await changeFiles(session, 'rewind', folder, () => restoreCheckpoint(folder, checkpointId))
      }
      // The message, everything after it, and the messages that were queued among those.
      const after = log.read(sessionId, { fromIndex: target.sessionIndex })
      const messages = new Set(after.flatMap((e) => (e.type === 'userMessage' ? [e.id] : [])))
      const queuedBefore = log
        .read(sessionId, { types: ['userMessage'] })
        .filter(
          (e) =>
            e.type === 'userMessage' && e.sessionIndex < target.sessionIndex && messages.has(e.id),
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
  }

  /**
   * Puts one file back as it was before a turn changed it, saving the
   * files first, and records it so the agent hears with the next message.
   */
  async function undoFileChanges(sessionId: string, turnId: string, path: string) {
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
      const folder = folderOf(files)
      const paths = change.oldPath ? [path, change.oldPath] : [path]
      await changeFiles(session, 'undo', folder, () => restorePaths(folder, start, paths))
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
  }

  return { rewind, undoFileChanges }
}
