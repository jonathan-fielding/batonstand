import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix } from 'node:path'
import {
  describePermission,
  describeZodError,
  ExtensionManifest,
  ExtensionPermissions,
  type InstalledPlugin,
  manifestPermissions,
  NpmName,
  PLUGIN_API_VERSION,
  type PluginListing,
  type PluginPreview,
  ProtocolError,
  type Provenance,
} from '@batonstand/protocol'
import semver from 'semver'
import type { Notices } from '../notices.ts'
import { inspectThemes } from '../themes/service.ts'
import { readFolder } from './folder.ts'
import { createLockfile, type LockEntry } from './lockfile.ts'
import { checkProvenance } from './provenance.ts'
import { refused } from './refused.ts'
import { createRegistry, PackageJson, type VersionDoc, webAddress } from './registry.ts'
import { checkSignature } from './signatures.ts'
import { type PackageFile, readTarball } from './tarball.ts'

/**
 * Installs and updates plugins from npm. A package is downloaded, checked against
 * the registry's checksum and its provenance, and unpacked aside; it's installed only once
 * confirmed. Nothing in it is run: npm is never used, nor are its lifecycle scripts. One being
 * developed is copied from its folder instead, under the same limits, and never updates.
 */

/** How often installed packages are looked at for updates. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000
/** Who a package from a folder is said to be published by. */
const THIS_MAC = 'this Mac'
/** Downloads kept waiting for an answer. */
const MAX_PENDING = 5
/** The picture a package shows of itself. */
const IMAGE_PATH = 'docs/images/default.png'
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Packages downloaded for their pictures at once. */
const IMAGES_AT_ONCE = 4

export interface PluginServiceOptions {
  /** `<data>/plugins`. */
  dir: string
  /** The registry's address. */
  registry: () => string
  requireProvenance: () => boolean
  /** Package names that are the app's own. */
  reserved: () => Promise<Set<string>>
  notices?: Notices
  /** Called once what's installed, or turned on, has changed. */
  onChange?: () => Promise<void>
  /** Told what kind of plugin was installed, updated, removed or switched. */
  onPluginChange?: (event: {
    kind: 'theme' | 'extension'
    action: 'installed' | 'updated' | 'removed' | 'enabled' | 'disabled'
  }) => void
  fetch?: typeof fetch
  now?: () => number
}

/** A package fetched, checked and unpacked aside. */
interface Candidate {
  token: string
  folder: string
  entry: LockEntry
  description: string
  themes: string[]
  /** An extension's pages and commands, by title. */
  adds: string[]
  problems: string[]
}

/** Why a version can't be installed, from what its package.json says; nothing if it can. */
function unfit(doc: PackageJson): string | undefined {
  const kind = doc.batonstand?.kind
  if (kind !== 'theme' && kind !== 'extension') return 'It isn’t a Batonstand plugin.'
  const wanted = doc.engines?.batonstand
  if (typeof wanted !== 'string' || !semver.validRange(wanted)) {
    return 'It doesn’t say which Batonstand it’s for (engines.batonstand).'
  }
  if (!semver.satisfies(PLUGIN_API_VERSION, wanted)) {
    return `It needs plugin version ${wanted}; this app has ${PLUGIN_API_VERSION}.`
  }
  const needs = [
    ...Object.keys(doc.dependencies ?? {}),
    ...Object.keys(doc.optionalDependencies ?? {}),
    ...Object.keys(doc.peerDependencies ?? {}).filter((name) => !name.startsWith('@batonstand/')),
  ]
  if (needs.length > 0 || doc.bundleDependencies || doc.bundledDependencies) {
    return `Plugins must be self-contained; it depends on ${needs.join(', ') || 'bundled packages'}.`
  }
  return kind === 'extension' ? unfitExtension(doc.batonstand) : undefined
}

