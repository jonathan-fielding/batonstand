import {
  DEFAULT_NPM_REGISTRY,
  PLUGIN_KEYWORD,
  ProtocolError,
  registryAllowed,
} from '@batonstand/protocol'
import { z } from 'zod'
import { refused } from './refused.ts'
import { RegistryKeys } from './signatures.ts'
import { MAX_TARBALL_BYTES } from './tarball.ts'

/**
 * The npm registry, or the mirror the user chose. It's asked only when someone
 * browses, installs or looks for updates, and told nothing but what's being asked for.
 */

const TIMEOUT_MS = 30_000
const MAX_JSON_BYTES = 10 * 1024 * 1024
const SEARCH_SIZE = 20

const Dependencies = z.record(z.string(), z.unknown()).optional()

/** What of a package.json is read. */
export const PackageJson = z.looseObject({
  name: z.string(),
  version: z.string(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional().catch(undefined),
  repository: z.unknown().optional(),
  engines: z.record(z.string(), z.unknown()).optional().catch(undefined),
  batonstand: z.looseObject({ kind: z.unknown() }).optional().catch(undefined),
  dependencies: Dependencies,
  optionalDependencies: Dependencies,
  peerDependencies: Dependencies,
  bundleDependencies: z.unknown().optional(),
  bundledDependencies: z.unknown().optional(),
  deprecated: z.unknown().optional(),
})
export type PackageJson = z.infer<typeof PackageJson>

/** A published version, as the registry describes it: its package.json and what it added. */
export const VersionDoc = PackageJson.extend({
  _npmUser: z.looseObject({ name: z.string() }).optional().catch(undefined),
  dist: z.looseObject({
    tarball: z.string(),
    integrity: z.string().optional(),
    signatures: z.unknown().optional(),
    attestations: z
      .looseObject({ url: z.string(), provenance: z.unknown().optional() })
      .optional()
      .catch(undefined),
  }),
})
export type VersionDoc = z.infer<typeof VersionDoc>

const Packument = z.looseObject({
  versions: z.record(z.string(), z.unknown()),
})

const Search = z.looseObject({
  objects: z.array(
    z.looseObject({
      package: z.looseObject({ name: z.string(), version: z.string() }),
      downloads: z.looseObject({ weekly: z.number() }).optional().catch(undefined),
    }),
  ),
})

/** A repository field of a package.json as a web address, if it names one. */
export function webAddress(repository: unknown): string | null {
  const raw =
    typeof repository === 'string'
      ? repository
      : (repository as { url?: unknown } | null | undefined)?.url
  if (typeof raw !== 'string') return null
  const shorthand = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw)
  const address = shorthand
    ? `https://github.com/${shorthand[1]}`
    : raw
        .replace(/^git\+/, '')
        .replace(/^git@([^:/]+):/, 'https://$1/')
        .replace(/^(?:git|ssh):\/\/(?:git@)?/, 'https://')
  try {
    const url = new URL(address.replace(/\.git(?=$|#)/, ''))
    if (url.protocol !== 'https:') return null
    url.username = ''
    url.password = ''
    return url.href
  } catch {
    return null
  }
}

const unavailable = (why: string) =>
  new ProtocolError('registry_unavailable', `The npm registry ${why}.`)

export function createRegistry(address: () => string, fetchImpl: typeof fetch = fetch) {
  const base = () => {
    const chosen = address()
    if (!registryAllowed(chosen)) {
      throw unavailable(
        `address isn’t one that can be used (https, or http on this Mac): ${chosen}`,
      )
    }
    return new URL(chosen.endsWith('/') ? chosen : `${chosen}/`)
  }

  /** The bytes at a URL, up to a size; null if there's nothing there. */
  async function get(url: URL, maxBytes: number): Promise<Buffer | null> {
    let response: Response
    try {
      response = await fetchImpl(url, {
        // A redirect could lead anywhere.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json, */*' },
      })
    } catch {
      throw unavailable(`couldn’t be reached at ${url.host}`)
    }
    if (response.status === 404) return null
    if (!response.ok || !response.body) throw unavailable(`answered ${response.status}`)
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength
        if (size > maxBytes) throw refused('What the registry sent is too large.')
        chunks.push(chunk)
      }
    } catch (error) {
      if (error instanceof ProtocolError) throw error
      throw unavailable('stopped part way through')
    }
    return Buffer.concat(chunks)
  }

  async function json(url: URL): Promise<unknown> {
    const bytes = await get(url, MAX_JSON_BYTES)
    if (!bytes) return null
    try {
      return JSON.parse(bytes.toString('utf8'))
    } catch {
      throw unavailable('sent something that isn’t JSON')
    }
  }

  const read = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw unavailable('sent something unexpected')
    return parsed.data
  }

  return {
    /** A version, or the one a tag names; null if there's no such thing. */
    async version(name: string, version: string): Promise<VersionDoc | null> {
      const found = await json(new URL(`${name}/${encodeURIComponent(version)}`, base()))
      return found === null ? null : read(VersionDoc, found)
    },
    /** Every published version's number; null if there's no such package. */
    async versions(name: string): Promise<string[] | null> {
      const found = await json(new URL(name.replace('/', '%2F'), base()))
      return found === null ? null : Object.keys(read(Packument, found).versions)
    },
    async search(query: string) {
      const url = new URL('-/v1/search', base())
      url.searchParams.set('text', `keywords:${PLUGIN_KEYWORD} ${query}`.trim())
      url.searchParams.set('size', String(SEARCH_SIZE))
      return read(Search, (await json(url)) ?? { objects: [] }).objects
    },
    async tarball(address: string): Promise<Buffer> {
      const url = new URL(address, base())
      if (url.origin !== base().origin) {
        throw refused(`Its download is somewhere other than the registry: ${url.host}`)
      }
      const bytes = await get(url, MAX_TARBALL_BYTES)
      if (!bytes) throw unavailable('doesn’t have the package’s download')
      return bytes
    },
    /** The keys the registry signs with; null if it publishes none. */
    async keys(): Promise<RegistryKeys | null> {
      const found = await json(new URL('-/npm/v1/keys', base()))
      return found === null ? null : read(RegistryKeys, found).keys
    },
    /** Whether the registry in use is npm's own. */
    isDefault: () => base().origin === new URL(DEFAULT_NPM_REGISTRY).origin,
    /** A version's attestations, always from the registry in use. */
    async attestations(address: string): Promise<unknown> {
      const root = base()
      const { origin, pathname } = new URL(address, root)
      // A mirror may leave the public registry's address in place: take only the path of it.
      const ours = origin === root.origin && pathname.startsWith(root.pathname)
      const found = await json(new URL(ours ? pathname : `.${pathname}`, root))
      if (found === null) throw unavailable('doesn’t have the provenance it promised')
      return found
    },
  }
}

export type Registry = ReturnType<typeof createRegistry>
