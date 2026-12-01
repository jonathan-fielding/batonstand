import { type CommandOutput, REWIND_RESETS_FILES_SETTING } from '@batonstand/protocol'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useRewind, useUndoFileChanges } from './sessions.ts'
import { useSetSetting, useSetting } from './settings.ts'

/** Asks before rewinding a chat, and whether the files go back too (remembered). */
export function RewindDialog({
  sessionId,
  messageId,
  filesSaved,
  running,
  otherChats,
  onDone,
  onClose,
}: {
  sessionId: string
  messageId: string
  /** The files were saved before this message's turn, so they can be put back. */
  filesSaved: boolean
  running: boolean
  /** The workspace has more chats, which share its files. */
  otherChats?: boolean
  /** Rewound; given the removed message's text and attachments. */
  onDone: (removed: CommandOutput<'sessions.rewind'>) => void
  onClose: () => void
}) {
  const rewind = useRewind()
  const remembered = useSetting(REWIND_RESETS_FILES_SETTING).data
  const remember = useSetSetting(REWIND_RESETS_FILES_SETTING)
  const resetFiles = filesSaved && remembered !== false
  return (
    <ConfirmDialog
      title="Rewind to this message?"
      confirmLabel="Rewind"
      busy={rewind.isPending}
      error={rewind.error?.message}
      onCancel={onClose}
      onConfirm={() =>
        rewind.mutate({ sessionId, userMessageId: messageId, resetFiles }, { onSuccess: onDone })
      }
    >
      <p>
        {running && 'Claude is stopped. '}This message and everything after it leave the chat, and
        the message goes back in the box so you can change it.
      </p>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={resetFiles}
          disabled={!filesSaved || rewind.isPending}
          onChange={(event) => remember.mutate(event.target.checked)}
          className="mt-0.5"
        />
        <span>Also put the files back to how they were before it</span>
      </label>
      <p className="text-fg-muted">
        {!filesSaved
          ? 'The files weren’t saved before this message, so they stay as they are.'
          : resetFiles
            ? 'Changes made since, including commits on this branch, are undone. The current files are saved in git first. Ignored files stay as they are.'
            : 'The files stay as they are.'}
        {resetFiles && otherChats && ' That includes changes other chats made since.'}
      </p>
    </ConfirmDialog>
  )
}

/** Asks before putting one file back as it was before a turn. */
export function UndoFileDialog({
  sessionId,
  turnId,
  path,
  onClose,
}: {
  sessionId: string
  turnId: string
  path: string
  onClose: () => void
}) {
  const undo = useUndoFileChanges()
  return (
    <ConfirmDialog
      title="Undo changes to this file?"
      confirmLabel="Undo changes"
      busy={undo.isPending}
      error={undo.error?.message}
      onCancel={onClose}
      onConfirm={() => undo.mutate({ sessionId, turnId, path }, { onSuccess: onClose })}
    >
      <p className="font-mono text-xs break-all">{path}</p>
      <p>
        It goes back to how it was before this turn, so later changes to it are undone too. Claude
        is told with your next message.
      </p>
    </ConfirmDialog>
  )
}
