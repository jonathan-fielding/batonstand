import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Answers "what is the token now?" for processes that are already running. A process only has
 * the environment it started with, and renewing the app's token ends the one before it.
 *
 * It listens on a Unix socket in a folder only this user can open, so the token is never written
 * to disk. Next to the socket are two files for shells to source.
 */
export interface TokenServer {
  /** What processes need to find the server; undefined until it's listening. */
  paths(): TokenPaths | undefined
  /** Resolves once listening, or once it's clear it can't. */
  ready: Promise<void>
  /** Puts the folder back if the system's cleaning of temporary files took it. */
  restore(): void
  close(): void
}

export interface TokenPaths {
  socket: string
  /** Sourced by a shell to bring `GH_TOKEN` up to date. */
  refresh: string
  /** For `CLAUDE_ENV_FILE`: Claude Code sources it before each command. */
  claudeEnv: string
}

/** Prints the current token, or fails, for a shell that has `BATONSTAND_GITHUB_SOCKET`. */
export const FETCH_TOKEN =
  '/usr/bin/curl -fs --max-time 10 --unix-socket "$BATONSTAND_GITHUB_SOCKET" http://localhost/token 2>/dev/null'

// A `GH_TOKEN` that isn't the one handed out is the user's own, and is left alone.
const REFRESH = `# Batonstand: brings GH_TOKEN up to date.
if [ -n "\${BATONSTAND_GITHUB_SOCKET-}" ] && [ -n "\${GH_TOKEN-}" ] && [ "\${GH_TOKEN-}" = "\${BATONSTAND_GITHUB_TOKEN-}" ]; then
  if __baton_token=$(${FETCH_TOKEN}) && [ -n "$__baton_token" ]; then
    GH_TOKEN=$__baton_token
    BATONSTAND_GITHUB_TOKEN=$__baton_token
  fi
  unset __baton_token
fi
`

const CLAUDE_ENV = `# Batonstand: runs before each of Claude Code's commands.
if [ -n "\${BATONSTAND_USER_CLAUDE_ENV_FILE-}" ] && [ -f "\${BATONSTAND_USER_CLAUDE_ENV_FILE-}" ]; then
  . "$BATONSTAND_USER_CLAUDE_ENV_FILE"
fi
if [ -f "\${BATONSTAND_GITHUB_REFRESH-}" ]; then . "$BATONSTAND_GITHUB_REFRESH"; fi
`

export function createTokenServer(
  token: () => Promise<string | undefined>,
  /** Where the folder is made. A socket's path has to be short, so not the app's data folder. */
  parent: string = tmpdir(),
): TokenServer {
  let http: Server | undefined
  let folder: string | undefined
  let listening: TokenPaths | undefined
  let closed = false

  function listen(): Promise<void> {
    return new Promise((resolve) => {
      const failed = (error: unknown) => {
        console.error('[github] processes can’t ask for a new token:', error)
        resolve()
      }
      try {
        if (folder) mkdirSync(folder, { recursive: true, mode: 0o700 })
        else folder = mkdtempSync(join(parent, 'baton-gh-'))
        const paths: TokenPaths = {
          socket: join(folder, 'token.sock'),
          refresh: join(folder, 'refresh.sh'),
          claudeEnv: join(folder, 'claude-env.sh'),
        }
        writeFileSync(paths.refresh, REFRESH)
        writeFileSync(paths.claudeEnv, CLAUDE_ENV)
        rmSync(paths.socket, { force: true })
        const next = createServer((request, response) => {
          if (request.url !== '/token') {
            response.writeHead(404).end()
            return
          }
          token().then(
            (value) => response.writeHead(value ? 200 : 404).end(value),
            () => response.writeHead(503).end(),
          )
        })
        http = next
        next.once('error', failed)
        next.listen(paths.socket, () => {
          chmodSync(paths.socket, 0o600)
          if (!closed) listening = paths
          resolve()
        })
        next.unref()
      } catch (error) {
        failed(error)
      }
    })
  }

  const self: TokenServer = {
    ready: listen(),
    paths: () => listening,
    restore() {
      if (closed || !listening || existsSync(listening.socket)) return
      http?.close()
      self.ready = listen()
    },
    close() {
      closed = true
      listening = undefined
      http?.close()
      http?.closeAllConnections()
      if (folder) rmSync(folder, { recursive: true, force: true })
    },
  }
  return self
}
