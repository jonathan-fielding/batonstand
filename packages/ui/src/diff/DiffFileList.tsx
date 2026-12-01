import type { DiffFile } from '@batonstand/protocol'
import { MessageSquare } from 'lucide-react'
import { type KeyboardEvent, useEffect, useRef } from 'react'
import { ChangeCounts } from '../transcript/DiffView.tsx'

const STATUS: Record<string, { name: string; color: string }> = {
  A: { name: 'Added', color: 'text-success' },
  M: { name: 'Modified', color: 'text-warning' },
  D: { name: 'Deleted', color: 'text-danger' },
  R: { name: 'Renamed', color: 'text-accent' },
  T: { name: 'Type changed', color: 'text-warning' },
}

const split = (path: string) => {
  const slash = path.lastIndexOf('/')
  return { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

/** ⌃V, which marks the file shown as viewed. */
export const isViewedKey = (event: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
}) => event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'v'

/**
 * The files a workspace changed, each with a "viewed" box. ↑ and ↓ move through them, ⌃V
 * marks the selected one viewed, and Esc closes its diff.
 */
export function DiffFileList({
  files,
  selected,
  focusRequest = 0,
  onSelect,
  onViewed,
  onClose,
  comments,
}: {
  files: readonly DiffFile[]
  selected: string | undefined
  /** Goes up each time the keyboard should move to the list. */
  focusRequest?: number
  onSelect: (path: string) => void
  /** Left out where files aren't marked as viewed. */
  onViewed?: (file: DiffFile, viewed: boolean) => void
  onClose?: () => void
  /** Open comment threads, counted by file. */
  comments?: ReadonlyMap<string, number>
}) {
  const list = useRef<HTMLUListElement>(null)
  const focusRow = (path: string | undefined) => {
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>('button[data-path]') ?? [])]
    const row = rows.find((button) => button.dataset.path === path) ?? rows[0]
    row?.focus()
  }
  // Only requests made while the list is shown move the keyboard to it.
  const handled = useRef(focusRequest)
  useEffect(() => {
    if (focusRequest === handled.current) return
    handled.current = focusRequest
    focusRow(selected)
  })

  const onKeyDown = (event: KeyboardEvent) => {
    const index = files.findIndex((file) => file.path === selected)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = files[index < 0 ? 0 : Math.min(files.length - 1, Math.max(0, index + step))]
      if (!next) return
      onSelect(next.path)
      focusRow(next.path)
    } else if (event.key === 'Escape') {
      onClose?.()
    } else if (isViewedKey(event)) {
      event.preventDefault()
      const file = files[index]
      if (file) onViewed?.(file, !file.viewed)
    }
  }

  return (
    <ul ref={list} aria-label="Changed files" onKeyDown={onKeyDown} className="text-sm">
      {files.map((file) => {
        const { folder, name } = split(file.path)
        const status = STATUS[file.status] ?? { name: 'Changed', color: 'text-fg-muted' }
        return (
          <li
            key={file.path}
            data-status={file.status}
            className={`flex items-center gap-2 rounded-md px-1.5 ${
              file.path === selected ? 'bg-fg/10' : 'hover:bg-fg/5'
            }`}
          >
            {onViewed && (
              <input
                type="checkbox"
                aria-label={`Viewed ${file.path}`}
                title="Viewed (⌃V)"
                checked={file.viewed}
                onChange={(event) => onViewed(file, event.target.checked)}
                className="accent-accent"
              />
            )}
            <button
              type="button"
              data-path={file.path}
              aria-current={file.path === selected}
              title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
              onClick={() => onSelect(file.path)}
              className={`flex min-w-0 flex-1 items-center gap-2 py-1 text-left ${
                onViewed && file.viewed ? 'opacity-50' : ''
              }`}
            >
              <span className={`w-3 shrink-0 text-center font-mono text-xs ${status.color}`}>
                <span aria-hidden>{file.status}</span>
                <span className="sr-only">{status.name}</span>
              </span>
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span
                  className={`max-w-full shrink-0 truncate ${file.status === 'D' ? 'line-through' : ''}`}
                >
                  {name}
                </span>
                <span className="min-w-0 truncate text-xs text-fg-muted">{folder}</span>
              </span>
              {comments?.has(file.path) && (
                <span className="flex shrink-0 items-center gap-0.5 text-xs text-fg-muted">
                  <MessageSquare className="size-3" aria-hidden />
                  {comments.get(file.path)}
                  <span className="sr-only">comments</span>
                </span>
              )}
              {file.isBinary ? (
                <span className="text-xs text-fg-muted">binary</span>
              ) : (
                <ChangeCounts added={file.linesAdded} removed={file.linesRemoved} />
              )}
            </button>
          </li>
        )
      })}
    </ul>
  )
}
