import { existsSync } from 'node:fs'
import type { Logger } from '@batonstand/logger'
import type { Database } from '../db/index.ts'
import { git } from '../git/git.ts'
import type { SessionLog } from '../sessions/log.ts'
import { checkoutsOf } from '../workspaces/checkouts.ts'
import { CHECKPOINT_REFS } from './checkpointer.ts'

/** How long a checkpoint nothing can use any more is still kept. */
export const KEEP_DEAD_CHECKPOINTS_MS = 30 * 24 * 60 * 60_000

const SESSION_CHECKPOINT = /^session-([0-9a-f-]{36})-(.+)$/
/** Taken before a rewind or an undo changed files; the time is in the name. */
const SAFETY_COPY = /^before-(?:rewind|undo)-(\d+)$/
const TURN = /^turn-(.+)-(?:start|end)$/
/** What Spotlight saved of a repository's folder: as it was, and copies of what it replaced. */
const SPOTLIGHT = /^spotlight-([0-9a-f-]{36})-(?:original|copy)-(\d+)$/

/** The turns of a chat that a rewind took away entirely, before `cutoff`. */
function rewoundTurns(log: SessionLog, sessionId: string, cutoff: number): Set<string> {
  const reverted = new Set<string>()
  const kept = new Set<string>()
  for (const event of log.read(sessionId, { includeReverted: true })) {
    if (!('turnId' in event) || !event.turnId) continue
    if (event.revertedAt !== null && event.revertedAt < cutoff) reverted.add(event.turnId)
    else kept.add(event.turnId)
  }
  return new Set([...reverted].filter((turnId) => !kept.has(turnId)))
}

/**
 * Deletes checkpoints the app can't use again, once they're old: the safety copies taken before
 * a rewind or an undo, those of turns that were rewound, and what Spotlight saved of a
 * repository's folder. Only checkpoints of this database's chats and repositories are touched, as a repository can be shared with another copy of the app.
 * Returns how many were deleted; a repository that can't be read is left alone.
 */
export async function pruneCheckpoints({
  db,
  log,
  now = Date.now(),
  logger,
}: {
  db: Database
  log: SessionLog
  now?: number
  logger?: Pick<Logger, 'info' | 'warn'>
}): Promise<number> {
  const cutoff = now - KEEP_DEAD_CHECKPOINTS_MS
  const workspaces = [...db.reads.listWorkspaces(), ...db.reads.listArchivedWorkspaces()]
  let deleted = 0
  for (const repo of db.reads.listRepos()) {
    if (!existsSync(repo.rootPath)) continue
    // A project's workspaces have checkpoints in each of their repositories.
    const sessions = new Set(
      workspaces
        .filter((w) => checkoutsOf(db, w).some((checkout) => checkout.repo.id === repo.id))
        .flatMap((w) => db.reads.listSessions(w.id).map((s) => s.id)),
    )
    const refs = await git(repo.rootPath, ['for-each-ref', '--format=%(refname)', CHECKPOINT_REFS])
    if (!refs.ok) {
      logger?.warn(`couldn't list the checkpoints of ${repo.name}: ${refs.stderr}`)
      continue
    }
    const rewound = new Map<string, Set<string>>()
    // While Spotlight is on, the folder still has to be put back from this one.
    const inUse = db.reads.getSpotlight(repo.id)?.originalId
    for (const ref of refs.stdout.split('\n')) {
      const name = ref.slice(CHECKPOINT_REFS.length)
      let dead = false
      const [, repoId, savedAt] = SPOTLIGHT.exec(name) ?? []
      if (repoId === repo.id) dead = name !== inUse && Number(savedAt) < cutoff
      const [, sessionId, rest] = SESSION_CHECKPOINT.exec(name) ?? []
      if (sessionId && rest && sessions.has(sessionId)) {
        const taken = SAFETY_COPY.exec(rest)?.[1]
        dead = taken !== undefined && Number(taken) < cutoff
        const turnId = TURN.exec(rest)?.[1]
        if (turnId) {
          const turns = rewound.get(sessionId) ?? rewoundTurns(log, sessionId, cutoff)
          rewound.set(sessionId, turns)
          dead = turns.has(turnId)
        }
      }
      if (!dead) continue
      const removed = await git(repo.rootPath, ['update-ref', '-d', ref])
      if (removed.ok) deleted++
      else logger?.warn(`couldn't delete ${ref}: ${removed.stderr}`)
    }
  }
  if (deleted > 0) logger?.info(`deleted ${deleted} old checkpoint(s)`)
  return deleted
}
