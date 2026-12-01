import { describe, expect, it } from 'vitest'
import { createGitHubClient } from './client.ts'
import { fetchStatuses } from './pr-status.ts'
import { loadFixture, replay } from './replay.ts'

describe('pull request status', () => {
  it('reads a recorded pull request’s review threads, resolved and outdated ones included', async () => {
    const fixture = loadFixture('graphql-pr-status')
    const server = replay(fixture.exchanges)
    const api = createGitHubClient({
      token: async () => 'ghu_test',
      unauthorized: async () => undefined,
      fetch: server.fetch,
    })
    const recorded = (
      fixture.exchanges[0]?.request.body as { variables: { p0: number } } | undefined
    )?.variables.p0
    if (!recorded) throw new Error('no pull request in the fixture')
    const [snapshot] = await fetchStatuses(api, [{ githubRepo: 'cli/cli', number: recorded }])
    const threads = snapshot?.status.threads ?? []
    expect(threads.length).toBeGreaterThan(0)
    expect(snapshot?.status.unresolvedThreads).toBe(threads.filter((t) => !t.resolved).length)
    for (const thread of threads) {
      expect(thread.id).toMatch(/^PRRT_/)
      expect(thread.side).toMatch(/^(old|new)$/)
      expect(thread.comments.length).toBeGreaterThan(0)
      expect(thread.totalComments).toBeGreaterThanOrEqual(thread.comments.length)
      // An outdated thread has no place on the diff now, only where it was written.
      if (thread.outdated) expect(thread.line).toBeNull()
      else expect(thread.line).toBeGreaterThan(0)
      expect(thread.originalLine).toBeGreaterThan(0)
      for (const comment of thread.comments) {
        expect(comment.author).toMatch(/^reviewer-\d+$/)
        expect(comment.url).toMatch(/^https:\/\/github\.com\/cli\/cli\/pull\/\d+#discussion_r\d+$/)
      }
    }
    // The recording has one of each, so both show.
    expect(threads.some((t) => t.resolved)).toBe(true)
    expect(threads.some((t) => t.outdated)).toBe(true)
  })
})
