import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { existsSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CheckpointFileChange } from '@batonstand/protocol'
import { type GitOperation, gitOperation } from '../git/busy.ts'
import { diffTrees } from '../git/diff.ts'
import { git } from '../git/git.ts'

/**
 * Snapshots of a whole working tree. A checkpoint is a commit under a private ref, holding the
 * files on disk (tracked and untracked, not ignored ones), the staged state and HEAD. Saving
 * never touches HEAD, a branch, the index or a file. Restoring puts all three back, and never
 * deletes an ignored file.
 */

export const CHECKPOINT_REFS = 'refs/batonstand-checkpoints/'

/** A save or restore that takes longer is given up on. */
export const CHECKPOINT_TIMEOUT_MS = 60_000

export type CheckpointErrorCode =
  /** A merge, rebase, cherry-pick or revert is in progress. */
  | 'busy'
  /** The index has unresolved conflicts. */
  | 'conflicts'
  /** The folder isn't the root of its own checkout (a lost worktree inside another repo). */
  | 'not_root'
  | 'exists'
  | 'not_found'
  /** Restoring would overwrite something that isn't saved anywhere. */
  | 'blocked'
  | 'failed'

export class CheckpointError extends Error {
  readonly code: CheckpointErrorCode
  constructor(code: CheckpointErrorCode, message: string) {
    super(message)
    this.name = 'CheckpointError'
    this.code = code
  }
}

export interface Checkpoint {
  id: string
  ref: string
  /** The checkpoint commit. */
  commit: string
  /** HEAD's commit when saved; undefined before the first commit. */
  head?: string
  /** The branch HEAD was on (`refs/heads/…`); undefined when detached. */
  branch?: string
  /** The staged state, as a tree. */
  indexTree: string
  /** The files on disk, as a tree. */
  worktreeTree: string
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Batonstand checkpoints',
  GIT_AUTHOR_EMAIL: 'checkpoints@batonstand.invalid',
  GIT_COMMITTER_NAME: 'Batonstand checkpoints',
  GIT_COMMITTER_EMAIL: 'checkpoints@batonstand.invalid',
}

const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,200}$/

const split = (output: string) => output.split('\0').filter(Boolean)

interface Repo {
  root: string
  /** This checkout's git folder (a worktree has its own). */
  gitDir: string
}

/** Runs git in a checkout, with the repository's hooks off; throws `failed` if it fails. */
async function run(
  repo: Repo,
  args: string[],
  { index, input, env }: { index?: string; input?: string; env?: Record<string, string> } = {},
): Promise<string> {
  const result = await git(repo.root, ['-c', 'core.hooksPath=/dev/null', ...args], {
    timeoutMs: CHECKPOINT_TIMEOUT_MS,
    raw: true,
    input,
    env: { ...env, ...(index && { GIT_INDEX_FILE: index }) },
  })
  if (!result.ok) {
    const command = args.find((arg) => !arg.startsWith('-') && !arg.includes('='))
    throw new CheckpointError(
      'failed',
      `git ${command} failed: ${result.stderr || `exit code ${result.code}`}`,
    )
  }
  return result.stdout
}

