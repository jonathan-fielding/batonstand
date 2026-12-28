import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ENVIRONMENT_SETTING } from '@batonstand/protocol'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Database, openDatabase } from '../db/index.ts'
import { inspectRepository } from '../git/repository.ts'
import { fixtureDir, initRepo } from '../git/test-repos.ts'
import { createWorkspace, type WorkspacePaths } from './create.ts'
import {
  cancelSetupScript,
  closeSetupScripts,
  isSetupRunning,
  isSetupWaiting,
  runSetupScript,
  setMaxConcurrentSetups,
} from './setup.ts'
import { parseEnvOutput } from './shell-env.ts'

const dir = fixtureDir()
let db: Database
let paths: WorkspacePaths
const shellEnv = async () => ({ PATH: '/usr/bin:/bin', HOME: dir.root, FROM_LOGIN_SHELL: 'yes' })

beforeAll(async () => {
  db = await openDatabase({
    path: dir.path('test.db'),
    migrationsFolder: join(import.meta.dirname, '../../drizzle'),
    workerPath: new URL('../db/worker.ts', import.meta.url),
  })
  paths = {
    workspacesDir: dir.path('workspaces'),
    logsDir: dir.path('logs'),
    archiveDir: dir.path('archive'),
    draftsDir: dir.path('drafts'),
  }
})
afterAll(async () => {
  await db.close()
  dir.cleanup()
})

