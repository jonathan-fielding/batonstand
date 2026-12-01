import { MAX_PROJECT_REPOS, MIN_PROJECT_REPOS, ProjectName, type Repo } from '@batonstand/protocol'
import { useEffect, useRef, useState } from 'react'
import { projectMembers, useNewProject, useProjectActions } from './projects.ts'
import { useSelection } from './selection.ts'
import { BUTTON, PRIMARY } from './ui.tsx'

const FIELD = 'rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm'

/** Which repositories a project groups, in the order ticked. */
function MemberList({
  repos,
  chosen,
  onChange,
}: {
  repos: Repo[]
  chosen: string[]
  onChange: (ids: string[]) => void
}) {
  return (
    <fieldset className="flex flex-col gap-1.5 text-sm">
      <legend className="mb-1 font-medium">Repositories</legend>
      {repos
        .filter((repo) => repo.kind === 'repository')
        .map((repo) => (
          <label key={repo.id} className="flex items-baseline gap-2" title={repo.rootPath}>
            <input
              type="checkbox"
              checked={chosen.includes(repo.id)}
              disabled={!chosen.includes(repo.id) && chosen.length >= MAX_PROJECT_REPOS}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...chosen, repo.id]
                    : chosen.filter((id) => id !== repo.id),
                )
              }
            />
            <span>{repo.name}</span>
            <span className="truncate text-xs text-fg-muted">{repo.defaultBranch}</span>
          </label>
        ))}
    </fieldset>
  )
}

/** Why a project can't be saved as typed, or nothing. */
function wrong(name: string, chosen: string[]): string | undefined {
  if (!name.trim()) return 'Give it a name.'
  if (!ProjectName.safeParse(name).success) {
    return 'Use letters, digits, spaces, “.”, “-” and “_”.'
  }
  if (chosen.length < MIN_PROJECT_REPOS) return 'Choose at least two repositories.'
  return undefined
}

function NewProjectForm({ repos }: { repos: Repo[] }) {
  const close = () => useNewProject.getState().setOpen(false)
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const { create } = useProjectActions()
  const select = useSelection((s) => s.select)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [])
  const problem = wrong(name, chosen)
  const enough = repos.filter((r) => r.kind === 'repository').length >= MIN_PROJECT_REPOS
  return (
    <dialog
      ref={dialog}
      aria-label="New project"
      onClose={close}
      onKeyDown={(event) => {
        // The browser's own Esc-to-close needs a focused window.
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
      className="m-auto max-h-[80vh] w-[min(28rem,90vw)] rounded-xl border border-border bg-bg p-0 text-fg shadow-2xl backdrop:bg-black/30"
    >
      <form
        className="flex flex-col gap-3 p-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault()
          if (problem || create.isPending) return
          create.mutate(
            { name: name.trim(), repoIds: chosen },
            {
              onSuccess: (repo) => {
                close()
                select({ kind: 'repo', id: repo.id })
              },
            },
          )
        }}
      >
        <h2 className="text-base font-medium">New project</h2>
        <p className="text-fg-muted">
          Work on several repositories together: each workspace of a project holds a copy of every
          one of them, on a branch of the same name.
        </p>
        {enough ? (
          <>
            <label className="flex flex-col gap-1">
              <span className="font-medium">Name</span>
              <input
                autoFocus
                aria-label="Name"
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                className={FIELD}
              />
            </label>
            <MemberList repos={repos} chosen={chosen} onChange={setChosen} />
          </>
        ) : (
          <p>Add at least two repositories first.</p>
        )}
        {create.error && (
          <p role="alert" className="text-danger">
            {create.error.message}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          {enough && problem && <span className="mr-auto text-xs text-fg-muted">{problem}</span>}
          <button type="button" className={BUTTON} onClick={close}>
            Cancel
          </button>
          <button type="submit" className={PRIMARY} disabled={!!problem || create.isPending}>
            Create project
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function NewProjectDialog({ repos }: { repos: Repo[] }) {
  const open = useNewProject((s) => s.open)
  return open ? <NewProjectForm repos={repos} /> : null
}

/** A project's name and repositories, saved apart from its settings. */
export function ProjectMembers({ project, repos }: { project: Repo; repos: Repo[] }) {
  const members = projectMembers(project, repos).map((repo) => repo.id)
  const [name, setName] = useState(project.name)
  const [chosen, setChosen] = useState(members)
  const { update } = useProjectActions()
  const changed = name !== project.name || chosen.join() !== members.join()
  const problem = wrong(name, chosen)
  return (
    <form
      aria-label="Project"
      className="flex flex-col gap-3 border-b border-border pb-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (!problem) update.mutate({ id: project.id, name: name.trim(), repoIds: chosen })
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <span className="font-medium">Name</span>
        <input
          aria-label="Name"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          className={FIELD}
        />
      </label>
      <MemberList repos={repos} chosen={chosen} onChange={setChosen} />
      <p className="text-xs text-fg-muted">
        Changes apply to new workspaces. Each repository’s setup script, archive script and files to
        copy are used in its folder; the settings below are the project’s own.
      </p>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          className={`${BUTTON} self-start`}
          disabled={!changed || !!problem || update.isPending}
        >
          Save project
        </button>
        {changed && problem && <span className="text-xs text-fg-muted">{problem}</span>}
        {update.error && (
          <span role="alert" className="text-xs text-danger">
            {update.error.message}
          </span>
        )}
      </div>
    </form>
  )
}
