// Builds what the chosen files need, then runs the end-to-end tests. In CI, a file that fails is
// run once more: now and then a virtual Mac is too slow for one of its tests. A file that fails
// both times fails the run.
//
// Takes what `vitest run` takes: file filters and options such as `--shard=1/4`. A shard here is
// cut by how long each file took (e2e/timings.json), not by vitest's hash of the file names, so the
// shards in CI finish at about the same time. `node scripts/e2e-timings.mjs <run id>` brings
// timings.json up to date from a CI run.
//
// Every file needs the debug build; only those that name APP_PATHS.release need the release one
// as well. BATON_E2E_NO_BUILD=1 skips building, to run the tests again against the last build.
// BATON_E2E_TIMINGS=<file> writes how long each file took there.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseCLI, startVitest } from 'vitest/node'

const appDir = join(import.meta.dirname, '..')
const e2eDir = join(appDir, 'e2e')
const timingsPath = join(e2eDir, 'timings.json')

const { filter, options } = parseCLI(['vitest', ...process.argv.slice(2)])
const { shard, ...rest } = options

/** Every end-to-end file, as `e2e/name.e2e.ts`. */
const all = readdirSync(e2eDir, { recursive: true })
  .map(String)
  .filter((name) => name.endsWith('.e2e.ts'))
  .map((name) => `e2e/${name}`)
  .sort()

/** As vitest takes filters: any part of the path. */
const wanted = all.filter(
  (file) => filter.length === 0 || filter.some((part) => join(appDir, file).includes(part)),
)

/** Splits the files `count` ways by how long they took: the longest first, each to the shortest shard. */
function cut(files, index, count) {
  const timings = existsSync(timingsPath) ? JSON.parse(readFileSync(timingsPath, 'utf8')) : {}
  const known = Object.values(timings)
  // A new file counts as an average one until a CI run times it.
  const average = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1
  const took = (file) => timings[file] ?? average
  const shards = Array.from({ length: count }, () => ({ files: [], total: 0 }))
  for (const file of [...files].sort((a, b) => took(b) - took(a) || a.localeCompare(b))) {
    const lightest = shards.reduce((a, b) => (b.total < a.total ? b : a))
    lightest.files.push(file)
    lightest.total += took(file)
  }
  const chosen = shards[index - 1]
  console.log(
    `shard ${index} of ${count}: ${chosen.files.length} files, about ${Math.round(chosen.total / 1000)}s`,
  )
  return chosen.files
}

let files = wanted
if (shard) {
  const [index, count] = String(shard).split('/').map(Number)
  if (!(index >= 1 && index <= count)) throw new Error(`--shard=${shard}: expected <index>/<count>`)
  files = cut(wanted, index, count)
}
if (files.length === 0) {
  console.log('No end-to-end files to run.')
  process.exit(filter.length > 0 && !shard ? 1 : 0)
}

if (process.env.BATON_E2E_NO_BUILD !== '1') {
  const pnpm = (script) => execFileSync('pnpm', [script], { cwd: appDir, stdio: 'inherit' })
  if (
    files.some((file) => readFileSync(join(appDir, file), 'utf8').includes('APP_PATHS.release'))
  ) {
    pnpm('package:dir')
  }
  pnpm('package:debug')
}

/** How long each file took, in milliseconds. */
const timings = {}

/** Runs the files, and says which failed. */
async function run(chosen) {
  const vitest = await startVitest(
    chosen.map((file) => join(appDir, file)),
    { config: 'vitest.e2e.config.ts', ...rest, watch: false },
  )
  const modules = vitest.state.getTestModules()
  for (const module of modules) {
    // A file run again keeps its first time.
    timings[relative(appDir, module.moduleId)] ??= Math.round(module.diagnostic().duration)
  }
  const failed = modules.filter((module) => !module.ok()).map((module) => module.moduleId)
  // Errors that belong to no test: running a file again wouldn't answer for them.
  const stray = vitest.state.getUnhandledErrors().length > 0
  await vitest.close()
  return { failed, stray }
}

const first = await run(files)

if (process.env.CI && first.failed.length > 0 && !first.stray) {
  for (const file of first.failed) {
    // Shown on the run's page, so that a test which often needs this gets noticed.
    console.log(`::warning title=End-to-end test run again::${relative('.', file)} failed once`)
  }
  process.exitCode = 0
  await run(first.failed.map((file) => relative(appDir, file)))
}

if (process.env.BATON_E2E_TIMINGS) {
  writeFileSync(process.env.BATON_E2E_TIMINGS, `${JSON.stringify(timings, null, 2)}\n`)
}
