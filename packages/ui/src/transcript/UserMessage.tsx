import {
  decodeTarget,
  type FileAttachment,
  MENTION,
  type MessageAttachment,
  parseExtensionMention,
  TEMPLATE_MENTION,
} from '@batonstand/protocol'
import { Image, MessageSquare, Paperclip } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'

/** A message as typed, with each mention as its name. */
export function MessageText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let from = 0
  for (const match of text.matchAll(MENTION)) {
    const [whole, sigil, label, target = ''] = match
    parts.push(text.slice(from, match.index))
    parts.push(
      <span
        key={match.index}
        data-testid="mention"
        title={
          target.startsWith(TEMPLATE_MENTION)
            ? 'Artifact template'
            : parseExtensionMention(target)
              ? 'From an extension'
              : sigil === '@'
                ? decodeTarget(target)
                : undefined
        }
        className="baton-mention"
      >
        {sigil}
        {label}
      </span>,
    )
    from = match.index + whole.length
  }
  parts.push(text.slice(from))
  return parts
}

const IMAGE = /\.(png|jpe?g|gif|webp|heic|bmp|tiff?|svg)$/i

/** The files and review comments sent with a message, then any pictures among them. */
export function Attachments({
  attachments,
  renderImage,
}: {
  attachments: readonly MessageAttachment[]
  renderImage?: (file: FileAttachment) => ReactNode
}) {
  const pictures = attachments.filter(
    (a): a is FileAttachment => a.kind === 'file' && IMAGE.test(a.name),
  )
  const list = (
    <ul aria-label="Attachments" className="mt-1 flex flex-wrap gap-1">
      {attachments.map((attachment) => {
        const review = attachment.kind === 'review'
        const Icon = review ? MessageSquare : IMAGE.test(attachment.name) ? Image : Paperclip
        return (
          <li
            key={attachment.path}
            data-testid="attachment"
            title={attachment.path}
            className="flex max-w-full items-center gap-1 rounded-md border border-border bg-bg-elevated px-2 py-0.5 text-xs text-fg-muted"
          >
            <Icon className="size-3 shrink-0" aria-hidden />
            <span className="truncate">
              {review ? `Review comments · ${attachment.threads}` : attachment.name}
            </span>
          </li>
        )
      })}
    </ul>
  )
  if (!renderImage || pictures.length === 0) return list
  return (
    <>
      {list}
      <div className="mt-1 flex flex-wrap gap-1">
        {pictures.map((file) => (
          <Fragment key={file.path}>{renderImage(file)}</Fragment>
        ))}
      </div>
    </>
  )
}
