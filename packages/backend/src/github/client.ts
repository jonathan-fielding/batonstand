import { ProtocolError } from '@batonstand/protocol'
import type { z } from 'zod'
import { apiHeaders, GITHUB_URLS, nextLink } from './auth.ts'

/**
 * The app's GitHub API client: REST and GraphQL over `fetch`, with the signed-in
 * user's token. Errors keep GitHub's status so callers can tell 405 from 409 from 422 (merging),
 * GET requests revalidate with ETags (a 304 doesn't count against the rate limit), and the
 * rate-limit headers are kept for polling to read.
 */

/** A failed GitHub call. `status` is GitHub's, or 0 when no answer came (offline, signed out). */
export class GitHubApiError extends ProtocolError {
  readonly status: number
  /** GraphQL's error type (`NOT_FOUND`, `FORBIDDEN`…), when GraphQL answered with errors. */
  readonly type: string | undefined
  /** GitHub's `errors` list: a 422's validation details, or every GraphQL error. */
  readonly errors: unknown[]
  /** For GraphQL: whatever data came back beside the errors. */
  readonly data: unknown
  /** GitHub's own words: REST's `message`, or GraphQL's first error. */
  readonly githubMessage: string | undefined

  constructor(
    status: number,
    message: string,
    details: { type?: string; errors?: unknown[]; data?: unknown; githubMessage?: string } = {},
  ) {
    super('github_unavailable', message)
    this.name = 'GitHubApiError'
    this.status = status
    this.type = details.type
    this.errors = details.errors ?? []
    this.data = details.data
    this.githubMessage = details.githubMessage
  }
}

export interface RateLimit {
  /** `core`, `graphql`, `search`… */
  resource: string
  limit: number
  remaining: number
  /** When the window resets, in ms since the epoch. */
  resetAt: number
}

export interface GitHubClientOptions {
  /** The current token, renewed when it's about to expire; undefined when signed out. */
  token: () => Promise<string | undefined>
  /** GitHub answered 401: check the sign-in again (which renews an app token GitHub dropped). */
  unauthorized: () => Promise<unknown>
  /** `https://api.github.com` unless a test says otherwise. */
  apiUrl?: string
  fetch?: typeof fetch
  /** How many GET answers to keep for ETag revalidation. */
  cacheSize?: number
}

export interface RestOptions<T> {
  body?: unknown
  /** Checks the answer's shape; without it the data is returned unchecked as `unknown`. */
  schema?: z.ZodType<T>
  /** Revalidate with the ETag of the last answer. On for GET, which is the only method it suits. */
  cache?: boolean
}

export interface RestResponse<T> {
  status: number
  data: T
  /** GitHub answered 304, so `data` is the earlier answer. */
  notModified: boolean
}

export interface GitHubClient {
  rest<T = unknown>(
    method: string,
    path: string,
    options?: RestOptions<T>,
  ): Promise<RestResponse<T>>
  /** Every page of a list endpoint, following `Link: rel="next"`. */
  restAll<T = unknown>(path: string, item?: z.ZodType<T>): Promise<T[]>
  graphql<T = unknown>(
    query: string,
    variables?: Record<string, unknown>,
    schema?: z.ZodType<T>,
  ): Promise<T>
  /** The last rate-limit headers seen, per resource. */
  rateLimits(): RateLimit[]
}

