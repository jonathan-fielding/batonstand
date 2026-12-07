import { execFileSync } from 'node:child_process'
import type { BuildResult, Configuration } from 'electron-builder'

/**
 * Packaging. Two kinds of build:
 * - default: ad-hoc signed, for running locally, the e2e tests and CI once merged;
 * - release (BATON_RELEASE=1, CI on version tags): signed with the Developer ID certificate from
 *   CSC_LINK / CSC_KEY_PASSWORD, hardened runtime, and notarised with the App Store Connect API
 *   key (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER): the app, then the DMG it's in.
 * Apple Silicon (arm64) only.
 */
const release = process.env.BATON_RELEASE === '1'

if (release && !process.env.CSC_LINK && !process.env.CSC_NAME) {
  // Never ship an ad-hoc signed build by accident.
  throw new Error('BATON_RELEASE=1 needs a Developer ID certificate in CSC_LINK (or CSC_NAME)')
}

/**
 * electron-builder notarises the app but not the disk image it puts it in, which is what's
 * downloaded: this has Apple check each one, and staples the ticket to it.
 */
function notarizeDiskImages({ artifactPaths }: BuildResult): string[] {
  const { APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER } = process.env
  if (!APPLE_API_KEY || !APPLE_API_KEY_ID || !APPLE_API_ISSUER) {
    throw new Error('Notarising needs APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER')
  }
  const key = ['--key', APPLE_API_KEY, '--key-id', APPLE_API_KEY_ID, '--issuer', APPLE_API_ISSUER]
  const notarytool = (...args: string[]) =>
    execFileSync('xcrun', ['notarytool', ...args, ...key], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  for (const image of artifactPaths.filter((path) => path.endsWith('.dmg'))) {
    console.log(`Notarising ${image}`)
    const answer = notarytool('submit', image, '--wait', '--output-format', 'json')
    const { id, status } = JSON.parse(answer) as { id: string; status: string }
    if (status !== 'Accepted') {
      // Apple's reasons.
      console.error(notarytool('log', id))
      throw new Error(`Apple didn't accept ${image}: ${status}`)
    }
    execFileSync('xcrun', ['stapler', 'staple', image], { stdio: 'inherit' })
  }
  // Nothing new to publish.
  return []
}

const config: Configuration = {
  appId: 'dev.batonstand.app',
  productName: 'Batonstand',
  directories: { output: 'release', buildResources: 'build' },
  files: [
    'out/**',
    'package.json',
    // better-sqlite3 ships Node-API prebuilds for every platform, plus its C sources.
    '!node_modules/better-sqlite3/{deps,src,binding.gyp}',
    '!node_modules/better-sqlite3/prebuilds/{win32,linux,darwin-x64}*',
    // node-pty ships prebuilt binaries for macOS and Windows, plus its sources.
    '!node_modules/node-pty/{deps,src,scripts,third_party,typings,binding.gyp}',
    '!node_modules/node-pty/prebuilds/{win32,darwin-x64}*',
  ],
  // Bundled tools (rg, gh, helpers) live in the repo's resources/ folder, outside app.asar.
  // electron-builder signs every binary inside the app, these included. `gh` and `rg` are
  // fetched by scripts/fetch-*.mjs.
  extraResources: [
    // The bundled code font's licence has to ship with it.
    { from: 'src/renderer/src/fonts/fira-code/LICENSE', to: 'licenses/fira-code-LICENSE' },
    // The built-in themes, as packages like any other.
    { from: 'themes', to: 'themes' },
    { from: '../../resources', to: 'bin', filter: ['**/*', '!.gitkeep', '!gh/**', '!rg/**'] },
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholder
    { from: '../../resources/gh/${arch}', to: 'bin', filter: ['gh', 'gh-LICENSE'] },
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholder
    { from: '../../resources/rg/${arch}', to: 'bin', filter: ['rg', 'rg-LICENSE'] },
  ],
  asar: true,
  // Programs the app runs must be real files: node-pty starts shells through its spawn-helper.
  asarUnpack: ['node_modules/node-pty/prebuilds/**'],
  // Native modules are Node-API prebuilds that load in Electron as they are: no @electron/rebuild.
  npmRebuild: false,
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: 'public.app-category.developer-tools',
    target: [
      { target: 'dmg', arch: ['arm64'] },
      { target: 'zip', arch: ['arm64'] },
    ],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own placeholders
    artifactName: '${productName}-${version}-${arch}.${ext}',
    // Ad-hoc ('-') unless releasing; then electron-builder finds the identity from CSC_LINK.
    ...(release ? {} : { identity: '-' }),
    // The hardened runtime needs a real identity: with ad-hoc signing it rejects Electron's own
    // pre-signed frameworks.
    hardenedRuntime: release,
    notarize: release,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
  },
  dmg: { writeUpdateInfo: false, sign: release },
  ...(release && { afterAllArtifactBuild: notarizeDiskImages }),
  // Releases are uploaded by the release workflow, as a draft.
  publish: null,
}

export default config
