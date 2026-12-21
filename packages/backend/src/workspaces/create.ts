import { existsSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRANCH_PREFIX_SETTING, ProtocolError } from '@batonstand/protocol'
import type { Database } from '../db/index.ts'
import { type GitResult, git } from '../git/git.ts'
import { findRemote } from '../git/repository.ts'
import { about, type Checkout, checkoutsOf } from './checkouts.ts'
import { copyIgnoredFiles } from './copy-files.ts'
import { nameCandidates } from './names.ts'
import { runSetupScript, type SetupOptions } from './setup.ts'

type WorkspaceRow = NonNullable<ReturnType<Database['reads']['getWorkspace']>>

export interface WorkspacePaths {
  /**
   * Worktrees go in `<workspacesDir>/<repo name>/<workspace name>`; a project's workspace is
   * such a folder, with a worktree inside for each of its repositories.
   */
  workspacesDir: string
  /** Initialization logs go in `<logsDir>/workspaces/<workspace id>/`. */
  logsDir: string
  /** Archived workspaces' `.context/` folders go in `<archiveDir>/<workspace id>/`. */
  archiveDir: string
  /** Files attached in the New workspace dialog wait here for their workspace. */
  draftsDir: string
}

export const OFFLINE_WARNING =
  'Couldn’t fetch remote updates. Creating the workspace from the latest local revision.'

const FETCH_TIMEOUT_MS = 60_000

/**
 * Where a workspace starts when it's created from something (create from): a
 * branch, a pull request or an issue, instead of a placeholder branch off the target.
 */
export interface StartFrom {
  /** The branch's name. Made unique unless `reuse`. */
  branch: string
  /** An existing local branch of that name is used as it is (not if checked out elsewhere). */
  reuse?: boolean
  /** Refspecs fetched from the repository's remote first. */
  fetch?: string[]
  /** Where a new branch starts; the target branch, fetched, if not given. */
  revision?: string
  /** What a new branch tracks, such as `origin/feature`. */
  upstream?: string
  /** Temporary refs deleted once the branch exists. */
  cleanup?: string[]
}

/** `name`, `name-2`… as far as `name-20`, without those a workspace here has. */
function numbered(name: string, taken: ReadonlySet<string>): string[] {
  const all = [name, ...Array.from({ length: 19 }, (_, n) => `${name}-${n + 2}`)]
  return all.filter((candidate) => !taken.has(candidate))
}