async function openRepo(cwd: string): Promise<Repo> {
  const result = await git(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir'])
  const [top, gitDir] = result.stdout.split('\n')
  const here = await realpath(cwd).catch(() => undefined)
  if (!result.ok || !top || !gitDir || !here || (await realpath(top)) !== here) {
    throw new CheckpointError('not_root', `${cwd} isn’t the top folder of a git checkout.`)
  }
  return { root: here, gitDir }
}

const TMP = 'batonstand-checkpoint-tmp'
const STALE_MS = 60 * 60_000

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Removes temporary folders left by a process that died. */
async function pruneTemporary(parent: string) {
  for (const name of await readdir(parent).catch(() => [])) {
    const folder = join(parent, name)
    const info = await stat(folder).catch(() => undefined)
    if (!info || Date.now() - info.mtimeMs < STALE_MS) continue
    const pid = Number(await readFile(join(folder, 'pid'), 'utf8').catch(() => ''))
    if (pid && isAlive(pid)) continue
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * Runs `use` with a private copy of the index, so the real one is never locked or changed under
 * the agent's own git commands.
 */
async function withIndexCopy<T>(repo: Repo, use: (index: string) => Promise<T>): Promise<T> {
  const parent = join(repo.gitDir, TMP)
  await pruneTemporary(parent)
  const folder = join(parent, randomUUID())
  await mkdir(folder, { recursive: true })
  try {
    await writeFile(join(folder, 'pid'), String(process.pid))
    const index = join(folder, 'index')
    const real = join(repo.gitDir, 'index')
    const info = await stat(real).catch(() => undefined)
    if (info) {
      await copyFile(real, index)
      // Git re-reads files changed no earlier than the index was written, so the copy mustn't
      // look newer than the original: round down.
      const seconds = (ms: number) => Math.floor(ms) / 1000
      await utimes(index, seconds(info.atimeMs), seconds(info.mtimeMs))
    }
    return await use(index)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const stdin = (paths: string[]) => paths.map((path) => `${path}\0`).join('')

/** Sets or clears a flag on index entries. */
async function updateFlag(repo: Repo, flag: string, paths: string[], index?: string) {
  if (paths.length === 0) return
  await run(repo, ['update-index', flag, '-z', '--stdin'], { index, input: stdin(paths) })
}

/**
 * Clears "assume unchanged" and "skip worktree" marks, so git looks at those files, and says
 * which entries had them. (`ls-files -v` marks the first with a lowercase tag, the second `S`.)
 */
async function clearIndexFlags(repo: Repo, index?: string) {
  const assumed: string[] = []
  const skipped: string[] = []
  for (const entry of split(await run(repo, ['ls-files', '-v', '-z'], { index }))) {
    const tag = entry[0] as string
    const path = entry.slice(2)
    if (tag !== tag.toUpperCase()) assumed.push(path)
    // Only files that are there: a sparse checkout's absent files aren't deletions.
    if (tag.toUpperCase() === 'S' && (await lstat(join(repo.root, path)).catch(() => undefined))) {
      skipped.push(path)
    }
  }
  await updateFlag(repo, '--no-assume-unchanged', assumed, index)
  await updateFlag(repo, '--no-skip-worktree', skipped, index)
  return { assumed, skipped }
}

/**
 * The tree of the files on disk, built in `index` (a copy of the real one). Repositories nested
 * inside the checkout are left out: they're not this repository's files.
 */
async function worktreeTree(repo: Repo, index: string): Promise<string> {
  await clearIndexFlags(repo, index)
  const others = await run(repo, ['ls-files', '--others', '--exclude-standard', '-z'], { index })
  // Git lists an untracked folder with its own repository as `name/`, without its files.
  const nested = split(others).filter((path) => path.endsWith('/'))
  const pathspecs = ['.', ...nested.map((path) => `:(exclude,literal)${path.slice(0, -1)}`)]
  await run(repo, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], {
    index,
    input: stdin(pathspecs),
  })
  return (await run(repo, ['write-tree'], { index })).trim()
}

interface State {
  head?: string
  branch?: string
}

async function headState(repo: Repo): Promise<State> {
  const head = await git(repo.root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  const branch = await git(repo.root, ['symbolic-ref', '--quiet', 'HEAD'])
  return {
    head: head.ok ? head.stdout : undefined,
    branch: branch.ok ? branch.stdout : undefined,
  }
}

const refFor = (id: string) => {
  if (!VALID_ID.test(id)) throw new CheckpointError('failed', `“${id}” isn’t a checkpoint id.`)
  return `${CHECKPOINT_REFS}${id}`
}

/** What stands in the way of saving a checkout, or wouldn't be saved. */
export interface CheckoutState {
  /** A merge, rebase, cherry-pick or revert is in progress. */
  gitOperation?: GitOperation
  /**
   * Repositories inside the checkout (submodules and nested clones) holding work that isn't
   * anywhere else: no checkpoint has it, so it goes if the folder does.
   */
  unsaved: string[]
}

/** Whether the repository at `path` has changes or commits that no remote has. */
async function hasOwnWork(repo: Repo, path: string): Promise<boolean> {
  const cwd = join(repo.root, path)
  // Not initialized: there's nothing in it.
  if (!existsSync(join(cwd, '.git'))) return false
  const status = await git(cwd, ['status', '--porcelain', '-z'], { raw: true })
  if (!status.ok || status.stdout) return true
  const own = await git(cwd, ['rev-list', '-1', 'HEAD', '--branches', '--not', '--remotes'])
  if (!own.ok || own.stdout) return true
  return (await git(cwd, ['rev-parse', '--verify', '--quiet', 'refs/stash'])).ok
}

export async function inspectCheckout(cwd: string): Promise<CheckoutState> {
  const repo = await openRepo(cwd)
  const others = split(await run(repo, ['ls-files', '--others', '--exclude-standard', '-z']))
  // Git lists an untracked folder with its own repository as `name/`.
  const nested = others.filter((path) => path.endsWith('/')).map((path) => path.slice(0, -1))
  const unsaved: string[] = []
  for (const path of nested) if (await hasOwnWork(repo, path)) unsaved.push(path)
  const gitlinks = new Set(
    split(await run(repo, ['ls-files', '--stage', '-z']))
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => entry.slice(entry.indexOf('\t') + 1)),
  )
  for (const path of gitlinks) if (await hasOwnWork(repo, path)) unsaved.push(path)
  const operation = await gitOperation(repo.root)
  return { ...(operation && { gitOperation: operation }), unsaved: unsaved.sort() }
}

/** Forgets a half-done merge, rebase, cherry-pick or revert, leaving the files as they are. */
export async function discardGitOperation(cwd: string): Promise<void> {
  const repo = await openRepo(cwd)
  const state = [
    'MERGE_HEAD',
    'MERGE_MSG',
    'MERGE_MODE',
    'SQUASH_MSG',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
  ]
  for (const name of state) await rm(join(repo.gitDir, name), { recursive: true, force: true })
}

/** Stages conflicted files as they are on disk, markers and all, so they can be saved. */
export async function stageConflicts(cwd: string): Promise<void> {
  const repo = await openRepo(cwd)
  const entries = split(await run(repo, ['ls-files', '-u', '-z']))
  const paths = [...new Set(entries.map((entry) => entry.slice(entry.indexOf('\t') + 1)))]
  if (paths.length === 0) return
  await run(repo, ['--literal-pathspecs', 'add', '-A', '--', ...paths])
}

/**
 * Saves the checkout as it is now. Throws `busy` or `conflicts` while git is mid-operation, and
 * `exists` for a taken id unless `force` is set.
 */
export async function saveCheckpoint(
  cwd: string,
  id: string,
  { force = false }: { force?: boolean } = {},
): Promise<Checkpoint> {
  const ref = refFor(id)
  const repo = await openRepo(cwd)
  const busy = await gitOperation(repo.root)
  if (busy) throw new CheckpointError('busy', `A ${busy} is in progress.`)
  if (!force && (await git(repo.root, ['rev-parse', '--verify', '--quiet', ref])).ok) {
    throw new CheckpointError('exists', `There is already a checkpoint “${id}”.`)
  }
  const { head, branch } = await headState(repo)
  const trees = await withIndexCopy(repo, async (index) => {
    if (await run(repo, ['ls-files', '-u', '-z'], { index })) {
      throw new CheckpointError('conflicts', 'There are unresolved conflicts.')
    }
    const indexTree = (await run(repo, ['write-tree'], { index })).trim()
    return { indexTree, worktreeTree: await worktreeTree(repo, index) }
  })
  // The staged state and HEAD are parents, so git's cleanup keeps their objects.
  const commit = async (tree: string, parents: (string | undefined)[], message: string) => {
    const args = ['commit-tree', '--no-gpg-sign', tree]
    for (const parent of parents) if (parent) args.push('-p', parent)
    return (await run(repo, args, { input: message, env: IDENTITY })).trim()
  }
  const staged = await commit(trees.indexTree, [head], `index of checkpoint ${id}\n`)
  const message = [
    `checkpoint:${id}`,
    '',
    `head ${head ?? ''}`,
    `branch ${branch ?? ''}`,
    `index-tree ${trees.indexTree}`,
    `worktree-tree ${trees.worktreeTree}`,
    `created ${new Date().toISOString()}`,
    '',
  ].join('\n')
  const saved = await commit(trees.worktreeTree, [head, staged], message)
  await run(repo, ['update-ref', ref, saved])
  return { id, ref, commit: saved, head, branch, ...trees }
}

async function read(repo: Repo, id: string): Promise<Checkpoint> {
  const ref = refFor(id)
  const found = await git(repo.root, ['cat-file', 'commit', ref])
  if (!found.ok) throw new CheckpointError('not_found', `There is no checkpoint “${id}”.`)
  const field = (name: string) =>
    new RegExp(`^${name} (.*)$`, 'm').exec(found.stdout.split('\n\n').slice(1).join('\n\n'))?.[1]
  const indexTree = field('index-tree')
  const tree = field('worktree-tree')
  if (!indexTree || !tree) {
    throw new CheckpointError('failed', `The checkpoint “${id}” can’t be read.`)
  }
  const commit = (await run(repo, ['rev-parse', '--verify', ref])).trim()
  return {
    id,
    ref,
    commit,
    head: field('head') || undefined,
    branch: field('branch') || undefined,
    indexTree,
    worktreeTree: tree,
  }
}

const isIgnoreFile = (path: string) => path === '.gitignore' || path.endsWith('/.gitignore')

const STAT_CONCURRENCY = 16

/** Maps with at most `STAT_CONCURRENCY` calls in flight, keeping the results in order. */
async function mapLimited<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, items.length) }, worker))
  return results
}

