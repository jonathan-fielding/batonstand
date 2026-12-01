import { constants } from 'node:fs'
import { copyFile, lstat, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { git } from '../git/git.ts'

/** What to copy when the repository says nothing. */
export const DEFAULT_COPY_PATTERNS = ['.env*']

export interface CopyResult {
  /** Where the patterns came from. */
  source: '.worktreeinclude' | 'repository settings' | 'default'
  /** Copied paths, relative to the repository root. */
  copied: string[]
}

/**
 * Copies gitignored files from the repository's root checkout into a new worktree.
 * The patterns, in gitignore syntax, come from `.worktreeinclude`, else the
 * repository's "Files to copy" globs, else `.env*`. Only untracked files that git also ignores
 * are copied; tracked files are already in the worktree. Existing files are never overwritten.
 */
export async function copyIgnoredFiles(
  root: string,
  worktree: string,
  repoGlobs: string[] | null,
): Promise<CopyResult> {
  const hasIncludeFile = await lstat(join(root, '.worktreeinclude')).then(
    (stats) => stats.isFile(),
    () => false,
  )
  const source: CopyResult['source'] = hasIncludeFile
    ? '.worktreeinclude'
    : repoGlobs?.length
      ? 'repository settings'
      : 'default'
  const patternArgs = hasIncludeFile
    ? ['--exclude-from=.worktreeinclude']
    : (repoGlobs?.length ? repoGlobs : DEFAULT_COPY_PATTERNS).map((p) => `--exclude=${p}`)

  // Untracked files matching the patterns…
  const matching = await git(root, ['ls-files', '-z', '--others', '--ignored', ...patternArgs])
  if (!matching.ok) throw new Error(`git ls-files failed: ${matching.stderr}`)
  const candidates = matching.stdout.split('\0').filter(Boolean)
  if (candidates.length === 0) return { source, copied: [] }

  // …that the repository's own ignore rules also ignore.
  const ignored = await git(root, ['check-ignore', '-z', '--stdin'], {
    input: `${candidates.join('\0')}\0`,
  })
  if (!ignored.ok && ignored.code !== 1)
    throw new Error(`git check-ignore failed: ${ignored.stderr}`)
  const paths = ignored.stdout.split('\0').filter(Boolean)

  const copied: string[] = []
  for (const path of paths) {
    const stats = await lstat(join(root, path)).catch(() => undefined)
    if (!stats?.isFile()) continue
    await mkdir(dirname(join(worktree, path)), { recursive: true })
    try {
      await copyFile(join(root, path), join(worktree, path), constants.COPYFILE_EXCL)
      copied.push(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  return { source, copied }
}
