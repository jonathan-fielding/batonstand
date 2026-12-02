import { execFileSync } from 'node:child_process'
import { afterAll, describe, expect, it } from 'vitest'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createGitHubClient } from './client.ts'
import {
  approve,
  autoMergeOrMerge,
  chooseMethod,
  closePullRequest,
  enableAutoMerge,
  HEAD_MISMATCH,
  localHead,
  mergePullRequest,
  mergeSettings,
} from './merge.ts'
import { type Exchange, loadFixture, replay } from './replay.ts'

const dir = fixtureDir()
afterAll(() => dir.cleanup())

/** A client answering with these exchanges, and a check that each was asked for. */
function client(exchanges: Exchange[]) {
  const server = replay(exchanges)
  const api = createGitHubClient({
    token: async () => 'ghu_test',
    unauthorized: async () => undefined,
    fetch: server.fetch,
  })
  return { api, server }
}

/** A recorded fixture's exchanges, and the pull request and head commit it was about. */
function recorded(name: string) {
  const { exchanges } = loadFixture(name)
  const [first] = exchanges
  if (!first) throw new Error(`${name} has no exchanges`)
  const number = Number(/\/pulls\/(\d+)\//.exec(first.request.path)?.[1])
  const body = first.request.body as {
    sha?: string
    commit_id?: string
    variables?: { sha?: string; id?: string }
  }
  const sha = body?.sha ?? body?.commit_id ?? body?.variables?.sha ?? ''
  const pull = { githubRepo: 'acme/widgets', number, nodeId: body?.variables?.id ?? 'PR_x' }
  return { exchanges, pull, sha }
}

describe('merge settings', () => {
  it('lists the allowed methods, squash then rebase then merge, and auto-merge', async () => {
    const { api } = client(loadFixture('merge-settings').exchanges)
    const settings = await mergeSettings(api, 'acme/widgets')
    expect(settings).toEqual({ methods: ['squash', 'rebase', 'merge'], autoMergeAllowed: false })
  })

  it('uses the method chosen last while it’s allowed, else the first allowed', () => {
    const settings = { methods: ['squash', 'rebase'] as const, autoMergeAllowed: false }
    const allowed = { ...settings, methods: [...settings.methods] }
    expect(chooseMethod(allowed, 'rebase')).toBe('rebase')
    expect(chooseMethod(allowed, 'merge')).toBe('squash')
    expect(chooseMethod(allowed, undefined)).toBe('squash')
    expect(chooseMethod({ methods: [], autoMergeAllowed: false }, 'squash')).toBeNull()
  })
})

describe('merging, one recorded response each', () => {
  it('200: merged', async () => {
    const { exchanges, pull, sha } = recorded('merge-200')
    const { api, server } = client(exchanges)
    await expect(mergePullRequest(api, pull, 'rebase', sha)).resolves.toBe('merged')
    expect(server.pending()).toEqual([])
  })

  it('409: GitHub’s head isn’t the workspace’s', async () => {
    const { exchanges, pull, sha } = recorded('merge-409')
    const { api } = client(exchanges)
    await expect(mergePullRequest(api, pull, 'rebase', sha)).rejects.toThrow(HEAD_MISMATCH)
  })

  it('405: GitHub’s reason, here conflicts', async () => {
    const { exchanges, pull, sha } = recorded('merge-405')
    const { api } = client(exchanges)
    await expect(mergePullRequest(api, pull, 'rebase', sha)).rejects.toThrow(
      'GitHub won’t merge it: Pull Request has merge conflicts.',
    )
  })

  it('422: approving one’s own pull request', async () => {
    const { exchanges, pull, sha } = recorded('approve-422')
    const { api } = client(exchanges)
    await expect(approve(api, pull, sha)).rejects.toThrow(
      'GitHub won’t take the approval: Can not approve your own pull request.',
    )
  })

  it('a branch with a merge queue: joins the queue instead', async () => {
    // Written by hand: merge queues need an organisation's repository to record from.
    const sha = 'c'.repeat(40)
    const pull = { githubRepo: 'acme/widgets', number: 7, nodeId: 'PR_7' }
    const { api, server } = client([
      {
        request: {
          method: 'PUT',
          path: '/repos/acme/widgets/pulls/7/merge',
          body: { merge_method: 'squash', sha },
        },
        response: {
          status: 405,
          body: { message: 'Changes must be made through the merge queue', status: '405' },
        },
      },
      {
        request: { method: 'POST', path: '/graphql' },
        response: {
          status: 200,
          body: { data: { enqueuePullRequest: { mergeQueueEntry: { state: 'QUEUED' } } } },
        },
      },
    ])
    await expect(mergePullRequest(api, pull, 'squash', sha)).resolves.toBe('queued')
    expect(server.sent[1]?.body).toMatchObject({ variables: { id: 'PR_7', sha } })
  })

  it('auto-merge where the repository doesn’t allow it: GitHub’s reason', async () => {
    const { exchanges, pull, sha } = recorded('automerge-not-allowed')
    const { api } = client(exchanges)
    await expect(enableAutoMerge(api, pull, 'squash', sha)).rejects.toThrow(
      'GitHub won’t turn on auto-merge: Auto merge is not allowed for this repository',
    )
  })
})

describe('auto-merge', () => {
  it('merges now when GitHub says there’s nothing to wait for', async () => {
    // GitHub's words when checks passed between showing Auto-merge and clicking it.
    const sha = 'd'.repeat(40)
    const pull = { githubRepo: 'acme/widgets', number: 4, nodeId: 'PR_4' }
    const { api, server } = client([
      {
        request: { method: 'POST', path: '/graphql' },
        response: {
          status: 200,
          body: {
            data: { enablePullRequestAutoMerge: null },
            errors: [{ message: 'Pull request Pull request is in clean status' }],
          },
        },
      },
      {
        request: {
          method: 'PUT',
          path: '/repos/acme/widgets/pulls/4/merge',
          body: { merge_method: 'rebase', sha },
        },
        response: {
          status: 200,
          body: { merged: true, message: 'Pull Request successfully merged' },
        },
      },
    ])
    await expect(autoMergeOrMerge(api, pull, 'rebase', sha)).resolves.toBe('merged')
    expect(server.pending()).toEqual([])
  })
})

describe('the head to merge at', () => {
  it('is the workspace’s checked-out commit', async () => {
    const root = initRepo(dir.path('repo'))
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    await expect(localHead(root)).resolves.toBe(head)
    await expect(localHead(dir.path('missing'))).rejects.toThrow(
      'Couldn’t read the workspace’s commit',
    )
  })
})

describe('closing', () => {
  it('closes the pull request without merging it', async () => {
    const { api, server } = client([
      {
        request: { method: 'POST', path: '/graphql' },
        response: {
          status: 200,
          body: { data: { closePullRequest: { pullRequest: { state: 'CLOSED' } } } },
        },
      },
    ])
    await closePullRequest(api, { githubRepo: 'acme/widgets', number: 7, nodeId: 'PR_7' })
    expect(server.sent[0]?.body).toMatchObject({ variables: { id: 'PR_7' } })
    expect(server.pending()).toEqual([])
  })
})
