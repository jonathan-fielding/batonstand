import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PullRequestCheck } from '@batonstand/protocol'
import type { GitHubClient } from './client.ts'

/**
 * Failed checks for Fix CI: each GitHub Actions job's log is fetched, trimmed
 * to its end, and saved in the workspace's `.context/ci/` for the agent to read. Checks from
 * other services are passed on by name and link.
 */

/** Lines kept from the end of each log: where the failure usually is. */
export const LOG_TAIL_LINES = 400

export interface FailedCheck {
  name: string
  url: string | null
  /** The saved log, relative to the workspace, when one could be fetched. */
  logPath?: string
}

/** GitHub Actions job URLs: `…/owner/repo/actions/runs/<run>/job/<job>`. */
export function actionsJob(url: string | null): { githubRepo: string; jobId: string } | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+\/job\/(\d+)/.exec(
    url ?? '',
  )
  return match?.[1] && match[2] ? { githubRepo: match[1], jobId: match[2] } : undefined
}

/** A log as the agent should read it: no timestamps or colour codes, and only its end. */
export function trimLog(log: string, lines = LOG_TAIL_LINES): string {
  const cleaned = log
    // biome-ignore lint/suspicious/noControlCharactersInRegex: colour codes are what's removed
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .split('\n')
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s/, '').trimEnd())
  // After the step that failed, the runner's own cleanup: noise that would push the failure out.
  const lastError = cleaned.findLastIndex((line) => line.startsWith('##[error]'))
  const cleanup = cleaned.findIndex(
    (line, i) => i > lastError && /^Post job cleanup\.?$/.test(line),
  )
  const end = lastError >= 0 && cleanup > 0 ? cleanup : cleaned.length
  const kept = cleaned.slice(Math.max(0, end - lines), end)
  const before = end - kept.length
  const after = cleaned.length - end
  return `${before > 0 ? `[${before} earlier lines left out]\n` : ''}${kept.join('\n')}\n${
    after > 0 ? `[${after} lines of the runner’s cleanup left out]\n` : ''
  }`
}

const fileName = (name: string) =>
  `${
    name
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'check'
  }.log`

export async function collectFailedChecks(
  api: GitHubClient,
  directory: string,
  checks: PullRequestCheck[],
): Promise<FailedCheck[]> {
  const failed = checks.filter((check) => check.state === 'failure')
  const dir = join(directory, '.context/ci')
  return Promise.all(
    failed.map(async (check): Promise<FailedCheck> => {
      const job = actionsJob(check.url)
      if (!job) return { name: check.name, url: check.url }
      try {
        const { data } = await api.rest(
          'GET',
          `/repos/${job.githubRepo}/actions/jobs/${job.jobId}/logs`,
          { cache: false },
        )
        if (typeof data !== 'string') return { name: check.name, url: check.url }
        await mkdir(dir, { recursive: true })
        const logPath = `.context/ci/${fileName(check.name)}`
        await writeFile(join(directory, logPath), trimLog(data))
        return { name: check.name, url: check.url, logPath }
      } catch {
        // Expired or not allowed: the agent can still look with `gh run view --log-failed`.
        return { name: check.name, url: check.url }
      }
    }),
  )
}
