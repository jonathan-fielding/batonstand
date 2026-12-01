import type { StoredSessionEvent } from './session-events.ts'

/** Setting: whether rewinding also puts the files back (the last choice made). */
export const REWIND_RESETS_FILES_SETTING = 'chat.rewindResetsFiles'

/**
 * The `system` payload recorded when the user undoes a turn's changes to a file: shown in the
 * transcript, and told to the agent with the next message.
 */
export const FILE_REVERTED_SUBTYPE = 'batonstand_file_reverted'

export interface FileReverted {
  type: 'system'
  subtype: typeof FILE_REVERTED_SUBTYPE
  /** The file, relative to the workspace. */
  path: string
  /** The turn whose changes to it were undone. */
  reverted_turn_id: string
}

/** The file revert an event records, if it records one. */
export function fileRevert(event: StoredSessionEvent): FileReverted | undefined {
  if (event.type !== 'agent') return undefined
  const payload = event.rawPayload as Partial<FileReverted> | null
  return payload?.type === 'system' && payload.subtype === FILE_REVERTED_SUBTYPE
    ? (payload as FileReverted)
    : undefined
}