/** `name`, or `name-2`, `name-3`… whichever no branch here has. */
export function uniqueBranch(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`
}

/**
 * Creates a workspace: picks a name and a placeholder branch, stores the
 * workspace as `initializing` and returns it straight away. `initialized` settles when the
 * worktree is set up and the setup script has run, or the workspace has failed; it never
 * rejects.
 */
export async function createWorkspace(
  db: Database,
  paths: WorkspacePaths,
  {
    repoId,
    name: wanted,
    targetBranch,
    start,
    id,
    changeId,
  }: {
    repoId: string
    /** The name asked for; taken ones get a number. A made-up one if not given. */
    name?: string
    targetBranch?: string
    start?: StartFrom
    /** Chosen by the caller (an agent's CreateWorkspace). */
    id?: string
    /** The change to join; it starts a change of its own otherwise. */
    changeId?: string
  },
  {
    random = Math.random,
    shellEnv,
    prepare,
  }: {
    random?: () => number
    shellEnv?: SetupOptions['shellEnv']
    /** Puts more into the new worktree before the setup script runs. */
    prepare?: (workspace: WorkspaceRow) => Promise<void>
  } = {},
): Promise<{ workspace: WorkspaceRow; initialized: Promise<WorkspaceRow> }> {
  const repo = db.reads.getRepo(repoId)
  if (!repo) throw new ProtocolError('not_found', 'That repository no longer exists.')
  const project = repo.kind === 'project'
  const members = project ? db.reads.listProjectRepos(repo.id) : [repo]
  const first = members[0]
  if (!first) throw new ProtocolError('invalid_input', `${repo.name} has no repositories.`)
  const change = changeId ? db.reads.getChange(changeId) : undefined
  if (changeId && !change) throw new ProtocolError('not_found', 'That change no longer exists.')
  if (change?.archivedAt != null) {
    throw new ProtocolError('invalid_input', 'Restore the change first.')
  }
  if (project && (start || targetBranch)) {
    throw new ProtocolError(
      'invalid_input',
      'A project’s workspace starts from each repository’s default branch.',
    )
  }

  const branchPrefix = await validBranchPrefix(
    first.rootPath,
    db.reads.getSetting(BRANCH_PREFIX_SETTING),
  )
  const parentDir = join(paths.workspacesDir, repo.name)
  // A branch is taken if any of the repositories has it.
  const branches = new Set(
    (await Promise.all(members.map((m) => existingBranches(m.rootPath)))).flatMap((s) => [...s]),
  )
  const taken = new Set(
    db.reads
      .listWorkspaces()
      .filter((w) => w.repoId === repoId)
      .map((w) => w.name),
  )

  // Names whose folder or branch is free; the write checks the database again.
  const candidates: string[] = []
  for (const name of wanted ? numbered(wanted, taken) : nameCandidates(taken, random)) {
    if (!existsSync(join(parentDir, name)) && !branches.has(`${branchPrefix}${name}`)) {
      candidates.push(name)
    }
    if (candidates.length === 20) break
  }

  await mkdir(parentDir, { recursive: true })
  const folders = checkoutFolders(members.map((m) => m.name))
  const workspace = await db.write('insertWorkspace', {
    repoId,
    candidates,
    branchPrefix,
    parentDir,
    targetBranch: targetBranch ?? first.defaultBranch,
    ...(id && { id }),
    ...(changeId && { changeId }),
    // Joining a change: its branch, or the next free name like it where this repository has it.
    ...(!start && change?.branch && { branch: uniqueBranch(change.branch, branches) }),
    ...(start && {
      branch: start.reuse ? start.branch : uniqueBranch(start.branch, branches),
    }),
    ...(project && {
      checkouts: members.map((member, index) => ({
        folder: folders[index] as string,
        repoId: member.id,
        targetBranch: member.defaultBranch,
      })),
    }),
  })
  if (!workspace) throw new ProtocolError('internal', 'Couldn’t find a free workspace name.')

  const initialized = initializeWorkspace(db, paths, workspace, start).then(async (done) => {
    if (done.state === 'failed') return done
    await prepare?.(done).catch((error) =>
      console.error(`[workspaces] preparing ${done.name}:`, error),
    )
    return runSetupScript({ db, logsDir: paths.logsDir, shellEnv }, repo, done)
  })
  return { workspace, initialized }
}

/** A prefix git accepts in a branch name (`alex/` is fine, `bad..name` isn't); else none. */
export async function validBranchPrefix(root: string, setting: string): Promise<string> {
  if (setting === '') return ''
  const check = await git(root, ['check-ref-format', '--branch', `${setting}x`])
  return check.ok ? setting : ''
}

/** Local branches and every remote's branches, by short name (`main`, `alex/oak`). */
export async function existingBranches(root: string): Promise<Set<string>> {
  const refs = await git(root, [
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads',
    'refs/remotes',
  ])
  const names = new Set<string>()
  for (const ref of refs.stdout.split('\n')) {
    if (ref.startsWith('refs/heads/')) names.add(ref.slice('refs/heads/'.length))
    else if (ref.startsWith('refs/remotes/')) {
      names.add(ref.slice('refs/remotes/'.length).split('/').slice(1).join('/'))
    }
  }
  return names
}

class InitializationError extends Error {}

type Run = (cwd: string, args: string[], options?: { timeoutMs?: number }) => Promise<GitResult>
type Warn = (warning: string) => Promise<void>
type Log = (line: string) => Promise<void>

/**
 * The folders of a project workspace's checkouts: the repositories' names, kept apart from one
 * another and from the workspace's own `.context`.
 */
export function checkoutFolders(names: readonly string[]): string[] {
  const used = new Set(['.context'])
  return names.map((name) => {
    // Listed with commas in places, and the start of paths.
    const base = name.replace(/[,/\\]+/g, '-').replace(/^\.+/, '') || 'repository'
    let folder = base
    for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${base}-${n}`
    used.add(folder.toLowerCase())
    return folder
  })
}

