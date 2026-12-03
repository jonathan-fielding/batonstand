import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Logger } from '@batonstand/logger'
import { ProtocolError, type SpotlightLine, type SpotlightStatus } from '@batonstand/protocol'
import {
  type Checkpoint,
  CheckpointError,
  deleteCheckpoint,
  ignoredBy,
  readCheckpoint,
  restoreCheckpoint,
  saveCheckpoint,
  snapshotWorktree,
} from '../checkpoints/checkpointer.ts'
import type { Database } from '../db/index.ts'
import { watchCheckout } from '../diff/watch.ts'
import { gitOperation } from '../git/busy.ts'
import { diffTrees } from '../git/diff.ts'
import { git } from '../git/git.ts'
import { shownName } from '../workspaces/names.ts'

/** The most log lines kept for each repository. */
const MAX_LINES = 500

/** The names of a repository's Spotlight checkpoints (pruning knows these). */
export const spotlightCheckpoint = (repoId: string, kind: 'original' | 'copy', at: number) =>
  `spotlight-${repoId}-${kind}-${at}`
const syncCheckpoint = (repoId: string) => `spotlight-${repoId}-sync`

/** Changes that are never worth a sync. */
const unwatched = (path: string) =>
  path === '.context' || path.startsWith('.context/') || basename(path).includes('.tmp.')

type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>
type Row = NonNullable<ReturnType<Database['reads']['getSpotlight']>>

interface Runtime {
  lines: SpotlightLine[]
  listeners: Set<(status: SpotlightStatus) => void>
  unwatch?: () => void
  /** A sync is waiting its turn, which later changes can join. */
  queued: boolean
  /** What was last copied into the root, to skip changes that alter nothing. */
  applied?: string
  /** The last thing logged about a skipped sync, so a busy spell says it once. */
  skipped?: string
}

const refused = (message: string) => new ProtocolError('invalid_input', message)

const shortBranch = (ref: string) => ref.replace('refs/heads/', '')

/** What went wrong, in words for the log. */
function reason(error: unknown, where: string): string {
  if (error instanceof CheckpointError) {
    if (error.code === 'busy') return `merge/rebase in progress in ${where}`
    if (error.code === 'conflicts') return `unresolved conflicts in ${where}`
  }
  return (error as Error).message
}

export interface SpotlightServiceOptions {
  db: Database
  logger?: Pick<Logger, 'info' | 'warn'>
  /** Replaced in tests, to sync only when asked. */
  watch?: typeof watchCheckout
}

/**
 * Spotlight testing. While it's on, each change in a workspace is saved as a
 * checkpoint and restored into the repository's root checkout, with HEAD detached there so no
 * branch is ever moved. What the root held is saved before the first change and put back at the
 * end, and anything found in it that Spotlight didn't put there is copied before it's replaced.
 */
