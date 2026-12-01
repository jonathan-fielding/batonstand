import type { Artifact } from '@batonstand/protocol'
import { useDeleteArtifact } from './artifacts.ts'
import { ConfirmDialog } from './ConfirmDialog.tsx'

export function DeleteArtifactDialog({
  artifact,
  onClose,
}: {
  artifact: Artifact
  onClose: () => void
}) {
  const remove = useDeleteArtifact()
  const { version } = artifact
  return (
    <ConfirmDialog
      title={`Delete “${artifact.title}”?`}
      confirmLabel="Delete"
      cautious
      busy={remove.isPending}
      error={remove.error?.message}
      onCancel={onClose}
      onConfirm={() => remove.mutate(artifact, { onSuccess: onClose })}
    >
      <p>
        This permanently deletes {version === 1 ? 'its published page' : `all ${version} versions`}.
        The files in <span className="font-mono">.context/artifacts/{artifact.directory}</span> are
        kept.
      </p>
    </ConfirmDialog>
  )
}
