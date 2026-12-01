import type { Http } from '@batonstand/extension-api'
import { type Account, createJira, JiraError, SCOPES } from './jira.ts'
import { isCloudSite } from './site.ts'

/**
 * From an address and a token to an account Jira accepts: which kind of Jira is there, where
 * its API answers, and how the token is to be sent.
 */

/** A Jira found at an address. */
export type Target = Pick<Account, 'kind' | 'site' | 'api'>

/** Where tokens with scopes are used from. */
const GATEWAY = 'https://api.atlassian.com/ex/jira'

interface ServerInfo {
  baseUrl?: string
  deploymentType?: string
}

/** What a Jira says of itself to anyone, or the status it refused with. */
async function serverInfo(http: Http, base: string): Promise<ServerInfo | number> {
  const response = await http.fetch(`${base}/rest/api/2/serverInfo`, {
    headers: { accept: 'application/json' },
  })
  if (!response.ok) return response.status
  const data = (await response.json().catch(() => undefined)) as ServerInfo | undefined
  return typeof data?.baseUrl === 'string' ? data : 404
}

/**
 * The Jira at an address. One that isn't a Cloud site's own is first allowed by the user, then
 * asked what it is: Cloud on its own domain, whose API stays at `*.atlassian.net`, or Data
 * Center.
 */
export async function locate(http: Http, url: URL): Promise<Target> {
  if (isCloudSite(url)) return { kind: 'cloud', site: url.origin, api: url.origin }
  if (!(await http.requestAccess(url.origin))) {
    throw new Error(`Batonstand wasn’t allowed to connect to ${url.origin}.`)
  }
  // Data Center may sit under a path, such as /jira.
  const [first] = url.pathname.split('/').filter(Boolean)
  const bases = [...(first ? [`${url.origin}/${first}`] : []), url.origin]
  /** One that asks who's there before saying anything; the shortest such address. */
  let guarded: string | undefined
  for (const base of bases) {
    const info = await serverInfo(http, base)
    if (info === 401 || info === 403) guarded = base
    if (typeof info === 'number') continue
    const own = URL.parse(info.baseUrl ?? '')
    if (own && isCloudSite(own)) return { kind: 'cloud', site: base, api: own.origin }
    if (info.deploymentType === 'Cloud') {
      throw new Error(
        'That’s Jira Cloud on its own domain, which doesn’t say where its API is. Enter the site’s atlassian.net address instead.',
      )
    }
    return { kind: 'datacenter', site: base, api: base }
  }
  if (guarded) return { kind: 'datacenter', site: guarded, api: guarded }
  throw new Error(
    `No Jira answered at ${url.origin}. If it’s under a path, such as /jira, include that.`,
  )
}

/** The Cloud site's id, which tokens with scopes are used with; undefined if it won't say. */
async function cloudId(http: Http, site: string): Promise<string | undefined> {
  const response = await http.fetch(`${site}/_edge/tenant_info`)
  const data = (await response.json().catch(() => undefined)) as { cloudId?: unknown } | undefined
  const id = data?.cloudId
  return typeof id === 'string' && /^[\w-]{1,100}$/.test(id) ? id : undefined
}

const refused = (error: unknown) => error instanceof JiraError && error.status === 401

/**
 * The account, once Jira has accepted it. A Cloud token is tried at the site first, as one
 * without scopes is used, then as one with them. Data Center takes a personal access token.
 */
export async function signIn(
  http: Http,
  target: Target,
  email: string,
  token: string,
): Promise<Account> {
  const accepted = async (account: Account) => {
    await createJira(account, http).myself()
    return account
  }
  if (target.kind === 'datacenter') {
    return accepted({ ...target, email: '', token, scoped: false })
  }
  if (!email) throw new Error('Jira Cloud needs your Atlassian email too.')
  try {
    return await accepted({ ...target, email, token, scoped: false })
  } catch (error) {
    if (!refused(error)) throw error
    const id = await cloudId(http, target.api)
    if (!id) throw error
    const api = `${GATEWAY}/${id}`
    return accepted({ ...target, api, email, token, scoped: true }).catch((again) => {
      if (!refused(again)) throw again
      throw new Error(
        `Jira didn’t accept the email and token. Check both, and that a token with scopes has these: ${SCOPES.join(', ')}.`,
      )
    })
  }
}
