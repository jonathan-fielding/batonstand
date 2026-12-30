import { createWriteStream, existsSync } from 'node:fs'
import { cp, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  type ArchiveCheck,
  DELETE_BRANCH_SETTING,
  ProtocolError,
  type RestoreConflict,
} from '@batonstand/protocol'
import {
  CHECKPOINT_REFS,
  CheckpointError,
  discardGitOperation,
  inspectCheckout,
  restoreCheckpoint,
  saveCheckpoint,
  stageConflicts,
} from '../checkpoints/checkpointer.ts'
import type { Database } from '../db/index.ts'
import type { ArchiveRecord } from '../db/schema.ts'
import { busyMessage } from '../git/busy.ts'
import { git } from '../git/git.ts'
import { type Checkout, checkoutOf } from './checkouts.ts'
import { copyIgnoredFiles } from './copy-files.ts'
import { existingBranches, type WorkspacePaths } from './create.ts'
import {
  hasSetup,
  runSetupScript,
  type SetupOptions,
  spawnScript,
  stopSetupScript,
  workspaceScript,
} from './setup.ts'
import { loginShellEnv } from './shell-env.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>
type RepoRow = NonNullable<ReturnType<Database['reads']['getRepo']>>

/** An archive script that takes longer is stopped. */
const SCRIPT_TIMEOUT_MS = 10 * 60_000

/** Where a workspace's archive script wrote. */
export const archiveLogPath = (paths: WorkspacePaths, workspaceId: string) =>
  join(paths.logsDir, 'workspaces', workspaceId, 'archive.log')

export const archiveCheckpoint = (workspaceId: string) => `workspace-${workspaceId}-archive`
/** Keeps the archived commit even if its branch is deleted. */
export const archiveHeadRef = (workspaceId: string) =>
  `refs/batonstand-archive-heads/${workspaceId}`

/** What archiving needs from the parts that work in a workspace. */
export interface WorkspaceUsers {
  /** Whether any of its chats is working. */
  agentsRunning(workspaceId: string): boolean
  actionsRunning(workspaceId: string): boolean
  /** Stops its agents, and its terminals and what they run. */
  stop(workspaceId: string): Promise<void>
}

export interface ArchiverOptions {
  db: Database
  paths: WorkspacePaths
  users: WorkspaceUsers
  shellEnv?: SetupOptions['shellEnv']
  /** The repositories a change reads: their copies go with it, and come back with it. */
  references?: {
    release(changeId: string): Promise<void>
    restore(changeId: string): Promise<void>
  }
}

/** The state of a checkout's folder: its worktree, gone, or something else. */
async function folderState({ repo, path }: Checkout): Promise<'worktree' | 'missing' | 'other'> {
  if (!existsSync(path)) return 'missing'
  const read = async (cwd: string) => {
    const result = await git(cwd, ['rev-parse', '--show-toplevel', '--git-common-dir'])
    const [top, common] = result.stdout.split('\n')
    if (!result.ok || !top || !common) return undefined
    return { top: await realpath(top), common: await realpath(resolve(cwd, common)) }
  }
  const [here, root] = await Promise.all([read(path), read(repo.rootPath)])
  const own =
    here &&
    root &&
    here.top === (await realpath(path)) &&
    here.top !== root.top &&
    here.common === root.common
  return own ? 'worktree' : 'other'
}

/** Moves `from` to `to`, adding to what's there rather than losing any of it. */
async function setAside(from: string, to: string) {
  await mkdir(dirname(to), { recursive: true })
  const moved =
    !existsSync(to) &&
    (await rename(from, to).then(
      () => true,
      (error) => {
        if (error.code !== 'EXDEV') throw error
        return false
      },
    ))
  if (moved) return
  await cp(from, to, { recursive: true, verbatimSymlinks: true })
  await rm(from, { recursive: true, force: true })
}