/** An `lstat` of paths in the repository that asks the disk once per path. Use for one check. */
function cachedLstat(repo: Repo) {
  const cache = new Map<string, Promise<Stats | undefined>>()
  return (path: string) => {
    let found = cache.get(path)
    if (!found) {
      found = lstat(join(repo.root, path)).catch(() => undefined)
      cache.set(path, found)
    }
    return found
  }
}

/** Throws if writing `paths` would replace a folder or file that no checkpoint holds. */
async function checkNothingInTheWay(repo: Repo, paths: string[], index: string) {
  const wanted = new Set(split(await run(repo, ['ls-files', '-z'], { index })))
  const lstatOf = cachedLstat(repo)
  const problems = await mapLimited(paths, async (path) => {
    const info = await lstatOf(path)
    if (info?.isDirectory() && (await readdir(join(repo.root, path))).length > 0) {
      return `Can’t restore the file “${path}”: it’s now a folder with ignored files in it.`
    }
    const parts = path.split('/')
    for (let end = 1; end < parts.length; end++) {
      const parent = parts.slice(0, end).join('/')
      const found = await lstatOf(parent)
      if (found && !found.isDirectory() && !wanted.has(parent)) {
        return `Can’t restore “${path}”: “${parent}” is now an ignored file.`
      }
    }
    return undefined
  })
  const problem = problems.find((message) => message !== undefined)
  if (problem) throw new CheckpointError('blocked', problem)
}

