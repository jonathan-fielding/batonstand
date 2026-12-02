import { execFile } from 'node:child_process'

export type Env = Record<string, string>

const START = '__BATONSTAND_ENV_START__'
const END = '__BATONSTAND_ENV_END__'

/** Parses `env -0` output between the markers, ignoring anything the shell's rc files print. */
export function parseEnvOutput(output: string): Env | undefined {
  const start = output.indexOf(START)
  const end = output.indexOf(END, start)
  if (start === -1 || end === -1) return undefined
  const env: Env = {}
  for (const entry of output.slice(start + START.length, end).split('\0')) {
    const equals = entry.indexOf('=')
    if (equals > 0) env[entry.slice(0, equals).replace(/^\n/, '')] = entry.slice(equals + 1)
  }
  return env
}

let cached: Promise<Env> | undefined

/**
 * The environment of the user's login shell: apps started from the Finder get a
 * bare PATH, so tools from Homebrew, nvm and the like would be missing. Captured once by
 * running zsh as a login, interactive shell; falls back to this process's environment.
 */
export function loginShellEnv(): Promise<Env> {
  cached ??= new Promise((resolve) => {
    const fallback = () => resolve({ ...(process.env as Env) })
    const child = execFile(
      '/bin/zsh',
      ['-l', '-i', '-c', `printf '${START}'; env -0; printf '${END}'`],
      { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, env: process.env },
      (error, stdout) => {
        const env = error ? undefined : parseEnvOutput(stdout)
        if (env?.PATH) resolve(env)
        else {
          console.error('[workspaces] couldn’t read the login shell’s environment:', error)
          fallback()
        }
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end()
  })
  return cached
}

/** Where tools such as Homebrew's install them, in case a shell's setup doesn't name them. */
const USUAL_TOOL_FOLDERS = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin']

/**
 * The folders to look for programs in: the login shell's, then this process's own, then the
 * usual ones, each once.
 */
export function searchPath(login: string | undefined, current: string | undefined): string {
  const folders = [login, current].flatMap((path) => path?.split(':') ?? []).filter(Boolean)
  return [...new Set([...folders, ...USUAL_TOOL_FOLDERS])].join(':')
}

/**
 * An app opened from the Finder or the Dock gets a bare PATH, which lacks Homebrew's git and
 * the like. Once the login shell's environment is known, this process looks there too.
 */
export function adoptLoginPath(): Promise<void> {
  return loginShellEnv().then((env) => {
    process.env.PATH = searchPath(env.PATH, process.env.PATH)
  })
}
