import { existsSync } from 'node:fs'
import { ProtocolError } from '@batonstand/protocol'
import type { ArtifactService } from '../artifacts/service.ts'
import type { Database } from '../db/index.ts'
import type { SpotlightService } from '../spotlight/service.ts'
import type { Archiver } from './archive.ts'
import { shownName } from './names.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

/**
 * Removing a repository from the app. Its workspaces are archived first, so their
 * work is saved in the repository and their worktrees go, and their branches are kept. Then
 * everything the app holds about it is forgotten. The repository's folder isn't touched.
 */
export function createRepoRemover({
  db,
  archiver,
  spotlight,
  artifacts,
  changeLost,
  references,
}: {
  db: Database
  archiver?: Archiver
  spotlight?: SpotlightService
  artifacts?: ArtifactService
  /** A change of several keeps going without the repository: its coordinator is told. */
  changeLost?: (changeId: string, repoName: string) => void
  /** Changes reading the repository stop, and their copies of it are deleted. */
  references?: { removeForRepo(repoId: string): Promise<void> }
}) {
  const removing = new Set<string>()

  const workspacesOf = (repoId: string) =>
    [...db.reads.listWorkspaces(), ...db.reads.listArchivedWorkspaces()].filter(
      (workspace) => workspace.repoId === repoId,
    )

  /** Whether the workspace's repository is still where it was. */
  const reachable = (workspace: WorkspaceRow) =>
    existsSync(db.reads.getRepo(workspace.repoId)?.rootPath ?? '')

  function requireArchiver() {
    if (!archiver) throw new ProtocolError('internal', 'Archiving isn’t available.')
    return archiver
  }

  /** Refuses, before anything is done, if a workspace can't be archived without asking. */
  async function requireArchivable(workspace: WorkspaceRow) {
    const refuse = (why: string) =>
      new ProtocolError('invalid_input', `${shownName(workspace)} can’t be archived yet. ${why}`)
    if (workspace.state === 'initializing') throw refuse('It’s still being created.')
    const found = await requireArchiver()
      .check(workspace.id)
      .catch((error: Error) => {
        throw refuse(error.message)
      })
    if (found.gitOperation || found.unsaved.length > 0) {
      throw refuse('Archive it yourself first, to see what would be lost, then remove again.')
    }
  }

  async function removeNow(repo: RepoRow) {
    const active = workspacesOf(repo.id).filter((workspace) => workspace.state !== 'archived')
    for (const workspace of active) {
      if (reachable(workspace)) await requireArchivable(workspace)
    }
    // The folder is put back first. One that's gone has nothing to put back.
    await spotlight?.stop(repo.id, { leave: !existsSync(repo.rootPath) })
    for (const workspace of active) {
      // Without its repository nothing can be saved, so its folder is left as it is.
      if (!reachable(workspace)) await requireArchiver().release(workspace.id)
      else await (await requireArchiver().archive(workspace.id, { keepBranch: true })).finished
    }
    for (const workspace of workspacesOf(repo.id)) {
      await archiver?.settled(workspace.id)
      for (const artifact of db.reads.listArtifacts(workspace.id)) {
        await artifacts?.remove(artifact.id)
      }
    }
    const affected = [...new Set(workspacesOf(repo.id).map((w) => w.changeId))]
    await references?.removeForRepo(repo.id)
    await db.write('removeRepo', { id: repo.id })
    // A change with nothing left goes; one with other workspaces carries on, and says so.
    for (const changeId of affected) {
      if (db.reads.listChangeWorkspaces(changeId).length > 0) changeLost?.(changeId, repo.name)
      else await db.write('deleteEmptyChange', { id: changeId })
    }
  }

  return {
    /** Refuses new work in a repository that's on its way out. */
    requireStaying(repoId: string) {
      if (removing.has(repoId)) {
        throw new ProtocolError('invalid_input', 'It’s being removed.')
      }
    },

    async remove(repoId: string): Promise<void> {
      const repo = db.reads.getRepo(repoId)
      if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
      this.requireStaying(repoId)
      removing.add(repoId)
      try {
        await removeNow(repo)
      } finally {
        removing.delete(repoId)
      }
    },
  }
}