/**
 * Removes files the checkpoint doesn't have, and the folders that empties. Those the restored
 * ignore rules cover are kept, as is anything that isn't a plain file or link (a nested
 * repository).
 */
async function removeExtra(repo: Repo, paths: string[], index: string) {
  if (paths.length === 0) return
  // Exits 1 when none of them is ignored.
  const result = await git(repo.root, ['check-ignore', '-z', '--stdin'], {
    raw: true,
    input: stdin(paths),
    env: { GIT_INDEX_FILE: index },
    timeoutMs: CHECKPOINT_TIMEOUT_MS,
  })
  if (!result.ok && result.code !== 1) {
    throw new CheckpointError('failed', `git check-ignore failed: ${result.stderr}`)
  }
  const ignored = new Set(split(result.stdout))
  for (const path of paths) {
    if (ignored.has(path)) continue
    await removeFile(repo, path)
  }
}

/** Removes a file or link (not a folder), and the folders that leaves empty. */
async function removeFile(repo: Repo, path: string) {
  const info = await lstat(join(repo.root, path)).catch(() => undefined)
  if (!info || info.isDirectory()) return
  await unlink(join(repo.root, path))
  for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) {
    // Fails, and stops, at the first folder that still holds something.
    const removed = await rmdir(join(repo.root, folder)).then(
      () => true,
      () => false,
    )
    if (!removed) break
  }
}

