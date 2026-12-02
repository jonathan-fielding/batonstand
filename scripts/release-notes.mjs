/**
 * Prints one version's section of a changelog, for a release's notes.
 *
 *   node scripts/release-notes.mjs 0.4.0 [apps/desktop/CHANGELOG.md]
 */
import { readFileSync } from 'node:fs'

const [version, file = 'apps/desktop/CHANGELOG.md'] = process.argv.slice(2)
if (!version) {
  console.error('Usage: node scripts/release-notes.mjs <version> [changelog]')
  process.exit(2)
}

const lines = readFileSync(file, 'utf8').split('\n')
/** `## 0.4.0`, or the older `## [0.4.0](link) (date)`. */
const heading = (line) => /^## /.test(line)
const mine = (line) =>
  heading(line) &&
  new RegExp(
    `^## \\[?${version.replaceAll('.', '\\.')}[\\]\\s]|^## \\[?${version.replaceAll('.', '\\.')}$`,
  ).test(line)

const start = lines.findIndex(mine)
if (start === -1) {
  console.error(`${file} has no section for ${version}.`)
  process.exit(1)
}
const end = lines.findIndex((line, index) => index > start && heading(line))
const section = lines
  .slice(start + 1, end === -1 ? undefined : end)
  .join('\n')
  .trim()
console.log(section)
