/** Hosts that may be reached without https: a Jira on this Mac. */
const LOCAL = ['127.0.0.1', 'localhost']

/**
 * An address from what someone types: a Cloud site's name (`acme`), a host, or any address on
 * the site. Undefined unless it's https, or http on this Mac.
 */
export function typedAddress(typed: string): URL | undefined {
  const text = typed.trim()
  if (!text) return undefined
  const named =
    /^[a-z0-9][a-z0-9-]*$/i.test(text) && !LOCAL.includes(text) ? `${text}.atlassian.net` : text
  const url = URL.parse(named.includes('://') ? named : `https://${named}`)
  if (!url || url.username || url.password) return undefined
  const safe =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL.includes(url.hostname))
  return safe ? url : undefined
}

/** Whether an address is a Jira Cloud site's own, where its API answers. */
export const isCloudSite = (url: URL) =>
  url.protocol === 'https:' && url.hostname.endsWith('.atlassian.net')
