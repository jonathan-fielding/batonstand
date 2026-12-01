import {
  DEFAULT_GITHUB_APP_SLUG,
  DEFAULT_GITHUB_CLIENT_ID,
  GITHUB_APP_SLUG_SETTING,
  GITHUB_APP_TOKEN_SECRET,
  GITHUB_CLIENT_ID_SETTING,
  GITHUB_PAT_SECRET,
  GITHUB_SOURCE_SETTING,
  type GitHubRepoAccess,
  type GitHubSignIn,
  GitHubSource,
  type GitHubStatus,
  ProtocolError,
} from '@batonstand/protocol'
import { z } from 'zod'
import { githubRepo } from '../git/repository.ts'
import type { Secrets } from '../secrets.ts'

/** Where GitHub is. Tests point both at a local fake. */
export interface GitHubUrls {
  /** `https://api.github.com` */
  api: string
  /** `https://github.com`: sign-in and app pages. */
  web: string
}

export const GITHUB_URLS: GitHubUrls = { api: 'https://api.github.com', web: 'https://github.com' }

export interface GitHubAuthOptions {
  secrets: Pick<Secrets, 'get' | 'set' | 'delete'>
  getSetting: (key: string) => unknown
  setSetting: (key: string, value: unknown) => Promise<void>
  /** Added repositories, for the installation check. */
  listRepos: () => { id: string; remoteUrl: string | null }[]
  /** The user's `gh` token (`gh auth token`), or undefined when gh is missing or signed out. */
  ghToken: () => Promise<string | undefined>
  urls?: GitHubUrls
  fetch?: typeof fetch
  now?: () => number
  /** Milliseconds per second of GitHub's polling interval (tests shrink it). */
  pollScale?: number
}

export interface GitHubAuth {
  /** The status as last known; `check()` asks GitHub. */
  status(): GitHubStatus
  /** Calls `listener` on every status change; returns the unsubscribe. */
  watch(listener: (status: GitHubStatus) => void): () => void
  /** Checks the credential with GitHub (`GET /user`). */
  check(): Promise<GitHubStatus>
  /**
   * The token, refreshed first when it has less than `validFor` ms left (5 minutes by default;
   * processes that keep it for hours ask for longer).
   */
  token(validFor?: number): Promise<string | undefined>
  /** An API call got a 401: check again, which shows "reconnect needed" if it's really gone. */
  reportUnauthorized(): void
  signIn(): Promise<GitHubSignIn>
  cancelSignIn(): void
  signOut(): Promise<void>
  useSource(source: GitHubSource): Promise<void>
  saveToken(token: string): Promise<string>
  access(): Promise<{ installUrl: string; repos: GitHubRepoAccess[] }>
  close(): void
}

/** The app's tokens. Without `expiresAt`, the app's tokens don't expire. */
const AppToken = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.number().optional(),
  refreshTokenExpiresAt: z.number().optional(),
})
type AppToken = z.infer<typeof AppToken>

/** GitHub's token response: tokens, or an error (`authorization_pending`, `slow_down`, …). */
const TokenResponse = z.object({
  access_token: z.string().optional(),
  refresh_token: z.string().optional(),
  expires_in: z.number().optional(),
  refresh_token_expires_in: z.number().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
  interval: z.number().optional(),
})

const DeviceCode = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  expires_in: z.number(),
  interval: z.number(),
})

/** Refresh this long before the token expires, so a call never starts with a dying token. */
const REFRESH_MARGIN_MS = 5 * 60_000

const SIGNED_OUT_MESSAGES: Record<GitHubSource, string> = {
  app: 'Not signed in.',
  gh: 'The GitHub CLI isn’t installed or isn’t signed in. Run `gh auth login` in Terminal, then check again.',
  token: 'No access token saved.',
}

const RECONNECT_MESSAGES: Record<GitHubSource, string> = {
  app: 'GitHub no longer accepts the sign-in (it may have been revoked). Sign in again.',
  gh: 'GitHub doesn’t accept the GitHub CLI’s token. Run `gh auth login` in Terminal, then check again.',
  token: 'GitHub doesn’t accept the access token (revoked or expired). Save a new one.',
}

const DEVICE_FLOW_ERRORS: Record<string, string> = {
  access_denied: 'You cancelled the sign-in on GitHub.',
  expired_token: 'The code expired before it was entered. Try again.',
  token_expired: 'The code expired before it was entered. Try again.',
  device_flow_disabled:
    'The GitHub App doesn’t allow device sign-in. Turn on “Enable Device Flow” in its settings.',
  incorrect_client_credentials: 'GitHub doesn’t know the app’s client ID. Check it under Advanced.',
}