/** The paths of the files in a tree. */
async function filesIn(repo: Repo, tree: string): Promise<Set<string>> {
  return new Set(split(await run(repo, ['ls-tree', '-r', '-z', '--name-only', tree])))
}

/** Leaves out the files on disk that `saved` (a checkpoint of now) lacks: ignored ones. */
async function onlyReplaceable(repo: Repo, paths: string[], saved: Set<string>) {
  const lstatOf = cachedLstat(repo)
  const keep = await mapLimited(paths, async (path) => {
    const info = await lstatOf(path)
    return !info || info.isDirectory() || saved.has(path)
  })
  return paths.filter((_, i) => keep[i])
}

/** Writes files from the tree read into `index`. */
async function writeFiles(repo: Repo, paths: string[], index: string) {
  if (paths.length === 0) return
  await checkNothingInTheWay(repo, paths, index)
  await run(repo, ['checkout-index', '--force', '-z', '--stdin'], { index, input: stdin(paths) })
}

/**
 * Makes the files on disk match a checkpoint's, rewriting only those that differ. Only files a
 * checkpoint saved now would hold are ever removed or replaced: nothing that's ignored, nor any
 * of the paths in `keep`.
 */
async function restoreFiles(repo: Repo, target: Checkpoint, keep: ReadonlySet<string>) {
  const now = await withIndexCopy(repo, (index) => worktreeTree(repo, index))
  await withIndexCopy(repo, async (index) => {
    const { differing, extra, saved } = await planFiles(repo, target, now, index, keep)
    const write = async (paths: string[]) => {
      const safe = await onlyReplaceable(repo, paths, saved)
      await writeFiles(repo, safe, index)
    }
    // The ignore rules go back first: they decide which other files may be removed.
    await write(differing.filter(isIgnoreFile))
    await removeExtra(repo, extra.filter(isIgnoreFile), index)
    await removeExtra(
      repo,
      extra.filter((path) => !isIgnoreFile(path)),
      index,
    )
    await write(differing.filter((path) => !isIgnoreFile(path)))
  })
}

/**
 * Throws `blocked` if restoring the files would be stopped by something in the way, before
 * anything is changed: a folder holding files that won't be removed where the checkpoint has
 * a file, or a file that stays where it has a folder.
 */
