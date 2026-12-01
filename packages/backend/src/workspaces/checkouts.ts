import { join } from 'node:path'
import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { ArchiveRecord } from '../db/schema.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

/**
 * One repository's git worktree in a workspace. A repository's workspace is its own checkout; a
 * project's workspace is a plain folder holding one for each of its repositories. Git only
 * ever runs in a checkout: run in a project workspace's folder, it could find a repository
 * further up.
 */
export interface Checkout {
  repo: RepoRow
  /** Its folder inside the workspace; '' when the workspace's folder is the checkout. */
  folder: string
  /** Where it is on disk. */
  path: string
  branch: string
  targetBranch: string
  /** What was saved of it when the workspace was archived. */
  archive: ArchiveRecord | null
}

export function checkoutsOf(db: Database, workspace: WorkspaceRow): Checkout[] {
  const rows = db.reads.listCheckouts(workspace.id)
  if (rows.length === 0) {
    const repo = db.reads.getRepo(workspace.repoId)
    if (repo?.kind !== 'repository') return []
    const { directoryPath: path, branch, targetBranch, archive } = workspace
    return [{ repo, folder: '', path, branch, targetBranch, archive }]
  }
  return rows.flatMap(({ repoId, folder, branch, targetBranch, archive }) => {
    const repo = db.reads.getRepo(repoId)
    const path = join(workspace.directoryPath, folder)
    return repo ? [{ repo, folder, path, branch, targetBranch, archive }] : []
  })
}

/** A path inside a checkout, as a path of the workspace. */
export const inWorkspace = ({ folder }: Pick<Checkout, 'folder'>, path: string) =>
  folder ? `${folder}/${path}` : path

/**
 * The checkout a path of the workspace is in, which one that is, and the path inside it;
 * undefined for a path outside every checkout.
 */
export function checkoutHolding<T extends Pick<Checkout, 'folder'>>(
  checkouts: readonly T[],
  path: string,
): { checkout: T; index: number; path: string } | undefined {
  for (const [index, checkout] of checkouts.entries()) {
    if (!checkout.folder) return { checkout, index, path }
    if (path.startsWith(`${checkout.folder}/`)) {
      return { checkout, index, path: path.slice(checkout.folder.length + 1) }
    }
  }
  return undefined
}

/** Like `checkoutHolding`, for a path that has to be in one. */
export function requireCheckout<T extends Pick<Checkout, 'folder'>>(
  checkouts: readonly T[],
  path: string,
) {
  const found = checkoutHolding(checkouts, path)
  if (!found) {
    throw new ProtocolError(
      'invalid_input',
      `${path} isn’t in one of the workspace’s repositories.`,
    )
  }
  return found
}

/** `message`, saying which checkout it's about when there's more than one to mean. */
export const about = ({ folder }: Pick<Checkout, 'folder'>, message: string) =>
  folder ? `${folder}: ${message}` : message
