import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

/**
 * Replays recorded GitHub answers for tests, offline. Fixtures are recorded by
 * `scripts/record-github-fixtures.mjs`; tests may also build exchanges by hand for answers that
 * can't be recorded safely (a rate limit, a merge conflict).
 */
export interface Exchange {
  request: {
    method: string
    /** Path and query, after the API URL. */
    path: string
    headers?: Record<string, string>
    body?: unknown
  }
  response: { status: number; headers?: Record<string, string>; body: unknown }
}

export interface Fixture {
  description: string
  recorded?: string
  exchanges: Exchange[]
}

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'))
}

export interface SentRequest {
  method: string
  path: string
  headers: Headers
  body: unknown
}

/**
 * A `fetch` that answers with `exchanges` in order, failing on any request that isn't the next
 * one expected. `pending()` lists what was never asked for.
 */
export function replay(exchanges: Exchange[], apiUrl = 'https://api.github.com') {
  let next = 0
  const sent: SentRequest[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith(apiUrl)) throw new Error(`request outside the API: ${url}`)
    const request: SentRequest = {
      method: init?.method ?? 'GET',
      path: url.slice(apiUrl.length),
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    sent.push(request)
    const exchange = exchanges[next++]
    const describe = `${request.method} ${request.path}`
    if (!exchange) throw new Error(`unexpected request: ${describe}`)
    const expected = exchange.request
    if (expected.method !== request.method || expected.path !== request.path) {
      throw new Error(`expected ${expected.method} ${expected.path}, got ${describe}`)
    }
    for (const [name, value] of Object.entries(expected.headers ?? {})) {
      if (request.headers.get(name) !== value) {
        throw new Error(`${describe}: expected ${name}: ${value}, got ${request.headers.get(name)}`)
      }
    }
    if (expected.body !== undefined && !isDeepStrictEqual(expected.body, request.body)) {
      throw new Error(`${describe}: the body isn’t the recorded one`)
    }
    const { status, headers, body } = exchange.response
    const empty = body === null || status === 204 || status === 304
    return new Response(empty ? null : JSON.stringify(body), { status, headers })
  }) as typeof fetch
  return {
    fetch: fetchFn,
    sent,
    pending: () => exchanges.slice(next),
  }
}
