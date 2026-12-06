import { z } from 'zod'
import { isLocalHost, parseAddress } from './preview.ts'

/**
 * Plugins: packages installed from the npm registry (or, for developing one, a
 * folder), checked before they're unpacked, and never run by npm.
 */

/** The plugin format's version: what a package's `engines.batonstand` is matched against. */
export const PLUGIN_API_VERSION = '1.5.0'
/** What a package lists in its keywords to be found. */
export const PLUGIN_KEYWORD = 'batonstand-plugin'

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org'
export const NPM_REGISTRY_SETTING = 'plugins.registry'
export const REQUIRE_PROVENANCE_SETTING = 'plugins.requireProvenance'

/** Whether a registry may be used: https, or http on this Mac only. No name or password. */
export function registryAllowed(address: string): boolean {
  const url = parseAddress(address)
  if (!url || url.username || url.password || /[?#]/.test(address)) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLocalHost(url.hostname))
}

export const NpmName = z
  .string()
  .max(214)
  .regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/, 'a package’s name')

/** Where a package was built, as its signed provenance says. */
export const Provenance = z.object({
  /** `github.com/owner/repo`. */
  repository: z.string(),
  /** `GitHub Actions` or `GitLab CI`. */
  builder: z.string(),
})
export type Provenance = z.infer<typeof Provenance>

const PluginKind = z.enum(['theme', 'extension'])

/** A package the registry's search found. */
export const PluginListing = z.object({
  name: z.string(),
  version: z.string(),
  description: z.string(),
  publisher: z.string(),
  weeklyDownloads: z.int().nonnegative().nullable(),
  /** A web address. */
  repository: z.string().nullable(),
  /** Whether the registry holds provenance for it; it's checked when installing. */
  hasProvenance: z.boolean(),
  /** Null where the package doesn't describe itself as either. */
  kind: PluginKind.nullable(),
})
export type PluginListing = z.infer<typeof PluginListing>

export const InstalledPlugin = z.object({
  name: z.string(),
  version: z.string(),
  kind: PluginKind,
  publisher: z.string(),
  provenance: Provenance.nullable(),
  repository: z.string().nullable(),
  /** What it was allowed when installed; a theme asks for nothing. */
  permissionsGranted: z.array(z.string()),
  enabled: z.boolean(),
  /** A newer version waiting to be approved, and why it needs approval. */
  update: z.object({ version: z.string(), reasons: z.array(z.string()) }).nullable(),
  /** The registry's note on the installed version, if it's deprecated. */
  deprecated: z.string().nullable(),
  /** The registry no longer has it, so it has been turned off. */
  unpublished: z.boolean(),
  /** The folder on this Mac it was loaded from; null for one from npm. */
  folder: z.string().nullable(),
})
export type InstalledPlugin = z.infer<typeof InstalledPlugin>

/** A package fetched and checked, waiting to be installed or dropped. */
export const PluginPreview = z.object({
  /** What `plugins.confirm` and `plugins.cancel` name it by. */
  token: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  publisher: z.string(),
  repository: z.string().nullable(),
  provenance: Provenance.nullable(),
  kind: PluginKind,
  /** The folder on this Mac it's read from; null for one from npm. */
  folder: z.string().nullable(),
  /** The names of the themes it brings. */
  themes: z.array(z.string()),
  /** What an extension asks to be allowed. */
  permissions: z.array(z.string()),
  /** The pages and commands an extension adds, by title. */
  adds: z.array(z.string()),
  /** The version it would replace. */
  replaces: z.string().nullable(),
  /** What differs from the installed version, and what of the package can't be used. */
  warnings: z.array(z.string()),
})
export type PluginPreview = z.infer<typeof PluginPreview>

const named = z.object({ name: NpmName })
const token = z.object({ token: z.uuid() })

export const pluginCommands = {
  list: {
    input: z.object({}),
    output: z.object({
      plugins: z.array(InstalledPlugin),
      /** When the registry was last asked about updates. */
      checkedAt: z.number().nullable(),
      /** Started in safe mode: no extension runs, and only the app's own themes are offered. */
      safeMode: z.boolean(),
    }),
  },
  /** Asks the registry for packages with the plugin keyword. */
  search: {
    input: z.object({ query: z.string().max(200) }),
    output: z.object({ results: z.array(PluginListing) }),
  },
  /**
   * A version's picture (`docs/images/default.png` in the package) as a `data:` address; null
   * if it has none. The package is downloaded for it, and nothing of it is installed.
   */
  image: {
    input: z.object({ name: NpmName, version: z.string().max(100) }),
    output: z.object({ image: z.string().nullable() }),
  },
  /** Downloads and checks a package; nothing is installed until it's confirmed. */
  prepare: {
    input: z.object({
      name: NpmName,
      /** A version, tag or range; the latest without one. */
      version: z.string().max(100).optional(),
    }),
    output: PluginPreview,
  },
  /**
   * Reads and checks a package in a folder on this Mac, for developing one. Confirmed like a
   * download; asked again to reload it.
   */
  prepareFolder: { input: z.object({ path: z.string().min(1).max(4096) }), output: PluginPreview },
  confirm: { input: token, output: z.object({}) },
  cancel: { input: token, output: z.object({}) },
  setEnabled: { input: named.extend({ enabled: z.boolean() }), output: z.object({}) },
  remove: { input: named, output: z.object({}) },
  /** Asks the registry about each installed package, and installs the updates that are safe. */
  checkUpdates: {
    input: z.object({}),
    output: z.object({ updated: z.array(z.string()) }),
  },
}
