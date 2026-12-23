import type { Database } from '../db/index.ts'

/** Whether an extension is turned off in a repository. */
export function offIn(db: Database, name: string, repoId: string): boolean {
  return db.reads.getRepo(repoId)?.excludedExtensions.includes(name) ?? false
}

/** The same, for the repository of a workspace. */
export function offInWorkspace(db: Database, name: string, workspaceId: string): boolean {
  const workspace = db.reads.getWorkspace(workspaceId)
  return !!workspace && offIn(db, name, workspace.repoId)
}
