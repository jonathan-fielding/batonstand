import type { Repo, Workspace } from '@batonstand/protocol'
import { type ReactNode, useState } from 'react'
import { useRemoveRequest } from './RemoveRepository.tsx'
import { useAddRepository, useRepoDescription } from './repositories.ts'
import { InitRepositoryDialog } from './Sidebar.tsx'
import { useSelection } from './selection.ts'
import { useShortcuts } from './shortcuts.ts'
import { BUTTON, PAGE_TITLE, PRIMARY } from './ui.tsx'

/** Why adding a repository failed, or the question whether to make a plain folder one. */
function AddingFeedback({ add }: { add: ReturnType<typeof useAddRepository> }) {
  return (
    <>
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
    </>
  )
}

/**
 * What a page has in place of its content until there is a repository: what it will show
 * (`children`), and the way to add one.
 */
export function AddFirstRepository({ children }: { children: ReactNode }) {
  const add = useAddRepository()
  const shortcut = useShortcuts()
  return (
    <div className="m-auto flex max-w-md flex-col items-center gap-3 px-6 text-center">
      <p className="text-fg-muted">{children}</p>
      <button
        type="button"
        className={PRIMARY}
        disabled={add.isPending}
        onClick={() => add.mutate(undefined)}
      >
        {add.isPending ? 'Adding…' : 'Add a repository'}
      </button>
      <p className="text-xs text-fg-muted">
        Choose a folder with a Git repository in it ({shortcut('add-repository')}).
      </p>
      <AddingFeedback add={add} />
    </div>
  )
}

/** More repositories than this get a search box. */
const SEARCH_FROM = 6

/** What the repository says it is, and its website, under its name; nothing if it's silent. */
function About({ repoId }: { repoId: string }) {
  const found = useRepoDescription(repoId).data
  if (!found || (!found.description && !found.homepage)) return null
  const { description, homepage } = found
  return (
    <div className="flex flex-col gap-0.5 pb-1">
      {description && (
        <p
          data-testid="repo-description"
          title={description.source === 'github' ? 'From GitHub' : 'From package.json'}
          className="line-clamp-2 text-sm text-fg-muted"
        >
          {description.text}
        </p>
      )}
      {homepage && (
        <a
          data-testid="repo-homepage"
          href={homepage}
          target="_blank"
          rel="noreferrer"
          className="truncate text-xs text-accent hover:underline"
        >
          {homepage.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        </a>
      )}
    </div>
  )
}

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
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const shown = wanted
    ? repos.filter((repo) =>
        [repo.name, repo.rootPath, repo.remoteUrl ?? ''].some((text) =>
          text.toLowerCase().includes(wanted),
        ),
      )
    : repos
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
      <AddingFeedback add={add} />
      {repos.length > SEARCH_FROM && (
        <input
          type="search"
          aria-label="Search repositories"
          placeholder="Search repositories"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full max-w-sm rounded-md border border-border bg-bg px-3 py-1.5 text-sm"
        />
      )}
      {repos.length === 0 && (
        <p className="py-8 text-center text-sm text-fg-muted">
          Add a repository to begin: changes and workspaces are made in one.
        </p>
      )}
      {repos.length > 0 && shown.length === 0 && (
        <p className="py-8 text-center text-sm text-fg-muted">No repository matches “{query}”.</p>
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] gap-3">
        {shown.map((repo) => {
          const own = workspaces.filter((w) => w.repoId === repo.id)
          const live = own.filter((w) => w.state !== 'archived').length
          return (
            <li
              key={repo.id}
              data-repo-row={repo.name}
              className="flex flex-col gap-3 rounded-lg border border-border bg-bg-elevated p-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm font-medium">{repo.name}</span>
                <About repoId={repo.id} />
                <span className="truncate text-xs text-fg-muted select-text" title={repo.rootPath}>
                  {repo.rootPath}
                </span>
                <span className="truncate text-xs text-fg-muted select-text">
                  {repo.remoteUrl ?? 'No remote'} · default branch {repo.defaultBranch}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="mr-auto text-xs text-fg-muted">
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
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
