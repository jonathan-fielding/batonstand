import type { FileAttachment } from '@batonstand/protocol'
import { MarkdownImages } from '@batonstand/ui/transcript'
import { type LucideIcon, Paperclip, X } from 'lucide-react'
import { type ReactNode, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAttachmentImage, useMessageImage } from './attachments.ts'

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
  if (!image.data) return null
  return <Enlargeable src={image.data} name={file.name} small="max-h-32 max-w-64" />
}

/**
 * A picture an agent's message shows, read from its workspace. One the app can't show, such as
 * one on the web or outside the workspace, is left as its description.
 */
export function MessageImage({
  workspaceId,
  src,
  alt,
}: {
  workspaceId: string
  src: string
  alt: string
}) {
  const image = useMessageImage(workspaceId, src)
  if (image.data) return <Enlargeable src={image.data} name={alt} small="max-h-96 max-w-full" />
  if (image.isPending && image.fetchStatus !== 'idle') return null
  return <span className="text-fg-muted">{alt || src}</span>
}

/** Lets the Markdown inside show the workspace's pictures. */
export function WorkspaceImages({
  workspaceId,
  children,
}: {
  workspaceId: string
  children: ReactNode
}) {
  const render = useCallback(
    (src: string, alt: string) => <MessageImage workspaceId={workspaceId} src={src} alt={alt} />,
    [workspaceId],
  )
  return <MarkdownImages value={render}>{children}</MarkdownImages>
}

function Enlargeable({ src, name, small }: { src: string; name: string; small: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <button
        type="button"
        aria-label={name ? `Preview ${name}` : 'Preview picture'}
        onClick={() => dialog.current?.showModal()}
        className="inline-block rounded-md border border-border bg-bg-elevated p-1 align-top"
      >
        <img src={src} alt={name} className={`rounded ${small}`} />
      </button>
      {/* In the body: a message's picture sits in a paragraph, which can't hold a dialog. */}
      {createPortal(
        // A click anywhere closes it, as Esc does.
        // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes a modal dialog
        <dialog
          ref={dialog}
          aria-label={name}
          onClick={() => dialog.current?.close()}
          className="m-auto rounded-xl border border-border bg-bg p-2 shadow-2xl backdrop:bg-black/60"
        >
          <img src={src} alt={name} className="max-h-[85vh] max-w-[85vw]" />
        </dialog>,
        document.body,
      )}
    </>
  )
}
