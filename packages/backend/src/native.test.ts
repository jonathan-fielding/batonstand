import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every native module the backend uses must work under plain Node (the
// tests) and under Electron's Node (the app), on both architectures (CI runs this on each).

const script = join(import.meta.dirname, '../scripts/native-smoke.mjs')
// `require('electron')` from Node returns the path to the Electron binary.
const electron = createRequire(join(import.meta.dirname, '../../../apps/desktop/package.json'))(
  'electron',
) as string

const smoke = (command: string, env: NodeJS.ProcessEnv = {}) =>
  JSON.parse(
    execFileSync(command, [script], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 30_000,
    }),
  )

describe('native modules', () => {
  it.each([
    ['Node', process.execPath, {}],
    ['Electron', electron, { ELECTRON_RUN_AS_NODE: '1' }],
  ])(
    'better-sqlite3, node-pty and @parcel/watcher work under %s',
    (_name, command, env) => {
      expect(smoke(command, env)).toMatchObject({
        arch: process.arch,
        sqlite: expect.stringMatching(/^3\./),
        pty: 'exit 0',
        watcher: 'create',
      })
    },
    40_000,
  )
})
