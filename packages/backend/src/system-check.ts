import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { RepoHealth } from '@batonstand/protocol'
import { git } from './git/git.ts'
import { findRemote } from './git/repository.ts'

/** Whether the login keychain has Claude Code's login (its attributes only: nothing is read). */
function keychainHasLogin(): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)
  return new Promise((resolve) =>
    execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials'], (error) =>
      resolve(!error),
    ),
  )
}

/** Whether Claude Code has something to sign in with: an API key, or its own login. */
export async function claudeSignedIn({
  env,
  home,
  hasSettingsKey,
  keychain = keychainHasLogin,
}: {
  env: Record<string, string | undefined>
  home: string
  hasSettingsKey: boolean
  keychain?: () => Promise<boolean>
}): Promise<boolean> {
  if (hasSettingsKey || env.ANTHROPIC_API_KEY) return true
  try {
    const config = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')) as {
      oauthAccount?: unknown
    }
    if (config.oauthAccount) return true
  } catch {
    // No file, or not JSON: look elsewhere.
  }
  if (existsSync(join(home, '.claude', '.credentials.json'))) return true
  return keychain()
}

const CODE_FOLDERS = ['Projects', 'Developer', 'dev', 'code', 'Code', 'src', 'repos', 'Sites']

/** Folders one level under the usual places for code that hold a git repository, newest first. */
export function suggestFolders(
  home: string,
  added: readonly string[],
  limit = 8,
): { path: string; name: string }[] {
  const found: { path: string; name: string; at: number }[] = []
  for (const folder of CODE_FOLDERS) {
    let names: string[]
    try {
      names = readdirSync(join(home, folder))
    } catch {
      continue
    }
    for (const name of names) {
      const path = join(home, folder, name)
      try {
        const marker = statSync(join(path, '.git'))
        if (!added.includes(path)) found.push({ path, name, at: marker.mtimeMs })
      } catch {
        // Not a repository.
      }
    }
  }
  return found
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
    .map(({ path, name }) => ({ path, name }))
}

/** The command that installs a project's dependencies, from the files it has; null if none. */
export function setupSuggestion(root: string): string | null {
  const has = (name: string) => existsSync(join(root, name))
  if (has('pnpm-lock.yaml')) return 'pnpm install'
  if (has('yarn.lock')) return 'yarn install'
  if (has('bun.lock') || has('bun.lockb')) return 'bun install'
  if (has('package-lock.json') || has('package.json')) return 'npm install'
  if (has('poetry.lock')) return 'poetry install'
  if (has('requirements.txt')) return 'pip install -r requirements.txt'
  if (has('Gemfile')) return 'bundle install'
  return null
}

export async function repoHealth(root: string, setupScript: string | null): Promise<RepoHealth> {
  const [head, status, remote] = await Promise.all([
    git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    git(root, ['status', '--porcelain']),
    findRemote(root),
  ])
  return {
    hasCommits: head.ok,
    hasRemote: remote !== undefined,
    hasUncommittedChanges: status.ok && status.stdout.trim().length > 0,
    setupSuggestion: setupScript?.trim() ? null : setupSuggestion(root),
  }
}
