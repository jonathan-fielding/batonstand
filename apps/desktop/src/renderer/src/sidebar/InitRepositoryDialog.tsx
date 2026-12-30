import { ConfirmDialog } from '../ConfirmDialog.tsx'

/** A picked folder isn't a git repository: offer to make it one. */
export function InitRepositoryDialog({
  path,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  path: string
  busy: boolean
  error?: string
  onConfirm: (path: string) => void
  onCancel: () => void
}) {
  const name = path.split('/').filter(Boolean).pop() ?? path
  return (
    <ConfirmDialog
      title="Not a git repository"
      confirmLabel={busy ? 'Creating…' : 'Create repository'}
      busy={busy}
      error={error}
      onConfirm={() => onConfirm(path)}
      onCancel={onCancel}
    >
      <p>
        “{name}” isn’t a git repository. Batonstand needs one: each workspace is a git worktree on
        its own branch.
      </p>
      <p className="text-fg-muted">
        Create one here? This runs <code>git init</code> in{' '}
        <span className="break-all">{path}</span> and commits the files in it as the first commit.
        Files a <code>.gitignore</code> leaves out aren’t committed, so add one first if the folder
        holds secrets or build output.
      </p>
    </ConfirmDialog>
  )
}
