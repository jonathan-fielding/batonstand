import { FolderGit2 } from 'lucide-react'
import { useRepos } from '../repositories.ts'
import { useSelection } from '../selection.ts'

/** Settings → Repositories: each repository's own settings are one click away. */
export function RepositoriesPage() {
  const repos = useRepos().data
  const select = useSelection((state) => state.select)
  if (!repos) return null
  if (repos.length === 0) {
    return (
      <p className="text-sm text-fg-muted">Add a repository from the sidebar to see it here.</p>
    )
  }
  return (
    <ul aria-label="Repositories" className="flex flex-col">
      {repos.map((repo) => (
        <li key={repo.id} className="border-b border-border last:border-b-0">
          <button
            type="button"
            onClick={() => select({ kind: 'repo', id: repo.id })}
            className="flex w-full items-center gap-3 py-3 text-left hover:bg-fg/5"
          >
            <FolderGit2 className="size-4 shrink-0 text-fg-muted" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{repo.name}</span>
              <span className="block truncate text-xs text-fg-muted">{repo.rootPath}</span>
            </span>
            <span className="text-xs text-fg-muted">Open settings</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
