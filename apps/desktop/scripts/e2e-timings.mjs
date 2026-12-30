#!/usr/bin/env node
/**
 * Brings e2e/timings.json up to date from a CI run's end-to-end shards, so `--shard` keeps
 * splitting the files evenly: `node scripts/e2e-timings.mjs <run id>` (the number in the run's
 * address). Needs the GitHub CLI, signed in. Files no longer there are dropped.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const run = process.argv[2]
if (!run || !/^\d+$/.test(run)) {
  console.error('Usage: node scripts/e2e-timings.mjs <run id>')
  process.exit(1)
}

const appDir = join(import.meta.dirname, '..')
const timingsPath = join(appDir, 'e2e/timings.json')
const work = mkdtempSync(join(tmpdir(), 'baton-e2e-timings-'))
try {
  execFileSync('gh', ['run', 'download', run, '--pattern', 'e2e-timings-*', '--dir', work], {
    stdio: 'inherit',
  })
  const timings = existsSync(timingsPath) ? JSON.parse(readFileSync(timingsPath, 'utf8')) : {}
  for (const file of readdirSync(work, { recursive: true }).map(String)) {
    if (file.endsWith('.json'))
      Object.assign(timings, JSON.parse(readFileSync(join(work, file), 'utf8')))
  }
  const kept = Object.fromEntries(
    Object.entries(timings)
      .filter(([file]) => existsSync(join(appDir, file)))
      .sort(([a], [b]) => a.localeCompare(b)),
  )
  writeFileSync(timingsPath, `${JSON.stringify(kept, null, 2)}\n`)
  console.log(`e2e/timings.json: ${Object.keys(kept).length} files`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
