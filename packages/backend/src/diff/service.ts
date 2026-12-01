import { existsSync } from 'node:fs'
import {
  type CheckpointCreatedEvent,
  type DiffList,
  type DiffScope,
  type DiffTurn,
  type FileDiff,
  MAX_LISTED_DIFF_FILES,
  ProtocolError,
  type StoredSessionEvent,
  type TurnRef,
} from '@batonstand/protocol'
import { CheckpointError, checkpointTree, snapshotWorktree } from '../checkpoints/checkpointer.ts'
import { turnCheckpointId } from '../checkpoints/turns.ts'
import type { Database } from '../db/index.ts'
import { diffFile, diffTrees } from '../git/diff.ts'
import { git } from '../git/git.ts'
import { findRemote } from '../git/repository.ts'
import { createSessionLog } from '../sessions/log.ts'
import { about, type Checkout, checkoutsOf, inWorkspace } from '../workspaces/checkouts.ts'
import { comparedAt } from './compared.ts'
import { watchCheckout } from './watch.ts'

/** What a workspace changed, and which files the user has looked at. */
export interface DiffService {
  list(workspaceId: string, scope: DiffScope, turn?: TurnRef): Promise<DiffList>
  /** The turns that changed files, or are running, latest first. */
  turns(workspaceId: string): DiffTurn[]
  file(
    workspaceId: string,
    request: { base: string; tree: string; path: string; oldPath?: string },
  ): Promise<FileDiff>
  setViewed(workspaceId: string, path: string, version: string | null): Promise<void>
  /** Calls `onChange` whenever the diff may have changed. Resolves to how to stop. */
  watch(workspaceId: string, onChange: () => void): Promise<() => void>
}

const commit = async (cwd: string, ref: string) => {
  const found = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return found.ok ? found.stdout : undefined
}

/**
 * The commit where the branch left its target: the target as last fetched from the remote, or
 * the local branch of that name.
 */
async function targetBase(cwd: string, target: string): Promise<string> {
  const remote = (await findRemote(cwd))?.remote
  const refs = [...(remote ? [`refs/remotes/${remote}/${target}`] : []), `refs/heads/${target}`]
  let found = false
  for (const ref of refs) {
    if (!(await commit(cwd, ref))) continue
    found = true
    const base = await git(cwd, ['merge-base', 'HEAD', ref])
    if (base.ok && base.stdout) return base.stdout
  }
  throw new ProtocolError(
    'not_found',
    found
      ? `This branch has no history in common with “${target}”.`
      : `The target branch “${target}” doesn’t exist.`,
  )
}

/** What's saved of a turn: the message that started it and its checkpoints. */
interface Turn {
  turnId: string
  message: string
  at: number
  start?: CheckpointCreatedEvent
  end?: CheckpointCreatedEvent
}

/** A chat's turns that have a checkpoint of how they began, as the log stands. */
function turnsOf(events: readonly StoredSessionEvent[]): (Turn & { start: object })[] {
  const turns = new Map<string, Turn>()
  for (const event of events) {
    if (event.type === 'userMessage' && event.turnId && event.state === 'sent') {
      // A steered message joins a turn that another started.
      if (turns.has(event.turnId)) continue
      const { turnId, message, receivedAt } = event
      turns.set(turnId, { turnId, message, at: receivedAt })
    } else if (event.type === 'checkpointCreated') {
      const turn = turns.get(event.turnId)
      if (turn) turn[event.checkpointType] = event
    }
  }
  return [...turns.values()].flatMap((t) => (t.start ? [{ ...t, start: t.start }] : []))
}

