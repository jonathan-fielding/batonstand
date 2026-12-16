/**
 * Publishes each package in themes/ and plugins/ whose version npm doesn't have yet, with
 * provenance.
 *
 *   node scripts/publish-plugins.mjs             stage them, to be approved on npm (CI)
 *   node scripts/publish-plugins.mjs --direct    publish at once (a package's first release)
 *   node scripts/publish-plugins.mjs --dry-run   list what would go, and what's in it
 *
 * To release a change, raise the package's version. See plugins/README.md.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REGISTRY = 'https://registry.npmjs.org'
const ROOTS = ['themes', 'plugins'].map((root) => join(import.meta.dirname, '..', root))
const args = new Set(process.argv.slice(2))
const dryRun = args.delete('--dry-run')
const direct = args.delete('--direct')
if (args.size > 0) {
  console.error(`Unknown argument: ${[...args].join(' ')}`)
  process.exit(2)
}

const packages = ROOTS.flatMap((root) =>
  readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name)),
)
  .filter((folder) => existsSync(join(folder, 'package.json')))
  .map((folder) => ({
    folder,
    manifest: JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')),
  }))
  .filter(({ manifest }) => !manifest.private)

// npm refuses provenance whose repository isn't the one building: say so before anything goes.
// biome-ignore lint/suspicious/noUndeclaredEnvVars: run by the workflow, never by Turborepo
const building = process.env.GITHUB_REPOSITORY
if (building) {
  const expected = `git+https://github.com/${building}.git`
  const wrong = packages.filter(({ manifest }) => manifest.repository?.url !== expected)
  if (wrong.length > 0) {
    for (const { manifest } of wrong) {
      console.error(`${manifest.name}: set repository.url to ${expected}`)
    }
    process.exit(1)
  }
}

/** Whether npm already has this version. */
async function published({ name, version }) {
  const response = await fetch(`${REGISTRY}/${name}/${version}`)
  if (response.status === 404) return false
  if (response.ok) return true
  throw new Error(`npm answered ${response.status} about ${name}@${version}`)
}

const failed = []
for (const { folder, manifest } of packages) {
  const id = `${manifest.name}@${manifest.version}`
  if (await published(manifest)) {
    console.log(`${id}: already on npm`)
    continue
  }
  console.log(`${id}: ${dryRun ? 'would be published' : direct ? 'publishing' : 'staging'}`)
  // One with code is built first: npm packs what's there.
  if (manifest.scripts?.build) {
    const built = spawnSync('pnpm', ['run', 'build'], { cwd: folder, stdio: 'inherit' })
    if (built.status !== 0) {
      failed.push(id)
      continue
    }
  }
  const command = dryRun
    ? ['pack', '--dry-run']
    : [...(direct ? ['publish'] : ['stage', 'publish']), '--access', 'public', '--provenance']
  const { status, stderr } = spawnSync('npm', command, {
    cwd: folder,
    stdio: ['inherit', 'inherit', 'pipe'],
    encoding: 'utf8',
  })
  if (stderr) process.stderr.write(stderr)
  // A version staged by an earlier run and still awaiting approval isn't on npm yet, and npm
  // refuses to stage it again. It's waiting for a maintainer, not failing.
  if (status !== 0 && !direct && stderr?.includes('Cannot stage previously published version')) {
    console.log(`${id}: already staged, awaiting approval on npm`)
    continue
  }
  if (status !== 0) failed.push(id)
}

if (failed.length > 0) {
  console.error(`Couldn’t publish: ${failed.join(', ')}`)
  process.exit(1)
}
