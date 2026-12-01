import { execFile } from 'node:child_process'

export interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
  /** Exit code; -1 if git couldn't be started. */
  code: number
}

/**
 * Runs `git -C <cwd> <args>` without a shell. Never throws: check `ok`. Prompts are turned off,
 * so a command that would ask for credentials fails instead of hanging.
 */
export function git(
  cwd: string,
  args: string[],
  {
    timeoutMs = 30_000,
    input,
    env,
    raw = false,
  }: {
    timeoutMs?: number
    input?: string
    /** Added to the environment, such as `GIT_INDEX_FILE`. */
    env?: Record<string, string>
    /** Keeps stdout as printed, for `-z` output whose first or last path may hold spaces. */
    raw?: boolean
  } = {},
): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      ['-C', cwd, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env },
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
        resolve({
          ok: !error,
          stdout: raw ? stdout : stdout.trim(),
          stderr: stderr.trim(),
          code,
        })
      },
    )
    // git may exit before reading its input (EPIPE); the exit code says what happened.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
}
