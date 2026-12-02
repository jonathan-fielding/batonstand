import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Where Claude Code's installers put `claude`, checked after the PATH. */
export const COMMON_CLAUDE_LOCATIONS = [
  '.local/bin/claude',
  '.claude/local/claude',
  '/opt/homebrew/bin/claude',
  '/usr/local/bin/claude',
]

export const isExecutableFile = (path: string) => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The user's installed Claude Code (decided 2026-11-28: the app doesn't ship its own copy).
 * Looks on the PATH of the login shell's environment first, then in the usual install
 * locations. Undefined when Claude Code isn't installed.
 */
export function findInstalledClaude(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string | undefined {
  const pathDirs = (env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...pathDirs.map((dir) => join(dir, 'claude')),
    ...COMMON_CLAUDE_LOCATIONS.map((location) =>
      location.startsWith('/') ? location : join(home, location),
    ),
  ]
  return candidates.find(isExecutableFile)
}

export const CLAUDE_NOT_INSTALLED =
  'Claude Code isn’t installed. Install it from https://claude.com/claude-code, sign in with ' +
  '`claude` in a terminal, then try again.'
