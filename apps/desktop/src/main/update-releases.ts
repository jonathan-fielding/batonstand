import type { UpdateChannel, UpdateRelease } from '@batonstand/protocol'
import { z } from 'zod'

/**
 * Reading GitHub Releases for the updater: which release is newer, which of its files is this
 * Mac's, and what that file should hash to. No network here.
 */

/** The parts of a release GitHub's API returns that the updater reads. */
export const GitHubRelease = z.object({
  tag_name: z.string(),
  html_url: z.string(),
  body: z.string().nullable().optional(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      name: z.string(),
      size: z.number(),
      browser_download_url: z.string(),
      /** `sha256:<hex>`, which GitHub works out on upload; older releases have none. */
      digest: z.string().nullable().optional(),
    }),
  ),
})
export type GitHubRelease = z.infer<typeof GitHubRelease>

/** The manifest each release carries: every file's size and SHA-256. */
export const MANIFEST_NAME = 'latest-mac.json'
export const UpdateManifest = z.object({
  version: z.string(),
  files: z.array(
    z.object({
      name: z.string(),
      size: z.int().nonnegative(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
})
export type UpdateManifest = z.infer<typeof UpdateManifest>

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

interface Version {
  core: [number, number, number]
  pre: string[]
}

function parseVersion(text: string): Version | undefined {
  const match = SEMVER.exec(text.trim())
  if (!match) return undefined
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

/** A tag's version without its `v`, or undefined when it isn't semver. */
export function versionOf(tag: string): string | undefined {
  return parseVersion(tag) ? tag.trim().replace(/^v/, '') : undefined
}

/** Compares two semver versions the semver way: below 0 when `a` is older. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) throw new Error(`Not a version: ${x ? b : a}`)
  for (let i = 0; i < 3; i++) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0)
    if (diff !== 0) return diff
  }
  // A pre-release comes before the release itself.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) {
      const diff = Number(p) - Number(q)
      if (diff !== 0) return diff
    } else if (pn !== qn) {
      // Numbers come before words.
      return pn ? -1 : 1
    } else if (p !== q) {
      return p < q ? -1 : 1
    }
  }
  return 0
}

/**
 * The release to offer from what GitHub listed, or undefined when none is newer than
 * `current`. Drafts never count; pre-releases only on the beta channel.
 */
export function newestRelease(
  releases: GitHubRelease[],
  current: string,
  channel: UpdateChannel,
): GitHubRelease | undefined {
  let best: { release: GitHubRelease; version: string } | undefined
  for (const release of releases) {
    if (release.draft || (release.prerelease && channel !== 'beta')) continue
    const version = versionOf(release.tag_name)
    if (!version) continue
    if (compareVersions(version, current) <= 0) continue
    if (!best || compareVersions(version, best.version) > 0) best = { release, version }
  }
  return best?.release
}

/** What the window shows of a release. */
export function describeRelease(release: GitHubRelease): UpdateRelease {
  return {
    version: versionOf(release.tag_name) ?? release.tag_name,
    notes: release.body ?? '',
    url: release.html_url,
    prerelease: release.prerelease,
  }
}

/** The file the updater installs from: the app, zipped, for this Mac's architecture. */
export function updateFileName(version: string, arch: string): string {
  return `Batonstand-${version}-${arch}.zip`
}

/** Where to download the update from, and what it must be. */
export interface UpdateDownload {
  name: string
  url: string
  size: number
  sha256: string
}

/**
 * The zip for `arch` in a release, checked against its manifest (and GitHub's own digest, where
 * there is one): they must agree. Throws, saying why, when the release can't be trusted.
 */
export function chooseDownload(
  release: GitHubRelease,
  manifest: UpdateManifest,
  arch: string,
): UpdateDownload {
  const version = versionOf(release.tag_name)
  if (!version) throw new Error(`The release’s tag isn’t a version: ${release.tag_name}`)
  if (manifest.version !== version) {
    throw new Error(`The release’s manifest is for ${manifest.version}, not ${version}`)
  }
  const name = updateFileName(version, arch)
  const asset = release.assets.find((one) => one.name === name)
  if (!asset) throw new Error(`The release has no ${name}`)
  const listed = manifest.files.find((one) => one.name === name)
  if (!listed) throw new Error(`The release’s manifest doesn’t list ${name}`)
  if (listed.size !== asset.size) throw new Error(`${name}’s size isn’t what the manifest says`)
  const digest = asset.digest?.match(/^sha256:([0-9a-f]{64})$/)?.[1]
  if (digest && digest !== listed.sha256) {
    throw new Error(`${name}’s SHA-256 on GitHub isn’t what the manifest says`)
  }
  return { name, url: asset.browser_download_url, size: listed.size, sha256: listed.sha256 }
}