export function createSpotlightService({
  db,
  logger,
  watch = watchCheckout,
}: SpotlightServiceOptions) {
  const runtimes = new Map<string, Runtime>()
  /** The last thing asked of each repository; everything touching its root takes turns. */
  const turns = new Map<string, Promise<unknown>>()
  let closing = false

  function runtime(repoId: string): Runtime {
    let found = runtimes.get(repoId)
    if (!found) {
      found = { lines: [], listeners: new Set(), queued: false }
      runtimes.set(repoId, found)
    }
    return found
  }

  function exclusive<T>(repoId: string, use: () => Promise<T>): Promise<T> {
    const turn = (turns.get(repoId) ?? Promise.resolve()).catch(() => {}).then(use)
    turns.set(repoId, turn)
    return turn
  }

  function status(repoId: string): SpotlightStatus {
    return {
      workspaceId: db.reads.getSpotlight(repoId)?.workspaceId ?? null,
      lines: [...runtime(repoId).lines],
    }
  }

  function changed(repoId: string) {
    const { listeners } = runtime(repoId)
    if (listeners.size === 0) return
    const now = status(repoId)
    for (const listener of listeners) listener(now)
  }

  function log(repoId: string, text: string, level: SpotlightLine['level'] = 'info') {
    const { lines } = runtime(repoId)
    lines.push({ at: Date.now(), level, text })
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
    logger?.[level === 'info' ? 'info' : 'warn'](`spotlight ${repoId}: ${text}`)
    changed(repoId)
  }

  /** A sync that couldn't happen, said once until one does. */
  function skip(repoId: string, why: string) {
    const rt = runtime(repoId)
    if (rt.skipped === why) return
    rt.skipped = why
    log(repoId, `Skipping sync: ${why}`, 'warning')
  }

  const workspaceName = (id: string) => {
    const workspace = db.reads.getWorkspace(id)
    return workspace ? shownName(workspace) : 'a removed workspace'
  }

  /** A workspace that can be followed, with its repository. */
  function followable(workspaceId: string) {
    const workspace = db.reads.getWorkspace(workspaceId)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (!workspace || !repo) {
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    }
    if (!repo.spotlightTesting) {
      throw refused('Turn on spotlight testing in the repository’s settings first.')
    }
    if (
      workspace.state === 'initializing' ||
      workspace.state === 'archived' ||
      !existsSync(workspace.directoryPath)
    ) {
      throw refused('The workspace folder isn’t ready yet.')
    }
    if (!existsSync(repo.rootPath)) throw refused(`The folder ${repo.rootPath} is missing.`)
    return { workspace, repo }
  }

  /**
   * Readies the root checkout to be overwritten. If it holds anything Spotlight didn't put
   * there (files added or edited, or commits made on its detached HEAD), a copy is saved;
   * throws if one was needed and couldn't be. Returns the files to leave alone: those of the
   * user's own that the folder ignored before Spotlight, which a workspace's ignore files may
   * no longer cover.
   */
  async function protect(repo: RepoRow, row: Row, original: Checkpoint): Promise<Set<string>> {
    const root = repo.rootPath
    const now = await snapshotWorktree(root)
    const strange = (await diffTrees(root, row.syncedTree, now))
      .filter((file) => file.status !== 'D')
      .map((file) => file.path)
    const keep = await ignoredBy(root, original.worktreeTree, strange)
    const own = strange.filter((path) => !keep.has(path))
    const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    const moved = head.stdout !== row.syncedHead
    if (own.length === 0 && !moved) return keep
    const copy = await saveCheckpoint(root, spotlightCheckpoint(repo.id, 'copy', Date.now()))
    const what = own.length
      ? `${own[0]}${own.length > 1 ? ` and ${own.length - 1} more` : ''}`
      : 'a different commit'
    log(
      repo.id,
      `The repository folder had changes of its own (${what}). A copy was kept: ${copy.ref}`,
      'warning',
    )
    return keep
  }

  /** What the root checkout held before Spotlight. */
  async function originalOf(repo: RepoRow, row: Row): Promise<Checkpoint> {
    const original = await readCheckpoint(repo.rootPath, row.originalId)
    if (!original) throw refused('What the repository folder held before can’t be found.')
    return original
  }

  const fingerprint = (saved: Checkpoint) =>
    `${saved.head} ${saved.indexTree} ${saved.worktreeTree}`

  /** Copies a saved workspace into the root checkout and remembers what's there now. */
  async function apply(repo: RepoRow, row: Row, saved: Checkpoint, keep = new Set<string>()) {
    await restoreCheckpoint(repo.rootPath, saved.id, { detach: true, keep })
    await db.write('setSpotlight', {
      ...row,
      syncedTree: saved.worktreeTree,
      syncedHead: saved.head as string,
    })
    const files = (await diffTrees(repo.rootPath, row.syncedTree, saved.worktreeTree)).length
    const rt = runtime(repo.id)
    rt.applied = fingerprint(saved)
    rt.skipped = undefined
    log(repo.id, files === 1 ? 'Synced 1 file.' : `Synced ${files} files.`)
  }

  /** One sync, if anything changed. Never throws: what stands in the way goes in the log. */
  async function sync(repoId: string) {
    const row = db.reads.getSpotlight(repoId)
    const repo = db.reads.getRepo(repoId)
    if (closing || !row || row.stopping || !repo) return
    try {
      const workspace = db.reads.getWorkspace(row.workspaceId)
      if (!workspace || !existsSync(workspace.directoryPath)) {
        return skip(repoId, 'the workspace folder is missing')
      }
      const busy = await gitOperation(repo.rootPath)
      if (busy) return skip(repoId, `${busy} in progress in the repository folder`)
      const saved = await saveCheckpoint(workspace.directoryPath, syncCheckpoint(repoId), {
        force: true,
      }).catch((error) => {
        skip(repoId, reason(error, 'the workspace'))
      })
      if (!saved || fingerprint(saved) === runtime(repoId).applied) return
      const keep = await protect(repo, row, await originalOf(repo, row))
      await apply(repo, row, saved, keep)
    } catch (error) {
      skip(repoId, reason(error, 'the repository folder'))
    }
  }

  /** Asks for a sync after whatever is going on; asks made meanwhile share it. */
  function schedule(repoId: string) {
    const rt = runtime(repoId)
    if (rt.queued || closing) return
    rt.queued = true
    void exclusive(repoId, () => {
      rt.queued = false
      return sync(repoId)
    }).catch((error) => logger?.warn(`spotlight ${repoId}: ${(error as Error).message}`))
  }

  function unwatch(repoId: string) {
    const rt = runtime(repoId)
    rt.unwatch?.()
    rt.unwatch = undefined
  }

  async function follow(repoId: string, workspaceId: string) {
    unwatch(repoId)
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace || closing) return
    try {
      runtime(repoId).unwatch = await watch(workspace.directoryPath, () => schedule(repoId), {
        ignore: unwatched,
      })
    } catch (error) {
      log(repoId, `Changes can’t be watched: ${(error as Error).message}`, 'error')
    }
  }

  async function turnOn(workspaceId: string) {
    const { workspace, repo } = followable(workspaceId)
    const rt = runtime(repo.id)
    const current = db.reads.getSpotlight(repo.id)
    if (current) {
      if (current.workspaceId !== workspaceId) {
        await db.write('setSpotlight', { ...current, workspaceId, stopping: false })
        log(repo.id, `Now following ${shownName(workspace)}.`)
      }
      rt.applied = undefined
      rt.skipped = undefined
      await follow(repo.id, workspaceId)
      await sync(repo.id)
      return
    }
    const root = repo.rootPath
    const busy = await gitOperation(root)
    if (busy) {
      throw refused(`A ${busy} is in progress in the repository folder. Finish or abort it first.`)
    }
    // Both saves come first: if either can't be made, nothing has changed.
    const original = await saveCheckpoint(
      root,
      spotlightCheckpoint(repo.id, 'original', Date.now()),
    ).catch((error) => {
      throw refused(`Couldn’t save what’s in the repository folder: ${reason(error, 'it')}.`)
    })
    if (!original.head) {
      throw refused('The repository folder has no commit checked out.')
    }
    const saved = await saveCheckpoint(workspace.directoryPath, syncCheckpoint(repo.id), {
      force: true,
    }).catch(async (error) => {
      await deleteCheckpoint(root, original.id)
      throw refused(`Couldn’t save the workspace: ${reason(error, 'it')}.`)
    })
    // Remembered before the folder changes, so it can be put back whatever happens next.
    const row = {
      repoId: repo.id,
      workspaceId,
      originalId: original.id,
      syncedTree: original.worktreeTree,
      syncedHead: original.head,
      stopping: false,
    }
    await db.write('setSpotlight', row)
    log(repo.id, `Spotlight is on. Saved the repository folder first: ${original.ref}`)
    try {
      await apply(repo, db.reads.getSpotlight(repo.id) as Row, saved)
    } catch (error) {
      const why = reason(error, 'the repository folder')
      const back = await restoreCheckpoint(root, original.id).then(
        () => true,
        () => false,
      )
      if (back) await db.write('clearSpotlight', { repoId: repo.id })
      log(repo.id, `Couldn’t start: ${why}`, 'error')
      throw refused(
        back
          ? `Spotlight couldn’t start, and the repository folder is as it was: ${why}`
          : `Spotlight couldn’t finish starting: ${why}. Stop it to put the folder back.`,
      )
    }
    await follow(repo.id, workspaceId)
    log(repo.id, `Run your app from ${root}. It follows ${shownName(workspace)} until you stop.`)
  }

  /** Whether the saved branch can simply be checked out again. */
  async function branchWaiting(root: string, original: Checkpoint) {
    if (!original.branch) return true
    const found = await git(root, [
      'for-each-ref',
      '--format=%(objectname)%00%(worktreepath)',
      original.branch,
    ])
    const [commit, worktree] = found.stdout.split('\0')
    if (commit !== original.head) return false
    return !worktree || (await realpath(worktree)) === (await realpath(root))
  }

  async function putBack(repo: RepoRow, row: Row) {
    const root = repo.rootPath
    const busy = await gitOperation(root)
    if (busy) {
      throw refused(
        `A ${busy} is in progress in the repository folder. Finish or abort it, then stop ` +
          'Spotlight.',
      )
    }
    const original = await originalOf(repo, row)
    const keep = await protect(repo, row, original)
    // A branch that has moved on, or is in use elsewhere, mustn't be dragged back: the folder
    // is put back as it was on the commit it had, and the branch is left for the user.
    const onBranch = await branchWaiting(root, original)
    await restoreCheckpoint(root, original.id, { detach: !onBranch, keep })
    const branch = original.branch && shortBranch(original.branch)
    if (!onBranch) {
      return log(
        repo.id,
        `Stopped. The folder holds what it did before, but isn’t on ${branch}: that branch has ` +
          `moved or is checked out elsewhere. Run “git switch ${branch}” there when you’re ready.`,
        'warning',
      )
    }
    log(
      repo.id,
      `Stopped. The repository folder is back as it was${branch ? `, on ${branch}` : ''}.`,
    )
  }

  async function turnOff(repoId: string, leave: boolean) {
    const row = db.reads.getSpotlight(repoId)
    const repo = db.reads.getRepo(repoId)
    if (!row || !repo) return
    unwatch(repoId)
    if (!leave) {
      await db.write('setSpotlight', { ...row, stopping: true })
      try {
        await putBack(repo, row)
      } catch (error) {
        await db.write('setSpotlight', { ...row, stopping: false })
        await follow(repoId, row.workspaceId)
        const message =
          error instanceof ProtocolError
            ? error.message
            : `Couldn’t put the repository folder back: ${reason(error, 'it')}`
        log(repoId, message, 'error')
        throw refused(message)
      }
    }
    await db.write('clearSpotlight', { repoId })
    await deleteCheckpoint(repo.rootPath, syncCheckpoint(repoId)).catch(() => {})
    const rt = runtime(repoId)
    rt.applied = undefined
    rt.skipped = undefined
    if (leave) {
      log(
        repoId,
        `Turned off, leaving the folder as it is. What it held before is in ` +
          `refs/batonstand-checkpoints/${row.originalId}`,
        'warning',
      )
    } else changed(repoId)
  }

  const stop = (repoId: string, { leave = false } = {}) =>
    exclusive(repoId, () => turnOff(repoId, leave))

  const following = (workspaceId: string) =>
    db.reads.listSpotlights().filter((row) => row.workspaceId === workspaceId)

  return {
    status,
    stop,

    start(workspaceId: string): Promise<void> {
      const { repo } = followable(workspaceId)
      return exclusive(repo.id, () => turnOn(workspaceId))
    },

    /** Syncs now, after anything already under way. */
    sync(repoId: string): Promise<void> {
      return exclusive(repoId, () => sync(repoId))
    },

    /** The status now, and again whenever it changes. */
    watch(repoId: string, listener: (status: SpotlightStatus) => void): () => void {
      const { listeners } = runtime(repoId)
      listeners.add(listener)
      listener(status(repoId))
      return () => listeners.delete(listener)
    },

    /** The log, as text, for an agent in one of the repository's workspaces. */
    output(workspaceId: string, maxLines = 1000): string {
      const repoId = db.reads.getWorkspace(workspaceId)?.repoId
      if (!repoId) return 'That workspace no longer exists.'
      const row = db.reads.getSpotlight(repoId)
      const state = !row
        ? 'Spotlight testing is off.'
        : row.workspaceId === workspaceId
          ? 'Spotlight testing is on: the repository folder follows this workspace.'
          : `Spotlight testing is on for ${workspaceName(row.workspaceId)}, not this workspace.`
      const lines = runtime(repoId)
        .lines.slice(-maxLines)
        .map((line) => `${new Date(line.at).toISOString()} ${line.text}`)
      return [state, ...lines].join('\n')
    },

    /** Whether a repository's folder is following this workspace. */
    activeIn(workspaceId: string): boolean {
      return following(workspaceId).length > 0
    },

    /** Stops following a workspace, as before it's archived. Throws if that can't be done. */
    async stopWorkspace(workspaceId: string): Promise<void> {
      for (const row of following(workspaceId)) await stop(row.repoId)
    },

    /** Carries on where the app left off: following again, or finishing putting back. */
    async resume(): Promise<void> {
      await Promise.all(
        db.reads.listSpotlights().map((row) =>
          exclusive(row.repoId, async () => {
            const workspace = db.reads.getWorkspace(row.workspaceId)
            if (row.stopping || !workspace || workspace.state === 'archived') {
              await turnOff(row.repoId, false)
              return
            }
            log(row.repoId, `Spotlight is still on, following ${shownName(workspace)}.`)
            await follow(row.repoId, row.workspaceId)
            await sync(row.repoId)
          }).catch((error) => logger?.warn(`spotlight ${row.repoId}: ${(error as Error).message}`)),
        ),
      )
    },

    /** Stops watching and lets whatever is under way finish. The folders stay as they are. */
    async close(): Promise<void> {
      closing = true
      for (const repoId of runtimes.keys()) unwatch(repoId)
      await Promise.allSettled([...turns.values()])
    },
  }
}

export type SpotlightService = ReturnType<typeof createSpotlightService>
