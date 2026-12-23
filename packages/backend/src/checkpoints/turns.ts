import { randomUUID } from 'node:crypto'
import type { Logger } from '@batonstand/logger'
import type { CheckpointCreatedEvent } from '@batonstand/protocol'
import { CheckpointError, diffCheckpoints, saveCheckpoint } from './checkpointer.ts'

/** A turn that changed more files than this has no per-file list. */
export const MAX_DIFF_FILES = 1000

export const turnCheckpointId = (sessionId: string, turnId: string, type: 'start' | 'end') =>
  `session-${sessionId}-turn-${turnId}-${type}`

export interface TurnCheckpointRequest {
  /** The workspace folder. */
  cwd: string
  sessionId: string
  turnId: string
  type: 'start' | 'end'
}

/** Takes a turn's checkpoint; resolves with its event, or nothing when it was skipped. */
export type TurnCheckpointer = (
  request: TurnCheckpointRequest,
) => Promise<CheckpointCreatedEvent | undefined>

/**
 * The checkpoint at each end of a turn: saved under the turn's id, and at the end compared with
 * the start, for the list of files the turn changed. It never fails a turn: while git is
 * mid-merge or has conflicts the checkpoint is skipped, and other failures are only logged.
 */
export function turnCheckpointer(log?: Pick<Logger, 'info' | 'warn'>): TurnCheckpointer {
  return async ({ cwd, sessionId, turnId, type }) => {
    const id = turnCheckpointId(sessionId, turnId, type)
    let ref: string
    try {
      ref = (await saveCheckpoint(cwd, id, { force: true })).ref
    } catch (error) {
      const expected =
        error instanceof CheckpointError && ['busy', 'conflicts'].includes(error.code)
      log?.[expected ? 'info' : 'warn'](`no ${type} checkpoint for turn ${turnId}: ${error}`)
      return undefined
    }
    const event: CheckpointCreatedEvent = {
      type: 'checkpointCreated',
      eventId: randomUUID(),
      turnId,
      checkpointType: type,
      checkpointId: id,
      refPath: ref,
    }
    if (type === 'start') return event
    try {
      const start = turnCheckpointId(sessionId, turnId, 'start')
      const changed = await diffCheckpoints(cwd, start, id)
      if (changed.length <= MAX_DIFF_FILES) return { ...event, diff: changed }
    } catch (error) {
      // Without a start checkpoint there is nothing to compare with.
      log?.info(`no changed files for turn ${turnId}: ${error}`)
    }
    return event
  }
}