let count = 0
/** A repository with this setup script, and a workspace created in it. */
async function workspaceWithScript(setupScript: string | null) {
  const { repo } = await db.write(
    'addRepo',
    await inspectRepository(initRepo(dir.path(`repo-${++count}`))),
  )
  const withScript = (await db.write('updateRepo', { id: repo.id, setupScript })) ?? repo
  const { workspace, initialized } = await createWorkspace(
    db,
    paths,
    { repoId: repo.id },
    { shellEnv },
  )
  return { repo: withScript, workspace, initialized }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const logOf = (row: { setupLogPath: string | null }) => readFileSync(row.setupLogPath ?? '', 'utf8')

describe('setup script', () => {
  it('runs in the workspace with the login shell’s and BATONSTAND_* variables, logging output', async () => {
    const { repo, initialized } = await workspaceWithScript(
      'echo "name=$BATONSTAND_WORKSPACE_NAME root=$BATONSTAND_ROOT_PATH branch=$BATONSTAND_DEFAULT_BRANCH"\n' +
        'echo "cwd=$(pwd) login=$FROM_LOGIN_SHELL"\n' +
        'echo "to stderr" >&2\n' +
        '[ -t 0 ] && echo "stdin is a terminal" || echo "no stdin"',
    )
    const done = await initialized
    expect(done).toMatchObject({ state: 'ready', error: null })
    const log = logOf(done)
    expect(log).toContain(`name=${done.name} root=${repo.rootPath} branch=main`)
    expect(log).toContain(`cwd=${done.directoryPath} login=yes`)
    expect(log).toContain('to stderr')
    expect(log).toContain('no stdin')
    expect(log).toContain('Setup finished.')
  })

  it('passes the variables from Settings → Environment, but not over the ones Batonstand sets', async () => {
    await db.write('setSetting', {
      key: ENVIRONMENT_SETTING,
      value: { FROM_SETTINGS: 'yes', BATONSTAND_WORKSPACE_NAME: 'hijacked' },
    })
    try {
      const { initialized } = await workspaceWithScript(
        'echo "settings=$FROM_SETTINGS name=$BATONSTAND_WORKSPACE_NAME"',
      )
      const done = await initialized
      expect(logOf(done)).toContain(`settings=yes name=${done.name}`)
    } finally {
      await db.write('setSetting', { key: ENVIRONMENT_SETTING, value: {} })
    }
  })

  it('leaves a failing script’s workspace failed, with the log kept', async () => {
    const { initialized } = await workspaceWithScript('echo "installing…"\necho "boom" >&2\nexit 3')
    const done = await initialized
    expect(done).toMatchObject({ state: 'failed', error: 'The setup script failed (exit code 3).' })
    expect(logOf(done)).toMatch(/installing…\nboom\n[\s\S]*exit code 3/)
  })

  it('can run again after the script is fixed', async () => {
    const { repo, initialized } = await workspaceWithScript('exit 1')
    const failed = await initialized
    expect(failed.state).toBe('failed')
    const fixed = (await db.write('updateRepo', { id: repo.id, setupScript: 'echo fixed' })) ?? repo
    const done = await runSetupScript({ db, logsDir: paths.logsDir, shellEnv }, fixed, failed)
    expect(done).toMatchObject({ state: 'ready', error: null })
    expect(logOf(done)).toContain('fixed')
  })

  it('can be cancelled, stopping what the script started', async () => {
    const { workspace, initialized } = await workspaceWithScript('echo started\nsleep 30 & wait')
    while (!isSetupRunning(workspace.id)) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(cancelSetupScript(workspace.id)).toBe(true)
    const done = await initialized
    expect(done).toMatchObject({ state: 'failed', error: 'Setup was cancelled.' })
    expect(cancelSetupScript(workspace.id)).toBe(false)
  })

  it('doesn’t wait for background processes the script leaves running', async () => {
    const started = Date.now()
    const { initialized } = await workspaceWithScript('(sleep 5 &)\necho done')
    expect((await initialized).state).toBe('ready')
    expect(Date.now() - started).toBeLessThan(4000)
  })

  it('goes straight to ready without a script', async () => {
    const { initialized } = await workspaceWithScript(null)
    expect(await initialized).toMatchObject({ state: 'ready', setupLogPath: null })
  })

  it('runs only so many at once, the rest waiting their turn and able to be cancelled', async () => {
    setMaxConcurrentSetups(1)
    try {
      const first = await workspaceWithScript('sleep 30 & wait')
      while (!isSetupRunning(first.workspace.id)) await new Promise((r) => setTimeout(r, 20))
      const second = await workspaceWithScript('echo second')
      const third = await workspaceWithScript('echo third')
      while (!isSetupWaiting(second.workspace.id) || !isSetupWaiting(third.workspace.id)) {
        await new Promise((r) => setTimeout(r, 20))
      }
      // Waiting, it hasn't started: nothing is logged yet.
      expect(db.reads.getWorkspace(second.workspace.id)?.setupLogPath).toBeNull()

      // Cancelled while it waits, it ends without ever running.
      expect(cancelSetupScript(third.workspace.id)).toBe(true)
      expect(await third.initialized).toMatchObject({
        state: 'failed',
        error: 'Setup was cancelled.',
      })
      expect(isSetupWaiting(third.workspace.id)).toBe(false)

      // The place goes to the one that waited, once the first ends.
      cancelSetupScript(first.workspace.id)
      await first.initialized
      const done = await second.initialized
      expect(done.state).toBe('ready')
      expect(logOf(done)).toContain('second')
    } finally {
      setMaxConcurrentSetups(3)
    }
  })

  // Last: once closed, no setup script starts again.
  it('is stopped when the backend closes, even if what it started ignores the request', async () => {
    const pidFile = dir.path('stubborn.pid')
    const { initialized } = await workspaceWithScript(
      `(trap '' TERM; exec sleep 30) &\necho $! > '${pidFile}'\nwait`,
    )
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8')).toBeTruthy()
    const pid = Number(readFileSync(pidFile, 'utf8'))

    await closeSetupScripts()

    expect(await initialized).toMatchObject({
      state: 'failed',
      error: 'Setup was stopped when Batonstand closed.',
    })
    await expect.poll(() => isAlive(pid)).toBe(false)
    const after = await workspaceWithScript('echo too late')
    expect(logOf(await after.initialized)).not.toContain('\ntoo late')
  })
})

describe('parseEnvOutput', () => {
  it('reads env -0 output between the markers, ignoring noise from rc files', () => {
    const output =
      'Welcome!\n__BATONSTAND_ENV_START__PATH=/opt/bin:/usr/bin\0MULTI=a\nb\0EMPTY=\0__BATONSTAND_ENV_END__bye'
    expect(parseEnvOutput(output)).toEqual({ PATH: '/opt/bin:/usr/bin', MULTI: 'a\nb', EMPTY: '' })
    expect(parseEnvOutput('no markers')).toBeUndefined()
  })
})