/** Why an extension's manifest won't do. */
function unfitExtension(manifest: unknown): string | undefined {
  const asked = (manifest as { permissions?: unknown }).permissions
  const known = Object.keys(ExtensionPermissions.shape)
  // Never granted what the app can't describe or hold it to.
  const more = Object.keys(typeof asked === 'object' && asked ? asked : {}).filter(
    (key) => !known.includes(key),
  )
  if (more.length > 0) {
    return `It asks for ${more.join(', ')}, which this version of Batonstand can’t give.`
  }
  const parsed = ExtensionManifest.safeParse(manifest)
  return parsed.success
    ? undefined
    : `Its description can’t be used: ${describeZodError(parsed.error)}`
}

const aKind = { theme: 'a theme', extension: 'an extension' }

/** What an installed version of each kind brings, or why the package can't be used. */
async function contents(folder: string, packed: PackageJson, paths: ReadonlySet<string>) {
  if (packed.batonstand?.kind === 'theme') {
    const found = await inspectThemes(folder).catch(() => {
      throw refused('Its package.json doesn’t describe themes.')
    })
    if (found.themes.length === 0) {
      throw refused(`None of its themes can be read. ${found.problems.join('. ')}`)
    }
    return {
      kind: 'theme' as const,
      themes: found.themes.map((theme) => theme.label),
      adds: [],
      permissions: [],
      problems: found.problems,
    }
  }
  const manifest = ExtensionManifest.parse(packed.batonstand)
  const inside = (path: string) => posix.normalize(path).replace(/\/$/, '')
  if (!paths.has(inside(manifest.main))) {
    throw refused(`Its main file, ${manifest.main}, isn’t in the package.`)
  }
  const { pages, commands, boards, mentions } = manifest.contributes
  const board = new Set(boards.map(({ id }) => id))
  // The app draws boards itself; any other page is the extension's own.
  const own = pages.some((page) => !board.has(page.id))
  if (own && !paths.has(inside(`${manifest.ui}/index.html`))) {
    throw refused(`It has pages, and ${manifest.ui} has no index.html.`)
  }
  return {
    kind: 'extension' as const,
    themes: [],
    adds: [
      ...pages.map((page) => `${board.has(page.id) ? 'Board' : 'Page'}: ${page.title}`),
      ...commands.map((command) => `Command: ${command.title}`),
      ...(mentions.length > 0 ? ['Things to mention after #'] : []),
    ],
    permissions: manifestPermissions(manifest),
    problems: [],
  }
}

/** What differs from the installed version in a way worth asking about. */
function changes(installed: LockEntry, next: LockEntry): string[] {
  const reasons: string[] = []
  if (!installed.folder !== !next.folder) {
    reasons.push(
      next.folder
        ? `The installed version is from npm; this one is from the folder ${next.folder}.`
        : `The installed version is from the folder ${installed.folder}; this one is from npm.`,
    )
  } else if (installed.publisher !== next.publisher) {
    reasons.push(
      `Published by ${next.publisher}; the installed version was published by ${installed.publisher}.`,
    )
  }
  if (installed.provenance && !next.provenance) {
    reasons.push('This version has no provenance; the installed one does.')
  } else if (
    installed.provenance &&
    next.provenance &&
    installed.provenance.repository !== next.provenance.repository
  ) {
    reasons.push(
      `Built from ${next.provenance.repository}; the installed version was built from ${installed.provenance.repository}.`,
    )
  }
  const added = next.permissionsGranted.filter((p) => !installed.permissionsGranted.includes(p))
  if (added.length > 0) {
    reasons.push(`It asks for more: ${added.map(describePermission).join('; ')}.`)
  }
  if (installed.kind !== next.kind) {
    reasons.push(`It was ${aKind[installed.kind]}, and is now ${aKind[next.kind]}.`)
  }
  return reasons
}

