import type { Repo } from '@batonstand/protocol'
import type { ReactNode } from 'react'

/** The repositories a change involves, one checkbox each; `children` follow the list. */
export function RepositoryPicker({
  repos,
  picked,
  onToggle,
  taken,
  children,
}: {
  repos: Repo[]
  picked: readonly string[]
  onToggle: (repoId: string) => void
  /** Repositories the change already has a workspace in: shown, and not to be picked. */
  taken?: ReadonlySet<string>
  children?: ReactNode
}) {
  return (
    <fieldset className="flex flex-col">
      <legend className="pb-1 text-fg-muted">Repositories involved</legend>
      {repos.map((repo) => (
        <label
          key={repo.id}
          className="flex items-center gap-2 border-t border-border py-1.5 first:border-t-0"
        >
          <input
            type="checkbox"
            disabled={taken?.has(repo.id)}
            checked={picked.includes(repo.id)}
            onChange={() => onToggle(repo.id)}
          />
          <b>{repo.name}</b>
          {taken?.has(repo.id) && <span className="text-xs text-fg-muted">already in it</span>}
        </label>
      ))}
      {children}
    </fieldset>
  )
}
