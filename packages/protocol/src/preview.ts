import { z } from 'zod'

/** The WHATWG `URL`, as much as is used here: this package takes in no platform's types. */
export interface WebAddress {
  protocol: string
  hostname: string
  /** Empty for the protocol's usual one. */
  port: string
  pathname: string
  origin: string
  username: string
  password: string
  href: string
}
declare const URL: {
  new (address: string): WebAddress
  parse(address: string): WebAddress | null
}

/**
 * The browser preview: which addresses it may open, and how a typed one is read.
 * It opens pages on this Mac, and on sites a repository lists; other addresses go to the
 * user's browser. What a page then loads for itself isn't limited.
 */

export const MAX_PREVIEW_URLS = 20
export const MAX_PREVIEW_URL_LENGTH = 2048
/** The most preview tabs a workspace has at once. */
export const MAX_PREVIEW_TABS = 8

/** In a repository's preview URL, stands for the workspace's own port. */
const PORT_VARIABLE = /\$\{BATONSTAND_PORT\}|\$BATONSTAND_PORT(?!\w)/g

export const withPort = (url: string, port: number | null) =>
  port === null ? url : url.replace(PORT_VARIABLE, String(port))

/** Where each workspace's preview keeps its cookies and storage, apart from the others'. */
export const previewPartition = (workspaceId: string) => `persist:preview-${workspaceId}`

/** An address read as `URL` reads it; null if it isn't one. */
export const parseAddress = (address: string): WebAddress | null => URL.parse(address)

/** Whether a host name, as `URL` gives it, is this Mac. */
export function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    hostname === '0.0.0.0' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)
  )
}

/**
 * The address a typed one means: a port (`3000`, `:3000/docs`) is a server on this Mac, and
 * one without a scheme gets http there and https elsewhere. Undefined if it isn't a web
 * address.
 */
export function previewAddress(typed: string): string | undefined {
  const text = typed.trim()
  if (!text || text.length > MAX_PREVIEW_URL_LENGTH || /\s/.test(text)) return undefined
  const port = /^:?(\d{1,5})([/?#].*)?$/.exec(text)
  let full = text
  if (port) full = `http://localhost:${port[1]}${port[2] ?? ''}`
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const guess = URL.parse(`http://${text}`)
    if (!guess) return undefined
    full = `${isLocalHost(guess.hostname) ? 'http' : 'https'}://${text}`
  }
  const url = URL.parse(full)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return undefined
  // A name or password in an address is how one site is passed off as another.
  if (url.username || url.password) return undefined
  // Servers announce 0.0.0.0 ("every address"); a browser reaches them as localhost.
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost'
  return url.href
}

/**
 * Whether the preview may show an address: one on this Mac, or on the same site (scheme, host
 * and port) as one of `listed`.
 */
export function previewAllows(address: string, listed: readonly string[]): boolean {
  const url = URL.parse(address)
  if (!url) return false
  // A blob belongs to the page that made it.
  if (url.protocol === 'blob:') return previewAllows(url.pathname, listed)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (isLocalHost(url.hostname)) return true
  return listed.some((entry) => {
    const allowed = previewAddress(entry)
    return allowed !== undefined && new URL(allowed).origin === url.origin
  })
}

/**
 * The site an address is on if it isn't this Mac: what an agent needs the user's yes for.
 * Undefined for this Mac, and for what isn't a web address.
 */
export function siteElsewhere(address: string): string | undefined {
  const url = URL.parse(address)
  if (!url) return undefined
  if (url.protocol === 'blob:') return siteElsewhere(url.pathname)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  return isLocalHost(url.hostname) ? undefined : url.origin
}

export const PreviewUrl = z
  .string()
  .trim()
  .max(MAX_PREVIEW_URL_LENGTH)
  .refine((url) => previewAddress(withPort(url, 3000)) !== undefined, 'not a web address')

/** The sites besides this Mac that a workspace's preview may show. */
export const PreviewSites = z.array(PreviewUrl).max(MAX_PREVIEW_URLS)

/** Something a previewed page asked for, which main passes to the window. */
export interface PreviewEvent {
  workspaceId: string
  /**
   * A page opened a window the preview may show; or went somewhere it may not, which the
   * browser was given (`external`), or nothing was: as plain http (`blocked`), or while an
   * agent had the page (`held`).
   */
  kind: 'new-tab' | 'external' | 'blocked' | 'held'
  url: string
}
