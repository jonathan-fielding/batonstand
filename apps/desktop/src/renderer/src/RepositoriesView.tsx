import type { Repo, Workspace } from '@batonstand/protocol'
import { useRemoveRequest } from './RemoveRepository.tsx'
import { useAddRepository } from './repositories.ts'
import { InitRepositoryDialog } from './Sidebar.tsx'
import { useSelection } from './selection.ts'
import { BUTTON, PAGE_TITLE, PRIMARY } from './ui.tsx'

/** Every repository added to the app: where it is, and its workspaces. */
export function RepositoriesView({
  repos,
  workspaces,
}: {
  repos: Repo[]
  /** Live and archived. */
  workspaces: Workspace[]
}) {
  const select = useSelection((state) => state.select)
  const add = useAddRepository()
  return (
    <section
      aria-label="Repositories"
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-6"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-col gap-1">
          <h1 className={PAGE_TITLE}>Repositories</h1>
          <p className="text-sm text-fg-muted">
            The repositories your changes and workspaces are made in.
          </p>
        </div>
        <button
          type="button"
          className={PRIMARY}
          disabled={add.isPending}
          onClick={() => add.mutate(undefined)}
        >
          {add.isPending ? 'Adding…' : 'Add repository…'}
        </button>
      </header>
      {add.error && !add.needsInit && (
        <p role="alert" className="text-sm text-danger">
          {add.error.message}
        </p>
      )}
      {add.needsInit && (
        <InitRepositoryDialog
          path={add.needsInit}
          busy={add.isPending}
          error={add.error?.message}
          onConfirm={(path) => add.init(path)}
          onCancel={add.cancelInit}
        />
      )}
      <ul className="flex flex-col gap-2">
        {repos.length === 0 && (
          <li className="py-8 text-center text-sm text-fg-muted">
            No repositories yet. Add one to begin.
          </li>
        )}
        {repos.map((repo) => {
          const own = workspaces.filter((w) => w.repoId === repo.id)
          const live = own.filter((w) => w.state !== 'archived').length
          return (
            <li
              key={repo.id}
              data-repo-row={repo.name}
              className="flex items-center gap-4 rounded-lg border border-border bg-bg-elevated px-4 py-3"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{repo.name}</span>
                <span className="truncate text-xs text-fg-muted select-text">{repo.rootPath}</span>
                <span className="truncate text-xs text-fg-muted select-text">
                  {repo.remoteUrl ?? 'No remote'} · default branch {repo.defaultBranch}
                </span>
              </div>
              <span className="shrink-0 text-xs text-fg-muted">
                {live} open · {own.length - live} archived
              </span>
              <button
                type="button"
                className={BUTTON}
                onClick={() => select({ kind: 'repo', id: repo.id })}
              >
                Settings
              </button>
              <button
                type="button"
                className={BUTTON}
                onClick={() => useRemoveRequest.getState().ask(repo.id)}
              >
                Remove…
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
