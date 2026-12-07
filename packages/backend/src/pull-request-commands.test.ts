import type { GitHubState } from '@batonstand/protocol'
import { describe, expect, it } from 'vitest'
import type { Database } from './db/index.ts'
import type { GitHubAuth } from './github/auth.ts'
import type { GitHubClient } from './github/client.ts'
import type { PullRequestService } from './github/pull-requests.ts'
import { createCommandHandlers } from './handlers.ts'
import type { Secrets } from './secrets.ts'

/** The handlers, with a linked pull request GitHub has never been asked about. */
function handlers(state: GitHubState) {
  return createCommandHandlers({
    db: { reads: { getPullRequest: () => ({ id: 'pr', status: null }) } } as unknown as Database,
    secrets: {} as Secrets,
    github: { status: () => ({ source: 'app', state }) } as unknown as GitHubAuth,
    githubApi: {} as GitHubClient,
    pullRequests: {} as PullRequestService,
  })
}

describe.each(['pullRequests.close', 'pullRequests.markReady'] as const)('%s', (command) => {
  const run = async (state: GitHubState) => handlers(state)[command]({ id: 'pr' })

  it.each(['signed_out', 'reconnect_needed'] as const)('asks to sign in when %s', async (state) => {
    await expect(run(state)).rejects.toMatchObject({
      code: 'github_unavailable',
      message: 'Sign in to GitHub first.',
    })
  })

  it('says GitHub hasn’t been asked when signed in', async () => {
    await expect(run('connected')).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
