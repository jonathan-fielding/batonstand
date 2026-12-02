/**
 * Writes a release's `latest-mac.json`: each file's name, size and SHA-256. The app's updater
 * downloads the zip for its Mac and won't install it unless it matches.
 *
 *   node scripts/update-manifest.mjs <version> [apps/desktop/release]
 *
 * Run it after signing, notarising and stapling, so the hashes are of the files uploaded.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [version, dir = 'apps/desktop/release'] = process.argv.slice(2)
if (!version) {
  console.error('Usage: node scripts/update-manifest.mjs <version> [release folder]')
  process.exit(2)
}

const prefix = `Batonstand-${version}-`
const names = readdirSync(dir)
  .filter((name) => name.startsWith(prefix) && /\.(zip|dmg)$/.test(name))
  .sort()
if (!names.some((name) => name.endsWith('.zip'))) {
  console.error(`${dir} has no ${prefix}*.zip for the updater.`)
  process.exit(1)
}

const files = names.map((name) => {
  const path = join(dir, name)
  return {
    name,
    size: statSync(path).size,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
  }
})
const manifest = join(dir, 'latest-mac.json')
writeFileSync(manifest, `${JSON.stringify({ version, files }, null, 2)}\n`)
console.log(`Wrote ${manifest}:`)
for (const file of files) console.log(`  ${file.name}  ${file.size} bytes  ${file.sha256}`)
