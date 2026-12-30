import type { Repo } from '@batonstand/protocol'
import type { ReactNode } from 'react'

/** The repositories a change involves, one checkbox each; `children` follow the list. */
export function RepositoryPicker({
  repos,
  picked,
  onToggle,
  taken,
  reading,
  onReadingChange,
  children,
}: {
  repos: Repo[]
  picked: readonly string[]
  onToggle: (repoId: string) => void
  /** Repositories the change already has a workspace in: shown, and not to be picked. */
  taken?: ReadonlySet<string>
  /** Picked repositories that are only read, not worked in; with `onReadingChange`, each picked one can be switched. */
  reading?: ReadonlySet<string>
  onReadingChange?: (repoId: string, reading: boolean) => void
  children?: ReactNode
}) {
  return (
    <fieldset className="flex flex-col">
      <legend className="pb-1 text-fg-muted">Repositories involved</legend>
      {repos.map((repo) => (
        <div
          key={repo.id}
          className="flex items-center gap-2 border-t border-border py-1.5 first:border-t-0"
        >
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={taken?.has(repo.id)}
              checked={picked.includes(repo.id)}
              onChange={() => onToggle(repo.id)}
            />
            <b>{repo.name}</b>
            {taken?.has(repo.id) && <span className="text-xs text-fg-muted">already in it</span>}
          </label>
          {onReadingChange && picked.includes(repo.id) && (
            <ReadingSwitch
              repoName={repo.name}
              reading={reading?.has(repo.id) ?? false}
              onChange={(next) => onReadingChange(repo.id, next)}
            />
          )}
        </div>
      ))}
      {children}
    </fieldset>
  )
}

/** Whether a picked repository gets a workspace, or is only read for context. */
function ReadingSwitch({
  repoName,
  reading,
  onChange,
}: {
  repoName: string
  reading: boolean
  onChange: (reading: boolean) => void
}) {
  const option = (label: string, value: boolean, hint: string) => (
    <button
      type="button"
      aria-pressed={reading === value}
      title={hint}
      onClick={() => onChange(value)}
      className="px-2 py-0.5 text-xs text-fg-muted aria-pressed:bg-accent aria-pressed:text-white"
    >
      {label}
    </button>
  )
  return (
    <fieldset
      aria-label={`How ${repoName} is used`}
      className="ml-auto flex overflow-hidden rounded-md border border-border"
    >
      {option('Work in it', false, 'A workspace with its own branch, agent and pull request')}
      {option('Read only', true, 'Every agent in the change can read it, and none can change it')}
    </fieldset>
  )
}