export function createGitHubAuth(options: GitHubAuthOptions): GitHubAuth {
  const urls = options.urls ?? GITHUB_URLS
  const fetchFn = options.fetch ?? fetch
  const now = options.now ?? Date.now
  const pollScale = options.pollScale ?? 1000
  const listeners = new Set<(status: GitHubStatus) => void>()

  const source = (): GitHubSource => {
    const parsed = GitHubSource.safeParse(options.getSetting(GITHUB_SOURCE_SETTING))
    return parsed.success ? parsed.data : 'app'
  }
  const setting = (key: string, fallback: string) => {
    const value = options.getSetting(key)
    return typeof value === 'string' && value.trim() ? value.trim() : fallback
  }
  const clientId = () => setting(GITHUB_CLIENT_ID_SETTING, DEFAULT_GITHUB_CLIENT_ID)
  const installUrl = () =>
    `${urls.web}/apps/${encodeURIComponent(setting(GITHUB_APP_SLUG_SETTING, DEFAULT_GITHUB_APP_SLUG))}/installations/new`

  let current: GitHubStatus = { source: source(), state: 'signed_out' }
  /** Bumped whenever the source or credential changes, so a stale check doesn't win. */
  let generation = 0
  let signInAbort: AbortController | undefined
  let refreshing: Promise<AppToken | undefined> | undefined
  let checking: Promise<GitHubStatus> | undefined

  const publish = (next: GitHubStatus) => {
    current = next
    for (const listener of listeners) listener(next)
  }
  /** Keeps a sign-in under way, or its error, across credential updates. */
  const withSignIn = (status: Omit<GitHubStatus, 'signIn' | 'signInError'>): GitHubStatus => ({
    ...status,
    ...(current.signIn && { signIn: current.signIn }),
    ...(current.signInError && { signInError: current.signInError }),
  })

  async function readAppToken(): Promise<AppToken | undefined> {
    const raw = await options.secrets.get(GITHUB_APP_TOKEN_SECRET)
    if (!raw) return undefined
    try {
      const parsed = AppToken.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  async function saveAppToken(response: z.infer<typeof TokenResponse>): Promise<AppToken> {
    const at = now()
    const token: AppToken = {
      accessToken: response.access_token ?? '',
      ...(response.refresh_token && { refreshToken: response.refresh_token }),
      ...(response.expires_in && { expiresAt: at + response.expires_in * 1000 }),
      ...(response.refresh_token_expires_in && {
        refreshTokenExpiresAt: at + response.refresh_token_expires_in * 1000,
      }),
    }
    await options.secrets.set(GITHUB_APP_TOKEN_SECRET, JSON.stringify(token))
    return token
  }

  /** POSTs to GitHub's OAuth endpoints, which answer JSON when asked to. */
  async function oauthPost(path: string, params: Record<string, string>, signal?: AbortSignal) {
    const response = await fetchFn(`${urls.web}${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Batonstand',
      },
      body: new URLSearchParams(params).toString(),
      signal,
    })
    return { status: response.status, body: (await response.json().catch(() => ({}))) as unknown }
  }

  /** Swaps the refresh token for new tokens. Refresh tokens work once (GitHub's docs). */
  function refresh(token: AppToken): Promise<AppToken | undefined> {
    refreshing ??= (async () => {
      try {
        if (!token.refreshToken) return undefined
        if (token.refreshTokenExpiresAt && now() >= token.refreshTokenExpiresAt) return undefined
        // Device-flow tokens refresh without the client secret.
        const { body } = await oauthPost('/login/oauth/access_token', {
          client_id: clientId(),
          grant_type: 'refresh_token',
          refresh_token: token.refreshToken,
        })
        const parsed = TokenResponse.safeParse(body)
        if (!parsed.success || !parsed.data.access_token) return undefined
        return await saveAppToken(parsed.data)
      } finally {
        refreshing = undefined
      }
    })()
    return refreshing
  }

  async function credential(validFor = REFRESH_MARGIN_MS): Promise<string | undefined> {
    switch (source()) {
      case 'app': {
        const token = await readAppToken()
        if (!token) return undefined
        if (token.expiresAt && now() >= token.expiresAt - validFor) {
          // A failed refresh leaves the old token: the check then says to reconnect.
          return (await refresh(token).catch(() => undefined))?.accessToken ?? token.accessToken
        }
        return token.accessToken
      }
      case 'gh':
        return options.ghToken()
      case 'token':
        return options.secrets.get(GITHUB_PAT_SECRET)
    }
  }

  async function getUser(token: string): Promise<{ status: number; login?: string }> {
    const response = await fetchFn(`${urls.api}/user`, { headers: apiHeaders(token) })
    if (!response.ok) return { status: response.status }
    const body = (await response.json().catch(() => ({}))) as { login?: unknown }
    return { status: response.status, login: typeof body.login === 'string' ? body.login : '' }
  }

  async function runCheck(): Promise<GitHubStatus> {
    const started = ++generation
    const from = source()
    const settle = (status: Omit<GitHubStatus, 'source' | 'signIn' | 'signInError'>) => {
      if (started === generation) publish(withSignIn({ source: from, ...status }))
      return current
    }
    let token: string | undefined
    try {
      token = await credential()
    } catch (error) {
      return settle({ state: 'signed_out', message: String(error) })
    }
    if (!token) return settle({ state: 'signed_out', message: SIGNED_OUT_MESSAGES[from] })
    try {
      let user = await getUser(token)
      if (user.status === 401 && from === 'app') {
        // An app token GitHub expired early: refresh once and try again.
        const stored = await readAppToken()
        const renewed = stored && (await refresh(stored).catch(() => undefined))
        if (renewed) user = await getUser(renewed.accessToken)
      }
      if (user.login !== undefined) return settle({ state: 'connected', login: user.login })
      if (user.status === 401) {
        return settle({ state: 'reconnect_needed', message: RECONNECT_MESSAGES[from] })
      }
      return settle({
        state: 'offline',
        login: current.login,
        message: `GitHub answered ${user.status}. Try again later.`,
      })
    } catch {
      return settle({
        state: 'offline',
        login: current.login,
        message: 'Couldn’t reach GitHub. Check your connection.',
      })
    }
  }

  function check(): Promise<GitHubStatus> {
    checking ??= runCheck().finally(() => {
      checking = undefined
    })
    return checking
  }

  /** Polls for the device flow's token until the user approves, refuses, or it times out. */
  async function pollDeviceFlow(code: z.infer<typeof DeviceCode>, signal: AbortSignal) {
    let interval = code.interval
    const deadline = now() + code.expires_in * 1000
    while (!signal.aborted && now() < deadline) {
      await sleep(interval * pollScale, signal)
      if (signal.aborted) return
      const { body } = await oauthPost(
        '/login/oauth/access_token',
        {
          client_id: clientId(),
          device_code: code.device_code,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        },
        signal,
      )
      const parsed = TokenResponse.safeParse(body)
      if (!parsed.success) throw new Error('GitHub sent an unexpected answer.')
      const { error, access_token } = parsed.data
      if (access_token) {
        await saveAppToken(parsed.data)
        return
      }
      if (error === 'authorization_pending') continue
      if (error === 'slow_down') {
        // GitHub sends the new interval; it's 5 s more than before.
        interval = parsed.data.interval ?? interval + 5
        continue
      }
      throw new Error(
        DEVICE_FLOW_ERRORS[error ?? ''] ??
          parsed.data.error_description ??
          `GitHub refused the sign-in (${error ?? 'no reason given'}).`,
      )
    }
    if (!signal.aborted) throw new Error(DEVICE_FLOW_ERRORS.expired_token)
  }

  async function signIn(): Promise<GitHubSignIn> {
    signInAbort?.abort()
    const abort = new AbortController()
    signInAbort = abort
    let response: Awaited<ReturnType<typeof oauthPost>>
    try {
      response = await oauthPost('/login/device/code', { client_id: clientId() }, abort.signal)
    } catch {
      throw new ProtocolError('github_unavailable', 'Couldn’t reach GitHub. Check your connection.')
    }
    const code = DeviceCode.safeParse(response.body)
    if (!code.success) {
      const error = (response.body as { error?: unknown }).error
      throw new ProtocolError(
        'github_unavailable',
        DEVICE_FLOW_ERRORS[String(error)] ??
          `GitHub couldn’t start the sign-in (${String(error)}).`,
      )
    }
    const pending: GitHubSignIn = {
      userCode: code.data.user_code,
      verificationUri: code.data.verification_uri,
      expiresAt: now() + code.data.expires_in * 1000,
    }
    publish({ ...current, signIn: pending, signInError: undefined })
    void pollDeviceFlow(code.data, abort.signal).then(
      async () => {
        if (abort.signal.aborted) return
        signInAbort = undefined
        publish({ ...current, signIn: undefined })
        if (source() !== 'app') await options.setSetting(GITHUB_SOURCE_SETTING, 'app')
        await check()
      },
      (error: unknown) => {
        if (abort.signal.aborted) return
        signInAbort = undefined
        publish({
          ...current,
          signIn: undefined,
          signInError: error instanceof Error ? error.message : String(error),
        })
      },
    )
    return pending
  }

  async function apiGetAll<T>(path: string, pick: (body: unknown) => T[]): Promise<T[]> {
    const token = await credential()
    if (!token) throw new ProtocolError('github_unavailable', 'Sign in to GitHub first.')
    const items: T[] = []
    let url: string | undefined = `${urls.api}${path}${path.includes('?') ? '&' : '?'}per_page=100`
    for (let page = 0; url && page < 50; page++) {
      const response: Response = await fetchFn(url, { headers: apiHeaders(token) })
      if (response.status === 401) {
        void check()
        throw new ProtocolError('github_unavailable', RECONNECT_MESSAGES[source()])
      }
      if (!response.ok) {
        throw new ProtocolError('github_unavailable', `GitHub answered ${response.status}.`)
      }
      items.push(...pick(await response.json()))
      url = nextLink(response.headers.get('link'))
    }
    return items
  }

  async function access(): Promise<{ installUrl: string; repos: GitHubRepoAccess[] }> {
    const repos = options.listRepos().flatMap((repo) => {
      const full = githubRepo(repo.remoteUrl)
      return full ? [{ repoId: repo.id, githubRepo: full, owner: full.split('/')[0] ?? '' }] : []
    })
    if (source() !== 'app') {
      // gh and access tokens reach whatever the user's own account does.
      return { installUrl: installUrl(), repos: repos.map((repo) => ({ ...repo, covered: true })) }
    }
    const Installation = z.object({
      id: z.number(),
      account: z.object({ login: z.string() }).nullable(),
      repository_selection: z.string(),
    })
    const installations = await apiGetAll(
      '/user/installations',
      (body) => z.object({ installations: z.array(Installation) }).parse(body).installations,
    )
    const coveredOwners = new Set<string>()
    const coveredRepos = new Set<string>()
    for (const installation of installations) {
      const owner = installation.account?.login.toLowerCase()
      if (!owner) continue
      if (installation.repository_selection === 'all') {
        coveredOwners.add(owner)
        continue
      }
      // Only look at an installation's chosen repositories when an added one could be among them.
      if (!repos.some((repo) => repo.owner.toLowerCase() === owner)) continue
      const names = await apiGetAll(`/user/installations/${installation.id}/repositories`, (body) =>
        z
          .object({ repositories: z.array(z.object({ full_name: z.string() })) })
          .parse(body)
          .repositories.map((repo) => repo.full_name.toLowerCase()),
      )
      for (const name of names) coveredRepos.add(name)
    }
    return {
      installUrl: installUrl(),
      repos: repos.map((repo) => ({
        ...repo,
        covered:
          coveredOwners.has(repo.owner.toLowerCase()) ||
          coveredRepos.has(repo.githubRepo.toLowerCase()),
      })),
    }
  }

  return {
    status: () => current,
    watch: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    check,
    token: (validFor) => credential(validFor),
    reportUnauthorized: () => void check(),
    signIn,
    cancelSignIn: () => {
      signInAbort?.abort()
      signInAbort = undefined
      publish({ ...current, signIn: undefined, signInError: undefined })
    },
    signOut: async () => {
      generation++
      const from = source()
      if (from === 'app') await options.secrets.delete(GITHUB_APP_TOKEN_SECRET)
      if (from === 'token') await options.secrets.delete(GITHUB_PAT_SECRET)
      await check()
    },
    useSource: async (next) => {
      generation++
      await options.setSetting(GITHUB_SOURCE_SETTING, next)
      publish({ source: next, state: 'signed_out' })
      await check()
    },
    saveToken: async (token) => {
      let user: Awaited<ReturnType<typeof getUser>>
      try {
        user = await getUser(token)
      } catch {
        throw new ProtocolError(
          'github_unavailable',
          'Couldn’t reach GitHub. Check your connection.',
        )
      }
      if (user.login === undefined) {
        throw new ProtocolError(
          'github_unavailable',
          user.status === 401
            ? 'GitHub doesn’t accept that token.'
            : `GitHub answered ${user.status}.`,
        )
      }
      await options.secrets.set(GITHUB_PAT_SECRET, token)
      generation++
      await options.setSetting(GITHUB_SOURCE_SETTING, 'token')
      await check()
      return user.login
    },
    access,
    close: () => {
      signInAbort?.abort()
      listeners.clear()
    },
  }
}

export function apiHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Batonstand',
  }
}

/** The `rel="next"` URL of a `Link` header. */
export function nextLink(header: string | null): string | undefined {
  if (!header) return undefined
  for (const part of header.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part)
    if (match) return match[1]
  }
  return undefined
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}
