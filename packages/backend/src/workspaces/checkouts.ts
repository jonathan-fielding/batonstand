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

type CheckoutRow = ReturnType<Database['reads']['listCheckouts']>[number]

function buildCheckouts(
  workspace: WorkspaceRow,
  rows: readonly CheckoutRow[],
  getRepo: (id: string) => RepoRow | undefined,
): Checkout[] {
  if (rows.length === 0) {
    const repo = getRepo(workspace.repoId)
    if (repo?.kind !== 'repository') return []
    const { directoryPath: path, branch, targetBranch, archive } = workspace
    return [{ repo, folder: '', path, branch, targetBranch, archive }]
  }
  return rows.flatMap(({ repoId, folder, branch, targetBranch, archive }) => {
    const repo = getRepo(repoId)
    const path = join(workspace.directoryPath, folder)
    return repo ? [{ repo, folder, path, branch, targetBranch, archive }] : []
  })
}

export function checkoutsOf(db: Database, workspace: WorkspaceRow): Checkout[] {
  return buildCheckouts(workspace, db.reads.listCheckouts(workspace.id), (id) =>
    db.reads.getRepo(id),
  )
}

/** `checkoutsOf` for many workspaces, reading checkouts and repositories once for all. */
export function checkoutsOfAll(db: Database): (workspace: WorkspaceRow) => Checkout[] {
  const byWorkspace = new Map<string, CheckoutRow[]>()
  for (const row of db.reads.listAllCheckouts()) {
    const rows = byWorkspace.get(row.workspaceId)
    if (rows) rows.push(row)
    else byWorkspace.set(row.workspaceId, [row])
  }
  const repos = new Map(db.reads.listAllRepos().map((repo) => [repo.id, repo]))
  return (workspace) =>
    buildCheckouts(workspace, byWorkspace.get(workspace.id) ?? [], (id) => repos.get(id))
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
