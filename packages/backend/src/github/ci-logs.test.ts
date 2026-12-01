import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { fixtureDir } from '../git/test-repos.ts'
import { actionsJob, collectFailedChecks, trimLog } from './ci-logs.ts'
import { createGitHubClient } from './client.ts'
import { addressReviewPrompt, fixChecksPrompt, resolveConflictsPrompt } from './prompts.ts'
import { replay } from './replay.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

describe('CI logs', () => {
  it('reads GitHub Actions job links', () => {
    expect(actionsJob('https://github.com/acme/widgets/actions/runs/123/job/456?pr=7')).toEqual({
      githubRepo: 'acme/widgets',
      jobId: '456',
    })
    expect(actionsJob('https://ci.example/build/1')).toBeUndefined()
    expect(actionsJob(null)).toBeUndefined()
  })

  it('keeps the end of a log, without timestamps or colours', () => {
    const log = Array.from(
      { length: 10 },
      (_, i) => `2030-01-01T00:00:0${i}.1234567Z \u001b[31mline ${i}\u001b[0m`,
    ).join('\n')
    expect(trimLog(log, 3)).toBe('[7 earlier lines left out]\nline 7\nline 8\nline 9\n')
  })

  it('ends at the failure, leaving out the runner’s cleanup after it', () => {
    // As a real failed Actions job ends.
    const log = [
      '##[group]Run ./test.sh',
      './test.sh',
      '##[endgroup]',
      'FAIL: no sprocket in the widget list',
      '##[error]Process completed with exit code 1.',
      'Post job cleanup.',
      '[command]/usr/bin/git version',
      'Cleaning up orphan processes',
    ].join('\n')
    expect(trimLog(log, 2)).toBe(
      '[3 earlier lines left out]\nFAIL: no sprocket in the widget list\n##[error]Process completed with exit code 1.\n[3 lines of the runner’s cleanup left out]\n',
    )
  })

  it('saves failed Actions jobs’ logs for the agent and names the rest', async () => {
    const workspace = dir.path('ws')
    const server = replay([
      {
        request: { method: 'GET', path: '/repos/acme/widgets/actions/jobs/456/logs' },
        response: { status: 200, body: '2030-01-01T00:00:00.0000000Z FAIL src/x.test.ts' },
      },
    ])
    const api = createGitHubClient({
      token: async () => 'ghu_test',
      unauthorized: async () => undefined,
      fetch: server.fetch,
    })
    const failed = await collectFailedChecks(api, workspace, [
      {
        name: 'test / unit (macos)',
        state: 'failure',
        url: 'https://github.com/acme/widgets/actions/runs/123/job/456',
      },
      { name: 'lint', state: 'success', url: null },
      { name: 'external', state: 'failure', url: 'https://ci.example/1' },
    ])
    expect(failed).toEqual([
      {
        name: 'test / unit (macos)',
        url: 'https://github.com/acme/widgets/actions/runs/123/job/456',
        logPath: '.context/ci/test-unit-macos.log',
      },
      { name: 'external', url: 'https://ci.example/1' },
    ])
    expect(readFileSync(join(workspace, '.context/ci/test-unit-macos.log'), 'utf8')).toBe(
      'FAIL src/x.test.ts\n',
    )

    const prompt = fixChecksPrompt({
      branch: 'b',
      targetBranch: 'main',
      pullRequest: { number: 7, githubRepo: 'acme/widgets' },
      failedChecks: failed,
    })
    expect(prompt).toContain('Fix the failing CI checks on pull request #7.')
    expect(prompt).toContain(
      '- test / unit (macos): the end of its log is in `.context/ci/test-unit-macos.log`',
    )
    expect(prompt).toContain('- external (https://ci.example/1)')
    expect(prompt).toContain('gh pr checks 7')
  })
})

describe('conflict and review prompts', () => {
  const context = { branch: 'b', targetBranch: 'main', remote: 'origin' }

  it('rebases or merges, as git config pull.rebase says', () => {
    const rebase = resolveConflictsPrompt({ ...context, prefersRebase: true })
    expect(rebase).toContain('Rebase this branch onto `origin/main`')
    expect(rebase).toContain('git rebase --continue')
    expect(rebase).toContain('git push --force-with-lease')
    const merge = resolveConflictsPrompt(context)
    expect(merge).toContain('Merge `origin/main` into this branch')
    expect(merge).not.toContain('--force')
  })

  it('points at the review', () => {
    expect(
      addressReviewPrompt({ ...context, pullRequest: { number: 7, githubRepo: 'acme/widgets' } }),
    ).toContain('`gh pr view 7 --comments` and `gh api repos/acme/widgets/pulls/7/comments`')
  })
})
