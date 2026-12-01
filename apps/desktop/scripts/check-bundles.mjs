// Parses the built main-process bundles with Node, so syntax errors that only show up at load time
// (such as two `require` declarations from bundler shims) fail the build instead of the app.
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const outMain = join(import.meta.dirname, '..', 'out', 'main')
const files = readdirSync(outMain, { recursive: true, encoding: 'utf8' }).filter((f) =>
  f.endsWith('.js'),
)
for (const file of files)
  execFileSync(process.execPath, ['--check', join(outMain, file)], { stdio: 'inherit' })
console.log(`checked ${files.length} main-process bundles`)
