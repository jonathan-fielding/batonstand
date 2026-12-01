import { randomUUID } from 'node:crypto'
import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'

/**
 * Projects: repositories grouped, so that a workspace gets a checkout of each. A
 * project is stored and listed as a repository of kind `project`, with settings of its own.
 */

/** Both name folders of the workspaces directory, so no two may share one. */
function requireFreeName(db: Database, name: string, except?: string) {
  const wanted = name.toLowerCase()
  const taken = db.reads
    .listRepos()
    .find((repo) => repo.id !== except && repo.name.toLowerCase() === wanted)
  if (taken) {
    throw new ProtocolError('already_exists', `“${taken.name}” is already the name of one.`)
  }
}

function requireRepositories(db: Database, repoIds: readonly string[]) {
  for (const id of repoIds) {
    const repo = db.reads.getRepo(id)
    if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
    if (repo.kind !== 'repository') {
      throw new ProtocolError('invalid_input', 'A project can’t hold another project.')
    }
  }
}

export async function createProject(
  db: Database,
  name: string,
  repoIds: string[],
  id: string = randomUUID(),
) {
  if (db.reads.getRepo(id)) {
    throw new ProtocolError('already_exists', 'There is already a project with that id.')
  }
  requireFreeName(db, name)
  requireRepositories(db, repoIds)
  return db.write('saveProject', { id, name, repoIds })
}

/** Workspaces made before keep the repositories they have. */
export async function updateProject(
  db: Database,
  id: string,
  { name, repoIds }: { name?: string; repoIds?: string[] },
) {
  const project = db.reads.getRepo(id)
  if (project?.kind !== 'project') {
    throw new ProtocolError('not_found', 'That project no longer exists.')
  }
  if (name !== undefined) requireFreeName(db, name, id)
  if (repoIds) requireRepositories(db, repoIds)
  return db.write('saveProject', { id, name: name ?? project.name, repoIds })
}
