import { realpath, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { ProtocolError } from '@batonstand/protocol'
import { git } from './git.ts'

export interface RepositoryInfo {
  /** The repository's top-level folder, with symlinks resolved. */
  rootPath: string
  /** The folder name, used as the repository's display name. */
  name: string
  /** `origin`'s URL, else the first remote's; null without remotes. */
  remoteUrl: string | null
  defaultBranch: string
}

/**
 * Checks that `path` is inside a git working tree and works out what the app stores about it.
 * Throws a `ProtocolError` with a message for the user when it isn't usable.
 */
export async function inspectRepository(path: string): Promise<RepositoryInfo> {
  if (!isAbsolute(path))
    throw new ProtocolError('invalid_input', 'The folder path must be absolute.')
  const folder = await stat(path).catch(() => undefined)
  if (!folder?.isDirectory()) {
    throw new ProtocolError('not_found', `The folder “${path}” doesn’t exist.`)
  }

  const inside = await git(path, ['rev-parse', '--is-inside-work-tree', '--is-bare-repository'])
  // Without the Command Line Tools, macOS's /usr/bin/git stub fails with an xcrun error.
  if (inside.code === -1 || inside.stderr.includes('xcrun: error')) {
    const detail = inside.reason ?? inside.stderr.split('\n')[0]
    throw new ProtocolError(
      'git_unavailable',
      `Git couldn’t be run${detail ? ` (${detail})` : ''}. If it isn’t installed, install the Xcode Command Line Tools with \`xcode-select --install\`.`,
    )
  }
  const [isWorkTree, isBare] = inside.stdout.split('\n')
  if (isBare === 'true') {
    throw new ProtocolError(
      'not_a_git_repository',
      `“${basename(path)}” is a bare git repository. Choose a folder with a checked-out copy.`,
    )
  }
  if (!inside.ok || isWorkTree !== 'true') {
    throw new ProtocolError(
      'no_git_repository',
      `“${basename(path)}” isn’t a git repository. Choose a folder that contains one, or run ` +
        '`git init` in it first.',
    )
  }

  const topLevel = await git(path, ['rev-parse', '--show-toplevel'])
  const rootPath = await realpath(topLevel.stdout)
  const remoteUrl = await findRemote(rootPath)
  return {
    rootPath,
    name: basename(rootPath),
    remoteUrl: remoteUrl?.url ?? null,
    defaultBranch: await findDefaultBranch(rootPath, remoteUrl?.remote),
  }
}

/**
 * Makes the plain folder `path` into a git repository, with the files in it (less anything a
 * `.gitignore` there leaves out) as the first commit: workspaces branch from a commit, so a
 * repository without one can't have any. Does nothing to a folder that's already in a working
 * tree. If the commit fails (no git identity set up, say), the new `.git` folder is removed again,
 * so the folder is left as it was.
 */
export async function initRepository(path: string): Promise<void> {
  if (!isAbsolute(path))
    throw new ProtocolError('invalid_input', 'The folder path must be absolute.')
  const folder = await stat(path).catch(() => undefined)
  if (!folder?.isDirectory()) {
    throw new ProtocolError('not_found', `The folder “${path}” doesn’t exist.`)
  }
  const real = await realpath(path)
  if (real === dirname(real) || real === (await realpath(homedir()))) {
    throw new ProtocolError(
      'invalid_input',
      'Batonstand won’t make your home folder or the disk’s top folder into a git repository. Choose a project folder.',
    )
  }
  const inside = await git(real, ['rev-parse', '--is-inside-work-tree'])
  if (inside.ok && inside.stdout === 'true') return

  const init = await git(real, ['init', '--quiet'])
  if (!init.ok) throw new ProtocolError('internal', `git init failed: ${init.stderr}`)
  const add = await git(real, ['add', '--all'], { timeoutMs: 120_000 })
  const commit = add.ok
    ? await git(real, ['commit', '--quiet', '--no-verify', '--allow-empty', '-m', 'Initial commit'])
    : add
  if (!commit.ok) {
    await rm(join(real, '.git'), { recursive: true, force: true })
    throw new ProtocolError(
      'internal',
      `Couldn’t make the first commit, so the folder was left as it was. Git said: ${commit.stderr}`,
    )
  }
}

/** The remote the app uses: `origin`, else the first one. */
export async function findRemote(
  root: string,
): Promise<{ remote: string; url: string } | undefined> {
  const remotes = (await git(root, ['remote'])).stdout.split('\n').filter(Boolean)
  const remote = remotes.includes('origin') ? 'origin' : remotes[0]
  if (!remote) return undefined
  // As configured: `get-url` would apply `url.<base>.insteadOf` rewrites, and the configured
  // URL is the one that says which GitHub repository it is.
  const url = await git(root, ['config', '--get', `remote.${remote}.url`])
  return url.ok && url.stdout ? { remote, url: url.stdout } : undefined
}

/**
 * The remote's default branch as last fetched (`<remote>/HEAD`), else `main` or `master` if the
 * remote has one, else the branch checked out now (even before its first commit), else `main`.
 * Works offline: it only reads refs.
 */
async function findDefaultBranch(root: string, remote: string | undefined): Promise<string> {
  if (remote) {
    const head = await git(root, ['symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`])
    if (head.ok && head.stdout.startsWith(`${remote}/`)) return head.stdout.slice(remote.length + 1)
    for (const branch of ['main', 'master']) {
      const ref = await git(root, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/remotes/${remote}/${branch}`,
      ])
      if (ref.ok) return branch
    }
  }
  const current = await git(root, ['symbolic-ref', '--short', 'HEAD'])
  return current.ok && current.stdout ? current.stdout : 'main'
}

/** `owner/name` for a GitHub remote URL (https or ssh), else undefined. */
export function githubRepo(url: string | null | undefined): string | undefined {
  if (!url) return undefined
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    )
  return match ? `${match[1]}/${match[2]}` : undefined
}

/**
 * Branches a workspace can start from: the app's remote's branches (as last fetched, without the
 * remote prefix), then local-only ones. No network: it reads refs.
 */
export async function listBranches(root: string): Promise<string[]> {
  const remote = (await findRemote(root))?.remote
  const refs = async (pattern: string) =>
    (await git(root, ['for-each-ref', '--format=%(refname:short)', pattern])).stdout
      .split('\n')
      .filter(Boolean)
  const remoteBranches = remote
    ? (await refs(`refs/remotes/${remote}`))
        .map((ref) => ref.slice(remote.length + 1))
        .filter((name) => name && name !== 'HEAD')
    : []
  const local = await refs('refs/heads')
  return [...new Set([...remoteBranches, ...local])]
}
