import type { FileAttachment } from '@batonstand/protocol'
import { type LucideIcon, Paperclip, X } from 'lucide-react'
import { useRef } from 'react'
import { useAttachmentImage } from './attachments.ts'

/** Something waiting to go with the message, with a button to take it off. */
export function Chip({
  icon: Icon,
  picture,
  label,
  title,
  remove,
  onRemove,
}: {
  icon: LucideIcon
  /** A small preview, in place of the icon. */
  picture?: string | null
  label: string
  title?: string
  remove: string
  onRemove: () => void
}) {
  return (
    <li
      data-testid="composer-attachment"
      title={title}
      className="flex max-w-full items-center gap-1 rounded-md border border-border bg-bg-elevated py-0.5 pr-1 pl-2 text-xs"
    >
      {picture ? (
        <img src={picture} alt="" className="size-6 shrink-0 rounded object-cover" />
      ) : (
        <Icon className="size-3 shrink-0 text-fg-muted" aria-hidden />
      )}
      <span className="truncate">{label}</span>
      <button
        type="button"
        aria-label={remove}
        onClick={onRemove}
        className="rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
      >
        <X className="size-3" aria-hidden />
      </button>
    </li>
  )
}

/** An attached file's chip, with a preview if it's a picture. */
export function FileChip({
  workspaceId,
  file,
  onRemove,
}: {
  workspaceId: string | null
  file: FileAttachment
  onRemove: () => void
}) {
  const image = useAttachmentImage(workspaceId, file.path)
  return (
    <Chip
      icon={Paperclip}
      picture={image.data}
      title={file.path}
      label={file.name}
      remove={`Remove ${file.name}`}
      onRemove={onRemove}
    />
  )
}

/** A sent picture in the transcript; clicking it shows it large. */
export function SentImage({ workspaceId, file }: { workspaceId: string; file: FileAttachment }) {
  const image = useAttachmentImage(workspaceId, file.path)
  const dialog = useRef<HTMLDialogElement>(null)
  if (!image.data) return null
  return (
    <>
      <button
        type="button"
        aria-label={`Preview ${file.name}`}
        onClick={() => dialog.current?.showModal()}
        className="rounded-md border border-border bg-bg-elevated p-1"
      >
        <img src={image.data} alt={file.name} className="max-h-32 max-w-64 rounded" />
      </button>
      {/* A click anywhere closes it, as Esc does. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a modal dialog */}
      <dialog
        ref={dialog}
        aria-label={file.name}
        onClick={() => dialog.current?.close()}
        className="m-auto rounded-xl border border-border bg-bg p-2 shadow-2xl backdrop:bg-black/60"
      >
        <img src={image.data} alt={file.name} className="max-h-[85vh] max-w-[85vw]" />
      </dialog>
    </>
  )
}
