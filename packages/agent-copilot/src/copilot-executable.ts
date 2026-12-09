import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** Where `gh copilot` keeps the copy it downloads, and where installers put `copilot`. */
export const COMMON_COPILOT_LOCATIONS = [
  '.local/share/gh/copilot/copilot',
  '.local/bin/copilot',
  '/opt/homebrew/bin/copilot',
  '/usr/local/bin/copilot',
]

const isExecutableFile = (path: string) => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The user's GitHub Copilot CLI: `copilot` on the PATH of the login shell, else where `gh copilot`
 * downloads it or an installer puts it. `gh copilot` itself isn't run: it's only a launcher,
 * and anything it prints would get into the protocol stream. Undefined when it isn't installed.
 */
export function findInstalledCopilot(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string | undefined {
  const pathDirs = (env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [
    ...pathDirs.map((dir) => join(dir, 'copilot')),
    ...COMMON_COPILOT_LOCATIONS.map((location) =>
      location.startsWith('/') ? location : join(home, location),
    ),
  ]
  return candidates.find(isExecutableFile)
}

export const COPILOT_NOT_INSTALLED =
  'GitHub Copilot CLI isn’t installed. Run `gh copilot` once in a terminal to download it ' +
  '(or install it from https://github.com/features/copilot/cli), sign in with `copilot login`, ' +
  'then try again.'

export const COPILOT_SIGN_IN =
  'GitHub Copilot isn’t signed in. Run `copilot login` in a terminal (or `gh copilot -- login`), ' +
  'then try again. A Copilot subscription is needed.'
