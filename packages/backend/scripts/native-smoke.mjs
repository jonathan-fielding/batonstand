// Exercises each native module the backend uses, for real: SQLite, a shell in a pty, and a file
// watcher event. Prints one JSON line. Run under plain Node and under Electron's Node (the
// native-modules test does both) to catch ABI or packaging problems.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import watcher from '@parcel/watcher'
import Database from 'better-sqlite3'
import pty from 'node-pty'

const withTimeout = (promise, ms, what) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
  ])

process.on('unhandledRejection', (error) => {
  console.error(`native smoke test failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})

const result = {
  runtime: process.versions.electron ? `electron ${process.versions.electron}` : 'node',
  arch: process.arch,
}

const db = new Database(':memory:')
result.sqlite = db.prepare('select sqlite_version() as v').get().v
db.close()

result.pty = await withTimeout(
  new Promise((resolve, reject) => {
    let output = ''
    const shell = pty.spawn('/bin/sh', ['-c', 'echo pty-$((6*7))'], { cols: 80, rows: 24 })
    shell.onData((data) => (output += data))
    shell.onExit(({ exitCode }) =>
      output.includes('pty-42')
        ? resolve(`exit ${exitCode}`)
        : reject(new Error(`pty output: ${JSON.stringify(output)}`)),
    )
  }),
  10_000,
  'pty',
)

const dir = mkdtempSync(join(tmpdir(), 'baton-native-'))
let subscription
try {
  result.watcher = await withTimeout(
    new Promise((resolve, reject) => {
      watcher
        .subscribe(dir, (error, events) => {
          if (error) reject(error)
          else if (events.some((e) => e.path.endsWith('touched.txt'))) resolve(events[0].type)
        })
        .then((s) => {
          subscription = s
          setTimeout(() => writeFileSync(join(dir, 'touched.txt'), 'x'), 200)
        }, reject)
    }),
    10_000,
    'watcher',
  )
} finally {
  // Exiting with a live subscription aborts the process from the watcher's native thread.
  await subscription?.unsubscribe()
  rmSync(dir, { recursive: true, force: true })
}

console.log(JSON.stringify(result))
process.exit(0)
