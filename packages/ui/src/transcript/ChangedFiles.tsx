import type { CheckpointFileChange } from '@batonstand/protocol'
import { Undo2 } from 'lucide-react'
import { useState } from 'react'
import { ChangeCounts } from './DiffView.tsx'

const CHIP = 'flex items-center gap-1.5 rounded-md border border-border bg-bg-elevated px-2 py-0.5'
const STEP = 3

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

function Chip({
  file,
  label,
  undone,
  onUndo,
}: {
  /** What the chip calls the file. */
  label: string
  file: CheckpointFileChange
  undone: boolean
  onUndo?: (path: string) => void
}) {
  const path = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path
  return (
    <li title={path} data-status={file.status} className={`group ${CHIP} max-w-full`}>
      <span className={`min-w-0 truncate ${file.status === 'D' ? 'line-through' : ''}`}>
        {label}
      </span>
      {file.isBinary ? (
        <span className="text-fg-muted">binary</span>
      ) : (
        <ChangeCounts added={file.linesAdded} removed={file.linesRemoved} />
      )}
      {undone ? (
        <span className="text-fg-muted">undone</span>
      ) : (
        onUndo && (
          <button
            type="button"
            aria-label={`Undo changes to ${file.path}`}
            title="Undo these changes"
            onClick={() => onUndo(file.path)}
            className="-mr-1 rounded p-0.5 text-fg-muted opacity-0 group-hover:opacity-100 hover:bg-fg/10 hover:text-fg focus-visible:opacity-100"
          >
            <Undo2 className="size-3" aria-hidden />
          </button>
        )
      )}
    </li>
  )
}

/**
 * The files a turn changed (turn footer): up to three chips; with more, two and
 * a button that shows three more at a time, next to the totals of those still hidden.
 */
export function ChangedFiles({
  files,
  undone = [],
  onUndo,
  onShow,
}: {
  files: readonly CheckpointFileChange[]
  /** Files whose changes have been undone. */
  undone?: readonly string[]
  /** Offers to undo a file's changes; left out while that isn't possible. */
  onUndo?: (path: string) => void
  /** Offers the turn's changes line by line. */
  onShow?: () => void
}) {
  const [shown, setShown] = useState(files.length > STEP ? STEP - 1 : STEP)
  const hidden = files.slice(shown)
  // Files of the same name are told apart by where they are.
  const names = files.map((file) => fileName(file.path))
  const labelOf = (path: string) =>
    names.indexOf(fileName(path)) === names.lastIndexOf(fileName(path)) ? fileName(path) : path
  const total = (key: 'linesAdded' | 'linesRemoved') =>
    hidden.reduce((sum, file) => sum + file[key], 0)
  return (
    <ul
      aria-label={`${files.length} changed ${files.length === 1 ? 'file' : 'files'}`}
      data-testid="changed-files"
      className="flex flex-wrap items-center gap-1.5 text-xs select-text"
    >
      {files.slice(0, shown).map((file) => (
        <Chip
          key={file.path}
          file={file}
          label={labelOf(file.path)}
          undone={undone.includes(file.path)}
          onUndo={onUndo}
        />
      ))}
      {hidden.length > 0 && (
        <>
          <li>
            <button
              type="button"
              aria-label={`Show ${Math.min(STEP, hidden.length)} more changed ${
                hidden.length === 1 ? 'file' : 'files'
              }`}
              onClick={() => setShown(shown + STEP)}
              className={`${CHIP} text-fg-muted hover:bg-fg/10 hover:text-fg`}
            >
              +{hidden.length} more
            </button>
          </li>
          <li className="px-1" data-testid="hidden-totals">
            <ChangeCounts added={total('linesAdded')} removed={total('linesRemoved')} />
          </li>
        </>
      )}
      {onShow && (
        <li>
          <button
            type="button"
            onClick={onShow}
            className="rounded px-1.5 py-0.5 text-fg-muted underline-offset-2 hover:text-fg hover:underline"
          >
            View diff
          </button>
        </li>
      )}
    </ul>
  )
}
