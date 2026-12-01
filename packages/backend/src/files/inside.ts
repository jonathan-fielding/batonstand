import { realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'

/**
 * Where a path of a workspace really is, links followed. Only what's inside the workspace is
 * given: not through `..`, and not through a link that leads out of it.
 */
export async function insideWorkspace(db: Database, workspaceId: string, path: string) {
  const workspace = db.reads.getWorkspace(workspaceId)
  if (!workspace || workspace.state === 'archived') {
    throw new ProtocolError('not_found', 'The workspace has no files.')
  }
  const missing = () =>
    new ProtocolError('not_found', `${path || 'The workspace’s folder'} isn’t there any more.`)
  const root = await realpath(workspace.directoryPath).catch(() => {
    throw missing()
  })
  const real = await realpath(resolve(root, path)).catch(() => {
    throw missing()
  })
  if (real !== root && !real.startsWith(root + sep)) {
    throw new ProtocolError('invalid_input', `${path} is outside the workspace.`)
  }
  return { root, real, workspace }
}
