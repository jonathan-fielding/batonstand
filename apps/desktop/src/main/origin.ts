/**
 * `scheme://host[:port]` of a URL, or `undefined` if it can't be parsed.
 *
 * Use this instead of `URL.origin`: for custom schemes such as `app://` the WHATWG URL parser
 * returns the opaque origin `"null"`, which would make every `app://` page look the same as
 * every other opaque-origin page.
 */
export function originOf(url: string): string | undefined {
  try {
    const { protocol, host } = new URL(url)
    return host ? `${protocol}//${host}` : undefined
  } catch {
    return undefined
  }
}

export function isSameOrigin(url: string | undefined, origin: string): boolean {
  return url !== undefined && originOf(url) === origin
}

/** This Mac, as an address in a URL. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Whether a link may be handed to the default browser: https anywhere, and plain http only to
 * a server on this Mac, such as a workspace's dev server.
 */
export function opensInBrowser(url: string): boolean {
  const parsed = URL.parse(url)
  if (!parsed) return false
  return (
    parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK.has(parsed.hostname))
  )
}