async function checkFilesFit(repo: Repo, target: Checkpoint, keep: ReadonlySet<string>) {
  const now = await withIndexCopy(repo, (index) => worktreeTree(repo, index))
  await withIndexCopy(repo, async (index) => {
    const { differing, extra, saved } = await planFiles(repo, target, now, index, keep)
    const removed = new Set(extra)
    const wanted = new Set(split(await run(repo, ['ls-files', '-z'], { index })))
    const lstatOf = cachedLstat(repo)
    const problems = await mapLimited(
      await onlyReplaceable(repo, differing, saved),
      async (path) => {
        const info = await lstatOf(path)
        if (info?.isDirectory()) {
          const inside = await readdir(join(repo.root, path), {
            recursive: true,
            withFileTypes: true,
          })
          const kept = inside.some((entry) => {
            if (entry.isDirectory()) return false
            const relative = join(entry.parentPath, entry.name).slice(repo.root.length + 1)
            return !removed.has(relative)
          })
          if (kept) {
            return `Can’t restore the file “${path}”: it’s now a folder with ignored files in it.`
          }
        }
        const parts = path.split('/')
        for (let end = 1; end < parts.length; end++) {
          const parent = parts.slice(0, end).join('/')
          const found = await lstatOf(parent)
          if (found && !found.isDirectory() && !wanted.has(parent) && !removed.has(parent)) {
            return `Can’t restore “${path}”: “${parent}” is now an ignored file.`
          }
        }
        return undefined
      },
    )
    const problem = problems.find((message) => message !== undefined)
    if (problem) throw new CheckpointError('blocked', problem)
  })
}

/** What a restore changes: files that differ from the checkpoint, and files it lacks. */
async function planFiles(
  repo: Repo,
  target: Checkpoint,
  now: string,
  index: string,
  keep: ReadonlySet<string>,
) {
  {
    await clearIndexFlags(repo, index)
    await run(repo, ['read-tree', '--reset', target.worktreeTree], { index })
    // Exits non-zero when files differ, which is expected.
    await git(repo.root, ['update-index', '-q', '--refresh'], {
      env: { GIT_INDEX_FILE: index },
      timeoutMs: CHECKPOINT_TIMEOUT_MS,
    })
    const differing = split(await run(repo, ['diff-files', '--name-only', '-z'], { index }))
    const extra = split(
      await run(repo, [
        'diff-tree',
        '-r',
        '-z',
        '--name-only',
        '--no-renames',
        '--diff-filter=A',
        target.worktreeTree,
        now,
      ]),
    )
    const saved = await filesIn(repo, now)
    const touchable = (path: string) => !keep.has(path)
    return { differing: differing.filter(touchable), extra: extra.filter(touchable), saved }
  }
}

/** Puts HEAD and its branch back where they were, finishing off any half-done merge. */
async function restoreHead(repo: Repo, target: Checkpoint & { head: string }, detach: boolean) {
  const now = await headState(repo)
  if (detach) {
    // HEAD alone goes to the commit: from here on, nothing can move a branch.
    if (now.branch || now.head !== target.head) {
      await run(repo, ['update-ref', '--no-deref', 'HEAD', target.head])
    }
  } else if (target.branch && target.branch !== now.branch) {
    // Back to the saved branch if it still exists; if it was renamed, the current one is it.
    const found = await git(repo.root, [
      'for-each-ref',
      '--format=%(refname)%00%(worktreepath)',
      target.branch,
    ])
    const [name, worktree] = found.stdout.split('\0')
    if (name !== target.branch) {
      // Renamed, the current branch still holds the saved commit. Otherwise it was deleted, and
      // the current branch is other work that a reset would cut short.
      const descends = await git(repo.root, ['merge-base', '--is-ancestor', target.head, 'HEAD'])
      if (!descends.ok) {
        throw new CheckpointError(
          'blocked',
          `The branch “${target.branch.replace('refs/heads/', '')}” this was saved on no ` +
            'longer exists, and the current branch doesn’t contain its commit.',
        )
      }
    } else {
      if (worktree && (await realpath(worktree).catch(() => worktree)) !== repo.root) {
        throw new CheckpointError(
          'blocked',
          `The branch “${target.branch.replace('refs/heads/', '')}” is checked out in ${worktree}.`,
        )
      }
      await run(repo, ['symbolic-ref', 'HEAD', target.branch])
    }
  } else if (!target.branch && now.branch) {
    await run(repo, ['update-ref', '--no-deref', 'HEAD', target.head])
  }
  const midway =
    ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((name) =>
      existsSync(join(repo.gitDir, name)),
    ) || (await run(repo, ['ls-files', '-u', '-z'])) !== ''
  if (midway || (await headState(repo)).head !== target.head) {
    // `--mixed` also works mid-merge, and leaves every file alone.
    await run(repo, ['reset', '--mixed', '--quiet', target.head])
  }
}

