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
