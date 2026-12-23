import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { ArchiveRecord } from '../db/schema.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

/** A workspace's git worktree, with the repository it is of. */
export interface Checkout {
  repo: RepoRow
  /** Where it is on disk. */
  path: string
  branch: string
  targetBranch: string
  /** What was saved of it when the workspace was archived. */
  archive: ArchiveRecord | null
}

const build = (workspace: WorkspaceRow, repo: RepoRow): Checkout => ({
  repo,
  path: workspace.directoryPath,
  branch: workspace.branch,
  targetBranch: workspace.targetBranch,
  archive: workspace.archive,
})

/** The workspace's checkout; undefined once its repository is gone. */
export function checkoutOf(db: Database, workspace: WorkspaceRow): Checkout | undefined {
  const repo = db.reads.getRepo(workspace.repoId)
  return repo && build(workspace, repo)
}

/** `checkoutOf` for many workspaces, reading the repositories once for all. */
export function checkoutOfAll(db: Database): (workspace: WorkspaceRow) => Checkout | undefined {
  const repos = new Map(db.reads.listAllRepos().map((repo) => [repo.id, repo]))
  return (workspace) => {
    const repo = repos.get(workspace.repoId)
    return repo && build(workspace, repo)
  }
}

/** The checkout of a workspace that has to have one. */
export function requireCheckout(db: Database, workspaceId: string) {
  const workspace = db.reads.getWorkspace(workspaceId)
  const checkout = workspace && checkoutOf(db, workspace)
  if (!workspace || !checkout) {
    throw new ProtocolError('not_found', 'That workspace no longer exists.')
  }
  return { workspace, checkout }
}
