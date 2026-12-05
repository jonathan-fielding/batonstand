import type { Env } from '../workspaces/shell-env.ts'
import type { GitHubAuth } from './auth.ts'
import {
  createTokenServer,
  FETCH_TOKEN,
  type TokenPaths,
  type TokenServer,
} from './token-server.ts'

/**
 * The signed-in GitHub account, for the processes a workspace runs: agents, terminals, setup
 * scripts and actions.
 *
 * - `gh` reads `GH_TOKEN`.
 * - git gets a credential helper for https://github.com through `GIT_CONFIG_*` variables, so
 *   nothing is written to any config file. It replaces the user's own helpers for github.com
 *   only (the Keychain's, usually), and stores nothing.
 * - The bundled `gh` goes at the end of `PATH`, so a `gh` the user installed comes first.
 *
 * The token changes while processes run, so they ask for the current one (see token-server.ts):
 * git's helper each time, Claude Code before each command, and a terminal's zsh before each
 * command line. Setting `GH_TOKEN` to something else in a shell stops that, and git follows it.
 */

/** Asked for when handing the token to a process, which may keep it for hours. */
export const PROCESS_TOKEN_VALID_FOR_MS = 2 * 3600_000

const HELPER =
  '!f() { [ "$1" = get ] && [ -n "$GH_TOKEN" ] || return 0; t=$GH_TOKEN; ' +
  'if [ -n "$BATONSTAND_GITHUB_SOCKET" ] && [ "$t" = "$BATONSTAND_GITHUB_TOKEN" ]; then ' +
  `n=$(${FETCH_TOKEN}) && [ -n "$n" ] && t=$n; fi; ` +
  'printf "username=x-access-token\\npassword=%s\\n" "$t"; }; f'

/** The variables to add to `base` for a token and the bundled tools' folder. */
export function githubVariables(
  base: Env,
  token: string | undefined,
  toolsDir?: string,
  server?: TokenPaths,
): Env {
  const added: Env = {}
  if (toolsDir) added.PATH = base.PATH ? `${base.PATH}:${toolsDir}` : toolsDir
  if (!token) return added
  added.GH_TOKEN = token
  if (server) {
    added.BATONSTAND_GITHUB_TOKEN = token
    added.BATONSTAND_GITHUB_SOCKET = server.socket
    added.BATONSTAND_GITHUB_REFRESH = server.refresh
    // The user's own env file still runs. One set by an app this one was started from doesn't.
    const theirs = base.BATONSTAND_GITHUB_REFRESH
      ? base.BATONSTAND_USER_CLAUDE_ENV_FILE
      : base.CLAUDE_ENV_FILE
    if (theirs) added.BATONSTAND_USER_CLAUDE_ENV_FILE = theirs
    added.CLAUDE_ENV_FILE = server.claudeEnv
  }
  // After any GIT_CONFIG_* the user set themselves.
  const first = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10) || 0
  const entries: [string, string][] = [
    // An empty helper clears the ones configured before it, for github.com.
    ['credential.https://github.com.helper', ''],
    ['credential.https://github.com.helper', HELPER],
  ]
  entries.forEach(([key, value], i) => {
    added[`GIT_CONFIG_KEY_${first + i}`] = key
    added[`GIT_CONFIG_VALUE_${first + i}`] = value
  })
  added.GIT_CONFIG_COUNT = String(first + entries.length)
  return added
}

export interface GitHubProcessEnv {
  /** Starts following sign-in; until then processes get the tools folder only. */
  attach(auth: GitHubAuth): void
  /** `base` with the GitHub variables, fetching a fresh token first. */
  forProcess(base: Env): Promise<Env>
  /** The same with the token last fetched, for callers that can't wait (a terminal's shell). */
  forProcessNow(base: Env): Env
  close(): void
}

export function createGitHubProcessEnv({
  toolsDir,
  refreshEveryMs = 10 * 60_000,
}: {
  /** Where the bundled `gh` is, if it is. */
  toolsDir?: string
  refreshEveryMs?: number
} = {}): GitHubProcessEnv {
  let auth: GitHubAuth | undefined
  let token: string | undefined
  let unwatch: (() => void) | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let server: TokenServer | undefined

  const variables = (base: Env, value: string | undefined): Env => ({
    ...base,
    ...githubVariables(base, value, toolsDir, server?.paths()),
  })

  async function refresh(): Promise<string | undefined> {
    if (!auth) return undefined
    try {
      token = await auth.token(PROCESS_TOKEN_VALID_FOR_MS)
    } catch {
      // Keychain or network trouble: keep the last one; the status page shows the problem.
    }
    return token
  }

  return {
    attach(next) {
      auth = next
      // Asked as a command runs, so the token only has to last as long as any other call's.
      server = createTokenServer(() => next.token())
      void refresh()
      unwatch = next.watch((status) => {
        if (status.state === 'signed_out') token = undefined
        else void refresh()
      })
      timer = setInterval(() => {
        server?.restore()
        void refresh()
      }, refreshEveryMs)
      timer.unref()
    },
    async forProcess(base) {
      await server?.ready
      return variables(base, await refresh())
    },
    forProcessNow(base) {
      return variables(base, token)
    },
    close() {
      unwatch?.()
      if (timer) clearInterval(timer)
      server?.close()
    },
  }
}