export function createPluginService(options: PluginServiceOptions) {
  const { dir, notices } = options
  const now = options.now ?? Date.now
  const registry = createRegistry(options.registry, options.fetch)
  const lockfile = createLockfile(dir)
  const staging = join(dir, '.staging')
  const pending = new Map<string, Candidate>()
  // What was waiting when the app last stopped is gone.
  const cleared = rm(staging, { recursive: true, force: true })

  /** One change to what's installed at a time. */
  let queue: Promise<unknown> = cleared
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => {})
    return next
  }

  const drop = async (candidate: Candidate) => {
    pending.delete(candidate.token)
    await rm(candidate.folder, { recursive: true, force: true })
  }

  /** The version asked for: an exact one, a tag, or the newest in a range. */
  async function resolve(name: string, wanted = 'latest'): Promise<VersionDoc> {
    let version = wanted
    if (!semver.valid(wanted) && semver.validRange(wanted)) {
      const published = await registry.versions(name)
      version = semver.maxSatisfying(published ?? [], wanted) ?? wanted
    }
    const doc = await registry.version(name, version)
    if (!doc) {
      throw new ProtocolError(
        'not_found',
        wanted === 'latest' ? `npm has no package ${name}.` : `npm has no ${name}@${wanted}.`,
      )
    }
    return doc
  }

  /** A version's download, once it matches the registry's checksum. */
  async function download(doc: VersionDoc) {
    const integrity = doc.dist.integrity?.split(/\s+/).find((one) => one.startsWith('sha512-'))
    if (!integrity) throw refused('The registry has no SHA-512 checksum for it.')
    const tarball = await registry.tarball(doc.dist.tarball)
    // npm's own registry must have signed it. A mirror of the user's choosing may sign with its
    // own keys or not at all: if it publishes keys it must sign with them, and if not, it's
    // trusted as the user chose.
    const keys = await registry.keys()
    if (keys === null && registry.isDefault()) {
      throw refused('The registry’s signing keys are missing, so its signatures can’t be checked.')
    }
    if (keys !== null) {
      checkSignature({ name: doc.name, version: doc.version, integrity }, doc.dist.signatures, keys)
    }
    const digest = createHash('sha512').update(tarball).digest()
    if (integrity !== `sha512-${digest.toString('base64')}`) {
      throw refused(
        'The download doesn’t match the registry’s checksum: it was damaged or tampered with.',
      )
    }
    return { integrity, tarball, digest }
  }

  let fetching = 0
  const waiting: (() => void)[] = []
  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    if (fetching >= IMAGES_AT_ONCE) await new Promise<void>((next) => waiting.push(next))
    else fetching++
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else fetching--
    }
  }

  /**
   * A version's picture, kept once fetched: a published version never changes. An empty file
   * says it has none.
   */
  async function image(name: string, version: string): Promise<{ image: string | null }> {
    const key = createHash('sha256').update(`${options.registry()}\n${name}@${version}`)
    const file = join(dir, '.images', `${key.digest('hex')}.png`)
    let data = await readFile(file).catch(() => undefined)
    data ??= await inTurn(async () => {
      const doc = await registry.version(name, version)
      if (!doc) return Buffer.alloc(0)
      const { tarball } = await download(doc)
      const found = readTarball(tarball).find((one) => one.path === IMAGE_PATH)?.data
      const usable =
        found && found.length <= MAX_IMAGE_BYTES && found.subarray(0, PNG.length).equals(PNG)
      // A copy, so the rest of the unpacked package can be let go.
      const kept = Buffer.from(usable ? found : [])
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, kept)
      return kept
    })
    return {
      image: data.length > 0 ? `data:image/png;base64,${data.toString('base64')}` : null,
    }
  }

  /** Refuses a name that belongs to something else. */
  async function free(name: string): Promise<void> {
    // A package's folder takes its name, beside the lockfile.
    if ((await options.reserved()).has(name) || name.startsWith('plugins.lock.')) {
      throw refused(`${name} is one of the app’s own packages.`)
    }
  }

  /** Unpacks a package's files aside, checked, as something that can be installed. */
  async function unpack(
    files: PackageFile[],
    packed: PackageJson,
    description: string,
    from: Pick<LockEntry, 'publisher' | 'repository' | 'provenance' | 'integrity' | 'folder'>,
  ): Promise<Candidate> {
    const token = randomUUID()
    const folder = join(staging, token)
    try {
      for (const file of files) {
        const path = join(folder, file.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, file.data, { flag: 'wx' })
      }
      const found = await contents(folder, packed, new Set(files.map((file) => file.path)))
      return {
        token,
        folder,
        description,
        themes: found.themes,
        adds: found.adds,
        problems: found.problems,
        entry: {
          ...from,
          name: packed.name,
          version: packed.version,
          kind: found.kind,
          permissionsGranted: found.permissions,
          enabled: true,
          installedAt: now(),
          update: null,
          deprecated: typeof packed.deprecated === 'string' ? packed.deprecated : null,
          unpublished: false,
        },
      }
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  }

  /** Downloads and checks a version, and unpacks it aside. */
  async function fetchCandidate(name: string, wanted?: string): Promise<Candidate> {
    await cleared
    await free(name)
    const doc = await resolve(name, wanted)
    const { version } = doc
    if (doc.name !== name || semver.valid(version) !== version) {
      throw refused('The registry described a different package.')
    }
    const wrong = unfit(doc)
    if (wrong) throw refused(wrong)

    const { integrity, tarball, digest } = await download(doc)

    let provenance: Provenance | null = null
    const attested = doc.dist.attestations
    if (attested) {
      provenance = checkProvenance(await registry.attestations(attested.url), {
        name,
        version,
        sha512: digest.toString('hex'),
      })
      if (!provenance && attested.provenance) {
        throw refused('The provenance the registry promises is missing.')
      }
    }
    if (!provenance && options.requireProvenance()) {
      throw refused('It has no provenance, and only packages with it are allowed.')
    }

    const files = readTarball(tarball)
    const manifest = files.find((file) => file.path === 'package.json')
    let packed: VersionDoc | undefined
    try {
      packed = {
        ...JSON.parse(manifest?.data.toString('utf8') ?? ''),
        dist: doc.dist,
      }
    } catch {
      throw refused('The package has no readable package.json.')
    }
    // What's inside is what counts, and it must be what the registry said.
    if (packed?.name !== name || packed.version !== version) {
      throw refused('The download holds a different package from the one asked for.')
    }
    const hidden = unfit(packed)
    if (hidden) throw refused(hidden)

    return unpack(files, { ...packed, deprecated: doc.deprecated }, doc.description ?? '', {
      publisher: doc._npmUser?.name ?? 'unknown',
      repository: webAddress(doc.repository),
      provenance,
      integrity,
      folder: null,
    })
  }

  /** Reads and checks the package in a folder, and copies it aside. */
  async function folderCandidate(path: string): Promise<Candidate> {
    await cleared
    if (!isAbsolute(path)) throw refused('A folder is named by its whole path.')
    if (options.requireProvenance()) {
      throw refused(
        'A folder has no provenance, and only packages with it are allowed (Require provenance).',
      )
    }
    const files = await readFolder(path)
    const manifest = files.find((file) => file.path === 'package.json')
    let parsed: unknown
    try {
      parsed = JSON.parse(manifest?.data.toString('utf8') ?? '')
    } catch {
      throw refused('The folder has no readable package.json.')
    }
    const { data: packed } = PackageJson.safeParse(parsed)
    if (!packed || !NpmName.safeParse(packed.name).success) {
      throw refused('Its package.json needs a name and a version.')
    }
    const { name, version } = packed
    if (semver.valid(version) !== version) {
      throw refused('Its package.json needs a name and a version.')
    }
    await free(name)
    const wrong = unfit(packed)
    if (wrong) throw refused(wrong)
    return unpack(files, packed, String(packed.description ?? ''), {
      publisher: THIS_MAC,
      repository: webAddress(packed.repository),
      provenance: null,
      integrity: '',
      folder: path,
    })
  }

  /** Moves a checked package into place. Call alone. */
  async function install(candidate: Candidate): Promise<void> {
    const { entry } = candidate
    const home = join(dir, entry.name)
    const target = join(home, entry.version)
    const lock = await lockfile.read()
    const installed = lock.plugins.find((p) => p.name === entry.name)
    await rm(target, { recursive: true, force: true })
    await mkdir(home, { recursive: true })
    await rename(candidate.folder, target)
    await lockfile.write({
      ...lock,
      checkedAt: lock.checkedAt ?? now(),
      plugins: [
        ...lock.plugins.filter((p) => p.name !== entry.name),
        // Turned off stays off, unless it was the registry that turned it off.
        {
          ...entry,
          installedAt: now(),
          enabled: installed && !installed.unpublished ? installed.enabled : true,
        },
      ].sort((a, b) => a.name.localeCompare(b.name)),
    })
    // The version it replaces, once nothing points at it.
    if (installed && installed.version !== entry.version) {
      await rm(join(home, installed.version), { recursive: true, force: true })
    }
    pending.delete(candidate.token)
    options.onPluginChange?.({
      kind: entry.kind,
      action: installed ? 'updated' : 'installed',
    })
  }

  const shown = (entry: LockEntry): InstalledPlugin => ({
    name: entry.name,
    version: entry.version,
    kind: entry.kind,
    publisher: entry.publisher,
    provenance: entry.provenance,
    repository: entry.repository,
    permissionsGranted: entry.permissionsGranted,
    enabled: entry.enabled,
    update: entry.update,
    deprecated: entry.deprecated,
    unpublished: entry.unpublished,
    folder: entry.folder,
  })

  async function change(name: string, to: (entry: LockEntry) => LockEntry | null) {
    const lock = await lockfile.read()
    if (!lock.plugins.some((p) => p.name === name)) {
      throw new ProtocolError('not_found', `${name} isn’t installed.`)
    }
    await lockfile.write({
      ...lock,
      plugins: lock.plugins.flatMap((p) => (p.name === name ? (to(p) ?? []) : p)),
    })
  }

  /** Says what's installed has changed, once the change is done and out of the queue. */
  const told = async <T>(change: Promise<T>): Promise<T> => {
    try {
      return await change
    } finally {
      await options.onChange?.()
    }
  }

  /** Asks about one installed package, and installs a newer version if nothing needs asking. */
  async function checkOne(entry: LockEntry): Promise<{ entry?: LockEntry; updated?: string }> {
    // One from a folder isn't npm's to know of.
    if (entry.folder) return {}
    const [current, latest] = await Promise.all([
      registry.version(entry.name, entry.version),
      registry.version(entry.name, 'latest'),
    ])
    const checked: LockEntry = {
      ...entry,
      update: null,
      deprecated: typeof current?.deprecated === 'string' ? current.deprecated : null,
      unpublished: !current,
    }
    const newer = latest && semver.valid(latest.version) && semver.gt(latest.version, entry.version)
    if (newer && !unfit(latest)) {
      let candidate: Candidate | undefined
      try {
        candidate = await fetchCandidate(entry.name, latest.version)
        const reasons = changes(entry, candidate.entry)
        if (reasons.length === 0) {
          await install(candidate)
          notices?.post({
            tone: 'success',
            text: `Updated ${entry.name} to ${latest.version}.`,
            plugins: true,
          })
          return { updated: entry.name }
        }
        checked.update = { version: latest.version, reasons }
      } catch (error) {
        if (!(error instanceof ProtocolError) || error.code !== 'plugin_refused') throw error
        notices?.post({
          tone: 'warning',
          text: `Couldn’t update ${entry.name} to ${latest.version}. ${error.message}`,
        })
      } finally {
        if (candidate) await drop(candidate)
      }
    }
    if (checked.unpublished && !entry.unpublished) {
      checked.enabled = false
      notices?.post({
        tone: 'warning',
        text: `${entry.name} ${entry.version} is no longer on npm, so it’s been turned off.`,
        plugins: true,
      })
    }
    return { entry: checked }
  }

  /** Keeps a checked package until it's confirmed, and says what it is. */
  async function preview(candidate: Candidate): Promise<PluginPreview> {
    pending.set(candidate.token, candidate)
    for (const old of [...pending.values()].slice(0, -MAX_PENDING)) await drop(old)
    const { entry } = candidate
    const installed = (await alone(lockfile.read)).plugins.find((p) => p.name === entry.name)
    return {
      token: candidate.token,
      name: entry.name,
      version: entry.version,
      description: candidate.description,
      publisher: entry.publisher,
      repository: entry.repository,
      provenance: entry.provenance,
      kind: entry.kind,
      folder: entry.folder,
      themes: candidate.themes,
      permissions: entry.permissionsGranted,
      adds: candidate.adds,
      replaces: installed?.version ?? null,
      warnings: [
        ...(installed ? changes(installed, entry) : []),
        ...(entry.deprecated ? [`Its publisher has deprecated it: ${entry.deprecated}`] : []),
        ...candidate.problems,
      ],
    }
  }

  const checkAll = () =>
    alone(async () => {
      const updated: string[] = []
      for (const installed of (await lockfile.read()).plugins) {
        const result = await checkOne(installed)
        if (result.updated) updated.push(result.updated)
        const { entry } = result
        if (entry) await change(entry.name, () => entry)
      }
      await lockfile.write({ ...(await lockfile.read()), checkedAt: now() })
      return { updated }
    })
  const checkUpdates = () => told(checkAll())

  return {
    async list() {
      const lock = await alone(lockfile.read)
      return { plugins: lock.plugins.map(shown), checkedAt: lock.checkedAt }
    },
    /** The folders of the installed themes that are turned on. */
    async themeFolders(): Promise<string[]> {
      const lock = await alone(lockfile.read)
      return lock.plugins
        .filter((p) => p.enabled && p.kind === 'theme')
        .map((p) => join(dir, p.name, p.version))
    },
    /** The installed extensions that are turned on. */
    async extensions() {
      const lock = await alone(lockfile.read)
      return lock.plugins
        .filter((p) => p.enabled && p.kind === 'extension')
        .map(({ name, version, permissionsGranted, installedAt }) => ({
          name,
          version,
          permissionsGranted,
          installedAt,
          folder: join(dir, name, version),
        }))
    },
    async search(query: string): Promise<{ results: PluginListing[] }> {
      const found = await registry.search(query)
      const listings = await Promise.all(
        found.map(async ({ package: { name, version }, downloads }) => {
          if (!NpmName.safeParse(name).success) return []
          // Search says little; the version's own description says the rest.
          const doc = await registry.version(name, version)
          if (!doc) return []
          const kind = doc.batonstand?.kind
          return [
            {
              name,
              version,
              description: doc.description ?? '',
              publisher: doc._npmUser?.name ?? 'unknown',
              weeklyDownloads: downloads ? Math.max(0, Math.round(downloads.weekly)) : null,
              repository: webAddress(doc.repository),
              hasProvenance: Boolean(doc.dist.attestations?.provenance),
              kind: kind === 'theme' || kind === 'extension' ? kind : null,
            } satisfies PluginListing,
          ]
        }),
      )
      return { results: listings.flat() }
    },
    image,
    prepare: async (name: string, version?: string) => preview(await fetchCandidate(name, version)),
    prepareFolder: async (path: string) => preview(await folderCandidate(path)),
    confirm: (token: string) =>
      told(
        alone(async () => {
          const candidate = pending.get(token)
          if (!candidate) {
            throw new ProtocolError('not_found', 'That download is gone. Start the install again.')
          }
          await install(candidate)
        }),
      ),
    async cancel(token: string) {
      const candidate = pending.get(token)
      if (candidate) await drop(candidate)
    },
    setEnabled: (name: string, enabled: boolean) =>
      told(
        alone(async () => {
          let switched: LockEntry | undefined
          await change(name, (entry) => {
            if (entry.enabled !== enabled) switched = entry
            return { ...entry, enabled }
          })
          if (switched) {
            const action = enabled ? 'enabled' : 'disabled'
            options.onPluginChange?.({ kind: switched.kind, action })
          }
        }),
      ),
    remove: (name: string) =>
      told(
        alone(async () => {
          let removed: LockEntry | undefined
          await change(name, (entry) => {
            removed = entry
            return null
          })
          if (removed) options.onPluginChange?.({ kind: removed.kind, action: 'removed' })
          // The name was checked when it was installed, and again as the lockfile was read.
          await rm(join(dir, name), { recursive: true, force: true })
        }),
      ),
    checkUpdates,
    /** Looks for updates if it's been a day and there's anything installed. */
    async checkIfDue(): Promise<void> {
      const { plugins, checkedAt } = await alone(lockfile.read)
      if (plugins.length === 0) return
      if (checkedAt !== null && now() - checkedAt < CHECK_EVERY_MS) return
      await checkUpdates()
    },
  }
}

export type PluginService = ReturnType<typeof createPluginService>
