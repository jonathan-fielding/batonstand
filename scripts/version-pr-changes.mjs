/**
 * Says whether a "Version packages" pull request changes only what changesets itself writes: it
 * uses up changeset files, adds to changelogs, and raises the `version` of packages. Anything
 * else (code, workflows, other package.json fields, the lockfile) is not that.
 *
 *   node scripts/version-pr-changes.mjs <base> <head>     prints what's out of place, if anything
 *
 * Exits 0 when the changes are only changesets', 1 when they aren't.
 */
import { execFileSync } from 'node:child_process'

const [base, head] = process.argv.slice(2)
if (!base || !head) {
  console.error('Usage: node scripts/version-pr-changes.mjs <base> <head>')
  process.exit(2)
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const show = (ref, file) => {
  try {
    return git('show', `${ref}:${file}`)
  } catch {
    return undefined
  }
}

/** A package.json's content without its version. */
function withoutVersion(text) {
  const { version: _, ...rest } = JSON.parse(text)
  return JSON.stringify(rest)
}

const problems = []
const changes = git('diff', '--name-status', '--no-renames', `${base}...${head}`)
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [status, ...path] = line.split('\t')
    return { status: status ?? '', file: path.join('\t') }
  })

for (const { status, file } of changes) {
  if (/^\.changeset\/[^/]+\.md$/.test(file) && file !== '.changeset/README.md') {
    // A changeset is used up: deleted.
    if (status !== 'D') problems.push(`${file}: changesets only delete these (${status})`)
  } else if (/(^|\/)CHANGELOG\.md$/.test(file)) {
    if (status !== 'A' && status !== 'M') problems.push(`${file}: ${status}`)
  } else if (/(^|\/)package\.json$/.test(file)) {
    const before = show(base, file)
    const after = show(head, file)
    if (status !== 'M' || before === undefined || after === undefined) {
      problems.push(`${file}: ${status}`)
    } else if (withoutVersion(before) !== withoutVersion(after)) {
      problems.push(`${file}: more than its version changed`)
    }
  } else {
    problems.push(`${file}: not a file changesets writes`)
  }
}

if (changes.length === 0) problems.push('no changes')
if (problems.length > 0) {
  console.log(problems.join('\n'))
  process.exit(1)
}
console.log(`Only changesets' own changes: ${changes.length} files.`)
