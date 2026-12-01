// Runs the end-to-end tests. In CI, a file that fails is run once more: now and then a virtual
// Mac is too slow for one of its tests. A file that fails both times fails the run.
//
// Takes what `vitest run` takes: file filters and options such as `--shard=1/2`.
import { relative } from 'node:path'
import { parseCLI, startVitest } from 'vitest/node'

const { filter, options } = parseCLI(['vitest', ...process.argv.slice(2)])

/** Runs the files that match, and says which failed. */
async function run(files, chosen) {
  const vitest = await startVitest(files, {
    config: 'vitest.e2e.config.ts',
    ...chosen,
    watch: false,
  })
  const failed = vitest.state
    .getTestModules()
    .filter((module) => !module.ok())
    .map((module) => module.moduleId)
  // Errors that belong to no test: running a file again wouldn't answer for them.
  const stray = vitest.state.getUnhandledErrors().length > 0
  await vitest.close()
  return { failed, stray }
}

const first = await run(filter, options)

if (process.env.CI && first.failed.length > 0 && !first.stray) {
  for (const file of first.failed) {
    // Shown on the run's page, so that a test which often needs this gets noticed.
    console.log(`::warning title=End-to-end test run again::${relative('.', file)} failed once`)
  }
  process.exitCode = 0
  // These files, whichever shard they came from.
  const { shard: _, ...rest } = options
  await run(first.failed, rest)
}