/** Step 7: each checkout's worktree, its config and copied files, and `.context/`. */
async function initializeWorkspace(
  db: Database,
  paths: WorkspacePaths,
  workspace: WorkspaceRow,
  start?: StartFrom,
): Promise<WorkspaceRow> {
  const logDir = join(paths.logsDir, 'workspaces', workspace.id)
  const logPath = join(logDir, 'initialization.log')
  const warnings: string[] = []
  const log = (line: string) => appendFile(logPath, `${new Date().toISOString()} ${line}\n`)
  const run: Run = async (cwd, args, options) => {
    await log(`$ git -C ${cwd} ${args.join(' ')}`)
    const result: GitResult = await git(cwd, args, options)
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n')
    await log(output ? `${output}\n(exit ${result.code})` : `(exit ${result.code})`)
    return result
  }
  const update = (values: Parameters<typeof db.write<'updateWorkspace'>>[1]) =>
    db.write('updateWorkspace', values)

  try {
    await mkdir(logDir, { recursive: true })
    await update({ id: workspace.id, initLogPath: logPath })
    const checkouts = checkoutsOf(db, workspace)
    let tracked = 0
    for (const checkout of checkouts) {
      await log(`Creating workspace “${workspace.name}” for ${checkout.repo.rootPath}`)
      const warn: Warn = async (warning) => {
        const said = about(checkout, warning)
        warnings.push(said)
        await log(`warning: ${said}`)
      }
      await initializeCheckout(checkout, { run, warn, log, start }).catch((error) => {
        if (!(error instanceof InitializationError)) throw error
        throw new InitializationError(about(checkout, error.message))
      })
      const files = await git(checkout.path, ['ls-files', '-z'])
      tracked += files.stdout.split('\0').filter(Boolean).length
    }

    // 6. `.context/` for agents, ignored by git through its own .gitignore.
    await mkdir(join(workspace.directoryPath, '.context'), { recursive: true })
    await writeFile(join(workspace.directoryPath, '.context', '.gitignore'), '*\n')

    // 7. Record it; the setup script runs next.
    await update({ id: workspace.id, state: 'setting_up', warnings, trackedFileCount: tracked })
    await log('Initialized')
    return db.reads.getWorkspace(workspace.id) ?? workspace
  } catch (error) {
    const message =
      error instanceof InitializationError ? error.message : `Unexpected error: ${String(error)}`
    await log(`failed: ${message}`).catch(() => {})
    const failed = await update({ id: workspace.id, state: 'failed', error: message, warnings })
    return failed ?? workspace
  }
}