const MAX_PAGES = 50

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const apiUrl = (options.apiUrl ?? GITHUB_URLS.api).replace(/\/$/, '')
  const apiOrigin = new URL(apiUrl).origin
  const fetchFn = options.fetch ?? fetch
  const cacheSize = options.cacheSize ?? 200
  /** GET answers by URL, for ETags. Only valid for the token they were fetched with. */
  const cache = new Map<string, { etag: string; data: unknown }>()
  let cacheToken: string | undefined
  const limits = new Map<string, RateLimit>()

  function remember(url: string, etag: string, data: unknown) {
    cache.delete(url)
    cache.set(url, { etag, data })
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value as string)
  }

  function noteRateLimit(headers: Headers) {
    const resource = headers.get('x-ratelimit-resource')
    const remaining = headers.get('x-ratelimit-remaining')
    if (!resource || remaining === null) return
    limits.set(resource, {
      resource,
      limit: Number(headers.get('x-ratelimit-limit') ?? 0),
      remaining: Number(remaining),
      resetAt: Number(headers.get('x-ratelimit-reset') ?? 0) * 1000,
    })
  }

  async function currentToken(): Promise<string> {
    const token = await options.token()
    if (!token) throw new GitHubApiError(0, 'Sign in to GitHub first, in Settings → GitHub.')
    if (token !== cacheToken) {
      cache.clear()
      cacheToken = token
    }
    return token
  }

  /** Sends one request, renewing the token and trying once more after a 401. */
  async function send(
    method: string,
    url: string,
    body: unknown,
    etag: string | undefined,
  ): Promise<Response> {
    let token = await currentToken()
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = apiHeaders(token)
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      if (etag) headers['If-None-Match'] = etag
      let response: Response
      try {
        response = await fetchFn(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        })
      } catch {
        throw new GitHubApiError(0, 'Couldn’t reach GitHub. Check your connection.')
      }
      noteRateLimit(response.headers)
      if (response.status !== 401 || attempt > 0) return response
      await options.unauthorized().catch(() => undefined)
      const renewed = await options.token()
      if (!renewed || renewed === token) return response
      token = await currentToken()
      etag = undefined
    }
  }

  async function readBody(response: Response): Promise<unknown> {
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }

  function failure(response: Response, body: unknown): GitHubApiError {
    const { status, headers } = response
    const fields = (typeof body === 'object' && body) || {}
    const message =
      'message' in fields && typeof fields.message === 'string' ? fields.message : undefined
    const errors = 'errors' in fields && Array.isArray(fields.errors) ? fields.errors : undefined
    if (status === 401) {
      return new GitHubApiError(
        401,
        'GitHub refused the sign-in. Reconnect in Settings → GitHub.',
        { errors },
      )
    }
    const retryAfter = headers.get('retry-after')
    if (
      (status === 403 || status === 429) &&
      (headers.get('x-ratelimit-remaining') === '0' || retryAfter)
    ) {
      const resetAt = retryAfter
        ? Date.now() + Number(retryAfter) * 1000
        : Number(headers.get('x-ratelimit-reset') ?? 0) * 1000
      const time = new Date(resetAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      return new GitHubApiError(status, `GitHub’s rate limit was reached. It resets at ${time}.`, {
        errors,
      })
    }
    return new GitHubApiError(status, `GitHub answered ${status}: ${message ?? 'no details'}.`, {
      errors,
      githubMessage: message,
    })
  }

  function check<T>(schema: z.ZodType<T> | undefined, data: unknown, status: number): T {
    if (!schema) return data as T
    const parsed = schema.safeParse(data)
    if (!parsed.success) {
      throw new GitHubApiError(status, 'GitHub sent an answer Batonstand doesn’t understand.')
    }
    return parsed.data
  }

  function resolve(path: string): string {
    if (!/^https?:/.test(path)) return `${apiUrl}${path.startsWith('/') ? '' : '/'}${path}`
    // Never send the token anywhere but the API.
    if (new URL(path).origin !== apiOrigin) {
      throw new GitHubApiError(0, `Refusing to send the GitHub token to ${new URL(path).origin}.`)
    }
    return path
  }

  async function rest<T>(
    method: string,
    path: string,
    { body, schema, cache: useCache = method === 'GET' }: RestOptions<T> = {},
  ): Promise<RestResponse<T>> {
    const url = resolve(path)
    const cacheable = useCache && method === 'GET'
    // Read the token first, so a changed token empties the cache before it's consulted.
    await currentToken()
    const cached = cacheable ? cache.get(url) : undefined
    const response = await send(method, url, body, cached?.etag)
    if (response.status === 304 && cached) {
      return { status: 304, data: check(schema, cached.data, 304), notModified: true }
    }
    const data = await readBody(response)
    if (!response.ok) throw failure(response, data)
    const etag = response.headers.get('etag')
    if (cacheable && etag) remember(url, etag, data)
    return {
      status: response.status,
      data: check(schema, data, response.status),
      notModified: false,
    }
  }

  async function restAll<T>(path: string, item?: z.ZodType<T>): Promise<T[]> {
    const items: T[] = []
    let url: string | undefined = /[?&]per_page=/.test(path)
      ? path
      : `${path}${path.includes('?') ? '&' : '?'}per_page=100`
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const response = await send('GET', resolve(url), undefined, undefined)
      const data = await readBody(response)
      if (!response.ok) throw failure(response, data)
      if (!Array.isArray(data)) {
        throw new GitHubApiError(
          response.status,
          'GitHub sent an answer Batonstand doesn’t understand.',
        )
      }
      for (const entry of data) items.push(check(item, entry, response.status))
      url = nextLink(response.headers.get('link'))
    }
    return items
  }

  async function graphql<T>(
    query: string,
    variables: Record<string, unknown> = {},
    schema?: z.ZodType<T>,
  ): Promise<T> {
    const response = await send('POST', `${apiUrl}/graphql`, { query, variables }, undefined)
    const body = await readBody(response)
    if (!response.ok) throw failure(response, body)
    const { data, errors } = (body ?? {}) as { data?: unknown; errors?: unknown }
    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0] as { type?: unknown; message?: unknown }
      const message = typeof first.message === 'string' ? first.message : undefined
      throw new GitHubApiError(response.status, `GitHub: ${message ?? 'the query failed'}`, {
        type: typeof first.type === 'string' ? first.type : undefined,
        errors,
        data,
        githubMessage: message,
      })
    }
    return check(schema, data, response.status)
  }

  return {
    rest,
    restAll,
    graphql,
    rateLimits: () => [...limits.values()],
  }
}
