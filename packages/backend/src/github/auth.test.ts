import { GITHUB_APP_TOKEN_SECRET, type GitHubStatus, readSetting } from '@batonstand/protocol'
import { describe, expect, it, vi } from 'vitest'
import { createGitHubAuth, nextLink } from './auth.ts'
import { createFakeGitHub } from './fake-github.ts'

function setup({ ghToken }: { ghToken?: string } = {}) {
  const github = createFakeGitHub()
  const secrets = new Map<string, string>()
  const settings = new Map<string, unknown>()
  let clock = 1_000_000
  const repos: { id: string; remoteUrl: string | null }[] = []
  const network = { down: false }
  const auth = createGitHubAuth({
    secrets: {
      get: async (key) => secrets.get(key),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      },
    },
    getSetting: (key) => readSetting(key, settings.get(key)),
    setSetting: async (key, value) => {
      settings.set(key, value)
    },
    listRepos: () => repos,
    ghToken: async () => ghToken,
    urls: { api: github.base, web: github.base },
    fetch: (input, init) =>
      network.down ? Promise.reject(new TypeError('fetch failed')) : github.fetch(input, init),
    now: () => clock,
    pollScale: 1,
  })
  const statuses: GitHubStatus[] = []
  auth.watch((status) => statuses.push(status))
  return {
    github,
    auth,
    secrets,
    settings,
    repos,
    network,
    statuses,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

/** Signs in with the device flow, approving as `login`. */
async function signIn(t: ReturnType<typeof setup>, login = 'octocat') {
  const pending = await t.auth.signIn()
  t.github.approve(pending.userCode, login)
  await vi.waitFor(() => expect(t.auth.status().state).toBe('connected'), { timeout: 15_000 })
  return pending
}

describe('GitHub App sign-in (device flow)', () => {
  it('shows the code, then signs in once the user approves, keeping the tokens as a secret', async () => {
    const t = setup()
    expect((await t.auth.check()).state).toBe('signed_out')
    const pending = await t.auth.signIn()
    expect(pending.userCode).toMatch(/^ABCD-/)
    expect(pending.verificationUri).toBe(`${t.github.base}/login/device`)
    expect(t.auth.status().signIn).toEqual(pending)

    t.github.approve(pending.userCode, 'mona')
    await vi.waitFor(
      () => expect(t.auth.status()).toMatchObject({ state: 'connected', login: 'mona' }),
      { timeout: 15_000 },
    )
    expect(t.auth.status().signIn).toBeUndefined()
    const stored = JSON.parse(t.secrets.get(GITHUB_APP_TOKEN_SECRET) ?? '{}')
    expect(stored).toMatchObject({
      accessToken: expect.stringMatching(/^ghu_/),
      refreshToken: expect.stringMatching(/^ghr_/),
    })
    expect(await t.auth.token()).toBe(stored.accessToken)
  })

  it('slows down when GitHub asks, and reports a refusal', async () => {
    const t = setup()
    t.github.state.slowDownOnce = true
    const pending = await t.auth.signIn()
    await vi.waitFor(
      () =>
        expect(
          t.github.state.requests.filter((r) => r.includes('access_token')).length,
        ).toBeGreaterThan(1),
      { timeout: 15_000 },
    )
    t.github.deny(pending.userCode)
    await vi.waitFor(
      () => expect(t.auth.status().signInError).toBe('You cancelled the sign-in on GitHub.'),
      { timeout: 15_000 },
    )
    expect(t.auth.status()).toMatchObject({ state: 'signed_out', signIn: undefined })
  })

  it('stops polling when cancelled', async () => {
    const t = setup()
    const pending = await t.auth.signIn()
    t.auth.cancelSignIn()
    t.github.approve(pending.userCode)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(t.auth.status()).toMatchObject({ state: 'signed_out', signIn: undefined })
    expect(t.secrets.has(GITHUB_APP_TOKEN_SECRET)).toBe(false)
  })

  it('refreshes an expiring token without the client secret, and again after a 401', async () => {
    const t = setup()
    await signIn(t)
    const first = await t.auth.token()
    t.advance(8 * 3600_000)
    const second = await t.auth.token()
    expect(second).not.toBe(first)
    expect(t.github.state.requests).toContain('POST /login/oauth/access_token')

    // GitHub drops the access token early: the check refreshes and stays connected.
    t.github.expireAccessTokens()
    expect((await t.auth.check()).state).toBe('connected')
    expect(await t.auth.token()).not.toBe(second)
  })

  it('keeps tokens that don’t expire as they are', async () => {
    const t = setup()
    t.github.state.expiresIn = undefined
    await signIn(t)
    const token = await t.auth.token()
    t.advance(365 * 24 * 3600_000)
    expect(await t.auth.token()).toBe(token)
    expect(JSON.parse(t.secrets.get(GITHUB_APP_TOKEN_SECRET) ?? '{}').refreshToken).toBeUndefined()
  })

  it('says “reconnect needed” when the sign-in is revoked, and signs out cleanly', async () => {
    const t = setup()
    await signIn(t)
    t.github.revoke()
    t.auth.reportUnauthorized()
    await vi.waitFor(() => expect(t.auth.status().state).toBe('reconnect_needed'), {
      timeout: 15_000,
    })
    expect(t.auth.status().message).toContain('Sign in again')

    await t.auth.signOut()
    expect(t.auth.status().state).toBe('signed_out')
    expect(t.secrets.has(GITHUB_APP_TOKEN_SECRET)).toBe(false)
  })
})

describe('other credential sources', () => {
  it('uses the gh login', async () => {
    const t = setup({ ghToken: 'gho_cli' })
    t.github.addToken('gho_cli', 'cli-user')
    await t.auth.useSource('gh')
    expect(t.auth.status()).toMatchObject({ source: 'gh', state: 'connected', login: 'cli-user' })
    expect(await t.auth.token()).toBe('gho_cli')
    expect(t.settings.get('github.source')).toBe('gh')
  })

  it('explains when gh isn’t there', async () => {
    const t = setup()
    await t.auth.useSource('gh')
    expect(t.auth.status()).toMatchObject({
      state: 'signed_out',
      message: expect.stringContaining('gh auth login'),
    })
  })

  it('checks a personal access token before saving it, and shows a revoked one', async () => {
    const t = setup()
    await expect(t.auth.saveToken('ghp_wrong')).rejects.toThrow('doesn’t accept that token')
    expect(t.secrets.has('github.pat')).toBe(false)

    t.github.addToken('ghp_good', 'pat-user')
    expect(await t.auth.saveToken('ghp_good')).toBe('pat-user')
    expect(t.auth.status()).toMatchObject({
      source: 'token',
      state: 'connected',
      login: 'pat-user',
    })

    t.github.revoke('ghp_good')
    expect((await t.auth.check()).state).toBe('reconnect_needed')
  })

  it('says it’s offline when GitHub can’t be reached, keeping the login', async () => {
    const t = setup()
    await signIn(t, 'mona')
    t.network.down = true
    expect(await t.auth.check()).toMatchObject({ state: 'offline', login: 'mona' })
    t.network.down = false
    expect((await t.auth.check()).state).toBe('connected')
  })
})

describe('installation check', () => {
  it('says which added repositories the app can reach', async () => {
    const t = setup()
    t.repos.push(
      { id: 'r1', remoteUrl: 'https://github.com/mona/everything.git' },
      { id: 'r2', remoteUrl: 'git@github.com:acme/chosen.git' },
      { id: 'r3', remoteUrl: 'git@github.com:acme/left-out.git' },
      { id: 'r4', remoteUrl: 'git@github.com:other/none.git' },
      { id: 'r5', remoteUrl: null },
    )
    t.github.state.installations = [
      { id: 1, login: 'mona', repos: 'all' },
      { id: 2, login: 'acme', repos: ['acme/chosen'] },
    ]
    await signIn(t, 'mona')
    const access = await t.auth.access()
    expect(access.installUrl).toBe(`${t.github.base}/apps/batonstand/installations/new`)
    expect(access.repos.map((r) => [r.githubRepo, r.covered])).toEqual([
      ['mona/everything', true],
      ['acme/chosen', true],
      ['acme/left-out', false],
      ['other/none', false],
    ])
  })
})

describe('nextLink', () => {
  it('reads the next page from a Link header', () => {
    expect(
      nextLink(
        '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"',
      ),
    ).toBe('https://api.github.com/x?page=2')
    expect(nextLink('<https://api.github.com/x?page=1>; rel="prev"')).toBeUndefined()
    expect(nextLink(null)).toBeUndefined()
  })
})
