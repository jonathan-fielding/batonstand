import { describe, expect, it } from 'vitest'
import {
  chooseDownload,
  compareVersions,
  type GitHubRelease,
  newestRelease,
  type UpdateManifest,
} from './update-releases.ts'

const SHA = 'a'.repeat(64)

const release = (tag: string, extra: Partial<GitHubRelease> = {}): GitHubRelease => ({
  tag_name: tag,
  html_url: `https://github.com/o/r/releases/tag/${tag}`,
  body: 'notes',
  draft: false,
  prerelease: false,
  assets: [
    {
      name: `Batonstand-${tag.slice(1)}-arm64.zip`,
      size: 10,
      browser_download_url: `https://example.test/${tag}.zip`,
      digest: `sha256:${SHA}`,
    },
  ],
  ...extra,
})

const manifest = (version: string, extra: Partial<UpdateManifest['files'][number]> = {}) => ({
  version,
  files: [{ name: `Batonstand-${version}-arm64.zip`, size: 10, sha256: SHA, ...extra }],
})

describe('compareVersions', () => {
  it.each([
    ['1.0.0', '0.9.9', 1],
    ['0.4.0', '0.4.0', 0],
    ['v0.10.0', '0.9.0', 1],
    ['1.0.0-beta.1', '1.0.0', -1],
    ['1.0.0-beta.2', '1.0.0-beta.10', -1],
    ['1.0.0-alpha', '1.0.0-beta', -1],
    ['1.0.0-1', '1.0.0-alpha', -1],
    ['1.0.0-beta', '1.0.0-beta.1', -1],
  ])('%s against %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign)
    expect(Math.sign(compareVersions(b, a))).toBe(-sign || 0)
  })
})

describe('newestRelease', () => {
  const list = [
    release('v0.5.0'),
    release('v0.6.0-beta.1', { prerelease: true }),
    release('v0.7.0', { draft: true }),
    release('not-a-version'),
    release('v0.3.0'),
  ]

  it('takes the newest release on stable, never a draft or pre-release', () => {
    expect(newestRelease(list, '0.4.0', 'stable')?.tag_name).toBe('v0.5.0')
  })

  it('takes pre-releases too on beta', () => {
    expect(newestRelease(list, '0.4.0', 'beta')?.tag_name).toBe('v0.6.0-beta.1')
  })

  it('finds nothing when the running version is the newest', () => {
    expect(newestRelease(list, '0.5.0', 'stable')).toBeUndefined()
  })

  it('offers the release over the beta of it that is running', () => {
    expect(newestRelease([release('v0.6.0')], '0.6.0-beta.1', 'beta')?.tag_name).toBe('v0.6.0')
  })
})

describe('chooseDownload', () => {
  it('picks the zip for the Mac, as the manifest describes it', () => {
    expect(chooseDownload(release('v0.5.0'), manifest('0.5.0'), 'arm64')).toEqual({
      name: 'Batonstand-0.5.0-arm64.zip',
      url: 'https://example.test/v0.5.0.zip',
      size: 10,
      sha256: SHA,
    })
  })

  it('refuses a release with no zip for this Mac', () => {
    expect(() => chooseDownload(release('v0.5.0'), manifest('0.5.0'), 'x64')).toThrow(
      'has no Batonstand-0.5.0-x64.zip',
    )
  })

  it('refuses a manifest for another version', () => {
    expect(() => chooseDownload(release('v0.5.0'), manifest('0.4.0'), 'arm64')).toThrow(
      'manifest is for 0.4.0',
    )
  })

  it('refuses when the manifest and GitHub disagree', () => {
    expect(() =>
      chooseDownload(release('v0.5.0'), manifest('0.5.0', { size: 11 }), 'arm64'),
    ).toThrow('size')
    expect(() =>
      chooseDownload(release('v0.5.0'), manifest('0.5.0', { sha256: 'b'.repeat(64) }), 'arm64'),
    ).toThrow('SHA-256')
  })
})
