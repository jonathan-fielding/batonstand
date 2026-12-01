import type { Workspace } from '@batonstand/protocol'
import { AppWindow, File as FileIcon } from 'lucide-react'
import { useArtifacts, usePublish } from './artifacts.ts'
import { useCenterTabs } from './diffs.ts'

const ROW = 'flex w-full min-w-0 items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-fg/5'
const HEADING = 'px-1.5 pt-1 text-xs font-medium text-fg-muted'

/**
 * The right panel's Artifacts: the workspace's published pages, folders
 * waiting to be published, and the other files in `.context`.
 */
export function ArtifactList({ workspace }: { workspace: Workspace }) {
  const { id } = workspace
  const list = useArtifacts(id)
  const publish = usePublish(id)
  const { openArtifact, openView } = useCenterTabs()
  const archived = workspace.state === 'archived'
  if (list.error) {
    return (
      <p role="alert" className="text-sm text-danger">
        {list.error.message}
      </p>
    )
  }
  if (!list.data) return <p className="m-auto text-sm text-fg-muted">Loading…</p>
  const { artifacts, unpublished, files, truncated } = list.data
  if (artifacts.length + unpublished.length + files.length === 0) {
    return (
      <p className="m-auto text-center text-sm text-fg-muted">
        No artifacts yet. Ask Claude to make one, such as a diagram of how something works.
      </p>
    )
  }
  return (
    <div data-testid="artifact-list" className="min-h-0 flex-1 overflow-y-auto text-sm">
      {artifacts.length + unpublished.length > 0 && (
        <ul aria-label="Artifacts">
          {artifacts.map((artifact) => (
            <li key={artifact.id}>
              <button
                type="button"
                title={`.context/artifacts/${artifact.directory}`}
                onClick={() => openArtifact(id, artifact.id, artifact.version)}
                className={ROW}
              >
                <AppWindow className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <span className="truncate">{artifact.title}</span>
                <span className="ml-auto shrink-0 text-xs text-fg-muted">v{artifact.version}</span>
              </button>
            </li>
          ))}
          {!archived &&
            unpublished.map((directory) => (
              <li key={directory} className="flex items-center gap-2 px-1.5 py-1">
                <AppWindow className="size-4 shrink-0 text-fg-muted/50" aria-hidden />
                <span className="truncate text-fg-muted">{directory}</span>
                <button
                  type="button"
                  aria-label={`Publish ${directory}`}
                  disabled={publish.isPending}
                  onClick={() =>
                    publish.mutate(directory, {
                      onSuccess: ({ artifact }) => openArtifact(id, artifact.id, artifact.version),
                    })
                  }
                  className="ml-auto shrink-0 rounded-md border border-border px-2 py-0.5 text-xs hover:bg-fg/5 disabled:opacity-40"
                >
                  Publish
                </button>
              </li>
            ))}
        </ul>
      )}
      {publish.error && (
        <p role="alert" className="px-1.5 text-danger">
          {publish.error.message}
        </p>
      )}
      {files.length > 0 && (
        <>
          <h3 className={HEADING}>Files in .context</h3>
          <ul aria-label="Files in .context">
            {files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  title={file.path}
                  onClick={() => openView(id, file.path)}
                  className={ROW}
                >
                  <FileIcon className="size-4 shrink-0 text-fg-muted" aria-hidden />
                  <span className="truncate">{file.path.replace(/^\.context\//, '')}</span>
                </button>
              </li>
            ))}
          </ul>
          {truncated && (
            <p className="px-1.5 text-xs text-fg-muted">Only the latest files are listed.</p>
          )}
        </>
      )}
    </div>
  )
}
