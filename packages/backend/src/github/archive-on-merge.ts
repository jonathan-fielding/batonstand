import { ARCHIVE_ON_MERGE_SETTING, type PullRequest } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import type { Notices } from '../notices.ts'
import type { Archiver } from '../workspaces/archive.ts'
import { shownName } from '../workspaces/names.ts'

/**
 * Archive on merge: once a workspace's pull request is seen merged, archive the
 * workspace if the setting (or its repository's) says so, unless it has other pull requests
 * still open or agents still running. Either way the user is told.
 */
export function createArchiveOnMerge({
  db,
  archiver,
  notices,
  log = (message) => console.error(`[archive-on-merge] ${message}`),
}: {
  db: Database
  archiver: Pick<Archiver, 'check' | 'archive'>
  notices: Pick<Notices, 'post'>
  log?: (message: string) => void
}) {
  return async function merged(pullRequest: PullRequest): Promise<void> {
    const workspace = db.reads.getWorkspace(pullRequest.workspaceId)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (!workspace || !repo || workspace.state !== 'ready') return
    const on = repo.archiveOnMerge ?? db.reads.getSetting(ARCHIVE_ON_MERGE_SETTING)?.value === true
    if (!on) return
    const pr = `PR #${pullRequest.number}`
    const open = db.reads
      .listPullRequests(workspace.id)
      .filter((row) => row.id !== pullRequest.id && row.state === 'open')
    if (open.length > 0) {
      notices.post({
        tone: 'info',
        text: `${pr} merged. ${shownName(workspace)} is kept until its other pull requests merge.`,
      })
      return
    }
    try {
      if ((await archiver.check(workspace.id)).agentsRunning) {
        notices.post({
          tone: 'warning',
          text: `${pr} merged, but ${shownName(workspace)} wasn’t archived because agents are still running.`,
        })
        return
      }
      await archiver.archive(workspace.id)
      notices.post({
        tone: 'success',
        text: `${pr} merged and ${shownName(workspace)} archived.`,
        unarchive: workspace.id,
      })
    } catch (error) {
      log(`${workspace.id}: ${(error as Error).message}`)
      notices.post({
        tone: 'warning',
        text: `${pr} merged, but ${shownName(workspace)} couldn’t be archived: ${(error as Error).message}`,
      })
    }
  }
}
