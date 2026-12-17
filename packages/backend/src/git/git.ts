import { type ExecFileException, execFile } from 'node:child_process'

/** Git waits for this before it starts: the backend sets it to when PATH has been widened. */
let toolsReady: Promise<unknown> = Promise.resolve()

/** Has git wait for `ready` before running, so it can be found wherever the user keeps it. */
export function waitForTools(ready: Promise<unknown>) {
  toolsReady = ready.catch(() => {})
}

export interface GitResult {
  ok: boolean
  stdout: string
  stderr: string
  /** Exit code; -1 if git couldn't be started. */
  code: number
  /** When git couldn't be started or was stopped: why, in the system's words. */
  reason?: string
}

/**
 * Runs `git -C <cwd> <args>` without a shell. Never throws: check `ok`. Prompts are turned off,
 * so a command that would ask for credentials fails instead of hanging.
 *
 * Optional locks are off too: commands that only read, such as `git status`, otherwise take
 * `index.lock` to save what they learned into the index. Run as often as the app runs them, in
 * a checkout someone is also working in, that makes their `git add` or `git commit` fail with
 * “index.lock: File exists”; and each index it writes is a change the diff watcher reports,
 * which runs them again. Commands that change the index still lock it.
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
  return toolsReady.then(() => run(cwd, args, { timeoutMs, input, env, raw }))
}

function run(
  cwd: string,
  args: string[],
  {
    timeoutMs,
    input,
    env,
    raw,
  }: { timeoutMs: number; input?: string; env?: Record<string, string>; raw: boolean },
): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      'git',
      ['-C', cwd, ...args],
      {
        timeout: timeoutMs,
        maxBuffer: 256 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
          ...env,
        },
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0
        resolve({
          ok: !error,
          stdout: raw ? stdout : stdout.trim(),
          stderr: stderr.trim(),
          code,
          ...(code === -1 && error && { reason: whyNotStarted(error) }),
        })
      },
    )
    // git may exit before reading its input (EPIPE); the exit code says what happened.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })
}

/** Why a git that couldn't be started or was stopped didn't run, briefly. */
function whyNotStarted(error: ExecFileException) {
  if (error.killed) return `it was stopped (${error.signal ?? 'timed out'})`
  return `${String(error.code ?? 'error')}: ${error.message.split('\n')[0] ?? ''}`.trim()
}