export function createDiffService(db: Database): DiffService {
  const log = createSessionLog(db)

  /** A chat's turns, with whether each is still running. */
  const turnsIn = (session: { id: string; status: string }) => {
    const turns = turnsOf(log.read(session.id))
    const busy = session.status === 'running' || session.status === 'waiting_for_user'
    return turns.map((turn, i) => ({
      ...turn,
      running: busy && !turn.end && i === turns.length - 1,
    }))
  }

  /** The two trees of a turn in a checkout: how it found the files and how it left them. */
  async function turnTrees(workspaceId: string, cwd: string, { sessionId, turnId }: TurnRef) {
    const session = db.reads.listSessions(workspaceId).find((s) => s.id === sessionId)
    const turn = session && turnsIn(session).find((t) => t.turnId === turnId)
    if (!turn?.start || !(turn.end || turn.running)) {
      throw new ProtocolError('not_found', 'What that turn changed wasn’t saved.')
    }
    const saved = (type: 'start' | 'end') =>
      checkpointTree(cwd, turnCheckpointId(sessionId, turnId, type))
    const base = await saved('start')
    const tree = turn.end ? await saved('end') : await snapshotWorktree(cwd)
    return { base, tree }
  }

  const checkouts = (workspaceId: string) => {
    const workspace = db.reads.getWorkspace(workspaceId)
    if (!workspace) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    if (workspace.state === 'initializing') {
      throw new ProtocolError('invalid_input', 'The workspace is still being set up.')
    }
    const found = checkoutsOf(db, workspace)
    const missing = found.find((checkout) => !existsSync(checkout.path))
    if (workspace.state === 'archived' || found.length === 0 || missing) {
      throw new ProtocolError(
        'not_found',
        missing && workspace.state !== 'archived'
          ? about(missing, 'The workspace’s folder is missing.')
          : 'The workspace’s folder is missing.',
      )
    }
    return found
  }

  /** What one checkout changed, with its paths as the workspace's. */
  async function listCheckout(
    workspaceId: string,
    checkout: Checkout,
    scope: DiffScope,
    turn?: TurnRef,
  ) {
    const cwd = checkout.path
    const compared = async () => {
      if (turn) return turnTrees(workspaceId, cwd, turn)
      const base =
        scope === 'all' ? await targetBase(cwd, checkout.targetBranch) : await commit(cwd, 'HEAD')
      if (!base) throw new ProtocolError('not_found', 'There is no commit to compare with.')
      return { base, tree: await snapshotWorktree(cwd) }
    }
    const { base, tree } = await compared().catch((error) => {
      if (error instanceof ProtocolError) {
        throw new ProtocolError(error.code, about(checkout, error.message))
      }
      if (!(error instanceof CheckpointError)) throw error
      throw new ProtocolError('invalid_input', about(checkout, error.message))
    })
    const changes = await diffTrees(cwd, base, tree)
    return {
      base,
      tree,
      changes: changes.map((change) => ({
        ...change,
        path: inWorkspace(checkout, change.path),
        ...(change.oldPath !== undefined && { oldPath: inWorkspace(checkout, change.oldPath) }),
      })),
    }
  }

  return {
    async list(workspaceId, scope, turn) {
      const found = await Promise.all(
        checkouts(workspaceId).map((c) => listCheckout(workspaceId, c, scope, turn)),
      )
      const changes = found.flatMap((checkout) => checkout.changes)
      const viewed = new Map(
        db.reads.listViewedFiles(workspaceId).map((row) => [row.path, row.version]),
      )
      const sum = (key: 'linesAdded' | 'linesRemoved') =>
        changes.reduce((total, change) => total + change[key], 0)
      return {
        base: found.map((checkout) => checkout.base).join(','),
        tree: found.map((checkout) => checkout.tree).join(','),
        files: changes.slice(0, MAX_LISTED_DIFF_FILES).map((change) => ({
          ...change,
          viewed: viewed.get(change.path) === change.version,
        })),
        total: changes.length,
        linesAdded: sum('linesAdded'),
        linesRemoved: sum('linesRemoved'),
      }
    },
    turns(workspaceId) {
      checkouts(workspaceId)
      return db.reads
        .listSessions(workspaceId)
        .flatMap((session) =>
          turnsIn(session).flatMap(({ turnId, message, at, end, running }) => {
            const files = end?.diff?.length
            // One that changed nothing has nothing to show.
            if (files === 0 || !(end || running)) return []
            return [
              {
                sessionId: session.id,
                turnId,
                message,
                at,
                running,
                ...(files !== undefined && { files }),
              },
            ]
          }),
        )
        .sort((a, b) => b.at - a.at)
    },
    async file(workspaceId, { base, tree, path, oldPath }) {
      const found = comparedAt(checkouts(workspaceId), { base, tree }, path)
      const old = oldPath === undefined ? undefined : found.pathOf(oldPath)
      return diffFile(found.checkout.path, found.base, found.tree, {
        path: found.path,
        ...(old !== undefined && { oldPath: old }),
      })
    },
    async setViewed(workspaceId, path, version) {
      checkouts(workspaceId)
      await db.write('setViewedFile', { workspaceId, path, version })
    },
    async watch(workspaceId, onChange) {
      const stops: (() => void)[] = []
      const stop = () => {
        for (const each of stops) each()
      }
      for (const { path } of checkouts(workspaceId)) {
        stops.push(
          await watchCheckout(path, onChange).catch((error) => {
            stop()
            console.error(`[diff] couldn’t watch ${path}:`, error)
            // Not worth retrying: the folder is gone or isn’t a checkout.
            throw new ProtocolError('not_found', 'The workspace’s changes can’t be watched.')
          }),
        )
      }
      return stop
    },
  }
}
