// Fails unless the packaged app has the fuses the app requires.
// Usage: node scripts/verify-fuses.mjs [path/to/Batonstand.app]
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { checkFuses } from './fuses.mjs'

function findApp() {
  const release = join(import.meta.dirname, '..', 'release')
  for (const dir of readdirSync(release)) {
    if (!dir.startsWith('mac')) continue
    const app = readdirSync(join(release, dir)).find((name) => name.endsWith('.app'))
    if (app) return join(release, dir, app)
  }
  throw new Error(`No packaged .app under ${release}; run \`pnpm package:dir\` first`)
}

const appPath = process.argv[2] ?? findApp()
const { ok, lines } = await checkFuses(appPath)
console.log([...lines, appPath].join('\n'))
process.exit(ok ? 0 : 1)
