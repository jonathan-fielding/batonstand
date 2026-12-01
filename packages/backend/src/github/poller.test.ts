import { describe, expect, it, vi } from 'vitest'
import type { Database } from '../db/index.ts'
import type { RateLimit } from './client.ts'
import { GitHubApiError } from './client.ts'
import {
  BACKGROUND_EVERY_MS,
  createPullRequestPoller,
  FOCUSED_EVERY_MS,
  LOW_QUOTA_EVERY_MS,
} from './poller.ts'

const HOUR = 3600_000
const TICK = 5_000

/** Just the reads the poller makes: ten ready workspaces with an open pull request each. */
function fakeDb({ workspaces = 10, prState = 'open' as string | null } = {}) {
  const list = Array.from({ length: workspaces }, (_, i) => ({
    id: `w${i}`,
    repoId: 'r1',
    state: 'ready',
    name: `name-${i}`,
    branch: `mona/work-${i}`,
    targetBranch: 'main',
  }))
  return {
    reads: {
      listRepos: () => [{ id: 'r1', remoteUrl: 'git@github.com:acme/widgets.git' }],
      getRepo: () => ({ id: 'r1', kind: 'repository' }),
      listCheckouts: () => [],
      listWorkspaces: () => list,
      listPullRequests: (id: string) => [{ workspaceId: id, state: prState }],
    },
  } as unknown as Database
}

/** Runs the poller every five seconds over `ms` of a fake clock. */
async function simulate(poller: { runDue(): Promise<void> }, clock: { now: number }, ms: number) {
  const end = clock.now + ms
  while (clock.now < end) {
    await poller.runDue()
    clock.now += TICK
  }
}

function setup(options: Parameters<typeof fakeDb>[0] = {}) {
  const clock = { now: 1_000_000 }
  const calls = new Map<string, number>()
  const limits: RateLimit[] = [
    { resource: 'graphql', limit: 5000, remaining: 4900, resetAt: clock.now + HOUR },
    { resource: 'core', limit: 5000, remaining: 4990, resetAt: clock.now + HOUR },
  ]
  const logs: string[] = []
  const state = { connected: true, fail: undefined as GitHubApiError | undefined }
  const poller = createPullRequestPoller({
    db: fakeDb(options),
    refresh: async (id) => {
      calls.set(id, (calls.get(id) ?? 0) + 1)
      if (state.fail) throw state.fail
    },
    connected: () => state.connected,
    rateLimits: () => limits,
    now: () => clock.now,
    log: (line) => logs.push(line),
  })
  const total = () => [...calls.values()].reduce((a, b) => a + b, 0)
  return { poller, clock, calls, limits, logs, state, total }
}

describe('pull request polling', () => {
  it('stays low over an hour with ten workspaces, one on screen, and logs the quota left', async () => {
    const t = setup()
    t.poller.focus('w0')
    await simulate(t.poller, t.clock, HOUR)
    // Each poll is one GraphQL point (the branch search is a REST call, mostly a free 304).
    const focused = t.calls.get('w0') ?? 0
    expect(focused).toBeGreaterThanOrEqual(HOUR / FOCUSED_EVERY_MS - 2)
    expect(focused).toBeLessThanOrEqual(HOUR / FOCUSED_EVERY_MS)
    for (let i = 1; i < 10; i++) {
      expect(t.calls.get(`w${i}`)).toBeLessThanOrEqual(HOUR / BACKGROUND_EVERY_MS + 1)
    }
    // About 510 of GraphQL's 5,000 points an hour.
    expect(t.total()).toBeLessThan(550)
    expect(t.logs.filter((l) => l.startsWith('rate limit left:'))).toHaveLength(6)
    expect(t.logs[0]).toBe('rate limit left: graphql 4900/5000, core 4990/5000')
  })

  it('can be asked to poll the one on screen more often', async () => {
    vi.useFakeTimers()
    try {
      let asked = 0
      const poller = createPullRequestPoller({
        db: fakeDb({ workspaces: 1 }),
        refresh: async () => {
          asked += 1
        },
        connected: () => true,
        rateLimits: () => [],
        focusedEveryMs: 1000,
        log: () => {},
      })
      poller.focus('w0')
      poller.start()
      await vi.advanceTimersByTimeAsync(5_000)
      poller.stop()
      expect(asked).toBeGreaterThanOrEqual(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('slows everything down while the quota is low', async () => {
    const t = setup()
    t.poller.focus('w0')
    const graphql = t.limits[0] as RateLimit
    graphql.remaining = 300
    await simulate(t.poller, t.clock, HOUR)
    expect(t.calls.get('w0')).toBeLessThanOrEqual(HOUR / LOW_QUOTA_EVERY_MS + 1)
    expect(t.total()).toBeLessThanOrEqual(10 * (HOUR / LOW_QUOTA_EVERY_MS + 1))
  })

  it('waits for the reset after a rate-limit answer', async () => {
    const t = setup()
    t.state.fail = new GitHubApiError(403, 'GitHub’s rate limit was reached.')
    await t.poller.runDue()
    expect(t.total()).toBe(1)
    t.state.fail = undefined
    await simulate(t.poller, t.clock, HOUR - 60_000)
    expect(t.total()).toBe(1)
    await simulate(t.poller, t.clock, 2 * 60_000)
    expect(t.total()).toBeGreaterThan(1)
  })

  it('polls nothing while signed out, and leaves merged pull requests alone', async () => {
    const signedOut = setup()
    signedOut.state.connected = false
    await simulate(signedOut.poller, signedOut.clock, 10 * 60_000)
    expect(signedOut.total()).toBe(0)

    const merged = setup({ prState: 'merged' })
    await simulate(merged.poller, merged.clock, 10 * 60_000)
    expect(merged.total()).toBe(0)
    // Unless it's on screen.
    merged.poller.focus('w3')
    await simulate(merged.poller, merged.clock, 60_000)
    expect([...merged.calls.keys()]).toEqual(['w3'])
  })

  it('stops polling a workspace often once nothing shows it', async () => {
    const t = setup()
    const unfocus = t.poller.focus('w0')
    const again = t.poller.focus('w0')
    unfocus()
    unfocus()
    await simulate(t.poller, t.clock, 10 * 60_000)
    // Still on screen in the other window.
    expect(t.calls.get('w0')).toBeGreaterThan(30)
    again()
    const before = t.calls.get('w0') ?? 0
    await simulate(t.poller, t.clock, 10 * 60_000)
    expect((t.calls.get('w0') ?? 0) - before).toBeLessThanOrEqual(6)
  })
})
