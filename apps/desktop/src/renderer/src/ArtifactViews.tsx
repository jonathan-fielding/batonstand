import { artifactUrl } from '@batonstand/protocol'
import { PanelRight, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useArtifact, useArtifactsEnabled } from './artifacts.ts'
import { DeleteArtifactDialog } from './DeleteArtifactDialog.tsx'
import { useCenterTabs } from './diffs.ts'

/** The shape of a page that doesn't say its own. */
const DEFAULT_RATIO = 16 / 10

/**
 * A published page. Sandboxed with scripts only: it has an origin of its own, so it can reach
 * neither the app nor the disk, and its policy lets it load nothing.
 */
function Frame({
  artifactId,
  version,
  title,
}: {
  artifactId: string
  version: number
  title: string
}) {
  return (
    <iframe
      key={`${artifactId}/${version}`}
      data-testid="artifact-frame"
      title={title}
      src={artifactUrl(artifactId, version)}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      loading="lazy"
      className="h-full w-full border-0 bg-bg"
    />
  )
}

/** A page drawn small, to look at but not to use: the card around it does what clicks do. */
export function Thumbnail({ url, title }: { url: string; title: string }) {
  return (
    <div className="relative aspect-video overflow-hidden bg-bg">
      {/* Drawn at two and a half times the size, then scaled down. */}
      <iframe
        title={title}
        src={url}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        tabIndex={-1}
        className="pointer-events-none absolute top-0 left-0 h-[250%] w-[250%] origin-top-left scale-40 border-0"
      />
    </div>
  )
}

/** A version an agent embedded in its message, with a way to give it a tab. */
export function ArtifactEmbed({ artifactId, version }: { artifactId: string; version: number }) {
  const enabled = useArtifactsEnabled()
  const found = useArtifact(enabled ? artifactId : undefined)
  const shown = found.data?.versions.find((v) => v.version === version)
  if (!enabled) {
    return <p className="my-2 text-sm text-fg-muted">An artifact: artifacts are turned off.</p>
  }
  if (found.error || (found.data && !shown)) {
    return <p className="my-2 text-sm text-fg-muted">This artifact isn’t here any more.</p>
  }
  if (!found.data || !shown) return <p className="my-2 text-sm text-fg-muted">Loading…</p>
  const { workspaceId } = found.data.artifact
  return (
    <figure
      data-testid="artifact-embed"
      className="my-2 overflow-hidden rounded-md border border-border"
    >
      <figcaption className="flex items-center gap-2 border-b border-border bg-bg-elevated px-3 py-1 text-xs">
        <span className="truncate font-medium">{shown.title}</span>
        <span className="text-fg-muted">v{version}</span>
        <button
          type="button"
          onClick={() => useCenterTabs.getState().openArtifact(workspaceId, artifactId, version)}
          className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
        >
          <PanelRight className="size-3.5" aria-hidden />
          Open in tab
        </button>
      </figcaption>
      {/* As wide as the message, but never taller than reads well. */}
      <div
        className="mx-auto max-h-112 w-full"
        style={{ aspectRatio: shown.aspectRatio ?? DEFAULT_RATIO }}
      >
        <Frame artifactId={artifactId} version={version} title={shown.title} />
      </div>
    </figure>
  )
}

/** An artifact in a tab of its own, any of its versions. */
export function ArtifactTab({
  workspaceId,
  artifactId,
  version,
}: {
  workspaceId: string
  artifactId: string
  version: number
}) {
  const found = useArtifact(artifactId)
  const shown = found.data?.versions.find((v) => v.version === version)
  const [deleting, setDeleting] = useState(false)
  return (
    <section
      aria-label={`Artifact ${shown?.title ?? ''}`}
      className="flex min-h-0 flex-1 flex-col gap-1"
    >
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        <p className="min-w-0 flex-1 truncate font-mono select-text">
          {found.data && `.context/artifacts/${found.data.artifact.directory}`}
        </p>
        {found.data && (
          <select
            aria-label="Version"
            value={version}
            onChange={(event) =>
              useCenterTabs
                .getState()
                .openArtifact(workspaceId, artifactId, Number(event.target.value))
            }
            className="rounded-md border border-border bg-bg-elevated px-1 py-0.5"
          >
            {found.data.versions.map((v) => (
              <option key={v.version} value={v.version}>
                Version {v.version}
                {v.version === found.data.artifact.version ? ' (latest)' : ''}
              </option>
            ))}
          </select>
        )}
        {found.data && (
          <button
            type="button"
            aria-label="Delete artifact"
            title="Delete this artifact"
            onClick={() => setDeleting(true)}
            className="rounded-md border border-border p-1 hover:text-danger"
          >
            <Trash2 className="size-3.5" aria-hidden />
          </button>
        )}
      </div>
      {deleting && found.data && (
        <DeleteArtifactDialog artifact={found.data.artifact} onClose={() => setDeleting(false)} />
      )}
      {found.error ? (
        <p role="alert" className="text-sm text-danger">
          {found.error.message}
        </p>
      ) : !found.data || !shown ? (
        <p className="m-auto text-sm text-fg-muted">Loading…</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
          <Frame artifactId={artifactId} version={version} title={shown.title} />
        </div>
      )}
    </section>
  )
}