/**
 * Puts the checkout back as a checkpoint saved it: HEAD, the files on disk and the staged
 * state. Ignored files are left alone. Changes made since are lost, so callers save a
 * checkpoint first: everything a restore overwrites or removes is in it.
 */
export async function restoreCheckpoint(
  cwd: string,
  id: string,
  {
    keepBranch = false,
    detach = false,
    keep = new Set(),
  }: {
    /** Leaves HEAD on the current branch, which must be at the saved commit. */
    keepBranch?: boolean
    /** Leaves HEAD detached at the saved commit, whatever branch it was saved on. */
    detach?: boolean
    /** Files on disk to leave as they are, whatever the checkpoint has. */
    keep?: ReadonlySet<string>
  } = {},
): Promise<void> {
  const repo = await openRepo(cwd)
  const target = await read(repo, id)
  const { head } = target
  if (!head) {
    throw new CheckpointError(
      'failed',
      'A checkpoint from before the first commit can’t be restored.',
    )
  }
  const busy = await gitOperation(repo.root)
  if (busy === 'rebase') {
    throw new CheckpointError('busy', 'A rebase is in progress. Finish or abort it first.')
  }
  // The user's marks on index entries are set aside while it changes, then put back.
  const marks = await clearIndexFlags(repo)
  try {
    // Checked first, so a restore that can't finish changes nothing.
    await checkFilesFit(repo, target, keep)
    if (!keepBranch) await restoreHead(repo, { ...target, head }, detach)
    else if ((await headState(repo)).head !== head) {
      throw new CheckpointError('failed', 'The branch isn’t at the commit that was saved.')
    }
    await restoreFiles(repo, target, keep)
    await run(repo, ['read-tree', '--reset', target.indexTree])
  } finally {
    const present = new Set(split(await run(repo, ['ls-files', '-z'])))
    const still = (paths: string[]) => paths.filter((path) => present.has(path))
    await updateFlag(repo, '--assume-unchanged', still(marks.assumed))
    await updateFlag(repo, '--skip-worktree', still(marks.skipped))
    await git(repo.root, ['update-index', '-q', '--refresh'])
  }
}

/** A path's mode and blob in an index or tree listing (`<mode> [type] <oid> …\t<path>`). */
function entryOf(listing: string): { mode: string; oid: string } | undefined {
  const match = /^(\d{6}) (?:blob |commit )?([0-9a-f]{40,64})/.exec(listing)
  return match ? { mode: match[1] as string, oid: match[2] as string } : undefined
}

/**
 * Puts some files back as a checkpoint saved them, on disk, removing those it didn't have.
 * What's staged for them is put back too, but commits stay. Ignored files are never replaced.
 * Callers save a checkpoint first.
 */
export async function restorePaths(cwd: string, id: string, paths: string[]): Promise<void> {
  const repo = await openRepo(cwd)
  const target = await read(repo, id)
  const busy = await gitOperation(repo.root)
  if (busy) throw new CheckpointError('busy', `A ${busy} is in progress.`)
  const now = await withIndexCopy(repo, (index) => worktreeTree(repo, index))
  const [saved, wanted] = await Promise.all([
    filesIn(repo, now),
    filesIn(repo, target.worktreeTree),
  ])
  const lstatOf = cachedLstat(repo)
  const isBlocked = await mapLimited(paths, async (path) => {
    const info = await lstatOf(path)
    return Boolean(info && !info.isDirectory() && !saved.has(path))
  })
  const blocked = paths.filter((_, i) => isBlocked[i])
  if (blocked.length > 0) {
    throw new CheckpointError('blocked', `“${blocked[0]}” is ignored by git, so it’s left alone.`)
  }
  // Removed first, so a file can give way to a folder.
  for (const path of paths) if (!wanted.has(path)) await removeFile(repo, path)
  await withIndexCopy(repo, async (index) => {
    await run(repo, ['read-tree', '--reset', target.worktreeTree], { index })
    await writeFiles(
      repo,
      paths.filter((path) => wanted.has(path)),
      index,
    )
  })
  for (const path of paths) {
    const list = async (args: string[]) =>
      entryOf(await run(repo, ['--literal-pathspecs', ...args, '--', path]))
    const staged = await list(['ls-files', '--stage', '-z'])
    const committed = (await headState(repo)).head
      ? await list(['ls-tree', '-z', 'HEAD'])
      : undefined
    if (staged?.oid === committed?.oid && staged?.mode === committed?.mode) continue
    const before = await list(['ls-tree', '-z', target.indexTree])
    await run(
      repo,
      before
        ? ['update-index', '--add', '--cacheinfo', `${before.mode},${before.oid},${path}`]
        : ['update-index', '--force-remove', '--', path],
    )
  }
}

