import { networkAllows } from '@batonstand/protocol'
import { z } from 'zod'

/**
 * The requests extensions make (`ctx.http.fetch`): made here, in the backend, only to addresses
 * the extension was allowed, redirects included.
 */

const MAX_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 5
const TIMEOUT_MS = 30_000

export const HttpRequestParams = z.object({
  url: z.string().max(10_000),
  method: z
    .string()
    .regex(/^[A-Za-z]{1,20}$/)
    .optional(),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.union([z.string().max(MAX_BYTES), z.instanceof(Uint8Array)]).optional(),
})
export type HttpRequestParams = z.infer<typeof HttpRequestParams>

/** Headers that belong to one origin, and don't follow a redirect to another. */
const PRIVATE_HEADERS = ['authorization', 'cookie', 'proxy-authorization']

function allowed(patterns: readonly string[], url: string): void {
  if (networkAllows(patterns, url)) return
  if (patterns.length === 0) {
    throw new Error('This extension asked for no network permission, so it can’t make requests.')
  }
  const origin = URL.parse(url)?.origin ?? url.slice(0, 200)
  throw new Error(`This extension isn’t allowed to connect to ${origin}.`)
}

async function readBody(response: Response): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of response.body ?? []) {
    size += part.byteLength
    if (size > MAX_BYTES) throw new Error('The answer is over 10 MB.')
    parts.push(part)
  }
  return new Uint8Array(Buffer.concat(parts))
}

export async function guardedFetch(
  patterns: readonly string[],
  request: HttpRequestParams,
  fetchImpl: typeof fetch = fetch,
) {
  let url = request.url
  let method = (request.method ?? 'GET').toUpperCase()
  let body = request.body
  if (body !== undefined && body.length > MAX_BYTES) throw new Error('The body is over 10 MB.')
  const headers = new Headers(request.headers)
  // It would say another site than the one allowed.
  headers.delete('host')
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let redirects = 0; ; redirects += 1) {
    allowed(patterns, url)
    const response = await fetchImpl(url, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : (body as BodyInit | undefined),
      redirect: 'manual',
      signal,
    })
    const location = [301, 302, 303, 307, 308].includes(response.status)
      ? response.headers.get('location')
      : null
    if (location === null) {
      return {
        url,
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
        body: await readBody(response),
      }
    }
    await response.body?.cancel()
    if (redirects >= MAX_REDIRECTS) throw new Error('It redirected too many times.')
    const next = new URL(location, url)
    if (next.origin !== new URL(url).origin) {
      for (const name of PRIVATE_HEADERS) headers.delete(name)
    }
    // As browsers do: these turn into a plain GET.
    if (
      (response.status === 303 && method !== 'HEAD') ||
      ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET'
      body = undefined
      headers.delete('content-type')
      headers.delete('content-length')
    }
    url = next.href
  }
}
