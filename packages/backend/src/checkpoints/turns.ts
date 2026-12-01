import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Logger } from '@batonstand/logger'
import type { CheckpointCreatedEvent } from '@batonstand/protocol'
import { inWorkspace } from '../workspaces/checkouts.ts'
import { CheckpointError, diffCheckpoints, saveCheckpoint } from './checkpointer.ts'

/** A turn that changed more files than this has no per-file list. */
export const MAX_DIFF_FILES = 1000

export const turnCheckpointId = (sessionId: string, turnId: string, type: 'start' | 'end') =>
  `session-${sessionId}-turn-${turnId}-${type}`

export interface TurnCheckpointRequest {
  /** The workspace folder. */
  cwd: string
  /** A project workspace's checkouts, by their folders in it; unset when `cwd` is the one. */
  folders?: readonly string[]
  sessionId: string
  turnId: string
  type: 'start' | 'end'
}

/** Takes a turn's checkpoint; resolves with its event, or nothing when it was skipped. */
export type TurnCheckpointer = (
  request: TurnCheckpointRequest,
) => Promise<CheckpointCreatedEvent | undefined>

/**
 * The checkpoint at each end of a turn: saved under the turn's id in every
 * checkout, and at the end compared with the start, for the list of files the turn changed. It
 * never fails a turn: while git is mid-merge or has conflicts the checkpoint is skipped, and
 * other failures are only logged. It's skipped as a whole: putting back only some of a
 * workspace's checkouts would leave them out of step.
 */
export function turnCheckpointer(log?: Pick<Logger, 'info' | 'warn'>): TurnCheckpointer {
  return async ({ cwd, folders = [''], sessionId, turnId, type }) => {
    const id = turnCheckpointId(sessionId, turnId, type)
    let ref = ''
    try {
      for (const folder of folders) {
        ref = (await saveCheckpoint(join(cwd, folder), id, { force: true })).ref
      }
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
      const changed: NonNullable<CheckpointCreatedEvent['diff']> = []
      for (const folder of folders) {
        const where = { folder }
        for (const file of await diffCheckpoints(join(cwd, folder), start, id)) {
          changed.push({
            ...file,
            path: inWorkspace(where, file.path),
            ...(file.oldPath !== undefined && { oldPath: inWorkspace(where, file.oldPath) }),
          })
        }
      }
      if (changed.length <= MAX_DIFF_FILES) return { ...event, diff: changed }
    } catch (error) {
      // Without a start checkpoint there is nothing to compare with.
      log?.info(`no changed files for turn ${turnId}: ${error}`)
    }
    return event
  }
}
