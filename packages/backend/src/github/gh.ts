import { execFile } from 'node:child_process'
import { loginShellEnv } from '../workspaces/shell-env.ts'

/**
 * The user's own GitHub CLI token (`gh auth token`), found on the login shell's PATH.
 * Undefined when gh isn't installed or isn't signed in.
 */
export async function ghAuthToken(): Promise<string | undefined> {
  const env = await loginShellEnv()
  return new Promise((resolve) => {
    execFile(
      'gh',
      ['auth', 'token', '--hostname', 'github.com'],
      { env, timeout: 10_000 },
      (error, stdout) => resolve(error ? undefined : stdout.trim() || undefined),
    )
  })
}
