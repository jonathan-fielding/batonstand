import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

/** Runs git for test fixtures, ignoring the user's git config. */
export function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
}

/** A temporary folder (symlinks resolved) for git fixtures; `cleanup()` removes it. */
export function fixtureDir() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-git-')))
  return {
    root,
    path: (...parts: string[]) => join(root, ...parts),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

/** `git init` with one commit on `branch`. */
export function initRepo(path: string, branch = 'main'): string {
  mkdirSync(path, { recursive: true })
  runGit(path, 'init', '--quiet', '--initial-branch', branch)
  writeFileSync(join(path, 'README.md'), '# fixture\n')
  runGit(path, 'add', '.')
  runGit(path, 'commit', '--quiet', '-m', 'Initial commit')
  return path
}