/**
 * Which of `paths` are files `tree` doesn't hold and its own ignore files (with the
 * repository's excludes) cover, whatever the ignore files on disk say now.
 */
export async function ignoredBy(cwd: string, tree: string, paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const repo = await openRepo(cwd)
  const held = await filesIn(repo, tree)
  const others = paths.filter((path) => !held.has(path))
  if (others.length === 0) return new Set()
  const rules = [...held].filter(isIgnoreFile)
  const parent = join(repo.gitDir, TMP)
  const folder = join(parent, randomUUID())
  await mkdir(folder, { recursive: true })
  try {
    await writeFile(join(folder, 'pid'), String(process.pid))
    // A bare folder holding just those ignore files, for git to read them from.
    const files = join(folder, 'rules')
    await mkdir(files)
    for (const path of rules) {
      await mkdir(dirname(join(files, path)), { recursive: true })
      await writeFile(join(files, path), await run(repo, ['cat-file', 'blob', `${tree}:${path}`]))
    }
    // Exits 1 when none of them is ignored.
    const result = await git(
      files,
      [
        `--git-dir=${repo.gitDir}`,
        `--work-tree=${files}`,
        'check-ignore',
        '--no-index',
        '-z',
        '--stdin',
      ],
      { raw: true, input: stdin(others), timeoutMs: CHECKPOINT_TIMEOUT_MS },
    )
    if (!result.ok && result.code !== 1) {
      throw new CheckpointError('failed', `git check-ignore failed: ${result.stderr}`)
    }
    return new Set(split(result.stdout))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** What a checkpoint holds; undefined if there is none by that id. */
export async function readCheckpoint(cwd: string, id: string): Promise<Checkpoint | undefined> {
  return read(await openRepo(cwd), id).catch((error: CheckpointError) => {
    if (error.code === 'not_found') return undefined
    throw error
  })
}

export async function deleteCheckpoint(cwd: string, id: string): Promise<void> {
  await run(await openRepo(cwd), ['update-ref', '-d', refFor(id)])
}

/** What changed between two checkpoints' files, file by file. */
export async function diffCheckpoints(
  cwd: string,
  from: string,
  to: string,
): Promise<CheckpointFileChange[]> {
  const repo = await openRepo(cwd)
  const [a, b] = [await read(repo, from), await read(repo, to)]
  const changes = await diffTrees(repo.root, a.worktreeTree, b.worktreeTree)
  return changes.map(({ version: _, ...change }) => change)
}

/** The tree of the files a checkpoint saved, tracked and untracked. */
export async function checkpointTree(cwd: string, id: string): Promise<string> {
  return (await read(await openRepo(cwd), id)).worktreeTree
}

/**
 * The tree of a checkout's files as they are now, tracked and untracked but not ignored ones,
 * for comparing with a commit. Like a save, it leaves HEAD, the index and the files alone.
 */
export async function snapshotWorktree(cwd: string): Promise<string> {
  const repo = await openRepo(cwd)
  return withIndexCopy(repo, (index) => worktreeTree(repo, index))
}
