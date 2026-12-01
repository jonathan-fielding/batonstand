import type { Database } from '../db/index.ts'

/**
 * Whether an extension is turned off in a repository. A project's workspace
 * holds its repositories' files, so what's off in one of those is off in the project too.
 */
export function offIn(db: Database, name: string, repoId: string): boolean {
  const repo = db.reads.getRepo(repoId)
  if (!repo) return false
  const covered = [repo, ...(repo.kind === 'project' ? db.reads.listProjectRepos(repo.id) : [])]
  return covered.some((one) => one.excludedExtensions.includes(name))
}

/** The same, for the repository of a workspace. */
export function offInWorkspace(db: Database, name: string, workspaceId: string): boolean {
  const workspace = db.reads.getWorkspace(workspaceId)
  return !!workspace && offIn(db, name, workspace.repoId)
}
