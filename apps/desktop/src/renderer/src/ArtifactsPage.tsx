import { type Artifact, artifactUrl, type Repo, type Workspace } from '@batonstand/protocol'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Thumbnail } from './ArtifactViews.tsx'
import { useAllArtifacts, useArtifactsEnabled } from './artifacts.ts'
import { DeleteArtifactDialog } from './DeleteArtifactDialog.tsx'
import { useCenterTabs } from './diffs.ts'
import { AddFirstRepository } from './RepositoriesView.tsx'
import { useSelection } from './selection.ts'
import { timeAgo } from './sidebar-model.ts'
import { PAGE_TITLE } from './ui.tsx'
import { useNow } from './workspace-bits.tsx'

/** Opens an artifact's latest version in its workspace. */
function open({ id, workspaceId, version }: Artifact) {
  useCenterTabs.getState().openArtifact(workspaceId, id, version)
  useSelection.getState().select({ kind: 'workspace', id: workspaceId })
}

/** Every workspace's artifacts on one page, archived ones' too. */
export function ArtifactsPage({
  workspaces,
  repos,
}: {
  /** Archived ones too. */
  workspaces: Workspace[]
  repos: Repo[]
}) {
  const enabled = useArtifactsEnabled()
  const list = useAllArtifacts()
  const [search, setSearch] = useState('')
  const [deleting, setDeleting] = useState<Artifact>()
  const now = useNow()
  const rows = (list.data?.artifacts ?? []).flatMap((artifact) => {
    const workspace = workspaces.find((w) => w.id === artifact.workspaceId)
    if (!workspace) return []
    const repo = repos.find((r) => r.id === workspace.repoId)?.name ?? ''
    return [{ artifact, workspace, repo }]
  })
  // Every word must be found somewhere, as on Home.
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = rows.filter(({ artifact, workspace, repo }) => {
    const text = `${artifact.title} ${artifact.directory} ${workspace.name} ${repo}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
  return (
    <section aria-label="Artifacts" className="flex min-h-0 flex-1 flex-col gap-4 px-6 pb-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className={`mr-auto ${PAGE_TITLE}`}>Artifacts</h1>
        {enabled && rows.length > 0 && (
          <input
            type="search"
            aria-label="Search artifacts"
            placeholder="Search artifacts"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="w-64 rounded-md border border-border bg-bg px-2 py-1 text-sm"
          />
        )}
      </header>
      {repos.length === 0 ? (
        <AddFirstRepository>
          The pages agents make for you, such as diagrams, reports and charts, show here. Add a
          repository, then ask Claude in a workspace to make one.
        </AddFirstRepository>
      ) : !enabled ? (
        <p className="m-auto text-sm text-fg-muted">
          Artifacts are turned off.{' '}
          <button
            type="button"
            className="text-accent underline"
            onClick={() => useSelection.getState().select({ kind: 'settings', id: 'artifacts' })}
          >
            Turn them on in Settings
          </button>
        </p>
      ) : list.error ? (
        <p role="alert" className="text-sm text-danger">
          {list.error.message}
        </p>
      ) : !list.data ? (
        <p className="m-auto text-sm text-fg-muted">Loading…</p>
      ) : shown.length === 0 ? (
        <p className="m-auto text-sm text-fg-muted">
          {rows.length > 0
            ? 'No artifacts match.'
            : 'No artifacts yet. Ask Claude in a workspace to make one.'}
        </p>
      ) : (
        <ul className="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] content-start gap-4 overflow-y-auto">
          {shown.map(({ artifact, workspace, repo }) => (
            <li
              key={artifact.id}
              data-artifact={artifact.directory}
              className="group relative overflow-hidden rounded-lg border border-border"
            >
              <Thumbnail
                url={artifactUrl(artifact.id, artifact.version)}
                title={`Preview of ${artifact.title}`}
              />
              {/* The whole card opens it. */}
              <button
                type="button"
                onClick={() => open(artifact)}
                className="flex w-full flex-col gap-0.5 border-t border-border bg-bg-elevated px-3 py-2 text-left text-sm after:absolute after:inset-0 hover:bg-fg/5"
              >
                <span className="truncate font-medium">{artifact.title}</span>
                <span className="truncate text-xs text-fg-muted">
                  {workspace.name}
                  {repo && ` · ${repo}`}
                  {workspace.state === 'archived' && ' · archived'}
                </span>
                <span className="text-xs text-fg-muted">
                  v{artifact.version} · {timeAgo(artifact.updatedAt, now)}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Delete ${artifact.title}`}
                title="Delete"
                onClick={() => setDeleting(artifact)}
                className="absolute top-2 right-2 z-10 rounded-md border border-border bg-bg-elevated p-1 text-fg-muted opacity-0 group-hover:opacity-100 hover:text-danger focus-visible:opacity-100"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <DeleteArtifactDialog artifact={deleting} onClose={() => setDeleting(undefined)} />
      )}
    </section>
  )
}