/** Steps 1–5 for one repository. */
async function initializeCheckout(
  checkout: Checkout,
  { run, warn, log, start }: { run: Run; warn: Warn; log: Log; start?: StartFrom },
): Promise<void> {
  const { path, branch } = checkout
  const root = checkout.repo.rootPath
  const target = checkout.targetBranch

  // 1. A repository without commits gets an empty first commit to branch from.
  if (!(await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) {
    const commit = await run(root, ['commit', '--allow-empty', '-m', 'Initial commit'])
    if (!commit.ok)
      throw new InitializationError(`Couldn’t create the first commit: ${commit.stderr}`)
  }

  // 2–3. The worktree: on a new branch off the target, fetched (falling back to what is
  // already here when offline), or where it was created from.
  const add = start
    ? await addStartedWorktree(root, checkout, start, run, warn, () =>
        resolveBase(root, target, run, warn),
      )
    : await run(root, [
        'worktree',
        'add',
        '--no-track',
        '-b',
        branch,
        path,
        await resolveBase(root, target, run, warn),
      ])
  if (!add.ok) {
    const created = (await git(path, ['rev-parse', '--is-inside-work-tree'])).ok
    if (created && existsSync(path)) {
      await warn(`A post-checkout hook failed: ${add.stderr}`)
    } else if (add.stderr.includes('cannot lock ref')) {
      throw new InitializationError(
        `Couldn’t create the branch “${branch}”: it clashes with an existing branch ` +
          'name. Change the branch prefix in settings and try again.',
      )
    } else {
      throw new InitializationError(`Couldn’t create the worktree: ${add.stderr}`)
    }
  }

  // 4. `git push` sets the upstream itself, for this worktree only.
  const worktreeConfig = await run(root, ['config', 'extensions.worktreeConfig', 'true'])
  const autoSetup = worktreeConfig.ok
    ? await run(path, ['config', '--worktree', 'push.autoSetupRemote', 'true'])
    : worktreeConfig
  if (!autoSetup.ok) await warn(`Couldn’t set push.autoSetupRemote: ${autoSetup.stderr}`)

  // 5. Gitignored files such as `.env`.
  try {
    const { source, copied } = await copyIgnoredFiles(root, path, checkout.repo.fileIncludeGlobs)
    await log(
      `Copied ${copied.length} file(s) using ${source}${copied.length ? `: ${copied.join(', ')}` : ''}`,
    )
  } catch (error) {
    await warn(`Couldn’t copy files into the workspace: ${(error as Error).message}`)
  }
}

/** Step 3 for a workspace created from something: fetch it, then branch or reuse a branch. */
async function addStartedWorktree(
  root: string,
  { path, branch }: Checkout,
  start: StartFrom,
  run: Run,
  warn: Warn,
  base: () => Promise<string>,
): Promise<GitResult> {
  const remote = await findRemote(root)
  if (start.fetch?.length && remote) {
    const fetched = await run(root, ['fetch', '--no-tags', remote.remote, ...start.fetch], {
      timeoutMs: FETCH_TIMEOUT_MS,
    })
    if (!fetched.ok) await warn(OFFLINE_WARNING)
  }
  const exists = async (ref: string) =>
    (await run(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok
  let add: GitResult
  if (start.reuse && (await exists(`refs/heads/${branch}`))) {
    add = await run(root, ['worktree', 'add', path, branch])
    if (!add.ok && /already (checked out|used by worktree)/.test(add.stderr)) {
      throw new InitializationError(
        `The branch “${branch}” is already checked out in another worktree.`,
      )
    }
  } else {
    const revision = start.revision ?? (await base())
    if (!(await exists(revision))) {
      throw new InitializationError(`Couldn’t find ${revision} to start from.`)
    }
    add = await run(root, ['worktree', 'add', '--no-track', '-b', branch, path, revision])
    if (start.upstream && existsSync(path)) {
      const tracked = await run(path, ['branch', `--set-upstream-to=${start.upstream}`, branch])
      if (!tracked.ok) await warn(`Couldn’t make ${branch} track ${start.upstream}.`)
    }
  }
  for (const ref of start.cleanup ?? []) await run(root, ['update-ref', '-d', ref])
  return add
}

/** The revision to branch from: the freshly fetched remote branch, else the best local copy. */
async function resolveBase(root: string, target: string, run: Run, warn: Warn): Promise<string> {
  const exists = async (ref: string) =>
    (await run(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok
  const local = `refs/heads/${target}`
  const remote = await findRemote(root)
  if (!remote) {
    if (await exists(local)) return local
    throw new InitializationError(`The branch “${target}” doesn’t exist.`)
  }

  const tracking = `refs/remotes/${remote.remote}/${target}`
  const fetch = await run(
    root,
    ['fetch', '--no-tags', remote.remote, `+refs/heads/${target}:${tracking}`],
    { timeoutMs: FETCH_TIMEOUT_MS },
  )
  if (fetch.ok) return tracking
  for (const fallback of [tracking, local]) {
    if (await exists(fallback)) {
      await warn(OFFLINE_WARNING)
      return fallback
    }
  }
  throw new InitializationError(
    `Couldn’t fetch “${target}” from ${remote.remote}, and there is no local copy: ${fetch.stderr}`,
  )
}