const commitOf = async (root: string, revision: string) => {
  const found = await git(root, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  return found.ok ? found.stdout : undefined
}

/**
 * Archiving and restoring workspaces. Archiving saves the files (committed or
 * not) and `.context/`, then removes the worktree; the branch and the chats stay. Nothing is
 * removed that isn't saved first, except files git ignores and what the user agrees to lose.
 */
export function createArchiver({
  db,
  paths,
  users,
  shellEnv = loginShellEnv,
  references,
}: ArchiverOptions) {
  /** Workspaces being archived or restored. */
  const busy = new Set<string>()
  /** The tidying up that follows an archive. */
  const finishing = new Map<string, Promise<void>>()
  /** Running archive scripts, by workspace. */
  const scripts = new Map<string, () => void>()
  let closing = false

  const contextArchive = (workspaceId: string) => join(paths.archiveDir, workspaceId, 'context')
  const logPath = (workspaceId: string) => archiveLogPath(paths, workspaceId)

  function find(id: string) {
    const workspace = db.reads.getWorkspace(id)
    const repo = workspace && db.reads.getRepo(workspace.repoId)
    if (!workspace || !repo) {
      throw new ProtocolError('not_found', 'That workspace no longer exists.')
    }
    return { workspace, repo }
  }

  const update = async (values: Parameters<typeof db.write<'updateWorkspace'>>[1]) => {
    const row = await db.write('updateWorkspace', values)
    if (!row) throw new ProtocolError('not_found', 'That workspace no longer exists.')
    await followInChange(row, values)
    return row
  }

  /**
   * A change goes with its last live workspace, and comes back with the first one restored; one
   * workspace archived out of several leaves the change going.
   */
  async function followInChange(
    row: { changeId: string },
    values: { state?: string; archivedAt?: number | null },
  ) {
    const change = db.reads.getChange(row.changeId)
    if (!change) return
    if (values.state === 'archived' && change.archivedAt === null) {
      const live = db.reads.listChangeWorkspaces(change.id).some((w) => w.state !== 'archived')
      if (!live) {
        await db.write('updateChange', { id: change.id, archivedAt: Date.now() })
        await references?.release(change.id).catch((error) => {
          console.error(`[changes] couldn’t remove the copies of ${change.id}:`, error)
        })
      }
    } else if (
      (values.archivedAt === null || (values.state && values.state !== 'archived')) &&
      change.archivedAt !== null
    ) {
      await db.write('updateChange', { id: change.id, archivedAt: null })
      await references?.restore(change.id)
    }
  }

  async function exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (busy.has(id)) {
      throw new ProtocolError('invalid_input', 'The workspace is already being archived.')
    }
    busy.add(id)
    try {
      return await work()
    } finally {
      busy.delete(id)
    }
  }

  /** Whether the checkout's worktree is there to save; refused if something else is. */
  async function usableFolder(checkout: Checkout) {
    const state = await folderState(checkout)
    if (state === 'other') {
      throw new ProtocolError(
        'invalid_input',
        `${checkout.path} isn’t this workspace’s worktree any more, so it can’t ` +
          'safely be archived.',
      )
    }
    return state === 'worktree'
  }

  /** Runs the archive script; says if it failed. */
  async function runArchiveScript(repo: RepoRow, workspace: WorkspaceRow): Promise<string | null> {
    const step = workspaceScript(db, repo, workspace, 'archiveScript')
    // A worktree that's gone has nothing for its script to do.
    if (!step || closing || !existsSync(step.cwd)) return null
    await mkdir(dirname(logPath(workspace.id)), { recursive: true })
    const log = createWriteStream(logPath(workspace.id), { flags: 'w' })
    const base = await shellEnv()
    const started = spawnScript(step.script, step.cwd, { ...base, ...step.env }, log)
    scripts.set(workspace.id, started.stop)
    const timer = setTimeout(started.stop, SCRIPT_TIMEOUT_MS)
    const code = await started.done
    clearTimeout(timer)
    scripts.delete(workspace.id)
    await new Promise<void>((resolve) => log.end(`\nExit: ${code}\n`, () => resolve()))
    return code === 0 ? null : `The archive script failed (${code}). The log is ${log.path}`
  }

  /** Puts `.context/` aside and removes the worktree. Safe to run again. */
  async function removeWorktree(workspace: WorkspaceRow) {
    const checkout = checkoutOf(db, workspace)
    if (!checkout) return
    if ((await folderState(checkout)) === 'worktree') {
      // Anything already kept (a restore that couldn't copy it back) is added to, not lost.
      const context = join(checkout.path, '.context')
      if (existsSync(context)) await setAside(context, contextArchive(workspace.id))
      const removed = await git(checkout.repo.rootPath, [
        'worktree',
        'remove',
        '--force',
        '--force',
        checkout.path,
      ])
      if (!removed.ok) await rm(checkout.path, { recursive: true, force: true })
    }
    await git(checkout.repo.rootPath, ['worktree', 'prune'])
  }

  /**
   * "Delete branch on archive": the local branch that was checked out, once the
   * worktree is gone. Its commit stays under the archive's own ref, so restoring still works.
   * Returns why it was kept, when it was meant to go.
   */
  async function deleteBranch(workspaceId: string, checkout: Checkout): Promise<string | null> {
    const { repo, branch, targetBranch, archive: record } = checkout
    const wanted = repo.deleteBranchOnArchive ?? db.reads.getSetting(DELETE_BRANCH_SETTING)
    if (!wanted || !record || record.detached) return null
    const tip = await commitOf(repo.rootPath, `refs/heads/${branch}`)
    if (!tip) return null
    const kept = (why: string) => `Skipped deleting ${branch} because ${why}.`
    if (branch === repo.defaultBranch) return kept('it is the repo default branch')
    if (branch === targetBranch) return kept('it is the workspace’s target branch')
    if (tip !== record.commit) return kept('it changed while the workspace was being archived')
    const head = await git(repo.rootPath, ['update-ref', archiveHeadRef(workspaceId), tip])
    if (!head.ok) return kept(`its commit couldn’t be kept: ${head.stderr}`)
    const deleted = await git(repo.rootPath, ['branch', '-D', branch])
    return deleted.ok ? null : `Couldn’t delete ${branch}: ${deleted.stderr}`
  }

  /** What follows once a workspace is saved and marked archived. */
  function finish(
    repo: RepoRow,
    workspace: WorkspaceRow,
    { script, keepBranch = false }: { script: boolean; keepBranch?: boolean },
  ) {
    const warn = async (warning: string) => {
      const current = db.reads.getWorkspace(workspace.id)
      if (current) {
        await update({ id: workspace.id, warnings: [...current.warnings, warning] })
      }
    }
    const done = (async () => {
      const checkout = checkoutOf(db, workspace)
      if (script && checkout && (await folderState(checkout)) === 'worktree') {
        const failure = await runArchiveScript(repo, workspace).catch(
          (error) => `The archive script couldn’t run: ${(error as Error).message}`,
        )
        if (failure) await warn(failure)
      }
      // Left for the next start if the app is closing.
      if (closing) return
      try {
        await removeWorktree(workspace)
      } catch (error) {
        await warn(`The workspace folder couldn’t be removed: ${(error as Error).message}`)
        return
      }
      const current = checkoutOf(db, db.reads.getWorkspace(workspace.id) ?? workspace)
      const kept = !keepBranch && current && (await deleteBranch(workspace.id, current))
      if (kept) await warn(kept)
    })()
      .catch((error) => console.error(`[archive] finishing ${workspace.name}:`, error))
      .finally(() => finishing.delete(workspace.id))
    finishing.set(workspace.id, done)
    return done
  }

  /** Saves the files of a worktree and the commit they're on. */
  async function save(
    checkout: Checkout,
    workspaceId: string,
    discard: boolean,
  ): Promise<ArchiveRecord & { branch?: string }> {
    const { path: folder, repo } = checkout
    try {
      if (discard) await discardGitOperation(folder)
      // Conflicts left behind by an abandoned merge are saved as they are on disk.
      if (!(await inspectCheckout(folder)).gitOperation) await stageConflicts(folder)
      const saved = await saveCheckpoint(folder, archiveCheckpoint(workspaceId), { force: true })
      if (!saved.head) {
        throw new ProtocolError(
          'invalid_input',
          'A workspace without any commit can’t be archived.',
        )
      }
      const kept = await git(repo.rootPath, ['update-ref', archiveHeadRef(workspaceId), saved.head])
      if (!kept.ok) throw new CheckpointError('failed', kept.stderr)
      return {
        commit: saved.head,
        detached: saved.branch === undefined,
        files: true,
        branch: saved.branch?.replace(/^refs\/heads\//, ''),
      }
    } catch (error) {
      if (!(error instanceof CheckpointError)) throw error
      throw new ProtocolError('invalid_input', `The workspace couldn’t be saved. ${error.message}`)
    }
  }

  /** How a workspace comes back: its commit, and on which branch. */
  interface Plan {
    checkout: Checkout
    record: ArchiveRecord
    commit: string
  }

  async function plan(
    checkout: Checkout,
    newBranch: boolean,
  ): Promise<Plan | { conflict: RestoreConflict }> {
    const record = checkout.archive ?? { commit: null, detached: false, files: false }
    const root = checkout.repo.rootPath
    await git(root, ['worktree', 'prune'])
    const branchRef = `refs/heads/${checkout.branch}`
    const tip = await commitOf(root, branchRef)
    if (!newBranch && !record.detached) {
      const conflict = (reason: RestoreConflict['reason']) => ({
        conflict: { reason, branch: checkout.branch },
      })
      if (!tip) return conflict('branchDeleted')
      const used = await git(root, ['for-each-ref', '--format=%(worktreepath)', branchRef])
      if (used.stdout) return conflict('branchTaken')
      if (record.commit && tip !== record.commit) return conflict('branchDiverged')
    }
    const commit = record.commit ? await commitOf(root, record.commit) : tip
    if (!commit) {
      throw new ProtocolError('invalid_input', 'Nothing is left to restore this workspace from.')
    }
    return { checkout, record, commit }
  }

  async function addWorktree(
    planned: Plan,
    newName: string | undefined,
    warn: (warning: string) => void,
  ): Promise<Plan> {
    const { checkout, record, commit } = planned
    const { path, branch, repo } = checkout
    const add =
      record.detached && !newName
        ? ['--detach', path, commit]
        : newName
          ? ['--no-track', '-b', newName, path, commit]
          : [path, branch]
    await mkdir(dirname(path), { recursive: true })
    const added = await git(repo.rootPath, ['worktree', 'add', ...add])
    // A failing post-checkout hook still leaves the worktree.
    if (!added.ok) {
      if ((await folderState(checkout)) !== 'worktree') {
        throw new Error(`Couldn’t create the worktree: ${added.stderr}`)
      }
      warn(`A post-checkout hook failed: ${added.stderr}`)
    }
    return planned
  }

  /** Puts back into a new worktree what it needs: its config, copied files and saved work. */
  async function fill(
    { checkout, record }: Plan,
    workspaceId: string,
    newBranch: boolean,
    warn: (warning: string) => void,
  ) {
    const { path, repo } = checkout
    const root = repo.rootPath
    const config = await git(root, ['config', 'extensions.worktreeConfig', 'true'])
    if (config.ok) {
      await git(path, ['config', '--worktree', 'push.autoSetupRemote', 'true'])
    }
    await copyIgnoredFiles(root, path, repo.fileIncludeGlobs).catch((error) =>
      warn(`Couldn’t copy files into the workspace: ${(error as Error).message}`),
    )
    if (!record.files) return
    const saved = archiveCheckpoint(workspaceId)
    try {
      await restoreCheckpoint(path, saved, { keepBranch: newBranch })
    } catch (error) {
      // Kept under a name of its own: the next archive saves over the usual one.
      const kept = `${CHECKPOINT_REFS}${saved}-${Date.now()}`
      await git(root, ['update-ref', kept, `${CHECKPOINT_REFS}${saved}`])
      warn(
        `Uncommitted edits couldn’t be recovered. They’re saved in ${kept}. ` +
          (error as Error).message,
      )
    }
  }

  return {
    /** What the user should know, or agree to, before a workspace is archived. */
    async check(id: string): Promise<ArchiveCheck> {
      const { workspace } = find(id)
      const checkout = checkoutOf(db, workspace)
      const present = !!checkout && (await usableFolder(checkout))
      const found = present ? await inspectCheckout(checkout.path) : undefined
      return {
        agentsRunning: users.agentsRunning(id),
        actionsRunning: users.actionsRunning(id),
        gitOperation: found?.gitOperation || null,
        unsaved: found?.unsaved ?? [],
      }
    },

    /**
     * Archives a workspace. It's marked archived once everything is saved; `finished` settles
     * when the archive script has run and the worktree is gone (it never rejects).
     */
    async archive(
      id: string,
      { discardGitState = false, discardUnsaved = false, keepBranch = false } = {},
    ): Promise<{ workspace: WorkspaceRow; finished: Promise<void> }> {
      return exclusive(id, async () => {
        const { workspace, repo } = find(id)
        if (workspace.state === 'archived') {
          throw new ProtocolError('invalid_input', 'The workspace is already archived.')
        }
        if (workspace.state === 'initializing') {
          throw new ProtocolError('invalid_input', 'The workspace is still being created.')
        }
        const checkout = checkoutOf(db, workspace)
        const present = !!checkout && (await usableFolder(checkout))
        const found = present ? await inspectCheckout(checkout.path) : undefined
        if (found?.gitOperation && !discardGitState) {
          throw new ProtocolError('invalid_input', busyMessage(found.gitOperation, 'archiving'))
        }
        const unsaved = found?.unsaved ?? []
        if (unsaved.length > 0 && !discardUnsaved) {
          throw new ProtocolError(
            'invalid_input',
            `Archiving would delete work in ${unsaved.join(', ')}.`,
          )
        }
        await stopSetupScript(id)
        const before = find(id).workspace
        // Marked first, so nothing new starts in it while it's being saved.
        const archivedAt = Date.now()
        await update({ id, state: 'archived', archivedAt, archive: null })
        try {
          await users.stop(id)
          const current = checkoutOf(db, find(id).workspace)
          const record: ArchiveRecord & { branch?: string } =
            present && current
              ? await save(current, id, discardGitState)
              : {
                  commit: current
                    ? ((await commitOf(current.repo.rootPath, `refs/heads/${current.branch}`)) ??
                      null)
                    : null,
                  detached: false,
                  files: false,
                }
          // The branch that was checked out, which may not be the one it started on.
          const { branch, ...archive } = record
          // Written last: it says everything is saved.
          const row = await update({
            id,
            archive,
            ...(branch && { branch }),
            error: null,
            warnings: [],
          })
          return { workspace: row, finished: finish(repo, row, { script: true, keepBranch }) }
        } catch (error) {
          await update({ id, state: before.state, archivedAt: null })
          throw error
        }
      })
    },

    /** Settles once nothing of an archive is still being done to a workspace. */
    async settled(id: string): Promise<void> {
      await finishing.get(id)
    },

    /** Stops what runs in a workspace, for one that's going away without being archived. */
    async release(id: string): Promise<void> {
      await stopSetupScript(id)
      await users.stop(id)
    },

    /**
     * Brings an archived workspace back, on its branch if that's as it was left, else (with
     * `newBranch`) on a new one from the archived commit; without it the reason is returned.
     * `initialized` settles when its setup script has run.
     */
    async restore(
      id: string,
      { newBranch = false } = {},
    ): Promise<
      | { conflict: RestoreConflict }
      | { workspace: WorkspaceRow; initialized: Promise<WorkspaceRow> }
    > {
      return exclusive(id, async () => {
        await finishing.get(id)
        const { workspace, repo } = find(id)
        if (workspace.state !== 'archived') {
          throw new ProtocolError('invalid_input', 'The workspace isn’t archived.')
        }
        const folder = workspace.directoryPath
        // Left over from an archive that didn't finish.
        if (existsSync(folder)) await removeWorktree(workspace)
        if (existsSync(folder)) {
          throw new ProtocolError('invalid_input', `Can’t unarchive: ${folder} already exists.`)
        }

        const checkout = checkoutOf(db, workspace)
        if (!checkout) throw new ProtocolError('not_found', 'That workspace no longer exists.')
        // Everything is checked before anything is made.
        const planned = await plan(checkout, newBranch)
        if ('conflict' in planned) return planned
        let newName: string | undefined
        if (newBranch) {
          const taken = await existingBranches(checkout.repo.rootPath)
          newName = `${workspace.branch}-restored`
          for (let n = 2; taken.has(newName); n++) newName = `${workspace.branch}-restored-${n}`
        }

        const row = await db.write('unarchiveWorkspace', { id })
        if (!row) throw new ProtocolError('not_found', 'That workspace no longer exists.')
        const warnings: string[] = []
        const warn = (warning: string) => warnings.push(warning)
        await addWorktree(planned, newName, warn).catch(async (error: Error) => {
          await update({ id, state: 'archived', archivedAt: workspace.archivedAt })
          throw new ProtocolError('invalid_input', error.message)
        })
        await fill(planned, id, newBranch, warn)
        try {
          const kept = contextArchive(id)
          await mkdir(join(folder, '.context'), { recursive: true })
          if (existsSync(kept)) {
            await cp(kept, join(folder, '.context'), { recursive: true, verbatimSymlinks: true })
            await rm(kept, { recursive: true, force: true })
          }
          await writeFile(join(folder, '.context', '.gitignore'), '*\n', { flag: 'wx' }).catch(
            (error) => {
              if (error.code !== 'EEXIST') throw error
            },
          )
        } catch (error) {
          warnings.push(`Couldn’t restore .context: ${(error as Error).message}`)
        }
        const current = db.reads.getWorkspace(id) ?? row
        const ready = await update({
          id,
          state: hasSetup(db, repo, current) ? 'setting_up' : 'ready',
          branch: newName ?? workspace.branch,
          warnings,
          archive: null,
        })
        return {
          workspace: ready,
          initialized: runSetupScript({ db, logsDir: paths.logsDir, shellEnv }, repo, ready),
        }
      })
    },

    /**
     * After a restart: finishes archives the app didn't, and undoes ones that saved nothing. A
     * restore it didn't finish goes back to archived, to be tried again.
     */
    async recover(): Promise<void> {
      for (const workspace of db.reads.listWorkspaces()) {
        // Only an archived workspace, or one being restored, has a record of what was saved.
        if (workspace.archive) {
          await update({ id: workspace.id, state: 'archived', archivedAt: Date.now() })
        }
      }
      for (const workspace of db.reads.listArchivedWorkspaces()) {
        const repo = db.reads.getRepo(workspace.repoId)
        if (!repo || !existsSync(workspace.directoryPath)) continue
        if (workspace.archive) await finish(repo, workspace, { script: false })
        // Stopped before the files were saved: it isn't archived after all.
        else await update({ id: workspace.id, state: 'ready', archivedAt: null })
      }
    },

    /** Stops archive scripts (the backend is stopping); their worktrees go on the next start. */
    async close(): Promise<void> {
      closing = true
      for (const stop of scripts.values()) stop()
      await Promise.all(finishing.values())
    },
  }
}

export type Archiver = ReturnType<typeof createArchiver>
